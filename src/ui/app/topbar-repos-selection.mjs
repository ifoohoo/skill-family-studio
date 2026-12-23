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
// 仓库切换、生态更新与全生态横展归属同步

import { pickDefaultArtifactNode } from '../../graph-layout.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import { apiJson } from './api-and-feedback.mjs';
import {
  renderTopContextBars,
  updateTopbarSummary,
} from './topbar-repos-topbar.mjs';

export function syncLifecycleTabVisibility() {
  const lcBtn = document.getElementById('st-lifecycle-tab-btn');
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const available = Boolean(curRepo?.ownsLifecycleMatrix || state.lifecycleSummary?.ownedByCurrentRepo);
  if (lcBtn) lcBtn.hidden = !state.lifecycleSummary?.available;
  const cleanLcBtn = document.getElementById('cleanTabLifecycleBtn');
  if (cleanLcBtn) cleanLcBtn.hidden = !available;
}

export function syncRepoLifecycleOwnership(repoId = state.repoId, explicitOwns = undefined) {
  const curRepo = state.repos.find(r => r.id === repoId) || null;
  let owned = false;
  if (typeof explicitOwns === 'boolean') {
    owned = explicitOwns;
  } else if (typeof curRepo?.ownsLifecycleMatrix === 'boolean') {
    owned = curRepo.ownsLifecycleMatrix;
  } else {
    owned = Boolean(state.lifecycleSummary?.ownedByCurrentRepo);
  }
  state.lifecycleSummary = {
    ...(state.lifecycleSummary || { available: owned, ringByRepoName: {} }),
    ownedByCurrentRepo: owned,
  };
  if (!owned && appActions.isCleanShellActive() && state.cleanTab === 'lifecycle') {
    state.cleanTab = 'dialogue';
    state.tab = 'workbench';
    state.lastNonGuideCleanTab = 'dialogue';
  }
  syncLifecycleTabVisibility();
}

let selectRepoSeq = 0;
let selectRepoAbort = null;

export async function selectRepo(repoId, { skipRender = false, refresh = false, preserveSnap = false } = {}) {
  if (!repoId) return;
  const mySeq = ++selectRepoSeq;
  if (selectRepoAbort) selectRepoAbort.abort();
  selectRepoAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const signal = selectRepoAbort?.signal;
  if (refresh) state.docCache?.clear?.();
  const prevRepoId = state.repoId;
  const isSameRepoSilentRefresh = Boolean(
    prevRepoId === repoId
    && (refresh || preserveSnap)
    && state.snap
    && state.snap.repoId === repoId,
  );
  state.repoId = repoId;
  if (prevRepoId !== repoId) state.lifecycleData = null;
  if (state.rtReturnRepo?.id === repoId) state.rtReturnRepo = null;
  if (isSameRepoSilentRefresh) {
    state.repoSyncing = true;
  } else {
    state.repoSyncing = false;
    state.snap = null;
    state.alignment = null;
    state.selectedUid = null;
    state.activeDocumentId = null;
    state.returnSamples = null;
    state.graphMode = 'dag';
    state.archifyIdx = 0;
    state.archifySelectedNode = null;
    state.selectedAnchor = null;
    state.rtSelectedTargetId = '__all__';
    state.wbProfilesData = null;
    state.wbRemediation = null;
    state.wbSlicesBoard = null;
    state.wbSelectedSliceCell = null;
    state.wbLoadedRepoId = null;
    if (state.execStatus !== 'running') {
      state.execStatus = 'idle';
      state.execLogs = [];
      state.execDeterministic = null;
      state.execIndependentReview = null;
    }
    state.execIdePrompt = '';
    state.execHitl = false;
    if (state.execStatus !== 'running') {
      state.execRemoveOrphans = false;
    }
  }
  syncRepoLifecycleOwnership(repoId);
  updateTopbarSummary();
  renderTopContextBars();
  if (prevRepoId !== repoId) appActions.renderV8Sidebar?.();
  if (!skipRender && !isSameRepoSilentRefresh) appActions.renderActiveTab();
  const u = new URL(location.href);
  u.searchParams.set('repo', repoId);
  if (state.tab && !appActions.isCleanShellActive()) u.searchParams.set('tab', state.tab);
  history.replaceState(null, '', u);
  const qSuffix = `${refresh ? '&refresh=1' : ''}&module=${encodeURIComponent(state.cleanTab || 'dialogue')}`;
  let data;
  let alignData;
  try {
    [data, alignData] = await Promise.all([
      apiJson(`/api/studio/repo?repo=${encodeURIComponent(repoId)}${qSuffix}`, signal ? { signal } : {}),
      apiJson(`/api/studio/alignment?repo=${encodeURIComponent(repoId)}${refresh ? '&refresh=1' : ''}`, signal ? { signal } : {}).catch(() => null),
      appActions.hydrateRepoReturnSamples(repoId, signal),
    ]);
  } catch (err) {
    if (mySeq === selectRepoSeq) {
      state.repoSyncing = false;
      updateTopbarSummary();
    }
    if (err?.name === 'AbortError' || mySeq !== selectRepoSeq) return;
    throw err;
  }
  if (mySeq !== selectRepoSeq) return;
  state.repoSyncing = false;
  if (data?.repo && Array.isArray(state.repos)) {
    const rIdx = state.repos.findIndex(r => r.id === data.repo.id);
    if (rIdx >= 0) state.repos[rIdx] = { ...state.repos[rIdx], ...data.repo };
  }
  syncRepoLifecycleOwnership(
    repoId,
    typeof data?.ownsLifecycleMatrix === 'boolean' ? data.ownsLifecycleMatrix : data?.repo?.ownsLifecycleMatrix,
  );
  state.snap = data.snapshot;
  if (data.lifecycleProgress) {
    state.lifecycleProgress = data.lifecycleProgress;
    if (state.snap) state.snap.lifecycleProgress = data.lifecycleProgress;
  }
  if (Array.isArray(data.evalVaultCases)) {
    state.evalVaultCases = data.evalVaultCases;
    state.evalVaultHumanOracleDigest = data.evalVaultHumanOracleDigest || null;
    appActions.syncPinnedSamplesFromEvalVault(data.evalVaultCases, {
      digest: data.evalVaultHumanOracleDigest,
      repoId,
    });
  }
  state.alignment = alignData;
  state.repoCountsCache?.set(repoId, {
    reviewableCount: state.snap.reviewItems?.length ?? 0,
    nodeCount: state.snap.nodes?.length ?? 0,
  });
  const def = pickDefaultArtifactNode(state.snap.nodes || []) || (state.snap.reviewItems || [])[0] || null;
  state.selectedUid = def ? def.uid : null;
  state.activeDocumentId = state.selectedUid;
  state._reviewUserSelected = false;
  if (!skipRender) {
    state.reviewMode = (state.alignment?.portfolio?.present || state.alignment?.upstreamBindings?.present) ? 'alignment' : 'reader';
  }
  updateTopbarSummary();
  renderTopContextBars();
  if (prevRepoId !== repoId) appActions.renderV8Sidebar?.();
  if (!skipRender) appActions.renderActiveTab();
}

export async function applyEcosystemUpdate(nextEco, preferRepoId = null) {
  state.repos = nextEco?.repos || [];
  const keepId = preferRepoId && state.repos.some(r => r.id === preferRepoId)
    ? preferRepoId
    : (state.repos.some(r => r.id === state.repoId) ? state.repoId : (nextEco?.primaryRepoId || state.repos[0]?.id || null));
  appActions.renderV8Sidebar?.();
  if (keepId) await selectRepo(keepId, { skipRender: true, preserveSnap: keepId === state.repoId });
  else {
    state.repoId = null;
    state.snap = null;
    state.alignment = null;
    if (typeof window !== 'undefined' && window.location && window.history?.replaceState) {
      try {
        const u = new URL(window.location.href);
        if (u.searchParams.has('repo')) {
          u.searchParams.delete('repo');
          window.history.replaceState(null, '', `${u.pathname}${u.search}${u.hash}`);
        }
      } catch {}
    }
    if (appActions.isCleanShellActive()) {
      state.cleanTab = 'dialogue';
      appActions.syncCleanModuleTabs();
    }
    updateTopbarSummary();
  }
  appActions.renderV8Sidebar();
  if (appActions.isCleanShellActive()) {
    if (state.repoId) {
      void appActions.fetchRealOrchestration(state.repoId, { force: true }).then(() => appActions.renderCleanShell()).catch(() => {});
    }
    appActions.renderCleanShell();
  } else if (state.navState?.activeScenario === 'real_project') {
    if (state.repoId) void appActions.fetchRealOrchestration(state.repoId, { force: true }).then(() => appActions.renderTriView()).catch(() => {});
    appActions.renderTriView();
  } else {
    appActions.renderActiveTab();
  }
}
