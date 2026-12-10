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

import { humanizeReleaseLabel } from '../../human-semantic-summary.mjs';
import {
  ensureCleanShellState,
  hydrateSessionTurnsFromPayload,
} from '../clean-shell-modules-ui.mjs';
import {
  appActions,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import { apiJson } from './api-and-feedback.mjs';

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

if (typeof document !== 'undefined') {
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';
  const isEmbedQs = typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1';
  if (isEmbedQs) document.documentElement.dataset.embed = '1';
  document.documentElement.dataset.shellMode = isCleanShellActive() ? 'clean' : 'legacy';
  document.documentElement.dataset.consumerView = isCleanReadOnlyConsumer() ? '1' : '0';
}

export function resolveCleanTabFromUrl(rawTab, urlMode, fallback = 'dialogue') {
  const m = String(urlMode || '').trim().toLowerCase();
  const t = String(rawTab || '').trim().toLowerCase();
  if (t === 'dialogue' || t === 'workbench' || t === 'wizard' || t === 'guided') return 'dialogue';
  if (t === 'requirements' || t === 'review') return 'requirements';
  if (t === 'graph' || m === 'architect') return 'graph';
  if (t === 'tests') return 'tests';
  if (t === 'orchestration' || t === 'runtime' || t === 'monitor') return 'orchestration';
  if (t === 'release' || t === 'run' || t === 'daily') return 'release';
  if (t === 'lifecycle') return 'lifecycle';
  if (t === 'guide' || t === 'overview') return 'guide';
  return fallback;
}

export function getRealPublishedTools() {
  const rel = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  if (!rel) return [];
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const repoHumanName = curRepoObj?.displayName || curRepoObj?.title || curRepoObj?.name || '已发布工作流工具';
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

export function getSidebarPref() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('studio.sidebar.pref') : null;
    if (raw === 'expanded' || raw === 'collapsed' || raw === 'auto') return raw;
  } catch {}
  return 'auto';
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
  const url = repoId
    ? `/api/studio/explore/session?repo=${encodeURIComponent(repoId)}`
    : '/api/studio/explore/session';
  const sess = await apiJson(url).catch(() => null);
  if (!sess?.ok) return null;
  const dlg = ensureCleanShellState(state).dialogue;
  if (sess.sessionId) dlg.activeSessionId = sess.sessionId;
  dlg.clarifyTreeDraft = sess.clarifyTreeDraft || null;
  const keyRepo = repoId || 'default';
  const hydratedTurns = hydrateSessionTurnsFromPayload(sess);
  if (hydratedTurns.length > 0 && (replaceTurns || !Array.isArray(dlg.turnsByRepo[keyRepo]) || dlg.turnsByRepo[keyRepo].length === 0)) {
    dlg.turnsByRepo[keyRepo] = hydratedTurns;
  }
  return sess;
}
