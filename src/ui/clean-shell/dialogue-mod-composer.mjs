// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// 对话输入区、@引用触发、流式发送控制、停止改写、四维体检条与脱敏拦截弹窗

import { t, resolveServerMessage } from '../../i18n.mjs';
import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';
import { extractErrorCodeAndStatus, resolveEnvData } from './state-and-tree.mjs';
import {
  isSensitiveInterceptError,
  openSharedRedactionModal,
  renderClarifyHealthBar,
  renderSharedRedactionModalWithBinding,
} from './dialogue-clarify-eval-cards.mjs';
import { scrollDialogueStreamToBottom } from './dialogue-mod-runtime.mjs';
import { resolveBoundModelForTier } from './dialogue-review-and-compact.mjs';
import { renderMentionsListInPlace } from './dialogue-mod-tree-and-mentions.mjs';
import {
  decideExecRecoveryAction,
  generateClientTurnId,
  renderStreamConnectionStatusBar,
  syncActiveRunAndHostInPlace,
} from './dialogue-send-controller.mjs';
import {
  activateSessionBucket, beginSendingPendingWindow, bumpDialogueEpoch, captureBoundRedactionSendExtra,
  clearSendingPendingWindow, ensureSessionBucket, getDialogueEpoch, getSessionDraftText,
  normalizeSessionSlotId, reconcileStartedSessionBucket, setSessionDraftText, shouldTriggerChatSendKeydown,
} from './dialogue-mod-composer-keys.mjs';
import {
  abortOverwrittenStreamIfAuthorized,
  prepareSameSessionStreamOverride,
  stopActiveDialogueStream,
} from './dialogue-send-guards.mjs';
import {
  attachDialogueAuthoritativeStream,
  persistActiveClarifyScope,
  resolveClarifyDisplayState,
  resolveClarifyScopeKey,
  syncActiveClarifyDisplay,
} from './dialogue-mod-composer-stream.mjs';
export {
  captureBoundRedactionSendExtra,
  persistActiveClarifyScope,
  resolveClarifyDisplayState,
  resolveClarifyScopeKey,
  syncActiveClarifyDisplay,
};

export function renderDialogueComposerAndClarify(doc, {
  host, state, dlg, opts, curRepoId, curRepoName, writable, activeMeta, activeHostId,
  treeEntries, getTreeEntries, refs, streamEl, lpDimMap, confirmedDims,
  clearStreamTicker, startStreamTicker, apiJson, apiPost, onToast, rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);
  dlg._activeRepoId = curRepoId;
  const activeSidAtRender = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
  const activeBucketAtRender = ensureSessionBucket(dlg, curRepoId, activeSidAtRender);
  if (dlg._lastBucketSyncKey && dlg._lastBucketSyncKey !== activeBucketAtRender.key) {
    const extTurns = Array.isArray(dlg.turnsByRepo?.[curRepoId])
      && dlg.turnsByRepo[curRepoId] !== dlg.sessionBucketsByKey?.[dlg._lastBucketSyncKey]?.turns
      ? dlg.turnsByRepo[curRepoId]
      : undefined;
    activateSessionBucket(dlg, curRepoId, activeSidAtRender, { turns: extTurns });
  } else if (!dlg._lastBucketSyncKey && dlg.streamingActive && !activeBucketAtRender.streamingActive) {
    activeBucketAtRender.streamingActive = true;
  }
  dlg._lastBucketSyncKey = activeBucketAtRender.key;

  const mPop = mk('div', null, 'mentions-pop hidden');
  mPop.id = 'cleanAcpMentionsPopover';
  mPop.setAttribute('data-testid', 'clean-acp-mentions-popover');
  mPop.hidden = !dlg.mentionsOpen;
  refs.mentionsPopover = mPop;

  const compWrap = mk('div', null, 'st-focus-chat-input-row');
  compWrap.setAttribute('data-testid', 'clean-dialogue-composer-row');
  const compTa = mk('textarea', null, 'launcher-textarea');
  compTa.id = 'cleanAcpComposerInput';
  compTa.setAttribute('data-testid', 'clean-acp-composer-input');
  compTa.setAttribute('data-clean-composer', 'clean-dialogue-composer-input');
  compTa.setAttribute('data-preserve-focus', 'clean-acp-composer');
  compTa.placeholder = writable
    ? t('dialogue.input_project')
    : t('dialogue.current_change_count_readonly_project_record_local_rework_list');
  compTa.disabled = !writable;
  compTa.value = getSessionDraftText(dlg, curRepoId, activeSidAtRender);
  refs.composerTa = compTa;

  compTa.addEventListener('input', async () => {
    const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    setSessionDraftText(dlg, curRepoId, curSid, compTa.value);
    const cursorPos = Number.isInteger(compTa.selectionStart) ? compTa.selectionStart : compTa.value.length;
    const beforeCursor = compTa.value.slice(0, cursorPos);
    const endsWithAt = /(?:^|[^A-Za-z0-9._-])@([^\s@]*)$/.exec(beforeCursor);
    if (endsWithAt) {
      const needReload = dlg.mentionsRepoId !== curRepoId || !dlg.mentionsItems.length;
      if (needReload) {
        dlg.mentionsRepoId = curRepoId;
        if (typeof apiJson === 'function') {
          const mRes = await apiJson(`/api/studio/explore/mentions?repo=${encodeURIComponent(curRepoId)}&q=${encodeURIComponent(endsWithAt[1] || '')}`).catch(() => null);
          if (Array.isArray(mRes?.items) && mRes.items.length > 0) {
            dlg.mentionsItems = mRes.items;
          }
        }
        if (!dlg.mentionsItems.length && Array.isArray(treeEntries) && treeEntries.length > 0) {
          dlg.mentionsItems = treeEntries.slice(0, 20).map(e => ({
            relPath: e.relPath,
            label: e.title || e.relPath,
            kind: e.kind || 'file',
          }));
        }
      }
      dlg.mentionsOpen = true;
      renderMentionsListInPlace(doc, { dlg, refs, getTreeEntries });
    } else if (dlg.mentionsOpen) {
      dlg.mentionsOpen = false;
      renderMentionsListInPlace(doc, { dlg, refs, getTreeEntries });
    }
  });
  renderMentionsListInPlace(doc, { dlg, refs, getTreeEntries });

  const isViewingBucket = b => String(dlg._activeRepoId || curRepoId) === curRepoId
    && normalizeSessionSlotId(dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId) === b.sessionId;
  const openRedactionModal = (rawText, check, sendExtra, fromOverride, errPayload = null) => {
    openSharedRedactionModal(dlg, {
      rawText,
      check,
      sendExtra,
      curRepoId,
      fromOverride,
      errPayload,
    });
  };

  const dispatchSendPrompt = async (safePrompt, sendExtra = {}, { fromOverride = false } = {}) => {
    const sidAtStart = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    const startBucket = ensureSessionBucket(dlg, curRepoId, sidAtStart);
    if (!dlg.streamingActive && startBucket.streamingActive && !startBucket.eventSource) startBucket.streamingActive = false;
    if (!safePrompt) return;
    if (startBucket.streamingActive || dlg.streamingActive) {
      const overridden = prepareSameSessionStreamOverride({
        dlg,
        repoId: curRepoId,
        sessionId: sidAtStart,
        bucket: startBucket,
        apiPost,
      });
      if (!overridden) return;
    }
    const nowMs = Date.now();
    if (dlg._lastSendSig === safePrompt && nowMs - (dlg._lastSendAt || 0) < 900) return;
    dlg._lastSendSig = safePrompt;
    dlg._lastSendAt = nowMs;
    const sendEpoch = bumpDialogueEpoch(dlg, 'new_send');
    dlg.lastStreamActivityAt = nowMs;
    const pendingWindow = beginSendingPendingWindow(dlg, {
      repoId: curRepoId,
      sessionId: sidAtStart,
      epoch: sendEpoch,
      nowMs,
    });
    if (dlg.blankDialogueIsolatedByRepo) delete dlg.blankDialogueIsolatedByRepo[curRepoId];
    dlg._userScrolledUp = false;
    dlg._forceScrollBottomOnce = true;
    dlg.activeToolDrawer = null;
    dlg.turnsByRepo = dlg.turnsByRepo || {};
    if (!Array.isArray(startBucket.turns)) startBucket.turns = [];
    dlg.turnsByRepo[curRepoId] = startBucket.turns;
    const curTurns = startBucket.turns;
    const cleanFirst = safePrompt.replace(/\s+/g, ' ').trim();
    const derivedFirstTitle = cleanFirst.length > 14 ? `${cleanFirst.slice(0, 14)}…` : cleanFirst;
    const hasGenericSessionTitle = !activeMeta.title || /^(项目构想|新构想会话|协作会话|构想)$/.test(String(activeMeta.title).trim());
    const resolvedTitle = sendExtra.title || (hasGenericSessionTitle && curTurns.length === 0 ? derivedFirstTitle : activeMeta.title) || derivedFirstTitle;
    const clientTurnId = String(sendExtra.turnId || generateClientTurnId('turn'));
    const retryOfTurnId = sendExtra.retryOf ? String(sendExtra.retryOf) : undefined;
    const userTurn = { id: `u-${nowMs}`, role: 'user', text: safePrompt, turnId: clientTurnId };
    const assistantToolProfile = sendExtra.toolProfile
      || ((sendExtra.dispatchTier || 'think') === 'exec' ? 'code_and_test' : 'readonly');
    const assistantTurn = {
      id: `a-${nowMs}`, role: 'assistant', thought: t('dialogue.in_progress_project_dir_context'), thoughtIsPlaceholder: true,
      startedAt: nowMs, thoughtSeconds: '0.3', text: '', userPrompt: safePrompt, dispatchTier: sendExtra.dispatchTier || 'think',
      toolProfile: assistantToolProfile,
      turnId: clientTurnId,
      ...(retryOfTurnId ? { retryOf: retryOfTurnId } : {}),
      runId: sendExtra.runId || null,
      ...(Array.isArray(sendExtra.backfillModuleIds) && sendExtra.backfillModuleIds.length > 0 ? { backfillModuleIds: [...sendExtra.backfillModuleIds] } : {}),
      ...(sendExtra.suppressFallbackDraft ? { suppressFallbackDraft: true } : {}),
      isStreaming: true, hostId: sendExtra.hostId || activeHostId || 'auto',
    };
    curTurns.push(userTurn, assistantTurn);
    dlg.readinessExpanded = false;
    dlg.unconfGuideUserExpanded = false;
    dlg.historyPopoverOpen = false;
    if (!fromOverride) { setSessionDraftText(dlg, curRepoId, sidAtStart, ''); if (compTa) compTa.value = ''; }
    dlg.mentionsOpen = false;
    if (startBucket.eventSource) {
      try { startBucket.eventSource.close(); } catch {}
      if (dlg.eventSource === startBucket.eventSource) dlg.eventSource = null;
      startBucket.eventSource = null;
    }
    const myStreamSeq = (startBucket.streamSeq = (Number(startBucket.streamSeq) || 0) + 1);
    dlg.streamSeq = myStreamSeq;
    startBucket.dialogueEpoch = sendEpoch;
    startBucket.streamingActive = true;
    dlg.streamingActive = true;
    dlg.lastStreamActivityAt = Date.now();
    startStreamTicker(assistantTurn, myStreamSeq, sendEpoch);
    rerenderDialogue();
    scrollDialogueStreamToBottom(host, streamEl, dlg, true);
    if (curTurns.length <= 2) {
      const targetEl = streamEl?.lastElementChild || host?.querySelector?.('.clean-dialogue-stream')?.lastElementChild || null;
      if (targetEl && typeof targetEl.scrollIntoView === 'function') targetEl.scrollIntoView({ block: 'nearest' });
    }

    const stackSignals = state?.repoData?.profileContext?.stackSignals || null;
    const isRemotePythonOnly = Boolean(stackSignals?.hasPython && !stackSignals?.hasNodeTestScript);
    const effectiveExecGuard = (sendExtra.dispatchTier === 'exec' && sendExtra.toolProfile === 'code_and_test' && isRemotePythonOnly)
      ? `\n\n${t('dialogue.row_current_repo_python_run_pytest_python_pip_complete_source_change_user_isolate')}`
      : '';
    const promptToDispatch = effectiveExecGuard && !safePrompt.includes(t('dialogue.run_pytest')) ? `${safePrompt}${effectiveExecGuard}` : safePrompt;
    let targetSid = sidAtStart;
    let liveBucket = startBucket;
    try {
      const envData = resolveEnvData(opts, state, dlg);
      const resolvedIsolatedToken = String(
        sendExtra.isolatedToken
        || activeMeta.isolatedToken
        || dlg.pendingIsolatedTokenByRepo?.[curRepoId]
        || '',
      ).trim() || null;
      const effectiveTierSlot = (resolvedIsolatedToken || (sendExtra.role || activeMeta.role) === 'review')
        ? 'review'
        : ((sendExtra.dispatchTier || 'think') === 'exec' ? 'exec' : 'explore');
      const boundSlot = resolveBoundModelForTier(state, effectiveTierSlot, envData?.preferredHostId || 'auto');
      const resolvedSendHost = sendExtra.hostId || boundSlot.hostId || envData?.preferredHostId || 'auto';
      const resolvedSendModel = sendExtra.modelId || activeMeta.modelId || boundSlot.modelId || undefined;
      const started = typeof apiPost === 'function'
        ? await apiPost('/api/studio/sessions/send', {
            repo: curRepoId,
            sessionId: resolvedIsolatedToken ? undefined : (sidAtStart || undefined),
            turnId: clientTurnId,
            ...(retryOfTurnId ? { retryOf: retryOfTurnId } : {}),
            hostId: resolvedSendHost,
            ...(resolvedSendModel ? { modelId: resolvedSendModel } : {}),
            ...(resolvedIsolatedToken
              ? { isolatedToken: resolvedIsolatedToken }
              : (Array.isArray(sendExtra.addDirs) && sendExtra.addDirs.length > 0 ? { addDirs: sendExtra.addDirs } : {})),
            dispatchTier: resolvedIsolatedToken ? 'think' : (sendExtra.dispatchTier || 'think'),
            ...(resolvedIsolatedToken ? { toolProfile: 'readonly' } : (sendExtra.toolProfile ? { toolProfile: sendExtra.toolProfile } : {})),
            ...(!resolvedIsolatedToken && Array.isArray(sendExtra.backfillModuleIds) && sendExtra.backfillModuleIds.length > 0 ? { backfillModuleIds: sendExtra.backfillModuleIds } : {}),
            role: resolvedIsolatedToken ? 'review' : (sendExtra.role || activeMeta.role || undefined),
            anchor: resolvedIsolatedToken ? undefined : (sendExtra.anchor || activeMeta.anchor || undefined),
            title: resolvedTitle,
            reviewTargets: resolvedIsolatedToken ? undefined : (Array.isArray(sendExtra.reviewTargets) ? sendExtra.reviewTargets : undefined),
            ...(!resolvedIsolatedToken && Array.isArray(sendExtra.coldReviewTargetPaths) && sendExtra.coldReviewTargetPaths.length > 0 ? { coldReviewTargetPaths: sendExtra.coldReviewTargetPaths } : {}),
            streamSeq: myStreamSeq,
            dialogueEpoch: sendEpoch,
            prompt: promptToDispatch,
            message: promptToDispatch,
          })
        : { ok: true, localEcho: true };
      if (getDialogueEpoch(dlg) !== sendEpoch) {
        clearSendingPendingWindow(dlg, pendingWindow);
        abortOverwrittenStreamIfAuthorized({
          dlg,
          repoId: curRepoId,
          sessionId: sidAtStart,
          streamSeq: myStreamSeq,
          dialogueEpoch: sendEpoch,
          started,
          apiPost,
        });
        return;
      }
      if (resolvedIsolatedToken && started?.sessionId && started?.runId) {
        dlg.isolatedRunBindingByToken = dlg.isolatedRunBindingByToken || {};
        dlg.isolatedRunBindingByToken[resolvedIsolatedToken] = {
          isolatedToken: resolvedIsolatedToken,
          sessionId: started.sessionId,
          runId: started.runId,
          repoId: curRepoId,
        };
        if (dlg.pendingIsolatedTokenByRepo) delete dlg.pendingIsolatedTokenByRepo[curRepoId];
      }
      if (started?.sessionId) {
        targetSid = started.sessionId;
        dlg.locallyStartedSessionIds = dlg.locallyStartedSessionIds || {}; dlg.locallyStartedSessionIds[targetSid] = true;
        liveBucket = reconcileStartedSessionBucket(dlg, curRepoId, sidAtStart, targetSid);
        assistantTurn.runId = started.runId || assistantTurn.runId || null; liveBucket.activeRunId = started.runId || null;
        liveBucket.meta = {
          ...activeMeta, sessionId: targetSid, hostId: started.hostId || resolvedSendHost || activeHostId,
          ...(started.modelId || resolvedSendModel ? { modelId: started.modelId || resolvedSendModel } : {}),
          ...(sendExtra.anchor ? { anchor: sendExtra.anchor } : {}),
          ...(sendExtra.toolProfile === 'doc_edit' || sendExtra.toolProfile === 'code_and_test' ? { toolProfile: sendExtra.toolProfile } : {}),
          title: resolvedTitle,
        };
        dlg.streamingBySessionId = dlg.streamingBySessionId || {};
        dlg.streamingBySessionId[targetSid] = true;
        if (dlg.userClearedDraftByRepo) delete dlg.userClearedDraftByRepo[curRepoId];
        dlg.lastStreamActivityAt = Date.now();
        dlg.activeRunIdBySessionId = dlg.activeRunIdBySessionId || {};
        if (started.runId) dlg.activeRunIdBySessionId[targetSid] = started.runId;
        if (dlg.pendingColdReviewMeta && dlg.pendingColdReviewMeta.repoId === curRepoId && (sendExtra.role === 'review' || activeMeta.role === 'review')) {
          dlg.coldReviewMetaBySessionId = dlg.coldReviewMetaBySessionId || {};
          dlg.coldReviewMetaBySessionId[targetSid] = dlg.pendingColdReviewMeta;
        }
        if (isViewingBucket(liveBucket)) {
          dlg.activeSessionId = targetSid;
          dlg.activeSessionByRepo[curRepoId] = targetSid;
          dlg.activeRunId = liveBucket.activeRunId;
          dlg.activeSessionMetaByRepo[curRepoId] = liveBucket.meta;
          dlg._lastBucketSyncKey = liveBucket.key;
        }
      } else {
        liveBucket.activeRunId = started?.runId || null;
        if (isViewingBucket(liveBucket)) dlg.activeRunId = liveBucket.activeRunId;
      }
      if (liveBucket.streamSeq !== myStreamSeq || !liveBucket.streamingActive) {
        assistantTurn.isStreaming = false;
        assistantTurn.aborted = true;
        clearSendingPendingWindow(dlg, pendingWindow);
        abortOverwrittenStreamIfAuthorized({
          dlg,
          repoId: curRepoId,
          sessionId: sidAtStart,
          streamSeq: myStreamSeq,
          dialogueEpoch: sendEpoch,
          started,
          fallbackSessionId: targetSid,
          apiPost,
        });
        rerenderDialogue();
        return;
      }
      assistantTurn.serverSessionId = targetSid;
      if (started?.hostId) assistantTurn.hostId = started.hostId;
      if (started?.modelId || resolvedSendModel) assistantTurn.modelId = started?.modelId || resolvedSendModel;
      if (Number.isInteger(started?.turnIndex)) assistantTurn.serverTurnIndex = started.turnIndex;
      syncActiveRunAndHostInPlace({
        doc,
        host,
        state,
        dlg,
        curRepoId,
        turn: assistantTurn,
        started,
        activeMeta: liveBucket.meta || activeMeta,
        isViewing: isViewingBucket(liveBucket),
      });

      clearSendingPendingWindow(dlg, pendingWindow);
      if (started?.streamUrl && typeof EventSource !== 'undefined') {
        attachDialogueAuthoritativeStream({
          doc, host, streamEl, dlg, opts, curRepoId, targetSid, liveBucket, myStreamSeq,
          dialogueEpoch: sendEpoch,
          started, assistantTurn, safePrompt, sendExtra, activeMeta, clientTurnId,
          apiJson, clearStreamTicker, rerenderDialogue, isViewingBucket,
        });
        return;
      }
      clearStreamTicker();
      liveBucket.streamingActive = false;
      liveBucket.activeRunId = null;
      if (isViewingBucket(liveBucket)) { dlg.streamingActive = false; dlg.activeRunId = null; }
      assistantTurn.isStreaming = false;
      assistantTurn.text = started?.reply || started?.message || t('dialogue.project_curreponame_context', { cur_repo_name: curRepoName });
      opts.onSessionsChanged?.();
      rerenderDialogue();
    } catch (err) {
      clearSendingPendingWindow(dlg, pendingWindow);
      if (getDialogueEpoch(dlg) !== sendEpoch) return;
      clearStreamTicker();
      dlg._lastSendSig = '';
      dlg._lastSendAt = 0;
      if (liveBucket.streamSeq !== myStreamSeq) { assistantTurn.isStreaming = false; return; }
      liveBucket.streamingActive = false;
      liveBucket.activeRunId = null;
      const isActiveErr = isViewingBucket(liveBucket);
      if (isActiveErr) { dlg.streamingActive = false; dlg.activeRunId = null; }
      const { status, code } = extractErrorCodeAndStatus(err);
      const dropPendingPair = () => {
        const uIdx = liveBucket.turns.indexOf(userTurn); if (uIdx >= 0) liveBucket.turns.splice(uIdx, 1);
        const aIdx = liveBucket.turns.indexOf(assistantTurn); if (aIdx >= 0) liveBucket.turns.splice(aIdx, 1);
      };
      if (status === 409 && code === 'CONCURRENT_EXEC_BUSY') {
        dropPendingPair();
        if (!fromOverride) setSessionDraftText(dlg, curRepoId, targetSid, safePrompt);
        onToast?.(resolveServerMessage(err, 'dialogue.current_repo_row_running_complete_readonly_cold_read_review'), { tone: 'warn' });
        if (isActiveErr) rerenderDialogue();
        return;
      }
      if (isSensitiveInterceptError(status, code, err?.payload)) {
        dropPendingPair();
        const clientCheck = inspectClientChatSensitivity(safePrompt);
        if (!fromOverride) setSessionDraftText(dlg, curRepoId, targetSid, safePrompt);
        openRedactionModal(safePrompt, clientCheck, sendExtra, fromOverride, err?.payload);
        onToast?.(resolveServerMessage(err, 'dialogue.sensitive_confirm_redact_version_send'), { tone: 'warn' });
        if (isActiveErr) rerenderDialogue();
        return;
      }
      assistantTurn.isStreaming = false;
      assistantTurn.failed = true;
      if (!fromOverride && !String(getSessionDraftText(dlg, curRepoId, targetSid) || '').trim()) {
        setSessionDraftText(dlg, curRepoId, targetSid, safePrompt);
      }
      assistantTurn.text = t('dialogue.composer_send_failed_keep_draft', { message: resolveServerMessage(err, 'dialogue.composer_engine_status_fallback') });
      onToast?.(assistantTurn.text, { tone: 'error' });
      if (isActiveErr) rerenderDialogue();
    }
  };

  const triggerSend = async (overridePrompt = null, sendExtra = {}) => {
    const fromOverride = overridePrompt !== null && overridePrompt !== undefined;
    const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    const curBucket = ensureSessionBucket(dlg, curRepoId, curSid);
    if (!dlg.streamingActive && curBucket.streamingActive && !curBucket.eventSource) curBucket.streamingActive = false;
    const prompt = String(overridePrompt ?? compTa.value ?? getSessionDraftText(dlg, curRepoId, curSid) ?? '').trim();
    if (!prompt) return;
    if (curBucket.streamingActive || dlg.streamingActive) {
      const curSlot = normalizeSessionSlotId(curSid);
      const activeSlotNow = normalizeSessionSlotId(dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId);
      const canOverrideSameSession = Boolean(curSid) && curSlot === activeSlotNow && curBucket.streamingActive;
      if (!canOverrideSameSession) return;
    }
    const isIntranetTier = state?.navState?.securityTier === 'intranet' || state?.navState?.securityTier === 'intranet_private';
    if (!isIntranetTier) {
      const sensCheck = inspectClientChatSensitivity(prompt);
      if (sensCheck.intercepted) {
        if (!fromOverride) setSessionDraftText(dlg, curRepoId, curSid, prompt);
        openRedactionModal(prompt, sensCheck, sendExtra, fromOverride);
        rerenderDialogue();
        return;
      }
    }
    await dispatchSendPrompt(prompt, sendExtra, { fromOverride });
  };
  const composerTriggerSend = (overridePrompt, sendExtra = {}) => triggerSend(overridePrompt, sendExtra);
  composerTriggerSend._isStudioComposerTrigger = true;
  dlg._triggerDialogueSend = composerTriggerSend;

  const reviewGate = computeActiveReviewGateState(state, state?.snap || null, curRepoId);
  const activePrefill = (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId)
    ? dlg.pendingExecPrefill
    : null;
  const repoTurnsNow = Array.isArray(dlg.turnsByRepo?.[curRepoId]) ? dlg.turnsByRepo[curRepoId] : [];
  const activeSidForProfile = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
  const isBlankDraftSession = !activeSidForProfile && repoTurnsNow.length === 0;
  const lastExecTurnProfile = [...repoTurnsNow].reverse().find(
    t => t && (t.toolProfile === 'code_and_test' || t.toolProfile === 'doc_edit'),
  )?.toolProfile || null;
  dlg.execProfileByRepo = dlg.execProfileByRepo || {};
  const rawExecProfile = activePrefill?.toolProfile
    || (activeMeta?.toolProfile === 'code_and_test' || activeMeta?.toolProfile === 'doc_edit' ? activeMeta.toolProfile : null)
    || lastExecTurnProfile
    || (isBlankDraftSession ? null : dlg.execProfileByRepo[curRepoId])
    || 'doc_edit';
  const resolvedExecProfile = reviewGate.blocked ? 'doc_edit' : rawExecProfile;
  dlg.execProfileByRepo[curRepoId] = resolvedExecProfile;

  const execProfileToggleBtn = testBtn(
    resolvedExecProfile === 'code_and_test' ? t('dialogue.scope_code_test') : t('dialogue.scope_doc'),
    'clean-acp-exec-profile-toggle-btn',
    'st-btn st-btn-xs',
    () => {
      if (reviewGate.blocked) {
        const missingCnt = reviewGate.missingIndependentReceiptCount || 0;
        const pendingCnt = reviewGate.blockingCount || reviewGate.unresolvedAnnotations;
        const msg = missingCnt > 0
          ? t('dialogue.missing_missingcnt_doc_count_heterogeneous_independent_review_receipt_expand_history_cold_read_heterogeneous_review', { missing_cnt: missingCnt })
          : t('dialogue.round_pendingcnt_item_proposal_unreviewed_doc_scope_complete_proposal_review_auto_unlock', { pending_cnt: pendingCnt });
        onToast?.(msg, { tone: 'warn' });
        return;
      }
      const next = resolvedExecProfile === 'code_and_test' ? 'doc_edit' : 'code_and_test';
      dlg.execProfileByRepo[curRepoId] = next;
      dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
      dlg.activeSessionMetaByRepo[curRepoId] = { ...(dlg.activeSessionMetaByRepo[curRepoId] || {}), toolProfile: next };
      if (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) {
        dlg.pendingExecPrefill = { ...dlg.pendingExecPrefill, toolProfile: next };
      }
      rerenderDialogue();
    },
    !writable || Boolean(dlg.streamingActive) || reviewGate.blocked,
  );
  execProfileToggleBtn.title = reviewGate.blocked
    ? ((reviewGate.missingIndependentReceiptCount || 0) > 0
      ? t('dialogue.missing_reviewgate_missingindependentreceiptcount_doc_count_heterogeneous_independent_review_receipt_lock_doc_scope_expand', { missing_independent_receipt_count: reviewGate.missingIndependentReceiptCount })
      : t('dialogue.round_reviewgate_blockingcount_reviewgate_unresolvedannotations_item_proposal_unreviewed_lock_doc_scope_go', { blocking_count: reviewGate.blockingCount || reviewGate.unresolvedAnnotations }))
    : t('dialogue.switch_controlled_permission_scope_doc_artifact_code_test_source_test_command');
  execProfileToggleBtn.hidden = Boolean(dlg.streamingActive) || !writable;
  execProfileToggleBtn.classList?.toggle('hidden', Boolean(dlg.streamingActive) || !writable);

  const getTrimmedComposerPrompt = () => {
    const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    return String(compTa.value ?? getSessionDraftText(dlg, curRepoId, curSid) ?? '').trim();
  };
  const sendBtn = testBtn(t('dialogue.generate_proposal'), 'clean-acp-send-btn', 'st-btn st-btn-send', () => {
    if (!getTrimmedComposerPrompt()) {
      onToast?.(t('dialogue.composer_empty_input_guard_hint'), { tone: 'warn' });
      compTa.focus?.({ preventScroll: true });
      return;
    }
    dlg.pendingExecPrefill = null;
    void triggerSend();
  }, !writable || Boolean(dlg.streamingActive));
  sendBtn.setAttribute('data-dispatch', 'think');
  const execBtn = testBtn(
    resolvedExecProfile === 'code_and_test' ? t('dialogue.start_controlled_code_and_test') : t('dialogue.start_controlled'),
    'clean-acp-exec-btn',
    'st-btn st-btn-secondary',
    () => {
    if (!getTrimmedComposerPrompt()) {
      onToast?.(t('dialogue.composer_empty_exec_guard_hint'), { tone: 'warn' });
      compTa.focus?.({ preventScroll: true });
      return;
    }
    const prefill = (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) ? dlg.pendingExecPrefill : null;
    dlg.pendingExecPrefill = null;
    const chosenProfile = reviewGate.blocked
      ? 'doc_edit'
      : (resolvedExecProfile || prefill?.toolProfile || 'doc_edit');
    void triggerSend(null, {
      dispatchTier: 'exec',
      toolProfile: chosenProfile,
      ...(prefill?.role ? { role: prefill.role } : {}),
      ...(prefill?.anchor ? { anchor: prefill.anchor } : {}),
      ...(prefill?.title ? { title: prefill.title } : {}),
    });
  }, !writable || Boolean(dlg.streamingActive));
  execBtn.title = writable
    ? t('dialogue.current_permission_scope_row_task_generate_txn_confirm')
    : t('dialogue.current_readonly_none_start_action');
  execBtn.setAttribute('data-dispatch', 'exec');

  const hideDevExecFold = !writable || Boolean(dlg.streamingActive);
  const devExecFold = mk('details', null, 'st-dev-exec-fold');
  devExecFold.setAttribute('data-testid', 'clean-acp-dev-exec-fold');
  devExecFold.hidden = hideDevExecFold;
  devExecFold.classList?.toggle('hidden', hideDevExecFold);
  devExecFold.open = Boolean(activePrefill) || resolvedExecProfile === 'code_and_test';
  devExecFold.append(
    mk('summary', resolvedExecProfile === 'code_and_test' ? t('dialogue.controlled_code_and_test') : t('dialogue.controlled')),
    (() => {
      const foldControls = mk('div', null, 'st-graph-controls');
      foldControls.append(execProfileToggleBtn, execBtn);
      return foldControls;
    })(),
  );

  const syncSendBtnVisual = () => {
    const hasInputText = String(compTa.value || '').trim().length > 0;
    const isDisabled = !writable || Boolean(dlg.streamingActive);
    const suppressThinkCta = Boolean(dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId);
    sendBtn.disabled = isDisabled;
    execBtn.disabled = isDisabled;
    sendBtn.className = (!isDisabled && hasInputText && !suppressThinkCta)
      ? 'st-btn st-btn-send st-btn-install-cta'
      : (isDisabled ? 'st-btn st-btn-send st-btn-disabled-neutral' : 'st-btn st-btn-send');
    execBtn.className = (!isDisabled && hasInputText && suppressThinkCta)
      ? 'st-btn st-btn-secondary st-btn-install-cta'
      : 'st-btn st-btn-secondary';
  };
  if (!writable) {
    sendBtn.title = t('dialogue.current_readonly_dialogue_write_project');
  }
  syncSendBtnVisual();
  compTa.addEventListener('input', syncSendBtnVisual);
  compTa.addEventListener('keydown', ev => {
    const isWrite = Boolean(dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId);
    const hasModal = Boolean(dlg.redactionModal || dlg.thresholdModal);
    if (shouldTriggerChatSendKeydown(ev, { mentionsOpen: dlg.mentionsOpen, isWriteAction: isWrite, hasBlockingModal: hasModal })) {
      ev.preventDefault?.();
      if (writable && String(compTa.value || '').trim()) {
        dlg.pendingExecPrefill = null;
        void triggerSend();
      }
    } else if (isWrite && !ev.shiftKey && !ev.isComposing && ev.key === 'Enter') {
      ev.preventDefault?.();
    }
  });
  sendBtn.setAttribute('data-dispatch', 'think');
  sendBtn.hidden = Boolean(dlg.streamingActive);
  sendBtn.classList?.toggle('hidden', Boolean(dlg.streamingActive));
  execBtn.hidden = Boolean(dlg.streamingActive) || !writable;
  execBtn.classList?.toggle('hidden', Boolean(dlg.streamingActive) || !writable);

  const abortBtn = testBtn(t('dialogue.stop_ui_1723'), 'clean-acp-abort-btn', 'st-btn st-btn-amber clean-acp-abort-btn', async () => {
    const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    const curBucket = ensureSessionBucket(dlg, curRepoId, curSid);
    const { overwrittenStreamSeq, overwrittenEpoch, runIdToAbort } = stopActiveDialogueStream({
      dlg,
      repoId: curRepoId,
      sessionId: curSid,
      bucket: curBucket,
      clearTicker: clearStreamTicker,
    });
    rerenderDialogue();
    const focusComposer = () => {
      try {
        const ta = doc?.querySelector?.('[data-testid="clean-acp-composer-input"]') || refs.composerTa;
        ta?.focus?.({ preventScroll: true });
      } catch {}
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusComposer);
    else focusComposer();
    if (typeof apiPost === 'function' && runIdToAbort) {
      await apiPost('/api/studio/sessions/abort', {
        sessionId: curSid,
        runId: runIdToAbort,
        streamSeq: overwrittenStreamSeq,
        dialogueEpoch: overwrittenEpoch,
      }).catch(() => null);
    }
    onToast?.(t('dialogue.stop_current_input_restored_continue_send'), { tone: 'amber' });
  });
  abortBtn.hidden = !dlg.streamingActive;
  abortBtn.classList?.toggle('hidden', !dlg.streamingActive);

  const compFooter = mk('div', null, 'st-composer-footer-bar');
  compFooter.append(
    mk(
      'span',
      writable
        ? (activePrefill
          ? t('dialogue.check_controlled_row_button_start')
          : t('dialogue.input_enter_generate_proposal_shift_enter_row_input_project_file'))
        : t('dialogue.current_readonly_dialogue_send_go_proposal_design_doc_count_record_local_rework_list'),
      'st-composer-legend',
    ),
    (() => {
      const btnPair = mk('div', null, 'st-graph-controls');
      btnPair.append(sendBtn, devExecFold, abortBtn);
      return btnPair;
    })(),
  );
  compWrap.append(compTa, compFooter);

  const scopedClarify = syncActiveClarifyDisplay(dlg, curRepoId);
  const persistClarifyScope = () => persistActiveClarifyScope(dlg, curRepoId);
  const clarifyOpts = {
    ...(opts || {}),
    onRefreshEnvAndRail: async () => {
      persistClarifyScope();
      await opts?.onRefreshEnvAndRail?.();
      persistClarifyScope();
    },
  };
  const clarifyFoldCardEl = renderClarifyHealthBar(doc, {
    dlg, opts: clarifyOpts, curRepoId, writable, apiPost, onToast,
    onRerender: () => { persistClarifyScope(); rerenderDialogue(); },
    onSendQuickPrompt: label => triggerSend(label, { dispatchTier: 'think', role: 'clarify' }),
    onTriggerBuild: () => triggerSend(
      t('dialogue.confirmed_current_baseline_generate_requirement_design_artifact_run_sample_trial_verify'),
      { dispatchTier: 'exec', toolProfile: 'doc_edit', role: 'build', title: t('dialogue.generate_curreponame', { cur_repo_name: curRepoName }) },
    ),
    lpDimMap,
    confirmedDims,
  });
  if (clarifyFoldCardEl?.setAttribute) {
    clarifyFoldCardEl.setAttribute('data-clarify-scope', scopedClarify.scopeKey);
  }

  if (!writable) {
    refs.composerTa = null;
    refs.mentionsPopover = null;
    return {
      triggerSend: async () => {},
      nodes: [clarifyFoldCardEl],
    };
  }

  const connStatusNow = dlg.connectionStatusByRepo?.[curRepoId] || null;
  const connBannerEl = renderStreamConnectionStatusBar(doc, {
    status: connStatusNow,
    downgradedExec: activeBucketAtRender.downgradedExec || null,
    onManualReconnect: () => activeBucketAtRender.streamMonitor?.manualReconnect?.(),
    onRestoreExec: async () => {
      const dg = activeBucketAtRender.downgradedExec;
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
        activeBucketAtRender.downgradedExec = null;
        activeBucketAtRender.streamMonitor?.manualReconnect?.();
        rerenderDialogue();
        return;
      }
      if (decision.shouldRedispatch) {
        activeBucketAtRender.downgradedExec = null;
        await dispatchSendPrompt(dg.prompt, {
          ...(dg.sendExtra || {}),
          dispatchTier: 'exec',
          turnId: decision.turnId,
          ...(decision.retryOf ? { retryOf: decision.retryOf } : {}),
        }, { fromOverride: true });
        return;
      }
      onToast?.(t('dialogue.stream_restore_keep_polling_hint'), { tone: 'warn' });
      rerenderDialogue();
    },
  });

  const nodes = [...(connBannerEl ? [connBannerEl] : []), mPop, compWrap, clarifyFoldCardEl];
  if (dlg.redactionModal) {
    const redModal = renderSharedRedactionModalWithBinding(doc, {
      dlg,
      curRepoId,
      onToast,
      rerender: rerenderDialogue,
      onConfirmSend: (maskedText, modalSnap) => {
        void dispatchSendPrompt(maskedText, modalSnap.boundSendExtra || {}, {
          fromOverride: Boolean(modalSnap.fromOverride),
        });
      },
      onCancel: () => {
        rerenderDialogue();
      },
    });
    if (redModal) nodes.push(redModal);
  }

  return { triggerSend, nodes };
}
