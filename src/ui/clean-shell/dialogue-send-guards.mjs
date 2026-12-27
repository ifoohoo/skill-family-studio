// @requirement REQ-STUDIO-045
// @spec SPEC-STUDIO-20261227-2
// 对话发送竞态守卫：同会话旧流覆写、人工停止、旧世代回调 abort 授权与草稿桶保护。

import {
  bumpDialogueEpoch,
  clearSendingPendingWindow,
  consumeStreamOverwriteAuthorization,
  getDialogueEpoch,
  normalizeSessionSlotId,
  recordStreamOverwriteAuthorization,
} from './dialogue-mod-composer-keys.mjs';

export function prepareSameSessionStreamOverride({
  dlg,
  repoId,
  sessionId,
  bucket,
  apiPost = null,
  reason = 'same_session_send',
} = {}) {
  if (!dlg || !bucket || !bucket.streamingActive) return null;
  const cleanSession = String(sessionId ?? '').trim();
  if (!cleanSession) return null;
  const activeSlot = normalizeSessionSlotId(dlg.activeSessionByRepo?.[repoId] ?? dlg.activeSessionId);
  const targetSlot = normalizeSessionSlotId(cleanSession);
  if (activeSlot !== targetSlot) return null;
  const oldSeq = Number(bucket.streamSeq) || 0;
  const oldEpoch = getDialogueEpoch(dlg);
  const oldRunId = bucket.activeRunId || dlg.activeRunId || null;
  const oldEventSource = bucket.eventSource;
  try { bucket.streamMonitor?.dispose?.(); } catch {}
  if (oldEventSource) { try { oldEventSource.close(); } catch {} }
  bucket.eventSource = null;
  bucket.streamMonitor = null;
  if (dlg.eventSource === oldEventSource) dlg.eventSource = null;
  for (const turn of (Array.isArray(bucket.turns) ? bucket.turns : [])) {
    if (turn && turn.isStreaming) {
      turn.isStreaming = false;
      turn.aborted = true;
    }
  }
  bucket.streamingActive = false;
  bucket.activeRunId = null;
  dlg.streamingActive = false;
  dlg.activeRunId = null;
  if (oldRunId && typeof apiPost === 'function') {
    void apiPost('/api/studio/sessions/abort', {
      sessionId: cleanSession,
      runId: oldRunId,
      streamSeq: oldSeq,
      dialogueEpoch: oldEpoch,
    }).catch(() => null);
  } else {
    recordStreamOverwriteAuthorization(dlg, {
      repoId,
      sessionId: cleanSession,
      streamSeq: oldSeq,
      dialogueEpoch: oldEpoch,
      runId: null,
      reason,
    });
  }
  return { oldSeq, oldEpoch, oldRunId };
}

export function abortOverwrittenStreamIfAuthorized({
  dlg,
  repoId,
  sessionId,
  streamSeq,
  dialogueEpoch,
  started = null,
  fallbackSessionId = null,
  apiPost = null,
} = {}) {
  if (!dlg || typeof apiPost !== 'function') return null;
  const overwrite = consumeStreamOverwriteAuthorization(dlg, {
    repoId,
    sessionId,
    streamSeq,
    dialogueEpoch,
  });
  if (!overwrite || !started?.runId) return overwrite;
  const abortSid = overwrite.sessionId || started.sessionId || fallbackSessionId || sessionId || dlg.activeSessionId;
  if (!abortSid) return overwrite;
  void apiPost('/api/studio/sessions/abort', {
    sessionId: abortSid,
    runId: started.runId,
    streamSeq,
    dialogueEpoch,
  }).catch(() => null);
  return overwrite;
}

export function stopActiveDialogueStream({
  dlg,
  repoId,
  sessionId,
  bucket,
  clearTicker = null,
  nowMs = Date.now(),
} = {}) {
  if (!dlg || !bucket) return { overwrittenStreamSeq: 0, overwrittenEpoch: 0, runIdToAbort: null };
  const overwrittenStreamSeq = Number(bucket.streamSeq) || 0;
  const overwrittenEpoch = getDialogueEpoch(dlg);
  const runIdToAbort = bucket.activeRunId || dlg.activeRunId || null;
  if (!runIdToAbort) {
    recordStreamOverwriteAuthorization(dlg, {
      repoId,
      sessionId,
      streamSeq: overwrittenStreamSeq,
      dialogueEpoch: overwrittenEpoch,
      runId: null,
      reason: 'manual_stop',
    });
  }
  bumpDialogueEpoch(dlg, 'manual_stop');
  bucket.streamSeq = overwrittenStreamSeq + 1;
  dlg.streamSeq = bucket.streamSeq;
  clearSendingPendingWindow(dlg);
  if (typeof clearTicker === 'function') {
    try { clearTicker(); } catch {}
  }
  try { bucket.streamMonitor?.dispose?.(); } catch {}
  if (bucket.eventSource) { try { bucket.eventSource.close(); } catch {} bucket.eventSource = null; }
  bucket.streamMonitor = null;
  if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
  bucket.streamingActive = false;
  bucket.activeRunId = null;
  dlg.streamingActive = false;
  dlg.activeRunId = null;
  const repoTurns = Array.isArray(bucket.turns) ? bucket.turns : [];
  for (const turn of repoTurns) {
    if (turn && turn.isStreaming) {
      if (turn.startedAt) {
        turn.thoughtSeconds = Math.max(0.3, (nowMs - turn.startedAt) / 1000).toFixed(1);
      }
      turn.isStreaming = false;
      turn.aborted = true;
    }
  }
  return { overwrittenStreamSeq, overwrittenEpoch, runIdToAbort };
}
