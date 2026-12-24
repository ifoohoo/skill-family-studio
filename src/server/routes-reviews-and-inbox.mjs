// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 独立路由模块：模型目录懒探测、零历史冷读异构审阅归档、物理隔离盲测/可用性归档与跨仓收件箱直录。

import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { loadExecutionDriver } from '../stage-pipeline/environment.mjs';
import { addCrossRepoInboxIdea } from '../guided-workbench/cross-repo-inbox.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  prepareIsolatedUsabilityWorkspace,
  recordIsolatedUsabilityRun,
} from '../guided-workbench/isolated-blindwalk.mjs';
import {
  archiveIndependentReviewReceipt,
  buildColdReadReviewPrompt,
  extractStudioReviewReceiptBlock,
  snapshotReviewTargetHashes,
} from '../review-state/review-archive.mjs';
import { inspectColdReviewRoundStates } from '../review-state/cold-review-rounds.mjs';
import {
  archiveCompletedReviewRun,
  cancelReviewRun,
  getActiveReviewRun,
  recoverInterruptedReviewRuns,
  startReviewRun,
} from '../review-state/review-runs.mjs';
import { readFileModelProvenance } from '../execution-txn-manager.mjs';
import { readUiState } from '../runtime-store.mjs';
import { maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';

const recoveredRoots = new Set();
const recoveringPromises = new Map();

async function ensureRecoveredForRoot(ctx, repoReal) {
  const key = `${ctx.runtimeBaseDir || ''}::${repoReal}`;
  if (recoveredRoots.has(key)) return;
  let pending = recoveringPromises.get(key);
  if (!pending) {
    pending = recoverInterruptedReviewRuns({
      rootReal: repoReal,
      runtimeBaseDir: ctx.runtimeBaseDir,
      homeDir: ctx.effectiveHomeDir,
    }).catch(() => {}).finally(() => {
      recoveredRoots.add(key);
      recoveringPromises.delete(key);
    });
    recoveringPromises.set(key, pending);
  }
  await pending;
}

function resolveTargetRecord(target, fallbackRootReal) {
  const rec = target.targetRecord || target.record || null;
  const rootReal = target.targetRepoReal || rec?.rootReal || rec?.path || fallbackRootReal;
  return {
    ...(rec || {}),
    rootReal,
    tier: rec?.tier || rec?.repoTier || null,
  };
}

function broadcastReviewRunUpdated(ctx, repoId, run) {
  if (typeof ctx.broadcast !== 'function') return;
  ctx.broadcast('review-run-updated', {
    repoId: repoId || run?.repoId || null,
    run,
    at: new Date().toISOString(),
  });
}

function invalidateRepoCache(ctx, repoReal) {
  if (typeof ctx.invalidateRepoCache === 'function') {
    ctx.invalidateRepoCache(repoReal);
  } else if (ctx.repoCache && typeof ctx.repoCache.clear === 'function') {
    ctx.repoCache.clear();
  } else if (ctx.repoCache && typeof ctx.repoCache === 'object') {
    for (const k of Object.keys(ctx.repoCache)) delete ctx.repoCache[k];
  }
}

async function getSafeExtraSecrets(ctx) {
  return typeof ctx.getExtraSecrets === 'function' ? await ctx.getExtraSecrets().catch(() => []) : [];
}

function isPathWithinBase(baseReal, candidateReal) {
  const rel = relative(baseReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function redactInboxTextForPublicTier(raw, extraSecrets = []) {
  let out = String(raw ?? '').replace(/\u0000/g, '');
  out = maskSensitiveLiterals(out, { extraSecrets, endpointTier: 'public_cloud' });
  return out.replace(/\/Volumes\/[^/\n"']+(?:\/[^\s"']*)?|\/Users\/[^\s"']+|\/home\/[^\s"']+|[A-Za-z]:\\[^\s"']+|~\/[^\s"']+/g, '<PATH>').trim();
}

function mapInboxIdeaForRead(item, { publicTier = true, extraSecrets = [] } = {}) {
  const cleanText = (val, maxLen) => {
    const raw = String(val ?? '').replace(/\s+/g, ' ').trim();
    return (publicTier ? redactInboxTextForPublicTier(raw, extraSecrets) : raw).slice(0, maxLen);
  };
  const id = cleanText(item.id ?? item.ideaId ?? '', 80);
  const title = cleanText(item.title ?? item.text ?? item.summary ?? '', 240);
  const summary = cleanText(item.summary ?? item.context ?? item.body ?? item.description ?? item.text ?? '', 1200);
  const status = cleanText(item.status ?? 'captured', 40) || 'captured';
  const capturedRaw = item.capturedAt ?? item.createdAt ?? item.at ?? null;
  const capturedAt = capturedRaw === null || capturedRaw === undefined ? null : cleanText(capturedRaw, 64) || null;
  const source = cleanText(item.source ?? '', 120) || null;
  const tags = Array.isArray(item.tags) ? item.tags.map(tag => cleanText(tag, 80)).filter(Boolean).slice(0, 24) : [];
  return {
    id, title, summary, status, capturedAt, source, tags,
    ...(item.promotedTo ? { promotedTo: cleanText(item.promotedTo, 120) } : {}),
    ...(item.resolution ? { resolution: cleanText(item.resolution, 80) } : {}),
    ...(item.kind ? { kind: cleanText(item.kind, 40) } : {}),
  };
}

function inboxPathError(message, statusCode, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

async function readManagedRepoInboxItems({ ctx, repoRecord, extraSecrets = [], securityTier = 'public' }) {
  const rawRoot = typeof repoRecord?.realPath === 'string' ? repoRecord.realPath.trim() : '';
  if (!rawRoot) throw inboxPathError('未找到指定的受管仓库。', 404, 'REPO_NOT_FOUND');
  const rootStat = await lstat(rawRoot).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) throw inboxPathError('未找到指定的受管仓库。', 404, 'REPO_NOT_FOUND');
  if (rootStat.isSymbolicLink()) throw inboxPathError('收件箱路径禁止符号链接。', 403, 'SYMLINK_FORBIDDEN');
  const rootReal = await realpath(rawRoot);
  const inboxDir = join(rootReal, '.artifact-inbox');
  const inboxDirStat = await lstat(inboxDir).catch(err => { if (err?.code === 'ENOENT') return null; throw err; });
  if (!inboxDirStat) return { missing: true, items: [] };
  if (inboxDirStat.isSymbolicLink()) throw inboxPathError('收件箱路径禁止符号链接。', 403, 'SYMLINK_FORBIDDEN');
  if (!inboxDirStat.isDirectory()) return { missing: true, items: [] };
  const ideasPath = join(inboxDir, 'ideas.jsonl');
  const ideasStat = await lstat(ideasPath).catch(err => { if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null; throw err; });
  if (!ideasStat) return { missing: true, items: [] };
  if (ideasStat.isSymbolicLink()) throw inboxPathError('收件箱文件禁止为符号链接。', 403, 'SYMLINK_FORBIDDEN');
  if (!ideasStat.isFile()) throw inboxPathError('收件箱 JSONL 存在损坏内容，已拒绝读取。', 422, 'INBOX_JSONL_CORRUPT');
  const ideasReal = await realpath(ideasPath);
  if (!isPathWithinBase(rootReal, ideasReal)) throw inboxPathError('收件箱路径越出受管仓库边界。', 403, 'SYMLINK_FORBIDDEN');
  const rawText = await readFile(ideasReal, 'utf8');
  const publicTier = !['intranet', 'intranet_private'].includes(String(securityTier || 'public'));
  const items = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { throw inboxPathError('收件箱 JSONL 存在任意损坏行，已整份 fail-closed 拒止读取。', 422, 'INBOX_JSONL_CORRUPT'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw inboxPathError('收件箱 JSONL 存在任意损坏行，已整份 fail-closed 拒止读取。', 422, 'INBOX_JSONL_CORRUPT');
    items.push(mapInboxIdeaForRead(parsed, { publicTier, extraSecrets }));
  }
  return { missing: false, items, publicTier };
}

async function sendMaskedRunError(ctx, mut, res, err) {
  const statusCode = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
    ? err.statusCode
    : 500;
  const extraSecrets = await getSafeExtraSecrets(ctx);
  const masked = maskDeepStringsWithSecrets({
    ok: false,
    code: err?.code || 'REVIEW_RUN_ERROR',
    ...(err?.i18nKey ? { i18nKey: err.i18nKey, i18nParams: err.i18nParams || {} } : (err?.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message } } : { i18nKey: 'server.error.review_run_failed', i18nParams: {} })),
    error: err?.message || '受管独立审阅任务执行失败。',
  }, extraSecrets);
  sendJson(res, statusCode, { ...masked, ...mut.issueNextCsrfFields() });
}

export async function handleReadReviewsAndModelsRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/inbox/list') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', items: [], error: '仅支持 GET 请求。' }); return; }
      // 角色先行判定（防探测）：locked_consumer 与同事只读视角一律 403、零条目且绝不泄漏任何路径。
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
        sendJson(res, 403, {
          ok: false,
          code: 'CONSUMER_LOCKED_READONLY',
          items: [],
          i18nKey: 'server.error.inbox_consumer_locked_readonly', i18nParams: {},
          error: '当前为只读消费视角，禁止读取收件箱条目。',
        });
        return;
      }
      const paramKeys = [...url.searchParams.keys()];
      const allowedKeys = new Set(['repo', 'repoId']);
      const repoParamRaw = url.searchParams.get('repoId') ?? url.searchParams.get('repo');
      const repoParam = String(repoParamRaw || '').trim();
      const repoBoth = url.searchParams.has('repo') && url.searchParams.has('repoId')
        ? (String(url.searchParams.get('repo') || '').trim() === String(url.searchParams.get('repoId') || '').trim())
        : true;
      if (
        paramKeys.some(k => !allowedKeys.has(k))
        || !repoBoth
        || !repoParam
        || repoParam.length > 240
        || repoParam.startsWith('/')
        || /[\\\u0000\r\n]|\.\./.test(repoParam)
      ) {
        sendJson(res, 400, {
          ok: false,
          code: 'INVALID_REPO_ID',
          items: [],
          i18nKey: 'server.error.inbox_invalid_repo_id', i18nParams: {},
          error: '收件箱列表仅接受受管仓库编号（repoId），不接受路径参数。',
        });
        return;
      }
      const catalog = await ctx.getCatalog(false).catch(() => null);
      const repoRecord = catalog?.byId?.get(repoParam) || null;
      if (!repoRecord) {
        sendJson(res, 404, {
          ok: false,
          code: 'REPO_NOT_FOUND',
          items: [],
          i18nKey: 'server.error.inbox_repo_not_found', i18nParams: {},
          error: '未找到指定的受管仓库。',
        });
        return;
      }
      const securityTier = String(uiStateNow.securityTier || 'public');
      try {
        const extraSecrets = await getSafeExtraSecrets(ctx);
        const result = await readManagedRepoInboxItems({ ctx, repoRecord, extraSecrets, securityTier });
        sendJson(res, 200, {
          ok: true,
          repoId: repoRecord.id || repoParam,
          securityTier,
          readonly: true,
          items: result.items,
          count: result.items.length,
          missing: result.missing === true,
          upstreamGap: 'artifact-graph inbox resolve/reject',
        });
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 422;
        const code = err?.code || 'INBOX_JSONL_CORRUPT';
        sendJson(res, status, {
          ok: false,
          code,
          items: [],
          ...(code === 'INBOX_JSONL_CORRUPT'
            ? { i18nKey: 'server.error.inbox_jsonl_corrupt', i18nParams: {}, error: '收件箱 JSONL 存在损坏行，已拒绝读取。' }
            : (err?.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message }, error: err.message } : { error: '读取收件箱失败。' })),
        });
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/env/models') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_reviews_and_inbox_1', i18nParams: {  }, error: '只读锁定消费态（locked_consumer）禁止探测受管模型目录。' });
        return;
      }
      const hostId = String(url.searchParams.get('hostId') || 'antigravity').trim();
      const forceRefresh = url.searchParams.get('refresh') === '1';
      const driver = await loadExecutionDriver();
      const out = typeof driver?.listHostModels === 'function'
        ? await driver.listHostModels(hostId, { forceRefresh, env: process.env })
        : { ok: true, hostId, models: [], degraded: true, i18nKey: 'server.error.routes_reviews_and_inbox_2', i18nParams: {  }, note: '当前驱动不支持模型目录探测' };
      sendJson(res, out.ok ? 200 : 400, out);
    })();
    return true;
  }

  if (pathname === '/api/studio/reviews/runs/active') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_reviews_and_inbox_3', i18nParams: {  }, error: '只读锁定消费态（locked_consumer）禁止访问受管独立审阅运行态。' });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: null,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}` });
        return;
      }
      const repoRecord = resolveTargetRecord(target, ctx.activeRootReal);
      const repoId = repoRecord.id || null;
      await ensureRecoveredForRoot(ctx, repoRecord.rootReal);
      const run = await getActiveReviewRun({
        rootReal: repoRecord.rootReal,
        repoId,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
      });
      const extraSecrets = await getSafeExtraSecrets(ctx);
      const maskedRun = run ? maskDeepStringsWithSecrets(run, extraSecrets) : null;
      sendJson(res, 200, { ok: true, repoId: repoId || maskedRun?.repoId || null, run: maskedRun });
    })();
    return true;
  }
  if (pathname === '/api/studio/reviews/round-states') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_reviews_and_inbox_4', i18nParams: {  }, error: '只读锁定消费态（locked_consumer）禁止查询冷读轮次账本。' });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: null,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}` });
        return;
      }
      const targetRepoReal = target.targetRepoReal || ctx.activeRootReal;
      const rawPaths = url.searchParams.getAll('path').flatMap(v => String(v || '').split(',')).map(s => s.trim()).filter(Boolean);
      if (rawPaths.length === 0) {
        sendJson(res, 200, { ok: true, mixedModes: false, batchReviewMode: 'full_cold_read', statesByPath: {}, orderedStates: [] });
        return;
      }
      try {
        const snapshots = await snapshotReviewTargetHashes(targetRepoReal, rawPaths);
        const roundStates = await inspectColdReviewRoundStates({
          repoReal: targetRepoReal,
          targetSnapshots: snapshots,
          runtimeBaseDir: ctx.runtimeBaseDir,
          homeDir: ctx.effectiveHomeDir,
        });
        sendJson(res, 200, { ok: true, ...roundStates });
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        sendJson(res, status, { ok: false, code: err?.code || 'ROUND_STATES_FAILED', ...(err?.i18nKey ? { i18nKey: err.i18nKey, i18nParams: err.i18nParams || {} } : (err?.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message } } : { i18nKey: 'server.error.round_states_failed', i18nParams: {} })), error: err?.message || '查询冷读轮次失败' });
      }
    })();
    return true;
  }

  return false;
}

export async function handlePostReviewsAndInboxRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/reviews/start-cold-review') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('发起零历史冷读独立审阅')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const targetRepoReal = target.targetRepoReal || ctx.activeRootReal;
      const snapshots = await snapshotReviewTargetHashes(targetRepoReal, mut.body.targetPaths || []);
      const roundStates = await inspectColdReviewRoundStates({
        repoReal: targetRepoReal,
        targetSnapshots: snapshots,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
      });
      if (roundStates.mixedModes) {
        sendJson(res, 409, {
          ok: false,
          code: 'MIXED_REVIEW_MODES_REQUIRE_SPLIT',
          i18nKey: 'server.error.routes_reviews_and_inbox_5', i18nParams: {  }, error: '当前选中文档混杂了全量冷读（第 1 至 3 轮）与定点复核（第 4 轮起），请拆分为同模式批次分别发起。',
          roundStates,
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const provenance = await readFileModelProvenance({
        rootReal: targetRepoReal,
        relPaths: snapshots.map(s => s.relPath),
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
      });
      const prompt = buildColdReadReviewPrompt({
        targetSnapshots: snapshots,
        reviewFocus: mut.body.reviewFocus || '',
        roundStates,
      });
      sendJson(res, 200, {
        ok: true,
        coldReadReadonly: true,
        reviewMode: roundStates.batchReviewMode,
        coldReadRound: roundStates.batchColdReadRound,
        roundStates,
        targetSnapshots: snapshots,
        observedAuthorModelFamilies: provenance.authorFamilies,
        prompt,
        ...mut.issueNextCsrfFields(),
      });
    })();
    return true;
  }

  if (pathname === '/api/studio/reviews/archive-receipt') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('归档独立审阅收据')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const receiptPayload = mut.body.receiptPayload
        || (typeof mut.body.assistantText === 'string' ? extractStudioReviewReceiptBlock(mut.body.assistantText) : null);
      const targetRepoReal = target.targetRepoReal || ctx.activeRootReal;
      const repoRecord = resolveTargetRecord(target, ctx.activeRootReal);
      const boundSessionId = typeof mut.body.sessionId === 'string' ? mut.body.sessionId.trim() : '';
      let boundSession = null;
      if (boundSessionId) {
        boundSession = await ctx.sessionRegistry.getSession({
          workspaceRoot: target.storageRoot || targetRepoReal || ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sessionId: boundSessionId,
        });
      }
      const out = await archiveIndependentReviewReceipt({
        repoReal: targetRepoReal,
        slug: mut.body.slug,
        reviewerHostId: mut.body.reviewerHostId || 'unknown',
        reviewerModelId: mut.body.reviewerModelId || null,
        reviewerResolvedFamily: mut.body.reviewerResolvedFamily || null,
        reviewerResolvedLineage: mut.body.reviewerResolvedLineage || null,
        sessionReadOnlyVerified: mut.body.sessionReadOnlyVerified === true,
        sessionZeroWriteVerified: mut.body.sessionZeroWriteVerified === true,
        targetSnapshots: mut.body.targetSnapshots || [],
        sessionId: boundSessionId || null,
        boundSession,
        receiptPayload,
        hitlConfirmed: mut.body.hitlConfirmed === true,
        partialPassedOnly: mut.body.partialPassedOnly === true,
        expectedPassedPaths: Array.isArray(mut.body.expectedPassedPaths) ? mut.body.expectedPassedPaths : null,
        repoTier: target.targetRecord?.repoTier || target.targetRecord?.tier || mut.body.repoTier || null,
        externalAuthorAttestation: mut.body.externalAuthorAttestation || null,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
      });
      invalidateRepoCache(ctx, targetRepoReal);
      if (typeof ctx.broadcast === 'function') {
        ctx.broadcast('catalog-change', {
          repoId: repoRecord.id || null,
          path: out?.relPath || null,
          at: new Date().toISOString(),
        });
      }
      sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/blindwalk/start-isolated') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('制备物理隔离盲测或文档可用性工作区')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      await ctx.assertReviewGateClear({
        record: target.targetRecord,
        repoReal: target.targetRepoReal,
        storageRoot: target.storageRoot,
        actionLabel: '启动物理隔离体验或文档盲测',
      });
      const prepared = await prepareIsolatedUsabilityWorkspace({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        mode: mut.body.mode || 'blindwalk_zero_prior',
        previewUrl: mut.body.previewUrl || mut.body.targetUrl || '',
        taskBrief: mut.body.taskBrief || '',
      });
      const extraSecrets = await ctx.getExtraSecrets();
      const maskedPrepared = maskDeepStringsWithSecrets(prepared, extraSecrets);
      sendJson(res, 200, {
        ...maskedPrepared,
        isolatedWorkDir: prepared.isolatedWorkDir,
        addDirs: prepared.addDirs,
        ...mut.issueNextCsrfFields(),
      });
    })();
    return true;
  }

  if (pathname === '/api/studio/blindwalk/record-run') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('登记隔离盲测或文档可用性运行收据')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      await ctx.assertReviewGateClear({
        record: target.targetRecord,
        repoReal: target.targetRepoReal,
        storageRoot: target.storageRoot,
        actionLabel: '登记隔离盲测运行收据',
      });
      const out = await recordIsolatedUsabilityRun({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        mode: mut.body.mode || 'blindwalk_zero_prior',
        verdict: mut.body.verdict || 'PASS',
        p0Count: mut.body.p0Count ?? mut.body.openFindingsCount ?? 0,
        p1Count: mut.body.p1Count || 0,
        summary: mut.body.summary || '',
        skillMdSha256: mut.body.skillMdSha256 || null,
        uiSourceDigest: mut.body.uiSourceDigest || null,
        guideSha256: mut.body.guideSha256 || null,
        hitlConfirmed: mut.body.hitlConfirmed === true,
      });
      sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/inbox/add') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('向关联仓跨仓登记收件箱条目')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('targetRepo') ?? url.searchParams.get('repo'),
        bodyRepo: mut.body.targetRepoId ?? mut.body.targetRepo ?? mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.target_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到目标关联仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const out = await addCrossRepoInboxIdea({
        targetRepoReal: target.targetRepoReal || ctx.activeRootReal,
        allowedRoots: [ctx.activeRootReal, target.targetRepoReal, ...(ctx.allowedRoots || [])].filter(Boolean),
        title: mut.body.title || '',
        body: mut.body.body || mut.body.description || '',
        sourceRepoId: mut.body.sourceRepoId || '',
        kind: mut.body.kind || 'bug',
        extraSecrets,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/reviews/runs/start') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('启动受管独立审阅任务')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const repoRecord = resolveTargetRecord(target, ctx.activeRootReal);
      const broadcastRepoId = repoRecord.id || null;
      try {
        await ensureRecoveredForRoot(ctx, repoRecord.rootReal);
        const run = await startReviewRun({
          repoRecord,
          targetPaths: Array.isArray(mut.body.targetPaths) ? mut.body.targetPaths : [],
          reviewerHostId: mut.body.reviewerHostId,
          reviewerModelId: mut.body.reviewerModelId || null,
          selectionPolicy: mut.body.selectionPolicy || 'auto_policy',
          reviewFallbacks: Array.isArray(mut.body.reviewFallbacks) ? mut.body.reviewFallbacks : [],
          reviewFocus: mut.body.reviewFocus || '',
          slug: mut.body.slug || null,
          externalAuthorAttestation: mut.body.externalAuthorAttestation || null,
          hitlConfirmed: mut.body.hitlConfirmed === true,
          sandboxMockFault: mut.body.sandboxMockFault ?? null,
          runtimeBaseDir: ctx.runtimeBaseDir,
          homeDir: ctx.effectiveHomeDir,
          onUpdate: nextRun => broadcastReviewRunUpdated(ctx, broadcastRepoId, nextRun),
        });
        const extraSecrets = await getSafeExtraSecrets(ctx);
        sendJson(res, 200, {
          ok: true,
          run: maskDeepStringsWithSecrets(run, extraSecrets),
          ...mut.issueNextCsrfFields(),
        });
      } catch (err) {
        await sendMaskedRunError(ctx, mut, res, err);
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/reviews/runs/cancel') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('取消受管独立审阅任务')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const runId = String(mut.body.runId || '').trim();
      if (!runId) {
        sendJson(res, 400, { ok: false, code: 'MISSING_RUN_ID', i18nKey: 'server.error.routes_reviews_and_inbox_6', i18nParams: {  }, error: '缺少要取消的审阅任务编号（runId）。', ...mut.issueNextCsrfFields() });
        return;
      }
      const repoRecord = resolveTargetRecord(target, ctx.activeRootReal);
      const broadcastRepoId = repoRecord.id || null;
      try {
        const run = await cancelReviewRun({
          rootReal: repoRecord.rootReal,
          runId,
          runtimeBaseDir: ctx.runtimeBaseDir,
          homeDir: ctx.effectiveHomeDir,
          onUpdate: nextRun => broadcastReviewRunUpdated(ctx, broadcastRepoId, nextRun),
        });
        const extraSecrets = await getSafeExtraSecrets(ctx);
        sendJson(res, 200, {
          ok: true,
          run: maskDeepStringsWithSecrets(run, extraSecrets),
          ...mut.issueNextCsrfFields(),
        });
      } catch (err) {
        await sendMaskedRunError(ctx, mut, res, err);
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/reviews/runs/archive') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('归档受管独立审阅结果')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const runId = String(mut.body.runId || '').trim();
      if (!runId) {
        sendJson(res, 400, { ok: false, code: 'MISSING_RUN_ID', i18nKey: 'server.error.routes_reviews_and_inbox_7', i18nParams: {  }, error: '缺少要归档的审阅任务编号（runId）。', ...mut.issueNextCsrfFields() });
        return;
      }
      const repoRecord = resolveTargetRecord(target, ctx.activeRootReal);
      const broadcastRepoId = repoRecord.id || null;
      try {
        const result = await archiveCompletedReviewRun({
          repoRecord,
          runId,
          slug: mut.body.slug || null,
          hitlConfirmed: typeof mut.body.hitlConfirmed === 'boolean' ? mut.body.hitlConfirmed : true,
          partialPassedOnly: mut.body.partialPassedOnly === true,
          expectedPassedPaths: Array.isArray(mut.body.expectedPassedPaths) ? mut.body.expectedPassedPaths : null,
          externalAuthorAttestation: mut.body.externalAuthorAttestation ?? null,
          repoTier: repoRecord.tier || null,
          runtimeBaseDir: ctx.runtimeBaseDir,
          homeDir: ctx.effectiveHomeDir,
        });
        invalidateRepoCache(ctx, repoRecord.rootReal);
        const effectiveRepoId = broadcastRepoId || result?.run?.repoId || null;
        broadcastReviewRunUpdated(ctx, effectiveRepoId, result.run);
        if (typeof ctx.broadcast === 'function') {
          ctx.broadcast('catalog-change', {
            repoId: effectiveRepoId,
            path: result?.relPath || null,
            at: new Date().toISOString(),
          });
        }
        const extraSecrets = await getSafeExtraSecrets(ctx);
        const maskedResult = maskDeepStringsWithSecrets(result, extraSecrets);
        sendJson(res, 200, { ok: true, ...maskedResult, ...mut.issueNextCsrfFields() });
      } catch (err) {
        await sendMaskedRunError(ctx, mut, res, err);
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/reviews/round-states') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_reviews_and_inbox_4', i18nParams: {  }, error: '只读锁定消费态（locked_consumer）禁止查询冷读轮次账本。' });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: null,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}` });
        return;
      }
      const targetRepoReal = target.targetRepoReal || ctx.activeRootReal;
      const rawPaths = url.searchParams.getAll('path').flatMap(v => String(v || '').split(',')).map(s => s.trim()).filter(Boolean);
      if (rawPaths.length === 0) {
        sendJson(res, 200, { ok: true, mixedModes: false, batchReviewMode: 'full_cold_read', statesByPath: {}, orderedStates: [] });
        return;
      }
      try {
        const snapshots = await snapshotReviewTargetHashes(targetRepoReal, rawPaths);
        const roundStates = await inspectColdReviewRoundStates({
          repoReal: targetRepoReal,
          targetSnapshots: snapshots,
          runtimeBaseDir: ctx.runtimeBaseDir,
          homeDir: ctx.effectiveHomeDir,
        });
        sendJson(res, 200, { ok: true, ...roundStates });
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        sendJson(res, status, { ok: false, code: err?.code || 'ROUND_STATES_FAILED', ...(err?.i18nKey ? { i18nKey: err.i18nKey, i18nParams: err.i18nParams || {} } : (err?.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message } } : { i18nKey: 'server.error.round_states_failed', i18nParams: {} })), error: err?.message || '查询冷读轮次失败' });
      }
    })();
    return true;
  }

  return false;
}
