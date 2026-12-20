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
// Studio 协作会话加载、锚点会话拉起与会话徽章格式化

import {
  ensureCleanShellState,
  hydrateSessionTurnsFromPayload,
} from '../clean-shell-modules-ui.mjs';
import {
  activateSessionBucket,
  setSessionDraftText,
} from '../clean-shell/dialogue-mod-composer-keys.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  showStudioToast,
} from './api-and-feedback.mjs';

const IN_PLACE_COLLAB_TABS = new Set(['requirements', 'graph', 'orchestration', 'tests', 'release']);

function isNarrowCollabViewport() {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    try { return window.matchMedia('(max-width: 1023px)').matches; } catch {}
  }
  return Number(window.innerWidth) > 0 && Number(window.innerWidth) <= 1023;
}

function presentSessionInActiveStage() {
  const curTab = state.cleanTab || 'dialogue';
  if (IN_PLACE_COLLAB_TABS.has(curTab)) {
    if (isNarrowCollabViewport()) {
      appActions.openMobileChatDrawer?.();
    } else if (state.collabRailCollapsed || (typeof document !== 'undefined' && document.getElementById('cleanCollabRail')?.classList?.contains('is-collapsed'))) {
      appActions.toggleCollabRailCollapsed?.(false);
    } else {
      let storedCollapsed = false;
      try { storedCollapsed = typeof localStorage !== 'undefined' && localStorage.getItem('studio.collabRail.collapsed') === '1'; } catch {}
      if (storedCollapsed) appActions.toggleCollabRailCollapsed?.(false);
      else appActions.renderCleanCollabRail?.();
    }
    notifySidebarRefresh();
    return;
  }
  appActions.switchCleanTab('dialogue', { skipScrollReset: true });
  notifySidebarRefresh();
}

let sidebarRefreshHook = null;

export function registerSidebarRefresh(fn) {
  sidebarRefreshHook = typeof fn === 'function' ? fn : null;
}

function notifySidebarRefresh() {
  if (sidebarRefreshHook) sidebarRefreshHook();
  else appActions.renderV8Sidebar?.();
}

export function formatSidebarSessionHostBadge(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '自动引擎';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DeepSeek 助手';
  return String(hostId);
}

export function formatSidebarSessionRoleBadge(role) {
  const clean = String(role || '').trim().toLowerCase();
  if (clean === 'review' || clean === 'reviewer') return { label: '独立复核', tone: 'purple' };
  if (clean === 'revise' || clean === 'edit' || clean === 'exec' || clean === 'build' || clean === 'primary') {
    return { label: '主修订', tone: 'indigo' };
  }
  return { label: '构想', tone: 'zinc' };
}

export function isSidebarSessionPinned(sess) {
  if (!sess || typeof sess !== 'object') return false;
  const st = String(sess.status || sess.runStatus || '').toLowerCase();
  if (st === 'running' || st === 'queued' || st === 'pending_confirm' || st === 'waiting_confirm') return true;
  if (Number(sess.pendingConfirmCount || 0) > 0 || Boolean(sess.hasPendingConfirm)) return true;
  const lastTurn = Array.isArray(sess.turns) && sess.turns.length > 0 ? sess.turns[sess.turns.length - 1] : null;
  if (lastTurn && (lastTurn.stopReason === 'permission_denied' || lastTurn.status === 'running')) return true;
  return false;
}

export async function loadStudioSessionsForRepo(repoId, { force = false } = {}) {
  const key = repoId || state.repoId;
  if (!key) return [];
  const nav = state.navState;
  const isColleague = Boolean(
    nav?.entryRole === 'colleague'
    || nav?.previewRole === 'colleague'
    || nav?.consumerLockMode === 'locked_consumer',
  );
  if (isColleague) return [];
  if (!state.studioSessionsByRepo) state.studioSessionsByRepo = {};
  if (!state.studioSessionsLoadingByRepo) state.studioSessionsLoadingByRepo = {};
  if (!force && Array.isArray(state.studioSessionsByRepo[key])) {
    return state.studioSessionsByRepo[key];
  }
  if (state.studioSessionsLoadingByRepo[key] && !force) {
    return state.studioSessionsByRepo[key] || [];
  }
  state.studioSessionsLoadingByRepo[key] = true;
  try {
    const res = await apiJson(`/api/studio/sessions?repo=${encodeURIComponent(key)}`, { cache: 'no-store' }).catch(() => null);
    const list = Array.isArray(res?.sessions) ? res.sessions : [];
    state.studioSessionsByRepo[key] = list;
    state.studioSessionsLoadedAtByRepo = state.studioSessionsLoadedAtByRepo || {};
    state.studioSessionsLoadedAtByRepo[key] = Date.now();
    state.studioSessionsLoadingByRepo[key] = false;
    notifySidebarRefresh();
    return list;
  } finally {
    if (state.studioSessionsLoadingByRepo[key]) {
      state.studioSessionsLoadingByRepo[key] = false;
      notifySidebarRefresh();
    }
  }
}

export async function openStudioSessionById(sessionObjOrId) {
  const repoId = state.repoId;
  if (!repoId) return;
  const nav = state.navState;
  if (nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague' || nav?.consumerLockMode === 'locked_consumer') {
    return;
  }
  const sid = typeof sessionObjOrId === 'string' ? sessionObjOrId : sessionObjOrId?.sessionId;
  if (!sid) return;
  const dlg = ensureCleanShellState(state).dialogue;
  dlg.activeToolDrawer = null;
  if (state.execDrawerOpen) {
    state.execDrawerOpen = false;
    appActions.renderExecDrawer?.();
  }
  let fullSess = typeof sessionObjOrId === 'object' && sessionObjOrId ? sessionObjOrId : null;
  const fetched = await apiJson(
    `/api/studio/explore/session?repo=${encodeURIComponent(repoId)}&sessionId=${encodeURIComponent(sid)}`,
    { cache: 'no-store' },
  ).catch(() => null);
  if (fetched?.session) fullSess = fetched.session;
  else if (fetched?.sessionId) fullSess = fetched;

  const nextMeta = fullSess || { sessionId: sid };
  const hydratedTurns = fullSess ? hydrateSessionTurnsFromPayload(fullSess) : undefined;
  activateSessionBucket(dlg, repoId, sid, {
    turns: hydratedTurns,
    meta: nextMeta,
  });
  if (appActions.isCleanShellActive()) {
    presentSessionInActiveStage();
  }
}

export async function openAnchorCollaborationSession(spec = {}) {
  const repoId = spec.repoId || state.repoId;
  if (!repoId) return;
  const nav = state.navState;
  if (nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague' || nav?.consumerLockMode === 'locked_consumer') {
    showStudioToast('同事只读视图不支持拉起制作者智能体协作会话', { tone: 'warn' });
    return;
  }
  const dlg = ensureCleanShellState(state).dialogue;
  dlg.activeToolDrawer = null;
  if (state.execDrawerOpen) {
    state.execDrawerOpen = false;
    appActions.renderExecDrawer?.();
  }
  const anchor = spec.anchor || null;
  const anchorUid = anchor?.uid || spec.anchorUid || null;

  // 若已存在同锚点会话且未强制新建，则优先复用该会话以便续聊
  let matchedSession = null;
  if (anchorUid && !spec.forceNew) {
    const existingList = await loadStudioSessionsForRepo(repoId, { force: false });
    matchedSession = existingList.find(s => s?.anchor?.uid === anchorUid) || null;
  }

  const explicitToolProfile = spec.toolProfile === 'code_and_test' || spec.toolProfile === 'doc_edit'
    ? spec.toolProfile
    : null;

  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  const targetSid = matchedSession?.sessionId || null;
  if (targetSid) {
    const nextMeta = {
      ...matchedSession,
      ...(explicitToolProfile ? { toolProfile: explicitToolProfile } : {}),
    };
    activateSessionBucket(dlg, repoId, targetSid, {
      turns: hydrateSessionTurnsFromPayload(matchedSession),
      meta: nextMeta,
    });
  } else {
    const nextMeta = {
      sessionId: null,
      title: spec.title || anchor?.title || '新建协作会话',
      anchor,
      role: spec.role || (spec.dispatchTier === 'exec' ? 'revise' : 'clarify'),
      hostId: spec.hostId || state.env?.preferredHostId || 'auto',
      ...(explicitToolProfile ? { toolProfile: explicitToolProfile } : {}),
    };
    activateSessionBucket(dlg, repoId, null, {
      turns: [],
      meta: nextMeta,
      resetDraft: true,
    });
  }

  dlg.pendingAnchorDispatch = {
    repoId,
    anchor,
    dispatchTier: spec.dispatchTier || 'think',
    toolProfile: explicitToolProfile,
    role: spec.role || (spec.dispatchTier === 'exec' ? 'revise' : 'clarify'),
    hostId: spec.hostId || null,
    title: spec.title || anchor?.title || '',
    prompt: String(spec.prompt || ''),
    reviewTargets: Array.isArray(spec.reviewTargets) ? spec.reviewTargets : [],
    autoSend: Boolean(spec.autoSend && spec.prompt),
  };
  if (spec.prompt && !spec.autoSend) {
    setSessionDraftText(dlg, repoId, targetSid, String(spec.prompt));
    if ((spec.dispatchTier || 'think') === 'exec') {
      dlg.pendingExecPrefill = {
        repoId,
        toolProfile: explicitToolProfile || 'code_and_test',
        role: spec.role || 'build',
        anchor,
        title: spec.title || anchor?.title || '',
      };
    } else {
      dlg.pendingExecPrefill = null;
    }
  } else {
    dlg.pendingExecPrefill = null;
  }

  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  const wasCleanActive = Boolean(appActions.isCleanShellActive());
  if (!wasCleanActive && !isEmbed) {
    state.shellModeOverride = 'clean';
  }
  if (appActions.isCleanShellActive()) {
    if (!wasCleanActive) {
      appActions.renderTriView?.();
    }
    presentSessionInActiveStage();
  }
}
