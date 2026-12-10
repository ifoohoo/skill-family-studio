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
// 洁净壳静默增量刷新与 SSE 防抖调度

import {
  ensureCleanShellState,
  resolveActiveTestStatusQuery,
} from '../clean-shell-modules-ui.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import { apiJson } from './api-and-feedback.mjs';
import {
  hydrateCleanExploreSession,
  isCleanShellActive,
  shellBridge,
  syncPinnedSamplesFromEvalVault,
} from './onboarding-shell-mode.mjs';
import { syncCleanModuleTabs } from './onboarding-shell-tabs.mjs';
import { renderCleanShell } from './onboarding-shell-render.mjs';

let silentRefreshSeq = 0;
let pendingSilentIncludeEnv = false;

function shouldSkipCleanHostRemountOnSse() {
  if (typeof document === 'undefined') return false;
  const cleanHost = document.getElementById('cleanShellHost');
  if (!cleanHost) return false;
  const ae = document.activeElement;
  const inputType = ae?.tagName === 'INPUT' ? String(ae.type || 'text').toLowerCase() : '';
  const isEditingControl = ae?.tagName === 'TEXTAREA'
    || ae?.tagName === 'SELECT'
    || (ae?.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(inputType));
  if (ae && cleanHost.contains(ae) && isEditingControl) {
    return true;
  }
  if (state.cleanTab === 'dialogue') {
    const dlg = ensureCleanShellState(state).dialogue;
    if (dlg.streamingActive || dlg.isSending) return true;
  }
  if (state.cleanTab === 'requirements') {
    const rq = ensureCleanShellState(state).requirements;
    if (rq?.editingDispositionId || rq?.dispositionSaving || rq?.createFormOpen || rq?.creating) return true;
  }
  if (state.cleanTab === 'graph' && state.graphMode === 'archify') {
    return true;
  }
  return false;
}

export async function silentRefreshRepoAndState({
  refresh = false,
  includeOrch = false,
  includeEnv = false,
  includeSession = false,
  updateSidebar = false,
  fromSse = false,
} = {}) {
  const mySeq = ++silentRefreshSeq;
  const mutSeqAtStart = Number(state._envMutationSeq) || 0;
  const needEnv = Boolean(includeEnv || pendingSilentIncludeEnv);
  if (needEnv) pendingSilentIncludeEnv = true;
  const activeModule = state.cleanTab || 'dialogue';
  const repoQuery = state.repoId ? `&repo=${encodeURIComponent(state.repoId)}` : '';
  const stateUrl = `/api/studio/state?module=${encodeURIComponent(activeModule)}${repoQuery}${refresh ? '&refresh=1' : ''}`;
  const repoUrl = state.repoId
    ? `/api/studio/repo?repo=${encodeURIComponent(state.repoId)}&module=${encodeURIComponent(activeModule)}${refresh ? '&refresh=1' : ''}`
    : null;
  const relUrl = '/api/studio/releases/current';

  const [freshState, freshRepo, freshRel, freshEnv] = await Promise.all([
    apiJson(stateUrl, { cache: 'no-store' }).catch(() => null),
    repoUrl ? apiJson(repoUrl, { cache: 'no-store' }).catch(() => null) : Promise.resolve(null),
    apiJson(relUrl, { cache: 'no-store' }).catch(() => null),
    needEnv ? apiJson('/api/studio/env', { cache: 'no-store' }).catch(() => null) : Promise.resolve(null),
    state.repoId ? appActions.hydrateRepoReturnSamples(state.repoId) : Promise.resolve(null),
  ]);
  if (mySeq !== silentRefreshSeq) return null;
  pendingSilentIncludeEnv = false;

  if (freshState) {
    if (freshState.writable !== undefined) state.writable = freshState.writable !== false;
    if (Array.isArray(freshState.ecosystem?.repos)) state.repos = freshState.ecosystem.repos;
    if (freshState.decisions) state.decisions = freshState.decisions;
    if (Array.isArray(freshState.annotations)) state.annotations = freshState.annotations;
    if (freshState.lifecycle) state.lifecycleSummary = freshState.lifecycle;
    if (typeof freshState.ownsLifecycleMatrix === 'boolean') {
      appActions.syncRepoLifecycleOwnership(state.repoId, freshState.ownsLifecycleMatrix);
    }
    if (freshState.lifecycleProgress) state.lifecycleProgress = freshState.lifecycleProgress;
    if (Array.isArray(freshState.evalVaultCases)) {
      state.evalVaultCases = freshState.evalVaultCases;
      state.evalVaultHumanOracleDigest = freshState.evalVaultHumanOracleDigest || null;
      syncPinnedSamplesFromEvalVault(freshState.evalVaultCases, {
        digest: freshState.evalVaultHumanOracleDigest,
      });
    }
  }
  if (freshRepo?.ok) {
    if (freshRepo.repo && Array.isArray(state.repos)) {
      const rIdx = state.repos.findIndex(r => r.id === freshRepo.repo.id);
      if (rIdx >= 0) state.repos[rIdx] = { ...state.repos[rIdx], ...freshRepo.repo };
    }
    if (typeof freshRepo.ownsLifecycleMatrix === 'boolean' || typeof freshRepo.repo?.ownsLifecycleMatrix === 'boolean') {
      appActions.syncRepoLifecycleOwnership(
        state.repoId,
        typeof freshRepo.ownsLifecycleMatrix === 'boolean' ? freshRepo.ownsLifecycleMatrix : freshRepo.repo.ownsLifecycleMatrix,
      );
    }
    if (freshRepo.snapshot) state.snap = freshRepo.snapshot;
    if (freshRepo.lifecycleProgress) {
      state.lifecycleProgress = freshRepo.lifecycleProgress;
      if (state.snap) state.snap.lifecycleProgress = freshRepo.lifecycleProgress;
    }
    if (Array.isArray(freshRepo.evalVaultCases)) {
      state.evalVaultCases = freshRepo.evalVaultCases;
      state.evalVaultHumanOracleDigest = freshRepo.evalVaultHumanOracleDigest || null;
      syncPinnedSamplesFromEvalVault(freshRepo.evalVaultCases, {
        digest: freshRepo.evalVaultHumanOracleDigest,
      });
    }
  }
  if (freshRel) {
    state.currentRelease = freshRel?.pointer || freshRel?.currentRelease || freshRel;
  }
  if (freshEnv && (Number(state._envMutationSeq) || 0) === mutSeqAtStart) {
    state.env = freshEnv;
    state.envState = freshEnv;
    state.appStatus = freshEnv.appInstallStatus || state.appStatus;
    if (typeof freshEnv.csrfToken === 'string' && freshEnv.csrfToken.trim()) {
      state.csrfToken = freshEnv.csrfToken.trim();
    }
  }
  if (includeOrch && state.repoId) {
    await appActions.fetchRealOrchestration(state.repoId, { force: true }).catch(() => null);
    if (mySeq !== silentRefreshSeq) return null;
  }
  if (includeSession || activeModule === 'dialogue') {
    await hydrateCleanExploreSession(state.repoId || null, { replaceTurns: false }).catch(() => null);
    if (mySeq !== silentRefreshSeq) return null;
  }
  const csForTests = ensureCleanShellState(state);
  csForTests.tests.needsStatusRefresh = true;
  if (state.cleanTab === 'tests' || state.cleanTab === 'release') {
    const cs = csForTests;
    const curRepoId = state.repoId || 'default';
    const { statusKey, statusUrl } = resolveActiveTestStatusQuery(
      state,
      curRepoId,
      state.snap?.lifecycleProgress || state.lifecycleProgress || null,
      { useReleaseSelectedTrack: state.cleanTab === 'release' },
    );
    const tsRes = await apiJson(statusUrl, { cache: 'no-store' }).catch(() => null);
    if (mySeq !== silentRefreshSeq) return null;
    if (tsRes?.ok) {
      cs.tests.statusByKey[statusKey] = tsRes;
      cs.tests.statusByRepo[curRepoId] = tsRes;
      cs.tests.needsStatusRefresh = false;
    }
  }

  appActions.syncLifecycleTabVisibility();
  appActions.updateTopbarSummary();
  appActions.renderTopContextBars();
  syncCleanModuleTabs();
  if (updateSidebar) appActions.renderV8Sidebar();

  if (isCleanShellActive()) {
    appActions.renderCleanRightProgressRail();
    if (!fromSse || !shouldSkipCleanHostRemountOnSse()) {
      const mc = typeof document !== 'undefined' ? document.getElementById('st-main-canvas') : null;
      preserveScrollAndFocus(mc, () => {
        renderCleanShell();
      }, { doc: document });
    }
  }
  return freshState;
}

let cleanSseTimer = null;
let pendingCleanSseFlags = { refresh: false, includeOrch: false, includeEnv: false, updateSidebar: false };

export function scheduleCleanSseRefresh(flags = {}) {
  ensureCleanShellState(state).tests.needsStatusRefresh = true;
  pendingCleanSseFlags = {
    refresh: pendingCleanSseFlags.refresh || Boolean(flags.refresh),
    includeOrch: pendingCleanSseFlags.includeOrch || Boolean(flags.includeOrch),
    includeEnv: pendingCleanSseFlags.includeEnv || Boolean(flags.includeEnv),
    updateSidebar: pendingCleanSseFlags.updateSidebar || Boolean(flags.updateSidebar),
  };
  if (cleanSseTimer) clearTimeout(cleanSseTimer);
  cleanSseTimer = setTimeout(() => {
    const snapFlags = { ...pendingCleanSseFlags };
    pendingCleanSseFlags = { refresh: false, includeOrch: false, includeEnv: false, updateSidebar: false };
    cleanSseTimer = null;
    void silentRefreshRepoAndState({ ...snapFlags, fromSse: true });
  }, 120);
}

shellBridge.silentRefreshRepoAndState = silentRefreshRepoAndState;
