// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU022
// @scenario S-023
// @scenario S-027

/**
 * 引导安装与智能体修订事务确认/回退 POST 路由处理。
 */

import { discardTransaction } from '../execution-txn-manager.mjs';
import { buildSetupInstallPlan } from '../setup-installer.mjs';
import { probeHostsIsolated } from '../setup-advisor.mjs';
import {
  applyDecisionMutation,
  qualifyRepoTargetId,
  readStudioReviewStore,
  revertReviewRevisionToChangesRequested,
  splitQualifiedTargetId,
  writeStudioReviewStore,
} from '../review-state.mjs';
import {
  clearPendingConfirmForTxn,
  confirmPendingTransaction,
} from '../runtime-store.mjs';
import { maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';

export async function handlePostSetupTxnRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/setup/install-plan') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前处于只读锁定模式，禁止预览或执行组件安装。' });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('生成组件安装计划')) return;
      const envState = await ctx.ops.getStudioEnvironmentState({
        root: ctx.activeRoot,
        scanRoots: ctx.activeScanRoots,
        writable: ctx.activeWritable,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        env: ctx.env,
      });
      const preEntry = await ctx.ops.inspectPreEntryReadiness({
        root: ctx.activeRootReal,
        env: ctx.env,
        homeDir: ctx.effectiveHomeDir,
        effectiveHostId: envState?.effectiveHostId || null,
        probeHostsFn: () => (
          ctx.env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !ctx.pipelineOverrides?.probeAvailableHosts
            ? probeHostsIsolated({ homeDir: ctx.effectiveHomeDir, env: ctx.env, disableGlobalFallbacks: true })
            : ctx.ops.probeAvailableHosts({ homeDir: ctx.effectiveHomeDir, env: ctx.env })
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
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前处于只读锁定模式，禁止执行组件安装。' });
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
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
      if (ctx.readonlyLocked) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前处于只读锁定模式。' });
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
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('确认采纳智能体修订事务')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const confirmRes = await confirmPendingTransaction({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        txnId: mut.body.txnId,
        paths: Array.isArray(mut.body.paths) ? mut.body.paths : null,
      });
      const approvedTargets = [];
      const wantApproveTargets = Array.isArray(mut.body.approveTargets)
        ? mut.body.approveTargets.map(String).filter(Boolean)
        : (mut.body.approveReviews === true && Array.isArray(confirmRes.item?.reviewTargets)
            ? confirmRes.item.reviewTargets
            : []);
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
              const mutated = applyDecisionMutation(
                revStore,
                { target: qKey, status: 'approved', pendingRevisionRunId: null, pendingRevisionTxnId: null },
                { repoId: null },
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
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'txn-confirm', txnId: mut.body.txnId || null, at: new Date().toISOString() });
      sendJson(res, 200, {
        ...confirmRes,
        approvedTargets,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/txn/discard') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('放弃工作区修订事务')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const discardRes = await discardTransaction({
        rootReal: storageRoot,
        runtimeBaseDir: ctx.runtimeBaseDir,
        homeDir: ctx.effectiveHomeDir,
        txnId: mut.body.txnId,
        paths: Array.isArray(mut.body.paths) ? mut.body.paths : null,
        includeUnattributed: Boolean(mut.body.includeUnattributed),
      });
      let pendingConfirmCountOut = null;
      let revertedReviewTargets = [];
      if (discardRes.ok) {
        const cleared = await clearPendingConfirmForTxn({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          txnId: mut.body.txnId,
          paths: Array.isArray(mut.body.paths) ? mut.body.paths : null,
          reason: 'discarded',
        }).catch(() => null);
        if (cleared) pendingConfirmCountOut = cleared.pendingConfirmCount;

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
          const reverted = revertReviewRevisionToChangesRequested(revStore, {
            repoId: target.targetRecord?.id || cat?.primaryRepoId || null,
            targets: Array.isArray(cleared?.item?.reviewTargets) ? cleared.item.reviewTargets : [],
            txnId: mut.body.txnId,
          });
          if (reverted.revertedTargets.length > 0) {
            revertedReviewTargets = reverted.revertedTargets;
            await writeStudioReviewStore(ctx.activeRoot, revStore, {
              reviewsPath: ctx.reviewsPath,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
          }
        }).catch(() => {});
        ctx.repoCache.clear();
        ctx.lifecycleCache.clear();
        ctx.broadcast('runtime-change', { action: 'txn-discard', txnId: mut.body.txnId || null, at: new Date().toISOString() });
      }
      const statusCode = discardRes.statusCode || (discardRes.ok ? 200 : 409);
      sendJson(res, statusCode, {
        ...discardRes,
        ...(pendingConfirmCountOut !== null ? { pendingConfirmCount: pendingConfirmCountOut } : {}),
        ...(revertedReviewTargets.length > 0 ? { revertedReviewTargets } : {}),
        ...(discardRes.ok ? {} : { error: discardRes.message }),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  return false;
}
