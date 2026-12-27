// @requirement REQ-STUDIO-045
// @spec SPEC-STUDIO-20261227-2
// 权限续跑对话流挂载与 dialogueEpoch 世代守卫。

import { t } from '../../i18n.mjs';
import { createResilientEventSource } from '../tri-shell-state.mjs';
import { extractInlineArtifactDraftFromText } from './dialogue-mod-draft-card.mjs';
import { resolveEmptyTurnFallback } from './state-tree-session-packs.mjs';
import { bumpDialogueEpoch, getDialogueEpoch } from './dialogue-mod-composer-keys.mjs';

export function startContinuedDialogueStream({
  cont,
  continueProfile,
  turn,
  dlg,
  turns,
  host,
  opts,
  onToast,
  clearStreamTicker,
  startStreamTicker,
  rerenderDialogue,
}) {
  if (cont?.streamUrl && typeof EventSource !== 'undefined') {
    const authEpoch = bumpDialogueEpoch(dlg, 'continue_stream');
    const authStreamSeq = (dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1);
    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
    const contNowMs = Date.now();
    const contTurn = {
      id: `a-auth-${contNowMs}`,
      role: 'assistant',
      thought: t('dialogue.user_continue_row_controlled'),
      startedAt: contNowMs,
      thoughtSeconds: '0.3',
      text: '',
      toolProfile: continueProfile,
      runId: cont.runId || null,
      isStreaming: true,
      serverSessionId: cont.sessionId || dlg.activeSessionId,
      hostId: cont.hostId || turn.hostId,
    };
    turns.push(contTurn);
    startStreamTicker(contTurn, authStreamSeq);
    rerenderDialogue();
    dlg.lastStreamActivityAt = Date.now();
    const es = createResilientEventSource(cont.streamUrl, {
      events: {
        thought_delta(ev) {
          if (dlg.streamSeq !== authStreamSeq || getDialogueEpoch(dlg) !== authEpoch) return;
          dlg.lastStreamActivityAt = Date.now();
          try {
            const d = JSON.parse(ev.data || '{}');
            contTurn.thought = `${contTurn.thought}${d.delta || ''}`;
            const thEl = host.querySelector?.(`[data-clean-thought-body="${contTurn.id}"]`);
            if (thEl) thEl.textContent = contTurn.thought;
          } catch {}
        },
        message_delta(ev) {
          if (dlg.streamSeq !== authStreamSeq || getDialogueEpoch(dlg) !== authEpoch) return;
          dlg.lastStreamActivityAt = Date.now();
          try {
            const d = JSON.parse(ev.data || '{}');
            contTurn.text = `${contTurn.text}${d.delta || ''}`;
            dlg.turnRenderers.get(contTurn.id)?.update(contTurn.text, { isFinal: false });
          } catch {}
        },
        turn_complete(ev) {
          if (dlg.streamSeq !== authStreamSeq || getDialogueEpoch(dlg) !== authEpoch) return;
          dlg.lastStreamActivityAt = Date.now();
          try {
            const d = JSON.parse(ev.data || '{}');
            if (d.txnId) contTurn.txnId = d.txnId;
            if (Array.isArray(d.changes)) contTurn.changes = d.changes;
            if (d.usage) contTurn.usage = d.usage;
            if (d.stopReason) contTurn.stopReason = d.stopReason;
            if (d.artifactDraft) contTurn.artifactDraft = d.artifactDraft;
            if (Array.isArray(d.permissionDenials)) contTurn.permissionDenials = d.permissionDenials;
            if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
              const curTxt = String(contTurn.text || '').trim();
              const nextTxt = d.assistantText.trim();
              if (!curTxt || (nextTxt.startsWith(curTxt) && nextTxt.length > curTxt.length)) {
                contTurn.text = nextTxt;
              }
            }
          } catch {}
          if (!String(contTurn.text || '').trim()) {
            const fallbackText = resolveEmptyTurnFallback(contTurn);
            if (fallbackText) contTurn.text = fallbackText;
          }
          if (!contTurn.artifactDraft && contTurn.text) {
            const parsedDraft = extractInlineArtifactDraftFromText(contTurn.text, { snap: opts?.snap });
            if (parsedDraft) contTurn.artifactDraft = parsedDraft;
          }
          if (dlg.eventSource === es) dlg.eventSource = null;
          clearStreamTicker();
          if (contTurn.startedAt) {
            contTurn.thoughtSeconds = Math.max(0.3, (Date.now() - contTurn.startedAt) / 1000).toFixed(1);
          }
          dlg.streamingActive = false;
          contTurn.isStreaming = false;
          opts.onSessionsChanged?.();
          rerenderDialogue();
        },
      },
      onReconnecting({ attempt, maxRetries }) {
        if (dlg.streamSeq !== authStreamSeq || getDialogueEpoch(dlg) !== authEpoch) return;
        onToast?.(t('dialogue.connect_interrupt_in_progress_auto_attempt_maxretries_ui_1912', { attempt: attempt, max_retries: maxRetries }), { tone: 'zinc', durationMs: 2200 });
      },
      onReconnected() {
        if (dlg.streamSeq !== authStreamSeq || getDialogueEpoch(dlg) !== authEpoch) return;
        onToast?.(t('dialogue.connect_restored'), { tone: 'emerald', durationMs: 2000 });
      },
      onExhausted() {
        if (dlg.streamSeq !== authStreamSeq || getDialogueEpoch(dlg) !== authEpoch) return;
        if (dlg.eventSource === es) dlg.eventSource = null;
        clearStreamTicker();
        if (contTurn.startedAt) {
          contTurn.thoughtSeconds = Math.max(0.3, (Date.now() - contTurn.startedAt) / 1000).toFixed(1);
        }
        dlg.streamingActive = false;
        contTurn.isStreaming = false;
        if (!contTurn.text) contTurn.text = t('dialogue.reconnect_restore_retained_status');
        onToast?.(t('dialogue.connect_interrupt_auto_retained'), { tone: 'warn' });
        rerenderDialogue();
      },
    });
    dlg.eventSource = es;
    return;
  }
  dlg.streamingActive = false;
  onToast?.(t('dialogue.complete'), { tone: 'emerald' });
  opts.onSessionsChanged?.();
  rerenderDialogue();
}
