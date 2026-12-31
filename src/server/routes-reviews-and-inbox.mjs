// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 独立路由模块：模型目录懒探测、零历史冷读异构审阅归档、物理隔离盲测/可用性归档与跨仓收件箱直录。

import path from 'node:path';
import { loadExecutionDriver } from '../stage-pipeline/environment.mjs';
import { addCrossRepoInboxIdea } from '../guided-workbench/cross-repo-inbox.mjs';
import {
  prepareIsolatedUsabilityWorkspace,
  recordIsolatedUsabilityRun,
} from '../guided-workbench/isolated-blindwalk.mjs';
import {
  archiveIndependentReviewReceipt,
  assertNoArtifactInboxTargets,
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
import { readManagedRepoInboxItems } from './inbox-read-helpers.mjs';

const recoveredRoots = new Set();
const recoveringPromises = new Map();
const envModelsInFlight = new Map();
export const DEFAULT_ENV_MODEL_PROBE_TIMEOUT_MS = 12_000;
const DEFAULT_DRIVER_MODEL_PROBE_TIMEOUT_MS = 10_000;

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
    runId: run?.runId || null,
    status: run?.status || null,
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
          readonly: !ctx.activeWritable || lockedReadonly || repoRecord.configStatus === 'unconfigured',
          items: result.items,
          count: result.items.length,
          skippedMalformedCount: result.skippedMalformedCount || 0,
          missing: result.missing === true,
          supportsResolveReject: true,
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
      const hasOverrideTimeout = Number.isInteger(ctx.pipelineOverrides?.modelProbeTimeoutMs) && ctx.pipelineOverrides.modelProbeTimeoutMs > 0;
      const timeoutMs = hasOverrideTimeout
        ? ctx.pipelineOverrides.modelProbeTimeoutMs
        : DEFAULT_ENV_MODEL_PROBE_TIMEOUT_MS;
      const driverTimeoutMs = hasOverrideTimeout ? timeoutMs : DEFAULT_DRIVER_MODEL_PROBE_TIMEOUT_MS;
      const managedCacheFilePath = ctx.runtimeBaseDir
        ? path.join(ctx.runtimeBaseDir, 'host-models-cache.json')
        : (ctx.effectiveHomeDir ? path.join(ctx.effectiveHomeDir, '.skill-family-studio', 'host-models-cache.json') : null);
      const flightKey = `${ctx.bootId || 'studio'}:${hostId}`;
      let inflight = envModelsInFlight.get(flightKey);
      if (!inflight) {
        inflight = (async () => {
          const customListFn = typeof ctx.ops?.listHostModels === 'function' ? ctx.ops.listHostModels : null;
          const driver = customListFn ? null : await loadExecutionDriver();
          const listFn = customListFn || (typeof driver?.listHostModels === 'function' ? driver.listHostModels : null);
          if (!listFn) {
            return {
              ok: true,
              hostId,
              models: [],
              degraded: true,
              timedOut: false,
              cachedFallback: false,
              cachedAt: null,
              i18nKey: 'server.error.routes_reviews_and_inbox_2',
              i18nParams: {},
              note: '当前驱动不支持模型目录探测',
            };
          }
          let timer = null;
          try {
            const rawRes = await Promise.race([
              Promise.resolve().then(() => listFn(hostId, {
                forceRefresh,
                env: ctx.env || process.env,
                timeoutMs: driverTimeoutMs,
                cacheFilePath: managedCacheFilePath,
                runtimeBaseDir: ctx.runtimeBaseDir || null,
              })),
              new Promise(resolveTimeout => {
                timer = setTimeout(() => {
                  resolveTimeout({
                    ok: true,
                    hostId,
                    source: 'probe_timeout',
                    degraded: true,
                    timedOut: true,
                    cachedFallback: false,
                    cachedAt: null,
                    models: [{ id: '', label: '跟随宿主默认模型', family: null, tierHint: 'default' }],
                    warning: `模型列表探测超过 ${timeoutMs}ms 硬超时，已降级返回默认模型选项。`,
                  });
                }, timeoutMs);
                timer.unref?.();
              }),
            ]);
            if (rawRes && typeof rawRes === 'object') {
              return {
                ...rawRes,
                cachedFallback: Boolean(rawRes.cachedFallback),
                cachedAt: rawRes.cachedAt ?? null,
              };
            }
            return rawRes;
          } finally {
            if (timer) clearTimeout(timer);
          }
        })();
        envModelsInFlight.set(flightKey, inflight);
        inflight.finally(() => {
          if (envModelsInFlight.get(flightKey) === inflight) {
            envModelsInFlight.delete(flightKey);
          }
        });
      }
      const out = await inflight;
      sendJson(res, out?.ok === false ? 400 : 200, out);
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
        const snapshots = await snapshotReviewTargetHashes(targetRepoReal, rawPaths, { maxTargets: 100 });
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
      try {
        await assertNoArtifactInboxTargets(targetRepoReal, [
          ...(Array.isArray(mut.body.targetPaths) ? mut.body.targetPaths : (mut.body.targetPaths ? [mut.body.targetPaths] : [])),
          ...(Array.isArray(mut.body.targetSnapshots) ? mut.body.targetSnapshots : []),
          ...(Array.isArray(mut.body.reviewTargets) ? mut.body.reviewTargets : []),
        ]);
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 403;
        sendJson(res, status, {
          ok: false,
          code: err?.code || 'ARTIFACT_INBOX_PATH_FORBIDDEN',
          i18nKey: 'server.error.artifact_inbox_path_forbidden',
          i18nParams: {},
          error: err?.message || '审阅入口禁止访问项目收件箱路径。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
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
        targetSnapshots: snapshots, reviewFocus: mut.body.reviewFocus || '', roundStates,
        repoReal: targetRepoReal, hostId: mut.body.hostId || mut.body.reviewerHostId || null,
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
      try {
        await assertNoArtifactInboxTargets(targetRepoReal, [
          ...(Array.isArray(mut.body.targetSnapshots) ? mut.body.targetSnapshots : []),
          ...(Array.isArray(mut.body.targetPaths) ? mut.body.targetPaths : (mut.body.targetPaths ? [mut.body.targetPaths] : [])),
          ...(Array.isArray(mut.body.reviewTargets) ? mut.body.reviewTargets : []),
        ]);
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 403;
        sendJson(res, status, {
          ok: false,
          code: err?.code || 'ARTIFACT_INBOX_PATH_FORBIDDEN',
          i18nKey: 'server.error.artifact_inbox_path_forbidden',
          i18nParams: {},
          error: err?.message || '审阅入口禁止访问项目收件箱路径。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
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
        repoId: repoRecord.id || null,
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
        partialOnly: mut.body.partialOnly !== undefined ? mut.body.partialOnly === true : undefined,
        expectedPaths: mut.body.expectedPaths !== undefined ? mut.body.expectedPaths : undefined,
        expectedPassedPaths: Array.isArray(mut.body.expectedPassedPaths) ? mut.body.expectedPassedPaths : null,
        turnId: mut.body.turnId || null,
        receiptDigest: mut.body.receiptDigest || null,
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
      const registeredRepoRoots = [
        ctx.activeRootReal,
        target.targetRepoReal,
        ...(Array.isArray(ctx.allowedRoots) ? ctx.allowedRoots : []),
        ...(target.catalog?.byId ? [...target.catalog.byId.values()].map(r => r?.realPath || r?.rootReal || r?.path).filter(Boolean) : []),
      ].filter(Boolean);
      const extraSecrets = await ctx.getExtraSecrets();
      const prepared = await prepareIsolatedUsabilityWorkspace({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        repoId: target.targetRecord?.id || null,
        mode: mut.body.mode || 'blindwalk_zero_prior',
        previewUrl: mut.body.previewUrl || mut.body.targetUrl || '',
        taskBrief: mut.body.taskBrief || '',
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
        registeredRepoRoots,
        extraSecrets,
      });
      const maskedPrepared = maskDeepStringsWithSecrets(prepared, extraSecrets);
      sendJson(res, 200, {
        ...maskedPrepared,
        isolatedToken: prepared.isolatedToken,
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
        isolatedToken: mut.body.isolatedToken ?? null,
        sessionId: mut.body.sessionId ?? null,
        runId: mut.body.runId ?? null,
        verdict: mut.body.verdict ?? null,
        p0Count: mut.body.p0Count ?? mut.body.openFindingsCount ?? 0,
        p1Count: mut.body.p1Count || 0,
        summary: mut.body.summary || '',
        skillMdSha256: mut.body.skillMdSha256 || null,
        uiSourceDigest: mut.body.uiSourceDigest || null,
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
      if (typeof ctx.broadcast === 'function') {
        ctx.broadcast('catalog-change', {
          action: 'inbox-add',
          repoId: target.targetRecord?.id || target.record?.id || target.repoId || null,
          at: new Date().toISOString(),
        });
      }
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
      const broadcastRepoId = repoRecord.id || target.repoId || target.catalog?.primaryRepoId || null;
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
      const broadcastRepoId = repoRecord.id || target.repoId || target.catalog?.primaryRepoId || null;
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
      const broadcastRepoId = repoRecord.id || target.repoId || target.catalog?.primaryRepoId || null;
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
    sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {}, error: '仅支持 GET 请求。' });
    return true;
  }

  return false;
}
