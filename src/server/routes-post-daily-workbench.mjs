// @requirement REQ-STUDIO-016
// @feature STU014
// @feature STU015
// @feature STU019
// @scenario S-019
// @scenario S-020
// @scenario S-024

/**
 * 界面扩展包、接力上下文、舰队任务绑定与日常核验批处理 POST 路由处理。
 */

import { lstat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanString } from '../review-state.mjs';
import { resolveRuntimeTargetPath } from '../runtime-bridge.mjs';
import {
  assertSafePathWithinBase,
  createPinnedBatchJob,
  enqueueReturnSample,
  normalizeSliceId,
  readUiState,
  resolveReturnSample,
  writeAtomicWithFsync,
  writeUiState,
} from '../runtime-store.mjs';
import {
  evaluateGroupedInvoiceBundle,
  maskSensitiveLiterals,
  redactAndStoreEvalCase,
} from '../sheet-guard.mjs';
import { installUiPack, removeUiPack, verifyUiPack } from '../ui-packs-manager.mjs';
import { bindSessionToTask, executeFleetBatchAction } from '../task-session-binding.mjs';
import { exportLockedConsumerFeedback } from '../skillpack-bundler.mjs';
import { maskDeepStringsWithSecrets, resolveEffectiveEndpointTier, sendJson } from './http-security.mjs';

export async function handlePostDailyWorkbenchRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/ui-packs/install') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('安装或启用界面扩展包')) return;
      const resolvedArchivePath = mut.body.archivePath
        ? resolveRuntimeTargetPath(ctx.activeRootReal, mut.body.archivePath, {
            allowedRoots: [ctx.activeRootReal, ...ctx.allowedRoots, tmpdir()],
            strict: true,
          })
        : null;
      const installedRes = await ctx.enqueueWrite(() => installUiPack({
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        packId: mut.body.packId || null,
        version: mut.body.version || null,
        mode: mut.body.mode || (mut.body.archiveBase64 || mut.body.tgzBase64 || resolvedArchivePath ? 'offline' : 'online'),
        archiveBase64: mut.body.archiveBase64 || mut.body.tgzBase64 || null,
        archivePath: resolvedArchivePath,
        spdxLicenses: mut.body.spdxLicenses || null,
        sbom: mut.body.sbom || null,
      }));
      sendJson(res, 200, { ...installedRes, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/ui-packs/verify') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const verifiedRes = await verifyUiPack({
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        packId: mut.body.packId,
        version: mut.body.version || null,
      });
      sendJson(res, 200, { ...verifiedRes, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/ui-packs/remove') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('停用或卸载界面扩展包')) return;
      const removedRes = await ctx.enqueueWrite(() => removeUiPack({
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        packId: mut.body.packId,
        version: mut.body.version || null,
        mode: mut.body.mode || mut.body.action || (mut.body.uninstall ? 'uninstall' : 'disable'),
      }));
      sendJson(res, 200, { ...removedRes, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/handoff/incorporate') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('确认接入外部会话上下文')) return;
      const reqHandoffId = cleanString(mut.body.handoffId || mut.body.id || '', 120);
      if (!reqHandoffId || !/^[A-Za-z0-9._-]+$/.test(reqHandoffId) || reqHandoffId.includes('..')) {
        sendJson(res, 400, { ok: false, code: 'INVALID_HANDOFF_ID', i18nKey: 'server.error.routes_post_daily_workbench_1', i18nParams: {  }, error: '缺少有效的 handoffId。', ...mut.issueNextCsrfFields() });
        return;
      }
      const incOut = await ctx.enqueueWrite(async () => {
        const handoffFile = await assertSafePathWithinBase(
          ctx.activeLayout.safeBaseBoundary,
          join(ctx.activeLayout.handoffsDir, `${reqHandoffId}.json`),
        );
        let bundle;
        try {
          const st = await lstat(handoffFile);
          if (st.isSymbolicLink()) {
            throw Object.assign(Object.assign(new Error('接力上下文文件严禁为符号链接。'), { i18nKey: 'server.error.routes_post_daily_workbench_2', i18nParams: {  } }), { statusCode: 400, code: 'SYMLINK_FORBIDDEN' });
          }
          bundle = JSON.parse(await readFile(handoffFile, 'utf8'));
        } catch (err) {
          if (err?.code === 'ENOENT') {
            throw Object.assign(Object.assign(new Error(`未找到待接入的接力上下文：${reqHandoffId}`), { i18nKey: 'server.error.routes_post_daily_workbench_3', i18nParams: { p1: reqHandoffId } }), {
              statusCode: 404,
              code: 'HANDOFF_NOT_FOUND',
            });
          }
          throw err;
        }
        const incorporatedAt = new Date().toISOString();
        const updatedBundle = {
          ...bundle,
          schemaVersion: bundle.schemaVersion || 'handoff-bundle@1',
          handoffId: bundle.handoffId || reqHandoffId,
          rootDigest: bundle.rootDigest || ctx.activeLayout.rootDigest,
          handoffStatus: 'incorporated',
          incorporatedAt,
          ...(mut.body.confirmedSettings || mut.body.settings
            ? { confirmedSettings: mut.body.confirmedSettings || mut.body.settings }
            : {}),
        };
        await writeAtomicWithFsync(handoffFile, `${JSON.stringify(updatedBundle, null, 2)}\n`, {
          baseDir: ctx.activeLayout.safeBaseBoundary,
        });
        const dCard = updatedBundle.reconciliationCards?.deliveryAnchorsCard;
        const anchorDeliverablePath = cleanString(
          mut.body.anchorDeliverablePath
            || dCard?.primaryDeliverablePath
            || dCard?.anchors?.[0]?.relPath
            || dCard?.anchors?.[0]?.path
            || '',
          260,
        ) || null;
        const uiCur = await readUiState({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        uiCur.state.handoffReceipt = {
          handoffId: updatedBundle.handoffId,
          sourceHost: updatedBundle.sourceHost || 'antigravity',
          status: 'incorporated',
          incorporatedAt,
          anchorDeliverablePath,
        };
        const savedUi = await writeUiState(
          { workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
          uiCur.state,
        );
        return {
          ok: true,
          handoffId: updatedBundle.handoffId,
          handoffStatus: 'incorporated',
          bundle: updatedBundle,
          handoffReceipt: savedUi.handoffReceipt,
        };
      });
      sendJson(res, 200, { ...incOut, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/tasks/bind-session') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('手动绑定或归档任务会话')) return;
      const reqRepoId = cleanString(mut.body.repo || mut.body.repoId || '', 240);
      const catalog = reqRepoId ? await ctx.getCatalog(false).catch(() => null) : null;
      const targetRec = reqRepoId ? catalog?.byId?.get(reqRepoId) : null;
      if (reqRepoId && !targetRec) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: reqRepoId }, error: `未找到指定仓库：${reqRepoId}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const targetWorkspaceRoot = targetRec?.realPath || ctx.activeRootReal;
      const bindOut = await ctx.enqueueWrite(() => bindSessionToTask({
        workspaceRoot: targetWorkspaceRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        hostHomeDir: ctx.effectiveHostHomeDir,
        catalog,
        env: ctx.env,
        sessionId: mut.body.sessionId,
        taskId: mut.body.taskId || null,
        action: mut.body.action || (mut.body.archive ? 'archive' : (mut.body.undo ? 'undo' : 'pin')),
        sessionsSeed: Array.isArray(mut.body.sessionsSeed) ? mut.body.sessionsSeed : null,
      }));
      sendJson(res, 200, { ...bindOut, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/fleet/batch-action') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('执行舰队批量或拆半动作')) return;
      const reqRepoId = cleanString(mut.body.repo || mut.body.repoId || '', 240);
      const catalog = reqRepoId ? await ctx.getCatalog(false).catch(() => null) : null;
      const targetRec = reqRepoId ? catalog?.byId?.get(reqRepoId) : null;
      if (reqRepoId && !targetRec) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: reqRepoId }, error: `未找到指定仓库：${reqRepoId}`, ...mut.issueNextCsrfFields() });
        return;
      }
      const targetWorkspaceRoot = targetRec?.realPath || ctx.activeRootReal;
      const batchActionOut = await ctx.enqueueWrite(() => executeFleetBatchAction({
        workspaceRoot: targetWorkspaceRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        hostHomeDir: ctx.effectiveHostHomeDir,
        catalog,
        env: ctx.env,
        action: mut.body.action,
        taskId: mut.body.taskId || null,
        milestoneId: mut.body.milestoneId || null,
        sessionId: mut.body.sessionId || null,
        failedBatchId: mut.body.failedBatchId || null,
        modelTier: mut.body.modelTier || null,
        autoRunUntilNextGate: mut.body.autoRunUntilNextGate,
        dndWindow: mut.body.dndWindow || null,
        sessionsSeed: Array.isArray(mut.body.sessionsSeed) ? mut.body.sessionsSeed : null,
        extraTasks: Array.isArray(mut.body.extraTasks) ? mut.body.extraTasks : null,
      }));
      sendJson(res, 200, { ...batchActionOut, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/daily/batch') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const sid = normalizeSliceId(mut.body.sliceId || 'primary-slice');
      const extraSecrets = await ctx.getExtraSecrets();
      const batchRes = await ctx.enqueueWrite(async () => {
        const uiBefore = await readUiState({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        const effectiveTier = resolveEffectiveEndpointTier({
          securityTier: uiBefore?.state?.securityTier || 'public',
          requestedEndpointTier: mut.body.endpointTier,
        });
        const jobDoc = await createPinnedBatchJob({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sliceId: sid,
          jobId: mut.body.jobId || null,
          payload: {
            bundleId: mut.body.bundleId ? maskSensitiveLiterals(String(mut.body.bundleId), { extraSecrets, endpointTier: effectiveTier }) : null,
            total: Number(mut.body.total) || 20,
            completed: 0,
          },
        });
        const bundleResult = (Array.isArray(mut.body.mainSheetRows) || Array.isArray(mut.body.attachments))
          ? evaluateGroupedInvoiceBundle({
              groupId: mut.body.bundleId || jobDoc.jobId,
              mainSheetName: mut.body.mainSheetName || '报销主表',
              mainSheetRows: mut.body.mainSheetRows || [],
              attachments: mut.body.attachments || [],
              pinnedReleaseId: jobDoc.pinnedReleaseId,
            })
          : null;
        uiBefore.state.dailyRunCursor = {
          ...(uiBefore.state.dailyRunCursor || {}),
          activeRunSliceId: sid,
          activeBatchJobId: jobDoc.jobId,
          pinnedBatchReleaseId: jobDoc.pinnedReleaseId,
          batchProgress: { completed: 0, total: jobDoc.total || 20, status: 'running' },
        };
        await writeUiState(
          { workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
          uiBefore.state,
          { extraSecrets },
        );
        return {
          jobDoc: maskDeepStringsWithSecrets(jobDoc, extraSecrets, effectiveTier),
          bundleResult: bundleResult ? maskDeepStringsWithSecrets(bundleResult, extraSecrets, effectiveTier) : null,
        };
      });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'daily-batch',
        jobId: batchRes.jobDoc.jobId,
        sliceId: batchRes.jobDoc.sliceId,
        pinnedReleaseId: batchRes.jobDoc.pinnedReleaseId,
        at: new Date().toISOString(),
      });
      sendJson(res, 200, {
        ok: true,
        job: batchRes.jobDoc,
        jobId: batchRes.jobDoc.jobId,
        sliceId: batchRes.jobDoc.sliceId,
        pinnedReleaseId: batchRes.jobDoc.pinnedReleaseId,
        total: batchRes.jobDoc.total,
        ...(batchRes.bundleResult ? { bundleResult: batchRes.bundleResult } : {}),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/daily/signoff') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const rawDecision = typeof mut.body.decision === 'string' ? mut.body.decision.trim() : '';
      if (!['approved', 'rejected', 'rejected_refill'].includes(rawDecision)) {
        sendJson(res, 400, {
          ok: false,
          code: 'INVALID_SIGNOFF_DECISION',
          i18nKey: 'server.error.routes_post_daily_workbench_4', i18nParams: { p1: rawDecision || '(空)' }, error: `无效的签字决定：${rawDecision || '(空)'}（仅允许 approved / rejected / rejected_refill）。`,
          ...mut.issueNextCsrfFields(),
        });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const signoffOut = await ctx.enqueueWrite(async () => {
        const uiCur = await readUiState({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        const effectiveTier = resolveEffectiveEndpointTier({
          securityTier: uiCur?.state?.securityTier || 'public',
          requestedEndpointTier: mut.body.endpointTier,
        });
        const maskStr = (v, maxLen) => maskSensitiveLiterals(cleanString(v, maxLen), { extraSecrets, endpointTier: effectiveTier });
        const entry = {
          bundleId: maskStr(mut.body.bundleId || 'bundle-1', 120) || 'bundle-1',
          decision: rawDecision,
          note: maskStr(mut.body.note || '', 1000),
          operator: maskStr(mut.body.operator || '业务复核人', 80) || '业务复核人',
          pinnedReleaseId: maskStr(mut.body.pinnedReleaseId || '', 80) || null,
          signedAt: new Date().toISOString(),
        };
        const prevLedger = Array.isArray(uiCur.state?.dailyRunCursor?.signoffLedger)
          ? uiCur.state.dailyRunCursor.signoffLedger
          : [];
        uiCur.state.dailyRunCursor = {
          ...(uiCur.state.dailyRunCursor || {}),
          signoffStatus: rawDecision === 'approved' ? '人工核实已放行' : '已驳回要求重填',
          signoffNote: entry.note,
          signoffLedger: [...prevLedger, entry],
        };
        const savedUi = await writeUiState(
          { workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
          uiCur.state,
          { extraSecrets },
        );
        return { entry, dailyRunCursor: savedUi.dailyRunCursor };
      });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'daily-signoff',
        decision: rawDecision,
        bundleId: signoffOut.entry.bundleId,
        at: new Date().toISOString(),
      });
      sendJson(res, 200, {
        ok: true,
        signoff: signoffOut.entry,
        dailyRunCursor: signoffOut.dailyRunCursor,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/daily/redact-reflow') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const effectiveEndpointTier = resolveEffectiveEndpointTier({
        securityTier: uiCur?.state?.securityTier || 'public',
        requestedEndpointTier: mut.body.endpointTier,
      });
      const rawRedactions = Array.isArray(mut.body.redactions)
        ? mut.body.redactions
        : (Array.isArray(mut.body.redactedZones)
          ? mut.body.redactedZones.map(z => (
            typeof z === 'string'
              ? { targetText: z, replacement: '[已涂黑]', zoneId: z }
              : z
          ))
          : []);

      if (mut.body.mode === 'feedback') {
        const fbOut = await exportLockedConsumerFeedback({
          originalExcerpt: mut.body.originalExcerpt || '协议进货底价 rz-price，大客户返点折扣 rz-discount',
          redactions: rawRedactions,
          caseTitle: mut.body.caseTitle || '锁定规则疑似错判反馈',
          bundleId: mut.body.bundleId || null,
          packId: mut.body.packId || null,
          extraSecrets,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        sendJson(res, 200, {
          ...maskDeepStringsWithSecrets(fbOut, extraSecrets, effectiveEndpointTier),
          mode: 'feedback',
          ...mut.issueNextCsrfFields(),
        });
        return;
      }

      if (await mut.rejectIfConsumerLocked('写入本机部门校验题库')) return;
      const caseOut = await ctx.enqueueWrite(() => redactAndStoreEvalCase({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        caseId: mut.body.caseId || null,
        groupId: mut.body.groupId || mut.body.bundleId || null,
        sliceId: mut.body.sliceId || null,
        title: mut.body.title || '日常错单纠偏案例',
        originalExcerpt: mut.body.originalExcerpt || '协议进货底价 rz-price，大客户返点折扣 rz-discount',
        sampleInput: mut.body.sampleInput ?? null,
        redactions: rawRedactions,
        expectedVerdict: mut.body.expectedVerdict || 'block',
        draftDirty: Boolean(mut.body.draftDirty),
        resolutionChoice: mut.body.resolutionChoice || null,
        extraSecrets,
        endpointTier: effectiveEndpointTier,
        ruleKind: mut.body.ruleKind || null,
        ruleThreshold: mut.body.ruleThreshold,
        comparator: mut.body.comparator || null,
        unit: mut.body.unit || '',
        delta: mut.body.delta ?? 1,
      }));
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'daily-redact-reflow',
        caseId: caseOut.caseId,
        sliceId: caseOut.sliceId || null,
        at: new Date().toISOString(),
      });
      sendJson(res, 200, {
        ...maskDeepStringsWithSecrets(caseOut, extraSecrets, effectiveEndpointTier),
        casePath: caseOut.storedPath,
        mode: 'reflow',
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/daily/return-sample' || pathname === '/api/studio/return-samples') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (pathname === '/api/studio/return-samples' && await mut.rejectIfConsumerLocked('管理退回重审样本队列')) return;
      const explicitRepo = cleanString(mut.body.repo || mut.body.repoId || '', 240);
      let storageRoot = ctx.activeRootReal;
      if (explicitRepo) {
        const cat = await ctx.getCatalog(false);
        const rec = cat?.byId?.get(explicitRepo) || null;
        if (!rec) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: explicitRepo }, error: `未找到指定的技能族仓库：${explicitRepo}`, ...mut.issueNextCsrfFields() });
          return;
        }
        storageRoot = ctx.resolveStorageRootForRecord(rec, true);
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const rawAction = String(mut.body.action || 'submit').trim().toLowerCase();
      const isResolveOrCancel = rawAction === 'cancel' || rawAction === 'withdraw' || rawAction === 'resolve';
      const outRet = await ctx.enqueueWrite(async () => {
        const uiCur = await readUiState({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        const effectiveTier = resolveEffectiveEndpointTier({
          securityTier: uiCur?.state?.securityTier || 'public',
          requestedEndpointTier: mut.body.endpointTier,
        });
        const maskStr = (v, maxLen) => maskSensitiveLiterals(cleanString(v, maxLen), { extraSecrets, endpointTier: effectiveTier });
        if (isResolveOrCancel) {
          const targetRetId = cleanString(mut.body.returnId || mut.body.receiptId || '', 80) || null;
          const resolved = await resolveReturnSample({
            workspaceRoot: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            returnId: targetRetId,
            action: rawAction,
            resolveAll: !targetRetId,
            extraSecrets,
          });
          return {
            returnedSampleTodo: resolved.returnedSampleTodo,
            returnSamples: resolved.returnSamples,
            openCount: resolved.openCount,
            resolvedIds: resolved.resolvedIds,
            action: rawAction,
          };
        }
        const enqueued = await enqueueReturnSample({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sample: {
            returnId: maskStr(mut.body.returnId || mut.body.receiptId || '', 64) || undefined,
            sampleId: maskStr(mut.body.sampleId || mut.body.ticketId || mut.body.rowId || 'SAMPLE-01', 120) || 'SAMPLE-01',
            summary: maskStr(mut.body.summary || mut.body.reason || mut.body.note || '同事标记为错判退回待重审', 240) || '同事标记为错判退回待重审',
            oldCat: maskStr(mut.body.oldCat || mut.body.originalCategory || mut.body.fromCategory || '', 120),
            targetCat: maskStr(mut.body.targetCat || mut.body.targetCategory || '', 120),
            targetStage: ['clarify', 'design', 'build', 'verify'].includes(mut.body.targetStage) ? mut.body.targetStage : undefined,
            colleagueNote: maskStr(mut.body.colleagueNote || mut.body.note || mut.body.reason || '', 500),
            sourceSliceId: mut.body.sourceSliceId || mut.body.sliceId ? normalizeSliceId(mut.body.sourceSliceId || mut.body.sliceId) : 'primary-slice',
            source: mut.body.source === 'feedback_pack' ? 'feedback_pack' : 'local',
          },
          extraSecrets,
        });
        return {
          item: enqueued.item,
          returnedSampleTodo: enqueued.returnedSampleTodo,
          returnSamples: enqueued.returnSamples,
          openCount: enqueued.openCount,
          action: 'submit',
        };
      }, { rootReal: storageRoot });
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: isResolveOrCancel ? 'daily-return-cancel' : 'daily-return-submit',
        returnId: outRet.item?.returnId || outRet.returnedSampleTodo?.returnId || null,
        openCount: outRet.openCount,
        at: new Date().toISOString(),
      });
      const leadItem = outRet.item || outRet.returnedSampleTodo || null;
      sendJson(res, 200, {
        ok: true,
        action: outRet.action,
        ...(outRet.item ? { item: outRet.item } : {}),
        ...(outRet.resolvedIds ? { resolvedIds: outRet.resolvedIds } : {}),
        returnSamples: outRet.returnSamples,
        openCount: outRet.openCount,
        returnedSampleTodo: outRet.returnedSampleTodo,
        receiptId: leadItem?.returnId || null,
        ticketId: leadItem?.sampleId || null,
        targetCategory: leadItem?.targetCat || null,
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  return false;
}
