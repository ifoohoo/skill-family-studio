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
import { invalidateRepoRequirementsCache } from '../clean-shell/state-and-tree.mjs';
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
import { registerPendingCleanRemountClearer } from '../clean-shell/pending-clean-remount.mjs';

const MAX_DEFERRED_REMOUNT_MS = 3000;
let explicitRefreshSeq = 0;
let sseRefreshSeq = 0;
let pendingSilentIncludeEnv = false;
let lastStreamingForcedRefreshAt = 0;
let pendingRemount = false;
let pendingRemountTimer = null;
let pendingRemountCheckTimer = null;
let pendingRemountCleanup = null;
const lastAppliedByRepo = new Map();

function isDialogueStreamingNow() {
  return Boolean(ensureCleanShellState(state)?.dialogue?.streamingActive);
}

function isNodeInsideHost(host, node) {
  if (!host || !node) return false;
  if (host === node) return true;
  if (typeof host.contains === 'function') {
    try { return Boolean(host.contains(node)); } catch {}
  }
  let cur = node;
  let guard = 0;
  while (cur && guard < 100) {
    if (cur === host) return true;
    cur = cur.parentNode || null;
    guard += 1;
  }
  return false;
}

export function shouldSkipCleanHostRemountOnSse() {
  if (typeof document === 'undefined') return false;
  const cleanHost = document.getElementById('cleanShellHost');
  if (!cleanHost) return false;
  const ae = document.activeElement;
  const tag = String(ae?.tagName || '').toUpperCase();
  const inputType = tag === 'INPUT' ? String(ae.type || 'text').toLowerCase() : '';
  const isEditingOrInteractiveControl = tag === 'TEXTAREA'
    || tag === 'SELECT'
    || tag === 'SUMMARY'
    || Boolean(ae?.isContentEditable)
    || ae?.getAttribute?.('aria-expanded') === 'true'
    || (tag === 'INPUT' && !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(inputType));
  if (ae && isNodeInsideHost(cleanHost, ae) && isEditingOrInteractiveControl) {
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

export function clearPendingCleanRemount() {
  pendingRemount = false;
  state._pendingCleanRemount = false;
  if (pendingRemountTimer) {
    clearTimeout(pendingRemountTimer);
    pendingRemountTimer = null;
  }
  if (pendingRemountCheckTimer) {
    clearTimeout(pendingRemountCheckTimer);
    pendingRemountCheckTimer = null;
  }
  if (typeof pendingRemountCleanup === 'function') {
    try { pendingRemountCleanup(); } catch {}
    pendingRemountCleanup = null;
  }
}

registerPendingCleanRemountClearer(clearPendingCleanRemount);

export function getPendingCleanRemountState() {
  return { pendingRemount, hasTimer: Boolean(pendingRemountTimer) };
}

export function flushPendingCleanRemount({ force = false, renderFn = null } = {}) {
  if (!pendingRemount) return false;
  if (!force && shouldSkipCleanHostRemountOnSse()) return false;
  clearPendingCleanRemount();
  if (!isCleanShellActive()) return false;
  if (state.cleanTab === 'graph' && state.graphMode === 'archify') {
    appActions.updateTopbarSummary?.();
    syncCleanModuleTabs();
    appActions.renderCleanRightProgressRail?.();
    return true;
  }
  const doRender = typeof renderFn === 'function' ? renderFn : (shellBridge.renderCleanShell || renderCleanShell);
  const mc = typeof document !== 'undefined' ? document.getElementById('st-main-canvas') : null;
  preserveScrollAndFocus(mc, () => {
    doRender();
  }, { doc: typeof document !== 'undefined' ? document : null });
  return true;
}

export function scheduleDeferredCleanRemount({ maxDelayMs = MAX_DEFERRED_REMOUNT_MS, renderFn = null } = {}) {
  pendingRemount = true;
  state._pendingCleanRemount = true;
  const hostEl = typeof document !== 'undefined' ? document.getElementById('cleanShellHost') : null;
  if (!pendingRemountCleanup && hostEl && typeof hostEl.addEventListener === 'function') {
    const onInteractionCheck = () => {
      if (!pendingRemount) return;
      if (pendingRemountCheckTimer) clearTimeout(pendingRemountCheckTimer);
      pendingRemountCheckTimer = setTimeout(() => {
        pendingRemountCheckTimer = null;
        flushPendingCleanRemount({ force: false, renderFn });
      }, 0);
      pendingRemountCheckTimer.unref?.();
    };
    hostEl.addEventListener('focusout', onInteractionCheck);
    hostEl.addEventListener('change', onInteractionCheck);
    pendingRemountCleanup = () => {
      hostEl.removeEventListener?.('focusout', onInteractionCheck);
      hostEl.removeEventListener?.('change', onInteractionCheck);
    };
  }
  if (!pendingRemountTimer) {
    const delay = Number.isFinite(Number(maxDelayMs)) && Number(maxDelayMs) > 0 ? Number(maxDelayMs) : MAX_DEFERRED_REMOUNT_MS;
    pendingRemountTimer = setTimeout(() => {
      pendingRemountTimer = null;
      flushPendingCleanRemount({ force: true, renderFn });
    }, delay);
    pendingRemountTimer.unref?.();
  }
}

export async function silentRefreshRepoAndState({
  refresh = false,
  includeOrch = false,
  includeEnv = false,
  includeSession = false,
  updateSidebar = false,
  fromSse = false,
} = {}) {
  const reqRepoId = state.repoId || null;
  const dialogueEpochAtStart = Number(state._cleanShell?.dialogue?.dialogueEpoch) || 0;
  const isDialogueEpochStale = () => {
    const dlgNow = state._cleanShell?.dialogue;
    if (!dlgNow) return false;
    return (Number(dlgNow.dialogueEpoch) || 0) !== dialogueEpochAtStart;
  };
  const myExplicitSeq = fromSse ? explicitRefreshSeq : ++explicitRefreshSeq;
  const explicitSeqAtStart = explicitRefreshSeq;
  const mySseSeq = fromSse ? ++sseRefreshSeq : sseRefreshSeq;
  const isStaleRefresh = () => {
    if (reqRepoId && state.repoId !== reqRepoId) return true;
    if (!fromSse) return myExplicitSeq !== explicitRefreshSeq;
    if (explicitRefreshSeq > explicitSeqAtStart) return true;
    return mySseSeq !== sseRefreshSeq;
  };
  const mutSeqAtStart = Number(state._envMutationSeq) || 0;
  const needEnv = Boolean(includeEnv || pendingSilentIncludeEnv);
  if (needEnv) pendingSilentIncludeEnv = true;
  let effectiveRefresh = Boolean(refresh);
  if (fromSse && effectiveRefresh && isDialogueStreamingNow()) {
    if (Date.now() - lastStreamingForcedRefreshAt < 2500) {
      effectiveRefresh = false;
    } else {
      lastStreamingForcedRefreshAt = Date.now();
    }
  }
  if (effectiveRefresh) {
    state.wbRemediation = null;
    state.docCache?.clear?.();
    invalidateRepoRequirementsCache(state, reqRepoId);
  }
  const activeModule = state.cleanTab || 'dialogue';
  const repoQuery = reqRepoId ? `&repo=${encodeURIComponent(reqRepoId)}` : '';
  const stateUrl = `/api/studio/state?module=${encodeURIComponent(activeModule)}${repoQuery}${effectiveRefresh ? '&refresh=1' : ''}`;
  const repoUrl = reqRepoId
    ? `/api/studio/repo?repo=${encodeURIComponent(reqRepoId)}&module=${encodeURIComponent(activeModule)}${effectiveRefresh ? '&refresh=1' : ''}`
    : null;
  const relUrl = '/api/studio/releases/current';

  const repoPromise = (repoUrl
    ? apiJson(repoUrl, { cache: 'no-store' }).catch(() => null)
    : Promise.resolve(null)
  );

  const shouldFetchTxns = Boolean(reqRepoId && !appActions.isCleanReadOnlyConsumer?.());
  const txnsUrl = shouldFetchTxns
    ? `/api/studio/txns?repo=${encodeURIComponent(reqRepoId)}&limit=20`
    : null;

  const [freshState, freshRepo, freshRel, freshEnv, , freshTxns] = await Promise.all([
    apiJson(stateUrl, { cache: 'no-store' }).catch(() => null),
    repoPromise,
    apiJson(relUrl, { cache: 'no-store' }).catch(() => null),
    needEnv ? apiJson('/api/studio/env', { cache: 'no-store' }).catch(() => null) : Promise.resolve(null),
    reqRepoId ? appActions.hydrateRepoReturnSamples(reqRepoId) : Promise.resolve(null),
    txnsUrl ? apiJson(txnsUrl, { cache: 'no-store' }).catch(() => null) : Promise.resolve(null),
  ]);
  if (isStaleRefresh() || isDialogueEpochStale()) return null;
  const completedAtMs = Date.now();
  const repoCacheKey = reqRepoId || '__default__';
  const prevApplied = lastAppliedByRepo.get(repoCacheKey);
  if (fromSse && prevApplied && prevApplied.explicitSeq >= explicitSeqAtStart && completedAtMs < prevApplied.completedAtMs) {
    return null;
  }
  lastAppliedByRepo.set(repoCacheKey, {
    completedAtMs: Math.max(completedAtMs, prevApplied?.completedAtMs || 0),
    explicitSeq: Math.max(myExplicitSeq, prevApplied?.explicitSeq || 0),
  });
  pendingSilentIncludeEnv = false;

  if (freshState) {
    if (freshState.writable !== undefined) state.writable = freshState.writable !== false;
    if (typeof freshState.studioVersion === 'string' && freshState.studioVersion.trim()) state.studioVersion = freshState.studioVersion.trim();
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
    if (isStaleRefresh() || isDialogueEpochStale()) return null;
  }
  if (includeSession || activeModule === 'dialogue') {
    await hydrateCleanExploreSession(state.repoId || null, { replaceTurns: false }).catch(() => null);
    if (isStaleRefresh() || isDialogueEpochStale()) return null;
  }
  const csForTests = ensureCleanShellState(state);
  if (reqRepoId && freshTxns && freshTxns.ok !== false && csForTests?.dialogue) {
    csForTests.dialogue.txnsByRepo = csForTests.dialogue.txnsByRepo || {};
    csForTests.dialogue.txnsByRepo[reqRepoId] = freshTxns;
    const pendingSet = new Set(
      (Array.isArray(freshTxns.pendingConfirmItems) ? freshTxns.pendingConfirmItems : [])
        .map(item => String(item?.txnId || '').trim())
        .filter(Boolean),
    );
    const txnRecMap = new Map();
    const txList = Array.isArray(freshTxns.transactions)
      ? freshTxns.transactions
      : (Array.isArray(freshTxns.txns) ? freshTxns.txns : []);
    for (const rec of txList) {
      const tid = String(rec?.txnId || rec?.id || '').trim();
      if (tid) txnRecMap.set(tid, rec);
    }
    const syncTurnsTxnStatus = turnsList => {
      if (!Array.isArray(turnsList)) return;
      for (const turn of turnsList) {
        const tid = typeof turn?.txnId === 'string' ? turn.txnId.trim() : '';
        if (!tid) continue;
        if (pendingSet.has(tid)) {
          turn.txnStatus = 'pending_confirm';
          continue;
        }
        const rec = txnRecMap.get(tid);
        const recSt = String(rec?.status || '').trim().toLowerCase();
        if (recSt === 'discarded' || recSt === 'rolled_back' || recSt === 'no_changes' || recSt === 'aborted') {
          turn.txnStatus = recSt;
        } else if (recSt === 'committed' || recSt === 'confirmed' || String(turn.txnStatus || '').toLowerCase() === 'pending_confirm') {
          turn.txnStatus = 'confirmed';
        }
      }
    };
    syncTurnsTxnStatus(csForTests.dialogue.turnsByRepo?.[reqRepoId]);
    const buckets = csForTests.dialogue.sessionBucketsByRepo?.[reqRepoId];
    if (buckets && typeof buckets === 'object') {
      for (const b of Object.values(buckets)) {
        syncTurnsTxnStatus(b?.turns);
      }
    }
  }
  if (state.cleanTab === 'dialogue' && csForTests.dialogue?.activeToolDrawer === 'remediation' && state.repoId) {
    state.wbRemediation = null;
    const remRes = await apiJson(
      `/api/studio/workbench/remediation?repo=${encodeURIComponent(state.repoId)}${effectiveRefresh ? '&refresh=1' : ''}`,
      { cache: 'no-store' },
    ).catch(() => null);
    if (isStaleRefresh() || isDialogueEpochStale()) return null;
    if (remRes) state.wbRemediation = remRes;
  }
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
    if (isStaleRefresh() || isDialogueEpochStale()) return null;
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
    if (fromSse && shouldSkipCleanHostRemountOnSse()) {
      scheduleDeferredCleanRemount();
    } else {
      clearPendingCleanRemount();
      const mc = typeof document !== 'undefined' ? document.getElementById('st-main-canvas') : null;
      const doRender = typeof shellBridge.renderCleanShell === 'function' ? shellBridge.renderCleanShell : renderCleanShell;
      preserveScrollAndFocus(mc, () => {
        doRender();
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
  const sseDelayMs = isDialogueStreamingNow() ? 1200 : 120;
  cleanSseTimer = setTimeout(() => {
    const snapFlags = { ...pendingCleanSseFlags };
    pendingCleanSseFlags = { refresh: false, includeOrch: false, includeEnv: false, updateSidebar: false };
    cleanSseTimer = null;
    void silentRefreshRepoAndState({ ...snapFlags, fromSse: true });
  }, sseDelayMs);
}

shellBridge.silentRefreshRepoAndState = silentRefreshRepoAndState;
