// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 工作台启动水合、首屏视图初始化与事件装配总控

import { applyHtmlI18n, setLocale, t } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { preloadRichTextEngine } from '../rich-content-sanitized-mount.mjs';
import { initTooltipManager } from '../tooltips.mjs';
import {
  callV1ApiWithFallback,
  createDefaultNavigationState,
  createDefaultSliceState,
  normalizeLegacyDevTab,
  normalizeOnboardingState,
  normalizeSliceId,
  resolveInitialTriView,
} from '../tri-shell-state.mjs';
import {
  appActions,
  isDemoMode,
  normalizeUiTab,
  resolveInitialUiMode,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import { refreshStudioOrchestrationIfIdle } from './boot-events-orchestration.mjs';
import { bindV8ShellEvents } from './boot-events-v8-bindings.mjs';
import { bindStudioBootDomEvents } from './boot-events-dom-bindings.mjs';
import { setupStudioLiveSync } from './boot-events-live-sync.mjs';

export async function boot() {
  const bootQs = typeof location !== 'undefined' ? new URLSearchParams(location.search || '') : new URLSearchParams();
  let storedLocale = '';
  try { storedLocale = localStorage.getItem('studio.locale') || ''; } catch {}
  const requestedLocale = bootQs.get('locale') || storedLocale;
  if (requestedLocale) setLocale(requestedLocale);
  if (typeof document !== 'undefined') applyHtmlI18n(document);

  const savedTheme = localStorage.getItem('st-theme') || 'light';
  document.documentElement.dataset.theme = savedTheme;
  initTooltipManager(document);
  void preloadRichTextEngine().catch(() => {});

  bindStudioBootDomEvents();

  const bootRepoParam = bootQs.get('repo') ? `?repo=${encodeURIComponent(bootQs.get('repo'))}` : '';
  const [init, envRes, uiStateRes, releaseRes] = await Promise.all([
    apiJson(`/api/studio/state${bootRepoParam}`),
    apiJson('/api/studio/env').catch(() => null),
    apiJson('/api/studio/ui-state').catch(() => null),
    apiJson('/api/studio/releases/current').catch(() => null),
  ]);
  state.writable = init.writable !== false;
  if (typeof init.studioVersion === 'string' && init.studioVersion.trim()) state.studioVersion = init.studioVersion.trim();
  state.repos = init.ecosystem?.repos || [];
  state._reposLoaded = true;
  state.decisions = init.decisions || {};
  state._reviewStateHydrated = true;
  state.annotations = init.annotations || [];
  state.guide = init.guide || null;
  state.lifecycleSummary = init.lifecycle || { available: false, ringByRepoName: {} };
  state.lifecycleProgress = init.lifecycleProgress || null;
  state.evalVaultCases = Array.isArray(init.evalVaultCases) ? init.evalVaultCases : [];
  if (envRes) {
    state.env = envRes;
    state.envState = envRes;
    state.appStatus = envRes.appInstallStatus || null;
    if (!state.csrfToken && envRes.csrfToken) state.csrfToken = envRes.csrfToken;
  }
  const healthRes = await apiJson('/api/health').catch(() => null);
  if (healthRes?.guardHealth) state.guardHealth = healthRes.guardHealth;
  appActions.syncLifecycleTabVisibility();

  const qs = new URLSearchParams(location.search);
  const initialRepo = qs.get('repo') || init.defaultRepo || init.ecosystem?.primaryRepoId || state.repos[0]?.id;
  const initRepoObj = state.repos.find(r => r.id === initialRepo) || null;
  const initRole = initRepoObj?.repoRole || 'standalone';
  const fallbackTab = state.repos.length === 0
    ? 'dialogue'
    : ((initRole === 'portfolio' || initRole === 'subproject') ? 'review' : 'graph');
  const initialTab = qs.get('tab') || init.defaultTab || fallbackTab;
  resolveInitialUiMode({
    search: location.search,
    envState: state.envState,
    defaultTab: init.defaultTab,
  });

  const persistedUiState = uiStateRes?.uiState || (uiStateRes?.schemaVersion === 2 ? uiStateRes : null);
  const currentRelease = releaseRes?.pointer || releaseRes?.currentRelease || releaseRes || null;
  state.currentRelease = currentRelease;
  const persistedSlices = persistedUiState?.wizardBySlice && typeof persistedUiState.wizardBySlice === 'object'
    ? Object.values(persistedUiState.wizardBySlice)
    : [];
  const pointerSlices = currentRelease?.slices && typeof currentRelease.slices === 'object'
    ? Object.entries(currentRelease.slices).map(([sid, meta], idx) => createDefaultSliceState({
      sliceId: sid,
      displayName: meta?.displayName || t('shell.module_idx_1', { idx: idx + 1 }),
      verifiedReleaseId: meta?.verifiedReleaseId || null,
      contractVersion: Number(meta?.contractVersion) || 1,
      requiredUpstreamContracts: meta?.requiredUpstreamContracts || {},
      dependsOnSliceIds: Array.isArray(meta?.dependsOnSliceIds) ? meta.dependsOnSliceIds : [],
      artifactKind: meta?.artifactKind || 'skill_assistant',
      orderIndex: idx + 1,
    }))
    : [];
  const seedSlices = persistedSlices.length > 0
    ? persistedSlices
    : (pointerSlices.length > 0
      ? pointerSlices
      : [
          createDefaultSliceState({
            sliceId: normalizeSliceId(initRepoObj?.name || state.envState?.activeProjectName || 'primary-slice'),
            displayName: initRepoObj?.displayName || state.envState?.activeProjectName || t('shell.module'),
            verifiedReleaseId: currentRelease?.slices?.[normalizeSliceId(initRepoObj?.name || 'primary-slice')]?.verifiedReleaseId || null,
          }),
        ]);

  const baseNav = createDefaultNavigationState({
    rootDigest: persistedUiState?.rootDigest || state.envState?.rootDigest || '0000000000000000',
    slices: seedSlices,
    currentRelease,
    consumerLockMode: persistedUiState?.consumerLockMode || state.envState?.consumerLockMode || 'editable',
    securityTier: persistedUiState?.securityTier || state.envState?.securityTier || 'public',
    sandboxStatus: state.envState?.sandboxStatus || { tier: 'kernel_enforced', reason: null },
    hasWorkspaceCopyIsolation: true,
    search: location.search,
    envState: state.envState,
    defaultTab: init.defaultTab,
    repoRole: initRole,
    persistedUiState,
  });

  if (persistedUiState) {
    if (persistedUiState.activeWizardSliceId && baseNav.wizardBySlice[normalizeSliceId(persistedUiState.activeWizardSliceId)]) {
      baseNav.activeWizardSliceId = normalizeSliceId(persistedUiState.activeWizardSliceId);
    }
    if (persistedUiState.overviewCursor) {
      baseNav.overviewCursor = { ...baseNav.overviewCursor, ...persistedUiState.overviewCursor };
    }
    if (persistedUiState.dailyRunCursor) {
      baseNav.dailyRunCursor = { ...baseNav.dailyRunCursor, ...persistedUiState.dailyRunCursor };
    }
    if (persistedUiState.pipelineNodeToggles) {
      baseNav.pipelineNodeToggles = { ...baseNav.pipelineNodeToggles, ...persistedUiState.pipelineNodeToggles };
    }
    if (persistedUiState.returnedSampleTodo) {
      baseNav.returnedSampleTodo = persistedUiState.returnedSampleTodo;
    }
    if (persistedUiState.onboarding) {
      baseNav.onboarding = normalizeOnboardingState(persistedUiState.onboarding);
    }
  }
  const resolvedInit = resolveInitialTriView({
    search: location.search,
    envState: state.envState,
    slices: baseNav.wizardBySlice,
    currentRelease,
    consumerLockMode: baseNav.consumerLockMode,
    defaultTab: init.defaultTab,
    repoRole: initRole,
  });
  baseNav.triView = resolvedInit.triView;
  baseNav.developerDetailsExpanded = resolvedInit.developerDetailsExpanded;
  baseNav.overviewCursor.devDetailsActiveTab = normalizeLegacyDevTab(initialTab);
  state.navState = baseNav;
  appActions.ensureV8State();
  state.v8.pinnedSamples = [];
  if (state.evalVaultCases.length > 0) {
    appActions.syncPinnedSamplesFromEvalVault(state.evalVaultCases);
  } else if (isDemoMode && persistedUiState?.wizardBySlice && typeof persistedUiState.wizardBySlice === 'object') {
    for (const sliceData of Object.values(persistedUiState.wizardBySlice)) {
      if (!Array.isArray(sliceData?.blindEvalItems)) continue;
      for (const item of sliceData.blindEvalItems) {
        const sid = item?.sampleId || item?.id;
        if (sid && !state.v8.pinnedSamples.includes(sid)) {
          state.v8.pinnedSamples.push(sid);
        }
      }
    }
  }
  if (persistedUiState?.wizardBySlice && typeof persistedUiState.wizardBySlice === 'object') {
    for (const asset of state.v8.dualTrackAssets) {
      const sliceMeta = persistedUiState.wizardBySlice[asset.assetId] || null;
      const ptrMeta = currentRelease?.slices?.[asset.assetId] || null;
      const ptrVerMatch = /-(v\d+\.\d+)$/i.exec(String(ptrMeta?.verifiedReleaseId || ''));
      const ptrVer = ptrMeta?.versionLabel || (ptrVerMatch ? ptrVerMatch[1] : null);
      if (sliceMeta?.versionLabel) {
        asset.publishedVersion = sliceMeta.versionLabel;
      } else if (ptrVer) {
        asset.publishedVersion = ptrVer;
      }
      if (sliceMeta?.iterationDraft?.status === 'draft') {
        asset.hasDraft = true;
        asset.draftVersion = sliceMeta.iterationDraft.nextVersionLabel || asset.draftVersion;
        asset.activeTrack = 'draft';
        asset.evalPassed = Boolean(sliceMeta.iterationDraft.evalPassed && sliceMeta.blindTested !== false);
      } else if (ptrMeta?.verifiedReleaseId && ptrVer && ptrVer !== 'v1.4' && asset.assetId === 'itsm') {
        asset.hasDraft = false;
        asset.draftVersion = null;
        asset.activeTrack = 'published';
        asset.evalPassed = Boolean(sliceMeta?.evalPassed);
      } else if (sliceMeta?.verifiedReleaseId && sliceMeta?.draftDirty === false && !sliceMeta?.iterationDraft && asset.assetId !== 'itsm') {
        asset.hasDraft = false;
        asset.draftVersion = null;
        asset.activeTrack = 'published';
        asset.evalPassed = Boolean(sliceMeta?.evalPassed);
      } else if (sliceMeta && typeof sliceMeta.evalPassed === 'boolean') {
        asset.evalPassed = Boolean(sliceMeta.evalPassed && sliceMeta.blindTested !== false);
      }
    }
  }
  if (baseNav.activeScenario === 'travel') {
    state.v8.selectedAssetId = 'travel';
  } else if (baseNav.activeScenario === 'itsm' || baseNav.activeScenario === 'itsm_revision') {
    state.v8.selectedAssetId = 'itsm';
  } else if (
    qs.get('scenario') === 'real_project'
    && baseNav.entryRole !== 'colleague'
    && baseNav.previewRole !== 'colleague'
    && baseNav.consumerLockMode !== 'locked_consumer'
  ) {
    baseNav.activeScenario = 'real_project';
    baseNav.activeScreen = 'overview';
    baseNav.triView = 'overview';
  } else if (baseNav.activeScenario === 'real_project' && baseNav.activeScreen === 'launcher') {
    baseNav.activeScenario = 'launcher';
  }

  if (qs.get('xlsxPath')) state.v8.wideGridXlsxPath = qs.get('xlsxPath');
  if (qs.get('sampleId')) state.v8.wideGridSampleId = qs.get('sampleId');
  const qRightTab = qs.get('rightTab');
  if (['report', 'grid', 'diff'].includes(qRightTab)) {
    baseNav.rightTab = qRightTab;
  }

  const handoffParam = qs.get('handoff');
  if (handoffParam) {
    const hRes = await callV1ApiWithFallback(
      fetchV1WithCsrf,
      `/api/studio/handoff?id=${encodeURIComponent(handoffParam)}`,
      { method: 'GET' },
      () => ({ ok: true, handoffId: handoffParam, sourceHost: qs.get('fromHost') || 'workbuddy' }),
    ).catch(() => null);
    const rawHandoff = hRes?.data?.handoff || (hRes?.data?.handoffId ? hRes.data : null);
    state.v8.handoffData = rawHandoff
      ? {
          ...rawHandoff,
          id: rawHandoff.handoffId || rawHandoff.id || handoffParam,
          fromHost: rawHandoff.sourceHost || rawHandoff.fromHost || qs.get('fromHost') || 'workbuddy',
        }
      : { id: handoffParam, handoffId: handoffParam, fromHost: qs.get('fromHost') || 'workbuddy' };
    state.v8.handoffExpanded = true;
    state.v8.handoffIncorporated = state.v8.handoffData.handoffStatus === 'incorporated';
    if (!baseNav.isEmbed) {
      baseNav.activeScreen = 'project';
      baseNav.activeScenario = qs.get('scenario') || 'itsm';
      baseNav.triView = 'wizard';
    }
  }
  if (baseNav.rightTab === 'grid' && (state.v8.wideGridXlsxPath || state.v8.wideGridSampleId)) {
    await appActions.loadWideGridPageData(false).catch(() => {});
  }
  void appActions.fetchUiPacksState().then(() => { if (state.v8?.uiPacksDrawerOpen) appActions.renderUiPacksDrawer(); });
  if (isDemoMode && baseNav.activeScenario === 'studio') {
    await refreshStudioOrchestrationIfIdle({ render: false });
  }
  bindV8ShellEvents();
  for (const [sid, s] of Object.entries(baseNav.wizardBySlice)) {
    state.baselineSlicesById[sid] = JSON.parse(JSON.stringify(s));
  }

  const bootSyncClean = appActions.isCleanShellActive() && !appActions.isCleanReadOnlyConsumer();
  if (initialRepo) {
    if (!isDemoMode && !['studio', 'code_review', 'itsm', 'itsm_revision', 'travel'].includes(baseNav.activeScenario)) {
      baseNav.activeScenario = 'real_project';
      baseNav.activeScreen = 'overview';
    }
    const initTasks = [appActions.selectRepo(initialRepo, { skipRender: true })];
    if (appActions.isCleanShellActive() || baseNav.activeScenario === 'real_project' || baseNav.isEmbed) {
      initTasks.push(appActions.fetchRealOrchestration(initialRepo, { force: true }).catch(() => null));
    }
    if (baseNav.isEmbed && !isDemoMode) {
      initTasks.push(
        apiJson(`/api/studio/runtime?repo=${encodeURIComponent(initialRepo)}`)
          .then(rt => { state.runtime = rt; state.runtimeRepoId = initialRepo; return rt; })
          .catch(() => null),
      );
    }
    if (bootSyncClean) {
      initTasks.push(appActions.hydrateCleanExploreSession(initialRepo, { replaceTurns: false }).catch(() => null));
    }
    await Promise.all(initTasks);
  } else if (bootSyncClean) {
    await appActions.hydrateCleanExploreSession(null, { replaceTurns: false }).catch(() => null);
  }
  state.persistedSidebarExplicit = uiStateRes?.state?.sidebarCollapsed === true ? true : null;
  state.bootLoaded = true;
  appActions.syncAutoSidebarState({
    showFirstCollapseToast: Boolean(!isDemoMode && !baseNav.isEmbed && state.snap?.configStatus !== 'unconfigured'),
  });
  appActions.updateTopbarSummary();

  state.tab = normalizeUiTab(initialTab);
  if (state.tab !== 'guide') {
    state.lastNonGuideLegacyTab = state.tab;
  }
  if (appActions.isCleanShellActive()) {
    const roConsumer = appActions.isCleanReadOnlyConsumer();
    const rawUrlTab = qs.get('tab') || init.defaultTab || '';
    const defaultClean = roConsumer ? 'release' : 'dialogue';
    state.cleanTab = roConsumer
      ? 'release'
      : appActions.resolveCleanTabFromUrl(rawUrlTab, qs.get('mode'), defaultClean);
    if (!roConsumer && handoffParam && state.v8?.handoffData) {
      const dlg = ensureCleanShellState(state).dialogue;
      const keyRepo = initialRepo || 'default';
      dlg.handoffByRepo[keyRepo] = { ok: true, ...state.v8.handoffData };
      dlg.activeToolDrawer = 'handoff';
      state.cleanTab = 'dialogue';
    }
    if (state.cleanTab !== 'guide') {
      state.lastNonGuideCleanTab = state.cleanTab;
    }
    appActions.renderTriView();
  } else if (resolvedInit.triView === 'overview' && resolvedInit.developerDetailsExpanded) {
    appActions.switchTab(initialTab);
  } else {
    appActions.renderTriView();
  }
  document.body.dataset.studioReady = '1';
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (document.body) document.body.dataset.sidebarAnim = '1';
    });
  });

  if (uiStateRes?.recoveredFromCorrupt && uiStateRes?.notice) {
    showStudioToast(uiStateRes.notice, { tone: 'warn', durationMs: 0 });
  }

  setupStudioLiveSync();
}
