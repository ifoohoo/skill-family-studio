// @requirement REQ-STUDIO-039
// @requirement REQ-STUDIO-041
// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261224-2
// @spec SPEC-STUDIO-20261225-2
// @spec SPEC-STUDIO-20261227
// 受控运行与冷读会话只读轮询/终态等待接口（免锁、严禁轮换 CSRF、跨仓归属 404）与受控取消接口。

import { cleanString } from '../review-state.mjs';
import { getActiveReviewRun, getReviewRunById } from '../review-state/review-runs.mjs';
import { cancelQueuedRun, getRunStatus } from '../runtime-store.mjs';
import { getRepoLiveTestStatus } from '../test-suite-runner.mjs';
import { resolveRequestTestViewMode, sanitizeTestReceiptForView } from '../test-suite-runner/watchdog-and-diagnostics.mjs';
import { isSafeLoopbackOrigin, maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';
import { getExpectedLoopbackPort, requireStrictHost, resolveGuardOrRunRepoRecord } from './routes-v018-shared.mjs';
import {
  buildExpectedRepoDigests,
  handleExecutionRunWait,
  isRunOwnedByRepo,
} from './runs-wait-controller.mjs';

const CANCEL_ROUTE_RE = /^\/api\/studio\/runs\/([^/]+)\/cancel$/;
const TERMINAL_RUN_STATES = new Set([
  'completed', 'succeeded', 'failed', 'aborted', 'canceled', 'cancelled', 'interrupted', 'timeout', 'archived',
]);

function safeDecodeRunId(raw) {
  try {
    return decodeURIComponent(String(raw ?? '')).trim();
  } catch {
    return '';
  }
}

/**
 * SPEC §4.3 只读轮询来源校验（Host 白名单已由 requireStrictHost 校验）：
 * - 携带 Origin 时强制同端口回环；
 * - 省略 Origin 时强制 Sec-Fetch-Site 为 same-origin 或无此头；
 * - 全程只读，严禁消费或轮换 CSRF。
 */
function requireReadOnlyPollingSource(ctx, req, res) {
  const expectedPort = getExpectedLoopbackPort(ctx);
  const hasOrigin = typeof req.headers.origin === 'string' && req.headers.origin.trim() !== '';
  if (hasOrigin) {
    if (!isSafeLoopbackOrigin(req, expectedPort)) {
      sendJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN_ORIGIN',
        error: '已拒绝非同端口本地回环 Origin 来源的只读轮询请求。',
      });
      return false;
    }
    return true;
  }
  const rawFetchSite = req.headers['sec-fetch-site'];
  if (rawFetchSite !== undefined && rawFetchSite !== null && String(rawFetchSite).trim() !== '') {
    const val = String(rawFetchSite).trim().toLowerCase();
    if (val !== 'same-origin') {
      sendJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN_FETCH_SITE',
        error: '省略 Origin 的只读轮询请求仅允许 Sec-Fetch-Site 为 same-origin 或无此头。',
      });
      return false;
    }
  }
  return true;
}

function deriveStateRevFromRecord(record, fallback = 1) {
  if (Number.isInteger(record?.stateRev) && record.stateRev > 0) return record.stateRev;
  const ts = Date.parse(String(record?.updatedAt || record?.finishedAt || record?.startedAt || record?.createdAt || ''));
  if (Number.isFinite(ts) && ts > 0) return Math.max(1, Math.floor(ts / 1000));
  return fallback;
}

export async function handleReadRunsControlRoutes(ctx, req, res, url, pathname, reqMethod) {
  const isExecStatus = pathname === '/api/studio/execution/runs/status';
  const isExecWait = pathname === '/api/studio/execution/runs/wait';
  const isColdReadStatus = pathname === '/api/studio/reviews/cold-read/status';
  const isTestRunStatus = pathname === '/api/studio/tests/runs/status';
  if (!isExecStatus && !isExecWait && !isColdReadStatus && !isTestRunStatus) return false;

  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'GET') {
    sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
    return true;
  }
  if (!requireReadOnlyPollingSource(ctx, req, res)) return true;

  const repoRaw = cleanString(url.searchParams.get('repo') || url.searchParams.get('repoId') || '', 240);
  if (!repoRaw) {
    sendJson(res, 400, { ok: false, code: 'REPO_SCOPE_REQUIRED', error: '必须提供 repo 或 repoId 参数以限定仓库范围。' });
    return true;
  }
  const repoRes = await resolveGuardOrRunRepoRecord(ctx, repoRaw);
  if (!repoRes.ok) {
    sendJson(res, repoRes.statusCode, { ok: false, code: repoRes.code, error: repoRes.error });
    return true;
  }
  const record = repoRes.record;
  const includeTranscript = String(url.searchParams.get('include') || '').trim().toLowerCase() === 'transcript';
  const bootId = ctx.bootId || null;
  const serverTime = new Date().toISOString();

  if (isExecWait) {
    await handleExecutionRunWait(ctx, req, res, url, record, bootId);
    return true;
  }

  if (isTestRunStatus) {
    const viewMode = await resolveRequestTestViewMode(ctx, url);
    const jobIdParam = cleanString(url.searchParams.get('jobId') || '', 240);
    const activeJobs = ctx.testRunner?.listActiveJobs?.(record.id) || [];
    const lookupJobId = jobIdParam || activeJobs[0]?.jobId || '';
    if (lookupJobId) {
      const memJob = ctx.testRunner?.getJob?.(lookupJobId, { viewMode }) || null;
      if (memJob) {
        if (memJob.repoId !== record.id) {
          sendJson(res, 404, { ok: false, code: 'TEST_RUN_NOT_FOUND', error: `未找到属于当前仓库的测试运行任务：${lookupJobId}` });
          return true;
        }
        const safeReceipt = sanitizeTestReceiptForView(memJob.receipt, viewMode);
        sendJson(res, 200, {
          ok: true,
          source: 'memory',
          repoId: record.id,
          bootId: memJob.bootId || bootId,
          receiptBootId: safeReceipt?.bootId || memJob.bootId || null,
          stateRev: Number(memJob.stateRev) || 1,
          jobId: memJob.jobId,
          mode: memJob.mode || null,
          testFile: memJob.testFile || null,
          runState: memJob.status || 'running',
          status: memJob.status || 'running',
          terminal: memJob.status !== 'running',
          lastSeq: Number(memJob.lastSeq) || 0,
          softWarnMs: memJob.softWarnMs ?? null,
          hardIdleKillMs: memJob.hardIdleKillMs ?? null,
          terminationReason: memJob.terminationReason || null,
          runtimeEnvironment: memJob.runtimeEnvironment || safeReceipt?.runtimeEnvironment || null,
          receipt: safeReceipt,
          serverTime,
        });
        return true;
      }
    }

    const storageRoot = ctx.resolveStorageRootForRecord?.(record, true) || record.realPath;
    const draftCtx = await ctx.resolveActiveDraftContext?.({
      storageRoot,
      requestedTrack: url.searchParams.get('track') || null,
      requestedSliceId: url.searchParams.get('sliceId') || null,
      allowAmbiguous: false,
    }).catch(() => ({ track: 'release', sliceId: null, filesDir: null }));
    const liveStatus = await getRepoLiveTestStatus(record, ctx.activeLayout.runtimeDir, {
      track: draftCtx?.track || 'release',
      sliceId: draftCtx?.sliceId || null,
      draftFilesOverlayDir: draftCtx?.filesDir || null,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
      repoId: record.id,
    }).catch(() => null);

    const diskCandidates = [liveStatus?.latestReceipt, liveStatus?.lastPassedReceipt].filter(Boolean);
    const matchedDisk = jobIdParam
      ? diskCandidates.find(r => r?.jobId === jobIdParam && (!r.repoId || r.repoId === record.id)) || null
      : (diskCandidates[0] || null);
    if (jobIdParam && !matchedDisk) {
      sendJson(res, 404, { ok: false, code: 'TEST_RUN_NOT_FOUND', error: `未找到属于当前仓库的测试运行任务：${jobIdParam}` });
      return true;
    }
    const safeDiskReceipt = sanitizeTestReceiptForView(matchedDisk, viewMode);
    sendJson(res, 200, {
      ok: true,
      source: 'disk_receipt',
      repoId: record.id,
      bootId,
      receiptBootId: safeDiskReceipt?.bootId || null,
      stateRev: safeDiskReceipt ? deriveStateRevFromRecord(safeDiskReceipt, 2) : 1,
      jobId: safeDiskReceipt?.jobId || null,
      mode: safeDiskReceipt?.mode || null,
      testFile: safeDiskReceipt?.testFile || null,
      runState: safeDiskReceipt?.status || 'idle',
      status: safeDiskReceipt?.status || 'idle',
      terminal: true,
      lastSeq: Number(safeDiskReceipt?.logLineCount) || 0,
      softWarnMs: null,
      hardIdleKillMs: null,
      terminationReason: safeDiskReceipt?.terminationReason || null,
      runtimeEnvironment: safeDiskReceipt?.runtimeEnvironment || null,
      receipt: safeDiskReceipt,
      serverTime,
    });
    return true;
  }

  if (isExecStatus) {
    const runId = cleanString(url.searchParams.get('runId') || '', 240);
    if (!runId) {
      sendJson(res, 400, { ok: false, code: 'RUN_ID_REQUIRED', error: '必须提供 runId 参数。' });
      return true;
    }
    const { storageRoot, expectedDigests } = buildExpectedRepoDigests(ctx, record);

    // 1. 优先查询流式会话注册中心的实时/近期运行态，并强制校验跨仓归属（不匹配一律 404 RUN_NOT_FOUND）
    const liveSnap = ctx.sessionRegistry?.getRunSnapshot?.(runId) || null;
    if (liveSnap) {
      if (!isRunOwnedByRepo(liveSnap, record, expectedDigests)) {
        sendJson(res, 404, { ok: false, code: 'RUN_NOT_FOUND', error: `未找到属于当前仓库的运行记录：${runId}` });
        return true;
      }
      let snapshot = undefined;
      if (includeTranscript && liveSnap.sessionId && typeof ctx.sessionRegistry?.getSession === 'function') {
        const sess = await ctx.sessionRegistry.getSession({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sessionId: liveSnap.sessionId,
        }).catch(() => null);
        if (sess) {
          const extraSecrets = await ctx.getExtraSecrets?.().catch(() => []) || [];
          snapshot = maskDeepStringsWithSecrets({
            sessionId: sess.sessionId,
            turns: sess.turns || [],
            messages: sess.messages || [],
            assistantText: liveSnap.assistantText || '',
            thoughtText: liveSnap.thoughtText || '',
          }, extraSecrets, 'intranet_private');
        }
      }
      sendJson(res, 200, {
        ok: true,
        repoId: record.id,
        bootId: liveSnap.bootId || bootId,
        stateRev: Number(liveSnap.stateRev) || 1,
        runState: liveSnap.runState || liveSnap.status || 'running',
        status: liveSnap.status || liveSnap.runState || 'running',
        runId: liveSnap.runId,
        sessionId: liveSnap.sessionId || null,
        lastSeq: Number(liveSnap.lastSeq) || 0,
        terminal: Boolean(liveSnap.terminal),
        serverTime,
        ...(snapshot ? { snapshot } : {}),
      });
      return true;
    }

    // 2. 兼容受控写锁队列运行记录（v0.18 契约 + v0.20 bootId/stateRev/terminal 字段）
    const result = await getRunStatus({
      repoId: record.id,
      repoRealpath: record.realPath,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      runId,
    });
    if (result.statusCode !== 200) {
      sendJson(res, result.statusCode || 404, {
        ok: false,
        code: result.code || 'RUN_NOT_FOUND',
        error: result.error || '未找到运行记录。',
      });
      return true;
    }
    const runState = String(result.body?.status || result.status || 'running');
    const stateRev = deriveStateRevFromRecord(result.body, TERMINAL_RUN_STATES.has(runState) ? 2 : 1);
    sendJson(res, 200, {
      ...result.body,
      ok: true,
      repoId: record.id,
      bootId,
      stateRev,
      runState,
      runId,
      sessionId: result.body?.sessionId || null,
      lastSeq: Number(result.body?.lastSeq) || 0,
      terminal: TERMINAL_RUN_STATES.has(runState),
      serverTime,
    });
    return true;
  }

  // GET /api/studio/reviews/cold-read/status
  const sessionId = cleanString(url.searchParams.get('sessionId') || '', 240);
  const runIdParam = cleanString(url.searchParams.get('runId') || '', 240);
  if (!sessionId && !runIdParam) {
    sendJson(res, 400, { ok: false, code: 'SESSION_ID_REQUIRED', error: '必须提供 sessionId 参数。' });
    return true;
  }
  const { storageRoot, expectedDigests } = buildExpectedRepoDigests(ctx, record);

  const liveByRunId = runIdParam ? (ctx.sessionRegistry?.getRunSnapshot?.(runIdParam) || null) : null;
  if (liveByRunId && !isRunOwnedByRepo(liveByRunId, record, expectedDigests)) {
    sendJson(res, 404, { ok: false, code: 'COLD_READ_SESSION_NOT_FOUND', error: `未找到属于当前仓库的冷读审阅任务：${runIdParam}` });
    return true;
  }
  const liveBySession = (!liveByRunId && sessionId)
    ? (ctx.sessionRegistry?.getLatestRunForSession?.(sessionId) || null)
    : null;
  if (liveBySession && !isRunOwnedByRepo(liveBySession, record, expectedDigests)) {
    sendJson(res, 404, { ok: false, code: 'COLD_READ_SESSION_NOT_FOUND', error: `未找到属于当前仓库的冷读审阅会话：${sessionId}` });
    return true;
  }
  const liveRun = liveByRunId || liveBySession || null;
  if (liveRun) {
    let snapshot = undefined;
    if (includeTranscript && liveRun.sessionId && typeof ctx.sessionRegistry?.getSession === 'function') {
      const sess = await ctx.sessionRegistry.getSession({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        sessionId: liveRun.sessionId,
      }).catch(() => null);
      if (sess) {
        const extraSecrets = await ctx.getExtraSecrets?.().catch(() => []) || [];
        snapshot = maskDeepStringsWithSecrets({
          sessionId: sess.sessionId,
          turns: sess.turns || [],
          messages: sess.messages || [],
        }, extraSecrets, 'intranet_private');
      }
    }
    sendJson(res, 200, {
      ok: true,
      repoId: record.id,
      bootId: liveRun.bootId || bootId,
      stateRev: Number(liveRun.stateRev) || 1,
      runState: liveRun.runState || liveRun.status || 'running',
      runId: liveRun.runId || null,
      sessionId: liveRun.sessionId || sessionId || null,
      lastSeq: Number(liveRun.lastSeq) || 0,
      terminal: Boolean(liveRun.terminal),
      serverTime,
      ...(snapshot ? { snapshot } : {}),
    });
    return true;
  }

  // 磁盘会话兜底（含守护进程重启后自愈终态，严格只读）
  if (sessionId && typeof ctx.sessionRegistry?.getSession === 'function') {
    const diskSession = await ctx.sessionRegistry.getSession({
      workspaceRoot: storageRoot,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      sessionId,
    }).catch(() => null);
    if (diskSession && (!diskSession.repoId || diskSession.repoId === record.id)) {
      const turns = Array.isArray(diskSession.turns) ? diskSession.turns : [];
      const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
      const rawStop = String(lastTurn?.stopReason || '').trim().toLowerCase();
      // 若磁盘记录仍标为 running 但内存已无活跃 run（守护进程重启），按自愈终态 interrupted 返回
      const runState = !lastTurn
        ? 'idle'
        : rawStop === 'running'
          ? 'interrupted'
          : lastTurn.aborted
            ? 'aborted'
            : rawStop === 'end_turn' || rawStop === 'completed' || rawStop === 'permission_denied'
              ? 'completed'
              : 'failed';
      const terminal = TERMINAL_RUN_STATES.has(runState);
      const extraSecrets = includeTranscript ? (await ctx.getExtraSecrets?.().catch(() => []) || []) : [];
      sendJson(res, 200, {
        ok: true,
        repoId: record.id,
        bootId,
        stateRev: Math.max(1, turns.length + (terminal ? 1 : 0)),
        runState,
        runId: lastTurn?.runId || null,
        sessionId: diskSession.sessionId,
        lastSeq: turns.length,
        terminal,
        serverTime,
        ...(includeTranscript
          ? {
              snapshot: maskDeepStringsWithSecrets({
                sessionId: diskSession.sessionId,
                turns: diskSession.turns || [],
                messages: diskSession.messages || [],
              }, extraSecrets, 'intranet_private'),
            }
          : {}),
      });
      return true;
    }
  }

  // 受管 ReviewRun 兜底（优先按 runId 精确查询，严禁调用会写盘的 ensureRecoveredForRoot）
  const revLookupId = runIdParam || sessionId;
  const matchedReviewRun = revLookupId
    ? await getReviewRunById({
        rootReal: record.realPath,
        runId: revLookupId,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
      }).catch(() => null)
    : null;
  const activeReviewRun = matchedReviewRun
    || await getActiveReviewRun({
      rootReal: record.realPath,
      repoId: record.id,
      runtimeBaseDir: ctx.runtimeBaseDir,
      homeDir: ctx.effectiveHomeDir,
    }).catch(() => null);
  if (
    activeReviewRun
    && (!activeReviewRun.repoId || activeReviewRun.repoId === record.id)
    && (activeReviewRun.runId === sessionId || activeReviewRun.runId === runIdParam)
  ) {
    const runState = String(activeReviewRun.status || 'running');
    const terminal = TERMINAL_RUN_STATES.has(runState);
    sendJson(res, 200, {
      ok: true,
      repoId: record.id,
      bootId,
      stateRev: deriveStateRevFromRecord(activeReviewRun, 1),
      runState,
      runId: activeReviewRun.runId,
      sessionId: sessionId || activeReviewRun.runId,
      lastSeq: Array.isArray(activeReviewRun.attempts) ? activeReviewRun.attempts.length : 0,
      terminal,
      serverTime,
    });
    return true;
  }

  sendJson(res, 404, {
    ok: false,
    code: 'COLD_READ_SESSION_NOT_FOUND',
    error: `未找到属于当前仓库的冷读审阅会话：${sessionId || runIdParam}`,
  });
  return true;
}

export async function handlePostRunsControlRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  const match = CANCEL_ROUTE_RE.exec(pathname);
  if (!match) return false;
  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'POST') {
    sendJson(res, 405, { ok: false, code: 'METHOD_POST_ONLY', error: '仅支持 POST 请求。' });
    return true;
  }
  if (!mut.requireV1Csrf()) return true;
  const runId = safeDecodeRunId(match[1]);
  if (!runId) {
    sendJson(res, 400, { ok: false, code: 'RUN_ID_REQUIRED', error: '缺少合法的 runId。', ...mut.issueNextCsrfFields() });
    return true;
  }
  const queryRepo = url.searchParams.has('repo')
    ? cleanString(url.searchParams.get('repo'), 240)
    : null;
  const bodyRepoId = mut.body && Object.hasOwn(mut.body, 'repoId')
    ? cleanString(mut.body.repoId, 240)
    : null;
  if (queryRepo && bodyRepoId && queryRepo !== bodyRepoId) {
    sendJson(res, 400, {
      ok: false,
      code: 'REPO_SCOPE_CONFLICT',
      error: 'query repo 与 body repoId 同时出现且不一致。',
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const repoRaw = queryRepo || bodyRepoId || '';
  if (!repoRaw) {
    sendJson(res, 400, {
      ok: false,
      code: 'REPO_SCOPE_REQUIRED',
      error: '调用受控取消接口必须显式提供 query repo 或 body repoId 之一。',
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const repoRes = await resolveGuardOrRunRepoRecord(ctx, repoRaw);
  if (!repoRes.ok) {
    sendJson(res, repoRes.statusCode, {
      ok: false,
      code: repoRes.code,
      error: repoRes.error,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const record = repoRes.record;
  const result = await cancelQueuedRun({
    repoId: record.id,
    repoRealpath: record.realPath,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
    runId,
  });
  const payload = {
    ...(result.body || {}),
    ...mut.issueNextCsrfFields(),
  };
  if (result.statusCode >= 400) {
    payload.ok = false;
    payload.code = result.code || payload.code || 'RUN_NOT_CANCELABLE';
    payload.error = result.error || '取消请求被拒绝。';
    if (result.status) payload.status = result.status;
  }
  sendJson(res, result.statusCode || 500, payload);
  return true;
}
