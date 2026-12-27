// @requirement REQ-STUDIO-034
// @design design-studio-ui-architecture
// 共享权限中断卡片与 authorize-continue 续跑原语（供主对话流与右栏协作栏复用）。

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { createResilientEventSource } from '../tri-shell-state.mjs';
import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { bumpDialogueEpoch, ensureSessionBucket, getDialogueEpoch, routeStreamPayloadToBucket } from './dialogue-mod-composer-keys.mjs';
import { extractInlineArtifactDraftFromText } from './dialogue-mod-draft-card.mjs';

export function pushPermissionDenial(turn, data) {
  if (!turn || !data) return;
  if (!Array.isArray(turn.permissionDenials)) turn.permissionDenials = [];
  if (data.toolName || data.name || data.sanitizedTarget || data.target) {
    turn.permissionDenials.push({
      toolName: String(data.toolName || data.name || 'restricted_tool'),
      sanitizedTarget: String(data.sanitizedTarget || data.target || 'workspace'),
      reason: String(data.reason || 'permission_denied'),
    });
  }
}

export function consumePermissionDeniedEvent(turn, ev) {
  if (!turn) return;
  turn.stopReason = 'permission_denied';
  let data = {};
  try { data = JSON.parse(ev?.data || '{}'); } catch {}
  pushPermissionDenial(turn, data);
}

export function continuePermissionRailStream({
  dlg,
  curRepoId,
  cont,
  continueProfile,
  originTurn,
  opts = null,
  getRenderers = () => [],
  rerender = () => {},
  onSessionsRefresh = null,
}) {
  const sid = cont?.sessionId || originTurn.serverSessionId || dlg.activeSessionId || curRepoId;
  const bucket = ensureSessionBucket(dlg, curRepoId, sid);
  const mySeq = (bucket.streamSeq = (Number(bucket.streamSeq) || 0) + 1);
  const continueEpoch = bumpDialogueEpoch(dlg, 'continue_stream');
  const nowMs = Date.now();
  const contTurn = {
    id: `a-auth-${nowMs}`,
    role: 'assistant',
    thought: t('dialogue.user_continue_row_controlled'),
    thoughtIsPlaceholder: false,
    startedAt: nowMs,
    thoughtSeconds: '0.3',
    text: '',
    toolProfile: continueProfile,
    runId: cont?.runId || null,
    isStreaming: true,
    serverSessionId: sid,
    hostId: cont?.hostId || originTurn.hostId,
    dispatchTier: 'exec',
  };
  bucket.turns.push(contTurn);
  bucket.streamingActive = true;
  dlg.streamingActive = true;
  if (cont?.streamUrl && typeof EventSource !== 'undefined') {
    const runId = cont.runId || null;
    const route = applyFn => routeStreamPayloadToBucket(dlg, { repoId: curRepoId, sessionId: sid, runId, streamSeq: mySeq, dialogueEpoch: continueEpoch, applyFn });
    const syncThought = isActive => {
      if (!isActive || typeof document === 'undefined') return;
      const thEl = document.querySelector?.(`[data-clean-thought-body="${contTurn.id}"]`);
      if (thEl) thEl.textContent = contTurn.thought;
    };
    const es = createResilientEventSource(cont.streamUrl, {
      events: {
        thought_delta(ev) {
          route((_b, { isActiveSession }) => {
            try {
              const d = JSON.parse(ev.data || '{}');
              const piece = String(d.delta ?? d.deltaText ?? '');
              if (piece) {
                contTurn.thought = contTurn.thoughtIsPlaceholder ? piece : `${contTurn.thought}${piece}`;
                contTurn.thoughtIsPlaceholder = false;
              }
              syncThought(isActiveSession);
            } catch {}
          });
        },
        message_delta(ev) {
          route((_b, { isActiveSession }) => {
            try {
              const d = JSON.parse(ev.data || '{}');
              const piece = String(d.delta ?? d.deltaText ?? '');
              if (!piece) return;
              contTurn.text = `${contTurn.text}${piece}`;
              if (isActiveSession) {
                for (const map of getRenderers()) map.get(contTurn.id)?.update(contTurn.text, { isFinal: false });
              }
            } catch {}
          });
        },
        permission_denied(ev) {
          route(() => consumePermissionDeniedEvent(contTurn, ev));
        },
        turn_complete(ev) {
          const res = route(b => {
            try {
              const d = JSON.parse(ev.data || '{}');
              if (d.txnId) contTurn.txnId = d.txnId;
              if (Array.isArray(d.changes)) contTurn.changes = d.changes;
              if (d.stopReason) contTurn.stopReason = d.stopReason;
              if (d.artifactDraft) contTurn.artifactDraft = d.artifactDraft;
              if (Array.isArray(d.permissionDenials)) contTurn.permissionDenials = d.permissionDenials;
              if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                const cur = String(contTurn.text || '').trim();
                const nxt = d.assistantText.trim();
                if (!cur || (nxt.startsWith(cur) && nxt.length > cur.length)) contTurn.text = nxt;
              }
            } catch {}
            if (!contTurn.artifactDraft && contTurn.text) contTurn.artifactDraft = extractInlineArtifactDraftFromText(contTurn.text, { snap: opts?.snap });
            if (!String(contTurn.text || '').trim() && !contTurn.aborted) contTurn.text = t('dialogue.round_dialogue_completed_continue');
            if (b.eventSource === es) b.eventSource = null;
            b.streamingActive = false;
            b.activeRunId = null;
            contTurn.isStreaming = false;
            if (sid && dlg.streamingBySessionId) dlg.streamingBySessionId[sid] = false;
          });
          if (!res.routed) return;
          onSessionsRefresh?.(curRepoId);
          if (res.isActiveSession) rerender();
        },
      },
      onExhausted() {
        route((b, { isActiveSession }) => {
          if (b.eventSource === es) b.eventSource = null;
          b.streamingActive = false;
          b.activeRunId = null;
          contTurn.isStreaming = false;
          if (!contTurn.text) contTurn.text = t('dialogue.connect_reconnect_restore_retained');
          if (isActiveSession) rerender();
        });
      },
    });
    bucket.eventSource = es;
    rerender();
    return;
  }
  bucket.streamingActive = false;
  dlg.streamingActive = false;
  contTurn.isStreaming = false;
  contTurn.text = cont?.reply || cont?.message || t('dialogue.round_dialogue_completed_continue');
  onSessionsRefresh?.(curRepoId);
  rerender();
}

export function resolveContinueToolProfile({ originalToolProfile = '', reviewGateBlocked = false } = {}) {
  if (reviewGateBlocked) return 'doc_edit';
  const orig = String(originalToolProfile || '').trim().toLowerCase();
  if (orig === 'doc_edit' || orig === 'code_and_test') return orig;
  return 'code_and_test';
}

export function isPermissionInterruptedTurn(turn) {
  if (!turn || turn.role !== 'assistant' || turn.isStreaming) return false;
  return turn.stopReason === 'permission_denied'
    || (Array.isArray(turn.permissionDenials) && turn.permissionDenials.length > 0);
}

export function buildAuthorizeContinuePayload({
  turn,
  dlg,
  curRepoId,
  continueProfile,
  activeHostId = 'auto',
  activeMeta = {},
}) {
  return {
    repo: curRepoId,
    sessionId: turn.serverSessionId || dlg?.activeSessionId || curRepoId,
    parentTxnId: turn.txnId || undefined,
    turnId: turn.runId || turn.turnId,
    toolProfile: continueProfile,
    anchor: activeMeta?.anchor,
    hostId: turn.hostId || activeHostId || 'auto',
  };
}

export function renderPermissionInterruptedCard(doc, {
  state,
  turn,
  dlg,
  curRepoId,
  writable = true,
  apiPost,
  onToast,
  activeHostId = 'auto',
  reviewGateBlocked = null,
  rerender = null,
  onContinued = null,
} = {}) {
  if (!isPermissionInterruptedTurn(turn)) return null;
  const { mk, testBtn } = createDom(doc);
  const authCard = mk('div', null, 'st-notice-banner is-warn st-session-auth-card');
  authCard.setAttribute('data-testid', 'session-permission-denied-card');
  const deniedList = Array.isArray(turn.permissionDenials) && turn.permissionDenials.length > 0
    ? formatList(turn.permissionDenials.map(d => String(d?.toolName || t('dialogue.stream_restricted_tool'))).filter(Boolean))
    : '';
  const blocked = typeof reviewGateBlocked === 'boolean'
    ? reviewGateBlocked
    : Boolean(computeActiveReviewGateState(state, state?.snap || null, curRepoId).blocked);
  const activeMeta = dlg?.activeSessionMetaByRepo?.[curRepoId] || {};
  const origToolProfile = String(turn.toolProfile || '').trim().toLowerCase();
  const continueProfile = resolveContinueToolProfile({ originalToolProfile: origToolProfile, reviewGateBlocked: blocked });
  const isNoopContinue = Boolean(origToolProfile) && continueProfile === origToolProfile;
  authCard.setAttribute('data-orig-tool-profile', origToolProfile);
  authCard.setAttribute('data-continue-tool-profile', continueProfile);
  const messageText = origToolProfile === 'doc_edit'
    ? (deniedList ? t('dialogue.stream_permission_denied_doc_edit_with_list', { denied: deniedList }) : t('dialogue.stream_permission_denied_doc_edit'))
    : (origToolProfile === 'readonly'
      ? (deniedList ? t('dialogue.stream_permission_denied_with_list', { denied: deniedList }) : t('dialogue.stream_permission_denied'))
      : (deniedList ? t('dialogue.stream_permission_denied_exec_with_list', { denied: deniedList }) : t('dialogue.stream_permission_denied_exec')));
  const authBtnLabel = (blocked && continueProfile === 'doc_edit' && origToolProfile !== 'doc_edit')
    ? t('dialogue.doc_revision')
    : t('dialogue.text_ui_1910');
  const noopHintText = blocked
    ? t('dialogue.stream_permission_noop_review_gate_hint')
    : t('dialogue.stream_permission_noop_same_profile_hint');
  const authBtn = testBtn(authBtnLabel, 'session-authorize-continue-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
    if (isNoopContinue || typeof apiPost !== 'function' || !writable || dlg?.streamingActive) return;
    const payload = buildAuthorizeContinuePayload({
      turn,
      dlg,
      curRepoId,
      continueProfile,
      activeHostId,
      activeMeta,
    });
    dlg.streamingActive = true;
    rerender?.();
    try {
      const cont = await apiPost('/api/studio/sessions/authorize-continue', payload);
      turn.stopReason = 'authorized_continued';
      if (typeof onContinued === 'function') {
        await onContinued(cont || {}, { continueProfile, turn, payload });
      } else {
        dlg.streamingActive = false;
        rerender?.();
      }
    } catch (err) {
      dlg.streamingActive = false;
      onToast?.(resolveServerMessage(err, 'dialogue.failed_ui_1917'), { tone: 'warn' });
      rerender?.();
    }
  }, isNoopContinue || !writable || Boolean(dlg?.streamingActive));
  authBtn.setAttribute('data-dispatch', 'exec');
  if (isNoopContinue) {
    authBtn.setAttribute('data-noop-continue', '1');
    authBtn.title = noopHintText;
  } else {
    authBtn.title = blocked ? messageText : t('dialogue.text_ui_1910');
  }
  authCard.append(mk('span', messageText));
  if (isNoopContinue) {
    const hintEl = mk('span', noopHintText, 'st-muted-xs');
    hintEl.setAttribute('data-testid', 'session-permission-noop-hint');
    authCard.append(hintEl, authBtn);
  } else {
    authCard.append(authBtn);
  }
  return authCard;
}
