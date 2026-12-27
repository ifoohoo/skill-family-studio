// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 5 受控 Git（Diff/分支/切换/提交/推送）与 release-skill 全链路审批流独立路由模块。

import {
  checkoutGitBranch,
  executeControlledGitCommit,
  executeControlledGitPush,
  inspectGitBranches,
  readGitDiffPreview,
} from '../facets/git-ops.mjs';
import {
  readReleaseUnitsWhitelist,
  runReleaseSkillWorkflowStep,
  validateReleaseUnitSelection,
} from '../facets/release-workflow.mjs';
import { readPendingConfirmStore, readUiState } from '../runtime-store.mjs';
import { maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';

export async function handleReadDeliveryGitRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/delivery/git-diff-preview' || pathname === '/api/studio/delivery/git-branches') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_delivery_and_release_1', i18nParams: {  }, error: '只读锁定消费态（locked_consumer）禁止访问 Git 分支与改动详情。' });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}` });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const repoReal = target.targetRepoReal || ctx.activeRootReal;
      let out;
      if (pathname === '/api/studio/delivery/git-diff-preview') {
        out = await readGitDiffPreview({ repoReal, relPath: url.searchParams.get('path') || '' });
      } else {
        try {
          out = await inspectGitBranches({ repoReal });
        } catch (err) {
          if (err?.code === 'NOT_A_GIT_REPO') {
            sendJson(res, 200, { ok: true, hasGit: false, current: null, branches: [], localBranches: [] });
            return;
          }
          throw err;
        }
      }
      sendJson(res, 200, maskDeepStringsWithSecrets(out, extraSecrets));
    })();
    return true;
  }
  return false;
}

async function resolveDeliveryWriteTarget(ctx, mut, res, url) {
  const queryRepo = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
  const bodyRepo = mut.body.repo ?? mut.body.repoId;
  const hasExplicitRepo = Boolean(
    (queryRepo != null && String(queryRepo).trim())
    || (bodyRepo != null && String(bodyRepo).trim()),
  );
  if (!hasExplicitRepo) {
    const catalog = await ctx.getCatalog(false).catch(() => null);
    if ((catalog?.repos?.length || 0) > 1) {
      sendJson(res, 400, {
        ok: false,
        code: 'EXPLICIT_REPO_REQUIRED',
        i18nKey: 'server.error.routes_delivery_and_release_2', i18nParams: {  }, error: '当前工作区包含多个已注册仓库，请显式指定目标仓库 repo 参数后再执行写入操作。',
        ...mut.issueNextCsrfFields(),
      });
      return null;
    }
  }
  const target = await ctx.resolveTargetRepoFromRequest({
    queryRepo,
    bodyRepo,
    fallbackPrimaryWhenOmitted: true,
  });
  if (target.notFoundRepo) {
    sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
    return null;
  }
  return target;
}

export async function handlePostDeliveryAndReleaseRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/delivery/git-checkout') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('切换或新建本地 Git 分支')) return;
      const target = await resolveDeliveryWriteTarget(ctx, mut, res, url);
      if (!target) return;
      const out = await checkoutGitBranch({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        branchName: mut.body.branchName || mut.body.branch || '',
        createNew: mut.body.createNew === true || mut.body.create === true,
      });
      sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/delivery/commit') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('执行受控本地 Git 提交')) return;
      const target = await resolveDeliveryWriteTarget(ctx, mut, res, url);
      if (!target) return;
      const extraSecrets = await ctx.getExtraSecrets();
      const reviewGateContext = {
        record: target.targetRecord,
        repoReal: target.targetRepoReal,
        storageRoot: target.storageRoot,
        actionLabel: '执行受控本地 Git 提交',
      };
      try {
        await ctx.assertReviewGateClear(reviewGateContext);
        const out = await executeControlledGitCommit({
          repoReal: target.targetRepoReal || ctx.activeRootReal,
          storageRoot: target.storageRoot || ctx.activeRootReal,
          paths: Array.isArray(mut.body.paths) ? mut.body.paths : (Array.isArray(mut.body.files) ? mut.body.files : []),
          commitMessage: mut.body.commitMessage || mut.body.message || '',
          expectedStatusDigest: mut.body.expectedStatusDigest || null,
          hitlConfirmed: mut.body.hitlConfirmed === true,
          extraSecrets,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          repoId: target.targetRecord?.id || null,
          assertReviewGateClear: ctx.assertReviewGateClear,
          reviewGateContext,
        });
        sendJson(res, 200, { ...maskDeepStringsWithSecrets(out, extraSecrets), ...mut.issueNextCsrfFields() });
      } catch (err) {
        const rawErrPayload = {
          ok: false,
          ...(err?.blocked ? { blocked: true } : {}),
          code: err?.code || 'GIT_COMMIT_FAILED',
          ...(err?.message
            ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message } }
            : { i18nKey: 'server.error.git_commit_failed', i18nParams: {} }),
          error: err?.message || '受控提交失败',
          ...(err?.reviewGate ? { reviewGate: err.reviewGate } : {}),
          ...(err?.reasons ? { reasons: err.reasons } : {}),
          ...(Array.isArray(err?.hits) ? { hits: err.hits } : {}),
          ...(Number.isInteger(err?.totalHits) ? { totalHits: err.totalHits } : {}),
          ...(Number.isInteger(err?.maxScanBytes) ? { maxScanBytes: err.maxScanBytes } : {}),
          ...(err?.hookOutput ? { hookOutput: err.hookOutput } : {}),
        };
        sendJson(res, err?.statusCode || 500, {
          ...maskDeepStringsWithSecrets(rawErrPayload, extraSecrets),
          ...mut.issueNextCsrfFields(),
        });
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/delivery/push') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('推送分支至远端仓库')) return;
      const target = await resolveDeliveryWriteTarget(ctx, mut, res, url);
      if (!target) return;
      await ctx.assertReviewGateClear({
        record: target.targetRecord,
        repoReal: target.targetRepoReal,
        storageRoot: target.storageRoot,
        actionLabel: '推送分支至远端仓库',
      });
      const pc = await readPendingConfirmStore({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => ({ pendingConfirmCount: 0 }));
      if (Number(pc?.pendingConfirmCount || 0) > 0) {
        sendJson(res, 409, {
          ok: false,
          blocked: true,
          code: 'PENDING_CONFIRM_UNRESOLVED',
          i18nKey: 'server.error.routes_delivery_and_release_3', i18nParams: { p1: pc.pendingConfirmCount }, error: `当前仓库尚有 ${pc.pendingConfirmCount} 项待人工确认改动事务（pending_confirm），请先确认或回滚后再推送远端。`,
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const out = await executeControlledGitPush({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        remote: mut.body.remote || 'origin',
        branch: mut.body.branch || '',
        hitlConfirmed: mut.body.hitlConfirmed === true,
      });
      sendJson(res, 200, { ...maskDeepStringsWithSecrets(out, extraSecrets), ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/release/workflow') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('执行 release-skill 发布工作流步骤')) return;
      const target = await resolveDeliveryWriteTarget(ctx, mut, res, url);
      if (!target) return;
      const stepId = String(mut.body.step || 'status').trim().toLowerCase();
      if (['prepare', 'publish'].includes(stepId) && (mut.body.unit !== undefined || mut.body.units !== undefined)) {
        const whitelist = await readReleaseUnitsWhitelist(target.targetRepoReal || ctx.activeRootReal);
        validateReleaseUnitSelection({ unit: mut.body.unit ?? null, units: mut.body.units ?? null, whitelistIds: whitelist.ids });
      }
      if (['prepare', 'approve', 'publish', 'finish', 'reconcile'].includes(stepId)) {
        await ctx.assertReviewGateClear({
          record: target.targetRecord,
          repoReal: target.targetRepoReal,
          storageRoot: target.storageRoot,
          actionLabel: `执行 release-skill 步骤 (${stepId})`,
        });
      }
      if (['prepare', 'approve', 'publish', 'finish', 'reconcile'].includes(stepId)) {
        const pc = await readPendingConfirmStore({
          workspaceRoot: target.storageRoot || ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        }).catch(() => ({ pendingConfirmCount: 0 }));
        if (Number(pc?.pendingConfirmCount || 0) > 0) {
          sendJson(res, 409, {
            ok: false,
            blocked: true,
            code: 'PENDING_CONFIRM_UNRESOLVED',
            pendingConfirmCount: Number(pc.pendingConfirmCount),
            i18nKey: 'server.error.routes_delivery_and_release_4', i18nParams: { p1: pc.pendingConfirmCount }, error: `当前仓库尚有 ${pc.pendingConfirmCount} 项待人工确认改动事务，请先处理后再执行发布步骤（${stepId}）。`,
            ...mut.issueNextCsrfFields(),
          });
          return;
        }
      }
      if (['prepare', 'approve', 'publish', 'finish'].includes(stepId)) {
        const gateBundle = await ctx.computeTargetLifecycleBundle({
          record: target.targetRecord,
          repoReal: target.targetRepoReal,
          storageRoot: target.storageRoot,
          activeModule: 'release',
          allowAmbiguous: false,
        });
        const lp = gateBundle?.lifecycleProgress || null;
        const isProf = Boolean(lp?.exitGatePolicy && lp.exitGatePolicy !== 'skill-family-three-truth');
        if (isProf) {
          if (!lp?.profileExitGates?.allBlockingPassed) {
            const reasons = lp?.profileExitGates?.blockingReasons || lp?.reworkReasons || [];
            throw Object.assign(
              Object.assign(new Error(`项目画像交付门禁未达标，禁止执行 release-skill (${stepId})：${reasons[0] || '请补齐所有阻断门禁项'}。`), { i18nKey: 'server.error.routes_delivery_and_release_5', i18nParams: { p1: stepId, p2: reasons[0] || '请补齐所有阻断门禁项' } }),
              { statusCode: 409, code: 'PROFILE_EXIT_GATE_FAILED', blocked: true, reworkReasons: reasons },
            );
          }
        } else if (!lp?.threeTruthGate?.passed) {
          const reasons = lp?.reworkReasons || [];
          throw Object.assign(
            Object.assign(new Error(`三真值出向门禁未通过，禁止执行 release-skill (${stepId})：${reasons[0] || '请确认审阅清零、测试通过且盲测通过'}。`), { i18nKey: 'server.error.routes_delivery_and_release_6', i18nParams: { p1: stepId, p2: reasons[0] || '请确认审阅清零、测试通过且盲测通过' } }),
            {
              statusCode: 409,
              code: 'THREE_TRUTH_GATE_FAILED',
              blocked: true,
              threeTruthGate: lp?.threeTruthGate || null,
              reworkReasons: reasons,
            },
          );
        }
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const out = await runReleaseSkillWorkflowStep({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        step: mut.body.step || 'status',
        workflow: mut.body.workflow || 'default',
        planDigest: mut.body.planDigest || null,
        setupDigest: mut.body.setupDigest || null,
        confirmVersion: mut.body.confirmVersion || null,
        otpCode: mut.body.otpCode || mut.body.otp || null,
        hitlConfirmed: mut.body.hitlConfirmed === true,
        unit: mut.body.unit ?? null,
        units: mut.body.units ?? null,
      });
      sendJson(res, 200, { ...maskDeepStringsWithSecrets(out, extraSecrets), ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  return false;
}
