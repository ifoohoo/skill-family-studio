// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU022
// @scenario S-023
// @scenario S-027

/**
 * 受管测试执行、规则探索对话、四维澄清态及规则生成流水线 POST 路由处理。
 */

import { cleanString } from '../review-state.mjs';
import {
  abandonClarifyState,
  readUiState,
  writeClarifyState,
} from '../runtime-store.mjs';
import { inspectPublicChatSensitivity } from '../sheet-guard.mjs';
import {
  discoverRepoTestFilesDetailed,
  saveRemoteTestReceipt,
} from '../test-suite-runner.mjs';
import { readLocalReceiptCandidate } from '../test-suite-runner/local-receipt-candidates.mjs';
import { maskDeepStringsWithSecrets, resolveEffectiveEndpointTier, sendJson } from './http-security.mjs';

export async function handlePostPipelineRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/tests/run') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (await mut.rejectIfConsumerLocked('启动受管测试套件')) return;
      const { record } = await mut.resolveExplicitRepoRecord();
      if (!record) return;
      const storageRoot = ctx.resolveStorageRootForRecord(record, Boolean(mut.body.repo || mut.body.repoId));
      await ctx.assertReviewGateClear({
        record,
        repoReal: record.realPath,
        storageRoot,
        actionLabel: '启动受管测试套件',
      });
      const draftCtx = await ctx.resolveActiveDraftContext({
        storageRoot,
        requestedTrack: mut.body.track || null,
        requestedSliceId: mut.body.sliceId || null,
        allowAmbiguous: false,
      });
      const runOut = await ctx.testRunner.startRun({
        repoRecord: record,
        runtimeDir: ctx.activeLayout.runtimeDir,
        mode: mut.body.mode || 'smoke',
        testFile: mut.body.testFile || null,
        timeoutMs: mut.body.timeoutMs || null,
        track: draftCtx.track,
        sliceId: draftCtx.sliceId,
        draftFilesOverlayDir: draftCtx.filesDir || null,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
        extraSecrets: ctx.cachedSecretLiterals || [],
        onComplete: receipt => {
          ctx.repoCache.delete(record.id);
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', {
            action: 'test-run-done',
            repoId: record.id,
            track: draftCtx.track,
            sliceId: draftCtx.sliceId,
            jobId: receipt?.jobId || null,
            status: receipt?.status || null,
            at: new Date().toISOString(),
          });
        },
      });
      sendJson(res, 200, runOut);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/tests/import-receipt') {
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
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '当前为只读消费或同事视角，禁止导入远端测试收据。' });
        return;
      }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('导入远端测试收据')) return;
      if (ctx.readonlyLocked || !ctx.activeWritable) {
        sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', i18nKey: 'server.error.routes_post_pipeline_1', i18nParams: {  }, error: '当前处于只读模式，禁止导入远端测试收据。' });
        return;
      }
      const hasCandidateRel = typeof mut.body.candidateRelPath === 'string' && mut.body.candidateRelPath.trim() !== '';
      const hasContent = typeof mut.body.content === 'string' && mut.body.content.trim() !== '';
      if (hasCandidateRel === hasContent) {
        sendJson(res, 400, { ok: false, code: 'CANDIDATE_CONTENT_MUTUALLY_EXCLUSIVE', error: 'candidateRelPath 与 content 必须且只能提供一个。', ...mut.issueNextCsrfFields() });
        return;
      }
      const { record } = await mut.resolveExplicitRepoRecord();
      if (!record) return;
      const detailed = await discoverRepoTestFilesDetailed(record.realPath).catch(() => []);
      const discoveredPythonFiles = detailed.filter(d => d.runtimeKind === 'python').map(d => d.path);
      let receiptFormat = mut.body.format || 'junit_xml';
      let receiptContent = mut.body.content || '';
      if (hasCandidateRel) {
        try {
          const candidate = await readLocalReceiptCandidate({
            repoReal: record.realPath,
            candidateRelPath: mut.body.candidateRelPath,
          });
          receiptFormat = candidate.format;
          receiptContent = candidate.content;
        } catch (err) {
          const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
          sendJson(res, status, {
            ok: false,
            code: err?.code || 'CANDIDATE_PATH_FORBIDDEN',
            error: '候选收据读取被安全门禁拒绝。',
            ...mut.issueNextCsrfFields(),
          });
          return;
        }
      }
      const rawRemoteReceipt = await ctx.enqueueWrite(async () => saveRemoteTestReceipt({
        repoReal: record.realPath,
        runtimeDir: ctx.activeLayout.runtimeDir,
        format: receiptFormat,
        content: receiptContent,
        originHost: mut.body.originHost || '',
        commitSha: mut.body.commitSha || '',
        command: mut.body.command || '',
        discoveredPythonFiles,
      }), { rootReal: record.realPath });
      const extraSecrets = await ctx.getExtraSecrets().catch(() => []);
      const remoteReceipt = maskDeepStringsWithSecrets(rawRemoteReceipt, extraSecrets, 'intranet_private');
      ctx.repoCache.delete(record.id);
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'remote-test-receipt-imported',
        repoId: record.id,
        verifiedIndirect: Boolean(remoteReceipt?.verifiedIndirect),
        at: new Date().toISOString(),
      });
      sendJson(res, 200, { ok: true, remoteReceipt, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/tests/abort') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (await mut.rejectIfConsumerLocked('中止受管测试任务')) return;
      const jobId = cleanString(mut.body.jobId, 120);
      if (!jobId) {
        sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_pipeline_2', i18nParams: {  }, error: '请提供要中止的测试任务编号 jobId。' });
        return;
      }
      const abortOut = ctx.testRunner.abortRun(jobId);
      if (!abortOut.ok) {
        sendJson(res, abortOut.statusCode || 404, { ok: false, error: abortOut.error });
        return;
      }
      sendJson(res, 200, abortOut);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/chat') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('在规则探索框发起改写或试做')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: target.storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const securityTier = uiCur?.state?.securityTier || 'public';
      const effectiveTier = resolveEffectiveEndpointTier({
        securityTier,
        requestedEndpointTier: mut.body.endpointTier,
      });
      const chatTextToInspect = [mut.body.message, mut.body.prompt, mut.body.sampleText].filter(Boolean).join('\n');
      if (chatTextToInspect.trim()) {
        const sens = inspectPublicChatSensitivity(chatTextToInspect, {
          endpointTier: effectiveTier,
          extraSecrets,
        });
        if (sens.intercepted) {
          sendJson(res, 409, {
            ok: false,
            blocked: true,
            code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
            reasons: sens.reasons,
            maskedText: sens.maskedText,
            sensitiveColumns: sens.sensitiveColumns,
            ...(sens.i18nKey ? { i18nKey: sens.i18nKey, i18nParams: sens.i18nParams || {} } : (sens.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sens.message } } : { i18nKey: 'server.error.public_sensitive_input_explore_send', i18nParams: {} })),
            error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截探索发送。',
            ...mut.issueNextCsrfFields(),
          });
          return;
        }
      }
      const chatOut = await ctx.ops.runExploratoryChatTurn({
        sessionId: mut.body.sessionId,
        message: mut.body.message,
        sampleText: mut.body.sampleText,
        hostId: mut.body.hostId || ctx.activePreferredHostId || undefined,
        workspaceRoot: target.storageRoot,
        homeDir: ctx.effectiveHomeDir || ctx.homeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        extraSecrets,
        securityTier,
        endpointTier: effectiveTier,
        mockRunner: ctx.mockRunner,
      });
      sendJson(res, 200, {
        ...maskDeepStringsWithSecrets(chatOut, extraSecrets, effectiveTier),
        ok: true,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/distill') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('提炼新技能草稿')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      await ctx.assertReviewGateClear({
        record: target.targetRecord,
        repoReal: target.targetRepoReal,
        storageRoot: target.storageRoot,
        actionLabel: '将探索内容提炼为实现技能草稿',
      });
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: target.storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const securityTier = uiCur?.state?.securityTier || 'public';
      const effectiveTier = resolveEffectiveEndpointTier({
        securityTier,
        requestedEndpointTier: mut.body.endpointTier,
      });
      const distillText = [mut.body.title, mut.body.rawTranscript].filter(Boolean).join('\n');
      if (distillText.trim()) {
        const sens = inspectPublicChatSensitivity(distillText, {
          endpointTier: effectiveTier,
          extraSecrets,
        });
        if (sens.intercepted) {
          sendJson(res, 409, {
            ok: false,
            blocked: true,
            code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
            reasons: sens.reasons,
            maskedText: sens.maskedText,
            sensitiveColumns: sens.sensitiveColumns,
            ...(sens.i18nKey ? { i18nKey: sens.i18nKey, i18nParams: sens.i18nParams || {} } : (sens.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sens.message } } : { i18nKey: 'server.error.public_sensitive_input_distill', i18nParams: {} })),
            error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截提炼请求。',
            ...mut.issueNextCsrfFields(),
          });
          return;
        }
      }
      const distilled = await ctx.enqueueWrite(() => ctx.ops.distillExploratoryToDraftSkill({
        sessionId: mut.body.sessionId,
        title: mut.body.title,
        targetParentDir: mut.body.targetParentDir,
        allowedParentRoots: [...new Set([target.targetRepoReal, ctx.activeRootReal, ...(ctx.allowedRoots || [])])],
        hostId: mut.body.hostId || ctx.activePreferredHostId || undefined,
        workspaceRoot: target.storageRoot,
        homeDir: ctx.effectiveHomeDir || ctx.homeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        extraSecrets,
        securityTier,
        endpointTier: effectiveTier,
        mockRunner: ctx.mockRunner,
      }));
      const createdRoot = distilled?.projectRoot || distilled?.repoReal || distilled?.targetDir || distilled?.activeRoot || null;
      if (createdRoot) {
        await ctx.rebindActiveRoot(createdRoot, { scanRootsPatch: 'none', hasScanRootsPatch: true });
        await ctx.enqueueWrite(() => ctx.ops.updateStudioEnvironmentConfig({
          patch: { lastWorkspaceRoot: ctx.activeRootReal },
          homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
          effectiveHomeDir: ctx.effectiveHomeDir ?? null,
          runtimeBaseDir: ctx.runtimeBaseDir,
        })).catch(() => {});
        ctx.broadcast('catalog-change', { action: 'explore-distill', at: new Date().toISOString() });
      }
      sendJson(res, 200, {
        ...maskDeepStringsWithSecrets(distilled, extraSecrets, effectiveTier),
        ok: true,
        activeRoot: ctx.activeRootReal,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/clarify-state') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('更新四维澄清态')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot || ctx.activeRootReal;
      const sliceId = cleanString(mut.body.sliceId || 'default', 120) || 'default';
      const extraSecrets = await ctx.getExtraSecrets();
      const isFinalizeRequest = mut.body.finalize === true;
      if (isFinalizeRequest) {
        const interactiveSessionId = typeof mut.body.sessionId === 'string' ? mut.body.sessionId.trim() : '';
        const confirmationToken = typeof mut.body.confirmationToken === 'string' ? mut.body.confirmationToken.trim() : '';
        if (mut.body.humanConfirmed !== true) {
          sendJson(res, 400, { ok: false, code: 'HUMAN_CONFIRM_REQUIRED', error: '定稿必须由人类显式确认，已拒绝自动定稿。', ...mut.issueNextCsrfFields() });
          return;
        }
        if (!interactiveSessionId) {
          sendJson(res, 400, { ok: false, code: 'INTERACTIVE_SESSION_REQUIRED', error: '定稿必须绑定交互会话，已拒绝纯 API 定稿。', ...mut.issueNextCsrfFields() });
          return;
        }
        if (!confirmationToken) {
          sendJson(res, 400, { ok: false, code: 'CONFIRMATION_TOKEN_REQUIRED', error: '定稿必须携带一次性人类确认标记。', ...mut.issueNextCsrfFields() });
          return;
        }
        if (!ctx._v018FinalizeTokens || typeof ctx._v018FinalizeTokens.add !== 'function') ctx._v018FinalizeTokens = new Set();
        if (ctx._v018FinalizeTokens.has(confirmationToken)) {
          sendJson(res, 409, { ok: false, code: 'CONFIRMATION_TOKEN_REUSED', error: '一次性人类确认标记已被使用，请重新人工确认。', ...mut.issueNextCsrfFields() });
          return;
        }
        ctx._v018FinalizeTokens.add(confirmationToken);
      }
      const rawAction = cleanString(mut.body.action || '', 40).toLowerCase();
      if (rawAction === 'abandon') {
        const abandoned = await abandonClarifyState({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sliceId,
        });
        ctx.lifecycleCache.clear();
        ctx.broadcast('runtime-change', { action: 'clarify-state-abandon', sliceId: abandoned.sliceId, at: new Date().toISOString() });
        sendJson(res, 200, { ...abandoned, ...mut.issueNextCsrfFields() });
        return;
      }
      const rawDraft = (mut.body.clarifyDraft && typeof mut.body.clarifyDraft === 'object')
        ? mut.body.clarifyDraft
        : (mut.body.draft && typeof mut.body.draft === 'object' ? mut.body.draft : (() => {
            const cloned = { ...mut.body };
            delete cloned.csrfToken;
            delete cloned.repo;
            delete cloned.repoId;
            delete cloned.sliceId;
            delete cloned.expectedVersion;
            delete cloned.nextQuestion;
            delete cloned.quickOptions;
            return cloned;
          })());
      const written = await writeClarifyState({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        sliceId,
        clarifyDraft: rawDraft,
        nextQuestion: mut.body.nextQuestion,
        quickOptions: mut.body.quickOptions,
        lockedUserEdits: mut.body.lockedUserEdits,
        expectedVersion: mut.body.expectedVersion,
        extraSecrets,
        preferCanonicalIds: mut.body.preferCanonicalIds !== false,
      });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'clarify-state-update', sliceId: written.sliceId, version: written.version, at: new Date().toISOString() });
      sendJson(res, 200, {
        ...written,
        clarifyTreeDraft: written.clarify,
        ...(isFinalizeRequest ? { finalized: true, humanConfirmed: true } : {}),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/clarify-draft') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('保存需求四维澄清草稿')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot;
      const extraSecrets = await ctx.getExtraSecrets();
      const rawDraft = (mut.body.clarifyDraft && typeof mut.body.clarifyDraft === 'object')
        ? mut.body.clarifyDraft
        : (mut.body.draft && typeof mut.body.draft === 'object' ? mut.body.draft : (() => {
            const cloned = { ...mut.body };
            delete cloned.csrfToken;
            delete cloned.sessionId;
            delete cloned.repo;
            delete cloned.repoId;
            return cloned;
          })());
      const savedOut = await ctx.enqueueWrite(async () => {
        if (typeof ctx.ops.saveExploreClarifyDraft === 'function') {
          return ctx.ops.saveExploreClarifyDraft({
            workspaceRoot: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sessionId: mut.body.sessionId || null,
            sliceId: mut.body.sliceId || 'default',
            clarifyDraft: rawDraft,
            extraSecrets,
          });
        }
        const written = await writeClarifyState({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sliceId: mut.body.sliceId || 'default',
          clarifyDraft: rawDraft,
          extraSecrets,
          preferCanonicalIds: false,
        });
        return {
          ok: true,
          sessionId: mut.body.sessionId || null,
          sliceId: written.sliceId,
          version: written.version,
          clarifyTreeDraft: written.clarify,
          clarify: written.clarify,
        };
      });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'explore-clarify-draft', sessionId: savedOut?.sessionId || null, at: new Date().toISOString() });
      sendJson(res, 200, { ...savedOut, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/explore/abandon-clarify') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('放弃本次四维澄清草稿')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const storageRoot = target.storageRoot;
      const abandonOut = await ctx.enqueueWrite(async () => {
        if (typeof ctx.ops.abandonExploreClarifyDraft === 'function') {
          return ctx.ops.abandonExploreClarifyDraft({
            workspaceRoot: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sessionId: mut.body.sessionId || null,
            sliceId: mut.body.sliceId || 'default',
          });
        }
        const ab = await abandonClarifyState({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sliceId: mut.body.sliceId || 'default',
        });
        const unified = await ctx.readUnifiedClarifyStateForRoot({ storageRoot, sessionId: mut.body.sessionId || null });
        return {
          ok: true,
          abandoned: true,
          sessionId: unified.sessionId,
          sliceId: ab.sliceId,
          version: ab.version,
          turns: unified.turns,
          messages: unified.messages,
          clarifyTreeDraft: null,
        };
      });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'explore-abandon-clarify', sessionId: abandonOut?.sessionId || null, at: new Date().toISOString() });
      sendJson(res, 200, { ...abandonOut, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/pipeline/run') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('重跑规则生成流水线')) return;
      const catalog = await ctx.getCatalog(false);
      const explicitRepo = mut.body.repo || mut.body.repoId;
      let targetRoot = ctx.activeRootReal;
      let targetRepoId = null;
      let targetRecord = null;
      if (explicitRepo) {
        const target = ctx.resolveWorkbenchRepo(catalog, explicitRepo);
        if (target.notFoundId) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}`, ...mut.issueNextCsrfFields() });
          return;
        }
        targetRoot = target.repoReal || ctx.activeRootReal;
        targetRepoId = target.record?.id || null;
        targetRecord = target.record || null;
      } else if (catalog?.primaryRepoId) {
        targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
      }
      const storageRoot = ctx.resolveStorageRootForRecord(targetRecord, Boolean(explicitRepo));
      const requestedStageId = String(mut.body.stageId || '').trim();
      if (requestedStageId !== 'reverse_and_contract') {
        await ctx.assertReviewGateClear({
          record: targetRecord,
          repoReal: targetRoot,
          storageRoot,
          actionLabel: '启动规则生成与实现流水线',
        });
      }
      const draftCtx = await ctx.resolveActiveDraftContext({
        storageRoot,
        requestedTrack: mut.body.track || null,
        requestedSliceId: mut.body.sliceId || null,
        allowAmbiguous: false,
      });
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const securityTier = uiCur?.state?.securityTier || 'public';
      const effectiveTier = resolveEffectiveEndpointTier({
        securityTier,
        requestedEndpointTier: mut.body.endpointTier,
      });
      const effectiveOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
      const job = await ctx.enqueueWrite(() => ctx.ops.startManagedPipelineJob({
        stageId: mut.body.stageId,
        repoReal: targetRoot,
        repoId: targetRepoId || targetRecord?.id || null,
        reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
        workspaceRoot: ctx.activeRootReal,
        sliceId: draftCtx.sliceId || mut.body.sliceId || null,
        track: draftCtx.track,
        draftFilesOverlayDir: effectiveOverlayDir,
        hostId: mut.body.hostId || ctx.activePreferredHostId || undefined,
        userDecision: mut.body.userDecision,
        sampleText: mut.body.sampleText,
        homeDir: ctx.homeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        hostTargetsRoot: ctx.hostTargetsRoot || undefined,
        extraSecrets,
        securityTier,
        endpointTier: effectiveTier,
        mockRunner: ctx.mockRunner,
        onStateMutated: async () => {
          if (draftCtx.track === 'draft' && draftCtx.sliceId) {
            await ctx.syncIterationDraftMetadataAfterWrite({
              storageRoot,
              sliceId: draftCtx.sliceId,
            }).catch(() => {});
          }
          ctx.cachedCatalog = null;
          ctx.catalogAt = 0;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('catalog-change', { action: 'pipeline', stageId: mut.body.stageId, repoId: targetRepoId, at: new Date().toISOString() });
        },
      }));
      sendJson(res, 200, {
        ...job,
        ok: true,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/pipeline/pause') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('暂停流水线')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const paused = await ctx.enqueueWrite(() => ctx.ops.pauseManagedPipelineJob({
        jobId: mut.body.jobId || null,
        sliceId: mut.body.sliceId || null,
        workspaceRoot: target.storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }));
      sendJson(res, 200, {
        ...paused,
        checkpointCard: paused.lastCheckpointCard,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/pipeline/resume') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('恢复流水线')) return;
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        bodyRepo: mut.body.repo ?? mut.body.repoId,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const prevJobInfo = typeof ctx.ops.getManagedPipelineJob === 'function' && mut.body.jobId
        ? ctx.ops.getManagedPipelineJob(mut.body.jobId)
        : null;
      const resumeStageId = String(prevJobInfo?.stageId || mut.body.stageId || 'reverse_and_contract').trim();
      if (resumeStageId !== 'reverse_and_contract') {
        await ctx.assertReviewGateClear({
          record: target.targetRecord,
          repoReal: target.targetRepoReal,
          storageRoot: target.storageRoot,
          actionLabel: '恢复规则生成与实现流水线',
        });
      }
      const draftCtx = await ctx.resolveActiveDraftContext({
        storageRoot: target.storageRoot,
        requestedTrack: mut.body.track || null,
        requestedSliceId: mut.body.sliceId || null,
        allowAmbiguous: false,
      });
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: target.storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const securityTier = uiCur?.state?.securityTier || 'public';
      const effectiveTier = resolveEffectiveEndpointTier({
        securityTier,
        requestedEndpointTier: mut.body.endpointTier,
      });
      const effectiveOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
      const resumed = await ctx.enqueueWrite(() => ctx.ops.resumeManagedPipelineJob({
        jobId: mut.body.jobId || null,
        sliceId: draftCtx.sliceId || mut.body.sliceId || null,
        track: draftCtx.track,
        draftFilesOverlayDir: effectiveOverlayDir,
        workspaceRoot: target.storageRoot,
        repoReal: target.targetRepoReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        hostId: mut.body.hostId || ctx.activePreferredHostId || undefined,
        userDecision: mut.body.userDecision || null,
        supplementText: mut.body.supplementText || '',
        sampleText: mut.body.sampleText || mut.body.supplementText || '',
        hostTargetsRoot: ctx.hostTargetsRoot || undefined,
        extraSecrets,
        securityTier,
        endpointTier: effectiveTier,
        mockRunner: ctx.mockRunner,
        onStateMutated: async () => {
          if (draftCtx.track === 'draft' && draftCtx.sliceId) {
            await ctx.syncIterationDraftMetadataAfterWrite({
              storageRoot: target.storageRoot,
              sliceId: draftCtx.sliceId,
            }).catch(() => {});
          }
          ctx.cachedCatalog = null;
          ctx.catalogAt = 0;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('catalog-change', { action: 'pipeline-resume', at: new Date().toISOString() });
        },
      }));
      sendJson(res, 200, {
        ...resumed,
        resumed: true,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  return false;
}
