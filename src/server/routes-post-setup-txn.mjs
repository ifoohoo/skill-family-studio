// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU022
// @scenario S-023
// @scenario S-027

/**
 * 引导安装与智能体修订事务确认/回退 POST 路由处理。
 */

import { defaultWriteLeaseManager, readTransactionRecord, updateTransactionConfirmMetadata } from '../execution-txn-manager.mjs';
import { assertTxnRollbackPathsSafe, discardTransactionAndCleanup } from '../execution-txn-manager/txn-cli.mjs';
import { buildSetupInstallPlan } from '../setup-installer.mjs';
import { probeHostsIsolated } from '../setup-advisor.mjs';
import {
  applyDecisionMutation,
  cleanString,
  qualifyRepoTargetId,
  readStudioReviewStore,
  splitQualifiedTargetId,
  writeStudioReviewStore,
} from '../review-state.mjs';
import {
  analyzeSupersededPendingConfirms,
  computePathDigest,
  confirmPendingTransaction,
  pruneSupersededPendingConfirms,
  readUiState,
} from '../runtime-store.mjs';
import {
  analyzeStalePendingTransactions,
  applyManualBatchSignoff,
  previewManualBatchSignoff,
  pruneStalePendingTransactions,
} from '../runtime-store/confirm-samples.mjs';
import { refreshRepoVersionLockIfPresent } from '../requirements-manager/mutations.mjs';
import { maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';

const CLIENT_REVIEW_BYPASS_EXACT_KEYS = new Set([
  'skipReview', 'bypassReview', 'forceApprove', 'autoApprove',
  'skipReviewRevert', 'skipRevert', 'forcePreserveApproved', 'forceApproveReview',
]);

function rejectClientReviewBypassFlags(mut, res) {
  const body = mut?.body && typeof mut.body === 'object' ? mut.body : {};
  const hitKeys = Object.keys(body).filter(key => (
    CLIENT_REVIEW_BYPASS_EXACT_KEYS.has(key)
    || /^(?:skip|bypass|force|auto).*(?:review|approve|revert)/i.test(key)
  ));
  if (hitKeys.length === 0) return false;
  sendJson(res, 400, {
    ok: false,
    code: 'CLIENT_REVIEW_BYPASS_FORBIDDEN',
    i18nKey: 'server.error.dynamic_detail',
    i18nParams: { detail: `服务端拒绝客户端免审/跳过审阅回退开关：${hitKeys.join('、')}。` },
    error: `服务端拒绝客户端免审/跳过审阅回退开关：${hitKeys.join('、')}。`,
    ...mut.issueNextCsrfFields(),
  });
  return true;
}

export async function handlePostSetupTxnRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/setup/install-plan') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', i18nKey: 'server.error.routes_post_setup_txn_1', i18nParams: {  }, error: '当前处于只读锁定模式，禁止预览或执行组件安装。' });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('生成组件安装计划')) return;
      const envState = await ctx.ops.getStudioEnvironmentState({
        root: ctx.activeRoot,
        scanRoots: ctx.activeScanRoots,
        writable: ctx.activeWritable,
        homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
        effectiveHomeDir: ctx.effectiveHomeDir ?? null,
        runtimeBaseDir: ctx.runtimeBaseDir,
        env: ctx.env,
        fallbackPreferences: typeof ctx.lastValidPreferences === 'object' ? ctx.lastValidPreferences : null,
        preferredHostIdOverride: ctx.activePreferredHostId || undefined,
      });
      const preEntry = await ctx.ops.inspectPreEntryReadiness({
        root: ctx.activeRootReal,
        env: ctx.env,
        homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
        effectiveHostId: envState?.effectiveHostId || null,
        preferredHostId: envState?.preferredHostId || ctx.activePreferredHostId || 'auto',
        cliEnvInitScript: envState?.cliEnvInitScript || '',
        probeHostsFn: () => (
          ctx.env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !ctx.pipelineOverrides?.probeAvailableHosts
            ? probeHostsIsolated({ homeDir: ctx.effectiveHomeDir ?? ctx.homeDir, env: ctx.env, disableGlobalFallbacks: true, cliEnvInitScript: envState?.cliEnvInitScript || '' })
            : ctx.ops.probeAvailableHosts({ homeDir: ctx.effectiveHomeDir ?? ctx.homeDir, env: ctx.env, cliEnvInitScript: envState?.cliEnvInitScript || '' })
        ),
      });
      const plan = ctx.setupInstaller.registerPlan(buildSetupInstallPlan({
        hostId: preEntry?.pluginClosure?.hostId || envState?.effectiveHostId || null,
        pluginClosure: preEntry?.pluginClosure || null,
        rootDigest: ctx.activeRootDigest,
        includeRecommended: mut.body.includeRecommended === true,
        selectedCliId: typeof mut.body.selectedCliId === 'string' ? mut.body.selectedCliId : 'claude-code',
      }));
      sendJson(res, 200, {
        ...maskDeepStringsWithSecrets(plan, ctx.cachedSecretLiterals, 'intranet_private'),
        preEntryReadiness: maskDeepStringsWithSecrets(preEntry, ctx.cachedSecretLiterals, 'intranet_private'),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/setup/install') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', i18nKey: 'server.error.routes_post_setup_txn_2', i18nParams: {  }, error: '当前处于只读锁定模式，禁止执行组件安装。' });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('执行组件一键安装')) return;
      const started = ctx.setupInstaller.startInstall({
        planDigest: mut.body.planDigest,
        rootDigest: ctx.activeRootDigest,
        itemIds: Array.isArray(mut.body.itemIds) ? mut.body.itemIds : undefined,
        hitlConfirmed: mut.body.hitlConfirmed === true,
        homeDir: ctx.effectiveHomeDir,
        baseEnv: ctx.env,
      });
      sendJson(res, 202, {
        ok: true,
        runId: started.runId,
        state: started.state,
        items: started.items,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/setup/install/cancel') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', i18nKey: 'server.error.routes_post_setup_txn_3', i18nParams: {  }, error: '当前处于只读锁定模式。' });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('取消组件安装')) return;
      const st = ctx.setupInstaller.cancel();
      sendJson(res, 200, { ...st, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/confirm') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('确认采纳智能体修订事务')) return;
      if (rejectClientReviewBypassFlags(mut, res)) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const txnRec = mut.body.txnId
        ? await readTransactionRecord({
            rootReal: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            txnId: mut.body.txnId,
          }).catch(() => null)
        : null;
      const isIncompleteTxn = Boolean(
        txnRec && (txnRec.timedOut === true || txnRec.status === 'timed_out' || txnRec.status === 'blocked'),
      );
      const confirmRes = await confirmPendingTransaction({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        txnId: mut.body.txnId,
        paths: Array.isArray(mut.body.paths) ? mut.body.paths : null,
      });
      const approvedTargets = [];
      const allowAutoApprove = !isIncompleteTxn;
      const wantApproveTargets = !allowAutoApprove
        ? []
        : (Array.isArray(mut.body.approveTargets)
            ? mut.body.approveTargets.map(String).filter(Boolean)
            : (mut.body.approveReviews === true && Array.isArray(confirmRes.item?.reviewTargets)
                ? confirmRes.item.reviewTargets
                : []));
      if (wantApproveTargets.length > 0) {
        await ctx.enqueueWrite(async () => {
          const cat = await ctx.getCatalog(false).catch(() => null);
          const fb = cat ? ctx.getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
          const revStore = await readStudioReviewStore(ctx.activeRoot, {
            reviewsPath: ctx.reviewsPath,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            legacyFallbackRoot: fb.legacyFallbackRoot,
            defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
          });
          const repoIdForApprove = target.targetRecord?.id || cat?.primaryRepoId || null;
          const keysToApprove = new Set();
          for (const rawTarget of wantApproveTargets) {
            const rawParsed = splitQualifiedTargetId(rawTarget);
            let matchedExisting = false;
            for (const existingKey of Object.keys(revStore.decisions || {})) {
              const kp = splitQualifiedTargetId(existingKey);
              if (
                existingKey === rawTarget
                || (kp.rawTarget === rawParsed.rawTarget && (!rawParsed.repoId || !kp.repoId || kp.repoId === rawParsed.repoId))
              ) {
                keysToApprove.add(existingKey);
                matchedExisting = true;
              }
            }
            if (!matchedExisting) {
              keysToApprove.add(qualifyRepoTargetId(repoIdForApprove, rawTarget));
            }
          }
          if (mut.body.approveReviews === true && mut.body.txnId) {
            for (const [existingKey, dec] of Object.entries(revStore.decisions || {})) {
              if (dec && (dec.pendingRevisionTxnId === mut.body.txnId || dec.lastCommittedTxnId === mut.body.txnId)) {
                keysToApprove.add(existingKey);
              }
            }
          }
          for (const qKey of keysToApprove) {
            try {
              const prevDec = revStore.decisions?.[qKey];
              const priorDecisionStatus = prevDec?.priorDecisionStatus || prevDec?.status || 'pending';
              const mutated = applyDecisionMutation(
                revStore,
                { target: qKey, status: 'approved', pendingRevisionRunId: null, pendingRevisionTxnId: null },
                { repoId: null, priorDecisionStatus },
              );
              approvedTargets.push(mutated.decision.target);
            } catch {}
          }
          if (approvedTargets.length > 0) {
            await writeStudioReviewStore(ctx.activeRoot, revStore, {
              reviewsPath: ctx.reviewsPath,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
          }
        });
      }
      const hasManagedTxnChanges = Boolean(
        txnRec
        && (
          (Array.isArray(txnRec.changes) && txnRec.changes.length > 0)
          || (Array.isArray(txnRec.restoredDerivedFiles) && txnRec.restoredDerivedFiles.length > 0)
        ),
      );
      let versionLockRefreshed = false;
      let versionLockRefreshWarning = null;
      let versionLockValidationErrors = [];
      let versionLockErrorCount = 0;
      if (confirmRes?.found === true && hasManagedTxnChanges) {
        try {
          const writtenRelPaths = [
            ...(Array.isArray(txnRec.changes) ? txnRec.changes.map(ch => ch?.relPath) : []),
            ...(Array.isArray(txnRec.restoredDerivedFiles) ? txnRec.restoredDerivedFiles : []),
          ].filter(Boolean);
          await ctx.enqueueWrite(async () => {
            const refreshed = await refreshRepoVersionLockIfPresent(storageRoot, {
              writtenRelPaths,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              repoId: target.targetRecord?.id || null,
              skipCausalBookkeeping: Boolean(txnRec?.outOfScopeWriteAlert || txnRec?.sourceMutationAlert),
              validateGraphBeforeRefresh: true,
              extraSecrets: await ctx.getExtraSecrets().catch(() => []),
              onRelockWarning: (warning) => { versionLockRefreshWarning = String(warning || ''); },
              onValidationErrors: (errors, count) => {
                versionLockValidationErrors = Array.isArray(errors) ? errors : [];
                versionLockErrorCount = Number(count) || versionLockValidationErrors.length;
              },
            });
            versionLockRefreshed = Boolean(refreshed);
          }, { rootReal: storageRoot, owner: 'txn-confirm-refresh-lock' });
        } catch (err) {
          versionLockRefreshed = false;
          versionLockRefreshWarning = String(err?.message || err || 'version_lock_refresh_failed');
        }
      }
      if (confirmRes?.found === true && mut.body.txnId) {
        await updateTransactionConfirmMetadata({
          rootReal: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          txnId: mut.body.txnId,
          reviewTargets: Array.isArray(confirmRes.item?.reviewTargets) ? confirmRes.item.reviewTargets : [],
          confirmApprovedTargets: approvedTargets,
          versionLockRefreshed,
          versionLockRefreshWarning,
          versionLockValidationErrors,
          versionLockErrorCount,
        });
      }
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'txn-confirm', txnId: mut.body.txnId || null, repoId: target.targetRecord?.id || null, at: new Date().toISOString() });
      sendJson(res, 200, {
        ...confirmRes,
        approvedTargets,
        versionLockRefreshed,
        ...(versionLockRefreshWarning ? {
          versionLockRefreshWarning,
          versionLockValidationErrors,
          versionLockErrorCount,
        } : {}),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/rollback') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked || !ctx.activeWritable) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', i18nKey: 'server.error.txn_rollback_readonly_locked', i18nParams: {}, error: '当前处于只读锁定模式，禁止撤销已确认修订事务。' });
        return;
      }
      const uiRoleRes = await readUiState({ workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null);
      const uiRoleState = uiRoleRes?.state || {};
      if (uiRoleState.consumerLockMode === 'locked_consumer' || uiRoleState.entryRole === 'colleague' || uiRoleState.previewRole === 'colleague') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.txn_rollback_consumer_locked', i18nParams: {}, error: '当前为只读消费或同事视角，禁止撤销已确认修订事务。' });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('撤销已确认修订事务')) return;
      if (rejectClientReviewBypassFlags(mut, res)) return;
      if (mut.body?.hitlConfirmed !== true) {
        sendJson(res, 400, { ok: false, code: 'HITL_CONFIRM_REQUIRED', i18nKey: 'server.error.txn_rollback_hitl_required', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝撤销已确认修订事务。', ...mut.issueNextCsrfFields() });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({ queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'), bodyRepo: mut.body.repo ?? mut.body.repoId });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const txnId = cleanString(mut.body?.txnId || '', 120);
      if (!txnId) { sendJson(res, 400, { ok: false, code: 'INVALID_TXN_ID', i18nKey: 'server.error.txn_rollback_invalid_txn_id', i18nParams: {  }, error: '缺少合法的事务编号 txnId。', ...mut.issueNextCsrfFields() }); return; }
      const txnRecord = await readTransactionRecord({ rootReal: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, txnId });
      if (!txnRecord) { sendJson(res, 404, { ok: false, code: 'TXN_NOT_FOUND', i18nKey: 'server.error.txn_rollback_txn_not_found', i18nParams: { txnId }, error: `未找到事务记录：${txnId}`, ...mut.issueNextCsrfFields() }); return; }
      const includeUnattributed = Boolean(mut.body?.includeUnattributed);
      const reqPaths = Array.isArray(mut.body?.paths) && mut.body.paths.length > 0
        ? new Set(mut.body.paths.map(p => String(p || '').replace(/\\/g, '/').replace(/^\/+/, '')))
        : null;
      const alreadyDiscarded = new Set(Array.isArray(txnRecord.discardedPaths) ? txnRecord.discardedPaths : []);
      const pendingRollbackCount = (Array.isArray(txnRecord.changes) ? txnRecord.changes : []).filter(ch => {
        const rel = String(ch?.relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (alreadyDiscarded.has(rel)) return false;
        if (reqPaths && !reqPaths.has(rel)) return false;
        if (!includeUnattributed && !reqPaths && ch?.attribution === 'unattributed') return false;
        return true;
      }).length;
      if (txnRecord.status === 'discarded' || pendingRollbackCount === 0) {
        sendJson(res, 409, { ok: false, code: 'TXN_ALREADY_ROLLED_BACK', i18nKey: 'server.error.txn_rollback_already_done', i18nParams: {  }, error: '该事务的本次目标变更已全部回滚，无需重复撤销。', ...mut.issueNextCsrfFields() });
        return;
      }
      try { await assertTxnRollbackPathsSafe(storageRoot, txnRecord); } catch (pathErr) {
        sendJson(res, pathErr?.statusCode || 403, { ok: false, code: pathErr?.code || 'FORBIDDEN_ROLLBACK_PATH', i18nKey: 'server.error.txn_rollback_path_forbidden', i18nParams: {  }, error: String(pathErr?.message || pathErr), ...mut.issueNextCsrfFields() });
        return;
      }
      const cat = await ctx.getCatalog(false).catch(() => null);
      const fb = cat ? ctx.getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
      const discardRes = await discardTransactionAndCleanup({
        rootReal: storageRoot, activeRoot: ctx.activeRoot, reviewsPath: ctx.reviewsPath,
        runtimeBaseDir: ctx.runtimeBaseDir, homeDir: ctx.effectiveHomeDir, txnId,
        paths: Array.isArray(mut.body.paths) ? mut.body.paths : null, includeUnattributed,
        repoId: target.targetRecord?.id || cat?.primaryRepoId || null,
        legacyFallbackRoot: fb.legacyFallbackRoot, defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        enqueueWrite: (fn) => ctx.enqueueWrite(fn),
      });
      if (!discardRes.ok) {
        sendJson(res, discardRes.statusCode || 409, {
          ...discardRes,
          ...(discardRes.code === 'ROLLBACK_SUPERSEDED' ? { i18nKey: 'server.error.txn_rollback_superseded', i18nParams: {} } : {}),
          error: discardRes.error || discardRes.message,
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      let versionLockRefreshed = false;
      let versionLockRefreshWarning = null;
      await ctx.enqueueWrite(async () => {
        versionLockRefreshed = await refreshRepoVersionLockIfPresent(storageRoot, {
          writtenRelPaths: [...(discardRes.restoredPaths || []), ...(discardRes.removedPaths || [])],
          homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir,
          repoId: target.targetRecord?.id || null, validateGraphBeforeRefresh: true,
          extraSecrets: await ctx.getExtraSecrets().catch(() => []),
          onRelockWarning: (warning) => { versionLockRefreshWarning = String(warning || ''); },
        });
      }, { rootReal: storageRoot, owner: 'txn-rollback-refresh-lock' });
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'txn-rollback', txnId, repoId: target.targetRecord?.id || null, at: new Date().toISOString() });
      sendJson(res, 200, { ...discardRes, versionLockRefreshed, ...(versionLockRefreshWarning ? { versionLockRefreshWarning } : {}), ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/discard') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('放弃工作区修订事务')) return;
      if (rejectClientReviewBypassFlags(mut, res)) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const cat = await ctx.getCatalog(false).catch(() => null);
      const fb = cat ? ctx.getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
      const discardRes = await discardTransactionAndCleanup({
        rootReal: storageRoot,
        activeRoot: ctx.activeRoot,
        reviewsPath: ctx.reviewsPath,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
        txnId: mut.body.txnId,
        paths: Array.isArray(mut.body.paths) ? mut.body.paths : null,
        includeUnattributed: Boolean(mut.body.includeUnattributed),
        repoId: target.targetRecord?.id || cat?.primaryRepoId || null,
        legacyFallbackRoot: fb.legacyFallbackRoot,
        defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        enqueueWrite: (fn) => ctx.enqueueWrite(fn),
      });
      if (discardRes.ok) {
        ctx.repoCache.clear();
        ctx.lifecycleCache.clear();
        ctx.broadcast('runtime-change', { action: 'txn-discard', txnId: mut.body.txnId || null, repoId: target.targetRecord?.id || null, at: new Date().toISOString() });
      }
      const statusCode = discardRes.statusCode || (discardRes.ok ? 200 : 409);
      sendJson(res, statusCode, {
        ...discardRes,
        ...(discardRes.ok ? {} : { error: discardRes.message }),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txns/prune-stale') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      // ① 服务端权威角色校验：locked_consumer 与 colleague 一律先行返回 403（零清理、零探测）
      const uiRoleRes = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      const uiRoleState = uiRoleRes?.state || {};
      const isReadOnlyConsumerRole = uiRoleState.consumerLockMode === 'locked_consumer'
        || uiRoleState.entryRole === 'colleague'
        || uiRoleState.previewRole === 'colleague';
      if (isReadOnlyConsumerRole) {
        sendJson(res, 403, {
          ok: false,
          code: 'CONSUMER_LOCKED_READONLY',
          i18nKey: 'server.error.prune_stale_readonly_role', i18nParams: {  },
          error: '当前为只读消费或同事视角，禁止清理仓外运行期历史待办事务。',
        });
        return;
      }
      // ② 一次性 CSRF 校验
      if (!mut.requireV1Csrf()) return;
      const dryRun = mut.body?.dryRun;
      if (dryRun !== true && dryRun !== false) {
        sendJson(res, 400, {
          ok: false,
          code: 'DRY_RUN_REQUIRED',
          i18nKey: 'server.error.routes_post_setup_txn_5', i18nParams: {  },
          error: '清理历史待办必须显式声明 dryRun: true（预览）或 dryRun: false（执行）。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const repoRecord = target.targetRecord
        || (target.catalog?.primaryRepoId ? target.catalog.byId?.get(target.catalog.primaryRepoId) : null)
        || null;
      const repoId = repoRecord?.id
        || target.catalog?.primaryRepoId
        || cleanString(url.searchParams.get('repo') ?? url.searchParams.get('repoId') ?? mut.body.repo ?? mut.body.repoId ?? '', 240)
        || null;
      const repoRealPath = repoRecord?.realPath || target.targetRepoReal || ctx.activeRootReal;
      const rootDigest = computePathDigest(repoRealPath);
      if (dryRun === true) {
        const previewRes = await analyzeStalePendingTransactions({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          repoId,
          rootDigest,
        });
        sendJson(res, 200, { ...previewRes, ...mut.issueNextCsrfFields() });
        return;
      }
      if (mut.body?.hitlConfirmed !== true) {
        sendJson(res, 400, {
          ok: false,
          code: 'HITL_CONFIRM_REQUIRED',
          i18nKey: 'server.error.routes_post_setup_txn_6', i18nParams: {  },
          error: '缺少人工显式确认（hitlConfirmed: true），已拒绝清理历史待办事务。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      // ③ 执行阶段要求必传 previewDigest；严禁接受客户端事务 ID 列表
      const previewDigest = typeof mut.body?.previewDigest === 'string' ? mut.body.previewDigest.trim() : '';
      if (!previewDigest) {
        sendJson(res, 400, {
          ok: false,
          code: 'MISSING_PREVIEW_DIGEST',
          i18nKey: 'server.error.prune_stale_missing_preview_digest', i18nParams: {  },
          error: '缺少预览摘要 previewDigest，请先重新预览后再执行清理。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const pruneRes = await defaultWriteLeaseManager.withWriteLease(
        { rootReal: storageRoot, owner: 'txns:prune-stale' },
        () => pruneStalePendingTransactions({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          repoReal: target.targetRepoReal || target.storageRoot || ctx.activeRootReal,
          repoId,
          rootDigest,
          previewDigest,
        }),
      );
      if (!pruneRes.ok) {
        const status = Number.isInteger(pruneRes.statusCode) ? pruneRes.statusCode : 409;
        const { statusCode: _dropStatus, ...bodyOut } = pruneRes;
        const outBody = { ...bodyOut, ...mut.issueNextCsrfFields() };
        if (pruneRes.code === 'PREVIEW_DIGEST_MISMATCH') {
          sendJson(res, status, { ...outBody, i18nKey: 'server.error.prune_stale_preview_digest_mismatch', i18nParams: {  } });
          return;
        }
        if (pruneRes.code === 'MISSING_PREVIEW_DIGEST') {
          sendJson(res, status, { ...outBody, i18nKey: 'server.error.prune_stale_missing_preview_digest', i18nParams: {  } });
          return;
        }
        sendJson(res, status, outBody);
        return;
      }
      if (pruneRes.prunedCount > 0) {
        ctx.repoCache.clear();
        ctx.lifecycleCache.clear();
        ctx.broadcast('runtime-change', { action: 'txns-prune-stale', prunedTxnIds: pruneRes.prunedTxnIds, at: new Date().toISOString() });
      }
      sendJson(res, 200, { ...pruneRes, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txns/manual-batch-signoff') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      const uiRoleRes = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      const uiRoleState = uiRoleRes?.state || {};
      const isReadOnlyConsumerRole = uiRoleState.consumerLockMode === 'locked_consumer'
        || uiRoleState.entryRole === 'colleague'
        || uiRoleState.previewRole === 'colleague';
      if (isReadOnlyConsumerRole) {
        sendJson(res, 403, {
          ok: false,
          code: 'CONSUMER_LOCKED_READONLY',
          i18nKey: 'server.error.prune_stale_readonly_role', i18nParams: {  },
          error: '当前为只读消费或同事视角，禁止签收历史待办事务。',
        });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      const dryRun = mut.body?.dryRun;
      if (dryRun !== true && dryRun !== false) {
        sendJson(res, 400, {
          ok: false,
          code: 'DRY_RUN_REQUIRED',
          i18nKey: 'server.error.routes_post_setup_txn_5', i18nParams: {  },
          error: '逐批人工签收必须显式声明 dryRun: true（预览）或 dryRun: false（签收）。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const repoRecord = target.targetRecord
        || (target.catalog?.primaryRepoId ? target.catalog.byId?.get(target.catalog.primaryRepoId) : null)
        || null;
      const repoId = repoRecord?.id
        || target.catalog?.primaryRepoId
        || cleanString(url.searchParams.get('repo') ?? url.searchParams.get('repoId') ?? mut.body.repo ?? mut.body.repoId ?? '', 240)
        || null;
      const repoRealPath = repoRecord?.realPath || target.targetRepoReal || ctx.activeRootReal;
      const rootDigest = computePathDigest(repoRealPath);
      const txnIds = Array.isArray(mut.body?.txnIds) ? mut.body.txnIds : null;
      if (dryRun === true) {
        const previewRes = await previewManualBatchSignoff({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          repoReal: repoRealPath,
          repoId,
          rootDigest,
          txnIds,
        });
        sendJson(res, 200, { ...previewRes, ...mut.issueNextCsrfFields() });
        return;
      }
      if (mut.body?.hitlConfirmed !== true) {
        sendJson(res, 400, {
          ok: false,
          code: 'HITL_CONFIRM_REQUIRED',
          i18nKey: 'server.error.routes_post_setup_txn_6', i18nParams: {  },
          error: '缺少人工显式确认（hitlConfirmed: true），已拒绝逐批签收历史待确认修订。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const signoffDigest = typeof mut.body?.signoffDigest === 'string' ? mut.body.signoffDigest.trim() : '';
      const operator = cleanString(mut.body?.operator || 'local-author', 120) || 'local-author';
      const reason = cleanString(mut.body?.reason || 'manual_batch_signoff', 240) || 'manual_batch_signoff';
      const signoffRes = await defaultWriteLeaseManager.withWriteLease(
        { rootReal: storageRoot, owner: 'txns:manual-batch-signoff' },
        () => applyManualBatchSignoff({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          repoReal: repoRealPath,
          repoId,
          rootDigest,
          signoffDigest,
          txnIds,
          operator,
          reason,
        }),
      );
      if (!signoffRes.ok) {
        const status = Number.isInteger(signoffRes.statusCode) ? signoffRes.statusCode : 409;
        const { statusCode: _drop, ...bodyOut } = signoffRes;
        sendJson(res, status, { ...bodyOut, ...mut.issueNextCsrfFields() });
        return;
      }
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'txns-manual-batch-signoff',
        signedOffTxnIds: signoffRes.signedOffTxnIds,
        auditEventId: signoffRes.auditEventId,
        at: new Date().toISOString(),
      });
      sendJson(res, 200, { ...signoffRes, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/prune-superseded') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (await mut.rejectIfConsumerLocked('清理已失效历史待办台账')) return;
      const mode = String(mut.body?.mode || 'preview').toLowerCase() === 'apply' ? 'apply' : 'preview';
      if (mode === 'apply' && !mut.requireV1Csrf()) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      if (mode === 'preview') {
        const previewRes = await analyzeSupersededPendingConfirms({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        sendJson(res, 200, { ...previewRes, ...mut.issueNextCsrfFields() });
        return;
      }
      if (mut.body?.hitlConfirmed !== true) {
        sendJson(res, 400, {
          ok: false,
          code: 'HITL_CONFIRM_REQUIRED',
          i18nKey: 'server.error.routes_post_setup_txn_4',
          i18nParams: {  },
          error: '缺少人工显式确认（hitlConfirmed: true），已拒绝清理已失效历史待办。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const pruneRes = await pruneSupersededPendingConfirms({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        txnIds: Array.isArray(mut.body.txnIds) ? mut.body.txnIds : null,
      });
      if (pruneRes.prunedCount > 0) {
        ctx.repoCache.clear();
        ctx.lifecycleCache.clear();
        ctx.broadcast('runtime-change', { action: 'txn-prune-superseded', prunedTxnIds: pruneRes.prunedTxnIds, at: new Date().toISOString() });
      }
      sendJson(res, 200, { ...pruneRes, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  return false;
}
