// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 仓库级单写者受控运行队列：幂等键、FIFO 排队、执行期间免等待入队、重启恢复与受控取消。

import { randomBytes, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { captureRepoSnapshot } from './run-snapshot.mjs';
import {
  DEFAULT_TERMINAL_RETENTION_MS,
  TERMINAL_RUN_STATUSES,
  assertSafeRunId,
  computeParamsDigest,
  createQueuedRunRecord,
  findRunRecordByIdempotencyKey,
  generateRunId,
  isRecordRetained,
  isTerminalRunStatus,
  listRunRecords,
  readRunRecord,
  readRunRecordSafe,
  writeRunRecord,
} from './run-records.mjs';
import {
  ACTIVE_RUN_SCHEMA_VERSION,
  DEFAULT_ACTIVE_RUN_KIND,
  DEFAULT_SESSION_MARKER,
  acquireExecutionMutex,
  getCurrentProcessStartedAt,
  inspectActiveRunRecord,
  isActiveRunHolderAlive,
  releaseExecutionMutex,
  resolveRepoRunLockPaths,
  sleep,
  writeActiveRun,
} from './repo-lock-primitives.mjs';
import {
  readQueueState,
  writeQueueState,
  withQueueStateMutex,
} from './repo-queue-state.mjs';
import {
  cleanupCorruptActiveRun,
  recoverActiveRun,
  recoverStaleActiveRun,
  releaseActiveRun,
  removeActiveRun,
} from './repo-active-run-recovery.mjs';

const inProcessPumpPromises = new Map();
const runExecutors = new Map();
const executorKey = (runtimeDir, runId) => `${runtimeDir}:${runId}`;

async function readActiveRunIdIfAlive(paths, opts = {}) {
  const info = await inspectActiveRunRecord(paths);
  if (!info.valid) return null;
  const alive = await isActiveRunHolderAlive(info.record, opts);
  return alive ? info.record.runId : null;
}

function nowIso() {
  return new Date().toISOString();
}

async function pumpQueueForPaths({
  paths,
  repoId,
  repoRealpath,
  runtimeDir,
  execute,
  managers,
  lockTokenFactory,
  sessionMarker,
}) {
  const runtimeKey = paths.runtimeDir;
  const existing = inProcessPumpPromises.get(runtimeKey);
  if (existing) return existing;
  const pumpPromise = (async () => {
    if (typeof execute !== 'function') return { started: false, reason: 'NO_EXECUTOR' };
    // 先窥探 FIFO 队首，不持队列互斥等待执行互斥
    const peek = await withQueueStateMutex(paths, async () => {
      const state = await readQueueState(paths, { repoId, repoRealpath });
      return state.queue[0] || null;
    });
    if (!peek) return { started: false, reason: 'QUEUE_EMPTY' };
    let headRecord = await readRunRecordSafe({ runtimeDir: paths.runtimeDir, runId: peek });
    if (!headRecord || headRecord.status !== 'queued') {
      runExecutors.delete(executorKey(paths.runtimeDir, peek));
      await withQueueStateMutex(paths, async () => {
        const state = await readQueueState(paths, { repoId, repoRealpath });
        await writeQueueState(paths, { ...state, queue: state.queue.filter((id) => id !== peek) });
      });
      return { started: false, reason: 'HEAD_NOT_QUEUED' };
    }
    const runId = headRecord.runId;
    const registeredExecutor = runExecutors.get(executorKey(paths.runtimeDir, runId));
    const effectiveExecute = typeof registeredExecutor === 'function' ? registeredExecutor : execute;
    const lockToken = typeof lockTokenFactory === 'function'
      ? lockTokenFactory()
      : randomBytes(16).toString('hex');
    const acquired = await acquireExecutionMutex({
      runtimeDir: paths.runtimeDir,
      runId,
      lockToken,
      processStartedAt: getCurrentProcessStartedAt(),
      timeoutMs: 0,
    });
    if (!acquired.acquired) {
      return { started: false, reason: 'EXECUTION_MUTEX_BUSY', activeHolder: acquired.holder || null };
    }
    let promoted = false;
    let startedAt = null;
    let startSnapshot = null;
    try {
      // 取得执行互斥后先校验是否存在合法孤儿 active-run；若存在且持有者已死亡则回收
      const existingActive = await inspectActiveRunRecord(paths, { repoId, repoRealpath });
      if (existingActive.exists) {
        const recovered = await recoverActiveRun({
          runtimeDir: paths.runtimeDir,
          repoId,
          repoRealpath,
        });
        if (!recovered.ok || (recovered.status === 'alive')) {
          await releaseExecutionMutex({ runtimeDir: paths.runtimeDir, runId, lockToken }).catch(() => {});
          return { started: false, reason: 'ACTIVE_RUN_PRESENT', activeRunId: recovered.activeRun?.runId || null };
        }
      }
      const decision = await withQueueStateMutex(paths, async () => {
        const state = await readQueueState(paths, { repoId, repoRealpath });
        if (state.queue[0] !== runId) {
          return { ok: false, reason: 'QUEUE_HEAD_CHANGED' };
        }
        const latestRecord = await readRunRecordSafe({ runtimeDir: paths.runtimeDir, runId });
        if (!latestRecord || latestRecord.status !== 'queued') {
          await writeQueueState(paths, { ...state, queue: state.queue.filter((id) => id !== runId) });
          return { ok: false, reason: 'RUN_NOT_QUEUED' };
        }
        startSnapshot = captureRepoSnapshot(repoRealpath, { runId });
        startedAt = nowIso();
        const runningRecord = await writeRunRecord({
          runtimeDir: paths.runtimeDir,
          record: {
            ...latestRecord,
            status: 'running',
            startedAt,
            startSnapshot,
            lockToken,
          },
        });
        await writeQueueState(paths, { ...state, queue: state.queue.slice(1) });
        const activeRecord = {
          schemaVersion: ACTIVE_RUN_SCHEMA_VERSION,
          repoId: repoId || latestRecord.repoId || basename(repoRealpath || 'repo'),
          repoRealpath: String(repoRealpath || latestRecord.repoRealpath || ''),
          runId,
          pid: process.pid,
          processStartedAt: getCurrentProcessStartedAt(),
          startedAt,
          state: 'running',
          kind: latestRecord.kind || DEFAULT_ACTIVE_RUN_KIND,
          sessionMarker: sessionMarker || DEFAULT_SESSION_MARKER,
          lockToken,
        };
        await writeActiveRun({ runtimeDir: paths.runtimeDir, record: activeRecord });
        return { ok: true, record: runningRecord, activeRecord };
      });
      if (!decision.ok) {
        await releaseExecutionMutex({ runtimeDir: paths.runtimeDir, runId, lockToken }).catch(() => {});
        return { started: false, reason: decision.reason };
      }
      promoted = true;
      // 执行体在后台运行；本 kickoff 立即返回以便入队请求快速响应
      const runPromise = (async () => {
        let terminalStatus = 'succeeded';
        let terminalResult = null;
        let error = null;
        try {
          const result = await effectiveExecute({
            runId,
            params: decision.record.params || {},
            repoId: decision.record.repoId,
            repoRealpath: decision.record.repoRealpath,
            lockToken,
            startSnapshot,
          });
          terminalResult = result === undefined ? null : result;
        } catch (err) {
          terminalStatus = 'failed';
          error = {
            code: err?.code || 'RUN_EXECUTION_FAILED',
            message: err?.message || String(err),
          };
          terminalResult = { ok: false, code: error.code, message: error.message };
        }
        let endSnapshot = null;
        try {
          endSnapshot = captureRepoSnapshot(repoRealpath, { runId });
        } catch {
          endSnapshot = null;
        }
        const finishedAt = nowIso();
        try {
          const latest = await readRunRecordSafe({ runtimeDir: paths.runtimeDir, runId });
          if (latest) {
            await writeRunRecord({
              runtimeDir: paths.runtimeDir,
              record: {
                ...latest,
                status: terminalStatus,
                finishedAt,
                endedAt: finishedAt,
                endSnapshot,
                terminalResult,
                error,
              },
            });
          }
        } catch {
          // 终态记录写入失败不阻塞释放锁；保留在日志/错误中由调用方观察
        }
        runExecutors.delete(executorKey(paths.runtimeDir, runId));
        await releaseActiveRun({ runtimeDir: paths.runtimeDir, runId, lockToken }).catch(() => {});
        await releaseExecutionMutex({ runtimeDir: paths.runtimeDir, runId, lockToken }).catch(() => {});
        inProcessPumpPromises.delete(runtimeKey);
        // 继续按 FIFO 拉起下一项
        try {
          await pumpQueueForPaths({
            paths,
            repoId,
            repoRealpath,
            runtimeDir,
            execute,
            managers,
            lockTokenFactory,
            sessionMarker,
          });
        } catch {
          // 忽略后续队列拉起错误，下一次入队/恢复可重新推进
        }
        return { runId, status: terminalStatus, terminalResult, error };
      })();
      if (managers) managers.set(runtimeKey, runPromise);
      // 不等待 runPromise，仅等待 active-run 已写入完成（上面 await writeActiveRun 已完成）
      runPromise.catch(() => {});
      return { started: true, runId, lockToken, record: decision.record, activeRecord: decision.activeRecord };
    } finally {
      if (!promoted) {
        // 未成功提升则释放执行互斥
        await releaseExecutionMutex({ runtimeDir: paths.runtimeDir, runId, lockToken }).catch(() => {});
      }
    }
  })().finally(() => {
    if (inProcessPumpPromises.get(runtimeKey) === pumpPromise) {
      // 运行中会由 runPromise 的 finally 清理，这里仅当 kickoff 未提升时清理
    }
  });
  inProcessPumpPromises.set(runtimeKey, pumpPromise);
  return pumpPromise;
}

function makeIdempotencyMismatchResponse(existing) {
  return {
    statusCode: 422,
    ok: false,
    code: 'IDEMPOTENCY_KEY_MISMATCH',
    error: '同一幂等键对应的请求参数摘要不一致，拒绝执行且不启动新进程。',
    body: {
      ok: false,
      code: 'IDEMPOTENCY_KEY_MISMATCH',
      error: '同一幂等键对应的请求参数摘要不一致，拒绝执行且不启动新进程。',
      runId: existing?.runId ?? null,
      idempotent: false,
    },
  };
}

export async function enqueueWriteRun({
  workspaceRoot = '.',
  repoRealpath = null,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  runId = null,
  idempotencyKey = null,
  params = {},
  kind = DEFAULT_ACTIVE_RUN_KIND,
  sessionMarker = DEFAULT_SESSION_MARKER,
  terminalRetentionMs = DEFAULT_TERMINAL_RETENTION_MS,
  execute = null,
  autoStart = true,
  managers = null,
  lockTokenFactory = null,
  pidAliveImpl = null,
  processStartedAtImpl = null,
} = {}) {
  const finalRepoReal = repoRealpath
    ? await realpath(resolve(String(repoRealpath))).catch(() => resolve(String(repoRealpath)))
    : await realpath(resolve(String(workspaceRoot))).catch(() => resolve(String(workspaceRoot)));
  const finalRepoId = repoId || basename(finalRepoReal);
  const paths = await resolveRepoRunLockPaths({
    workspaceRoot: finalRepoReal,
    repoRealpath: finalRepoReal,
    repoId: finalRepoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });

  // 入队前先按恢复矩阵处理陈旧/损坏活跃记录；活跃存活时不阻塞入队
  const recovery = await recoverActiveRun({
    runtimeDir: paths.runtimeDir,
    repoId: finalRepoId,
    repoRealpath: finalRepoReal,
    pidAliveImpl,
    processStartedAtImpl,
  });

  const normalizedParams = sanitizeRunParamsCompat(params);
  const incomingDigest = computeParamsDigest(normalizedParams);

  const enqueued = await withQueueStateMutex(paths, async () => {
    const existingByIdem = await findRunRecordByIdempotencyKey({
      runtimeDir: paths.runtimeDir,
      idempotencyKey,
    });
    if (existingByIdem) {
      if (existingByIdem.paramsDigest !== incomingDigest) {
        return { kind: 'mismatch', existing: existingByIdem };
      }
      const activeRunId = await readActiveRunIdIfAlive(paths, { pidAliveImpl, processStartedAtImpl })
        || (await readCurrentActiveRunId(paths, { pidAliveImpl, processStartedAtImpl }));
      return {
        kind: 'idempotent',
        existing: existingByIdem,
        activeRunId,
      };
    }
    const requestedRunId = runId ? assertSafeRunId(runId) : null;
    let finalRunId = requestedRunId || generateRunId();
    if (requestedRunId) {
      const collision = await readRunRecordSafe({ runtimeDir: paths.runtimeDir, runId: finalRunId });
      if (collision) finalRunId = generateRunId();
    }
    const activeRunId = await readCurrentActiveRunId(paths, { pidAliveImpl, processStartedAtImpl });
    const record = await createQueuedRunRecord({
      runtimeDir: paths.runtimeDir,
      repoId: finalRepoId,
      repoRealpath: finalRepoReal,
      runId: finalRunId,
      idempotencyKey,
      params: normalizedParams,
      kind,
      terminalRetentionMs,
    });
    const state = await readQueueState(paths, { repoId: finalRepoId, repoRealpath: finalRepoReal });
    if (!state.queue.includes(record.runId)) state.queue.push(record.runId);
    await writeQueueState(paths, { ...state, repoId: finalRepoId, repoRealpath: finalRepoReal });
    return { kind: 'queued', record, activeRunId };
  });

  if (enqueued.kind === 'mismatch') {
    return makeIdempotencyMismatchResponse(enqueued.existing);
  }
  if (enqueued.kind === 'idempotent') {
    const existing = enqueued.existing;
    const activeRunId = enqueued.activeRunId ?? (await readCurrentActiveRunId(paths, { pidAliveImpl, processStartedAtImpl }));
    return {
      statusCode: 200,
      ok: true,
      runId: existing.runId,
      queuedRunId: existing.runId,
      activeRunId,
      idempotent: true,
      status: existing.status,
      body: {
        ok: true,
        runId: existing.runId,
        queuedRunId: existing.runId,
        activeRunId,
        idempotent: true,
        status: existing.status,
        queuedAt: existing.queuedAt || null,
        startedAt: existing.startedAt || null,
        finishedAt: existing.finishedAt || null,
        result: existing.terminalResult ?? null,
        error: existing.error ?? null,
      },
    };
  }

  if (typeof execute === 'function') {
    runExecutors.set(executorKey(paths.runtimeDir, enqueued.record.runId), execute);
  }
  let pumpOut = null;
  if (autoStart && typeof execute === 'function') {
    pumpOut = await pumpQueueForPaths({
      paths,
      repoId: finalRepoId,
      repoRealpath: finalRepoReal,
      runtimeDir: paths.runtimeDir,
      execute,
      managers,
      lockTokenFactory,
      sessionMarker,
    });
  }
  const activeRunId = await readCurrentActiveRunId(paths, { pidAliveImpl, processStartedAtImpl });
  const latestRecord = await readRunRecordSafe({ runtimeDir: paths.runtimeDir, runId: enqueued.record.runId });
  const status = latestRecord?.status || 'queued';
  const body = {
    ok: true,
    runId: enqueued.record.runId,
    queuedRunId: enqueued.record.runId,
    activeRunId,
    idempotent: false,
    status,
    queuedAt: latestRecord?.queuedAt || enqueued.record.queuedAt,
    startedAt: latestRecord?.startedAt ?? null,
    finishedAt: latestRecord?.finishedAt ?? null,
    result: latestRecord?.terminalResult ?? null,
    error: latestRecord?.error ?? null,
  };
  return {
    statusCode: status === 'queued' ? 202 : 200,
    ok: true,
    runId: enqueued.record.runId,
    queuedRunId: enqueued.record.runId,
    activeRunId,
    idempotent: false,
    status,
    pump: pumpOut,
    body,
  };
}

function sanitizeRunParamsCompat(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
  const out = {};
  for (const key of [
    'stage', 'mode', 'promptRef', 'kind', 'hostId', 'toolProfile', 'modelId',
    'sessionId', 'action', 'title', 'reason', 'target', 'paths', 'sliceId', 'repoId', 'track',
  ]) {
    if (!Object.hasOwn(params, key)) continue;
    const v = params[key];
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[key] = v;
    else if (Array.isArray(v) && v.every((item) => typeof item === 'string' || typeof item === 'number')) out[key] = v;
  }
  return out;
}

async function readCurrentActiveRunId(paths, opts = {}) {
  const info = await inspectActiveRunRecord(paths);
  if (!info.exists) return null;
  if (!info.valid) return null;
  const alive = await isActiveRunHolderAlive(info.record, opts);
  return alive ? info.record.runId : null;
}

export async function getRunStatus({
  runtimeDir = null,
  repoRealpath = null,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runId,
  pidAliveImpl = null,
  processStartedAtImpl = null,
} = {}) {
  let paths;
  try {
    paths = await resolveRepoRunLockPaths({
      runtimeDir,
      repoRealpath,
      repoId,
      homeDir,
      runtimeBaseDir,
    });
  } catch (err) {
    return { statusCode: 404, ok: false, code: 'RUN_NOT_FOUND', error: err?.message || '运行态目录不可读' };
  }
  let record;
  try {
    record = await readRunRecord({ runtimeDir: paths.runtimeDir, runId });
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'INVALID_RUN_ID') {
      return { statusCode: 404, ok: false, code: 'RUN_NOT_FOUND', error: `未找到运行记录：${String(runId ?? '')}` };
    }
    return { statusCode: 404, ok: false, code: 'RUN_NOT_FOUND', error: `运行记录不可读：${String(runId ?? '')}` };
  }
  if (!record || (repoId && record.repoId !== repoId)) {
    return { statusCode: 404, ok: false, code: 'RUN_NOT_FOUND', error: `未找到运行记录或所属仓库不匹配：${String(runId ?? '')}` };
  }
  const activeRunId = await readCurrentActiveRunId(paths, { pidAliveImpl, processStartedAtImpl });
  const body = {
    ok: true,
    runId: record.runId,
    queuedRunId: record.runId,
    activeRunId,
    status: record.status,
    queuedAt: record.queuedAt ?? null,
    startedAt: record.startedAt ?? null,
    finishedAt: record.finishedAt ?? null,
    result: record.terminalResult ?? null,
    error: record.error ?? null,
  };
  return { statusCode: 200, ...body, body };
}

export async function cancelQueuedRun({
  runtimeDir = null,
  repoRealpath = null,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runId,
  nowMs = Date.now(),
} = {}) {
  const paths = await resolveRepoRunLockPaths({ runtimeDir, repoRealpath, repoId, homeDir, runtimeBaseDir });
  return await withQueueStateMutex(paths, async () => {
    let record;
    try {
      record = await readRunRecord({ runtimeDir: paths.runtimeDir, runId });
    } catch {
      return { statusCode: 404, ok: false, code: 'RUN_NOT_FOUND', error: `未找到运行记录：${String(runId ?? '')}` };
    }
    if (!record || (repoId && record.repoId !== repoId)) {
      return { statusCode: 404, ok: false, code: 'RUN_NOT_FOUND', error: `未找到运行记录或所属仓库不匹配：${String(runId ?? '')}` };
    }
    if (record.status === 'canceled') {
      return {
        statusCode: 200,
        ok: true,
        idempotent: true,
        runId: record.runId,
        queuedRunId: record.runId,
        status: 'canceled',
        body: { ok: true, runId: record.runId, queuedRunId: record.runId, status: 'canceled', idempotent: true },
      };
    }
    if (record.status !== 'queued') {
      return {
        statusCode: 409,
        ok: false,
        code: 'RUN_NOT_CANCELABLE',
        status: record.status,
        error: `运行状态为 ${record.status}，不可取消且状态保持不变。`,
        body: { ok: false, code: 'RUN_NOT_CANCELABLE', runId: record.runId, status: record.status },
      };
    }
    const nowIso = new Date(nowMs).toISOString();
    const next = await writeRunRecord({
      runtimeDir: paths.runtimeDir,
      record: {
        ...record,
        status: 'canceled',
        finishedAt: nowIso,
        endedAt: nowIso,
        canceledAt: nowIso,
        endSnapshot: record.endSnapshot ?? null,
        terminalResult: record.terminalResult ?? { ok: false, code: 'CANCELED' },
        error: record.error ?? { code: 'CANCELED', message: '排队项已由受控取消接口取消。' },
      },
    });
    const state = await readQueueState(paths, { repoId: record.repoId, repoRealpath: record.repoRealpath });
    state.queue = state.queue.filter((id) => id !== record.runId);
    await writeQueueState(paths, state);
    runExecutors.delete(executorKey(paths.runtimeDir, record.runId));
    return {
      statusCode: 200,
      ok: true,
      runId: next.runId,
      queuedRunId: next.runId,
      status: 'canceled',
      body: { ok: true, runId: next.runId, queuedRunId: next.runId, status: 'canceled' },
    };
  });
}

export async function resumeQueuedRuns({
  workspaceRoot = '.',
  repoRealpath = null,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  execute = null,
  managers = null,
  lockTokenFactory = null,
  sessionMarker = DEFAULT_SESSION_MARKER,
  maxSteps = 1000,
  pidAliveImpl = null,
  processStartedAtImpl = null,
} = {}) {
  const finalRepoReal = repoRealpath
    ? await realpath(resolve(String(repoRealpath))).catch(() => resolve(String(repoRealpath)))
    : await realpath(resolve(String(workspaceRoot))).catch(() => resolve(String(workspaceRoot)));
  const finalRepoId = repoId || basename(finalRepoReal);
  const paths = await resolveRepoRunLockPaths({
    workspaceRoot: finalRepoReal,
    repoRealpath: finalRepoReal,
    repoId: finalRepoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  await recoverActiveRun({
    runtimeDir: paths.runtimeDir,
    repoId: finalRepoId,
    repoRealpath: finalRepoReal,
    pidAliveImpl,
    processStartedAtImpl,
  });
  // 若队列状态缺失但存在 queued 记录，按 queuedAt 升序恢复 FIFO 队列
  await withQueueStateMutex(paths, async () => {
    const state = await readQueueState(paths, { repoId: finalRepoId, repoRealpath: finalRepoReal });
    const records = await listRunRecords({ runtimeDir: paths.runtimeDir });
    const queuedRecs = records
      .filter((rec) => rec && rec.status === 'queued' && rec.repoId === finalRepoId)
      .sort((a, b) => {
        const am = Date.parse(String(a.queuedAt || '')) || 0;
        const bm = Date.parse(String(b.queuedAt || '')) || 0;
        if (am !== bm) return am - bm;
        return String(a.runId).localeCompare(String(b.runId));
      });
    const existingQueue = state.queue.filter((id) => queuedRecs.some((rec) => rec.runId === id));
    for (const rec of queuedRecs) {
      if (!existingQueue.includes(rec.runId)) existingQueue.push(rec.runId);
    }
    await writeQueueState(paths, { ...state, repoId: finalRepoId, repoRealpath: finalRepoReal, queue: existingQueue });
  });
  const started = [];
  let step = 0;
  while (step < maxSteps) {
    step += 1;
    const res = await pumpQueueForPaths({
      paths,
      repoId: finalRepoId,
      repoRealpath: finalRepoReal,
      runtimeDir: paths.runtimeDir,
      execute,
      managers,
      lockTokenFactory,
      sessionMarker,
    });
    if (res?.started) started.push(res.runId);
    else break;
  }
  return {
    ok: true,
    repoId: finalRepoId,
    repoRealpath: finalRepoReal,
    runtimeDir: paths.runtimeDir,
    startedRunIds: started,
    paths,
  };
}

/**
 * 同仓受控写 run 执行入口：拿到执行互斥、写入 active-run、执行并记录起止快照，冲突不返回 409。
 */
export async function runWithRepoWriteLock(input = {}, fn) {
  if (typeof fn !== 'function') throw new TypeError('runWithRepoWriteLock requires a callback');
  const result = await enqueueWriteRun({
    ...input,
    execute: async (ctx) => await fn(ctx),
    autoStart: true,
  });
  if (result.statusCode >= 400 || result.ok === false) return result;
  const runtimeDir = result.body?.runId
    ? (await resolveRepoRunLockPaths({
      workspaceRoot: input.workspaceRoot,
      repoRealpath: input.repoRealpath,
      repoId: input.repoId,
      homeDir: input.homeDir,
      runtimeBaseDir: input.runtimeBaseDir,
      runtimeDir: input.runtimeDir,
    })).runtimeDir
    : null;
  if (!runtimeDir) return result;
  // 等待该 run 完成后返回终态查询结果
  const deadline = Date.now() + Math.max(1000, Number(input.waitTimeoutMs) || 30000);
  while (Date.now() < deadline) {
    const st = await getRunStatus({
      runtimeDir,
      repoId: input.repoId,
      repoRealpath: input.repoRealpath,
      runId: result.runId,
    });
    if (st.statusCode === 200 && TERMINAL_RUN_STATUSES.includes(st.status)) {
      return { ...result, status: st.status, statusResult: st };
    }
    await sleep(15);
  }
  const st = await getRunStatus({ runtimeDir, repoId: input.repoId, runId: result.runId });
  return { ...result, status: st.status || 'running', statusResult: st };
}

export const withRepoWriteLock = runWithRepoWriteLock;

export function createRepoWriteLockManager(options = {}) {
  const managers = new Map();
  const defaultExecute = typeof options.execute === 'function' ? options.execute : null;
  const defaultOptions = { ...options };
  return {
    enqueue(input = {}) {
      return enqueueWriteRun({
        ...defaultOptions,
        ...input,
        execute: input.execute ?? defaultExecute,
        managers,
      });
    },
    runExclusive(input, fn) {
      return runWithRepoWriteLock({ ...defaultOptions, ...input }, fn);
    },
    withWriteLock(input, fn) {
      return runWithRepoWriteLock({ ...defaultOptions, ...input }, fn);
    },
    getRunStatus(input = {}) {
      return getRunStatus({ ...defaultOptions, ...input });
    },
    cancelRun(input = {}) {
      return cancelQueuedRun({ ...defaultOptions, ...input });
    },
    cancelQueuedRun(input = {}) {
      return cancelQueuedRun({ ...defaultOptions, ...input });
    },
    resumeQueuedRuns(input = {}) {
      return resumeQueuedRuns({
        ...defaultOptions,
        ...input,
        execute: input.execute ?? defaultExecute,
        managers,
      });
    },
    recoverActiveRun(input = {}) {
      return recoverActiveRun({ ...defaultOptions, ...input });
    },
    releaseActiveRun(input = {}) {
      return releaseActiveRun({ ...defaultOptions, ...input });
    },
    readActiveRun(input = {}) {
      return readActiveRun({ ...defaultOptions, ...input });
    },
    readRunRecord(input = {}) {
      return readRunRecord({ ...defaultOptions, ...input });
    },
    listRunRecords(input = {}) {
      return listRunRecords({ ...defaultOptions, ...input });
    },
    resolvePaths(input = {}) {
      return resolveRepoRunLockPaths({ ...defaultOptions, ...input });
    },
    get pendingPromises() {
      return managers;
    },
  };
}

export const defaultRepoWriteLockManager = createRepoWriteLockManager();

export const enqueueRun = enqueueWriteRun;
export const cancelRun = cancelQueuedRun;
export const resumeRunQueue = resumeQueuedRuns;
export const queryRunStatus = getRunStatus;
