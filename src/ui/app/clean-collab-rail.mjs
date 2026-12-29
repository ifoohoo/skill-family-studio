// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-029
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段②至⑤桌面端右侧常驻协作对话栏、窄屏底置追问条与 76% 上拉抽屉（零 innerHTML、双键强隔离）

import { t, resolveServerMessage } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { deriveStage2EmptyQuickPrompts } from '../clean-shell/requirements-mod-shell.mjs';
export { deriveStage2EmptyQuickPrompts };
import { hasValidSelectedRepo } from '../clean-shell/shared-dom.mjs';
import {
  beginSendingPendingWindow,
  bumpDialogueEpoch,
  clearSendingPendingWindow,
  ensureSessionBucket,
  getDialogueEpoch,
  getSessionDraftText,
  normalizeSessionSlotId,
  reconcileStartedSessionBucket,
  routeStreamPayloadToBucket,
  setSessionDraftText,
  shouldTriggerChatSendKeydown,
} from '../clean-shell/dialogue-mod-composer-keys.mjs';
import {
  abortOverwrittenStreamIfAuthorized,
  prepareSameSessionStreamOverride,
  stopActiveDialogueStream,
} from '../clean-shell/dialogue-send-guards.mjs';
import {
  isLeftSidebarExpandedForRail,
  resolveCollabRailAutoCollapse,
  observeCollabRailViewportHeight,
  readCollabRailWidth,
  readCollapsedPref,
  readCollabWidthPref,
  scheduleCollabRailViewportHeight,
  syncCollabRailViewportHeight,
} from './collab-rail-layout.mjs';
import {
  isSensitiveInterceptError,
  openSharedRedactionModal,
} from '../clean-shell/dialogue-clarify-eval-cards.mjs';
import { extractInlineArtifactDraftFromText } from '../clean-shell/dialogue-mod-draft-card.mjs';
import { consumePermissionDeniedEvent } from '../clean-shell/dialogue-mod-permission.mjs';
import { resolveBoundModelForTier } from '../clean-shell/dialogue-review-and-compact.mjs';
import { inspectClientChatSensitivity } from '../clean-shell/sensitivity-guard.mjs';
import { extractErrorCodeAndStatus } from '../clean-shell/state-and-tree.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import {
  createAuthoritativeStreamMonitor,
  decideExecRecoveryAction,
  generateClientTurnId,
  renderStreamConnectionStatusBar,
} from '../clean-shell/dialogue-send-controller.mjs';
import { apiJson, apiJsonWithSilentCsrf, showStudioToast } from './api-and-feedback.mjs';
import {
  COLLAB_STAGE_TABS,
  STAGE_ANCHOR_LABELS,
  STAGE_QUICK_PROMPTS,
  buildWaterfallStream,
  hydrateCollabRailSessionAndTxns,
  resolveCollabAnchorTitle,
  syncCollabRedactionModalOverlay,
} from './clean-collab-rail-stream.mjs';
import { appActions, el, state } from './state-and-dom.mjs';

const railRenderers = new Map();
const drawerRenderers = new Map();
function bindCollabRailResizeRerender() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  if (window.__studioCollabRailResizeBound) return;
  window.__studioCollabRailResizeBound = true;
  window.addEventListener('resize', () => {
    if (state.cleanTab === 'graph') renderCleanCollabRail();
  }, { passive: true });
}

export function toggleCollabRailCollapsed(forceCollapsed = null) {
  const next = typeof forceCollapsed === 'boolean' ? forceCollapsed : !readCollapsedPref();
  state.collabRailCollapsed = next;
  try { if (typeof localStorage !== 'undefined') localStorage.setItem('studio.collabRail.collapsed', next ? '1' : '0'); } catch {}
  renderCleanCollabRail();
}

export function openMobileChatDrawer() {
  state.mobileChatDrawerOpen = true;
  renderCleanCollabRail();
  if (typeof document !== 'undefined') {
    const focusFn = () => document.querySelector('[data-testid="mobile-chat-drawer-input"]')?.focus?.({ preventScroll: true });
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusFn); else focusFn();
  }
}

export function closeMobileChatDrawer() {
  state.mobileChatDrawerOpen = false;
  if (typeof document === 'undefined') return;
  const backdrop = document.getElementById('mobileChatDrawerBackdrop');
  const drawer = document.getElementById('mobileChatDrawer');
  if (backdrop) backdrop.hidden = true;
  if (drawer) drawer.replaceChildren();
  document.querySelector('[data-testid="mobile-chat-expand-btn"]')?.setAttribute('aria-expanded', 'false');
}

function syncDraftAcrossInputs(val, sourceEl = null) {
  if (typeof document === 'undefined') return;
  for (const tid of ['collab-rail-input', 'mobile-chat-dock-input', 'mobile-chat-drawer-input']) {
    const node = document.querySelector(`[data-testid="${tid}"]`);
    if (node && node !== sourceEl && node.value !== val) node.value = val;
  }
}

export async function sendCollabMessage(dlg, curRepoId, rawPrompt, sendExtra = {}, { fromOverride = false, originPrefill = null, apiPostOverride = null } = {}) {
  const prompt = String(rawPrompt ?? '').trim();
  if (!prompt || !state.writable || !curRepoId) return;
  const sidAtStart = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
  const startBucket = ensureSessionBucket(dlg, curRepoId, sidAtStart);
  if (startBucket.streamingActive) {
    const overridden = prepareSameSessionStreamOverride({
      dlg,
      repoId: curRepoId,
      sessionId: sidAtStart,
      bucket: startBucket,
      apiPost: apiJsonWithSilentCsrf,
    });
    if (!overridden) return;
  }

  const isIntranet = state.navState?.securityTier === 'intranet' || state.navState?.securityTier === 'intranet_private';
  if (!isIntranet && !sendExtra._confirmedMasked) {
    const sens = inspectClientChatSensitivity(prompt);
    if (sens.intercepted) {
      if (!fromOverride) setSessionDraftText(dlg, curRepoId, sidAtStart, prompt);
      if (originPrefill) dlg.pendingExecPrefill = { ...originPrefill };
      openSharedRedactionModal(dlg, {
        rawText: prompt,
        check: sens,
        sendExtra,
        curRepoId,
        fromOverride,
        originPrefill,
      });
      renderCleanCollabRail();
      return;
    }
  }
  dlg.redactionModal = null;

  const nowMs = Date.now();
  const sendEpoch = bumpDialogueEpoch(dlg, 'new_send');
  dlg.lastStreamActivityAt = nowMs;
  const pendingWindow = beginSendingPendingWindow(dlg, { repoId: curRepoId, sessionId: sidAtStart, epoch: sendEpoch, nowMs });
  const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || startBucket.meta || {};
  const cleanFirst = prompt.replace(/\s+/g, ' ').trim();
  const resolvedTitle = sendExtra.title || activeMeta.title || (cleanFirst.length > 14 ? `${cleanFirst.slice(0, 14)}…` : cleanFirst);
  const stageAnchor = sendExtra.anchor || activeMeta.anchor || { uid: `stage:${state.cleanTab || 'requirements'}`, title: STAGE_ANCHOR_LABELS[state.cleanTab] || t('dialogue.stage_collab') };
  const envData = state.env || state.envState || null;
  const tierSlot = (sendExtra.role || activeMeta.role) === 'review' ? 'review' : ((sendExtra.dispatchTier || 'think') === 'exec' ? 'exec' : 'explore');
  const boundSlot = resolveBoundModelForTier(state, tierSlot, envData?.preferredHostId || 'auto');
  const resolvedHost = sendExtra.hostId || boundSlot.hostId || envData?.preferredHostId || 'auto';
  const resolvedModel = sendExtra.modelId || activeMeta.modelId || boundSlot.modelId || undefined;

  const clientTurnId = String(sendExtra.turnId || generateClientTurnId('turn'));
  const retryOfTurnId = sendExtra.retryOf ? String(sendExtra.retryOf) : undefined;
  const userTurn = { id: `u-${nowMs}`, role: 'user', text: prompt, turnId: clientTurnId };
  const assistantToolProfile = sendExtra.toolProfile
    || ((sendExtra.dispatchTier || 'think') === 'exec' ? 'code_and_test' : 'readonly');
  const assistantTurn = { id: `a-${nowMs}`, role: 'assistant', thought: t('dialogue.in_progress_current_stage_context'), thoughtIsPlaceholder: true, startedAt: nowMs, thoughtSeconds: '0.3', text: '', userPrompt: prompt, turnId: clientTurnId, ...(retryOfTurnId ? { retryOf: retryOfTurnId } : {}), dispatchTier: sendExtra.dispatchTier || 'think', toolProfile: assistantToolProfile, runId: sendExtra.runId || null, isStreaming: true, hostId: resolvedHost };
  startBucket.turns.push(userTurn, assistantTurn);
  if (!fromOverride) { setSessionDraftText(dlg, curRepoId, sidAtStart, ''); syncDraftAcrossInputs(''); }
  if (startBucket.eventSource) { try { startBucket.eventSource.close(); } catch {} startBucket.eventSource = null; }
  const mySeq = (startBucket.streamSeq = (Number(startBucket.streamSeq) || 0) + 1);
  startBucket.dialogueEpoch = sendEpoch;
  startBucket.streamingActive = true;
  dlg.streamingActive = true;
  dlg.lastStreamActivityAt = Date.now();
  renderCleanCollabRail();

  const resolvedIsoToken = String(sendExtra.isolatedToken || activeMeta.isolatedToken || dlg.pendingIsolatedTokenByRepo?.[curRepoId] || '').trim() || null;
  let targetSid = sidAtStart;
  const postFn = typeof apiPostOverride === 'function' ? apiPostOverride : apiJsonWithSilentCsrf;
  try {
    const started = await postFn('/api/studio/sessions/send', {
      repo: curRepoId,
      sessionId: resolvedIsoToken ? undefined : (sidAtStart || undefined),
      turnId: clientTurnId,
      ...(retryOfTurnId ? { retryOf: retryOfTurnId } : {}),
      hostId: resolvedHost,
      ...(resolvedModel ? { modelId: resolvedModel } : {}),
      ...(resolvedIsoToken ? { isolatedToken: resolvedIsoToken } : {}),
      dispatchTier: resolvedIsoToken ? 'think' : (sendExtra.dispatchTier || 'think'),
      ...(resolvedIsoToken ? { toolProfile: 'readonly' } : (sendExtra.toolProfile ? { toolProfile: sendExtra.toolProfile } : {})),
      role: resolvedIsoToken ? 'review' : (sendExtra.role || activeMeta.role || undefined),
      anchor: resolvedIsoToken ? undefined : stageAnchor,
      title: resolvedTitle,
      reviewTargets: resolvedIsoToken ? undefined : (Array.isArray(sendExtra.reviewTargets) ? sendExtra.reviewTargets : undefined),
      streamSeq: mySeq,
      dialogueEpoch: sendEpoch,
      prompt,
      message: prompt,
    });
    if (getDialogueEpoch(dlg) !== sendEpoch) {
      clearSendingPendingWindow(dlg, pendingWindow);
      abortOverwrittenStreamIfAuthorized({
        dlg,
        repoId: curRepoId,
        sessionId: sidAtStart,
        streamSeq: mySeq,
        dialogueEpoch: sendEpoch,
        started,
        apiPost: apiJsonWithSilentCsrf,
      });
      return;
    }
    if (resolvedIsoToken && started?.sessionId && started?.runId) {
      dlg.isolatedRunBindingByToken = dlg.isolatedRunBindingByToken || {};
      dlg.isolatedRunBindingByToken[resolvedIsoToken] = { isolatedToken: resolvedIsoToken, sessionId: started.sessionId, runId: started.runId, repoId: curRepoId };
      if (dlg.pendingIsolatedTokenByRepo) delete dlg.pendingIsolatedTokenByRepo[curRepoId];
    }
    if (originPrefill) dlg.pendingExecPrefill = null;
    let liveBucket = startBucket;
    if (started?.sessionId) {
      targetSid = started.sessionId;
      liveBucket = reconcileStartedSessionBucket(dlg, curRepoId, sidAtStart, targetSid);
      assistantTurn.runId = started.runId || assistantTurn.runId || null;
      liveBucket.activeRunId = started.runId || null;
      liveBucket.meta = { ...activeMeta, sessionId: targetSid, hostId: started.hostId || resolvedHost, ...(started.modelId || resolvedModel ? { modelId: started.modelId || resolvedModel } : {}), anchor: stageAnchor, title: resolvedTitle };
      if ((dlg.activeSessionByRepo?.[curRepoId] ?? null) === targetSid) {
        dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
        dlg.activeSessionMetaByRepo[curRepoId] = liveBucket.meta;
      }
      dlg.streamingBySessionId = dlg.streamingBySessionId || {};
      dlg.streamingBySessionId[targetSid] = true;
    }
    if (liveBucket.streamSeq !== mySeq || !liveBucket.streamingActive) {
      assistantTurn.isStreaming = false;
      assistantTurn.aborted = true;
      clearSendingPendingWindow(dlg, pendingWindow);
      abortOverwrittenStreamIfAuthorized({
        dlg,
        repoId: curRepoId,
        sessionId: sidAtStart,
        streamSeq: mySeq,
        dialogueEpoch: sendEpoch,
        started,
        fallbackSessionId: targetSid,
        apiPost: apiJsonWithSilentCsrf,
      });
      renderCleanCollabRail();
      return;
    }
    assistantTurn.serverSessionId = targetSid;
    if (started?.hostId) assistantTurn.hostId = started.hostId;

    clearSendingPendingWindow(dlg, pendingWindow);
    if (started?.streamUrl && typeof EventSource !== 'undefined') {
      const runId = started.runId || null;
      const route = applyFn => routeStreamPayloadToBucket(dlg, { repoId: curRepoId, sessionId: targetSid, runId, streamSeq: mySeq, dialogueEpoch: sendEpoch, applyFn });
      const es = createAuthoritativeStreamMonitor({
        streamUrl: started.streamUrl,
        repoId: curRepoId,
        runId: runId || '',
        sessionId: targetSid || '',
        isColdRead: (sendExtra.role || activeMeta.role) === 'review',
        apiJson,
        doc: typeof document !== 'undefined' ? document : null,
        events: {
          thought_delta(ev) {
            route(() => {
              try {
                const piece = String((JSON.parse(ev.data || '{}')).delta ?? '');
                if (piece) { assistantTurn.thought = assistantTurn.thoughtIsPlaceholder ? piece : `${assistantTurn.thought}${piece}`; assistantTurn.thoughtIsPlaceholder = false; }
              } catch {}
            });
          },
          message_delta(ev) {
            route((_b, { isActiveSession }) => {
              try {
                const d = JSON.parse(ev.data || '{}');
                const piece = String(d.delta ?? d.deltaText ?? '');
                if (!piece) return;
                assistantTurn.text = `${assistantTurn.text}${piece}`;
                if (isActiveSession) {
                  railRenderers.get(assistantTurn.id)?.update(assistantTurn.text, { isFinal: false });
                  drawerRenderers.get(assistantTurn.id)?.update(assistantTurn.text, { isFinal: false });
                }
              } catch {}
            });
          },
          message_reset(ev) { route((_b, { isActiveSession }) => { try { const d = JSON.parse(ev.data || '{}'); if (typeof d.assistantText === 'string') { assistantTurn.text = d.assistantText; if (isActiveSession) { railRenderers.get(assistantTurn.id)?.update(assistantTurn.text, { isFinal: false }); drawerRenderers.get(assistantTurn.id)?.update(assistantTurn.text, { isFinal: false }); } } } catch {} }); },
          permission_denied(ev) {
            route(() => consumePermissionDeniedEvent(assistantTurn, ev));
          },
          turn_complete(ev) {
            route(b => {
              try {
                const d = JSON.parse(ev.data || '{}');
                if (d.txnId) assistantTurn.txnId = d.txnId;
                if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                if (Array.isArray(d.restoredDerivedFiles) && d.restoredDerivedFiles.length > 0) assistantTurn.restoredDerivedFiles = d.restoredDerivedFiles;
                if (Array.isArray(d.restoredOutOfScopeFiles) && d.restoredOutOfScopeFiles.length > 0) assistantTurn.restoredOutOfScopeFiles = d.restoredOutOfScopeFiles;
                if (d.outOfScopeWriteAlert) assistantTurn.outOfScopeWriteAlert = d.outOfScopeWriteAlert;
                if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                if (d.artifactDraft) assistantTurn.artifactDraft = d.artifactDraft;
                if (Array.isArray(d.permissionDenials)) assistantTurn.permissionDenials = d.permissionDenials;
                if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                  const cur = String(assistantTurn.text || '').trim();
                  const nxt = d.assistantText.trim();
                  if (!cur || (nxt.startsWith(cur) && nxt.length > cur.length)) assistantTurn.text = nxt;
                }
              } catch {}
              if (!assistantTurn.artifactDraft && assistantTurn.text) assistantTurn.artifactDraft = extractInlineArtifactDraftFromText(assistantTurn.text, { snap: state.snap });
              if (!String(assistantTurn.text || '').trim() && !assistantTurn.aborted) assistantTurn.text = t('dialogue.round_dialogue_completed_continue');
              if (b.eventSource === es) b.eventSource = null;
              b.streamingActive = false;
              b.activeRunId = null;
              assistantTurn.isStreaming = false;
              if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
            });
          },
        },
        onStatusChange(connStatus) {
          if (dlg.connectionStatusByRepo) dlg.connectionStatusByRepo[curRepoId] = connStatus;
          if (connStatus?.degraded) renderCleanCollabRail();
        },
        onTranscriptGapFill(payload) {
          const snapTxt = String(payload?.snapshot?.assistantText || '').trim();
          if (snapTxt && snapTxt.length > String(assistantTurn.text || '').length) {
            assistantTurn.text = snapTxt;
            renderCleanCollabRail();
          }
        },
        async onTransientError() {
          if ((sendExtra.dispatchTier || 'think') !== 'exec') return;
          const decision = await decideExecRecoveryAction({
            apiJson,
            repoId: curRepoId,
            runId: runId || '',
            sessionId: targetSid || '',
            originalTurnId: clientTurnId,
            trigger: 'transient_error',
          });
          if (decision.downgradeToReadonly) {
            liveBucket.downgradedExec = { showRestoreCta: true, runId: runId || '', sessionId: targetSid || '', turnId: clientTurnId, prompt, sendExtra };
            renderCleanCollabRail();
          }
        },
        async onTerminalRefresh() {
          const res = route(b => {
            if (b.eventSource === es) b.eventSource = null;
            b.streamingActive = false;
            b.activeRunId = null;
            assistantTurn.isStreaming = false;
            if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
          });
          if (!res.routed) return;
          if (dlg.connectionStatusByRepo) dlg.connectionStatusByRepo[curRepoId] = null;
          await appActions.loadStudioSessionsForRepo?.(curRepoId, { force: true });
          appActions.renderCleanShell?.();
          if (res.isActiveSession) renderCleanCollabRail();
        },
      });
      es.start();
      liveBucket.streamMonitor = es;
      liveBucket.eventSource = es;
      return;
    }
    liveBucket.streamingActive = false;
    dlg.streamingActive = false;
    assistantTurn.isStreaming = false;
    assistantTurn.text = started?.reply || started?.message || t('dialogue.text');
    void appActions.loadStudioSessionsForRepo?.(curRepoId, { force: true });
    renderCleanCollabRail();
  } catch (err) {
    clearSendingPendingWindow(dlg, pendingWindow);
    if (getDialogueEpoch(dlg) !== sendEpoch) return;
    const { status, code } = extractErrorCodeAndStatus(err);
    startBucket.streamingActive = false;
    dlg.streamingActive = false;
    assistantTurn.isStreaming = false;
    const dropPendingTurns = () => {
      const uIdx = startBucket.turns.indexOf(userTurn); if (uIdx >= 0) startBucket.turns.splice(uIdx, 1);
      const aIdx = startBucket.turns.indexOf(assistantTurn); if (aIdx >= 0) startBucket.turns.splice(aIdx, 1);
    };
    if (originPrefill) dlg.pendingExecPrefill = { ...originPrefill };
    if (isSensitiveInterceptError(status, code, err?.payload)) {
      dropPendingTurns();
      if (!fromOverride) setSessionDraftText(dlg, curRepoId, sidAtStart, prompt);
      const clientCheck = inspectClientChatSensitivity(prompt);
      openSharedRedactionModal(dlg, {
        rawText: prompt,
        check: clientCheck,
        sendExtra,
        curRepoId,
        fromOverride,
        errPayload: err?.payload,
        originPrefill,
      });
      renderCleanCollabRail();
      return;
    }
    if (status === 409 && code === 'CONCURRENT_EXEC_BUSY') {
      dropPendingTurns();
    } else {
      assistantTurn.failed = true;
      assistantTurn.text = t('dialogue.collab_rail_send_failed_keep_draft', { message: resolveServerMessage(err, 'dialogue.collab_rail_engine_status_fallback') });
    }
    if (!fromOverride) setSessionDraftText(dlg, curRepoId, sidAtStart, prompt);
    showStudioToast(resolveServerMessage(err, 'dialogue.send_collab_message_failed'), { tone: 'warn' });
    renderCleanCollabRail();
  }
}

function buildComposerFooter(dlg, curRepoId, activeSid, activeBucket, { inputTestId, sendBtnTestId }) {
  const footer = el('div', null, 'st-collab-rail-footer');
  const activePrefill = (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) ? dlg.pendingExecPrefill : null;

  const connBar = renderStreamConnectionStatusBar(document, {
    status: dlg.connectionStatusByRepo?.[curRepoId] || null,
    downgradedExec: activeBucket.downgradedExec || null,
    onManualReconnect: () => activeBucket.streamMonitor?.manualReconnect?.(),
    onRestoreExec: async () => {
      const dg = activeBucket.downgradedExec;
      if (!dg) return;
      const decision = await decideExecRecoveryAction({
        apiJson,
        repoId: curRepoId,
        runId: dg.runId || '',
        sessionId: dg.sessionId || '',
        originalTurnId: dg.turnId || '',
        trigger: 'restore_button',
      });
      if (decision.action === 'reattach_stream') {
        activeBucket.downgradedExec = null;
        activeBucket.streamMonitor?.manualReconnect?.();
        renderCleanCollabRail();
        return;
      }
      if (decision.shouldRedispatch) {
        activeBucket.downgradedExec = null;
        await sendCollabMessage(dlg, curRepoId, dg.prompt, {
          ...(dg.sendExtra || {}),
          dispatchTier: 'exec',
          turnId: decision.turnId,
          ...(decision.retryOf ? { retryOf: decision.retryOf } : {}),
        }, { fromOverride: true });
        return;
      }
      showStudioToast(t('dialogue.stream_restore_keep_polling_hint'), { tone: 'warn' });
      renderCleanCollabRail();
    },
  });
  if (connBar) footer.append(connBar);
  const ta = el('textarea', null, 'st-collab-rail-input');
  ta.rows = 2;
  ta.placeholder = activePrefill ? t('dialogue.check_revision_row_revision_button_start') : t('dialogue.current_continue_shift_enter_row');
  ta.setAttribute('data-testid', inputTestId);
  ta.setAttribute('data-preserve-focus', inputTestId);
  ta.value = getSessionDraftText(dlg, curRepoId, activeSid);
  ta.addEventListener('input', () => { setSessionDraftText(dlg, curRepoId, activeSid, ta.value); syncDraftAcrossInputs(ta.value, ta); });
  ta.addEventListener('keydown', ev => {
    const isWrite = Boolean(activePrefill);
    if (shouldTriggerChatSendKeydown(ev, { mentionsOpen: false, isWriteAction: isWrite, hasBlockingModal: Boolean(dlg.redactionModal) })) {
      ev.preventDefault();
      if (String(ta.value || '').trim()) void sendCollabMessage(dlg, curRepoId, ta.value);
    } else if (isWrite && (ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
      ev.preventDefault();
    }
  });

  const actions = el('div', null, 'st-collab-rail-actions');
  actions.append(el('span', activePrefill ? t('dialogue.write_button_start') : t('dialogue.enter_send_shift_enter_row'), 'st-muted-xs'));
  const btnGroup = el('div', null, 'st-collab-rail-btn-group');
  if (activeBucket.streamingActive) {
    const abortBtn = el('button', t('dialogue.stop_ui_0168'), 'st-btn st-btn-xs st-btn-amber');
    abortBtn.type = 'button';
    abortBtn.setAttribute('data-testid', 'collab-rail-abort-btn');
    abortBtn.addEventListener('click', async () => {
      const { overwrittenStreamSeq, overwrittenEpoch, runIdToAbort } = stopActiveDialogueStream({
        dlg,
        repoId: curRepoId,
        sessionId: activeSid,
        bucket: activeBucket,
      });
      renderCleanCollabRail();
      if (runIdToAbort) {
        await apiJsonWithSilentCsrf('/api/studio/sessions/abort', {
          sessionId: activeSid,
          runId: runIdToAbort,
          streamSeq: overwrittenStreamSeq,
          dialogueEpoch: overwrittenEpoch,
        }).catch(() => null);
      }
    });
    btnGroup.append(abortBtn);
  } else {
    if (activePrefill) {
      const execBtn = el('button', t('dialogue.row_revision'), 'st-btn st-btn-sm');
      execBtn.type = 'button';
      execBtn.setAttribute('data-testid', 'collab-rail-exec-btn');
      execBtn.setAttribute('data-dispatch', 'exec');
      execBtn.addEventListener('click', () => {
        const pf = dlg.pendingExecPrefill ? { ...dlg.pendingExecPrefill } : null;
        void sendCollabMessage(
          dlg,
          curRepoId,
          ta.value,
          { dispatchTier: 'exec', toolProfile: pf?.toolProfile || 'doc_edit', role: pf?.role, anchor: pf?.anchor, title: pf?.title },
          { originPrefill: pf },
        );
      });
      btnGroup.append(execBtn);
    }
    const sendBtn = el('button', t('dialogue.send'), 'st-btn st-btn-sm');
    sendBtn.type = 'button';
    sendBtn.setAttribute('data-testid', sendBtnTestId);
    sendBtn.setAttribute('data-dispatch', 'think');
    sendBtn.addEventListener('click', () => { dlg.pendingExecPrefill = null; void sendCollabMessage(dlg, curRepoId, ta.value); });
    btnGroup.append(sendBtn);
  }
  actions.append(btnGroup);
  footer.append(ta, actions);
  return footer;
}

export function renderCleanCollabRail() {
  if (typeof document === 'undefined') return;
  const roConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  const isEmptyWs = !hasValidSelectedRepo(state);
  document.documentElement.dataset.consumerView = roConsumer ? '1' : '0';
  document.documentElement.classList.toggle('is-clean-empty-workspace', isEmptyWs);
  appActions.syncModuleTabStageStates?.();

  const rail = document.getElementById('cleanCollabRail');
  const dock = document.getElementById('mobileChatDock');
  const backdrop = document.getElementById('mobileChatDrawerBackdrop');
  const drawer = document.getElementById('mobileChatDrawer');
  const activeClean = state.cleanTab || 'dialogue';
  if (!appActions.isCleanShellActive?.() || roConsumer || state.writable === false || isEmptyWs || !COLLAB_STAGE_TABS.has(activeClean)) {
    if (rail) { rail.hidden = true; rail.replaceChildren(); }
    if (dock) { dock.hidden = true; dock.replaceChildren(); }
    if (backdrop) backdrop.hidden = true;
    if (drawer) drawer.replaceChildren();
    document.getElementById('cleanCollabRedactionModalHost')?.remove?.();
    return;
  }
  if (!rail || !dock || !backdrop || !drawer) return;
  observeCollabRailViewportHeight(rail);
  scheduleCollabRailViewportHeight(rail);

  const curRepoId = state.repoId;
  const dlg = ensureCleanShellState(state).dialogue;
  dlg._activeRepoId = curRepoId;
  dlg._onCollabStreamTick = (bRepo, bSid) => {
    const curSidNow = normalizeSessionSlotId(dlg.activeSessionByRepo?.[state.repoId] ?? dlg.activeSessionId);
    if (state.repoId === bRepo && curSidNow === bSid && COLLAB_STAGE_TABS.has(state.cleanTab)) {
      const b = ensureSessionBucket(dlg, bRepo, bSid === '__draft__' ? null : bSid);
      const last = b.turns[b.turns.length - 1];
      if (last?.isStreaming) {
        railRenderers.get(last.id)?.update(String(last.text || ''), { isFinal: false });
        drawerRenderers.get(last.id)?.update(String(last.text || ''), { isFinal: false });
      }
    }
  };
  hydrateCollabRailSessionAndTxns(dlg, curRepoId, {
    apiJson,
    hydrateSession: appActions.hydrateCleanExploreSession,
    renderRail: () => renderCleanCollabRail(),
  });

  const activeSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
  const activeBucket = ensureSessionBucket(dlg, curRepoId, activeSid);
  const quickPromptItems = (activeClean === 'requirements'
    ? deriveStage2EmptyQuickPrompts({ state, dlg, repoId: curRepoId })
    : null) || STAGE_QUICK_PROMPTS[activeClean] || STAGE_QUICK_PROMPTS.requirements;
  const pickQuickPrompt = item => {
    const promptText = typeof item === 'string' ? item : String(item?.prompt || '');
    if (!promptText) return;
    const autoSend = typeof item === 'string' ? true : Boolean(item?.autoSend);
    if (autoSend) { void sendCollabMessage(dlg, curRepoId, promptText); return; }
    setSessionDraftText(dlg, curRepoId, activeSid, promptText);
    syncDraftAcrossInputs(promptText);
    renderCleanCollabRail();
    document.querySelector?.('[data-testid="collab-rail-input"], [data-testid="mobile-chat-drawer-input"]')?.focus?.({ preventScroll: true });
  };
  const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || activeBucket.meta || {};
  const sessionTitle = String(activeMeta.title || t('dialogue.current_project_collaboration_dialogue')).trim();
  const anchorTitle = resolveCollabAnchorTitle(activeMeta.anchor, activeClean);
  const persistedCollapsed = readCollapsedPref();
  const isAutoCollapseTab = state.cleanTab === 'graph' || state.cleanTab === 'tests';
  if (!isAutoCollapseTab) state.collabRailGraphManualExpanded = false;
  const repoPendingItems = Array.isArray(dlg.txnsByRepo?.[curRepoId]?.pendingConfirmItems) ? dlg.txnsByRepo[curRepoId].pendingConfirmItems : [];
  const autoCollapsedGraph = resolveCollabRailAutoCollapse({ cleanTab: state.cleanTab, persistedCollapsed, manualExpanded: state.collabRailGraphManualExpanded, sidebarExpanded: isLeftSidebarExpandedForRail(), hasActiveStream: Boolean(activeBucket.streamingActive || dlg.streamingActive), hasPendingConfirm: repoPendingItems.length > 0 });
  const isCollapsed = persistedCollapsed || autoCollapsedGraph;
  const customW = readCollabWidthPref();
  bindCollabRailResizeRerender();
  const railCardCtx = {
    state, dlg, curRepoId, writable: state.writable !== false,
    apiJson, apiPost: apiJsonWithSilentCsrf, onToast: showStudioToast,
    activeHostId: state.env?.preferredHostId || 'auto',
    rerender: () => renderCleanCollabRail(),
    getRenderers: () => [railRenderers, drawerRenderers],
    onSessionsRefresh: rid => { void appActions.loadStudioSessionsForRepo?.(rid, { force: true }); },
    opts: {
      snap: state.snap,
      onOpenTab: nextTab => appActions.switchCleanTab?.(nextTab),
      onOpenExecutionDrawer: spec => appActions.openExecDrawer?.(spec),
      onTxnSettled: detail => {
        appActions.reconcileSidebarSessionPendingState?.(detail?.repoId || curRepoId, detail);
        appActions.renderTopbarHealthLight?.();
      },
      onSessionsChanged: detail => {
        if (detail && (detail.txnId || detail.outcome || Array.isArray(detail.pendingConfirmItems))) {
          appActions.reconcileSidebarSessionPendingState?.(detail.repoId || curRepoId, detail);
        }
        return appActions.loadStudioSessionsForRepo?.(curRepoId, { force: true });
      },
      onRefreshEnvAndRail: async () => {
        appActions.renderCleanCollabRail?.();
        appActions.renderV8Sidebar?.();
        await appActions.silentRefreshRepoAndState?.({ refresh: true });
        appActions.renderTopbarHealthLight?.();
      },
    },
  };

  if (dlg.pendingAnchorDispatch && dlg.pendingAnchorDispatch.repoId === curRepoId) {
    const p = dlg.pendingAnchorDispatch; dlg.pendingAnchorDispatch = null;
    if (p.isolatedToken && !p.autoSend) { dlg.pendingIsolatedTokenByRepo = dlg.pendingIsolatedTokenByRepo || {}; dlg.pendingIsolatedTokenByRepo[curRepoId] = p.isolatedToken; }
    if (p.autoSend && p.prompt && !activeBucket.streamingActive) {
      queueMicrotask(() => void sendCollabMessage(dlg, curRepoId, p.prompt, { dispatchTier: p.isolatedToken ? 'think' : (p.dispatchTier || 'think'), toolProfile: p.isolatedToken ? 'readonly' : (p.toolProfile || undefined), role: p.isolatedToken ? 'review' : p.role, hostId: p.hostId || undefined, anchor: p.isolatedToken ? null : p.anchor, title: p.title, reviewTargets: p.isolatedToken ? [] : p.reviewTargets, ...(p.isolatedToken ? { isolatedToken: p.isolatedToken } : {}) }, { fromOverride: true }));
    }
  }

  rail.hidden = false;
  rail.classList.toggle('is-collapsed', isCollapsed);
  if (rail.dataset) {
    rail.dataset.autoCollapsed = autoCollapsedGraph ? '1' : '0';
    rail.dataset.collapsed = isCollapsed ? '1' : '0';
  }
  if (!isCollapsed && customW) rail.style.setProperty('--st-collab-rail-w', `${customW}px`);
  else rail.style.removeProperty('--st-collab-rail-w');

  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();
    const resizer = el('div', null, 'st-collab-rail-resizer');
    resizer.setAttribute('data-testid', 'collab-rail-resizer');
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', t('dialogue.collaboration_dialogue_rail'));
    resizer.setAttribute('aria-valuemin', '260');
    resizer.setAttribute('aria-valuemax', '520');
    const applyRailWidth = nextWidth => {
      const nextW = Math.max(260, Math.min(520, Math.round(nextWidth)));
      state.collabRailWidth = nextW;
      rail.style.setProperty('--st-collab-rail-w', `${nextW}px`);
      document.documentElement?.style?.setProperty?.('--st-collab-rail-w', `${nextW}px`);
      resizer.setAttribute('aria-valuenow', String(nextW));
    };
    applyRailWidth(customW || state.collabRailWidth || readCollabRailWidth(rail));
    resizer.tabIndex = 0;
    resizer.addEventListener('pointerdown', ev => {
      if (readCollapsedPref()) return;
      ev.preventDefault();
      resizer.classList.add('is-dragging');
      const startX = ev.clientX; const startW = readCollabRailWidth(rail);
      const onMove = mv => applyRailWidth(startW + (startX - mv.clientX));
      const onUp = () => {
        resizer.classList.remove('is-dragging');
        window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
        try { if (state.collabRailWidth) localStorage.setItem('studio.collabRail.width', String(state.collabRailWidth)); } catch {}
      };
      window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
    });
    resizer.addEventListener('keydown', ev => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      applyRailWidth((readCollabRailWidth(rail)) + (ev.key === 'ArrowLeft' ? 20 : -20));
    });

    const head = el('div', null, 'st-collab-rail-head');
    const collapseBtn = el('button', isCollapsed ? '◂' : t('dialogue.collapse'), 'st-btn st-btn-xs');
    collapseBtn.type = 'button';
    collapseBtn.setAttribute('data-testid', 'collab-rail-collapse-btn');
    collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
    collapseBtn.setAttribute('aria-label', isCollapsed ? t('dialogue.expand_collaboration_dialogue_rail') : t('dialogue.collapse_collaboration_dialogue_rail'));
    collapseBtn.addEventListener('click', () => {
      if (isCollapsed) {
        state.collabRailGraphManualExpanded = true;
        toggleCollabRailCollapsed(false);
      } else {
        state.collabRailGraphManualExpanded = false;
        toggleCollabRailCollapsed(true);
      }
    });
    if (isCollapsed) {
      head.append(collapseBtn, el('span', t('dialogue.collaboration_dialogue'), 'st-collab-rail-collapsed-label'));
      rail.append(head);
      return;
    }
    const titleRow = el('div', null, 'st-collab-rail-title-row');
    titleRow.append(el('span', sessionTitle, 'st-collab-rail-title'), createStatusBadgeNode(document, anchorTitle, 'zinc'));
    const headMeta = el('div', null, 'st-collab-rail-head-meta');
    headMeta.append(titleRow);
    head.append(headMeta, collapseBtn);
    rail.append(
      resizer,
      head,
      buildWaterfallStream(activeBucket.turns, railRenderers, 'collab-rail-stream', activeClean, pickQuickPrompt, railCardCtx, quickPromptItems),
      buildComposerFooter(dlg, curRepoId, activeSid, activeBucket, { inputTestId: 'collab-rail-input', sendBtnTestId: 'collab-rail-send-btn' }),
    );
  }, { doc: document });

  dock.hidden = false;
  preserveScrollAndFocus(dock, () => {
    dock.replaceChildren();
    const expandBtn = el('button', activeBucket.turns.length > 0 ? t('dialogue.dialogue_activebucket_turns_length', { length: activeBucket.turns.length }) : t('dialogue.dialogue'), 'st-btn st-btn-sm');
    expandBtn.type = 'button';
    expandBtn.setAttribute('data-testid', 'mobile-chat-expand-btn');
    expandBtn.setAttribute('aria-expanded', String(Boolean(state.mobileChatDrawerOpen)));
    expandBtn.setAttribute('aria-controls', 'mobileChatDrawer');
    expandBtn.addEventListener('click', () => openMobileChatDrawer());

    const dockInput = el('input', null, 'st-input st-mobile-chat-dock-input');
    dockInput.type = 'text';
    dockInput.placeholder = t('dialogue.assistant_current');
    dockInput.setAttribute('data-testid', 'mobile-chat-dock-input');
    dockInput.setAttribute('data-preserve-focus', 'mobile-chat-dock-input');
    dockInput.value = getSessionDraftText(dlg, curRepoId, activeSid);
    dockInput.addEventListener('input', () => { setSessionDraftText(dlg, curRepoId, activeSid, dockInput.value); syncDraftAcrossInputs(dockInput.value, dockInput); });
    dockInput.addEventListener('keydown', ev => {
      const hasPrefill = Boolean(dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId);
      if (shouldTriggerChatSendKeydown(ev, { mentionsOpen: false, isWriteAction: hasPrefill })) {
        ev.preventDefault();
        if (String(dockInput.value || '').trim()) void sendCollabMessage(dlg, curRepoId, dockInput.value);
      }
    });
    const dockSend = el('button', t('dialogue.send'), 'st-btn st-btn-sm');
    dockSend.type = 'button';
    dockSend.setAttribute('data-testid', 'mobile-chat-dock-send-btn');
    dockSend.setAttribute('data-dispatch', 'think');
    dockSend.addEventListener('click', () => { if (String(dockInput.value || '').trim()) void sendCollabMessage(dlg, curRepoId, dockInput.value); });
    dock.append(expandBtn, dockInput, dockSend);
  }, { doc: document });

  syncCollabRedactionModalOverlay(dlg, curRepoId, activeBucket, {
    onToast: showStudioToast,
    rerender: () => renderCleanCollabRail(),
    onConfirmSend: (maskedText, modalSnap) => {
      void sendCollabMessage(
        dlg,
        curRepoId,
        maskedText,
        { ...(modalSnap.boundSendExtra || {}), _confirmedMasked: true },
        { fromOverride: Boolean(modalSnap.fromOverride), originPrefill: modalSnap.originPrefill || null },
      );
    },
    onCancel: () => {
      renderCleanCollabRail();
    },
  });
  if (!backdrop.dataset.boundClose) {
    backdrop.dataset.boundClose = '1';
    backdrop.addEventListener('click', ev => { if (ev.target === backdrop) closeMobileChatDrawer(); });
  }
  const drawerOpen = Boolean(state.mobileChatDrawerOpen);
  backdrop.hidden = !drawerOpen;
  if (!drawerOpen) { drawer.replaceChildren(); return; }
  preserveScrollAndFocus(drawer, () => {
    drawer.replaceChildren();
    const grabber = el('div', null, 'st-mobile-chat-drawer-grabber');
    grabber.setAttribute('data-testid', 'mobile-chat-drawer-grabber');
    grabber.addEventListener('pointerdown', ev => {
      const startY = ev.clientY;
      const onUp = upEv => { window.removeEventListener('pointerup', onUp); if (upEv.clientY - startY > 56) closeMobileChatDrawer(); };
      window.addEventListener('pointerup', onUp);
    });
    const dHead = el('div', null, 'st-mobile-chat-drawer-head');
    const dTitleWrap = el('div', null, 'st-collab-rail-title-row');
    dTitleWrap.append(el('span', sessionTitle, 'st-collab-rail-title'), createStatusBadgeNode(document, anchorTitle, 'zinc'));
    const closeBtn = el('button', t('dialogue.collapse_ui_0180'), 'st-btn st-btn-sm');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-testid', 'mobile-chat-drawer-close-btn');
    closeBtn.addEventListener('click', () => closeMobileChatDrawer());
    dHead.append(dTitleWrap, closeBtn);
    drawer.append(
      grabber,
      dHead,
      buildWaterfallStream(activeBucket.turns, drawerRenderers, 'mobile-chat-drawer-stream', activeClean, pickQuickPrompt, railCardCtx, quickPromptItems),
      buildComposerFooter(dlg, curRepoId, activeSid, activeBucket, { inputTestId: 'mobile-chat-drawer-input', sendBtnTestId: 'mobile-chat-drawer-send-btn' }),
    );
  }, { doc: document });
}
