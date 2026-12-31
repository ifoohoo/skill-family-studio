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
// 洁净壳模式判定、URL 路由映射、侧栏偏好、已发布工具与会话水合基础层

import { t } from '../../i18n.mjs';
import { humanizeReleaseLabel } from '../../human-semantic-summary.mjs';
import {
  ensureCleanShellState,
  hydrateSessionTurnsFromPayload,
} from '../clean-shell-modules-ui.mjs';
import {
  applyAuthoritativeTurnSnapshot,
  isAssistantTurnMissingRealText,
} from '../clean-shell/state-and-tree.mjs';
import { STUDIO_OBSERVATION_ATTRS } from '../clean-shell/stage-observation.mjs';
import {
  appActions,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import { apiJson } from './api-and-feedback.mjs';
import {
  getDialogueEpoch,
  isSendingPendingWindowActive,
  normalizeSessionSlotId,
} from '../clean-shell/dialogue-mod-composer-keys.mjs';

export const shellBridge = {
  switchCleanTab: null,
  renderCleanShell: null,
  silentRefreshRepoAndState: null,
};

export function isCleanShellActive() {
  if (state.navState?.isEmbed) return false;
  if (typeof location !== 'undefined') {
    const qs = new URLSearchParams(location.search || '');
    if (qs.get('embed') === '1') return false;
  }
  if (state.shellModeOverride === 'clean') return true;
  if (state.shellModeOverride === 'legacy') return false;
  if (isDemoMode) return false;
  return true;
}

export function isCleanReadOnlyConsumer() {
  const nav = state.navState;
  if (!nav) {
    if (typeof location !== 'undefined') {
      const qs = new URLSearchParams(location.search || '');
      if (qs.get('role') === 'colleague') return true;
    }
    return false;
  }
  return Boolean(
    nav.consumerLockMode === 'locked_consumer'
    || nav.entryRole === 'colleague'
    || nav.previewRole === 'colleague',
  );
}

export function isReversibleColleaguePreview() {
  const nav = state.navState;
  if (!nav) return false;
  return Boolean(
    nav.previewRole === 'colleague'
    && nav.entryRole !== 'colleague'
    && nav.consumerLockMode !== 'locked_consumer',
  );
}

const CONSUMER_ZERO_DOM_SELECTORS = Object.freeze([
  '#studioEnvPillBtn',
  '.st-env-pill-wrap',
  '#sidebarCollapsedEnvBtn',
  '#st-env-popover',
  '#uiPacksQuickBtn',
  '#uiPacksDrawerBackdrop',
  '#st-menu-devmode-btn',
  '#st-menu-studio-version',
  '#st-menu-repo-meta-btn',
  '#st-menu-export-report-btn',
  '#st-menu-onboarding-btn',
  '.st-topbar-overflow-sep',
  '#cleanTabLifecycleBtn',
  '#studioModuleTabBar',
  '#newAssistantBtn',
  '#sidebarImportDirBtn',
  '#st-wizard-repo-btn',
  '#st-add-repo-btn',
  '.st-topbar-health-wrap',
  '.st-security-badge-wrap',
  '#st-progress-pair',
  '#st-exec-drawer-toggle',
  '#st-exec-drawer',
  '#studioModeToggleBtn',
  '#st-export-backdrop',
  '#workspaceCopyBanner',
  '#firstRunOnboardingBar',
  '#cleanCollabRail',
  '#mobileChatDock',
  '#mobileChatDrawerBackdrop',
  '#devModeReturnBar',
  '#modelOnboardingCard',
  '#cascadeReverifyBanner',
  '#sandboxDegradedBanner',
  '#topbarRuntimeRestartBtn',
  '[data-testid="topbar-runtime-restart-btn"]',
  '#topbarRuntimeStaleBadge',
  '[data-testid="topbar-runtime-stale-badge"]',
  '[data-testid="stage-action-bar"]',
  '[data-testid="stage-action-bar-popover"]',
  '#st-runtime-upgrade-banner',
  '[data-testid="runtime-upgrade-restart-banner"]',
]);

const consumerZeroDomStash = new Map();

export function getConsumerZeroDomStashSize(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return 0;
  return consumerZeroDomStash.get(doc)?.size || 0;
}

function queryGuardTargets(doc, selector) {
  if (!doc) return [];
  if (typeof doc.querySelectorAll === 'function') {
    return [...doc.querySelectorAll(selector)];
  }
  if (selector.startsWith('#') && typeof doc.getElementById === 'function') {
    const found = doc.getElementById(selector.slice(1));
    return found ? [found] : [];
  }
  return [];
}

export function syncConsumerZeroDomGuard(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return;
  const roConsumer = isCleanReadOnlyConsumer();
  if (doc.documentElement?.dataset) {
    doc.documentElement.dataset.consumerView = roConsumer ? '1' : '0';
  }
  if (!roConsumer) {
    const stashMap = consumerZeroDomStash.get(doc);
    if (stashMap && stashMap.size > 0) {
      const entries = [...stashMap.values()];
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const { parent, nextSibling, node } = entries[i];
        if (!parent || !node) continue;
        if (nextSibling && nextSibling.parentNode === parent && typeof parent.insertBefore === 'function') {
          parent.insertBefore(node, nextSibling);
        } else if (typeof parent.appendChild === 'function') {
          parent.appendChild(node);
        } else if (typeof parent.append === 'function') {
          parent.append(node);
        }
      }
    }
    consumerZeroDomStash.delete(doc);
    return;
  }

  state.envPopoverOpen = false;
  state.healthPopoverOpen = false;
  if (state.v8) state.v8.uiPacksDrawerOpen = false;

  const reversible = isReversibleColleaguePreview();
  let stashMap = null;
  if (reversible) {
    stashMap = consumerZeroDomStash.get(doc);
    if (!stashMap) {
      stashMap = new Map();
      consumerZeroDomStash.set(doc, stashMap);
    }
  } else {
    consumerZeroDomStash.delete(doc);
  }

  for (const selector of CONSUMER_ZERO_DOM_SELECTORS) {
    for (const node of queryGuardTargets(doc, selector)) {
      const parent = node?.parentNode || null;
      const nextSibling = node?.nextSibling || null;
      if (reversible && stashMap && parent && !stashMap.has(node)) {
        stashMap.set(node, { parent, nextSibling, node });
      }
      if (typeof node?.remove === 'function') {
        node.remove();
      } else if (parent && typeof parent.removeChild === 'function') {
        parent.removeChild(node);
      }
    }
  }
  const cleanHostEl = typeof doc.getElementById === 'function' ? doc.getElementById('cleanShellHost') : null;
  if (cleanHostEl) {
    for (const attr of STUDIO_OBSERVATION_ATTRS) {
      cleanHostEl.removeAttribute?.(attr);
    }
  }
}

if (typeof document !== 'undefined') {
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';
  const isEmbedQs = typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1';
  if (isEmbedQs) document.documentElement.dataset.embed = '1';
  document.documentElement.dataset.shellMode = isCleanShellActive() ? 'clean' : 'legacy';
  document.documentElement.dataset.consumerView = isCleanReadOnlyConsumer() ? '1' : '0';
}

export function resolveCleanTabFromUrl(rawTab, urlMode, fallback = 'dialogue') {
  const m = String(urlMode || '').trim().toLowerCase();
  const tabKey = String(rawTab || '').trim().toLowerCase();
  if (tabKey === 'dialogue' || tabKey === 'workbench' || tabKey === 'wizard' || tabKey === 'guided') return 'dialogue';
  if (tabKey === 'requirements' || tabKey === 'review') return 'requirements';
  if (tabKey === 'graph' || m === 'architect') return 'graph';
  if (tabKey === 'tests') return 'tests';
  if (tabKey === 'orchestration' || tabKey === 'runtime' || tabKey === 'monitor') return 'orchestration';
  if (tabKey === 'release' || tabKey === 'run' || tabKey === 'daily') return 'release';
  if (tabKey === 'lifecycle') return 'lifecycle';
  if (tabKey === 'guide' || tabKey === 'overview') return 'guide';
  return fallback;
}

export function getRealPublishedTools() {
  const rel = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  if (!rel) return [];
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const repoHumanName = curRepoObj?.displayName || curRepoObj?.title || curRepoObj?.name || t('shell.published_tool');
  const resolveToolTitle = (explicitName, sliceKey) => {
    const cleanExp = String(explicitName || '').trim();
    if (cleanExp && cleanExp !== 'primary-slice' && !/^rel-/i.test(cleanExp)) return cleanExp;
    const cleanSlice = String(sliceKey || '').trim();
    if (cleanSlice && cleanSlice !== 'primary-slice' && !/^slice-\d+/i.test(cleanSlice)) return cleanSlice;
    return repoHumanName;
  };
  const out = [];
  if (rel.releaseId) {
    out.push({
      id: rel.releaseId,
      title: resolveToolTitle(rel.displayName || rel.title, rel.sliceId),
      version: humanizeReleaseLabel(rel.releaseId, rel.versionLabel || ''),
      sliceId: rel.sliceId || null,
    });
  }
  const slicesObj = rel.slices || state.currentRelease?.slices || {};
  for (const [sid, meta] of Object.entries(slicesObj)) {
    if (!meta?.verifiedReleaseId) continue;
    if (out.some(x => x.sliceId === sid || x.id === meta.verifiedReleaseId)) continue;
    out.push({
      id: meta.verifiedReleaseId,
      title: resolveToolTitle(meta.displayName || meta.title, sid),
      version: humanizeReleaseLabel(meta.verifiedReleaseId, meta.versionLabel || ''),
      sliceId: sid,
    });
  }
  return out;
}

export const DEFAULT_SIDEBAR_PREF = 'auto';

export function getSidebarPref() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('studio.sidebar.pref') : null;
    if (raw === 'expanded' || raw === 'collapsed' || raw === 'auto') return raw;
    if (typeof localStorage !== 'undefined' && raw === null && typeof localStorage.setItem === 'function') {
      localStorage.setItem('studio.sidebar.pref', DEFAULT_SIDEBAR_PREF);
    }
  } catch {}
  return DEFAULT_SIDEBAR_PREF;
}

export function setSidebarPref(nextPref) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('studio.sidebar.pref', nextPref);
    }
  } catch {}
}

export function syncDevModeReturnBar() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('devModeReturnBar');
  if (!bar) return;
  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  const showDevReturn = !isCleanShellActive() && !isEmbed && !isCleanReadOnlyConsumer();
  bar.hidden = !showDevReturn;
  bar.classList.toggle('hidden', !showDevReturn);
}

export function syncPinnedSamplesFromEvalVault(cases, { digest = undefined, repoId = state.repoId } = {}) {
  if (!Array.isArray(cases)) return;
  const v8 = appActions.ensureV8State();
  const nextIds = [];
  for (const item of cases) {
    const sid = item?.sampleId || item?.caseId || item?.id;
    if (sid && !nextIds.includes(sid)) nextIds.push(sid);
  }
  v8.pinnedSamples = nextIds;
  const cs = ensureCleanShellState(state);
  const rid = repoId || state.repoId;
  if (rid && cs?.dialogue?.blindEval) {
    cs.dialogue.blindEval.casesByRepo[rid] = cases;
    if (digest !== undefined) {
      cs.dialogue.blindEval.digestByRepo[rid] = digest || null;
    }
  }
}

export async function hydrateCleanExploreSession(repoId = state.repoId, { replaceTurns = false } = {}) {
  const dlg = ensureCleanShellState(state).dialogue;
  const keyRepo = repoId || 'default';
  const myEpoch = getDialogueEpoch(dlg);
  const mySeq = (dlg.hydrateReqSeq = (Number(dlg.hydrateReqSeq) || 0) + 1);
  dlg._hydrateAbortByRepo = dlg._hydrateAbortByRepo || {};
  try { dlg._hydrateAbortByRepo[keyRepo]?.abort?.(); } catch {}
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  if (ctrl) dlg._hydrateAbortByRepo[keyRepo] = ctrl;
  const url = repoId
    ? `/api/studio/explore/session?repo=${encodeURIComponent(repoId)}`
    : '/api/studio/explore/session';
  const sess = await apiJson(url, ctrl ? { signal: ctrl.signal, cache: 'no-store' } : {}).catch(() => null);
  if (ctrl && dlg._hydrateAbortByRepo[keyRepo] === ctrl) delete dlg._hydrateAbortByRepo[keyRepo];
  if (!sess?.ok) return null;
  if ((Number(dlg.hydrateReqSeq) || 0) !== mySeq) return null;
  if (getDialogueEpoch(dlg) !== myEpoch) return null;
  if (repoId && state.repoId && state.repoId !== repoId) return null;
  const currentSidForGuard = dlg.activeSessionByRepo?.[keyRepo] ?? dlg.activeSessionId ?? null;
  const currentSlotForGuard = normalizeSessionSlotId(currentSidForGuard);
  const pendingGui = dlg.sendingPendingSession;
  if (
    pendingGui
    && pendingGui.active !== false
    && Number(pendingGui.expiresAt || 0) > Date.now()
    && String(pendingGui.repoId || 'default') === String(keyRepo || 'default')
    && normalizeSessionSlotId(pendingGui.sessionId) === currentSlotForGuard
    && (currentSlotForGuard === '__draft__' || isSendingPendingWindowActive(dlg, { repoId: keyRepo, sessionId: currentSidForGuard }))
  ) {
    return null;
  }
  if (dlg.userClearedDraftByRepo?.[keyRepo]) {
    const hasTurns = Array.isArray(dlg.turnsByRepo?.[keyRepo]) && dlg.turnsByRepo[keyRepo].length > 0;
    const activeSid = dlg.activeSessionByRepo?.[keyRepo] ?? dlg.activeSessionId;
    if (!hasTurns && !activeSid) return null;
    delete dlg.userClearedDraftByRepo[keyRepo];
  }
  if (sess.sessionId) dlg.activeSessionId = sess.sessionId;
  dlg.clarifyTreeDraft = sess.clarifyTreeDraft || null;
  const hydratedTurns = hydrateSessionTurnsFromPayload(sess);
  const currentTurnsForRepo = Array.isArray(dlg.turnsByRepo?.[keyRepo]) ? dlg.turnsByRepo[keyRepo] : [];
  if (hydratedTurns.length > 0 && (replaceTurns || currentTurnsForRepo.length === 0)) {
    dlg.turnsByRepo[keyRepo] = hydratedTurns;
  } else if (replaceTurns === false && currentTurnsForRepo.length > 0 && hydratedTurns.length > 0) {
    const sameSession = !sess.sessionId || !currentSidForGuard || String(sess.sessionId) === String(currentSidForGuard);
    if (sameSession) {
      const sourceLists = [];
      const addTurnsList = list => {
        if (Array.isArray(list) && list.length > 0 && !sourceLists.includes(list)) sourceLists.push(list);
      };
      addTurnsList(currentTurnsForRepo);
      const repoBuckets = dlg.sessionBucketsByRepo?.[keyRepo];
      if (repoBuckets && typeof repoBuckets === 'object') {
        if (Array.isArray(repoBuckets.turns)) addTurnsList(repoBuckets.turns);
        if (sess.sessionId && Array.isArray(repoBuckets[sess.sessionId]?.turns)) addTurnsList(repoBuckets[sess.sessionId].turns);
        for (const bucket of Object.values(repoBuckets)) {
          if (bucket && Array.isArray(bucket.turns)) addTurnsList(bucket.turns);
        }
      }
      const keyBuckets = dlg.sessionBucketsByKey;
      if (keyBuckets && typeof keyBuckets === 'object') {
        for (const bucket of Object.values(keyBuckets)) {
          if (!bucket || typeof bucket !== 'object' || !Array.isArray(bucket.turns)) continue;
          const sameRepo = !bucket.repoId || String(bucket.repoId) === String(keyRepo);
          const sameBucketSession = !sess.sessionId || !bucket.sessionId || String(bucket.sessionId) === String(sess.sessionId);
          if (sameRepo && sameBucketSession) addTurnsList(bucket.turns);
        }
      }
      const seenTurns = new Set();
      for (const list of sourceLists) {
        list.forEach((existingTurn, idx) => {
          if (!existingTurn || typeof existingTurn !== 'object' || seenTurns.has(existingTurn)) return;
          seenTurns.add(existingTurn);
          if (!isAssistantTurnMissingRealText(existingTurn)) return;
          const findHydrated = () => {
            if (existingTurn.runId) {
              const hit = hydratedTurns.find(h => h && h.role === 'assistant' && h._isEmptyFallback !== true && h.runId === existingTurn.runId);
              if (hit) return hit;
            }
            if (existingTurn.turnId) {
              const hit = hydratedTurns.find(h => h && h.role === 'assistant' && h._isEmptyFallback !== true && h.turnId === existingTurn.turnId);
              if (hit) return hit;
            }
            if (!existingTurn.runId && !existingTurn.turnId && list.length === hydratedTurns.length) {
              const hit = hydratedTurns[idx];
              if (hit && hit.role === 'assistant' && hit._isEmptyFallback !== true) return hit;
            }
            return null;
          };
          const matchedHydrated = findHydrated();
          if (!matchedHydrated) return;
          const updated = applyAuthoritativeTurnSnapshot(existingTurn, matchedHydrated);
          if (updated) dlg.turnRenderers?.get?.(existingTurn.id)?.update?.(existingTurn.text, { isFinal: true });
        });
      }
    }
  }
  return sess;
}
