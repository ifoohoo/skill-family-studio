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
import { join } from 'node:path';
import { listInteractiveRequirements } from '../requirements-manager.mjs';
import { computeRepoCompositeFingerprint, getRepoLiveTestStatus } from '../test-suite-runner.mjs';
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
import { buildSlicesBoardPayload } from '../guided-workbench.mjs';
import { buildRepoSlicedReviewSummary } from './http-security.mjs';

export function createLifecycleGateHelpers(
  ctx,
  {
    resolveStorageRootForRecord,
    resolveActiveDraftContext,
    readUnifiedClarifyStateForRoot,
  },
) {
  let lifecycleCacheEpoch = 0;
  const wrappedCacheMap = ctx.lifecycleCache instanceof Map ? ctx.lifecycleCache : null;
  if (wrappedCacheMap && !wrappedCacheMap.__epochWrapped) {
    const origClear = wrappedCacheMap.clear.bind(wrappedCacheMap);
    wrappedCacheMap.clear = (...args) => {
      lifecycleCacheEpoch += 1;
      return origClear(...args);
    };
    const origDelete = wrappedCacheMap.delete.bind(wrappedCacheMap);
    wrappedCacheMap.delete = (...args) => {
      lifecycleCacheEpoch += 1;
      return origDelete(...args);
    };
    Object.defineProperty(wrappedCacheMap, '__epochWrapped', { value: true, enumerable: false });
  }
  const slicesBoardInflight = new Map();
  const getSlicesBoardPayload = async ({ repoReal, repoRecord = null, force = false } = {}) => {
    const cacheKey = `slices-board::${repoReal || ''}`;
    const cacheMap = ctx.lifecycleCache instanceof Map ? ctx.lifecycleCache : null;
    if (!force && cacheMap) {
      const hit = cacheMap.get(cacheKey);
      if (hit && Date.now() - hit.at < 12000) return hit.payload;
    }
    if (!force && slicesBoardInflight.has(cacheKey)) {
      return slicesBoardInflight.get(cacheKey);
    }
    const epochAtStart = lifecycleCacheEpoch;
    const task = buildSlicesBoardPayload({ repoReal, repoRecord })
      .then(payload => {
        if (cacheMap && epochAtStart === lifecycleCacheEpoch) {
          cacheMap.set(cacheKey, { at: Date.now(), payload });
        }
        return payload;
      })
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
      : (record ? await ctx.getRepoEntry(record, false).catch(() => null) : null);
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
    const entryHumanItemsCount = Array.isArray(resolvedEntry?.publicSnapshot?.reviewItems)
      ? resolvedEntry.publicSnapshot.reviewItems.filter(i => !i.isMachineContract).length
      : Number(record?.estimatedReviewableCount || 0);

    const reviewSummary = buildRepoSlicedReviewSummary({
      store: revStore,
      repoId: record?.id || null,
      repoReal: resolvedRepoReal,
      uiState,
      totalReviewItems: entryHumanItemsCount,
    });

    const hasSkillInOverlay = Boolean(draftCtx.filesDir && existsSync(join(draftCtx.filesDir, 'skills')));
    const hasSrcInOverlay = Boolean(draftCtx.filesDir && existsSync(join(draftCtx.filesDir, 'src')));
    const snapNodes = Array.isArray(resolvedEntry?.publicSnapshot?.nodes) ? resolvedEntry.publicSnapshot.nodes : [];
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
    });

    return {
      lifecycleProgress,
      evalVaultCases: vaultRes?.cases || [],
      evalVaultHumanOracleDigest: vaultRes?.humanOracleDigest || null,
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
        new Error(`三真值出向门禁未通过，禁止${actionLabel}：${reasons[0] || '请确认审阅驳回/退回清零、全套/冒烟测试通过且无小抄盲测通过'}。`),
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

  return {
    getSlicesBoardPayload,
    computeTargetLifecycleBundle,
    assertThreeTruthReleaseGate,
  };
}
