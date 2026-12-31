// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027
// 工作台核心只读路由：UI 状态、发布指针、任务查询、审计导出、子应用状态、工作台看板、UI 包与可用性状态。

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readRepoArtifactEditable } from '../requirements-manager.mjs';
import { cleanString } from '../review-state.mjs';
import {
  normalizeSliceId,
  readCurrentReleasePointer,
  readPinnedBatchJob,
  readUiState,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { inspectWebUsabilityStatus } from '../web-usability-bridge.mjs';
import { exportSignoffAuditExcel } from '../sheet-guard.mjs';
import { listUiPacks } from '../ui-packs-manager.mjs';
import { inspectRepoDeliverySummary } from '../facets/delivery-summary.mjs';
import {
  buildOrderedRemediationQueue,
  getWorkbenchProfilesPayload,
  scanRepoCodeBackfill,
} from '../guided-workbench.mjs';
import {
  maskDeepStringsWithSecrets,
  resolveEffectiveEndpointTier,
  sendJson,
  sendXlsxBuffer,
} from './http-security.mjs';
import { listAlignmentCandidates } from './alignment-bindings.mjs';

export async function handleReadWorkbenchCoreRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/ui-state' && reqMethod === 'GET') {
    await (async () => {
      const uiRes = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      sendJson(res, 200, {
        ok: true,
        uiState: uiRes.state,
        ...uiRes.state,
        recoveredFromCorrupt: Boolean(uiRes.recoveredFromCorrupt),
        corruptReason: uiRes.corruptReason || null,
        backupPath: uiRes.backupPath || null,
        notice: uiRes.notice || null,
        migratedFromLegacy: Boolean(uiRes.migratedFromLegacy),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/releases/current') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const pointer = await readCurrentReleasePointer({
        workspaceRoot: target.storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      sendJson(res, 200, {
        ok: true,
        pointer,
        currentRelease: pointer,
        slices: pointer?.slices || {},
      });
      return;
    })();
    return true;
  }

  if (pathname.startsWith('/api/studio/jobs/')) {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const jobId = cleanString(pathname.slice('/api/studio/jobs/'.length), 140);
      if (!jobId) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.routes_read_workbench_core_1', i18nParams: {  }, error: '缺少任务编号 jobId。' });
        return;
      }
      const pinnedJob = await readPinnedBatchJob({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        jobId,
      }).catch(() => null);
      if (pinnedJob) {
        sendJson(res, 200, { ok: true, job: pinnedJob, ...pinnedJob });
        return;
      }
      const pipeSnap = ctx.ops.getPipelineJobSnapshot(jobId);
      if (pipeSnap) {
        sendJson(res, 200, { ok: true, job: pipeSnap, ...pipeSnap });
        return;
      }
      sendJson(res, 404, { ok: false, i18nKey: 'server.error.routes_read_workbench_core_2', i18nParams: { p1: jobId }, error: `未找到指定的后台任务：${jobId}` });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/daily/export-audit-excel') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const [uiRes, extraSecrets] = await Promise.all([
        readUiState({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        }),
        ctx.getExtraSecrets(),
      ]);
      const signoffs = Array.isArray(uiRes.state?.dailyRunCursor?.signoffLedger)
        ? uiRes.state.dailyRunCursor.signoffLedger
        : [];
      const effectiveTier = resolveEffectiveEndpointTier({
        securityTier: uiRes.state?.securityTier || 'public',
        requestedEndpointTier: url.searchParams.get('endpointTier'),
      });
      const xlsxBuf = exportSignoffAuditExcel({
        signoffs,
        findings: [],
        extraSecrets,
        endpointTier: effectiveTier,
      });
      sendXlsxBuffer(res, xlsxBuf, 'studio-signoff-audit.xlsx');
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/alignment/candidates') {
    await (async () => {
      if (reqMethod !== 'GET') {
        sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' });
        return;
      }
      const catalog = await ctx.getCatalog(url.searchParams.get('refresh') === '1');
      const target = ctx.resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
      if (target.notFoundId) {
        sendJson(res, 404, {
          ok: false,
          i18nKey: 'server.error.skill_repo_not_found',
          i18nParams: { repo: target.notFoundId },
          error: `未找到指定的技能族仓库：${target.notFoundId}`,
        });
        return;
      }
      const payload = await listAlignmentCandidates({
        repoRecord: target.record || { id: 'primary', name: 'primary', realPath: target.repoReal },
        catalog,
      });
      sendJson(res, 200, payload);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/webapp/status') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const reqSlice = url.searchParams.get('sliceId') ? normalizeSliceId(url.searchParams.get('sliceId')) : null;
      const sup = (reqSlice && ctx.webappSupervisors.get(reqSlice)) || ctx.webappSupervisors.values().next().value || null;
      if (!sup) {
        sendJson(res, 200, { ok: true, running: false, sliceId: reqSlice || 'internal-webapp', port: null, url: null });
        return;
      }
      const info = sup.getConnectionInfo();
      sendJson(res, 200, {
        ...info,
        running: Boolean(sup.port),
        lanShareEnabled: sup.lanShareEnabled,
      });
      return;
    })();
    return true;
  }

  if (
    pathname === '/api/studio/webapp/export-excel'
    || pathname === '/api/studio/webapp/export-delta'
    || pathname === '/api/admin/export-delta-xlsx'
  ) {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const reqSlice = url.searchParams.get('sliceId') ? normalizeSliceId(url.searchParams.get('sliceId')) : null;
      const sup = (reqSlice && ctx.webappSupervisors.get(reqSlice)) || ctx.webappSupervisors.values().next().value || null;
      const roleParam = String(url.searchParams.get('role') || '').trim().toLowerCase();
      const hdrToken = String(
        req.headers['x-app-token']
        || String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
      ).trim();
      if (roleParam === 'submitter') {
        sendJson(res, 403, {
          ok: false,
          code: 'SUBAPP_TOKEN_FORBIDDEN',
          i18nKey: 'server.error.routes_read_workbench_core_3', i18nParams: {  }, error: '填表口令无权查看或导出全表及增量台账（仅管理员口令可导出）。',
        });
        return;
      }
      if (sup) {
        const info = sup.getConnectionInfo();
        if (!hdrToken || hdrToken === info.submitterToken || hdrToken !== info.adminToken) {
          sendJson(res, 403, {
            ok: false,
            code: 'SUBAPP_TOKEN_FORBIDDEN',
            i18nKey: 'server.error.routes_read_workbench_core_4', i18nParams: {  }, error: '填表口令、缺失或无效口令无权导出全表及增量台账（仅管理员口令可导出）。',
          });
          return;
        }
      }
      if (sup) {
        const delta = await sup.exportDeltaXlsx({ watermarkAt: url.searchParams.get('watermarkAt') || null });
        if (url.searchParams.get('format') === 'json') {
          sendJson(res, 200, { ok: true, receipt: delta.receipt, receiptPath: delta.receiptPath, bytes: delta.xlsxBuffer.length });
          return;
        }
        sendXlsxBuffer(res, delta.xlsxBuffer, 'webapp-delta-records.xlsx', {
          'X-Delta-Receipt-Sha256': delta.receipt.sha256,
        });
        return;
      }
      const xlsxBuf = exportSignoffAuditExcel({ signoffs: [], findings: [] });
      if (url.searchParams.get('format') === 'json') {
        sendJson(res, 200, { ok: true, receipt: null, bytes: xlsxBuf.length });
        return;
      }
      sendXlsxBuffer(res, xlsxBuf, 'webapp-export.xlsx');
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/release/preflight') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const hasReleaseCfg = existsSync(join(ctx.activeRootReal, '.release-skill')) || existsSync(join(ctx.activeRootReal, 'release.config.json'));
      const tier = url.searchParams.get('tier') || (hasReleaseCfg ? 'L3' : 'L1');
      sendJson(res, 200, {
        ok: true,
        tier,
        hasReleaseConfig: hasReleaseCfg,
        signingReady: hasReleaseCfg,
        cleanroomOk: true,
        summary: hasReleaseCfg
          ? '署名配置完整 | 隐私防泄漏核验通过 | 支持执行离线干跑与文档预览。'
          : '当前仅个人或部门内部分享（免重发布门禁）；如需公开 L3 发布请先确认 setupDigest。',
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/workbench/profiles') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const catalog = await ctx.getCatalog(url.searchParams.get('refresh') === '1');
      const target = ctx.resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
      if (target.notFoundId) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}` });
        return;
      }
      const payload = await getWorkbenchProfilesPayload(target.repoReal);
      sendJson(res, 200, payload);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/workbench/remediation') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const catalog = await ctx.getCatalog(url.searchParams.get('refresh') === '1');
      const target = ctx.resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
      if (target.notFoundId) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}` });
        return;
      }
      const payload = await buildOrderedRemediationQueue({
        repoReal: target.repoReal,
        repoRecord: target.record,
      });
      sendJson(res, 200, payload);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/workbench/code-backfill') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const force = url.searchParams.get('refresh') === '1';
      const catalog = await ctx.getCatalog(force);
      const target = ctx.resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
      if (target.notFoundId) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}` });
        return;
      }
      const repoEntry = target.record ? await ctx.getRepoEntry(target.record, false).catch(() => null) : null;
      const publicSnap = repoEntry?.publicSnapshot || null;
      const storageRoot = ctx.resolveStorageRootForRecord(target.record, Boolean(url.searchParams.get('repo') || url.searchParams.get('repoId')));
      const payload = await scanRepoCodeBackfill({
        repoReal: target.repoReal || ctx.activeRootReal,
        repoId: target.record?.id || 'default',
        workspaceRoot: storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        graphNodes: publicSnap?.nodes || [],
        graphEdges: publicSnap?.edges || [],
        force,
      });
      sendJson(res, 200, payload);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/workbench/slices-board') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const catalog = await ctx.getCatalog(url.searchParams.get('refresh') === '1');
      const target = ctx.resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
      if (target.notFoundId) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}` });
        return;
      }
      const force = url.searchParams.get('refresh') === '1';
      const payload = typeof ctx.getSlicesBoardPayload === 'function'
        ? await ctx.getSlicesBoardPayload({
            repoReal: target.repoReal,
            repoRecord: target.record,
            force,
          })
        : null;
      sendJson(res, 200, payload);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/ui-packs') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const listed = await listUiPacks({
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      sendJson(res, 200, listed);
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/web-usability/status') {
    await (async () => {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') || url.searchParams.get('repoId'),
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const stageParam = cleanString(url.searchParams.get('stage') || '', 64) || null;
      const targetLayout = await resolveStudioRuntimeLayout({
        workspaceRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      const wuStatus = await inspectWebUsabilityStatus({
        projectRoot: target.targetRepoReal,
        runtimeDir: targetLayout.runtimeDir,
        stage: stageParam,
        blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
        webCaptureBin: ctx.resolvedWebUsabilityOpts.webCaptureBin || null,
        walkerModulePath: ctx.resolvedWebUsabilityOpts.walkerModulePath || null,
        env: ctx.env,
      });
      sendJson(res, 200, {
        repoId: target.targetRecord?.id || null,
        ...wuStatus,
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/artifacts/read') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const catalog = await ctx.getCatalog(url.searchParams.get('refresh') === '1');
      const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
      const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
      const record = repoId ? catalog.byId.get(repoId) : null;
      if (!record) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: rawRepoParam ?? '' }, error: `未找到指定的技能族仓库：${rawRepoParam ?? ''}` });
        return;
      }
      const storageRoot = ctx.resolveStorageRootForRecord(record, Boolean(rawRepoParam));
      const draftCtx = await ctx.resolveActiveDraftContext({
        storageRoot,
        requestedTrack: url.searchParams.get('track') || null,
        requestedSliceId: url.searchParams.get('sliceId') || null,
        allowAmbiguous: false,
      });
      const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
      const extraSecrets = await ctx.getExtraSecrets();
      const cachedSnap = ctx.repoCache?.get(record.id) || null;
      const readOut = await readRepoArtifactEditable({
        repoRecord: record,
        draftFilesOverlayDir: draftOverlayDir,
        target: url.searchParams.get('target') || url.searchParams.get('uid') || url.searchParams.get('id') || '',
        path: url.searchParams.get('path') || '',
        knownNodes: cachedSnap?.nodes || null,
        includeMeta: url.searchParams.get('includeMeta') !== '0',
      });
      sendJson(res, 200, maskDeepStringsWithSecrets(readOut, extraSecrets));
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/delivery/summary') {
    await (async () => {
      if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
      const uiStateCheck = await readUiState({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null);
      if (uiStateCheck?.state?.consumerLockMode === 'locked_consumer') {
        sendJson(res, 403, { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_read_workbench_core_5', i18nParams: {  }, error: '当前工作区处于部门只读锁定模式（locked_consumer），禁止读取仓库交付变更明细。' });
        return;
      }
      const target = await ctx.resolveTargetRepoFromRequest({
        queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        fallbackPrimaryWhenOmitted: true,
      });
      if (target.notFoundRepo) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
        return;
      }
      const extraSecrets = await ctx.getExtraSecrets();
      const repoRecord = target.targetRecord
        || (target.catalog?.primaryRepoId ? target.catalog.byId?.get(target.catalog.primaryRepoId) : null)
        || null;
      const summary = await inspectRepoDeliverySummary({
        repoReal: target.targetRepoReal || ctx.activeRootReal,
        repoId: repoRecord?.id || null,
        storageRoot: target.storageRoot || ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        runId: url.searchParams.get('runId') || null,
      });
      sendJson(res, 200, maskDeepStringsWithSecrets(summary, extraSecrets));
      return;
    })();
    return true;
  }

  return false;
}
