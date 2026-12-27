// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @feature STU001
// @feature STU010
// @scenario S-015

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { FOUNDATION_PACKAGE_VERSION } from 'skill-family-harness-node';
import { inspectRepoAlignment } from '../alignment-inspector.mjs';
import {
  listRepoDirectoryTree,
  readRepoArchifyAsset,
  readRepoDocument,
  readRepoPreviewFile,
} from '../ecosystem.mjs';
import { listInteractiveRequirements } from '../requirements-manager.mjs';
import { getRepoLiveTestStatus, probeThreeTrackSummary } from '../test-suite-runner.mjs';
import { projectTestPayloadForView, resolveRequestTestViewMode, sanitizeTestReceiptForView } from '../test-suite-runner/watchdog-and-diagnostics.mjs';
import { STUDIO_FIVE_BEAT_MANUAL_STEPS, STUDIO_GUIDE_MODEL } from '../guide-content.mjs';
import {
  buildStudioReviewSummary,
  cleanString,
  qualifyRepoTargetId,
  readStudioReviewStore,
  splitQualifiedTargetId,
} from '../review-state.mjs';
import { collectStudioRuntimeView } from '../runtime-bridge.mjs';
import { getStudioNowIso } from '../runtime-store.mjs';
import { collectSessionFleet } from '../session-fleet.mjs';
import { collectStudioStbView, collectStudioTrialsView, issueDriverCsrfToken } from '../stb-bridge.mjs';
import { loadLifecycleSummary } from '../lifecycle-inspector.mjs';
import { listStudioWizardCatalog } from '../template-wizard.mjs';
import {
  MAX_SSE_CLIENTS,
  MIME_TYPES,
  STUDIO_PACKAGE_VERSION,
  injectArchifyBridgeHtml,
  isSafeLoopbackOrigin,
  maskDeepStringsWithSecrets,
  safeDecodeUri,
  sendJson,
} from './http-security.mjs';
import { getReadOnlyShortCacheForContext, withReadOnlyShortCache } from './read-only-short-cache.mjs';
import { resolveGuardHealthForRequest } from './routes-guard.mjs';
import { resolveEffectiveHostSelection } from '../stage-pipeline/environment.mjs';

export async function handleReadCoreRoutes(ctx, req, res, url, pathname, reqMethod) {
if (pathname === '/api/health') {
  if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return true; }
  const runtimeFreshness = ctx.runtimeFreshness ? await ctx.runtimeFreshness.inspectFreshness().catch(() => null) : null;
  const guardHealth = await resolveGuardHealthForRequest(ctx, url);
  sendJson(res, 200, {
    ok: true, service: 'skill-family-studio', studioVersion: STUDIO_PACKAGE_VERSION,
    code: ctx.zombieLockRecovered ? 'ZOMBIE_LOCK_RECOVERED' : 'DAEMON_OK',
    pid: process.pid,
    rootDigest: ctx.activeRootDigest,
    foundationVersion: FOUNDATION_PACKAGE_VERSION,
    writable: ctx.activeWritable,
    zombieLockRecovered: ctx.zombieLockRecovered,
    recoveredJobsCount: ctx.startupRecoveredJobs.recoveredCount,
    ...(runtimeFreshness ? { runtimeFreshness } : {}),
    ...(guardHealth ? { guardHealth } : {}),
    at: getStudioNowIso(),
  });
  return true;
}

if (pathname === '/api/studio/events') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        if (ctx.sseClients.size >= MAX_SSE_CLIENTS) {
          sendJson(res, 503, { ok: false, i18nKey: 'server.error.routes_read_core_1', i18nParams: { p1: MAX_SSE_CLIENTS }, error: `实时事件订阅客户端数量已达上限（${MAX_SSE_CLIENTS}）。` });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          ctx.sseClients.delete(res);
        };
        ctx.sseClients.add(res);
        req.once('close', cleanup);
        req.once('aborted', cleanup);
        res.once('close', cleanup);
        res.once('error', cleanup);
        const lastEventId = req.headers['last-event-id']
          ?? url.searchParams.get('Last-Event-ID')
          ?? url.searchParams.get('lastEventId')
          ?? null;
        const parsedLastId = /^\d+$/.test(String(lastEventId ?? '').trim()) ? Number(String(lastEventId).trim()) : 0;
        try {
          res.write(`event: connected\ndata: ${JSON.stringify({ writable: ctx.activeWritable, latestSeq: ctx.globalSseSeq, at: new Date().toISOString() })}\n\n`);
          if (parsedLastId > 0) {
            for (const item of ctx.globalSseBuffer) {
              if (item.seq > parsedLastId) res.write(item.frame);
            }
          }
        } catch {
          cleanup();
        }
        return;
  })();
  return true;
}

if (pathname === '/api/studio/env' && req.method === 'GET') {
  await (async () => {
        const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_read_core_2', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的环境读取请求。' });
          return;
        }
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
        const rawPreEntry = await ctx.ops.inspectPreEntryReadiness({
          root: ctx.activeRootReal,
          env: ctx.env,
          homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
          effectiveHostId: envState?.effectiveHostId || null,
          preferredHostId: envState?.preferredHostId || ctx.activePreferredHostId || 'auto',
          cliEnvInitScript: envState?.cliEnvInitScript || '',
          probeHostsFn: () => ctx.getCliHostsCached(false),
        }).catch(() => null);
        const preEntryReadiness = rawPreEntry
          ? maskDeepStringsWithSecrets(rawPreEntry, ctx.cachedSecretLiterals, 'intranet_private')
          : null;
        if (Array.isArray(preEntryReadiness?.cliHosts)) {
          ctx.cachedCliHostsProbe = preEntryReadiness.cliHosts;
          ctx.cliHostsProbeAt = Date.now();
        }
        const unifiedAvailableHosts = Array.isArray(preEntryReadiness?.cliHosts) && preEntryReadiness.cliHosts.length > 0
          ? preEntryReadiness.cliHosts
          : envState?.availableHosts;
        const firstReadyHostId = Array.isArray(unifiedAvailableHosts)
          ? (unifiedAvailableHosts.find(h => h && (h.available || h.ready))?.hostId || null)
          : null;
        const hostResolvedFrom = envState?.hostResolvedFrom || ((envState?.preferredHostId && envState.preferredHostId !== 'auto') ? 'explicit' : 'auto');
        const explicitUnavailable = hostResolvedFrom === 'explicit' && (envState?.preferredHostUnavailable === true || envState?.effectiveHostId === null);
        let unifiedEffectiveHostId = (envState?.effectiveHostId && envState.effectiveHostId !== 'auto') ? envState.effectiveHostId : null;
        if (!unifiedEffectiveHostId && !explicitUnavailable) {
          unifiedEffectiveHostId = hostResolvedFrom === 'auto' && Array.isArray(unifiedAvailableHosts) && unifiedAvailableHosts.length > 0
            ? (resolveEffectiveHostSelection(unifiedAvailableHosts, 'auto').hostId || firstReadyHostId || null)
            : (firstReadyHostId || null);
        }
        const csrf = issueDriverCsrfToken();
        sendJson(res, 200, {
          ...envState,
          ...(Array.isArray(unifiedAvailableHosts) ? { availableHosts: unifiedAvailableHosts } : {}),
          effectiveHostId: unifiedEffectiveHostId,
          ok: true,
          rootDigest: ctx.activeRootDigest,
          readonlyLocked: Boolean(ctx.readonlyLocked),
          preEntryReadiness,
          setupInstallStatus: ctx.setupInstaller.getStatus(),
          csrfToken: csrf.token,
          csrfExpiresAt: csrf.expiresAt,
        });
        return;
  })();
  return true;
}

if (pathname === '/api/studio/setup/install/status') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_read_core_3', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的安装状态读取请求。' });
          return;
        }
        sendJson(res, 200, maskDeepStringsWithSecrets(ctx.setupInstaller.getStatus(), ctx.cachedSecretLiterals, 'intranet_private'));
        return;
  })();
  return true;
}

if (pathname === '/api/studio/app-status') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const status = await ctx.ops.inspectAppInstallStatus({
          platform: url.searchParams.get('platform') || undefined,
          homeDir: ctx.homeDir,
          targetDir: url.searchParams.get('targetDir') || undefined,
        });
        sendJson(res, 200, status);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/pipeline/stream') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_read_core_4', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的流水线 SSE 流订阅。' });
          return;
        }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const lastEventId = req.headers['last-event-id']
          ?? url.searchParams.get('Last-Event-ID')
          ?? url.searchParams.get('lastEventId')
          ?? null;
        const sub = jobId
          ? ctx.ops.subscribePipelineJob(jobId, res, { lastEventId })
          : { ok: false, statusCode: 404, i18nKey: 'server.error.routes_read_core_5', i18nParams: {  }, error: '缺少流水线任务编号 jobId。' };
        if (!sub.ok) {
          sendJson(res, sub.statusCode || 404, { ok: false, ...(sub.i18nKey ? { i18nKey: sub.i18nKey, i18nParams: sub.i18nParams || {} } : (sub.error ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sub.error } } : { i18nKey: 'server.error.pipeline_job_not_found', i18nParams: { jobId } })), error: sub.error || `未找到指定的流水线任务：${jobId}` });
        }
        return;
  })();
  return true;
}

if (pathname === '/api/studio/pipeline/job') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const snap = jobId ? ctx.ops.getPipelineJobSnapshot(jobId) : null;
        if (!snap) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.routes_read_core_6', i18nParams: { p1: jobId }, error: `未找到指定的流水线任务：${jobId}` });
          return;
        }
        sendJson(res, 200, { ok: true, ...snap });
        return;
  })();
  return true;
}

if (pathname === '/api/studio/state') {
  await (async () => {
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
    const force = url.searchParams.get('refresh') === '1';
    const catalog = await ctx.getCatalog(force);
    ctx.refreshRuntimeWatchers(catalog);
    const fb = ctx.getLegacyFallback(catalog);
    const reqRepoId = cleanString(url.searchParams.get('repo') ?? url.searchParams.get('repoId') ?? '', 240);
    const targetRecord = (reqRepoId && catalog.byId.get(reqRepoId)) || (catalog.primaryRepoId && catalog.byId.get(catalog.primaryRepoId)) || null;
    const activeModule = cleanString(url.searchParams.get('module') || 'dialogue', 60) || 'dialogue';
    const trackOverride = url.searchParams.get('track') || null;
    const sliceIdOverride = url.searchParams.get('sliceId') || null;
    const resolvedRepoReal = targetRecord?.realPath || ctx.activeRootReal;
    const resolvedRepoId = targetRecord?.id || reqRepoId || catalog.primaryRepoId || 'workspace';
    const cacheStatusHeader = status => { try { res.setHeader('X-Studio-Read-Cache', status); } catch {} };
    const payload = await withReadOnlyShortCache({
      cacheInstance: getReadOnlyShortCacheForContext(ctx),
      writable: ctx.activeWritable,
      route: '/api/studio/state', repoId: resolvedRepoId, module: activeModule, track: trackOverride || '', sliceId: sliceIdOverride || '',
      repoReal: resolvedRepoReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, reviewsPath: ctx.reviewsPath || null,
      refresh: force, onCacheStatus: cacheStatusHeader,
    }, async () => {
      const lcSummaryPromise = loadLifecycleSummary({ root: ctx.activeRoot, catalog, repoId: targetRecord?.id || reqRepoId || null });
      const [repoEntry, store] = await Promise.all([
        targetRecord ? ctx.getRepoEntry(targetRecord, force, { allowStaleOnTransientError: true }) : Promise.resolve(null),
        readStudioReviewStore(ctx.activeRoot, { reviewsPath: ctx.reviewsPath, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, legacyFallbackRoot: fb.legacyFallbackRoot, defaultPrimaryRepoId: fb.defaultPrimaryRepoId }),
      ]);
      const targetRepoPublic = targetRecord ? catalog.repos.find(r => r.id === targetRecord.id) : null;
      const [targetBundle, lcSummary] = await Promise.all([
        ctx.computeTargetLifecycleBundle({ record: targetRecord, repoReal: resolvedRepoReal, storageRoot: ctx.resolveStorageRootForRecord(targetRecord, Boolean(reqRepoId)), store, catalog, activeModule, trackOverride, sliceIdOverride, allowAmbiguous: true, forceRefresh: force, repoEntry }),
        lcSummaryPromise,
      ]);
      return {
        ok: true, ...(repoEntry?.staleWhileWriting ? { staleWhileWriting: true } : {}),
        writable: ctx.activeWritable, studioVersion: STUDIO_PACKAGE_VERSION, rootDigest: ctx.activeRootDigest,
        defaultTab: ctx.normalizedDefaultTab, defaultRepo: ctx.defaultRepo, updatedAt: store.updatedAt, decisions: store.decisions, annotations: store.annotations,
        guide: { ...STUDIO_GUIDE_MODEL, manualSteps: STUDIO_FIVE_BEAT_MANUAL_STEPS },
        ownsLifecycleMatrix: Boolean(targetRepoPublic?.ownsLifecycleMatrix ?? lcSummary?.ownedByCurrentRepo),
        lifecycle: lcSummary, lifecycleProgress: targetBundle.lifecycleProgress,
        evalVaultCases: targetBundle.evalVaultCases, evalVaultHumanOracleDigest: targetBundle.evalVaultHumanOracleDigest,
        ecosystem: { available: catalog.available, count: catalog.count, primaryRepoId: catalog.primaryRepoId, repos: catalog.repos },
      };
    });
    sendJson(res, 200, payload);
    return;
  })();
  return true;
}

if (pathname === '/api/studio/repos') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const force = url.searchParams.get('refresh') === '1';
        const catalog = await ctx.getCatalog(force);
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const targetId = rawRepoParam ? rawRepoParam.trim() : catalog.primaryRepoId;
        const targetPub = targetId ? catalog.repos.find(r => r.id === targetId) : null;
        sendJson(res, 200, {
          ok: true,
          available: catalog.available,
          count: catalog.count,
          primaryRepoId: catalog.primaryRepoId,
          ownsLifecycleMatrix: Boolean(targetPub?.ownsLifecycleMatrix),
          repos: catalog.repos,
        });
        return;
  })();
  return true;
}

if (pathname === '/api/studio/repo') {
  await (async () => {
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
    const force = url.searchParams.get('refresh') === '1';
    const catalog = await ctx.getCatalog(force);
    const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
    const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
    const record = repoId ? catalog.byId.get(repoId) : null;
    if (!record) {
      sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: repoId || '' }, error: `未找到指定的技能族仓库：${repoId || ''}` });
      return;
    }
    const activeModule = cleanString(url.searchParams.get('module') || 'dialogue', 60) || 'dialogue';
    const trackOverride = url.searchParams.get('track') || null;
    const sliceIdOverride = url.searchParams.get('sliceId') || null;
    const cacheStatusHeader = status => { try { res.setHeader('X-Studio-Read-Cache', status); } catch {} };
    const payload = await withReadOnlyShortCache({
      cacheInstance: getReadOnlyShortCacheForContext(ctx),
      writable: ctx.activeWritable,
      route: '/api/studio/repo', repoId: record.id, module: activeModule, track: trackOverride || '', sliceId: sliceIdOverride || '',
      repoReal: record.realPath, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, reviewsPath: ctx.reviewsPath || null,
      refresh: force, onCacheStatus: cacheStatusHeader,
    }, async () => {
      const entry = await ctx.getRepoEntry(record, force, { allowStaleOnTransientError: true });
      const targetBundle = await ctx.computeTargetLifecycleBundle({
        record, repoReal: record.realPath, storageRoot: ctx.resolveStorageRootForRecord(record, Boolean(rawRepoParam)),
        catalog, activeModule, trackOverride, sliceIdOverride, allowAmbiguous: true, forceRefresh: force, repoEntry: entry,
      });
      const repoPublic = catalog.repos.find(r => r.id === record.id) || null;
      return {
        ok: true, ...(entry.staleWhileWriting ? { staleWhileWriting: true } : {}), repo: repoPublic,
        ownsLifecycleMatrix: Boolean(repoPublic?.ownsLifecycleMatrix), snapshot: entry.publicSnapshot,
        lifecycleProgress: targetBundle.lifecycleProgress, evalVaultCases: targetBundle.evalVaultCases,
        evalVaultHumanOracleDigest: targetBundle.evalVaultHumanOracleDigest,
      };
    });
    const viewMode = await resolveRequestTestViewMode(ctx, url);
    sendJson(res, 200, projectTestPayloadForView(payload, viewMode));
    return;
  })();
  return true;
}

if (pathname === '/api/studio/repo/tree') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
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
        const maxEntriesRaw = url.searchParams.get('maxEntries');
        const treeOpts = {
          ...(maxEntriesRaw ? { maxEntries: Number(maxEntriesRaw) } : {}),
          draftFilesOverlayDir: draftCtx.filesDir || null,
        };
        const tree = await listRepoDirectoryTree(record, treeOpts, {
          draftFilesOverlayDir: draftCtx.filesDir || null,
        });
        sendJson(res, 200, {
          ...tree,
          track: draftCtx.track,
          sliceId: draftCtx.sliceId,
        });
        return;
  })();
  return true;
}

if (pathname === '/api/studio/repo/file') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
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
        const maxBytesRaw = url.searchParams.get('maxBytes');
        const previewOpts = {
          path: url.searchParams.get('path') ?? '',
          ...(maxBytesRaw ? { maxBytes: Number(maxBytesRaw) } : {}),
          draftFilesOverlayDir: draftCtx.filesDir || null,
        };
        const preview = await readRepoPreviewFile(record, previewOpts, {
          draftFilesOverlayDir: draftCtx.filesDir || null,
        });
        sendJson(res, 200, {
          ...preview,
          track: draftCtx.track,
          sliceId: draftCtx.sliceId,
        });
        return;
  })();
  return true;
}

if (pathname === '/api/studio/requirements') {
  await (async () => {
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
    const force = url.searchParams.get('refresh') === '1';
    const catalog = await ctx.getCatalog(force);
    const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
    const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
    const record = repoId ? catalog.byId.get(repoId) : null;
    if (!record) {
      sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: rawRepoParam ?? '' }, error: `未找到指定的技能族仓库：${rawRepoParam ?? ''}` });
      return;
    }
    const trackOverride = url.searchParams.get('track') || null;
    const sliceIdOverride = url.searchParams.get('sliceId') || null;
    const activeModule = cleanString(url.searchParams.get('module') || '', 60) || '';
    const cacheStatusHeader = status => { try { res.setHeader('X-Studio-Read-Cache', status); } catch {} };
    const payload = await withReadOnlyShortCache({
      cacheInstance: getReadOnlyShortCacheForContext(ctx),
      writable: ctx.activeWritable,
      route: '/api/studio/requirements', repoId: record.id, module: activeModule, track: trackOverride || '', sliceId: sliceIdOverride || '',
      repoReal: record.realPath, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, reviewsPath: ctx.reviewsPath || null,
      refresh: force, onCacheStatus: cacheStatusHeader,
    }, async () => {
      const storageRoot = ctx.resolveStorageRootForRecord(record, Boolean(rawRepoParam));
      const fb = ctx.getLegacyFallback(catalog);
      const [draftCtx, entry, store] = await Promise.all([
        ctx.resolveActiveDraftContext({ storageRoot, requestedTrack: trackOverride, requestedSliceId: sliceIdOverride, allowAmbiguous: false }),
        ctx.getRepoEntry(record, force),
        readStudioReviewStore(ctx.activeRoot, { reviewsPath: ctx.reviewsPath, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, legacyFallbackRoot: fb.legacyFallbackRoot, defaultPrimaryRepoId: fb.defaultPrimaryRepoId }),
      ]);
      const listRes = await listInteractiveRequirements({
        repoRecord: record, catalog, runtimeDir: ctx.activeLayout.runtimeDir, snapshot: entry.publicSnapshot,
        reviewStore: store, writable: ctx.activeWritable, draftFilesOverlayDir: draftCtx.filesDir || null,
      });
      return { ...listRes, track: draftCtx.track, sliceId: draftCtx.sliceId };
    });
    sendJson(res, 200, payload);
    return;
  })();
  return true;
}

if (pathname === '/api/studio/tests/status') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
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
        const [entry, liveStatus] = await Promise.all([
          ctx.getRepoEntry(record, url.searchParams.get('refresh') === '1'),
          getRepoLiveTestStatus(record, ctx.activeLayout.runtimeDir, {
            track: draftCtx.track,
            sliceId: draftCtx.sliceId,
            draftFilesOverlayDir: draftCtx.filesDir || null,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
            repoId: record.id,
          }),
        ]);
        let hasSmokeScript = false;
        try {
          const pkgJsonPath = join(record.realPath, 'package.json');
          if (existsSync(pkgJsonPath)) {
            const pkgParsed = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
            hasSmokeScript = Boolean(pkgParsed?.scripts?.['test:smoke'] && String(pkgParsed.scripts['test:smoke']).trim());
          }
        } catch {}
        const viewMode = await resolveRequestTestViewMode(ctx, url);
        const threeTrackSummary = await probeThreeTrackSummary({ repoReal: record.realPath, runtimeDir: ctx.activeLayout.runtimeDir, profileContext: entry.publicSnapshot.profileContext, liveStatus }).catch(() => ({ eligible: false }));
        sendJson(res, 200, projectTestPayloadForView({
          ok: true, repoId: record.id, repoName: record.name, track: draftCtx.track, sliceId: draftCtx.sliceId, hasSmokeScript,
          hasValidPassReceipt: liveStatus.hasValidPassReceipt,
          currentFingerprint: liveStatus.currentFingerprint,
          currentCompositeFingerprint: liveStatus.currentCompositeFingerprint,
          dirtySinceLastPass: liveStatus.dirtySinceLastPass,
          latestReceipt: sanitizeTestReceiptForView(liveStatus.latestReceipt, viewMode),
          lastPassedReceipt: sanitizeTestReceiptForView(liveStatus.lastPassedReceipt, viewMode),
          scriptStatuses: liveStatus.scriptStatuses,
          discoveredTestFilesDetailed: liveStatus.discoveredTestFilesDetailed,
          discoveredRuntimeKinds: liveStatus.discoveredRuntimeKinds,
          remoteReceipt: liveStatus.remoteReceipt, remoteGitState: liveStatus.remoteGitState || null,
          remoteRecommendedCommand: liveStatus.remoteRecommendedCommand,
          activeJobs: ctx.testRunner.listActiveJobs(record.id),
          testSuite: entry.publicSnapshot.testSuite,
          threeTrackSummary,
        }, viewMode));
        return;
  })();
  return true;
}

if (pathname === '/api/studio/tests/stream') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_read_core_7', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的测试 SSE 流订阅。' });
          return;
        }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const lastEventId = req.headers['last-event-id']
          ?? url.searchParams.get('Last-Event-ID')
          ?? url.searchParams.get('lastEventId')
          ?? null;
        const viewMode = await resolveRequestTestViewMode(ctx, url);
        const sub = jobId
          ? ctx.testRunner.subscribeStream(jobId, res, { lastEventId, viewMode })
          : { ok: false, statusCode: 404, i18nKey: 'server.error.routes_read_core_8', i18nParams: {  }, error: '缺少测试任务编号 jobId。' };
        if (!sub.ok) {
          sendJson(res, sub.statusCode || 404, { ok: false, ...(sub.i18nKey ? { i18nKey: sub.i18nKey, i18nParams: sub.i18nParams || {} } : (sub.error ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sub.error } } : { i18nKey: 'server.error.test_run_job_not_found', i18nParams: { jobId } })), error: sub.error || `未找到指定的测试运行任务：${jobId}` });
        }
        return;
  })();
  return true;
}

if (pathname === '/api/studio/doc') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const requestedRepoId = url.searchParams.get('repo') || '';
        const catalog = (ctx.cachedCatalog && (!requestedRepoId || ctx.cachedCatalog.byId.has(requestedRepoId)))
          ? ctx.cachedCatalog
          : await ctx.getCatalog(false);
        const repoId = requestedRepoId || catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: repoId || '' }, error: `未找到指定的技能族仓库：${repoId || ''}` });
          return;
        }
        const docReqOpts = {
          path: url.searchParams.get('path'),
          uid: url.searchParams.get('uid'),
        };
        const cachedHit = ctx.repoCache.get(record.id);
        let doc = null;
        if (cachedHit?.entry) {
          try {
            doc = await readRepoDocument(record, cachedHit.entry, docReqOpts);
            if (Date.now() - cachedHit.at >= 20000) {
              void ctx.getRepoEntry(record, true).catch(() => {});
            }
          } catch (err) {
            if (err?.statusCode !== 404) throw err;
          }
        }
        if (!doc) {
          const entry = await ctx.getRepoEntry(record, false);
          doc = await readRepoDocument(record, entry, docReqOpts);
        }
        sendJson(res, 200, doc);
        return;
  })();
  return true;
}

if (pathname.startsWith('/api/studio/archify/')) {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const rawRest = req.url.split('?')[0].slice('/api/studio/archify/'.length);
        const slashIdx = rawRest.indexOf('/');
        if (slashIdx <= 0) { sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_read_core_9', i18nParams: {  }, error: '缺少 Archify 仓库或资源路径。' }); return; }
        const repoId = safeDecodeUri(rawRest.slice(0, slashIdx), '仓库标识');
        const assetRel = safeDecodeUri(rawRest.slice(slashIdx + 1), '资源路径');
        const catalog = await ctx.getCatalog(false);
        const record = catalog.byId.get(repoId);
        if (!record) { sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: repoId }, error: `未找到指定的技能族仓库：${repoId}` }); return; }
        const entry = await ctx.getRepoEntry(record, false);
        const { cleanPath, bytes } = await readRepoArchifyAsset(record, entry, assetRel);
        const ext = extname(cleanPath).toLowerCase();
        const isHtml = ext === '.html' || ext === '.htm';
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        };
        let payload = bytes;
        if (isHtml) {
          headers['Content-Security-Policy'] = 'sandbox allow-scripts';
          payload = Buffer.from(injectArchifyBridgeHtml(bytes.toString('utf8')), 'utf8');
        }
        res.writeHead(200, headers);
        res.end(payload);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/summary') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
        const fb = ctx.getLegacyFallback(catalog);
        const store = await readStudioReviewStore(ctx.activeRoot, {
          reviewsPath: ctx.reviewsPath,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          legacyFallbackRoot: fb.legacyFallbackRoot,
          defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        });
        const itemMetaByTarget = new Map();
        const touchedRepos = new Set();
        for (const qt of Object.keys(store.decisions ?? {})) {
          const { repoId } = splitQualifiedTargetId(qt);
          if (repoId) touchedRepos.add(repoId);
        }
        for (const ann of store.annotations ?? []) {
          const { repoId } = splitQualifiedTargetId(ann?.target || '');
          if (repoId) touchedRepos.add(repoId);
        }
        const exactReviewCountsByRepo = new Map();
        for (const r of catalog.repos || []) {
          if (r?.id && (touchedRepos.has(r.id) || r.realPath === ctx.activeRootReal || catalog.repos.length <= 3)) {
            touchedRepos.add(r.id);
          }
        }
        for (const rid of touchedRepos) {
          const rec = catalog.byId.get(rid);
          if (!rec) continue;
          try {
            const entry = await ctx.getRepoEntry(rec, false);
            const items = entry.publicSnapshot.reviewItems || [];
            exactReviewCountsByRepo.set(rid, items.length);
            for (const it of items) {
              const qt = qualifyRepoTargetId(rid, it.target || it.uid);
              itemMetaByTarget.set(qt, { title: it.title || '', summary: it.summary || '', typeLabel: it.typeLabel || '', contentSha256: it.contentSha256 || null, hasGit: it.hasGit, isDirty: it.isDirty, isCommittedUnmerged: it.isCommittedUnmerged, mtimeMs: it.mtimeMs ?? null, reviewScope: it.reviewScope || null });
            }
          } catch {}
        }
        const summaryRepos = (catalog.repos || []).map(r => (
          exactReviewCountsByRepo.has(r.id)
            ? { ...r, reviewableCount: exactReviewCountsByRepo.get(r.id) }
            : r
        ));
        const summary = buildStudioReviewSummary(store, { repos: summaryRepos, itemMetaByTarget });
        if (url.searchParams.get('format') === 'markdown') {
          res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(Buffer.from(summary.markdown, 'utf8'));
          return;
        }
        sendJson(res, 200, { ok: true, writable: ctx.activeWritable, updatedAt: store.updatedAt, ...summary });
        return;
  })();
  return true;
}

if (pathname === '/api/studio/lifecycle') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const force = url.searchParams.get('refresh') === '1';
        const catalog = await ctx.getCatalog(force);
        const reqRepo = url.searchParams.get('repo') || null;
        const lc = await ctx.getLifecyclePayload(catalog, reqRepo, force);
        sendJson(res, 200, lc);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/alignment') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(url.searchParams.get('refresh') === '1');
        const repoId = url.searchParams.get('repo') || catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: repoId || '' }, error: `未找到指定的技能族仓库：${repoId || ''}` });
          return;
        }
        const alignment = await inspectRepoAlignment(record, catalog);
        sendJson(res, 200, alignment);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/runtime' || pathname === '/api/monitor/snapshot') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
        const selectedRepoId = url.searchParams.get('repo') || catalog.primaryRepoId;
        const extraTargets = ctx.sandboxHandle ? [ctx.sandboxHandle.targetEntry] : [];
        const rt = await collectStudioRuntimeView({
          root: ctx.activeRoot,
          catalog,
          selectedRepoId,
          registryPath: ctx.runtimeRegistryPath,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          extraTargets,
          hasActiveSandboxLock: Boolean(ctx.sandboxHandle?.isLockHeld?.()),
          lockWarnMs: ctx.lockWarnMs,
          allowedRoots: ctx.allowedRoots,
          workbenchUrl: ctx.workbenchUrl,
        });
        sendJson(res, 200, rt);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/fleet') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
        const strictCurrentRepoOnly = ctx.activeScanRoots === 'none'
          || (Array.isArray(ctx.activeScanRoots) && ctx.activeScanRoots.length === 0);
        const fleet = await collectSessionFleet({
          root: ctx.activeRoot,
          catalog,
          sandboxActive: Boolean(ctx.sandboxHandle),
          hostHomeDir: ctx.effectiveHostHomeDir,
          env: ctx.env,
          strictCurrentRepoOnly,
        });
        sendJson(res, 200, fleet);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/stb') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const stbPayload = await collectStudioStbView({ root: ctx.activeRoot });
        sendJson(res, 200, stbPayload);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/trials') {
  await (async () => {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const catalog = await ctx.getCatalog(false);
        const trialsPayload = await collectStudioTrialsView({ root: ctx.activeRoot, catalog });
        sendJson(res, 200, trialsPayload);
        return;
  })();
  return true;
}

if (pathname === '/api/studio/wizard/catalog') {
  await (async () => {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        const wizCat = await listStudioWizardCatalog({ root: ctx.activeRoot, allowedRoots: ctx.allowedRoots });
        sendJson(res, 200, wizCat);
        return;
  })();
  return true;
}

  return false;
}
