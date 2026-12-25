// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-022
// @feature STU020
// @feature STU024
// @scenario S-025
// @scenario S-029

import { cleanString } from '../review-state.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import { disposeWebUsabilityFinding, runWebUsabilityCheck, skipWebUsabilityGate } from '../web-usability-bridge.mjs';
import { sendJson } from './http-security.mjs';

export async function handlePostWebUsabilityRoutes(ctx, mut, req, res, pathname, reqMethod) {
  if (pathname === '/api/studio/web-usability/run') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {}, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('运行 Web 体验盲测')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        bodyRepo: mut.body.repo || mut.body.repoId,
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot: target.storageRoot, actionLabel: '运行 Web 体验盲测' });
      const targetLayout = await resolveStudioRuntimeLayout({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      const runOut = await ctx.enqueueWrite(async () => runWebUsabilityCheck({
        projectRoot: target.targetRepoReal,
        runtimeDir: targetLayout.runtimeDir,
        targetId: cleanString(mut.body.targetId || '', 120) || null,
        scenarioId: cleanString(mut.body.scenarioId || '', 120) || null,
        goalId: cleanString(mut.body.goalId || '', 120) || null,
        stage: cleanString(mut.body.stage || '', 64) || null,
        ackDataEgress: mut.body.ackDataEgress === true,
        ackPrepareCommandDigest: cleanString(mut.body.ackPrepareCommandDigest || '', 128) || null,
        walkerModulePath: ctx.resolvedWebUsabilityOpts.walkerModulePath || null,
        blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
        webCaptureBin: ctx.resolvedWebUsabilityOpts.webCaptureBin || null,
        hostEnv: ctx.resolvedWebUsabilityOpts.hostEnv || null,
        env: ctx.env,
      }), { rootReal: target.targetRepoReal, owner: 'web-usability-run' });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'web-usability-run',
        repoId: target.targetRecord?.id || null,
        stageDecision: runOut.stageDecision || null,
        at: new Date().toISOString(),
      });
      sendJson(res, runOut.statusCode || (runOut.ok ? 200 : 400), {
        ...runOut,
        repoId: target.targetRecord?.id || null,
        ...mut.issueNextCsrfFields(),
      });
    })();
    return true;
  }

  if (pathname === '/api/studio/web-usability/dispose') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {}, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('处置 Web 体验盲测 P0 发现')) return;
      if (typeof mut.body.approverIsAuthor !== 'boolean') {
        sendJson(res, 400, {
          ok: false,
          errorCode: 'APPROVER_IS_AUTHOR_REQUIRED',
          i18nKey: 'server.error.routes_post_workbench_misc_10', i18nParams: {}, error: '必须显式传入布尔值 approverIsAuthor（true 或 false）。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        bodyRepo: mut.body.repo || mut.body.repoId,
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot: target.storageRoot, actionLabel: '处置 Web 体验盲测 P0 发现' });
      const targetLayout = await resolveStudioRuntimeLayout({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      const dispOut = await ctx.enqueueWrite(async () => disposeWebUsabilityFinding({
        projectRoot: target.targetRepoReal,
        runtimeDir: targetLayout.runtimeDir,
        runId: cleanString(mut.body.runId || '', 120),
        findingId: cleanString(mut.body.findingId || '', 120),
        status: cleanString(mut.body.status || '', 64),
        reason: cleanString(mut.body.reason || '', 1000),
        approver: cleanString(mut.body.approver || '', 120),
        approverIsAuthor: mut.body.approverIsAuthor,
        stage: cleanString(mut.body.stage || '', 64) || null,
        blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
        env: ctx.env,
      }), { rootReal: target.targetRepoReal, owner: 'web-usability-dispose' });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'web-usability-dispose',
        repoId: target.targetRecord?.id || null,
        stageDecision: dispOut.stageDecision || null,
        at: new Date().toISOString(),
      });
      sendJson(res, dispOut.statusCode || (dispOut.ok ? 200 : 400), {
        ...dispOut,
        repoId: target.targetRecord?.id || null,
        ...mut.issueNextCsrfFields(),
      });
    })();
    return true;
  }

  if (pathname === '/api/studio/web-usability/skip') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {}, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('跳过 Web 体验盲测环境阻断')) return;
      if (typeof mut.body.approverIsAuthor !== 'boolean') {
        sendJson(res, 400, {
          ok: false,
          errorCode: 'APPROVER_IS_AUTHOR_REQUIRED',
          i18nKey: 'server.error.routes_post_workbench_misc_10', i18nParams: {}, error: '必须显式传入布尔值 approverIsAuthor（true 或 false）。',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        bodyRepo: mut.body.repo || mut.body.repoId,
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot: target.storageRoot, actionLabel: '跳过 Web 体验盲测环境阻断' });
      const targetLayout = await resolveStudioRuntimeLayout({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      const skipOut = await ctx.enqueueWrite(async () => skipWebUsabilityGate({
        projectRoot: target.targetRepoReal,
        runtimeDir: targetLayout.runtimeDir,
        runId: cleanString(mut.body.runId || '', 120),
        reason: cleanString(mut.body.reason || '', 1000),
        approver: cleanString(mut.body.approver || '', 120),
        approverIsAuthor: mut.body.approverIsAuthor,
        stage: cleanString(mut.body.stage || '', 64) || null,
        blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
        env: ctx.env,
      }), { rootReal: target.targetRepoReal, owner: 'web-usability-skip' });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'web-usability-skip',
        repoId: target.targetRecord?.id || null,
        stageDecision: skipOut.stageDecision || null,
        at: new Date().toISOString(),
      });
      sendJson(res, skipOut.statusCode || (skipOut.ok ? 200 : 400), {
        ...skipOut,
        repoId: target.targetRecord?.id || null,
        ...mut.issueNextCsrfFields(),
      });
    })();
    return true;
  }

  return false;
}
