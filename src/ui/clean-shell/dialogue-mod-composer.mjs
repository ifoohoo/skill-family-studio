// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 对话输入区、@引用触发、流式发送控制、停止改写、四维体检条与脱敏拦截弹窗

import { createResilientEventSource } from '../tri-shell-state.mjs';
import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';
import { extractErrorCodeAndStatus, resolveEnvData } from './state-and-tree.mjs';
import { renderChatRedactionModal, renderClarifyHealthBar } from './dialogue-clarify-eval-cards.mjs';
import { scrollDialogueStreamToBottom } from './dialogue-mod-runtime.mjs';
import { extractInlineArtifactDraftFromText } from './dialogue-mod-draft-card.mjs';
import { resolveBoundModelForTier } from './dialogue-review-and-compact.mjs';
import { renderMentionsListInPlace } from './dialogue-mod-tree-and-mentions.mjs';
import {
  activateSessionBucket, captureBoundRedactionSendExtra, ensureSessionBucket, getSessionDraftText,
  normalizeSessionSlotId, reconcileStartedSessionBucket, routeStreamPayloadToBucket, setSessionDraftText, shouldTriggerChatSendKeydown,
} from './dialogue-mod-composer-keys.mjs';

export { captureBoundRedactionSendExtra };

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
    ? '用大白话描述你的新想法或想调整的地方，也可以输入 @ 引用项目资料…'
    : '当前处于只读浏览模式（--readonly），仅可浏览项目资料与记录本地返工清单';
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
    dlg.redactionModal = {
      rawText,
      maskedText: errPayload?.maskedText || check.maskedText,
      reasons: errPayload?.reasons || check.reasons,
      reasonLabels: check.reasonLabels,
      tableColumns: check.tableColumns,
      sensitiveColumns: check.sensitiveColumns,
      selectedColKeys: check.sensitiveColumns.map(c => c.key),
      ...captureBoundRedactionSendExtra(sendExtra, curRepoId, dlg),
      fromOverride: Boolean(fromOverride),
    };
  };

  const dispatchSendPrompt = async (safePrompt, sendExtra = {}, { fromOverride = false } = {}) => {
    const sidAtStart = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    const startBucket = ensureSessionBucket(dlg, curRepoId, sidAtStart);
    if (!dlg.streamingActive && startBucket.streamingActive && !startBucket.eventSource) startBucket.streamingActive = false;
    if (!safePrompt || startBucket.streamingActive || dlg.streamingActive) return;
    const nowMs = Date.now();
    if (dlg._lastSendSig === safePrompt && nowMs - (dlg._lastSendAt || 0) < 900) return;
    dlg._lastSendSig = safePrompt;
    dlg._lastSendAt = nowMs;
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
    const userTurn = { id: `u-${nowMs}`, role: 'user', text: safePrompt };
    const assistantToolProfile = sendExtra.toolProfile
      || ((sendExtra.dispatchTier || 'think') === 'exec' ? 'code_and_test' : 'readonly');
    const assistantTurn = {
      id: `a-${nowMs}`, role: 'assistant', thought: '正在检索项目目录与业务上下文…', thoughtIsPlaceholder: true,
      startedAt: nowMs, thoughtSeconds: '0.3', text: '', userPrompt: safePrompt, dispatchTier: sendExtra.dispatchTier || 'think',
      toolProfile: assistantToolProfile,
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
    startBucket.streamingActive = true;
    dlg.streamingActive = true;
    startStreamTicker(assistantTurn, myStreamSeq);
    rerenderDialogue();
    scrollDialogueStreamToBottom(host, streamEl, dlg, true);

    const stackSignals = state?.repoData?.profileContext?.stackSignals || null;
    const isRemotePythonOnly = Boolean(stackSignals?.hasPython && !stackSignals?.hasNodeTestScript);
    const effectiveExecGuard = (sendExtra.dispatchTier === 'exec' && sendExtra.toolProfile === 'code_and_test' && isRemotePythonOnly)
      ? '\n\n【本机执行边界守卫】当前仓库为 Python 技术栈：严禁在本机直接运行 pytest、python 或 pip；完成源码修改后，请明确提示用户在隔离或远端环境中执行 pytest 并导回测试收据核验。'
      : '';
    const promptToDispatch = effectiveExecGuard && !safePrompt.includes('严禁在本机直接运行 pytest') ? `${safePrompt}${effectiveExecGuard}` : safePrompt;
    let targetSid = sidAtStart;
    let liveBucket = startBucket;
    try {
      const envData = resolveEnvData(opts, state, dlg);
      const effectiveTierSlot = (sendExtra.role || activeMeta.role) === 'review' ? 'review' : ((sendExtra.dispatchTier || 'think') === 'exec' ? 'exec' : 'explore');
      const boundSlot = resolveBoundModelForTier(state, effectiveTierSlot, envData?.preferredHostId || 'auto');
      const resolvedSendHost = sendExtra.hostId || boundSlot.hostId || envData?.preferredHostId || 'auto';
      const resolvedSendModel = sendExtra.modelId || activeMeta.modelId || boundSlot.modelId || undefined;
      const started = typeof apiPost === 'function'
        ? await apiPost('/api/studio/sessions/send', {
            repo: curRepoId,
            sessionId: sidAtStart || undefined,
            hostId: resolvedSendHost,
            ...(resolvedSendModel ? { modelId: resolvedSendModel } : {}),
            ...(Array.isArray(sendExtra.addDirs) && sendExtra.addDirs.length > 0 ? { addDirs: sendExtra.addDirs } : {}),
            dispatchTier: sendExtra.dispatchTier || 'think',
            ...(sendExtra.toolProfile ? { toolProfile: sendExtra.toolProfile } : {}),
            ...(Array.isArray(sendExtra.backfillModuleIds) && sendExtra.backfillModuleIds.length > 0 ? { backfillModuleIds: sendExtra.backfillModuleIds } : {}),
            role: sendExtra.role || activeMeta.role || undefined,
            anchor: sendExtra.anchor || activeMeta.anchor || undefined,
            title: resolvedTitle,
            reviewTargets: Array.isArray(sendExtra.reviewTargets) ? sendExtra.reviewTargets : undefined,
            prompt: promptToDispatch,
            message: promptToDispatch,
          })
        : { ok: true, localEcho: true };
      if (started?.sessionId) {
        targetSid = started.sessionId;
        liveBucket = reconcileStartedSessionBucket(dlg, curRepoId, sidAtStart, targetSid);
        assistantTurn.runId = started.runId || assistantTurn.runId || null;
        liveBucket.activeRunId = started.runId || null;
        liveBucket.meta = {
          ...activeMeta, sessionId: targetSid, hostId: started.hostId || resolvedSendHost || activeHostId,
          ...(started.modelId || resolvedSendModel ? { modelId: started.modelId || resolvedSendModel } : {}),
          ...(sendExtra.anchor ? { anchor: sendExtra.anchor } : {}),
          ...(sendExtra.toolProfile === 'doc_edit' || sendExtra.toolProfile === 'code_and_test' ? { toolProfile: sendExtra.toolProfile } : {}),
          title: resolvedTitle,
        };
        dlg.streamingBySessionId = dlg.streamingBySessionId || {};
        dlg.streamingBySessionId[targetSid] = true;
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
        if (typeof apiPost === 'function' && started?.runId) {
          void apiPost('/api/studio/sessions/abort', { sessionId: targetSid || dlg.activeSessionId, runId: started.runId }).catch(() => null);
        }
        rerenderDialogue();
        return;
      }
      assistantTurn.serverSessionId = targetSid;
      if (started?.hostId) assistantTurn.hostId = started.hostId;
      if (started?.modelId || resolvedSendModel) assistantTurn.modelId = started?.modelId || resolvedSendModel;
      if (Number.isInteger(started?.turnIndex)) assistantTurn.serverTurnIndex = started.turnIndex;

      if (started?.streamUrl && typeof EventSource !== 'undefined') {
        if (liveBucket.eventSource) { try { liveBucket.eventSource.close(); } catch {} }
        const boundRunId = started.runId || null;
        const routeEvent = applyFn => routeStreamPayloadToBucket(dlg, { repoId: curRepoId, sessionId: targetSid, runId: boundRunId, streamSeq: myStreamSeq, applyFn });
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
        const es = createResilientEventSource(started.streamUrl, {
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
                  const line = `[工具调用] ${toolName}${target ? `：${target}` : ''}（执行中）`;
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
                  const line = `[工具完成] ${toolName}（${String(d.status || 'done')}）${preview ? `：${preview.slice(0, 120)}` : ''}`;
                  if (assistantTurn.thoughtIsPlaceholder) { assistantTurn.thought = line; assistantTurn.thoughtIsPlaceholder = false; }
                  else assistantTurn.thought = `${assistantTurn.thought ? `${assistantTurn.thought}\n` : ''}${line}`;
                  syncThoughtDom(isActiveSession);
                } catch {}
              });
            },
            async turn_complete(ev) {
              const res = routeEvent((b, { isActiveSession }) => {
                try {
                  const d = JSON.parse(ev.data || '{}');
                  if (d.txnId) assistantTurn.txnId = d.txnId;
                  if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                  if (d.usage) assistantTurn.usage = d.usage;
                  if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                  if (d.hostId) assistantTurn.hostId = d.hostId;
                  if (d.aborted) assistantTurn.aborted = true;
                  if (d.artifactDraft) assistantTurn.artifactDraft = d.artifactDraft;
                  if (Array.isArray(d.permissionDenials) && d.permissionDenials.length > 0) assistantTurn.permissionDenials = d.permissionDenials;
                  if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                    const curTxt = String(assistantTurn.text || '').trim();
                    const nextTxt = d.assistantText.trim();
                    if (!curTxt || (nextTxt.startsWith(curTxt) && nextTxt.length > curTxt.length)) assistantTurn.text = nextTxt;
                  }
                } catch {}
                if (!assistantTurn.artifactDraft && assistantTurn.text) {
                  const parsedDraft = extractInlineArtifactDraftFromText(assistantTurn.text);
                  if (parsedDraft) assistantTurn.artifactDraft = parsedDraft;
                }
                if (!String(assistantTurn.text || '').trim()) {
                  if (assistantTurn.stopReason === 'permission_denied') {
                    assistantTurn.text = '当前只读模式下该操作触发了权限边界，未产出直接正文；可点击下方「授权并续跑」或在输入框改问只读分析问题。';
                  } else if (!assistantTurn.aborted) {
                    assistantTurn.text = '本轮引擎已结束但未返回可见正文，请重试或切换执行引擎。';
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
              if (!res.routed) return;
              if (typeof apiJson === 'function') {
                const [cRes, tRes] = await Promise.all([
                  apiJson(`/api/studio/clarify-state?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
                  apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => null),
                ]);
                if (cRes?.ok !== false && cRes) {
                  dlg.clarifyStateByRepo[curRepoId] = cRes;
                  if (cRes.clarify) dlg.clarifyDraftByRepo[curRepoId] = cRes.clarify;
                }
                if (tRes?.ok !== false && tRes) dlg.txnsByRepo[curRepoId] = tRes;
              }
              if (liveBucket.streamSeq !== myStreamSeq) return;
              opts.onSessionsChanged?.();
              await opts.onRefreshEnvAndRail?.();
              if (liveBucket.streamSeq !== myStreamSeq) return;
              if (isViewingBucket(res.bucket)) {
                dlg._forceScrollBottomOnce = true;
                rerenderDialogue();
                scrollDialogueStreamToBottom(host, streamEl, dlg, true);
              }
            },
          },
          onReconnecting({ attempt, maxRetries }) {
            const r = routeEvent(() => {});
            if (r.routed && r.isActiveSession) onToast?.(`流式连接暂时中断，正在携带断点自动续连（第 ${attempt}/${maxRetries} 次）…`, { tone: 'zinc', durationMs: 2200 });
          },
          onReconnected() {
            const r = routeEvent(() => {});
            if (r.routed && r.isActiveSession) onToast?.('流式连接已续连，继续接收输出', { tone: 'emerald', durationMs: 2000 });
          },
          onExhausted() {
            routeEvent((b, { isActiveSession }) => {
              if (b.eventSource === es) b.eventSource = null;
              if (dlg.eventSource === es) dlg.eventSource = null;
              b.streamingActive = false;
              b.activeRunId = null;
              assistantTurn.isStreaming = false;
              if (!assistantTurn.text) assistantTurn.text = '流式通道多次重连未恢复，请稍后重试。';
              if (isActiveSession) {
                clearStreamTicker();
                updateStreamTurn(true);
                onToast?.('流式通道重连已达上限，已保留已接收输出', { tone: 'warn' });
                rerenderDialogue();
              }
            });
          },
        });
        liveBucket.eventSource = es;
        if (isViewingBucket(liveBucket)) dlg.eventSource = es;
        return;
      }
      clearStreamTicker();
      liveBucket.streamingActive = false;
      liveBucket.activeRunId = null;
      if (isViewingBucket(liveBucket)) { dlg.streamingActive = false; dlg.activeRunId = null; }
      assistantTurn.isStreaming = false;
      assistantTurn.text = started?.reply || started?.message || `已接收指令并关联项目「${curRepoName}」上下文。`;
      opts.onSessionsChanged?.();
      rerenderDialogue();
    } catch (err) {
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
        onToast?.(err?.message || '当前仓库已有另一可写执行运行中，请等待完成或改用只读探讨/冷读审阅', { tone: 'warn' });
        if (isActiveErr) rerenderDialogue();
        return;
      }
      if (status === 409 && code === 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED') {
        dropPendingPair();
        const clientCheck = inspectClientChatSensitivity(safePrompt);
        if (!fromOverride) setSessionDraftText(dlg, curRepoId, targetSid, safePrompt);
        openRedactionModal(safePrompt, clientCheck, sendExtra, fromOverride, err?.payload);
        onToast?.(err?.message || '检测到敏感信息，请确认脱敏版本后再发送', { tone: 'warn' });
        if (isActiveErr) rerenderDialogue();
        return;
      }
      assistantTurn.isStreaming = false;
      assistantTurn.failed = true;
      if (!fromOverride && !String(getSessionDraftText(dlg, curRepoId, targetSid) || '').trim()) {
        setSessionDraftText(dlg, curRepoId, targetSid, safePrompt);
      }
      assistantTurn.text = `发送对话失败（已为你保留输入草稿）：${err?.message || '请确认本机 CLI 与后端服务状态'}`;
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
    if (!prompt || curBucket.streamingActive || dlg.streamingActive) return;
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
  dlg._triggerDialogueSend = (overridePrompt, sendExtra = {}) => triggerSend(overridePrompt, sendExtra);

  const reviewGate = computeActiveReviewGateState(state, state?.snap || null, curRepoId);
  const activePrefill = (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId)
    ? dlg.pendingExecPrefill
    : null;
  const repoTurnsNow = Array.isArray(dlg.turnsByRepo?.[curRepoId]) ? dlg.turnsByRepo[curRepoId] : [];
  const lastExecTurnProfile = [...repoTurnsNow].reverse().find(
    t => t && (t.toolProfile === 'code_and_test' || t.toolProfile === 'doc_edit'),
  )?.toolProfile || null;
  dlg.execProfileByRepo = dlg.execProfileByRepo || {};
  const rawExecProfile = activePrefill?.toolProfile
    || (activeMeta?.toolProfile === 'code_and_test' || activeMeta?.toolProfile === 'doc_edit' ? activeMeta.toolProfile : null)
    || dlg.execProfileByRepo[curRepoId]
    || lastExecTurnProfile
    || 'doc_edit';
  const resolvedExecProfile = reviewGate.blocked ? 'doc_edit' : rawExecProfile;
  dlg.execProfileByRepo[curRepoId] = resolvedExecProfile;

  const execProfileToggleBtn = testBtn(
    resolvedExecProfile === 'code_and_test' ? '范围：代码与测试' : '范围：文档编辑',
    'clean-acp-exec-profile-toggle-btn',
    'st-btn st-btn-xs',
    () => {
      if (reviewGate.blocked) {
        const missingCnt = reviewGate.missingIndependentReceiptCount || 0;
        const pendingCnt = reviewGate.blockingCount || reviewGate.unresolvedAnnotations;
        const msg = missingCnt > 0
          ? `尚缺 ${missingCnt} 篇异构独立审阅收据，请展开下方「发起零历史冷读异构审阅」归档收据后再解锁「代码与测试」`
          : `本轮尚有 ${pendingCnt} 项方案未审阅签收，暂仅允许「文档编辑」范围，完成 ② 方案审阅后自动解锁「代码与测试」`;
        onToast?.(msg, { tone: 'warn' });
        return;
      }
      const next = dlg.execProfileByRepo[curRepoId] === 'code_and_test' ? 'doc_edit' : 'code_and_test';
      dlg.execProfileByRepo[curRepoId] = next;
      if (dlg.activeSessionMetaByRepo?.[curRepoId]) {
        dlg.activeSessionMetaByRepo[curRepoId] = { ...dlg.activeSessionMetaByRepo[curRepoId], toolProfile: next };
      }
      if (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) {
        dlg.pendingExecPrefill = { ...dlg.pendingExecPrefill, toolProfile: next };
      }
      rerenderDialogue();
    },
    !writable || Boolean(dlg.streamingActive) || reviewGate.blocked,
  );
  execProfileToggleBtn.title = reviewGate.blocked
    ? ((reviewGate.missingIndependentReceiptCount || 0) > 0
      ? `尚缺 ${reviewGate.missingIndependentReceiptCount} 篇异构独立审阅收据，暂锁定为「文档编辑」范围；请展开下方冷读审阅归档收据后解锁「代码与测试」`
      : `本轮尚有 ${reviewGate.blockingCount || reviewGate.unresolvedAnnotations} 项方案未审阅签收，暂锁定为「文档编辑」范围；请先前往阶段②审阅并完成签收后再解锁「代码与测试」`)
    : '切换「受控改码」权限范围：文档编辑（仅改文档/制品）或代码与测试（开放源码与测试命令）';
  execProfileToggleBtn.hidden = Boolean(dlg.streamingActive) || !writable;
  execProfileToggleBtn.classList?.toggle('hidden', Boolean(dlg.streamingActive) || !writable);

  const sendBtn = testBtn('分析并生成方案预览', 'clean-acp-send-btn', 'st-btn st-btn-send', () => {
    dlg.pendingExecPrefill = null;
    void triggerSend();
  }, !writable || Boolean(dlg.streamingActive));
  sendBtn.setAttribute('data-dispatch', 'think');
  const execBtn = testBtn('启动受控改码', 'clean-acp-exec-btn', 'st-btn st-btn-secondary', () => {
    const prefill = (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) ? dlg.pendingExecPrefill : null;
    dlg.pendingExecPrefill = null;
    const chosenProfile = reviewGate.blocked
      ? 'doc_edit'
      : (dlg.execProfileByRepo[curRepoId] || prefill?.toolProfile || 'doc_edit');
    void triggerSend(null, {
      dispatchTier: 'exec',
      toolProfile: chosenProfile,
      ...(prefill?.role ? { role: prefill.role } : {}),
      ...(prefill?.anchor ? { anchor: prefill.anchor } : {}),
      ...(prefill?.title ? { title: prefill.title } : {}),
    });
  }, !writable || Boolean(dlg.streamingActive));
  execBtn.title = writable
    ? '按当前所选权限范围执行改码任务，并生成改动事务供确认或回滚'
    : '当前为只读模式（--readonly），无法启动改码操作';
  execBtn.setAttribute('data-dispatch', 'exec');

  const hideDevExecFold = !writable || Boolean(dlg.streamingActive);
  const devExecFold = mk('details', null, 'st-dev-exec-fold');
  devExecFold.setAttribute('data-testid', 'clean-acp-dev-exec-fold');
  devExecFold.hidden = hideDevExecFold;
  devExecFold.classList?.toggle('hidden', hideDevExecFold);
  devExecFold.open = Boolean(activePrefill) || dlg.execProfileByRepo?.[curRepoId] === 'code_and_test';
  devExecFold.append(
    mk('summary', '受控改码 ▾'),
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
    sendBtn.title = '当前为只读模式（--readonly），不可发起对话或写入项目';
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

  const abortBtn = testBtn('停止并改写', 'clean-acp-abort-btn', 'st-btn st-btn-amber clean-acp-abort-btn', async () => {
    const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
    const curBucket = ensureSessionBucket(dlg, curRepoId, curSid);
    curBucket.streamSeq = (Number(curBucket.streamSeq) || 0) + 1;
    dlg.streamSeq = curBucket.streamSeq;
    clearStreamTicker();
    if (curBucket.eventSource) { try { curBucket.eventSource.close(); } catch {} curBucket.eventSource = null; }
    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
    const runIdToAbort = curBucket.activeRunId || dlg.activeRunId;
    curBucket.streamingActive = false;
    curBucket.activeRunId = null;
    dlg.streamingActive = false;
    dlg.activeRunId = null;
    const repoTurns = Array.isArray(curBucket.turns) ? curBucket.turns : [];
    for (const turn of repoTurns) {
      if (turn && turn.isStreaming) {
        if (turn.startedAt) {
          turn.thoughtSeconds = Math.max(0.3, (Date.now() - turn.startedAt) / 1000).toFixed(1);
        }
        turn.isStreaming = false;
        turn.aborted = true;
      }
    }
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
      await apiPost('/api/studio/sessions/abort', { sessionId: curSid, runId: runIdToAbort }).catch(() => null);
    }
    onToast?.('已停止当前输出，输入框已恢复可直接改写继续发送', { tone: 'amber' });
  });
  abortBtn.hidden = !dlg.streamingActive;
  abortBtn.classList?.toggle('hidden', !dlg.streamingActive);

  const compFooter = mk('div', null, 'st-composer-footer-bar');
  compFooter.append(
    mk(
      'span',
      writable
        ? (activePrefill
          ? '已为你准备好改码指令，核对后请点右侧「受控改码」内的执行按钮启动'
          : '直接输入你的想法，按 Enter 分析并生成方案预览；Shift+Enter 换行，输入 @ 可引用项目文件')
        : '当前为只读浏览模式（--readonly），对话发送已禁用；可前往 ② 方案设计逐篇查阅并记录本地返工清单',
      'st-composer-legend',
    ),
    (() => {
      const btnPair = mk('div', null, 'st-graph-controls');
      btnPair.append(sendBtn, devExecFold, abortBtn);
      return btnPair;
    })(),
  );
  compWrap.append(compTa, compFooter);

  const clarifyFoldCardEl = renderClarifyHealthBar(doc, {
    dlg,
    opts,
    curRepoId,
    writable,
    apiPost,
    onToast,
    onRerender: rerenderDialogue,
    onSendQuickPrompt: label => triggerSend(label, { dispatchTier: 'think', role: 'clarify' }),
    onTriggerBuild: () => triggerSend(
      '四维澄清与红线数值已确认，请按当前口径生成初版需求/设计制品并运行样例试跑验证。',
      { dispatchTier: 'exec', toolProfile: 'doc_edit', role: 'build', title: `生成初版：${curRepoName}` },
    ),
    lpDimMap,
    confirmedDims,
  });

  if (!writable) {
    refs.composerTa = null;
    refs.mentionsPopover = null;
    return {
      triggerSend: async () => {},
      nodes: [clarifyFoldCardEl],
    };
  }

  const nodes = [mPop, compWrap, clarifyFoldCardEl];
  if (dlg.redactionModal) {
    const redModal = renderChatRedactionModal(doc, {
      dlg,
      onConfirmSend: maskedText => {
        const modalSnap = dlg.redactionModal;
        dlg.redactionModal = null;
        const currentSessionId = dlg.activeSessionByRepo?.[curRepoId] || dlg.activeSessionId || null;
        const boundRepoId = modalSnap?.boundRepoId ?? null;
        const boundSessionId = modalSnap?.boundSessionId ?? null;
        if (!modalSnap || boundRepoId !== (curRepoId ?? null) || boundSessionId !== currentSessionId) {
          onToast?.('会话已切换，已取消原待发送请求', { tone: 'warn' });
          rerenderDialogue();
          return;
        }
        void dispatchSendPrompt(maskedText, modalSnap.boundSendExtra || {}, {
          fromOverride: Boolean(modalSnap.fromOverride),
        });
      },
      onCancel: () => {
        dlg.redactionModal = null;
        rerenderDialogue();
      },
    });
    if (redModal) nodes.push(redModal);
  }

  return { triggerSend, nodes };
}
