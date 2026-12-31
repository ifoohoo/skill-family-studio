// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// Stage 1 对话澄清作用域辅助与权威流式事件挂载器（零裸中文）。

import { t } from '../../i18n.mjs';
import { setRepoSlot } from './state-and-tree.mjs';
import { scrollDialogueStreamToBottom } from './dialogue-mod-runtime.mjs';
import { extractInlineArtifactDraftFromText } from './dialogue-mod-draft-card.mjs';
import { applyAuthoritativeTurnSnapshot, isAssistantTurnMissingRealText, resolveEmptyTurnFallback } from './state-tree-session-packs.mjs';
import {
  createAuthoritativeStreamMonitor,
  decideExecRecoveryAction,
} from './dialogue-send-controller.mjs';
import { getDialogueEpoch, routeStreamPayloadToBucket } from './dialogue-mod-composer-keys.mjs';

export function resolveClarifyScopeKey(dlg, curRepoId) {
  const sid = String(dlg?.activeSessionByRepo?.[curRepoId] ?? dlg?.activeSessionId ?? '').trim();
  if (sid) return `session:${sid}`;
  const a = dlg?.activeSessionMetaByRepo?.[curRepoId]?.anchor || null;
  const slice = String(a?.sliceId || a?.slice || a?.uid || '').trim();
  return slice ? `anchor:${slice}` : 'draft';
}

export function resolveClarifyDisplayState(dlg, curRepoId) {
  const scopeKey = resolveClarifyScopeKey(dlg, curRepoId);
  const sb = dlg?.clarifyStateBySession && typeof dlg.clarifyStateBySession === 'object' ? dlg.clarifyStateBySession : null;
  const db = dlg?.clarifyDraftBySession && typeof dlg.clarifyDraftBySession === 'object' ? dlg.clarifyDraftBySession : null;
  const prevScope = dlg?.clarifyScopeByRepo?.[curRepoId] || null;
  const sameScope = prevScope === scopeKey;
  const legacy = !prevScope || sameScope;
  const clarifyState = sameScope
    ? (dlg?.clarifyStateByRepo?.[curRepoId] || null)
    : (sb && Object.hasOwn(sb, scopeKey) ? (sb[scopeKey] || null) : (legacy ? (dlg?.clarifyStateByRepo?.[curRepoId] || null) : null));
  const clarifyDraft = sameScope
    ? (dlg?.clarifyDraftByRepo?.[curRepoId] || dlg?.clarifyTreeDraft || null)
    : (db && Object.hasOwn(db, scopeKey) ? (db[scopeKey] || null) : (legacy ? (dlg?.clarifyDraftByRepo?.[curRepoId] || dlg?.clarifyTreeDraft || null) : null));
  return { scopeKey, clarifyState, clarifyDraft };
}

export function syncActiveClarifyDisplay(dlg, curRepoId) {
  const existingLocks = {
    ...(dlg?.persistedLockedUserEditsByRepo?.[curRepoId] || {}),
    ...(dlg?.clarifyDraftByRepo?.[curRepoId]?.lockedUserEdits || {}),
    ...(dlg?.clarifyStateByRepo?.[curRepoId]?.state?.lockedUserEdits || {}),
  };
  const r = resolveClarifyDisplayState(dlg, curRepoId);
  dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
  dlg.clarifyDraftByRepo = dlg.clarifyDraftByRepo || {};
  dlg.clarifyStateBySession = dlg.clarifyStateBySession || {};
  dlg.clarifyDraftBySession = dlg.clarifyDraftBySession || {};
  dlg.clarifyScopeByRepo = dlg.clarifyScopeByRepo || {};
  const mergedLocks = {
    ...existingLocks,
    ...(r.clarifyDraft?.lockedUserEdits || {}),
    ...(r.clarifyState?.state?.lockedUserEdits || {}),
  };
  if (Object.keys(mergedLocks).length > 0) {
    dlg.persistedLockedUserEditsByRepo = dlg.persistedLockedUserEditsByRepo || {};
    dlg.persistedLockedUserEditsByRepo[curRepoId] = mergedLocks;
  }
  if (r.clarifyState) dlg.clarifyStateBySession[r.scopeKey] = r.clarifyState;
  dlg.clarifyDraftBySession[r.scopeKey] = r.clarifyDraft || null;
  dlg.clarifyStateByRepo[curRepoId] = r.clarifyState || null;
  dlg.clarifyDraftByRepo[curRepoId] = r.clarifyDraft || null;
  dlg.clarifyScopeByRepo[curRepoId] = r.scopeKey;
  return r;
}

export function persistActiveClarifyScope(dlg, curRepoId) {
  const scopeKey = dlg?.clarifyScopeByRepo?.[curRepoId] || resolveClarifyScopeKey(dlg, curRepoId);
  dlg.clarifyStateBySession = dlg.clarifyStateBySession || {};
  dlg.clarifyDraftBySession = dlg.clarifyDraftBySession || {};
  dlg.clarifyStateBySession[scopeKey] = dlg?.clarifyStateByRepo?.[curRepoId] || null;
  dlg.clarifyDraftBySession[scopeKey] = dlg?.clarifyDraftByRepo?.[curRepoId] || null;
  return scopeKey;
}

export function attachDialogueAuthoritativeStream({
  doc,
  host,
  streamEl,
  dlg,
  opts,
  curRepoId,
  targetSid,
  liveBucket,
  myStreamSeq,
  dialogueEpoch: streamDialogueEpoch = null,
  started,
  assistantTurn,
  safePrompt,
  sendExtra,
  activeMeta,
  clientTurnId,
  apiJson,
  clearStreamTicker,
  rerenderDialogue,
  isViewingBucket,
}) {
  if (liveBucket.eventSource) { try { liveBucket.eventSource.close(); } catch {} }
  const boundRunId = started.runId || null;
  const isStreamEpochCurrent = () => (
    (streamDialogueEpoch === null || streamDialogueEpoch === undefined || getDialogueEpoch(dlg) === Number(streamDialogueEpoch))
    && liveBucket.streamSeq === myStreamSeq
  );
  const routeEvent = applyFn => {
    if (!isStreamEpochCurrent()) return { routed: false, isActiveSession: false, staleEpoch: true };
    dlg.lastStreamActivityAt = Date.now();
    return routeStreamPayloadToBucket(dlg, {
      repoId: curRepoId,
      sessionId: targetSid,
      runId: boundRunId,
      streamSeq: myStreamSeq,
      dialogueEpoch: streamDialogueEpoch,
      applyFn,
    });
  };
  const syncThoughtDom = isActive => {
    if (!isActive) return;
    const thEl = host.querySelector?.(`[data-clean-thought-body="${assistantTurn.id}"]`);
    if (thEl) thEl.textContent = assistantTurn.thought;
    scrollDialogueStreamToBottom(host, streamEl, dlg, false);
  };
  const updateStreamTurn = isFinal => {
    dlg.turnRenderers.get(assistantTurn.id)?.update(assistantTurn.text, { isFinal });
    scrollDialogueStreamToBottom(host, streamEl, dlg, false);
  };
  const isColdReadSend = (sendExtra.role || activeMeta.role) === 'review'
    || Boolean(Array.isArray(sendExtra.coldReviewTargetPaths) && sendExtra.coldReviewTargetPaths.length > 0);
  const settleTerminalAuthoritative = async () => {
    if (!isStreamEpochCurrent()) return;
    if (typeof apiJson === 'function') {
      const sliceId = String(dlg.activeSessionMetaByRepo?.[curRepoId]?.anchor?.sliceId || dlg.activeSessionMetaByRepo?.[curRepoId]?.clarifySliceId || '').trim();
      const clarifyUrl = `/api/studio/clarify-state?repo=${encodeURIComponent(curRepoId)}${sliceId ? `&sliceId=${encodeURIComponent(sliceId)}` : ''}`;
      const [cRes, tRes] = await Promise.all([
        apiJson(clarifyUrl).catch(() => null),
        apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => null),
      ]);
      if (!isStreamEpochCurrent()) return;
      if (cRes?.ok !== false && cRes) {
        const scopeKey = targetSid ? `session:${targetSid}` : resolveClarifyScopeKey(dlg, curRepoId);
        dlg.clarifyStateBySession = dlg.clarifyStateBySession || {};
        dlg.clarifyDraftBySession = dlg.clarifyDraftBySession || {};
        dlg.clarifyStateBySession[scopeKey] = cRes;
        dlg.clarifyDraftBySession[scopeKey] = cRes.clarify || null;
        dlg.clarifyScopeByRepo = dlg.clarifyScopeByRepo || {};
        if (dlg.clarifyScopeByRepo[curRepoId] === scopeKey || resolveClarifyScopeKey(dlg, curRepoId) === scopeKey) {
          setRepoSlot(dlg.clarifyStateByRepo, curRepoId, cRes);
          if (cRes.clarify) setRepoSlot(dlg.clarifyDraftByRepo, curRepoId, cRes.clarify);
          setRepoSlot(dlg.clarifyScopeByRepo, curRepoId, scopeKey);
        }
      }
      if (tRes?.ok !== false && tRes) setRepoSlot(dlg.txnsByRepo, curRepoId, tRes);
    }
    if (!isStreamEpochCurrent()) return;
    if (dlg.connectionStatusByRepo) setRepoSlot(dlg.connectionStatusByRepo, curRepoId, null);
    opts.onSessionsChanged?.();
    await opts.onRefreshEnvAndRail?.();
    if (!isStreamEpochCurrent()) return;
    if (isViewingBucket(liveBucket)) {
      dlg._forceScrollBottomOnce = true;
      rerenderDialogue();
      scrollDialogueStreamToBottom(host, streamEl, dlg, true);
    }
  };
  const es = createAuthoritativeStreamMonitor({
    streamUrl: started.streamUrl,
    repoId: curRepoId,
    runId: boundRunId || '',
    sessionId: targetSid || '',
    isColdRead: isColdReadSend,
    apiJson,
    doc,
    events: {
      thought_delta(ev) {
        routeEvent((_b, { isActiveSession }) => {
          try {
            const d = JSON.parse(ev.data || '{}');
            const piece = String(d.delta ?? d.deltaText ?? '');
            if (piece) {
              assistantTurn.thought = assistantTurn.thoughtIsPlaceholder ? piece : `${assistantTurn.thought}${piece}`;
              assistantTurn.thoughtIsPlaceholder = false;
            }
            syncThoughtDom(isActiveSession);
          } catch {}
        });
      },
      message_delta(ev) {
        routeEvent((_b, { isActiveSession }) => {
          try {
            const d = JSON.parse(ev.data || '{}');
            const piece = String(d.delta ?? d.deltaText ?? '');
            if (piece) { assistantTurn.text = `${assistantTurn.text}${piece}`; if (isActiveSession) updateStreamTurn(false); }
          } catch {}
        });
      },
      message_reset(ev) {
        routeEvent((_b, { isActiveSession }) => {
          try {
            const d = JSON.parse(ev.data || '{}');
            if (typeof d.assistantText === 'string') {
              assistantTurn.text = d.assistantText;
              if (isActiveSession) updateStreamTurn(false);
            }
          } catch {}
        });
      },
      permission_denied(ev) {
        routeEvent(() => {
          assistantTurn.stopReason = 'permission_denied';
          try {
            const d = JSON.parse(ev.data || '{}');
            if (!Array.isArray(assistantTurn.permissionDenials)) assistantTurn.permissionDenials = [];
            if (d.toolName || d.name || d.sanitizedTarget || d.target) {
              assistantTurn.permissionDenials.push({
                toolName: String(d.toolName || d.name || 'restricted_tool'),
                sanitizedTarget: String(d.sanitizedTarget || d.target || 'workspace'),
                reason: String(d.reason || 'permission_denied'),
              });
            }
          } catch {}
        });
      },
      tool_call(ev) {
        routeEvent((_b, { isActiveSession }) => {
          try {
            const d = JSON.parse(ev.data || '{}');
            const toolName = String(d.toolName || d.name || 'tool');
            const target = String(d.sanitizedTarget || d.target || '').trim();
            const line = target ? t('dialogue.composer_tool_call_with_target', { tool: toolName, target: target }) : t('dialogue.composer_tool_call', { tool: toolName });
            if (assistantTurn.thoughtIsPlaceholder) { assistantTurn.thought = line; assistantTurn.thoughtIsPlaceholder = false; }
            else if (!String(assistantTurn.thought || '').includes(line)) assistantTurn.thought = `${assistantTurn.thought ? `${assistantTurn.thought}\n` : ''}${line}`;
            syncThoughtDom(isActiveSession);
          } catch {}
        });
      },
      tool_call_update(ev) {
        routeEvent((_b, { isActiveSession }) => {
          try {
            const d = JSON.parse(ev.data || '{}');
            const toolName = String(d.toolName || d.name || 'tool');
            const preview = String(d.outputPreview || '').trim();
            const line = preview ? t('dialogue.composer_tool_complete_with_preview', { tool: toolName, status: String(d.status || 'done'), preview: preview.slice(0, 120) }) : t('dialogue.composer_tool_complete', { tool: toolName, status: String(d.status || 'done') });
            if (assistantTurn.thoughtIsPlaceholder) { assistantTurn.thought = line; assistantTurn.thoughtIsPlaceholder = false; }
            else assistantTurn.thought = `${assistantTurn.thought ? `${assistantTurn.thought}\n` : ''}${line}`;
            syncThoughtDom(isActiveSession);
          } catch {}
        });
      },
      turn_complete(ev) {
        routeEvent((b, { isActiveSession }) => {
          try {
            const d = JSON.parse(ev.data || '{}');
            if (d.txnId) assistantTurn.txnId = d.txnId;
            if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
            if (Array.isArray(d.restoredDerivedFiles) && d.restoredDerivedFiles.length > 0) assistantTurn.restoredDerivedFiles = d.restoredDerivedFiles;
            if (Array.isArray(d.restoredOutOfScopeFiles) && d.restoredOutOfScopeFiles.length > 0) assistantTurn.restoredOutOfScopeFiles = d.restoredOutOfScopeFiles;
            if (d.outOfScopeWriteAlert) assistantTurn.outOfScopeWriteAlert = d.outOfScopeWriteAlert;
            if (d.usage) assistantTurn.usage = d.usage;
            if (d.stopReason) assistantTurn.stopReason = d.stopReason;
            if (d.hostId) assistantTurn.hostId = d.hostId;
            if (d.aborted) assistantTurn.aborted = true;
            if (d.artifactDraft) assistantTurn.artifactDraft = d.artifactDraft;
            if (Array.isArray(d.permissionDenials) && d.permissionDenials.length > 0) assistantTurn.permissionDenials = d.permissionDenials;
            if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
              const curTxt = String(assistantTurn.text || '').trim();
              const nextTxt = d.assistantText.trim();
              if (!curTxt || (nextTxt.startsWith(curTxt) && nextTxt.length > curTxt.length)) {
                assistantTurn.text = nextTxt;
                delete assistantTurn._isEmptyFallback;
              }
            }
          } catch {}
          if (!assistantTurn.artifactDraft && assistantTurn.text) {
            const parsedDraft = extractInlineArtifactDraftFromText(assistantTurn.text, { snap: opts?.snap });
            if (parsedDraft) assistantTurn.artifactDraft = parsedDraft;
          }
          if (!String(assistantTurn.text || '').trim()) {
            const fallbackText = resolveEmptyTurnFallback(assistantTurn);
            if (fallbackText) {
              assistantTurn.text = fallbackText;
              assistantTurn._isEmptyFallback = true;
            }
          }
          if (b.eventSource === es) b.eventSource = null;
          if (dlg.eventSource === es) dlg.eventSource = null;
          if (assistantTurn.startedAt) assistantTurn.thoughtSeconds = Math.max(0.3, (Date.now() - assistantTurn.startedAt) / 1000).toFixed(1);
          if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
          b.streamingActive = false;
          b.activeRunId = null;
          assistantTurn.isStreaming = false;
          if (isActiveSession) { clearStreamTicker(); updateStreamTurn(true); }
        });
      },
    },
    onStatusChange(connStatus) {
      if (!isStreamEpochCurrent()) return;
      if (dlg.connectionStatusByRepo) setRepoSlot(dlg.connectionStatusByRepo, curRepoId, connStatus);
      if (isViewingBucket(liveBucket) && connStatus?.degraded) rerenderDialogue();
    },
    onTranscriptGapFill(payload) {
      if (!isStreamEpochCurrent()) return;
      const snapTxt = String(payload?.snapshot?.assistantText || payload?.assistantText || '').trim();
      if (snapTxt && (isAssistantTurnMissingRealText(assistantTurn) || snapTxt.length > String(assistantTurn.text || '').length)) {
        assistantTurn.text = snapTxt;
        delete assistantTurn._isEmptyFallback;
        if (isViewingBucket(liveBucket)) updateStreamTurn(false);
      }
    },
    async onTransientError() {
      if ((sendExtra.dispatchTier || 'think') !== 'exec') return;
      if (!isStreamEpochCurrent()) return;
      const decision = await decideExecRecoveryAction({
        apiJson,
        repoId: curRepoId,
        runId: boundRunId || '',
        sessionId: targetSid || '',
        isColdRead: isColdReadSend,
        originalTurnId: clientTurnId,
        trigger: 'transient_error',
      });
      if (!isStreamEpochCurrent()) return;
      if (decision.downgradeToReadonly) {
        liveBucket.downgradedExec = {
          showRestoreCta: true,
          runId: boundRunId || '',
          sessionId: targetSid || '',
          turnId: clientTurnId,
          prompt: safePrompt,
          sendExtra,
        };
        if (isViewingBucket(liveBucket)) rerenderDialogue();
      }
    },
    async onTerminalRefresh(termPayload) {
      if (!isStreamEpochCurrent()) return;
      const res = routeEvent((b, { isActiveSession }) => {
        applyAuthoritativeTurnSnapshot(assistantTurn, termPayload?.snapshot || termPayload);
        if (b.eventSource === es) b.eventSource = null;
        if (dlg.eventSource === es) dlg.eventSource = null;
        if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
        b.streamingActive = false;
        b.activeRunId = null;
        assistantTurn.isStreaming = false;
        if (isActiveSession) { clearStreamTicker(); updateStreamTurn(true); }
      });
      if (!res.routed) return;
      await settleTerminalAuthoritative();
    },
  });
  es.start();
  liveBucket.streamMonitor = es;
  liveBucket.eventSource = es;
  if (isViewingBucket(liveBucket)) dlg.eventSource = es;
}
