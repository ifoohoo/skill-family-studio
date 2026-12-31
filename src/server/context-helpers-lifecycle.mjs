// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-027
// 服务端上下文生命周期聚合与三真值发布门禁校验辅助函数。

import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { listInteractiveRequirements } from '../requirements-manager.mjs';
import { computeRepoCompositeFingerprint, getRepoLiveTestStatus, probeThreeTrackSummary } from '../test-suite-runner.mjs';
import { readStudioReviewStore } from '../review-state.mjs';
import {
  resolveEffectiveRuntimeLlm,
  deriveLifecycleAndSubpathTree,
  readCurrentReleasePointer,
  readPendingConfirmStore,
  readUiState,
} from '../runtime-store.mjs';
import { evaluateWebUsabilityStageGate } from '../web-usability-bridge.mjs';
import { isPureDocsExemptRepo, listEvalVaultCases, readBlindEvalReceipt } from '../blind-eval-runner.mjs';
import { resolveBlindEvalEntryAndCodePresence } from '../blind-eval-runner/sandbox.mjs';
import { buildSlicesBoardPayload } from '../guided-workbench.mjs';
import {
  buildRepoSlicedReviewSummary,
  buildScopedReviewStore,
  evaluateReviewItemEffectiveStatus,
  hasValidIndependentReviewReceipt,
} from './http-security.mjs';

function normalizeAnchorToken(raw) {
  let s = String(raw || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  if (s.startsWith('repo:')) {
    const parts = s.split(':');
    if (parts.length >= 3) s = parts.slice(2).join(':');
  }
  return s.replace(/^\.\//, '');
}

function hasIdeaMarker(raw) {
  return String(raw || '').toUpperCase().includes('IDEA-');
}

function resolveSupportVerifiedCodeAnchor({ reviewItems, store, repoId, repoReal, anchor = null, mentions = [] }) {
  const rawList = [];
  if (anchor !== null && anchor !== undefined) rawList.push(anchor);
  if (Array.isArray(mentions)) {
    for (const m of mentions) {
      if (m !== null && m !== undefined) rawList.push(m);
    }
  }
  const candidates = [];
  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const v = entry.trim();
      if (v) candidates.push({ raw: v, tokens: [v] });
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const fields = [entry.id, entry.uid, entry.code, entry.target, entry.path, entry.relPath, entry.artifactId, entry.docId]
        .filter(v => typeof v === 'string' && v.trim())
        .map(v => v.trim());
      if (fields.length > 0) candidates.push({ raw: fields[0], tokens: [...new Set(fields)] });
    }
  }
  if (candidates.length === 0) return { ok: false, reason: 'missing_anchor', matchedItem: null, ideaOnly: false };

  const { scopedStore, slicedDecisions } = buildScopedReviewStore({ store, repoId, repoReal });
  const items = Array.isArray(reviewItems) ? reviewItems : [];
  let sawIdeaCandidate = false;
  let sawNonIdeaCandidate = false;
  let sawUnverifiedMatched = null;

  for (const cand of candidates) {
    const hasIdea = cand.tokens.some(hasIdeaMarker);
    const cleanTokens = cand.tokens.filter(t => !hasIdeaMarker(t)).map(normalizeAnchorToken).filter(Boolean);
    if (hasIdea && cleanTokens.length === 0) {
      sawIdeaCandidate = true;
      continue;
    }
    if (cleanTokens.length === 0) continue;
    sawNonIdeaCandidate = true;
    const candSet = new Set(cleanTokens);

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const itemType = String(item.type || item.typeKey || '').trim().toLowerCase();
      const idFields = [item.id, item.uid, item.code, item.target, item.path, item.relPath];
      if (itemType === 'idea' || idFields.some(hasIdeaMarker)) continue;

      const itemTokens = new Set();
      for (const f of idFields) {
        const norm = normalizeAnchorToken(f);
        if (!norm) continue;
        itemTokens.add(norm);
        if (norm.toLowerCase().endsWith('.md')) {
          const stem = basename(norm).slice(0, -3);
          if (stem) itemTokens.add(stem);
        }
      }
      if (![...candSet].some(t => itemTokens.has(t))) continue;
      if (itemType !== 'spec' && itemType !== 'design') {
        sawUnverifiedMatched = item.id || item.uid || item.target || item.path || cand.raw;
        continue;
      }
      const hasStrictReceipt = hasValidIndependentReviewReceipt(item, { strictIndependent: true });
      const { eff } = evaluateReviewItemEffectiveStatus(item, repoId, scopedStore, slicedDecisions);
      const isFinalizedBaseline = item.reviewScope === 'baseline'
        && eff !== 'changes_requested' && eff !== 'reviewing' && eff !== 'deferred';
      if (hasStrictReceipt && (eff === 'approved' || isFinalizedBaseline)) {
        return {
          ok: true,
          reason: 'verified_anchor',
          matchedItem: { id: item.id || item.uid || item.target || item.path || cand.raw, type: itemType, reviewScope: item.reviewScope || 'active' },
          ideaOnly: false,
        };
      }
      sawUnverifiedMatched = item.id || item.uid || item.target || item.path || cand.raw;
    }
  }

  if (sawIdeaCandidate && !sawNonIdeaCandidate) {
    return { ok: false, reason: 'idea_anchor_forbidden', matchedItem: null, ideaOnly: true };
  }
  if (sawUnverifiedMatched) {
    return { ok: false, reason: 'anchor_not_verified_spec_or_design', matchedItem: sawUnverifiedMatched, ideaOnly: false };
  }
  return { ok: false, reason: 'anchor_not_found_in_review_items', matchedItem: null, ideaOnly: sawIdeaCandidate };
}

export function createLifecycleGateHelpers(
  ctx,
  {
    resolveStorageRootForRecord,
    resolveActiveDraftContext,
    readUnifiedClarifyStateForRoot,
  },
) {
  let slicesBoardEpoch = 0;
  const wrappedCacheMap = ctx.lifecycleCache instanceof Map ? ctx.lifecycleCache : null;
  if (wrappedCacheMap && !wrappedCacheMap.__epochWrapped) {
    const origClear = wrappedCacheMap.clear.bind(wrappedCacheMap);
    wrappedCacheMap.clear = (...args) => {
      slicesBoardEpoch += 1;
      return origClear(...args);
    };
    const origDelete = wrappedCacheMap.delete.bind(wrappedCacheMap);
    wrappedCacheMap.delete = (key, ...args) => {
      if (String(key || '').startsWith('slices-board::')) {
        slicesBoardEpoch += 1;
      }
      return origDelete(key, ...args);
    };
    Object.defineProperty(wrappedCacheMap, '__epochWrapped', { value: true, enumerable: false });
  }
  const slicesBoardInflight = new Map();
  const getSlicesBoardPayload = async ({ repoReal, repoRecord = null, force = false } = {}) => {
    const cacheKey = `slices-board::${repoReal || ''}`;
    const cacheMap = ctx.lifecycleCache instanceof Map ? ctx.lifecycleCache : null;
    const diskStamp = !force && repoReal && typeof ctx.getRepoDiskStamp === 'function'
      ? await ctx.getRepoDiskStamp(repoReal).catch(() => null)
      : null;
    if (!force && cacheMap) {
      const hit = cacheMap.get(cacheKey);
      if (hit && Date.now() - hit.at < 12000 && (diskStamp === null || hit.diskStamp === diskStamp)) return hit.payload;
    }
    if (!force && slicesBoardInflight.has(cacheKey)) {
      return slicesBoardInflight.get(cacheKey);
    }
    const epochAtStart = slicesBoardEpoch;
    const task = (async () => {
      const stampAtLoad = diskStamp ?? (repoReal && typeof ctx.getRepoDiskStamp === 'function'
        ? await ctx.getRepoDiskStamp(repoReal).catch(() => null)
        : null);
      const payload = await buildSlicesBoardPayload({ repoReal, repoRecord });
      if (cacheMap && epochAtStart === slicesBoardEpoch) {
        cacheMap.set(cacheKey, { at: Date.now(), diskStamp: stampAtLoad, payload });
      }
      return payload;
    })()
      .finally(() => {
        if (slicesBoardInflight.get(cacheKey) === task) {
          slicesBoardInflight.delete(cacheKey);
        }
      });
    slicesBoardInflight.set(cacheKey, task);
    return task;
  };

  const computeTargetLifecycleBundle = async ({
    record = null,
    repoEntry = null,
    repoReal = null,
    storageRoot = null,
    store = null,
    catalog = null,
    activeModule = 'dialogue',
    trackOverride = null,
    sliceIdOverride = null,
    runtimeLlmOverride = null,
    allowAmbiguous = true,
    forceRefresh = false,
  } = {}) => {
    const resolvedRepoReal = repoReal || record?.realPath || ctx.activeRootReal;
    const resolvedStorage = storageRoot || resolveStorageRootForRecord(record, Boolean(record));
    const draftCtx = await resolveActiveDraftContext({
      storageRoot: resolvedStorage,
      requestedTrack: trackOverride,
      requestedSliceId: sliceIdOverride,
      allowAmbiguous,
    });

    const useRootUiFallback = resolvedStorage !== ctx.activeRootReal && !existsSync(draftCtx.layout.uiStateFile);
    const useRootReleaseFallback = resolvedStorage !== ctx.activeRootReal && !existsSync(draftCtx.layout.currentReleaseFile);
    const resolvedEntry = repoEntry
      ? repoEntry
      : (record ? await ctx.getRepoEntry(record, false) : null);
    const [uiRead, currentRelease, revStore, envReadiness, sessionRes, vaultRes, reqListRes, pendingConfirmRes] = await Promise.all([
      readUiState({
        workspaceRoot: useRootUiFallback ? ctx.activeRootReal : resolvedStorage,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => ({ state: null })),
      readCurrentReleasePointer({
        workspaceRoot: useRootReleaseFallback ? ctx.activeRootReal : resolvedStorage,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => null),
      store ? Promise.resolve(store) : readStudioReviewStore(ctx.activeRoot, {
        reviewsPath: ctx.reviewsPath,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        legacyFallbackRoot: catalog ? ctx.getLegacyFallback(catalog).legacyFallbackRoot : null,
        defaultPrimaryRepoId: catalog ? ctx.getLegacyFallback(catalog).defaultPrimaryRepoId : null,
      }).catch(() => ({ decisions: {}, annotations: [] })),
      ctx.getFastEnvReadiness(resolvedRepoReal, false),
      (typeof ctx.ops.readExploreClarifySession === 'function'
        ? Promise.resolve(ctx.ops.readExploreClarifySession({
            workspaceRoot: resolvedStorage,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          })).catch(() => null)
        : readUnifiedClarifyStateForRoot({ storageRoot: resolvedStorage }).catch(() => null)),
      listEvalVaultCases({
        workspaceRoot: resolvedStorage,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        sliceId: draftCtx.sliceId || null,
      }).catch(() => ({ cases: [], totalCount: 0, humanOracleDigest: null })),
      listInteractiveRequirements({
        repoRecord: record || { id: catalog?.primaryRepoId || 'workspace', realPath: resolvedRepoReal },
        catalog,
        runtimeDir: ctx.activeLayout.runtimeDir,
        snapshot: resolvedEntry?.publicSnapshot || null,
        writable: ctx.activeWritable,
        draftFilesOverlayDir: draftCtx.filesDir,
      }).catch(() => ({ items: [] })),
      readPendingConfirmStore({
        workspaceRoot: resolvedStorage,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => ({ pendingConfirmCount: 0, pendingItems: [] })),
    ]);

    const uiState = uiRead?.state || null;
    const targetSlice = draftCtx.sliceId
      || uiState?.activeWizardSliceId
      || Object.keys(uiState?.wizardBySlice || {})[0]
      || Object.keys(currentRelease?.slices || {})[0]
      || 'primary-slice';

    const effectiveReviewsPath = ctx.reviewsPath || ctx.activeLayout.reviewsFile;
    const compositeFingerprint = await computeRepoCompositeFingerprint({
      repoRoot: resolvedRepoReal,
      repoId: record?.id || null,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      runtimeDir: ctx.activeLayout.runtimeDir,
      reviewsPath: effectiveReviewsPath,
      track: draftCtx.track,
      sliceId: draftCtx.track === 'draft' ? targetSlice : null,
      draftFilesOverlayDir: draftCtx.filesDir,
    });

    const [testStatus, blindEvalReceipt, pureDocsExempt, slicesBoardRes] = await Promise.all([
      getRepoLiveTestStatus(
        record || { id: catalog?.primaryRepoId || null, realPath: resolvedRepoReal },
        ctx.activeLayout.runtimeDir,
        {
          track: draftCtx.track,
          sliceId: draftCtx.track === 'draft' ? targetSlice : null,
          draftFilesOverlayDir: draftCtx.filesDir,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          reviewsPath: effectiveReviewsPath,
          compositeFingerprint,
          repoId: record?.id || null,
        },
      ),
      readBlindEvalReceipt({
        workspaceRoot: resolvedStorage,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        track: draftCtx.track,
        sliceId: targetSlice,
      }).catch(() => null),
      isPureDocsExemptRepo({
        repoReal: resolvedRepoReal,
        draftFilesOverlayDir: draftCtx.filesDir,
        evalVaultCasesDir: draftCtx.layout.evalVaultCasesDir,
      }).catch(() => false),
      existsSync(join(resolvedRepoReal, 'artifact-graph.config.yaml'))
        ? getSlicesBoardPayload({
            repoReal: resolvedRepoReal,
            repoRecord: record || { id: catalog?.primaryRepoId || 'workspace', realPath: resolvedRepoReal },
            force: Boolean(forceRefresh),
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const lockObj = resolvedEntry?.publicSnapshot?.versionLock || null;
    const lockIssuesCount = Number(lockObj?.issueCount || 0);
    const lockDrift = lockObj?.status === 'stale' ? Math.max(1, lockIssuesCount) : lockIssuesCount;
    const snapReviewItems = Array.isArray(resolvedEntry?.publicSnapshot?.reviewItems)
      ? resolvedEntry.publicSnapshot.reviewItems
      : null;
    const entryHumanItemsCount = snapReviewItems
      ? snapReviewItems.filter(i => !i.isMachineContract && i.reviewScope !== 'reference' && i.reviewScope !== 'baseline' && !i.isTestSpec).length
      : Number(record?.estimatedReviewableCount || 0);

    const bundleRawTier = record?.repoTier || record?.tier || null;
    const bundleEffectiveTier = typeof bundleRawTier === 'string' && bundleRawTier.trim()
      ? bundleRawTier.trim().toLowerCase()
      : null;
    const reviewSummary = buildRepoSlicedReviewSummary({
      store: revStore,
      repoId: record?.id || null,
      repoReal: resolvedRepoReal,
      uiState,
      totalReviewItems: entryHumanItemsCount,
      reviewItems: snapReviewItems,
      repoTier: bundleEffectiveTier,
    });

    const hasSkillInOverlay = Boolean(draftCtx.filesDir && existsSync(join(draftCtx.filesDir, 'skills')));
    const hasSrcInOverlay = Boolean(draftCtx.filesDir && existsSync(join(draftCtx.filesDir, 'src')));
    const rawSnapshotNodes = resolvedEntry?.publicSnapshot?.nodes;
    const snapNodes = Array.isArray(rawSnapshotNodes) ? rawSnapshotNodes : [];
    const reqItems = Array.isArray(reqListRes?.items) ? reqListRes.items : [];
    const storyCount = snapNodes.filter(n => n.type === 'user_story' || n.type === 'feature').length;
    const specCount = snapNodes.filter(n => n.type === 'spec' || n.type === 'scenario').length;
    const allocatedCount = reqItems.filter(it =>
      (Array.isArray(it.allocations) && it.allocations.length > 0)
      || (Array.isArray(it.inRepoTargets) && it.inRepoTargets.length > 0)
      || (Array.isArray(it.allocatedTargets) && it.allocatedTargets.length > 0)
      || it.disposition === 'allocated',
    ).length;
    const decomposedCount = Number(reqListRes?.summary?.decomposedCount ?? allocatedCount);
    const gv = resolvedEntry?.publicSnapshot?.graphValidation || null;
    const isolatedNodesCount = Number(
      gv?.isolatedCount
      ?? resolvedEntry?.publicSnapshot?.counts?.isolatedNodes
      ?? snapNodes.filter(n => n?.isIsolated).length,
    );
    const graphErrorCount = Number(gv?.errorCount || 0);
    const repoInfo = {
      id: record?.id || null,
      realPath: resolvedRepoReal,
      hasArtifactGraph: existsSync(join(resolvedRepoReal, 'artifact-graph.config.yaml')),
      hasVersionLock: Boolean(lockObj?.present ?? existsSync(join(resolvedRepoReal, 'artifacts', 'traceability-version-lock.json'))),
      versionLockStatus: lockObj?.status || (lockObj?.present ? 'fresh' : 'missing'),
      lockDrift,
      lockIssuesCount,
      isolatedNodesCount,
      graphErrorCount,
      hasSpecs: existsSync(join(resolvedRepoReal, 'artifacts', 'specs')),
      hasSkillFiles: hasSkillInOverlay || existsSync(join(resolvedRepoReal, 'skills')),
      hasSrcFiles: hasSrcInOverlay || existsSync(join(resolvedRepoReal, 'src')),
      isPureDocsExempt: pureDocsExempt,
      storyCount,
      specCount,
      allocatedCount,
      decomposedCount,
      ownsLifecycleMatrix: Boolean(resolvedEntry?.ownsLifecycleMatrix || resolvedEntry?.publicSnapshot?.ownsLifecycleMatrix),
      ...(Array.isArray(rawSnapshotNodes) ? { graphNodes: rawSnapshotNodes } : {}),
    };

    const sliceRows = Array.isArray(slicesBoardRes?.slices) ? slicesBoardRes.slices : [];
    const slicesSummary = sliceRows.length > 0
      ? {
          total: sliceRows.length,
          needsSyncCount: sliceRows.filter(s => (
            s?.overallState === 'needs_sync'
            || Object.values(s?.cells || {}).some(c => c?.state === 'needs_sync')
          )).length,
          incompleteCount: sliceRows.filter(s => s?.overallState !== 'verified').length,
        }
      : null;
    const evalVaultCasesArr = Array.isArray(vaultRes?.cases) ? vaultRes.cases : [];
    const evalVaultCalibrated = evalVaultCasesArr.length > 0
      && evalVaultCasesArr.every(c => c?.humanExpectedVerdict === 'allow' || c?.humanExpectedVerdict === 'block');
    const effectiveRuntimeLlm = resolveEffectiveRuntimeLlm({
      explicitRuntimeLlm: runtimeLlmOverride,
      uiState,
      sliceId: targetSlice,
      repoInfo,
      hasBlindEvalData: evalVaultCasesArr.length > 0 || Boolean(blindEvalReceipt),
      isPureDocsExempt: pureDocsExempt,
    });

    const webUsabilityGate = existsSync(join(resolvedRepoReal, 'web-usability.json'))
      ? await evaluateWebUsabilityStageGate({
          projectRoot: resolvedRepoReal,
          runtimeDir: draftCtx.layout.runtimeDir,
          stage: 'activate_or_publish',
          blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
          env: ctx.env,
        }).catch(err => ({
          enabled: true,
          errorCode: 'CONFIG_ERROR',
          configError: err?.message || 'web-usability 状态评估异常',
          gateMode: 'required-p0',
          stages: ['activate_or_publish'],
          appliesToStage: true,
          stageDecision: 'CONFIG_ERROR',
          blocked: true,
          reasons: [err?.message || 'web-usability 状态评估异常'],
        }))
      : null;

    const profileContext = resolvedEntry?.publicSnapshot?.profileContext || null;
    const threeTrackSummary = await probeThreeTrackSummary({
      repoReal: resolvedRepoReal,
      runtimeDir: ctx.activeLayout.runtimeDir,
      profileContext,
      liveStatus: testStatus,
    }).catch(() => ({ eligible: false }));
    const discoveredFiles = Array.isArray(testStatus?.discoveredTestFilesDetailed)
      ? testStatus.discoveredTestFilesDetailed
      : (Array.isArray(resolvedEntry?.publicSnapshot?.testSuite?.testFiles)
        ? resolvedEntry.publicSnapshot.testSuite.testFiles
        : []);
    const discoveredRuntimeKinds = Array.isArray(testStatus?.discoveredRuntimeKinds)
      ? testStatus.discoveredRuntimeKinds
      : Array.from(new Set(discoveredFiles.map(f => f?.runtimeKind || (String(f?.path || f || '').endsWith('.py') ? 'python' : 'node')).filter(Boolean)));
    const remoteReceipt = testStatus?.remoteReceipt || null;

    const lifecycleProgress = deriveLifecycleAndSubpathTree({
      repoInfo,
      activeModule,
      uiState,
      clarifyDraft: sessionRes?.clarifyTreeDraft || sessionRes?.clarify || null,
      testStatus,
      blindEvalReceipt,
      reviewSummary,
      requirementsCount: Array.isArray(reqListRes?.items) ? reqListRes.items.length : 0,
      currentRelease,
      activeDrafts: draftCtx.activeDrafts,
      envReadiness,
      compositeFingerprint,
      slicesSummary,
      sftTestSummary: resolvedEntry?.publicSnapshot?.testSuite?.summary || null,
      evalVaultCalibrated,
      pendingConfirmCount: pendingConfirmRes?.pendingConfirmCount || 0,
      pendingConfirmItems: pendingConfirmRes?.pendingItems || [],
      runtimeLlm: effectiveRuntimeLlm,
      webUsabilityGate,
      profileContext,
      discoveredRuntimeKinds,
      remoteReceipt,
      threeTrackSummary,
    });

    const blindEvalEntryInfo = activeModule === 'tests' && !pureDocsExempt
      ? await resolveBlindEvalEntryAndCodePresence({ repoReal: resolvedRepoReal, draftFilesOverlayDir: draftCtx.filesDir }).catch(() => null)
      : null;
    const blindEvalEntryMissing = Boolean(activeModule === 'tests' && !pureDocsExempt && (!blindEvalEntryInfo?.resolvedEntryRel && !(blindEvalEntryInfo?.skillMdEntries?.length > 0)));
    const blindEvalEntryPath = blindEvalEntryInfo?.resolvedEntryRel || null;
    return {
      lifecycleProgress,
      evalVaultCases: vaultRes?.cases || [],
      evalVaultHumanOracleDigest: vaultRes?.humanOracleDigest || null,
      blindEvalEntryMissing,
      blindEvalEntryPath,
      draftCtx,
      compositeFingerprint,
      testStatus,
      blindEvalReceipt,
      pureDocsExempt,
      reviewSummary,
      uiState,
      currentRelease,
      resolvedRepoReal,
      resolvedStorage,
    };
  };

  const assertThreeTruthReleaseGate = async ({
    record = null,
    repoReal = null,
    storageRoot = null,
    track = null,
    sliceId = null,
    runtimeLlm = null,
    actionLabel = '执行发布或对外打包',
  } = {}) => {
    const cat = await ctx.getCatalog(false).catch(() => null);
    const effectiveRecord = record || (cat?.primaryRepoId ? cat.byId.get(cat.primaryRepoId) : null) || null;
    const bundle = await computeTargetLifecycleBundle({
      record: effectiveRecord,
      repoReal: repoReal || effectiveRecord?.realPath || ctx.activeRootReal,
      storageRoot: storageRoot || resolveStorageRootForRecord(effectiveRecord, Boolean(record)),
      catalog: cat,
      activeModule: 'release',
      trackOverride: track,
      sliceIdOverride: sliceId,
      runtimeLlmOverride: (runtimeLlm === 'none' || runtimeLlm === 'required') ? runtimeLlm : null,
      allowAmbiguous: false,
    });
    if (!bundle.lifecycleProgress?.threeTruthGate?.passed) {
      const reasons = bundle.lifecycleProgress?.reworkReasons || [];
      throw Object.assign(
        Object.assign(new Error(`三真值出向门禁未通过，禁止${actionLabel}：${reasons[0] || '请确认审阅驳回/退回清零、全套/冒烟测试通过且无小抄盲测通过'}。`), { i18nKey: 'server.error.context_helpers_lifecycle_1', i18nParams: { p1: actionLabel, p2: reasons[0] || '请确认审阅驳回/退回清零、全套/冒烟测试通过且无小抄盲测通过' } }),
        {
          statusCode: 409,
          code: 'THREE_TRUTH_GATE_FAILED',
          threeTruthGate: bundle.lifecycleProgress.threeTruthGate,
          reworkReasons: reasons,
          currentCompositeFingerprint: bundle.compositeFingerprint,
        },
      );
    }
    return bundle;
  };

  /**
   * 轻量级跨阶段硬门禁（Carbon P1-1）：仅检查制品图谱的本轮活跃审阅范围，
   * 不触发全量测试或指纹计算；若存在未审阅文档或未解决批注则抛 409 REVIEW_GATE_BLOCKED。
   */
  const assertReviewGateClear = async ({
    record = null,
    repoReal = null,
    storageRoot = null,
    repoTier = null,
    toolProfile = null,
    anchor = null,
    mentions = [],
    actionLabel = '进入下一步操作',
  } = {}) => {
    const cat = await ctx.getCatalog(false).catch(() => null);
    const effectiveRecord = record || (cat?.primaryRepoId ? cat.byId.get(cat.primaryRepoId) : null) || null;
    const rawTier = repoTier || effectiveRecord?.repoTier || effectiveRecord?.tier || 'solo';
    const effectiveTier = typeof rawTier === 'string' && rawTier.trim() ? rawTier.trim().toLowerCase() : 'solo';
    const normalizedToolProfile = typeof toolProfile === 'string' && toolProfile.trim() ? toolProfile.trim().toLowerCase() : null;
    const resolvedRepoReal = repoReal || effectiveRecord?.realPath || ctx.activeRootReal;
    const resolvedStorage = storageRoot || resolveStorageRootForRecord(effectiveRecord, Boolean(record));
    const hasArtifactGraph = existsSync(join(resolvedRepoReal, 'artifact-graph.config.yaml'))
      && effectiveRecord?.configStatus !== 'unconfigured';
    if (!hasArtifactGraph) {
      return {
        blocked: false,
        repoTier: effectiveTier,
        blockingCount: 0,
        unresolvedAnnotationsCount: 0,
        activeTotal: 0,
        baselineCount: 0,
        referenceCount: 0,
        skippedReason: 'no_artifact_graph',
      };
    }
    let repoEntryReadError = null;
    const resolvedEntry = effectiveRecord
      ? await ctx.getRepoEntry(effectiveRecord, false).catch(err => {
          repoEntryReadError = err;
          return null;
        })
      : null;
    if (repoEntryReadError) {
      throw Object.assign(
        Object.assign(new Error(`仓库制品快照读取失败，禁止${actionLabel}：配置或制品可能处于半写/损坏状态，请修复后重试。`), { i18nKey: 'server.error.context_helpers_lifecycle_2', i18nParams: { p1: actionLabel } }),
        {
          statusCode: 409,
          blocked: true,
          code: 'REVIEW_GATE_BLOCKED',
          reviewGate: {
            blocked: true,
            error: 'REPO_SNAPSHOT_READ_FAILED',
            repoTier: effectiveTier,
            blockingCount: 1,
          },
        },
      );
    }
    const reviewItems = Array.isArray(resolvedEntry?.publicSnapshot?.reviewItems)
      ? resolvedEntry.publicSnapshot.reviewItems
      : null;
    if (!reviewItems) {
      return {
        blocked: false,
        repoTier: effectiveTier,
        blockingCount: 0,
        unresolvedAnnotationsCount: 0,
        activeTotal: 0,
        baselineCount: 0,
        referenceCount: 0,
        skippedReason: 'no_review_snapshot',
      };
    }
    const useRootUiFallback = resolvedStorage !== ctx.activeRootReal
      && !existsSync(join(resolvedStorage, '.skill-family-studio', 'ui-state.json'));
    const [revStore, uiRead] = await Promise.all([
      readStudioReviewStore(ctx.activeRoot, {
        reviewsPath: ctx.reviewsPath,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        legacyFallbackRoot: cat ? ctx.getLegacyFallback(cat).legacyFallbackRoot : null,
        defaultPrimaryRepoId: cat ? ctx.getLegacyFallback(cat).defaultPrimaryRepoId : null,
      }).catch(() => ({ decisions: {}, annotations: [] })),
      readUiState({
        workspaceRoot: useRootUiFallback ? ctx.activeRootReal : resolvedStorage,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => ({ state: null })),
    ]);
    const effectiveRepoId = effectiveRecord?.id || cat?.primaryRepoId || null;
    const summary = buildRepoSlicedReviewSummary({
      store: revStore,
      repoId: effectiveRepoId,
      repoReal: resolvedRepoReal,
      uiState: uiRead?.state || null,
      totalReviewItems: resolvedEntry?.publicSnapshot?.reviewableCount || reviewItems.length,
      reviewItems,
      repoTier: effectiveTier,
    });
    const reviewGate = {
      blocked: Boolean(summary.hasUnreviewedBlocking),
      repoTier: effectiveTier,
      blockingCount: summary.unreviewedBlockingCount || 0,
      unresolvedAnnotationsCount: summary.unresolvedAnnotationsCount || 0,
      activeTotal: summary.activeTotal || 0,
      approvedCount: summary.approvedCount || 0,
      pendingCount: summary.pendingCount || 0,
      reviewingCount: summary.reviewingCount || 0,
      changesRequestedCount: summary.changesRequestedCount || 0,
      deferredCount: summary.deferredCount || 0,
      humanApprovedCount: summary.humanApprovedCount ?? summary.approvedCount ?? 0,
      humanUnapprovedCount: summary.humanUnapprovedCount ?? 0,
      missingIndependentReceiptCount: summary.missingIndependentReceiptCount || 0,
      missingIndependentReceiptPaths: Array.isArray(summary.missingIndependentReceiptPaths)
        ? summary.missingIndependentReceiptPaths
        : [],
      baselineCount: summary.baselineCount || 0,
      referenceCount: summary.referenceCount || 0,
    };
    if (reviewGate.blocked) {
      const reasons = [];
      if (reviewGate.missingIndependentReceiptCount > 0) {
        reasons.push(`support 仓本轮尚有 ${reviewGate.missingIndependentReceiptCount} 篇活跃文档缺少有效异构独立审阅收据（须 matched + PASS + independent: true）`);
      }
      const otherBlocking = effectiveTier === 'support'
        ? Math.max(0, Number(reviewGate.humanUnapprovedCount || 0))
        : Math.max(0, reviewGate.blockingCount - reviewGate.missingIndependentReceiptCount);
      if (otherBlocking > 0) {
        reasons.push(`本轮尚有 ${otherBlocking} 篇方案文档未完成审阅签收`);
      }
      if (reviewGate.unresolvedAnnotationsCount > 0) {
        reasons.push(`尚有 ${reviewGate.unresolvedAnnotationsCount} 条未解决审阅批注`);
      }
      const detail = reasons.join('；') || '本轮方案文档尚未完成审阅签收';
      throw Object.assign(
        Object.assign(new Error(`前置审阅门禁阻断，禁止${actionLabel}：${detail}。请先前往「② 方案审阅」完成签收。`), { i18nKey: 'server.error.context_helpers_lifecycle_3', i18nParams: { p1: actionLabel, p2: detail } }),
        {
          statusCode: 409,
          code: 'REVIEW_GATE_BLOCKED',
          blocked: true,
          reasons,
          reviewGate,
        },
      );
    }
    if (effectiveTier === 'support' && reviewGate.activeTotal === 0 && normalizedToolProfile === 'code_and_test') {
      const anchorCheck = resolveSupportVerifiedCodeAnchor({
        reviewItems,
        store: revStore,
        repoId: effectiveRepoId,
        repoReal: resolvedRepoReal,
        anchor,
        mentions,
      });
      if (!anchorCheck.ok) {
        const msg = anchorCheck.reason === 'idea_anchor_forbidden'
          ? `support 仓禁止以 IDEA-* 收件箱条目充当改码锚点，禁止${actionLabel}。请先沉淀并过审正式 SPEC 或 design 制品（含有效异构独立审阅收据）后再执行 code_and_test。`
          : anchorCheck.reason === 'anchor_not_verified_spec_or_design'
            ? `support 仓当前锚点 "${anchorCheck.matchedItem}" 未满足已过审定稿 SPEC/design 条件（须双满足或已定稿基线带有效 matched + independent: true + PASS 独立收据），禁止${actionLabel}。`
            : `support 仓当前无活跃审阅条目（activeTotal = 0），严禁裸跑 code_and_test 以${actionLabel}。请在 anchor 或 mentions 中显式指定已过审定稿的 SPEC 或 design 制品。`;
        throw Object.assign(new Error(msg), {
          statusCode: 409,
          code: 'SUPPORT_CODE_ANCHOR_REQUIRED',
          blocked: true,
          anchorCheck,
          reviewGate,
        });
      }
      reviewGate.verifiedCodeAnchor = anchorCheck.matchedItem;
    }
    return reviewGate;
  };

  return {
    getSlicesBoardPayload,
    computeTargetLifecycleBundle,
    assertThreeTruthReleaseGate,
    assertReviewGateClear,
  };
}
