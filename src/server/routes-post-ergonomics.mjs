// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// @feature STU022
// @scenario S-027
// G5 测试收据摘要受控同步与 G6 常驻工作台串行平滑重启 POST 路由

import { refreshRepoVersionLockIfPresent } from '../requirements-manager/mutations.mjs';
import { readUiState } from '../runtime-store.mjs';
import { getRepoLiveTestStatus, createThreeTrackReviewAssignment, recordThreeTrackReview } from '../test-suite-runner.mjs';
import {
  createBaselineFinalSignoff,
  createContractRelaxationApproval,
  normalizeApprovalReason,
  promoteUiVerifyBaseline,
} from '../test-suite-runner/ui-verify-contract.mjs';
import { sendJson } from './http-security.mjs';
import { preflightUiAndServerBundle } from './ui-bundle-snapshot.mjs';
import { syncVerifiedReceiptDigest, syncAlignmentBindingDigests } from './runtime-freshness.mjs';
import { upsertAlignmentBinding } from './alignment-bindings.mjs';

export async function handlePostErgonomicsRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/tests/sync-receipt-digest') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('同步测试收据摘要')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_post_ergonomics_1', i18nParams: {  }, error: '当前控制台处于只读模式，禁止同步测试收据摘要。' });
      return true;
    }
    if (!mut.requireV1Csrf('同步测试收据摘要')) return true;

    const { record } = await mut.resolveExplicitRepoRecord();
    if (!record) return true;
    await ctx.assertReviewGateClear({
      record,
      repoReal: record.realPath,
      storageRoot: ctx.resolveStorageRootForRecord(record, Boolean(mut.body?.repo || mut.body?.repoId)),
      actionLabel: '同步测试收据摘要',
    });
    const receiptRelPath = typeof mut.body?.receiptPath === 'string' && mut.body.receiptPath.trim()
      ? mut.body.receiptPath.trim()
      : null;

    const result = await syncVerifiedReceiptDigest({
      repoReal: record.realPath,
      receiptRelPath,
      enqueueWrite: typeof ctx.enqueueWrite === 'function'
        ? fn => ctx.enqueueWrite(fn, { rootReal: record.realPath, owner: 'sync-receipt-digest' })
        : null,
      refreshLockFn: async () => {
        await refreshRepoVersionLockIfPresent(record.realPath, {
          writtenRelPaths: ['artifacts/tests/sft-runs.json'],
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          repoId: record.id || null,
        });
      },
    });
    if (!result.ok) {
      sendJson(res, result.statusCode || 409, {
        ok: false,
        code: result.code || 'SYNC_RECEIPT_FAILED',
        ...(result.i18nKey
          ? { i18nKey: result.i18nKey, i18nParams: result.i18nParams || {} }
          : (result.error
            ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: result.error } }
            : { i18nKey: 'server.error.sync_receipt_failed', i18nParams: {} })),
        error: result.error || '同步测试收据摘要失败。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    ctx.repoCache?.delete(record.id);
    ctx.lifecycleCache?.clear?.();
    ctx.broadcast?.('repo_changed', {
      repoId: record.id,
      reason: 'receipt_digest_synced',
      updatedCount: result.updatedCount,
    });
    sendJson(res, 200, {
      ...result,
      repoId: record.id,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  if (pathname === '/api/studio/alignment/sync-digests') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('同步对齐绑定摘要')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, {
        ok: false,
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: '当前控制台处于只读模式，禁止同步对齐绑定摘要。' },
        error: '当前控制台处于只读模式，禁止同步对齐绑定摘要。',
      });
      return true;
    }
    if (!mut.requireV1Csrf('同步对齐绑定摘要')) return true;
    const { record } = await mut.resolveExplicitRepoRecord();
    if (!record) return true;
    const result = await syncAlignmentBindingDigests({
      repoReal: record.realPath,
      catalog: await ctx.getCatalog(false).catch(() => null),
      enqueueWrite: typeof ctx.enqueueWrite === 'function'
        ? fn => ctx.enqueueWrite(fn, { rootReal: record.realPath, owner: 'sync-alignment-digests' })
        : null,
    });
    if (!result.ok) {
      sendJson(res, result.statusCode || 409, {
        ok: false,
        code: result.code || 'SYNC_ALIGNMENT_DIGESTS_FAILED',
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: result.error || '同步对齐绑定摘要失败。' },
        error: result.error || '同步对齐绑定摘要失败。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    ctx.repoCache?.delete(record.id);
    ctx.lifecycleCache?.clear?.();
    try { ctx.readOnlyShortCache?.bumpGeneration?.(); } catch {}
    ctx.broadcast?.('repo_changed', {
      repoId: record.id,
      reason: 'alignment_digests_synced',
      updatedCount: result.updatedCount,
      updatedFiles: result.updatedFiles,
    });
    ctx.broadcast?.('runtime-change', {
      repoId: record.id,
      action: 'sync-alignment-digests',
      updatedCount: result.updatedCount,
      at: new Date().toISOString(),
    });
    sendJson(res, 200, {
      ...result,
      repoId: record.id,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  if (pathname === '/api/studio/alignment/upsert-binding') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('登记跨仓对齐绑定')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, {
        ok: false,
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: '当前控制台处于只读模式，禁止登记跨仓对齐绑定。' },
        error: '当前控制台处于只读模式，禁止登记跨仓对齐绑定。',
      });
      return true;
    }
    if (!mut.requireV1Csrf('登记跨仓对齐绑定')) return true;
    if (mut.body?.hitlConfirmed !== true) {
      sendJson(res, 400, {
        ok: false,
        code: 'HITL_CONFIRMATION_REQUIRED',
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: '登记跨仓对齐绑定需要显式传入 hitlConfirmed: true。' },
        error: '登记跨仓对齐绑定需要显式传入 hitlConfirmed: true。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const { record } = await mut.resolveExplicitRepoRecord();
    if (!record) return true;
    const catalog = await ctx.getCatalog(false).catch(() => null);
    const result = await upsertAlignmentBinding({
      repoRecord: record,
      catalog,
      payload: mut.body || {},
      enqueueWrite: typeof ctx.enqueueWrite === 'function'
        ? fn => ctx.enqueueWrite(fn, { rootReal: record.realPath, owner: 'alignment-upsert-binding' })
        : null,
    });
    if (!result.ok) {
      sendJson(res, result.statusCode || 400, {
        ok: false,
        code: result.code || 'ALIGNMENT_UPSERT_FAILED',
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: result.error || '登记跨仓对齐绑定失败。' },
        error: result.error || '登记跨仓对齐绑定失败。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    ctx.repoCache?.delete(record.id);
    ctx.lifecycleCache?.clear?.();
    try { ctx.readOnlyShortCache?.bumpGeneration?.(); } catch {}
    ctx.broadcast?.('repo_changed', {
      repoId: record.id,
      reason: 'alignment_binding_upserted',
    });
    ctx.broadcast?.('runtime-change', {
      repoId: record.id,
      action: 'alignment-upsert-binding',
      mode: result.mode,
      file: result.file,
      at: new Date().toISOString(),
    });
    sendJson(res, 200, {
      ...result,
      repoId: record.id,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  if (pathname === '/api/studio/tests/three-track-dispatch') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('派发多模态复核')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_post_ergonomics_2', i18nParams: {  }, error: '当前控制台处于只读模式，禁止派发多模态复核。' });
      return true;
    }
    if (!mut.requireV1Csrf('派发多模态复核')) return true;
    const { record } = await mut.resolveExplicitRepoRecord();
    if (!record) return true;
    await ctx.assertReviewGateClear({
      record,
      repoReal: record.realPath,
      storageRoot: ctx.resolveStorageRootForRecord(record, Boolean(mut.body?.repo || mut.body?.repoId)),
      actionLabel: '派发多模态复核',
    });
    const [entry, liveStatus] = await Promise.all([
      ctx.getRepoEntry(record, false),
      getRepoLiveTestStatus(record, ctx.activeLayout.runtimeDir, {
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
        repoId: record.id,
      }).catch(() => null),
    ]);
    const runWrite = () => createThreeTrackReviewAssignment({
      repoReal: record.realPath,
      runtimeDir: ctx.activeLayout.runtimeDir,
      profileContext: entry?.publicSnapshot?.profileContext || null,
      liveStatus,
      track: mut.body?.track,
    });
    const result = typeof ctx.enqueueWrite === 'function'
      ? await ctx.enqueueWrite(runWrite, { rootReal: record.realPath, owner: 'three-track-dispatch' })
      : await runWrite();
    if (!result.ok) {
      sendJson(res, result.statusCode || 400, {
        ok: false,
        code: result.code || 'THREE_TRACK_DISPATCH_FAILED',
        ...(result.i18nKey
          ? { i18nKey: result.i18nKey, i18nParams: result.i18nParams || {} }
          : (result.error
            ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: result.error } }
            : { i18nKey: 'server.error.three_track_dispatch_failed', i18nParams: {} })),
        error: result.error || '派发多模态复核失败。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const csrfFields = mut.issueNextCsrfFields();
    // IDEA-0185：绝不向发送给公网多模态模型的 prompt 中拼接明文 csrfToken，避免触发防泄密拦截弹窗；
    // csrfFields 继续仅通过本地受控 HTTP JSON 响应体返回给前端状态层。
    const prompt = result.prompt;
    ctx.broadcast?.('repo_changed', { repoId: record.id, reason: 'three_track_review_dispatched', track: result.assignment.track });
    ctx.broadcast?.('runtime-change', { repoId: record.id, action: 'three-track-dispatch', track: result.assignment.track, at: new Date().toISOString() });
    sendJson(res, 200, { ...result, prompt, repoId: record.id, ...csrfFields });
    return true;
  }

  if (pathname === '/api/studio/tests/three-track-review') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('登记三轨复核结论')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_post_ergonomics_3', i18nParams: {  }, error: '当前控制台处于只读模式，禁止登记三轨复核结论。' });
      return true;
    }
    if (!mut.requireV1Csrf('登记三轨复核结论')) return true;

    const { record } = await mut.resolveExplicitRepoRecord();
    if (!record) return true;
    await ctx.assertReviewGateClear({
      record,
      repoReal: record.realPath,
      storageRoot: ctx.resolveStorageRootForRecord(record, Boolean(mut.body?.repo || mut.body?.repoId)),
      actionLabel: '登记三轨复核结论',
    });
    const [entry, liveStatus] = await Promise.all([
      ctx.getRepoEntry(record, false),
      getRepoLiveTestStatus(record, ctx.activeLayout.runtimeDir, {
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
        repoId: record.id,
      }).catch(() => null),
    ]);
    const runWrite = () => recordThreeTrackReview({
      repoReal: record.realPath,
      runtimeDir: ctx.activeLayout.runtimeDir,
      profileContext: entry?.publicSnapshot?.profileContext || null,
      liveStatus,
      track: mut.body?.track,
      verdict: mut.body?.verdict,
      p0Count: mut.body?.p0Count ?? 0,
      p1Count: mut.body?.p1Count ?? 0,
      p2Count: mut.body?.p2Count ?? 0,
      summary: mut.body?.summary ?? '',
      sessionId: mut.body?.sessionId ?? null,
      assignmentId: mut.body?.assignmentId ?? null,
      hostId: mut.body?.hostId ?? null,
      nativeMultimodal: mut.body?.nativeMultimodal === true,
      reviewedFrames: mut.body?.reviewedFrames ?? [],
      findings: mut.body?.findings ?? [],
      frameManifestDigest: mut.body?.frameManifestDigest ?? null,
      skillId: mut.body?.skillId ?? null,
      skillSha256: mut.body?.skillSha256 ?? null,
      critiqueReceipt: mut.body?.critiqueReceipt ?? null,
    });
    const result = typeof ctx.enqueueWrite === 'function'
      ? await ctx.enqueueWrite(runWrite, { rootReal: record.realPath, owner: 'three-track-review' })
      : await runWrite();
    if (!result.ok) {
      sendJson(res, result.statusCode || 400, {
        ok: false,
        code: result.code || 'THREE_TRACK_REVIEW_FAILED',
        ...(result.i18nKey
          ? { i18nKey: result.i18nKey, i18nParams: result.i18nParams || {} }
          : (result.error
            ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: result.error } }
            : { i18nKey: 'server.error.three_track_review_failed', i18nParams: {} })),
        error: result.error || '登记三轨复核结论失败。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    ctx.broadcast?.('repo_changed', {
      repoId: record.id,
      reason: 'three_track_review_recorded',
      track: result.record.track,
      verdict: result.record.verdict,
    });
    ctx.broadcast?.('runtime-change', {
      repoId: record.id,
      action: 'three-track-review',
      track: result.record.track,
      verdict: result.record.verdict,
      at: new Date().toISOString(),
    });
    sendJson(res, 200, {
      ...result,
      repoId: record.id,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  const uiVerifyApprovalRoute = pathname === '/api/studio/tests/contract-relaxation-approval'
    ? {
      actionLabel: '写入契约放宽审批存根',
      reason: 'ui_verify_contract_relaxation_approval_written',
      run: args => createContractRelaxationApproval(args),
    }
    : pathname === '/api/studio/tests/baseline-final-signoff'
      ? {
        actionLabel: '写入基线终审签收存根',
        reason: 'ui_verify_baseline_final_signoff_written',
        run: args => createBaselineFinalSignoff(args),
      }
      : pathname === '/api/studio/tests/promote-ui-baseline'
        ? {
          actionLabel: '晋升视觉签收基线',
          reason: 'ui_verify_baseline_promoted',
          run: args => promoteUiVerifyBaseline(args),
        }
        : null;
  if (uiVerifyApprovalRoute) {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked(uiVerifyApprovalRoute.actionLabel)) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, {
        ok: false,
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: `当前控制台处于只读模式，禁止${uiVerifyApprovalRoute.actionLabel}。` },
        error: `当前控制台处于只读模式，禁止${uiVerifyApprovalRoute.actionLabel}。`,
      });
      return true;
    }
    if (!mut.requireV1Csrf(uiVerifyApprovalRoute.actionLabel)) return true;
    if (mut.body?.hitlConfirmed !== true) {
      sendJson(res, 400, {
        ok: false,
        code: 'HITL_CONFIRMATION_REQUIRED',
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: `${uiVerifyApprovalRoute.actionLabel}需要显式传入 hitlConfirmed: true。` },
        error: `${uiVerifyApprovalRoute.actionLabel}需要显式传入 hitlConfirmed: true。`,
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const { record } = await mut.resolveExplicitRepoRecord();
    if (!record) return true;
    const approvalReasonEnabled = pathname === '/api/studio/tests/contract-relaxation-approval'
      || pathname === '/api/studio/tests/baseline-final-signoff';
    let normalizedApprovalReason = null;
    if (approvalReasonEnabled) {
      const reasonCheck = normalizeApprovalReason(mut.body?.reason);
      if (!reasonCheck.ok) {
        sendJson(res, 400, {
          ok: false,
          code: 'INVALID_APPROVAL_REASON',
          failures: [reasonCheck.code],
          i18nKey: 'server.error.dynamic_detail',
          i18nParams: { detail: '审批理由必须为单行文本，且去除首尾空白后不超过 500 个 UTF-16 码元。' },
          error: '审批理由必须为单行文本，且去除首尾空白后不超过 500 个 UTF-16 码元。',
          ...mut.issueNextCsrfFields(),
        });
        return true;
      }
      normalizedApprovalReason = reasonCheck.reason;
    }
    const requestArgs = {
      repoRoot: record.realPath,
      runtimeDir: ctx.activeLayout.runtimeDir,
      csrfNonceId: mut.body?.csrfNonceId ?? null,
      expected: mut.body,
      ...(approvalReasonEnabled ? { reason: normalizedApprovalReason } : {}),
    };
    if (pathname === '/api/studio/tests/promote-ui-baseline') {
      if (typeof mut.body?.diagnosticsPath === 'string') requestArgs.diagnosticsPath = mut.body.diagnosticsPath;
      if (typeof mut.body?.verifyInputsPath === 'string') requestArgs.verifyInputsPath = mut.body.verifyInputsPath;
      const track3Receipt = mut.body?.track3Receipt ?? mut.body?.critiqueReceipt ?? mut.body?.track3CritiqueReceipt ?? null;
      if (track3Receipt && typeof track3Receipt === 'object') requestArgs.track3Receipt = track3Receipt;
    }
    const result = await uiVerifyApprovalRoute.run(requestArgs);
    if (!result.ok) {
      sendJson(res, result.statusCode || 409, {
        ok: false,
        code: result.code ? String(result.code).toUpperCase() : 'UI_VERIFY_CONTROLLED_WRITE_FAILED',
        i18nKey: 'server.error.dynamic_detail',
        i18nParams: { detail: result.error || `${uiVerifyApprovalRoute.actionLabel}失败。` },
        error: result.error || `${uiVerifyApprovalRoute.actionLabel}失败。`,
        ...(Array.isArray(result.failures) ? { failures: result.failures } : {}),
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    ctx.broadcast?.('repo_changed', {
      repoId: record.id,
      reason: uiVerifyApprovalRoute.reason,
    });
    sendJson(res, 200, {
      ...result,
      repoId: record.id,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  if (pathname === '/api/studio/runtime/restart') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
      return true;
    }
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
      sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '当前为只读消费或同事视角，禁止平滑重启工作台。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('平滑重启工作台')) return true;
    if (!mut.requireV1Csrf('平滑重启工作台')) return true;
    if (mut.body?.confirm !== true) {
      sendJson(res, 400, {
        ok: false,
        code: 'CONFIRM_REQUIRED',
        i18nKey: 'server.error.routes_post_ergonomics_4', i18nParams: {  }, error: '平滑重启工作台需要显式传入 confirm: true。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const freshness = await ctx.runtimeFreshness?.inspectFreshness?.(true);
    if (!freshness?.canRestart || typeof ctx.onRequestRestart !== 'function') {
      sendJson(res, 409, {
        ok: false,
        code: 'RESTART_UNAVAILABLE',
        i18nKey: 'server.error.routes_post_ergonomics_5', i18nParams: {  }, error: '当前运行模式不支持自动平滑重启（例如临时测试端口或未接入 CLI 托管重启回调），请手动重启服务。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const activeWork = typeof ctx.inspectActiveWork === 'function' ? ctx.inspectActiveWork() : { busy: false, reasons: [] };
    if (activeWork.busy && mut.body?.force !== true) {
      sendJson(res, 409, {
        ok: false,
        code: 'ACTIVE_WORK_IN_PROGRESS',
        i18nKey: 'server.error.routes_post_ergonomics_6', i18nParams: { p1: activeWork.reasons.join('、') }, error: `当前存在进行中的受控任务（${activeWork.reasons.join('、')}），请等待完成后再重启，或显式确认强制中断。`,
        activeWork,
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }

    const preflight = await preflightUiAndServerBundle();
    if (!preflight.ok) {
      const sample = preflight.issues.slice(0, 3).map(it => `${it.file}: ${it.message}`).join('；');
      sendJson(res, 409, {
        ok: false,
        code: 'UI_BUNDLE_BROKEN',
        i18nKey: 'server.error.routes_post_ergonomics_7', i18nParams: { p1: sample }, error: `磁盘前端或入口模块预检未通过，已阻止重启以保护当前运行中的控制台（${sample}）。请先补全改动或回滚事务后再重启。`,
        issues: preflight.issues,
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }

    const boundPort = ctx.server.address()?.port ?? ctx.port;
    const restartPayload = {
      ok: true,
      restarting: true,
      previousPid: process.pid,
      port: boundPort,
      bootDigest: freshness.bootDigest,
      currentDigest: freshness.currentDigest,
    };
    res.once('finish', () => {
      setImmediate(async () => {
        try {
          if (typeof ctx.closeServer === 'function') {
            await ctx.closeServer();
          }
          await ctx.onRequestRestart({
            port: boundPort,
            root: ctx.activeRootReal,
            writable: ctx.activeWritable,
            previousPid: process.pid,
          });
        } catch {}
      });
    });
    sendJson(res, 202, restartPayload);
    return true;
  }

  return false;
}
