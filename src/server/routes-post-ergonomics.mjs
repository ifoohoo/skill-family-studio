// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// G5 测试收据摘要受控同步与 G6 常驻工作台串行平滑重启 POST 路由

import { refreshRepoVersionLockIfPresent } from '../requirements-manager/mutations.mjs';
import { getRepoLiveTestStatus, createThreeTrackReviewAssignment, recordThreeTrackReview } from '../test-suite-runner.mjs';
import { sendJson } from './http-security.mjs';
import { preflightUiAndServerBundle } from './ui-bundle-snapshot.mjs';
import { syncVerifiedReceiptDigest } from './runtime-freshness.mjs';

export async function handlePostErgonomicsRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/tests/sync-receipt-digest') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('同步测试收据摘要')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, { ok: false, error: '当前控制台处于只读模式，禁止同步测试收据摘要。' });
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
        });
      },
    });
    if (!result.ok) {
      sendJson(res, result.statusCode || 409, {
        ok: false,
        code: result.code || 'SYNC_RECEIPT_FAILED',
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

  if (pathname === '/api/studio/tests/three-track-dispatch') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('派发多模态复核')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, { ok: false, error: '当前控制台处于只读模式，禁止派发多模态复核。' });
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
        error: result.error || '派发多模态复核失败。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const csrfFields = mut.issueNextCsrfFields();
    const writebackToken = csrfFields.nextCsrfToken || csrfFields.csrfToken || null;
    const prompt = `${result.prompt}${writebackToken ? `\n本次回写 csrfToken=${writebackToken}；仅在上述本地写接口使用，不要写入仓库文件。` : ''}`;
    ctx.broadcast?.('repo_changed', { repoId: record.id, reason: 'three_track_review_dispatched', track: result.assignment.track });
    sendJson(res, 200, { ...result, prompt, repoId: record.id, ...csrfFields });
    return true;
  }

  if (pathname === '/api/studio/tests/three-track-review') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('登记三轨复核结论')) return true;
    if (!ctx.activeWritable) {
      sendJson(res, 403, { ok: false, error: '当前控制台处于只读模式，禁止登记三轨复核结论。' });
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
    });
    const result = typeof ctx.enqueueWrite === 'function'
      ? await ctx.enqueueWrite(runWrite, { rootReal: record.realPath, owner: 'three-track-review' })
      : await runWrite();
    if (!result.ok) {
      sendJson(res, result.statusCode || 400, {
        ok: false,
        code: result.code || 'THREE_TRACK_REVIEW_FAILED',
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
    sendJson(res, 200, {
      ...result,
      repoId: record.id,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  if (pathname === '/api/studio/runtime/restart') {
    if (reqMethod !== 'POST') {
      sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' });
      return true;
    }
    if (await mut.rejectIfConsumerLocked('平滑重启工作台')) return true;
    if (!mut.requireV1Csrf('平滑重启工作台')) return true;
    if (mut.body?.confirm !== true) {
      sendJson(res, 400, {
        ok: false,
        code: 'CONFIRM_REQUIRED',
        error: '平滑重启工作台需要显式传入 confirm: true。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const freshness = await ctx.runtimeFreshness?.inspectFreshness?.(true);
    if (!freshness?.canRestart || typeof ctx.onRequestRestart !== 'function') {
      sendJson(res, 409, {
        ok: false,
        code: 'RESTART_UNAVAILABLE',
        error: '当前运行模式不支持自动平滑重启（例如临时测试端口或未接入 CLI 托管重启回调），请手动重启服务。',
        ...mut.issueNextCsrfFields(),
      });
      return true;
    }
    const activeWork = typeof ctx.inspectActiveWork === 'function' ? ctx.inspectActiveWork() : { busy: false, reasons: [] };
    if (activeWork.busy && mut.body?.force !== true) {
      sendJson(res, 409, {
        ok: false,
        code: 'ACTIVE_WORK_IN_PROGRESS',
        error: `当前存在进行中的受控任务（${activeWork.reasons.join('、')}），请等待完成后再重启，或显式确认强制中断。`,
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
        error: `磁盘前端或入口模块预检未通过，已阻止重启以保护当前运行中的控制台（${sample}）。请先补全改动或回滚事务后再重启。`,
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
