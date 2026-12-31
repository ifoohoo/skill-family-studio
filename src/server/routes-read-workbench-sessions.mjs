// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027
// 工作台会话、流订阅、接力包、任务编排、事务租约、澄清态与退回样本只读路由。

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultWriteLeaseManager, listTransactions, readTransactionFileDiff, readTransactionRecord } from '../execution-txn-manager.mjs';
import { cleanString } from '../review-state.mjs';
import {
  assertSafePathWithinBase,
  listReturnSamples,
  readPendingConfirmStore,
  readUiState,
} from '../runtime-store.mjs';
import { isZeroPathPendingItem } from '../runtime-store/pending-confirm-batch.mjs';
import { buildTaskSessionOrchestration } from '../task-session-binding.mjs';
import { listLocalReceiptCandidates } from '../test-suite-runner/local-receipt-candidates.mjs';
import { collectSessionFleet } from '../session-fleet.mjs';
import { subscribeExecutionJob } from '../guided-workbench.mjs';
import { listExploreMentions } from '../stage-pipeline.mjs';
import { listSessionSummaries } from '../stage-pipeline/session-registry-store.mjs';
import {
  isSafeLoopbackHost,
  isSafeLoopbackOrigin,
  loadHandoffCollectorOptional,
  maskDeepStringsWithSecrets,
  sendJson,
} from './http-security.mjs';

function synthesizeLiveTxnStatus(txnId, { pendingByTxnId, txnByTxnId, fallbackStatus = null }) {
  const cleanId = String(txnId || '').trim();
  if (!cleanId) return fallbackStatus || null;
  const pendingItem = pendingByTxnId.get(cleanId) || null;
  const txnRec = txnByTxnId.get(cleanId) || null;
  const txnStatusRaw = String(txnRec?.status || '').trim().toLowerCase();
  const pendingStatusRaw = String(pendingItem?.status || '').trim().toLowerCase();
  const clearReasonRaw = String(pendingItem?.clearReason || '').trim().toLowerCase();

  if (txnStatusRaw === 'no_changes') return 'no_changes';
  if (txnStatusRaw === 'rolled_back') return 'rolled_back';
  if (txnStatusRaw === 'discarded') return 'discarded';
  if (txnStatusRaw === 'partially_discarded') return 'partially_discarded';
  if (pendingStatusRaw === 'confirmed') return 'confirmed';
  if (pendingStatusRaw === 'cleared') {
    if (clearReasonRaw === 'no_changes' || clearReasonRaw === 'zero_path_empty_txn') return 'no_changes';
    if (clearReasonRaw === 'rolled_back') return 'rolled_back';
    return 'discarded';
  }
  if (pendingStatusRaw === 'pending_confirm') {
    return isZeroPathPendingItem(pendingItem) ? 'no_changes' : 'pending_confirm';
  }
  if (pendingStatusRaw === 'superseded') return 'superseded';
  if (txnStatusRaw === 'confirmed') return 'confirmed';
  if (txnStatusRaw === 'aborted') return 'aborted';
  if (txnStatusRaw) return txnStatusRaw;
  return fallbackStatus || null;
}

async function enrichSessionPayloadWithLiveTxnStatus(payload, { storageRoot, homeDir = null, runtimeBaseDir = null } = {}) {
  if (!payload || typeof payload !== 'object' || !storageRoot) return payload;
  const txnIds = new Set();
  const collectFromList = list => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const tid = typeof item?.txnId === 'string' ? item.txnId.trim() : '';
      if (tid) txnIds.add(tid);
    }
  };
  collectFromList(payload.turns);
  collectFromList(payload.messages);
  if (payload.session && typeof payload.session === 'object') {
    collectFromList(payload.session.turns);
    collectFromList(payload.session.messages);
  }
  if (txnIds.size === 0) return payload;

  const pendingRes = await readPendingConfirmStore({
    workspaceRoot: storageRoot,
    homeDir,
    runtimeBaseDir,
  }).catch(() => ({ items: [] }));
  const pendingByTxnId = new Map();
  for (const item of pendingRes?.items || []) {
    const tid = typeof item?.txnId === 'string' ? item.txnId.trim() : '';
    if (tid) pendingByTxnId.set(tid, item);
  }
  const txnByTxnId = new Map();
  await Promise.all([...txnIds].map(async tid => {
    const rec = await readTransactionRecord({
      rootReal: storageRoot,
      homeDir,
      runtimeBaseDir,
      txnId: tid,
    }).catch(() => null);
    if (rec && typeof rec === 'object') txnByTxnId.set(tid, rec);
  }));

  const enrichList = list => (
    Array.isArray(list)
      ? list.map(entry => {
          const tid = typeof entry?.txnId === 'string' ? entry.txnId.trim() : '';
          if (!tid) return entry;
          const liveStatus = synthesizeLiveTxnStatus(tid, {
            pendingByTxnId,
            txnByTxnId,
            fallbackStatus: entry.txnStatus || null,
          });
          const txnRec = txnByTxnId.get(tid) || null;
          const outOfScope = Array.isArray(entry.restoredOutOfScopeFiles) && entry.restoredOutOfScopeFiles.length > 0
            ? entry.restoredOutOfScopeFiles
            : (Array.isArray(txnRec?.restoredOutOfScopeFiles) ? txnRec.restoredOutOfScopeFiles : null);
          const outOfScopeAlert = Boolean(entry.outOfScopeWriteAlert || txnRec?.outOfScopeWriteAlert || (outOfScope && outOfScope.length > 0));
          return {
            ...entry,
            ...(liveStatus ? { txnStatus: liveStatus } : {}),
            ...(outOfScope && outOfScope.length > 0 ? { restoredOutOfScopeFiles: outOfScope, outOfScopeWriteAlert: outOfScopeAlert } : {}),
            versionLockRefreshWarning: txnRec?.versionLockRefreshWarning || entry.versionLockRefreshWarning || null,
            versionLockValidationErrors: Array.isArray(txnRec?.versionLockValidationErrors)
              ? txnRec.versionLockValidationErrors
              : (Array.isArray(entry.versionLockValidationErrors) ? entry.versionLockValidationErrors : []),
            versionLockErrorCount: Number(txnRec?.versionLockErrorCount ?? entry.versionLockErrorCount ?? 0) || 0,
          };
        })
      : list
  );

  const next = { ...payload };
  if (Array.isArray(next.turns)) next.turns = enrichList(next.turns);
  if (Array.isArray(next.messages)) next.messages = enrichList(next.messages);
  if (next.session && typeof next.session === 'object') {
    next.session = {
      ...next.session,
      ...(Array.isArray(next.session.turns) ? { turns: enrichList(next.session.turns) } : {}),
      ...(Array.isArray(next.session.messages) ? { messages: enrichList(next.session.messages) } : {}),
    };
  }
  return next;
}

export async function handleReadWorkbenchSessionRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/execution/stream') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
      if (!isSafeLoopbackOrigin(req, expectedPort)) {
        sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_read_workbench_sessions_1', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的 SSE 流订阅。' });
        return;
      }
      const jobId = String(url.searchParams.get('jobId') || '').trim();
      const lastEventId = req.headers['last-event-id']
        ?? url.searchParams.get('Last-Event-ID')
        ?? url.searchParams.get('lastEventId')
        ?? null;
      const sub = jobId
        ? subscribeExecutionJob(jobId, res, { lastEventId, req })
        : { ok: false, statusCode: 404, i18nKey: 'server.error.routes_read_workbench_sessions_2', i18nParams: {  }, error: '缺少执行任务编号 jobId。' };
      if (!sub.ok) {
        sendJson(res, sub.statusCode || 404, { ok: false, ...(sub.i18nKey ? { i18nKey: sub.i18nKey, i18nParams: sub.i18nParams || {} } : (sub.error ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sub.error } } : { i18nKey: 'server.error.execution_job_not_found', i18nParams: { jobId } })), error: sub.error || `未找到指定的执行任务：${jobId}` });
      }
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/stream') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
      if (!isSafeLoopbackOrigin(req, expectedPort)) {
        sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_read_workbench_sessions_3', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的探索流订阅。' });
        return;
      }
      const sessionId = url.searchParams.get('sessionId') || null;
      const runId = String(url.searchParams.get('runId') || '').trim();
      const lastEventId = req.headers['last-event-id']
        ?? url.searchParams.get('Last-Event-ID')
        ?? url.searchParams.get('lastEventId')
        ?? null;
      const sub = runId
        ? ctx.sessionRegistry.subscribeStream({ sessionId, runId, req, res, lastEventId })
        : { ok: false, statusCode: 404, i18nKey: 'server.error.routes_read_workbench_sessions_4', i18nParams: {  }, error: '缺少流式运行编号 runId。' };
      if (!sub.ok) {
        sendJson(res, sub.statusCode || 404, { ok: false, ...(sub.i18nKey ? { i18nKey: sub.i18nKey, i18nParams: sub.i18nParams || {} } : (sub.error ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sub.error } } : { i18nKey: 'server.error.stream_run_not_found', i18nParams: { runId } })), error: sub.error || `未找到指定的流式运行：${runId}` });
      }
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/mentions') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const mentionsRes = await listExploreMentions({
        workspaceRoot: target.targetRepoReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        catalog: target.catalog,
        q: url.searchParams.get('q') || '',
        limit: url.searchParams.get('limit') || 20,
      });
      sendJson(res, 200, mentionsRes);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/session') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
      let storageRoot = ctx.activeRootReal;
      if (rawRepoParam !== null && rawRepoParam.trim()) {
        const cat = await ctx.getCatalog(false);
        const rec = cat?.byId?.get(rawRepoParam.trim()) || null;
        if (!rec) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: rawRepoParam.trim() }, error: `未找到指定的技能族仓库：${rawRepoParam.trim()}` });
          return;
        }
        storageRoot = ctx.resolveStorageRootForRecord(rec, true);
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const sessionId = url.searchParams.get('sessionId') || null;
      const sessOut = typeof ctx.ops.readExploreClarifySession === 'function'
        ? await ctx.ops.readExploreClarifySession({
            workspaceRoot: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sessionId,
            extraSecrets,
          })
        : await ctx.readUnifiedClarifyStateForRoot({ storageRoot, sessionId });
      if (sessOut && sessOut.ok !== false && sessOut.sessionId && typeof ctx.sessionRegistry?.getSession === 'function') {
        const fullSessionDoc = await ctx.sessionRegistry.getSession({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sessionId: sessOut.sessionId,
        }).catch(() => null);
        if (fullSessionDoc?.coldReviewMeta) {
          sessOut.coldReviewMeta = fullSessionDoc.coldReviewMeta;
        }
      }
      const enrichedSessOut = await enrichSessionPayloadWithLiveTxnStatus(sessOut, {
        storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      sendJson(res, 200, maskDeepStringsWithSecrets(enrichedSessOut, extraSecrets, 'intranet_private'));
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/handoff') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const reqHandoffId = cleanString(url.searchParams.get('id') || url.searchParams.get('handoffId') || '', 120);
      const collector = await loadHandoffCollectorOptional();
      let bundle = null;
      if (collector && typeof collector.readHandoffBundle === 'function') {
        bundle = await collector.readHandoffBundle({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          handoffId: reqHandoffId || null,
        }).catch(err => {
          if (err?.statusCode === 404 || err?.code === 'ENOENT') return null;
          throw err;
        });
      }
      if (!bundle) {
        await assertSafePathWithinBase(ctx.activeLayout.safeBaseBoundary, ctx.activeLayout.handoffsDir);
        let targetHandoffFile = null;
        if (reqHandoffId) {
          if (!/^[A-Za-z0-9._-]+$/.test(reqHandoffId) || reqHandoffId.includes('..')) {
            sendJson(res, 400, { ok: false, code: 'INVALID_HANDOFF_ID', i18nKey: 'server.error.routes_read_workbench_sessions_5', i18nParams: { p1: reqHandoffId }, error: `非法的接力标识：${reqHandoffId}` });
            return;
          }
          targetHandoffFile = join(ctx.activeLayout.handoffsDir, `${reqHandoffId}.json`);
        } else {
          const entries = await readdir(ctx.activeLayout.handoffsDir, { withFileTypes: true }).catch(() => []);
          const jsonFiles = [];
          for (const ent of entries) {
            if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
            const p = join(ctx.activeLayout.handoffsDir, ent.name);
            const st = await lstat(p).catch(() => null);
            if (st && st.isFile() && !st.isSymbolicLink()) {
              jsonFiles.push({ path: p, mtimeMs: st.mtimeMs });
            }
          }
          jsonFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
          targetHandoffFile = jsonFiles[0]?.path || null;
        }
        if (targetHandoffFile) {
          try {
            const safePath = await assertSafePathWithinBase(ctx.activeLayout.safeBaseBoundary, targetHandoffFile);
            const st = await lstat(safePath);
            if (st.isSymbolicLink()) {
              sendJson(res, 400, { ok: false, code: 'SYMLINK_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_sessions_6', i18nParams: {  }, error: '接力包路径严禁为符号链接。' });
              return;
            }
            bundle = JSON.parse(await readFile(safePath, 'utf8'));
          } catch (err) {
            if (err?.code !== 'ENOENT') throw err;
          }
        }
      }
      if (!bundle) {
        if (!reqHandoffId) {
          sendJson(res, 200, {
            ok: true,
            empty: true,
            notFound: true,
            bundle: null,
            i18nKey: 'server.error.routes_read_workbench_sessions_7', i18nParams: {  }, error: '当前工作区暂无待接入的外部会话上下文。',
          });
          return;
        }
        sendJson(res, 404, {
          ok: false,
          code: 'HANDOFF_NOT_FOUND',
          i18nKey: 'server.error.routes_read_workbench_sessions_8', i18nParams: { p1: reqHandoffId }, error: `未找到指定的接力上下文：${reqHandoffId}`,
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        ...bundle,
        schemaVersion: bundle.schemaVersion || 'handoff-bundle@1',
        handoffStatus: bundle.handoffStatus || 'pending_intake',
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/tests/local-receipt-candidates') {
    await (async () => {
      if (reqMethod !== 'GET') {
        sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
        return;
      }
      const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
      if (!isSafeLoopbackHost(req)) {
        sendJson(res, 403, { ok: false, code: 'LOOPBACK_HOST_REQUIRED', error: '已拒绝非本地回环 Host 请求。' });
        return;
      }
      if (!isSafeLoopbackOrigin(req, expectedPort)) {
        sendJson(res, 403, { ok: false, code: 'LOOPBACK_ORIGIN_REQUIRED', error: '已拒绝非同端口本地回环 Origin 来源的请求。' });
        return;
      }
      if (String(req.headers['x-studio-request'] ?? '').trim() !== '1') {
        sendJson(res, 403, { ok: false, code: 'X_STUDIO_REQUEST_REQUIRED', error: '候选列表接口必须携带 X-Studio-Request: 1。' });
        return;
      }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      const uiStateNow = uiStateCheck?.state || {};
      const lockedReadonly = uiStateNow.consumerLockMode === 'locked_consumer'
        || uiStateNow.entryRole === 'colleague'
        || uiStateNow.previewRole === 'colleague';
      if (lockedReadonly) {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', candidates: [], items: [], error: '当前为只读消费视角，禁止读取候选收据。' });
        return;
      }
      const paramKeys = [...url.searchParams.keys()];
      const allowedKeys = new Set(['repo', 'repoId']);
      const repoParamRaw = url.searchParams.get('repoId') ?? url.searchParams.get('repo');
      const repoParam = String(repoParamRaw || '').trim();
      const repoBoth = url.searchParams.has('repo') && url.searchParams.has('repoId')
        ? String(url.searchParams.get('repo') || '').trim() === String(url.searchParams.get('repoId') || '').trim()
        : true;
      if (
        paramKeys.some(k => !allowedKeys.has(k))
        || !repoBoth
        || !repoParam
        || repoParam.length > 240
        || repoParam.startsWith('/')
        || /[\\\u0000\r\n]|\.\./.test(repoParam)
      ) {
        sendJson(res, 400, { ok: false, code: 'INVALID_REPO_ID', candidates: [], items: [], error: '候选列表仅接受受管仓库编号参数，不接受任意路径。' });
        return;
      }
      const catalog = await ctx.getCatalog(false).catch(() => null);
      const record = catalog?.byId?.get(repoParam) || null;
      if (!record) {
        sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', candidates: [], items: [], error: '未找到指定的受管仓库。' });
        return;
      }
      try {
        const candidates = await listLocalReceiptCandidates({ repoReal: record.realPath });
        sendJson(res, 200, { ok: true, repoId: record.id || repoParam, candidates, items: candidates });
      } catch {
        sendJson(res, 500, { ok: false, code: 'CANDIDATE_SCAN_FAILED', candidates: [], items: [], error: '候选收据扫描失败。' });
      }
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/tasks/orchestration') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const catalog = await ctx.getCatalog(false).catch(() => null);
      const reqRepoId = cleanString(url.searchParams.get('repo') || '', 240);
      const targetRec = reqRepoId ? catalog?.byId?.get(reqRepoId) : null;
      if (reqRepoId && !targetRec) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: reqRepoId }, error: `未找到指定仓库：${reqRepoId}` });
        return;
      }
      const targetWorkspaceRoot = targetRec?.realPath || ctx.activeRootReal;
      const fleetPayload = await collectSessionFleet({
        root: targetWorkspaceRoot,
        catalog,
        sandboxActive: Boolean(ctx.sandboxHandle),
        hostHomeDir: ctx.effectiveHostHomeDir,
        env: ctx.env,
      }).catch(() => null);
      const reqHandoffId = cleanString(url.searchParams.get('handoffId') || '', 120);
      let handoffBundle = null;
      if (reqHandoffId && /^[A-Za-z0-9._-]+$/.test(reqHandoffId)) {
        const hp = join(ctx.activeLayout.handoffsDir, `${reqHandoffId}.json`);
        const st = await lstat(hp).catch(() => null);
        if (st && st.isFile() && !st.isSymbolicLink()) {
          handoffBundle = JSON.parse(await readFile(hp, 'utf8'));
        }
      }
      const orchestration = await buildTaskSessionOrchestration({
        workspaceRoot: targetWorkspaceRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        hostHomeDir: ctx.effectiveHostHomeDir,
        catalog,
        env: ctx.env,
        fleetPayload,
        handoffBundle,
      });
      sendJson(res, 200, orchestration);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/status') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const status = defaultWriteLeaseManager.getLeaseStatus(target.storageRoot || ctx.activeRootReal);
      sendJson(res, 200, { ok: true, ...status });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/diff') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_read_workbench_sessions_9', i18nParams: {  }, error: '当前工作区处于部门只读锁定模式（locked_consumer），禁止读取事务源码差异。' });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const diffRes = await readTransactionFileDiff({
        rootReal: target.storageRoot || ctx.activeRootReal,
        txnId: url.searchParams.get('txnId') || '',
        relPath: url.searchParams.get('path') || '',
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
      });
      sendJson(res, 200, maskDeepStringsWithSecrets(diffRes, extraSecrets));
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txns') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiLockCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiLockCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, {
          ok: false,
          code: 'CONSUMER_LOCKED_READONLY',
          i18nKey: 'server.error.routes_read_workbench_sessions_10', i18nParams: {  }, error: '当前工作区处于 locked_consumer 只读锁定态，禁止读取写事务列表。',
        });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const statusFilter = cleanString(url.searchParams.get('status') || '', 64) || null;
      const rawLimit = Number(url.searchParams.get('limit') || 50);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;
      const txns = await listTransactions({
        rootReal: target.storageRoot || ctx.activeRootReal,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
        status: statusFilter,
        limit,
      });
      const pendingRes = await readPendingConfirmStore({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => ({ pendingConfirmCount: 0, pendingItems: [] }));
      const extraSecrets = await ctx.getExtraSecrets().catch(() => []);
      const listedSessions = typeof ctx.sessionRegistry?.listSessionSummaries === 'function'
        ? await ctx.sessionRegistry.listSessionSummaries({
            workspaceRoot: target.storageRoot || ctx.activeRootReal,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          }).catch(() => ({ sessions: [] }))
        : await listSessionSummaries({
            workspaceRoot: target.storageRoot || ctx.activeRootReal,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          }).catch(() => ({ sessions: [] }));
      const sessionTitleById = new Map();
      for (const sess of listedSessions?.sessions || []) {
        const rawTitle = String(sess?.title || sess?.anchor?.title || '').trim().slice(0, 120);
        if (sess?.sessionId && rawTitle) {
          sessionTitleById.set(
            String(sess.sessionId),
            maskDeepStringsWithSecrets(rawTitle, extraSecrets, 'intranet_private'),
          );
        }
      }
      const pendingConfirmItems = (pendingRes.pendingItems || []).map(item => {
        const sid = item?.sessionId ? String(item.sessionId) : '';
        return {
          ...item,
          sessionTitle: sid ? (sessionTitleById.get(sid) || null) : null,
        };
      });
      sendJson(res, 200, {
        ok: true,
        transactions: txns,
        txns,
        count: txns.length,
        pendingConfirmCount: pendingRes.pendingConfirmCount,
        pendingConfirmItems,
      });
      return;
    })();
    return true;
  }

  if (reqMethod === 'GET' && pathname.startsWith('/api/studio/sessions/')) {
    await (async () => {
      const rawSid = pathname.slice('/api/studio/sessions/'.length);
      let sessionId = '';
      try { sessionId = decodeURIComponent(rawSid); } catch { sessionId = ''; }
      if (!sessionId || sessionId.includes('/') || sessionId.includes('\\') || sessionId.includes('..')) {
        sendJson(res, 404, { ok: false, code: 'SESSION_NOT_FOUND', i18nKey: 'server.error.session_not_found', i18nParams: { session: rawSid }, error: `未找到指定的会话：${rawSid}` });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      try {
        const sessionStorageRoot = target.storageRoot || ctx.activeRootReal;
        const rawSessionDoc = await ctx.sessionRegistry.getSession({
          workspaceRoot: sessionStorageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sessionId,
        });
        const sessionDoc = await enrichSessionPayloadWithLiveTxnStatus(rawSessionDoc, {
          storageRoot: sessionStorageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        const extraSecrets = await ctx.getExtraSecrets();
        const payload = maskDeepStringsWithSecrets({ ok: true, session: sessionDoc, ...sessionDoc }, extraSecrets, 'intranet_private');
        sendJson(res, 200, payload);
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 404;
        sendJson(res, status, {
          ok: false,
          code: err?.code || 'SESSION_NOT_FOUND',
          i18nKey: err?.i18nKey || 'server.error.session_not_found', i18nParams: err?.i18nParams || { session: sessionId },
          error: err?.message || `未找到指定的会话：${sessionId}`,
        });
      }
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/sessions') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const summaryMode = url.searchParams.get('summary') === '1' || url.searchParams.get('summary') === 'true';
      const filters = {
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        anchorUid: cleanString(url.searchParams.get('anchorUid') || '', 260) || null,
        role: cleanString(url.searchParams.get('role') || '', 40) || null,
        sliceTrack: cleanString(url.searchParams.get('sliceTrack') || '', 64) || null,
      };
      const listed = summaryMode
        ? (typeof ctx.sessionRegistry?.listSessionSummaries === 'function'
            ? await ctx.sessionRegistry.listSessionSummaries(filters)
            : await listSessionSummaries(filters))
        : await ctx.sessionRegistry.listSessions(filters);
      sendJson(res, 200, maskDeepStringsWithSecrets(listed, extraSecrets, 'intranet_private'));
      return;
    })();
    return true;
  }

  if (reqMethod === 'GET' && pathname === '/api/studio/clarify-state') {
    await (async () => {
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const sliceId = cleanString(url.searchParams.get('sliceId') || 'default', 120) || 'default';
      const extraSecrets = await ctx.getExtraSecrets();
      const unified = await ctx.readUnifiedClarifyStateForRoot({
        storageRoot: target.storageRoot || ctx.activeRootReal,
        sliceId,
      });
      sendJson(res, 200, maskDeepStringsWithSecrets({
        ok: true,
        sliceId: unified.sliceId,
        version: unified.version,
        state: unified.clarifyState,
        clarify: unified.clarify,
        clarifyTreeDraft: unified.clarify,
      }, extraSecrets, 'intranet_private'));
      return;
    })();
    return true;
  }

  if (reqMethod === 'GET' && pathname === '/api/studio/return-samples') {
    await (async () => {
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const includeResolved = url.searchParams.get('includeResolved') === '1' || url.searchParams.get('includeResolved') === 'true';
      const extraSecrets = await ctx.getExtraSecrets();
      const retList = await listReturnSamples({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        includeResolved,
      });
      sendJson(res, 200, maskDeepStringsWithSecrets(retList, extraSecrets, 'intranet_private'));
      return;
    })();
    return true;
  }

  return false;
}
