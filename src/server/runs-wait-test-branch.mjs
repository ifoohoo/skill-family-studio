// @requirement REQ-STUDIO-049
// @spec SPEC-STUDIO-20261229-2
// 终态等待接口（GET /api/studio/execution/runs/wait）的 test-* 受管测试任务分支。

const TEST_TERMINAL_STATES = new Set(['passed', 'failed', 'aborted', 'cancelled', 'canceled', 'timeout', 'error']);

function buildTestRunWaitPayload(job, {
  source = 'memory',
  timedOut = false,
  bootId = null,
  repoId = null,
} = {}) {
  const status = String(job?.status || 'running');
  const terminal = TEST_TERMINAL_STATES.has(status);
  return {
    ok: true,
    kind: 'test_run',
    source,
    repoId: job?.repoId || repoId || null,
    bootId: job?.bootId || bootId || null,
    stateRev: Number.isInteger(job?.stateRev) ? job.stateRev : (terminal ? 2 : 1),
    runId: job?.jobId || null,
    jobId: job?.jobId || null,
    sessionId: null,
    runState: status,
    status,
    mode: job?.mode || null,
    testFile: job?.testFile || null,
    exitCode: job?.exitCode ?? null,
    durationMs: job?.durationMs ?? null,
    terminationReason: job?.terminationReason || null,
    lastSeq: Number.isInteger(job?.lastSeq) ? job.lastSeq : 0,
    settled: terminal,
    terminal,
    parked: null,
    timedOut: Boolean(timedOut),
    receipt: job?.receipt || null,
    serverTime: new Date().toISOString(),
  };
}

export async function handleTestRunWaitBranch({
  ctx,
  record,
  runId,
  bootId,
  timeoutMs,
  waitController,
  raceWaitWithQuotaAndRefTimer,
  req,
  res,
  sendWaitJson,
}) {
  const job = ctx.testRunner?.getJob?.(runId) || null;
  if (!job || !job.repoId || job.repoId !== record.id) {
    await sendWaitJson(404, {
      ok: false,
      code: 'RUN_NOT_FOUND',
      error: `未找到属于当前仓库的测试运行任务：${runId}`,
    });
    return;
  }

  const curStatus = String(job.status || 'running');
  if (TEST_TERMINAL_STATES.has(curStatus)) {
    await sendWaitJson(200, buildTestRunWaitPayload(job, {
      source: 'memory',
      bootId,
      repoId: record.id,
    }));
    return;
  }

  const waitPromise = ctx.testRunner?.waitForJob?.(runId) || null;
  if (!waitPromise) {
    const latestJob = ctx.testRunner?.getJob?.(runId) || job;
    await sendWaitJson(200, buildTestRunWaitPayload(latestJob, {
      source: 'memory',
      bootId,
      repoId: record.id,
    }));
    return;
  }

  const waited = await raceWaitWithQuotaAndRefTimer({
    waitController,
    repoKey: record.id,
    runKey: runId,
    timeoutMs,
    waitPromise,
    req,
    res,
  });
  if (!waited.acquired) {
    await sendWaitJson(waited.rejection.statusCode, {
      ok: false,
      code: waited.rejection.code,
      ...(waited.rejection.limitScope ? { limitScope: waited.rejection.limitScope, limit: waited.rejection.limit } : {}),
      error: waited.rejection.error,
    });
    return;
  }
  if (waited.outcome === 'disconnect') return;
  if (waited.outcome === 'teardown') {
    await sendWaitJson(503, {
      ok: false,
      code: 'SERVER_SHUTTING_DOWN',
      error: '服务正在停机，已中止终态等待请求。',
    });
    return;
  }

  const afterJob = ctx.testRunner?.getJob?.(runId) || job;
  const afterStatus = String(afterJob.status || 'running');
  const nowSettled = TEST_TERMINAL_STATES.has(afterStatus);
  const isTimedOut = waited.outcome === 'timeout' && !nowSettled;
  await sendWaitJson(200, buildTestRunWaitPayload(afterJob, {
    source: 'memory',
    timedOut: isTimedOut,
    bootId,
    repoId: record.id,
  }));
}
