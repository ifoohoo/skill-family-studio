// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// 测试 SSE 流单一定时器 5s 具名心跳（event: heartbeat）与状态快照投影辅助模块。

export const DEFAULT_TEST_HEARTBEAT_INTERVAL_MS = 5000;

/**
 * 构建对齐 v0.20/v0.21 协议的具名 heartbeat 载荷。
 * 安全红线：严禁包含 activePid 或任何宿主机进程号。
 */
export function buildTestHeartbeatPayload(job, { bootId = null, serverTime = new Date().toISOString() } = {}) {
  return {
    schemaVersion: 1,
    bootId: job?.bootId || bootId || null,
    jobId: job?.jobId || null,
    repoId: job?.repoId || null,
    lastSeq: Number.isInteger(job?.nextSeq) ? job.nextSeq : 0,
    runState: job?.status || 'running',
    stateRev: Number.isInteger(job?.stateRev) && job.stateRev > 0 ? job.stateRev : 1,
    softWarnMs: job?.watchdogConfig?.softIdleWarnMs ?? null,
    hardIdleKillMs: job?.watchdogConfig?.hardIdleKillMs ?? null,
    serverTime,
  };
}

/**
 * 为单个测试任务维护唯一心跳定时器（严禁按订阅者数量放大定时器）。
 */
export function startSingleJobHeartbeat(job, {
  intervalMs = DEFAULT_TEST_HEARTBEAT_INTERVAL_MS,
  bootId = null,
  activeTimers = null,
} = {}) {
  stopSingleJobHeartbeat(job, { activeTimers });
  const effectiveMs = Number.isFinite(Number(intervalMs)) && Number(intervalMs) > 0
    ? Math.max(20, Math.round(Number(intervalMs)))
    : DEFAULT_TEST_HEARTBEAT_INTERVAL_MS;

  const timer = setInterval(() => {
    if (!job || job.status !== 'running') {
      stopSingleJobHeartbeat(job, { activeTimers });
      return;
    }
    if (!job.subscribers || job.subscribers.size === 0) return;
    const payload = buildTestHeartbeatPayload(job, { bootId });
    const frame = `event: heartbeat\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const sub of [...job.subscribers.keys()]) {
      try {
        sub.write(frame);
      } catch {
        job.subscribers.delete(sub);
      }
    }
  }, effectiveMs);
  timer.unref?.();
  job.heartbeatTimer = timer;
  activeTimers?.add(timer);
  return timer;
}

export function stopSingleJobHeartbeat(job, { activeTimers = null } = {}) {
  if (!job?.heartbeatTimer) return;
  const timer = job.heartbeatTimer;
  job.heartbeatTimer = null;
  clearInterval(timer);
  activeTimers?.delete(timer);
}

export const ABORTED_LOCK_HANDOFF_TIMEOUT_MS = 2500;

/**
 * 同步预占同仓互斥锁；若旧锁持有任务已处于 aborted 且尚未被接棒，则同步登记 supersededBy 供后续有界接棒，
 * 严守零 TOCTOU（第 3 个并发请求仍在首个 await 前立即同步收到 409）。
 */
export function reserveRepoSuiteLockSync({ activeRepoLocks, jobs, repoLockKey, jobId, repoId, mode, startedAtIso, makeHttpError }) {
  const existing = activeRepoLocks.get(repoLockKey);
  if (!existing) {
    activeRepoLocks.set(repoLockKey, { jobId, repoId, mode, startedAt: startedAtIso, supersededBy: null });
    return { owned: true, handoffFromJob: null, handoffLock: null };
  }
  const existingJob = jobs.get(existing.jobId);
  if (existingJob?.aborted === true && !existing.supersededBy) {
    existing.supersededBy = jobId;
    return { owned: false, handoffFromJob: existingJob, handoffLock: existing };
  }
  throw Object.assign(
    makeHttpError(409, '当前仓库已有测试套件正在运行，请等待完成或直接附着查看进度。', 'TEST_RUN_ALREADY_ACTIVE'),
    { activeJobId: existing.supersededBy || existing.jobId },
  );
}

/**
 * 等待已中止旧任务在有界时间（2500ms）内完成 finalize() 并原子接管同仓锁；超时或停机时 fail-closed。
 */
export async function completeAbortedLockHandoff({
  handoffFromJob,
  awaitBounded,
  isClosing,
  activeRepoLocks,
  repoLockKey,
  jobId,
  repoId,
  mode,
  startedAtIso,
  makeHttpError,
}) {
  await awaitBounded(handoffFromJob.completionPromise, ABORTED_LOCK_HANDOFF_TIMEOUT_MS);
  if (isClosing()) {
    throw makeHttpError(503, '测试运行器正在停机，已拒绝新的测试任务。', 'TEST_RUNNER_CLOSING');
  }
  if (handoffFromJob.status === 'running') {
    throw Object.assign(
      makeHttpError(409, '当前仓库已有测试套件正在运行，请等待完成或直接附着查看进度。', 'TEST_RUN_ALREADY_ACTIVE'),
      { activeJobId: handoffFromJob.jobId },
    );
  }
  activeRepoLocks.set(repoLockKey, { jobId, repoId, mode, startedAt: startedAtIso, supersededBy: null });
}

/**
 * 释放同仓互斥锁：若存在已同步登记的接棒者（supersededBy），原子移交锁槽消除微任务空窗。
 */
export function releaseOrTransferRepoLock({ activeRepoLocks, repoLockKey, jobId }) {
  const cur = activeRepoLocks.get(repoLockKey);
  if (!cur) return;
  if (cur.jobId === jobId) {
    if (cur.supersededBy) {
      activeRepoLocks.set(repoLockKey, {
        jobId: cur.supersededBy,
        repoId: cur.repoId,
        mode: cur.mode,
        startedAt: new Date().toISOString(),
        supersededBy: null,
      });
    } else {
      activeRepoLocks.delete(repoLockKey);
    }
  } else if (cur.supersededBy === jobId) {
    cur.supersededBy = null;
  }
}
