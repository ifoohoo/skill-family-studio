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
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// Studio 协作会话加载、锚点会话拉起与会话徽章格式化

import { t } from '../../i18n.mjs';
import {
  ensureCleanShellState,
  hydrateSessionTurnsFromPayload,
} from '../clean-shell-modules-ui.mjs';
import {
  activateSessionBucket,
  ensureSessionBucket,
} from '../clean-shell/dialogue-mod-composer-keys.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import { apiJson, showStudioToast } from './api-and-feedback.mjs';
import { syncLifecyclePendingConfirmCaches } from './topbar-pending-confirm-helper.mjs';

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
  if (!clean || clean === 'auto') return t('dialogue.auto_engine');
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return t('dialogue.deepseek_assistant');
  return String(hostId);
}

export function formatSidebarSessionRoleBadge(role) {
  const clean = String(role || '').trim().toLowerCase();
  if (clean === 'review' || clean === 'reviewer') return { label: t('dialogue.independent_review_ui_1357'), tone: 'purple' };
  if (clean === 'revise' || clean === 'edit' || clean === 'exec' || clean === 'build' || clean === 'primary') {
    return { label: t('dialogue.revision_ui_1358'), tone: 'indigo' };
  }
  return { label: t('dialogue.concept'), tone: 'zinc' };
}

export function reconcileSidebarSessionPendingState(repoId, detail = {}, stateObj = state) {
  const key = String(repoId || stateObj?.repoId || '').trim();
  if (!key || !stateObj) return false;
  const targetSid = String(detail?.sessionId || '').trim();
  const hasExplicitItems = Array.isArray(detail?.pendingConfirmItems);
  const countBySid = new Map();
  if (hasExplicitItems) {
    for (const item of detail.pendingConfirmItems) {
      const sid = String(item?.sessionId || '').trim();
      if (sid) countBySid.set(sid, (countBySid.get(sid) || 0) + 1);
    }
  }
  const updateList = list => {
    if (!Array.isArray(list)) return false;
    let touched = false;
    for (const sess of list) {
      if (!sess || typeof sess !== 'object') continue;
      const sid = String(sess.sessionId || sess.id || '').trim();
      const matchesTarget = Boolean(targetSid && sid === targetSid);
      const shouldInspect = hasExplicitItems
        ? (matchesTarget || countBySid.has(sid) || Number(sess.pendingConfirmCount || 0) > 0 || Number(sess.pendingTxnCount || 0) > 0 || Boolean(sess.hasPendingConfirm) || ['pending_confirm', 'waiting_confirm'].includes(String(sess.status || sess.runStatus || '').toLowerCase()))
        : matchesTarget;
      if (!shouldInspect) continue;
      const nextCount = hasExplicitItems ? (countBySid.get(sid) || 0) : 0;
      if (nextCount === 0) {
        sess.pendingConfirmCount = 0;
        sess.pendingTxnCount = 0;
        sess.hasPendingConfirm = false;
        if (['pending_confirm', 'waiting_confirm'].includes(String(sess.status || '').toLowerCase())) sess.status = 'completed';
        if (['pending_confirm', 'waiting_confirm'].includes(String(sess.runStatus || '').toLowerCase())) sess.runStatus = 'completed';
      } else {
        sess.pendingConfirmCount = nextCount;
        sess.pendingTxnCount = nextCount;
        sess.hasPendingConfirm = true;
      }
      touched = true;
    }
    return touched;
  };
  const a = updateList(stateObj.studioSessionsByRepo?.[key]);
  const b = updateList(stateObj.studioSessions);
  const c = syncLifecyclePendingConfirmCaches(stateObj, key, detail);
  notifySidebarRefresh();
  return a || b || c;
}

export function isSidebarSessionPinned(sess) {
  if (!sess || typeof sess !== 'object') return false;
  const st = String(sess.status || sess.runStatus || '').toLowerCase();
  if (st === 'running' || st === 'queued') return true;
  const lastTurn = Array.isArray(sess.turns) && sess.turns.length > 0 ? sess.turns[sess.turns.length - 1] : null;
  if (lastTurn && (lastTurn.stopReason === 'permission_denied' || lastTurn.stopReason === 'running' || lastTurn.status === 'running')) return true;
  let dlg = null;
  try {
    dlg = ensureCleanShellState(state).dialogue;
    const sid = String(sess.sessionId || sess.id || '').trim();
    if (sid && dlg?.streamingBySessionId?.[sid]) return true;
  } catch {}
  const hasPendingSignal = st === 'pending_confirm'
    || st === 'waiting_confirm'
    || Number(sess.pendingConfirmCount || 0) > 0
    || Number(sess.pendingTxnCount || 0) > 0
    || Boolean(sess.hasPendingConfirm);
  if (!hasPendingSignal) return false;
  const repoKey = String(sess.repoId || state.repoId || '').trim();
  const txnsBucket = repoKey ? dlg?.txnsByRepo?.[repoKey] : null;
  if (txnsBucket && Array.isArray(txnsBucket.pendingConfirmItems) && txnsBucket.pendingConfirmItems.length === 0
    && Number(txnsBucket.pendingConfirmCount ?? 0) === 0) {
    return false;
  }
  return true;
}

import { backfillColdReviewMetaFromSession } from '../clean-shell/stage2-receipt-match.mjs';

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
    const res = await apiJson(`/api/studio/sessions?repo=${encodeURIComponent(key)}&summary=1`, { cache: 'no-store' }).catch(() => null);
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

export function deriveStableSessionSuffix(sess, { includeIdTail = false } = {}) {
  const sid = String(sess?.sessionId || sess?.id || '').trim();
  const idTail = sid ? sid.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toLowerCase() : '0000';
  const rawCreated = sess?.createdAt || sess?.updatedAt || '';
  const ts = rawCreated ? Date.parse(String(rawCreated)) : NaN;
  if (Number.isFinite(ts)) {
    const d = new Date(ts);
    const pad2 = n => String(n).padStart(2, '0');
    const timePart = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    return includeIdTail ? `${timePart} #${idTail}` : timePart;
  }
  return `#${idTail || '0000'}`;
}

export function buildDisambiguatedSessionSuffixMap(sessions, resolveTitleFn) {
  const map = new Map();
  if (!Array.isArray(sessions) || sessions.length === 0) return map;
  const groups = new Map();
  for (const sess of sessions) {
    if (!sess || typeof sess !== 'object') continue;
    const sid = String(sess.sessionId || sess.id || '').trim();
    if (!sid) continue;
    const title = String(typeof resolveTitleFn === 'function' ? resolveTitleFn(sess) : (sess.title || '')).trim();
    const list = groups.get(title) || [];
    list.push({ sess, sid });
    groups.set(title, list);
  }
  for (const [, items] of groups.entries()) {
    if (items.length < 2) continue;
    const firstPass = items.map(it => ({ ...it, suffix: deriveStableSessionSuffix(it.sess, { includeIdTail: false }) }));
    const suffixCounts = new Map();
    for (const it of firstPass) {
      suffixCounts.set(it.suffix, (suffixCounts.get(it.suffix) || 0) + 1);
    }
    for (const it of firstPass) {
      const needTail = (suffixCounts.get(it.suffix) || 0) > 1;
      map.set(it.sid, needTail ? deriveStableSessionSuffix(it.sess, { includeIdTail: true }) : it.suffix);
    }
  }
  return map;
}

export async function openStudioSessionById(sessionObjOrId, deps = {}) {
  const activeState = deps.state || state;
  const activeApiJson = deps.apiJson || apiJson;
  const activeActions = deps.appActions || appActions;
  const repoId = deps.repoId || activeState.repoId;
  if (!repoId) return { switched: false };
  const nav = activeState.navState;
  if (nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague' || nav?.consumerLockMode === 'locked_consumer') {
    return { switched: false };
  }
  const sid = typeof sessionObjOrId === 'string' ? sessionObjOrId : sessionObjOrId?.sessionId;
  if (!sid) return { switched: false };
  const dlg = ensureCleanShellState(activeState).dialogue;

  // 切换会话立即清理旧会话 SSE / streamMonitor / 轮询与在途切换请求
  const prevSid = dlg.activeSessionByRepo?.[repoId] ?? dlg.activeSessionId ?? null;
  if (prevSid && prevSid !== sid) {
    const prevBucket = ensureSessionBucket(dlg, repoId, prevSid);
    try { prevBucket.streamMonitor?.dispose?.(); } catch {}
    try { prevBucket.eventSource?.close?.(); } catch {}
    prevBucket.streamMonitor = null;
    prevBucket.eventSource = null;
    prevBucket.streamingActive = false;
  }
  if (dlg.eventSource) {
    try { dlg.eventSource.close(); } catch {}
    dlg.eventSource = null;
  }
  try { dlg._sseWatchdog?.stop?.(); } catch {}
  dlg._sseWatchdog = null;
  try { dlg._sessionSwitchAbort?.abort?.(); } catch {}
  const switchAbort = typeof AbortController === 'function' ? new AbortController() : null;
  dlg._sessionSwitchAbort = switchAbort;
  const mySwitchSeq = (Number(dlg._sessionSwitchSeq) || 0) + 1;
  dlg._sessionSwitchSeq = mySwitchSeq;

  dlg.activeToolDrawer = null;
  dlg.hydrateReqSeq = (Number(dlg.hydrateReqSeq) || 0) + 1;
  if (dlg.userClearedDraftByRepo) delete dlg.userClearedDraftByRepo[repoId];
  try { dlg._hydrateAbortByRepo?.[repoId]?.abort?.(); } catch {}
  if (activeState.execDrawerOpen) {
    activeState.execDrawerOpen = false;
    activeActions.renderExecDrawer?.();
  }

  let fullSess = typeof sessionObjOrId === 'object' && sessionObjOrId ? sessionObjOrId : null;
  // 强制切换当前会话标识并先清空/骨架化旧正文，再拉取右侧权威内容
  const skeletonMeta = { ...(fullSess || { sessionId: sid }), sessionId: sid, _loading: true };
  activateSessionBucket(dlg, repoId, sid, {
    turns: [],
    meta: skeletonMeta,
  });
  const switchDialogueEpoch = Number(dlg.dialogueEpoch) || 0;
  dlg.sessionSwitching = true;
  if (activeActions.isCleanShellActive?.()) {
    if (typeof deps.onPresent === 'function') deps.onPresent();
    else presentSessionInActiveStage();
  }

  const alreadyHasLoadedTurns = Boolean(
    fullSess && !deps.forceFetch && (Array.isArray(fullSess.turns) || Array.isArray(fullSess.messages)),
  );
  if (!alreadyHasLoadedTurns && typeof activeApiJson === 'function') {
    const detail = await activeApiJson(
      `/api/studio/sessions/${encodeURIComponent(sid)}?repo=${encodeURIComponent(repoId)}`,
      { cache: 'no-store', ...(switchAbort ? { signal: switchAbort.signal } : {}) },
    ).catch(() => null);
    if (dlg._sessionSwitchSeq !== mySwitchSeq || switchAbort?.signal?.aborted || (Number(dlg.dialogueEpoch) || 0) !== switchDialogueEpoch) {
      return { switched: false, stale: true, sessionId: sid };
    }
    const fetched = detail?.session || (detail && detail.ok !== false ? detail : null);
    if (fetched && typeof fetched === 'object' && !Array.isArray(fetched)) {
      fullSess = fullSess ? { ...fullSess, ...fetched } : fetched;
    }
  }
  if (dlg._sessionSwitchSeq !== mySwitchSeq || (Number(dlg.dialogueEpoch) || 0) !== switchDialogueEpoch) {
    return { switched: false, stale: true, sessionId: sid };
  }

  const nextMeta = { ...(fullSess || { sessionId: sid }), sessionId: sid, _loading: false };
  const hydratedTurns = fullSess ? hydrateSessionTurnsFromPayload(fullSess) : [];
  dlg.sessionSwitching = false;
  activateSessionBucket(dlg, repoId, sid, {
    turns: hydratedTurns,
    meta: nextMeta,
  });
  if (fullSess) backfillColdReviewMetaFromSession(dlg, repoId, fullSess);
  if (activeActions.isCleanShellActive?.()) {
    if (typeof deps.onPresent === 'function') deps.onPresent();
    else presentSessionInActiveStage();
  }
  return { switched: true, stale: false, sessionId: sid, turns: hydratedTurns };
}

export function isCompletedHistoricalSession(sess) {
  if (!sess || typeof sess !== 'object') return false;
  const st = String(sess.status || sess.runStatus || '').toLowerCase();
  if (['running', 'queued', 'pending', 'pending_confirm', 'waiting_confirm', 'failed', 'error'].includes(st)) return false;
  const turns = Array.isArray(sess.turns) ? sess.turns : [];
  if (turns.some(t => t && (t.isStreaming || t.status === 'running' || t.stopReason === 'running'))) return false;
  if (st === 'completed' || st === 'done' || st === 'succeeded') return true;
  if (sess.hasCompletedAssistantTurn === true) return true;
  if (turns.length > 0 && turns.some(t => t && t.role === 'assistant' && !t.isStreaming)) return true;
  const messages = Array.isArray(sess.messages) ? sess.messages : [];
  return messages.some(m => m && m.role === 'assistant' && !m.isStreaming);
}

export function findCompletedAnchorSessions(sessions, anchorUid) {
  const uid = String(anchorUid || '').trim();
  if (!uid || !Array.isArray(sessions)) return [];
  return sessions.filter(s => s && String(s.anchor?.uid || '').trim() === uid && isCompletedHistoricalSession(s));
}

function writeSessionBucketDraftOnly(dlg, repoId, sessionId, text) {
  const bucket = ensureSessionBucket(dlg, repoId, sessionId);
  bucket.draftText = String(text ?? '');
  return bucket;
}

export async function openAnchorCollaborationSession(spec = {}) {
  const repoId = spec.repoId || state.repoId;
  if (!repoId) return;
  const nav = state.navState;
  if (nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague' || nav?.consumerLockMode === 'locked_consumer') {
    showStudioToast(t('dialogue.colleague_readonly_view_author_agent_collab_session'), { tone: 'warn' });
    return;
  }
  const dlg = ensureCleanShellState(state).dialogue;
  dlg.activeToolDrawer = null;
  dlg.hydrateReqSeq = (Number(dlg.hydrateReqSeq) || 0) + 1;
  try { dlg._hydrateAbortByRepo?.[repoId]?.abort?.(); } catch {}
  if (state.execDrawerOpen) {
    state.execDrawerOpen = false;
    appActions.renderExecDrawer?.();
  }
  const isolatedToken = typeof spec.isolatedToken === 'string' && spec.isolatedToken.trim()
    ? spec.isolatedToken.trim()
    : null;
  const forceNewSession = Boolean(spec.forceNew || isolatedToken);
  const anchor = isolatedToken ? null : (spec.anchor || null);
  const anchorUid = isolatedToken ? null : (anchor?.uid || spec.anchorUid || null);
  const existingList = (anchorUid && !forceNewSession)
    ? await loadStudioSessionsForRepo(repoId, { force: false })
    : [];
  if (anchorUid && !forceNewSession && !spec.skipAnchorChoice) {
    const completedHistory = findCompletedAnchorSessions(existingList, anchorUid);
    if (completedHistory.length > 0) {
      dlg.anchorWaveChoice = {
        repoId,
        anchorUid,
        anchor,
        sessions: completedHistory,
        selectedSessionId: completedHistory[0]?.sessionId || null,
        spec: {
          ...spec,
          anchor,
          anchorUid,
          repoId,
          toolProfile: spec.toolProfile || 'code_and_test',
          dispatchTier: spec.dispatchTier || 'exec',
          autoSend: false,
        },
      };
      if (appActions.isCleanShellActive?.()) {
        if (typeof appActions.renderCleanShell === 'function') appActions.renderCleanShell();
        else appActions.renderActiveTab?.();
      }
      return { pendingChoice: true, anchorUid, sessions: completedHistory };
    }
  }
  // 若已存在同锚点会话且未强制新建，则优先复用该会话以便续聊（物理隔离会话强制全新无状态）
  let matchedSession = null;
  if (anchorUid && !forceNewSession) {
    if (spec.resumeSessionId) {
      matchedSession = existingList.find(s => s?.sessionId === spec.resumeSessionId) || null;
    }
    if (!matchedSession) matchedSession = existingList.find(s => s?.anchor?.uid === anchorUid && isCompletedHistoricalSession(s)) || null;
    if (!matchedSession) matchedSession = existingList.find(s => s?.anchor?.uid === anchorUid) || null;
  }
  dlg.anchorWaveChoice = null;

  const explicitToolProfile = isolatedToken
    ? 'readonly'
    : (spec.toolProfile === 'code_and_test' || spec.toolProfile === 'doc_edit'
      ? spec.toolProfile
      : null);

  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  const targetSid = matchedSession?.sessionId || null;
  dlg.userClearedDraftByRepo = dlg.userClearedDraftByRepo || {};
  dlg.pendingIsolatedTokenByRepo = dlg.pendingIsolatedTokenByRepo || {};
  if (isolatedToken) dlg.pendingIsolatedTokenByRepo[repoId] = isolatedToken;
  else delete dlg.pendingIsolatedTokenByRepo[repoId];
  if (targetSid) {
    delete dlg.userClearedDraftByRepo[repoId];
    let hydratedSession = matchedSession;
    const summaryHasNoTurns = !Array.isArray(hydratedSession?.turns) && !Array.isArray(hydratedSession?.messages);
    if (summaryHasNoTurns) {
      const detail = await apiJson(
        `/api/studio/sessions/${encodeURIComponent(targetSid)}?repo=${encodeURIComponent(repoId)}`,
        { cache: 'no-store' },
      ).catch(() => null);
      const fetched = detail?.session || (detail && detail.ok !== false ? detail : null);
      if (fetched && typeof fetched === 'object' && !Array.isArray(fetched)) {
        hydratedSession = { ...matchedSession, ...fetched };
      }
    }
    const nextMeta = {
      ...hydratedSession,
      ...(explicitToolProfile ? { toolProfile: explicitToolProfile } : {}),
    };
    activateSessionBucket(dlg, repoId, targetSid, {
      turns: hydrateSessionTurnsFromPayload(hydratedSession),
      meta: nextMeta,
    });
  } else {
    dlg.userClearedDraftByRepo[repoId] = true;
    const nextMeta = {
      sessionId: null,
      title: spec.title || anchor?.title || t('dialogue.create_collab_session'),
      anchor,
      role: isolatedToken ? 'review' : (spec.role || (spec.dispatchTier === 'exec' ? 'revise' : 'clarify')),
      hostId: spec.hostId || state.env?.preferredHostId || 'auto',
      ...(explicitToolProfile ? { toolProfile: explicitToolProfile } : {}),
      ...(isolatedToken ? { isolatedToken, isolatedMode: spec.isolatedMode || null } : {}),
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
    dispatchTier: isolatedToken ? 'think' : (spec.dispatchTier || 'think'),
    toolProfile: explicitToolProfile,
    role: isolatedToken ? 'review' : (spec.role || (spec.dispatchTier === 'exec' ? 'revise' : 'clarify')),
    hostId: spec.hostId || null,
    title: spec.title || anchor?.title || '',
    prompt: String(spec.prompt || ''),
    reviewTargets: isolatedToken ? [] : (Array.isArray(spec.reviewTargets) ? spec.reviewTargets : []),
    ...(isolatedToken ? { isolatedToken, isolatedMode: spec.isolatedMode || null } : {}),
    autoSend: Boolean(spec.autoSend && spec.prompt),
  };
  if (spec.prompt && !spec.autoSend) {
    writeSessionBucketDraftOnly(dlg, repoId, targetSid, String(spec.prompt));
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
