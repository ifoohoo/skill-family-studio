// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// 只读终态等待接口（GET /api/studio/execution/runs/wait）的并发配额、停机守卫、跨仓归属校验、零写盘兜底查询与主处理逻辑。

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanString } from '../review-state.mjs';
import { getReviewRunById, waitForReviewRun } from '../review-state/review-runs.mjs';
import {
  assertSafePathWithinBase,
  getRunStatus,
  readPendingConfirmStore,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { computePathDigest } from '../setup-advisor.mjs';
import { sanitizeSegment } from '../stage-pipeline/environment.mjs';
import { maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';
import { handleTestRunWaitBranch } from './runs-wait-test-branch.mjs';

export const WAIT_TIMEOUT_DEFAULT_MS = 60_000;
export const WAIT_TIMEOUT_MIN_MS = 1_000;
export const WAIT_TIMEOUT_MAX_MS = 120_000;
export const WAIT_LIMIT_GLOBAL = 32;
export const WAIT_LIMIT_PER_REPO = 8;
export const WAIT_LIMIT_PER_RUN = 4;

const TERMINAL_RUN_STATES = new Set([
  'completed', 'succeeded', 'failed', 'aborted', 'canceled', 'cancelled', 'interrupted', 'timeout', 'archived',
]);
const REVIEW_TERMINAL_STATES = new Set(['archived', 'failed', 'cancelled']);

export function resolveWaitTimeoutInfo(raw, {
  defaultMs = WAIT_TIMEOUT_DEFAULT_MS,
  minMs = WAIT_TIMEOUT_MIN_MS,
  maxMs = WAIT_TIMEOUT_MAX_MS,
} = {}) {
  const hasRaw = !(raw === null || raw === undefined || String(raw).trim() === '');
  const parsed = hasRaw ? Number(raw) : NaN;
  const requestedTimeoutMs = Number.isFinite(parsed) ? Math.round(parsed) : defaultMs;
  const effectiveTimeoutMs = Math.min(maxMs, Math.max(minMs, requestedTimeoutMs));
  return {
    requestedTimeoutMs,
    effectiveTimeoutMs,
    timeoutClamped: effectiveTimeoutMs !== requestedTimeoutMs,
  };
}

export function clampWaitTimeoutMs(raw, {
  defaultMs = WAIT_TIMEOUT_DEFAULT_MS,
  minMs = WAIT_TIMEOUT_MIN_MS,
  maxMs = WAIT_TIMEOUT_MAX_MS,
} = {}) {
  return resolveWaitTimeoutInfo(raw, { defaultMs, minMs, maxMs }).effectiveTimeoutMs;
}

export function buildExpectedRepoDigests(ctx, record) {
  const storageRoot = ctx?.resolveStorageRootForRecord?.(record, true) || record?.realPath || '';
  const digests = new Set();
  if (record?.realPath) digests.add(computePathDigest(record.realPath));
  if (storageRoot) digests.add(computePathDigest(storageRoot));
  return { storageRoot, expectedDigests: digests };
}

export function isRunOwnedByRepo(snap, record, expectedDigests) {
  if (!snap || !record) return false;
  const snapDigest = typeof snap.rootDigest === 'string' && snap.rootDigest.trim() ? snap.rootDigest.trim() : '';
  const snapRepoId = typeof snap.repoId === 'string' && snap.repoId.trim() ? snap.repoId.trim() : '';
  if (!snapDigest && !snapRepoId) return false;
  if (snapDigest && expectedDigests instanceof Set && expectedDigests.size > 0 && !expectedDigests.has(snapDigest)) {
    return false;
  }
  if (snapRepoId && record.id && snapRepoId !== record.id) {
    return false;
  }
  return true;
}

export function createRunsWaitController({
  maxGlobal = WAIT_LIMIT_GLOBAL,
  maxPerRepo = WAIT_LIMIT_PER_REPO,
  maxPerRun = WAIT_LIMIT_PER_RUN,
} = {}) {
  let shuttingDown = false;
  const activeWaiters = new Set();
  const repoCounts = new Map();
  const runCounts = new Map();

  const isShuttingDown = () => shuttingDown;

  const getStats = () => ({
    shuttingDown,
    global: activeWaiters.size,
    byRepo: Object.fromEntries(repoCounts.entries()),
    byRun: Object.fromEntries(runCounts.entries()),
  });

  const acquire = ({ repoKey, runKey, onTeardown } = {}) => {
    if (shuttingDown) {
      return {
        ok: false,
        statusCode: 503,
        code: 'SERVER_SHUTTING_DOWN',
        error: '服务正在停机，已拒绝新的终态等待请求。',
      };
    }
    const rKey = String(repoKey || '__repo__');
    const tKey = `${rKey}::${String(runKey || '__run__')}`;
    const curRepo = repoCounts.get(rKey) || 0;
    const curRun = runCounts.get(tKey) || 0;
    if (activeWaiters.size >= maxGlobal) {
      return {
        ok: false,
        statusCode: 429,
        code: 'WAIT_CONCURRENCY_LIMIT',
        limitScope: 'global',
        limit: maxGlobal,
        error: `全局等待连接数已达上限（${maxGlobal}），请稍后重试。`,
      };
    }
    if (curRepo >= maxPerRepo) {
      return {
        ok: false,
        statusCode: 429,
        code: 'WAIT_CONCURRENCY_LIMIT',
        limitScope: 'repo',
        limit: maxPerRepo,
        error: `当前仓库等待连接数已达上限（${maxPerRepo}），请稍后重试。`,
      };
    }
    if (curRun >= maxPerRun) {
      return {
        ok: false,
        statusCode: 429,
        code: 'WAIT_CONCURRENCY_LIMIT',
        limitScope: 'run',
        limit: maxPerRun,
        error: `同一任务并发等待数已达上限（${maxPerRun}），请复用既有等待连接。`,
      };
    }

    let released = false;
    const entry = {
      repoKey: rKey,
      runKey: tKey,
      onTeardown: typeof onTeardown === 'function' ? onTeardown : () => {},
    };
    activeWaiters.add(entry);
    repoCounts.set(rKey, curRepo + 1);
    runCounts.set(tKey, curRun + 1);

    const release = () => {
      if (released) return;
      released = true;
      activeWaiters.delete(entry);
      const nextRepo = (repoCounts.get(rKey) || 1) - 1;
      if (nextRepo <= 0) repoCounts.delete(rKey);
      else repoCounts.set(rKey, nextRepo);
      const nextRun = (runCounts.get(tKey) || 1) - 1;
      if (nextRun <= 0) runCounts.delete(tKey);
      else runCounts.set(tKey, nextRun);
    };

    return { ok: true, release };
  };

  const closeAll = () => {
    shuttingDown = true;
    for (const entry of [...activeWaiters]) {
      try {
        entry.onTeardown();
      } catch {}
    }
  };

  return {
    isShuttingDown,
    getStats,
    acquire,
    closeAll,
  };
}

function deriveStateRevFromRecord(record, fallback = 1) {
  if (Number.isInteger(record?.stateRev) && record.stateRev > 0) return record.stateRev;
  const ts = Date.parse(String(record?.updatedAt || record?.finishedAt || record?.startedAt || record?.createdAt || ''));
  if (Number.isFinite(ts) && ts > 0) return Math.max(1, Math.floor(ts / 1000));
  return fallback;
}

export async function resolvePendingTxnInfoReadOnly({
  workspaceRoot,
  homeDir = null,
  runtimeBaseDir = null,
  txnId = null,
  txnStatus = null,
  runId = null,
  sessionId = null,
} = {}) {
  const cleanTxnId = typeof txnId === 'string' && txnId.trim() ? txnId.trim() : null;
  let resolvedTxnStatus = typeof txnStatus === 'string' && txnStatus.trim() ? txnStatus.trim() : null;
  let pendingTxnId = null;

  try {
    const pc = await readPendingConfirmStore({ workspaceRoot, homeDir, runtimeBaseDir });
    const pendingItems = Array.isArray(pc?.pendingItems) ? pc.pendingItems : [];
    const allItems = Array.isArray(pc?.items) ? pc.items : [];
    const matchedPending = pendingItems.find(it => (
      (cleanTxnId && it?.txnId === cleanTxnId)
      || (runId && (it?.turnId === runId || it?.runId === runId))
    )) || null;
    if (matchedPending) {
      pendingTxnId = matchedPending.txnId || cleanTxnId || null;
      resolvedTxnStatus = 'pending_confirm';
    } else if (cleanTxnId) {
      const matchedAny = allItems.find(it => it && it.txnId === cleanTxnId) || null;
      if (matchedAny?.status) {
        resolvedTxnStatus = String(matchedAny.status);
        if (matchedAny.status === 'pending_confirm') pendingTxnId = cleanTxnId;
      } else if (resolvedTxnStatus === 'pending_confirm') {
        pendingTxnId = cleanTxnId;
      }
    } else if (sessionId && runId) {
      const matchedBySess = pendingItems.find(it => it?.sessionId === sessionId && (it?.turnId === runId || it?.runId === runId)) || null;
      if (matchedBySess) {
        pendingTxnId = matchedBySess.txnId || null;
        resolvedTxnStatus = 'pending_confirm';
      }
    }
  } catch {}

  return {
    pendingTxnId,
    txnStatus: resolvedTxnStatus,
  };
}

export async function findDiskSessionTurnForRunReadOnly({
  workspaceRoot,
  homeDir = null,
  runtimeBaseDir = null,
  runId,
  sessionId = null,
} = {}) {
  const targetRunId = String(runId ?? '').trim();
  if (!targetRunId) return null;
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });

  const inspectSessionFile = async (fileName) => {
    const filePath = join(layout.sessionsDir, fileName);
    try {
      await assertSafePathWithinBase(layout.safeBaseBoundary, filePath);
      const st = await lstat(filePath);
      if (st.isSymbolicLink() || !st.isFile()) return null;
      const doc = JSON.parse(await readFile(filePath, 'utf8'));
      const turns = Array.isArray(doc?.turns) ? doc.turns : [];
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        const turn = turns[i];
        if (turn && turn.runId === targetRunId) {
          const rawStop = String(turn.stopReason || '').trim().toLowerCase();
          const runState = rawStop === 'running'
            ? 'interrupted'
            : turn.aborted
              ? 'aborted'
              : (rawStop === 'end_turn' || rawStop === 'completed' || rawStop === 'permission_denied')
                ? 'completed'
                : (rawStop === 'timeout' || rawStop.endsWith('_timeout'))
                  ? 'timeout'
                  : 'failed';
          return {
            sessionId: doc.sessionId || fileName.replace(/\.json$/, ''),
            repoId: doc.repoId || null,
            rootDigest: doc.rootDigest || layout.rootDigest,
            runId: targetRunId,
            turnIndex: Number.isInteger(turn.turnIndex) ? turn.turnIndex : i,
            runState,
            txnId: turn.txnId || null,
            txnStatus: turn.txnStatus || null,
            updatedAt: turn.finishedAt || doc.updatedAt || turn.at || null,
            turnsCount: turns.length,
          };
        }
      }
    } catch {}
    return null;
  };

  const safeSid = sessionId ? sanitizeSegment(sessionId, '') : '';
  if (safeSid) {
    const hit = await inspectSessionFile(`${safeSid}.json`);
    if (hit) return hit;
  }

  const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    if (safeSid && ent.name === `${safeSid}.json`) continue;
    const hit = await inspectSessionFile(ent.name);
    if (hit) return hit;
  }
  return null;
}

function getRunsWaitController(ctx) {
  if (!ctx.runsWaitController) {
    ctx.runsWaitController = createRunsWaitController();
  }
  return ctx.runsWaitController;
}

function buildReviewRunWaitPayload(revRun, { source, timedOut = false, bootId, repoId }) {
  const status = String(revRun?.status || 'running');
  const isAwaitingConfirm = status === 'awaiting_confirmation';
  const isTerminal = REVIEW_TERMINAL_STATES.has(status);
  const settled = isAwaitingConfirm || isTerminal;
  return {
    ok: true,
    kind: 'review_run',
    source,
    repoId,
    bootId: bootId || null,
    stateRev: deriveStateRevFromRecord(revRun, settled ? 2 : 1),
    runId: revRun.runId,
    runState: status,
    status,
    settled: timedOut ? false : settled,
    terminal: timedOut ? false : isTerminal,
    parked: timedOut ? null : (isAwaitingConfirm ? 'awaiting_confirmation' : null),
    timedOut: Boolean(timedOut),
    errorCode: revRun.errorCode || null,
    archivedReceiptPath: revRun.archivedReceiptPath || null,
    serverTime: new Date().toISOString(),
  };
}

function buildExecRunWaitPayload(snap, { source, timedOut = false, bootId, repoId, pendingTxnId = null, txnStatus = null }) {
  const runState = String(snap?.runState || snap?.status || 'running');
  const isTerminal = Boolean(snap?.terminal ?? TERMINAL_RUN_STATES.has(runState));
  return {
    ok: true,
    kind: 'execution_run',
    source,
    repoId,
    bootId: snap?.bootId || bootId || null,
    stateRev: Number(snap?.stateRev) || (isTerminal ? 2 : 1),
    runId: snap.runId,
    sessionId: snap.sessionId || null,
    runState,
    status: runState,
    lastSeq: Number(snap?.lastSeq) || 0,
    settled: timedOut ? false : isTerminal,
    terminal: timedOut ? false : isTerminal,
    parked: null,
    timedOut: Boolean(timedOut),
    pendingTxnId: pendingTxnId || null,
    txnStatus: txnStatus || null,
    serverTime: new Date().toISOString(),
  };
}

async function sendMaskedWaitJson(ctx, res, statusCode, payload) {
  if (res.writableEnded || res.destroyed) return;
  const extraSecrets = await ctx.getExtraSecrets?.().catch(() => []) || [];
  const safeBody = { ...payload };
  delete safeBody.transcript;
  delete safeBody.snapshot;
  delete safeBody.turns;
  delete safeBody.messages;
  delete safeBody.assistantText;
  delete safeBody.thoughtText;
  sendJson(res, statusCode, maskDeepStringsWithSecrets(safeBody, extraSecrets, 'intranet_private'));
}

async function raceWaitWithQuotaAndRefTimer({
  waitController,
  repoKey,
  runKey,
  timeoutMs,
  waitPromise,
  req,
  res,
}) {
  let finish = null;
  const slot = waitController.acquire({
    repoKey,
    runKey,
    onTeardown: () => finish?.('teardown'),
  });
  if (!slot.ok) return { acquired: false, rejection: slot };

  const outcome = await new Promise(resolveOutcome => {
    let done = false;
    let timer = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      req?.off?.('aborted', onDisconnect);
      res?.off?.('close', onResClose);
      res?.off?.('error', onDisconnect);
      slot.release();
    };

    finish = (reason) => {
      if (done) return;
      done = true;
      cleanup();
      resolveOutcome(reason);
    };

    const onDisconnect = () => finish('disconnect');
    const onResClose = () => {
      if (!res?.writableEnded) finish('disconnect');
    };

    // 严守 REQ-STUDIO-042 铁律：定时器保持 ref（绝不调用 .unref()），并在全部退出路径显式 clearTimeout
    timer = setTimeout(() => finish('timeout'), timeoutMs);
    req?.on?.('aborted', onDisconnect);
    res?.on?.('close', onResClose);
    res?.on?.('error', onDisconnect);

    Promise.resolve(waitPromise).then(
      () => finish('settled'),
      () => finish('settled'),
    );
  });

  return { acquired: true, outcome };
}

export async function handleExecutionRunWait(ctx, req, res, url, record, bootId) {
  const waitController = getRunsWaitController(ctx);
  const timeoutInfo = resolveWaitTimeoutInfo(url.searchParams.get('timeoutMs'));
  const timeoutFields = {
    requestedTimeoutMs: timeoutInfo.requestedTimeoutMs,
    effectiveTimeoutMs: timeoutInfo.effectiveTimeoutMs,
    timeoutClamped: timeoutInfo.timeoutClamped,
  };
  const sendWaitJson = (statusCode, payload) => sendMaskedWaitJson(ctx, res, statusCode, { ...payload, ...timeoutFields });
  if (waitController.isShuttingDown()) {
    await sendWaitJson(503, {
      ok: false,
      code: 'SERVER_SHUTTING_DOWN',
      error: '服务正在停机，已拒绝新的终态等待请求。',
    });
    return;
  }

  const runId = cleanString(url.searchParams.get('runId') || '', 240);
  if (!runId) {
    await sendWaitJson(400, {
      ok: false,
      code: 'RUN_ID_REQUIRED',
      error: '必须提供 runId 参数。',
    });
    return;
  }

  const timeoutMs = timeoutInfo.effectiveTimeoutMs;
  const sessionIdHint = cleanString(url.searchParams.get('sessionId') || '', 240);
  const { storageRoot, expectedDigests } = buildExpectedRepoDigests(ctx, record);

  // 路径 A：托管冷读任务 revrun-*
  if (runId.startsWith('revrun-')) {
    const revRun = await getReviewRunById({
      rootReal: record.realPath,
      runId,
      runtimeBaseDir: ctx.runtimeBaseDir,
      homeDir: ctx.effectiveHomeDir,
    }).catch(() => null);
    if (!revRun || (revRun.repoId && revRun.repoId !== record.id)) {
      await sendWaitJson(404, {
        ok: false,
        code: 'RUN_NOT_FOUND',
        error: `未找到属于当前仓库的运行任务：${runId}`,
      });
      return;
    }

    const revStatus = String(revRun.status || 'running');
    if (revStatus === 'awaiting_confirmation' || REVIEW_TERMINAL_STATES.has(revStatus)) {
      await sendWaitJson(200, buildReviewRunWaitPayload(revRun, {
        source: 'disk_settled',
        bootId,
        repoId: record.id,
      }));
      return;
    }

    const inFlightPromise = waitForReviewRun(runId);
    if (!inFlightPromise) {
      await sendWaitJson(200, buildReviewRunWaitPayload(revRun, {
        source: 'disk_fallback',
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
      waitPromise: inFlightPromise,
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

    const latestRev = await getReviewRunById({
      rootReal: record.realPath,
      runId,
      runtimeBaseDir: ctx.runtimeBaseDir,
      homeDir: ctx.effectiveHomeDir,
    }).catch(() => revRun) || revRun;
    const latestStatus = String(latestRev.status || 'running');
    const nowSettled = latestStatus === 'awaiting_confirmation' || REVIEW_TERMINAL_STATES.has(latestStatus);
    const isTimedOut = waited.outcome === 'timeout' && !nowSettled;
    await sendWaitJson(200, buildReviewRunWaitPayload(latestRev, {
      source: 'memory',
      timedOut: isTimedOut,
      bootId,
      repoId: record.id,
    }));
    return;
  }

  // 路径 A2：受管测试任务 test-*
  if (runId.startsWith('test-')) {
    await handleTestRunWaitBranch({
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
    });
    return;
  }

  // 路径 B：流式执行任务 run-*（优先内存双检，再只读磁盘兜底）
  const liveSnap = ctx.sessionRegistry?.getRunSnapshot?.(runId) || null;
  if (liveSnap) {
    if (!isRunOwnedByRepo(liveSnap, record, expectedDigests)) {
      await sendWaitJson(404, {
        ok: false,
        code: 'RUN_NOT_FOUND',
        error: `未找到属于当前仓库的运行任务：${runId}`,
      });
      return;
    }
    if (liveSnap.terminal) {
      const txnInfo = await resolvePendingTxnInfoReadOnly({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        txnId: liveSnap.txnId,
        txnStatus: liveSnap.txnStatus,
        runId,
        sessionId: liveSnap.sessionId,
      });
      await sendWaitJson(200, buildExecRunWaitPayload(liveSnap, {
        source: 'memory',
        bootId,
        repoId: record.id,
        ...txnInfo,
      }));
      return;
    }

    const waitPromise = ctx.sessionRegistry?.waitForRun?.(runId) || null;
    if (!waitPromise) {
      await sendWaitJson(200, buildExecRunWaitPayload(liveSnap, {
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

    const afterSnap = ctx.sessionRegistry?.getRunSnapshot?.(runId) || liveSnap;
    const isTimedOut = waited.outcome === 'timeout' && !afterSnap.terminal;
    const txnInfo = !isTimedOut
      ? await resolvePendingTxnInfoReadOnly({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          txnId: afterSnap.txnId,
          txnStatus: afterSnap.txnStatus,
          runId,
          sessionId: afterSnap.sessionId,
        })
      : { pendingTxnId: null, txnStatus: null };
    await sendWaitJson(200, buildExecRunWaitPayload(afterSnap, {
      source: 'memory',
      timedOut: isTimedOut,
      bootId,
      repoId: record.id,
      ...txnInfo,
    }));
    return;
  }

  // 内存未命中：尝试只读受控写锁队列记录
  const queuedRes = await getRunStatus({
    repoId: record.id,
    repoRealpath: record.realPath,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
    runId,
  });
  if (queuedRes.statusCode === 200) {
    const runState = String(queuedRes.body?.status || queuedRes.status || 'running');
    const isTerm = TERMINAL_RUN_STATES.has(runState);
    await sendWaitJson(200, {
      ok: true,
      kind: 'queued_run',
      source: 'disk_fallback',
      repoId: record.id,
      bootId,
      stateRev: deriveStateRevFromRecord(queuedRes.body, isTerm ? 2 : 1),
      runId,
      sessionId: queuedRes.body?.sessionId || null,
      runState,
      status: runState,
      lastSeq: Number(queuedRes.body?.lastSeq) || 0,
      settled: isTerm,
      terminal: isTerm,
      parked: null,
      timedOut: false,
      pendingTxnId: null,
      txnStatus: null,
      serverTime: new Date().toISOString(),
    });
    return;
  }

  // 内存未命中：只读扫描本仓会话磁盘轮次兜底（绝不空等、绝不写盘）
  const diskTurn = await findDiskSessionTurnForRunReadOnly({
    workspaceRoot: storageRoot,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
    runId,
    sessionId: sessionIdHint || null,
  });
  if (diskTurn && (!diskTurn.repoId || diskTurn.repoId === record.id)) {
    const txnInfo = await resolvePendingTxnInfoReadOnly({
      workspaceRoot: storageRoot,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      txnId: diskTurn.txnId,
      txnStatus: diskTurn.txnStatus,
      runId,
      sessionId: diskTurn.sessionId,
    });
    const isTerm = TERMINAL_RUN_STATES.has(diskTurn.runState);
    await sendWaitJson(200, {
      ok: true,
      kind: 'execution_run',
      source: 'disk_fallback',
      repoId: record.id,
      bootId,
      stateRev: Math.max(1, Number(diskTurn.turnsCount || 1) + (isTerm ? 1 : 0)),
      runId,
      sessionId: diskTurn.sessionId,
      runState: diskTurn.runState,
      status: diskTurn.runState,
      lastSeq: Number(diskTurn.turnsCount) || 0,
      settled: isTerm,
      terminal: isTerm,
      parked: null,
      timedOut: false,
      ...txnInfo,
      serverTime: new Date().toISOString(),
    });
    return;
  }

  await sendWaitJson(404, {
    ok: false,
    code: 'RUN_NOT_FOUND',
    error: `未找到属于当前仓库的运行任务：${runId}`,
  });
}
