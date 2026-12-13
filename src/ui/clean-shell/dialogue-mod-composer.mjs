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
import { createDom } from './shared-dom.mjs';
import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';
import {
  extractErrorCodeAndStatus,
  resolveEnvData,
} from './state-and-tree.mjs';
import {
  renderChatRedactionModal,
  renderClarifyHealthBar,
} from './dialogue-clarify-eval-cards.mjs';
import { scrollDialogueStreamToBottom } from './dialogue-mod-runtime.mjs';
import { extractInlineArtifactDraftFromText } from './dialogue-mod-draft-card.mjs';
import { renderMentionsListInPlace } from './dialogue-mod-tree-and-mentions.mjs';

export function renderDialogueComposerAndClarify(doc, {
  host,
  state,
  dlg,
  opts,
  curRepoId,
  curRepoName,
  writable,
  activeMeta,
  activeHostId,
  treeEntries,
  getTreeEntries,
  refs,
  streamEl,
  lpDimMap,
  confirmedDims,
  clearStreamTicker,
  startStreamTicker,
  apiJson,
  apiPost,
  onToast,
  rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);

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
    ? '描述任务目标、规则修订，或键入 @ 引用项目文件…'
    : '当前处于只读浏览模式（--readonly），仅可浏览项目资料与记录本地返工清单';
  compTa.disabled = !writable;
  compTa.value = dlg.composerText || '';
  refs.composerTa = compTa;

  compTa.addEventListener('input', async () => {
    dlg.composerText = compTa.value;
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

  const dispatchSendPrompt = async (safePrompt, sendExtra = {}, { fromOverride = false } = {}) => {
    if (!safePrompt || dlg.streamingActive) return;
    const nowMs = Date.now();
    if (dlg._lastSendSig === safePrompt && nowMs - (dlg._lastSendAt || 0) < 900) return;
    dlg._lastSendSig = safePrompt;
    dlg._lastSendAt = nowMs;
    dlg._userScrolledUp = false;
    dlg._forceScrollBottomOnce = true;
    dlg.activeToolDrawer = null;
    if (!Array.isArray(dlg.turnsByRepo[curRepoId])) dlg.turnsByRepo[curRepoId] = [];
    const curTurns = dlg.turnsByRepo[curRepoId];
    const derivedFirstTitle = (() => {
      const cleanFirst = safePrompt.replace(/\s+/g, ' ').trim();
      return cleanFirst.length > 14 ? `${cleanFirst.slice(0, 14)}…` : cleanFirst;
    })();
    const hasGenericSessionTitle = !activeMeta.title || /^(项目构想|新构想会话|协作会话|构想)$/.test(String(activeMeta.title).trim());
    const resolvedTitle = sendExtra.title || (hasGenericSessionTitle && curTurns.length === 0 ? derivedFirstTitle : activeMeta.title) || derivedFirstTitle;
    const userTurn = { id: `u-${nowMs}`, role: 'user', text: safePrompt };
    const assistantTurn = {
      id: `a-${nowMs}`,
      role: 'assistant',
      thought: '正在检索项目目录与业务上下文…',
      thoughtIsPlaceholder: true,
      startedAt: nowMs,
      thoughtSeconds: '0.3',
      text: '',
      userPrompt: safePrompt,
      dispatchTier: sendExtra.dispatchTier || 'think',
      ...(Array.isArray(sendExtra.backfillModuleIds) && sendExtra.backfillModuleIds.length > 0
        ? { backfillModuleIds: [...sendExtra.backfillModuleIds] }
        : {}),
      ...(sendExtra.suppressFallbackDraft ? { suppressFallbackDraft: true } : {}),
      isStreaming: true,
      hostId: sendExtra.hostId || activeHostId || 'auto',
    };
    curTurns.push(userTurn, assistantTurn);
    dlg.readinessExpanded = false;
    dlg.unconfGuideUserExpanded = false;
    dlg.historyPopoverOpen = false;
    if (!fromOverride) {
      dlg.composerText = '';
      if (compTa) compTa.value = '';
    }
    dlg.mentionsOpen = false;
    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
    const myStreamSeq = (dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1);
    dlg.streamingActive = true;
    startStreamTicker(assistantTurn, myStreamSeq);
    rerenderDialogue();
    scrollDialogueStreamToBottom(host, streamEl, dlg, true);

    try {
      const envData = resolveEnvData(opts, state, dlg);
      const started = typeof apiPost === 'function'
        ? await apiPost('/api/studio/sessions/send', {
            repo: curRepoId,
            sessionId: dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || undefined,
            hostId: sendExtra.hostId || envData?.preferredHostId || 'auto',
            dispatchTier: sendExtra.dispatchTier || 'think',
            ...(sendExtra.toolProfile ? { toolProfile: sendExtra.toolProfile } : {}),
            ...(Array.isArray(sendExtra.backfillModuleIds) && sendExtra.backfillModuleIds.length > 0
              ? { backfillModuleIds: sendExtra.backfillModuleIds }
              : {}),
            role: sendExtra.role || activeMeta.role || undefined,
            anchor: sendExtra.anchor || activeMeta.anchor || undefined,
            title: resolvedTitle,
            reviewTargets: Array.isArray(sendExtra.reviewTargets) ? sendExtra.reviewTargets : undefined,
            prompt: safePrompt,
            message: safePrompt,
          })
        : { ok: true, localEcho: true };
      if (dlg.streamSeq !== myStreamSeq || !dlg.streamingActive) {
        assistantTurn.isStreaming = false;
        assistantTurn.aborted = true;
        if (typeof apiPost === 'function' && started?.runId) {
          void apiPost('/api/studio/sessions/abort', {
            sessionId: started?.sessionId || dlg.activeSessionId,
            runId: started.runId,
          }).catch(() => null);
        }
        rerenderDialogue();
        return;
      }
      dlg.activeRunId = started?.runId || null;
      if (started?.sessionId) {
        dlg.activeSessionId = started.sessionId;
        dlg.activeSessionByRepo[curRepoId] = started.sessionId;
        dlg.activeSessionMetaByRepo[curRepoId] = {
          ...activeMeta,
          sessionId: started.sessionId,
          hostId: started.hostId || sendExtra.hostId || activeHostId,
          ...(sendExtra.anchor ? { anchor: sendExtra.anchor } : {}),
          title: resolvedTitle,
        };
      }
      assistantTurn.serverSessionId = dlg.activeSessionId;
      if (started?.hostId) assistantTurn.hostId = started.hostId;
      if (Number.isInteger(started?.turnIndex)) assistantTurn.serverTurnIndex = started.turnIndex;

      if (started?.streamUrl && typeof EventSource !== 'undefined') {
        if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} }
        const updateStreamTurn = isFinal => {
          const renderer = dlg.turnRenderers.get(assistantTurn.id);
          if (renderer) renderer.update(assistantTurn.text, { isFinal });
          scrollDialogueStreamToBottom(host, streamEl, dlg, false);
        };
        const es = createResilientEventSource(started.streamUrl, {
          events: {
            thought_delta(ev) {
              if (dlg.streamSeq !== myStreamSeq) return;
              try {
                const d = JSON.parse(ev.data || '{}');
                const piece = String(d.delta ?? d.deltaText ?? '');
                if (piece) {
                  if (assistantTurn.thoughtIsPlaceholder) {
                    assistantTurn.thought = piece;
                    assistantTurn.thoughtIsPlaceholder = false;
                  } else {
                    assistantTurn.thought = `${assistantTurn.thought}${piece}`;
                  }
                }
                const thEl = host.querySelector?.(`[data-clean-thought-body="${assistantTurn.id}"]`);
                if (thEl) thEl.textContent = assistantTurn.thought;
                scrollDialogueStreamToBottom(host, streamEl, dlg, false);
              } catch {}
            },
            message_delta(ev) {
              if (dlg.streamSeq !== myStreamSeq) return;
              try {
                const d = JSON.parse(ev.data || '{}');
                const piece = String(d.delta ?? d.deltaText ?? '');
                if (piece) {
                  assistantTurn.text = `${assistantTurn.text}${piece}`;
                  updateStreamTurn(false);
                }
              } catch {}
            },
            permission_denied(ev) {
              if (dlg.streamSeq !== myStreamSeq) return;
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
            },
            tool_call(ev) {
              if (dlg.streamSeq !== myStreamSeq) return;
              try {
                const d = JSON.parse(ev.data || '{}');
                const toolName = String(d.toolName || d.name || 'tool');
                const target = String(d.sanitizedTarget || d.target || '').trim();
                const line = `[工具调用] ${toolName}${target ? `：${target}` : ''}（执行中）`;
                if (assistantTurn.thoughtIsPlaceholder) {
                  assistantTurn.thought = line;
                  assistantTurn.thoughtIsPlaceholder = false;
                } else if (!String(assistantTurn.thought || '').includes(line)) {
                  assistantTurn.thought = `${assistantTurn.thought ? `${assistantTurn.thought}\n` : ''}${line}`;
                }
                const thEl = host.querySelector?.(`[data-clean-thought-body="${assistantTurn.id}"]`);
                if (thEl) thEl.textContent = assistantTurn.thought;
                scrollDialogueStreamToBottom(host, streamEl, dlg, false);
              } catch {}
            },
            tool_call_update(ev) {
              if (dlg.streamSeq !== myStreamSeq) return;
              try {
                const d = JSON.parse(ev.data || '{}');
                const toolName = String(d.toolName || d.name || 'tool');
                const status = String(d.status || 'done');
                const preview = String(d.outputPreview || '').trim();
                const line = `[工具完成] ${toolName}（${status}）${preview ? `：${preview.slice(0, 120)}` : ''}`;
                if (assistantTurn.thoughtIsPlaceholder) {
                  assistantTurn.thought = line;
                  assistantTurn.thoughtIsPlaceholder = false;
                } else {
                  assistantTurn.thought = `${assistantTurn.thought ? `${assistantTurn.thought}\n` : ''}${line}`;
                }
                const thEl = host.querySelector?.(`[data-clean-thought-body="${assistantTurn.id}"]`);
                if (thEl) thEl.textContent = assistantTurn.thought;
                scrollDialogueStreamToBottom(host, streamEl, dlg, false);
              } catch {}
            },
            async turn_complete(ev) {
              if (dlg.streamSeq !== myStreamSeq) return;
              try {
                const d = JSON.parse(ev.data || '{}');
                if (d.txnId) assistantTurn.txnId = d.txnId;
                if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                if (d.usage) assistantTurn.usage = d.usage;
                if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                if (d.hostId) assistantTurn.hostId = d.hostId;
                if (d.aborted) assistantTurn.aborted = true;
                if (d.artifactDraft) assistantTurn.artifactDraft = d.artifactDraft;
                if (Array.isArray(d.permissionDenials) && d.permissionDenials.length > 0) {
                  assistantTurn.permissionDenials = d.permissionDenials;
                }
                if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                  const curTxt = String(assistantTurn.text || '').trim();
                  const nextTxt = d.assistantText.trim();
                  if (!curTxt || (nextTxt.startsWith(curTxt) && nextTxt.length > curTxt.length)) {
                    assistantTurn.text = nextTxt;
                  }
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
              if (dlg.eventSource === es) dlg.eventSource = null;
              clearStreamTicker();
              if (assistantTurn.startedAt) {
                assistantTurn.thoughtSeconds = Math.max(0.3, (Date.now() - assistantTurn.startedAt) / 1000).toFixed(1);
              }
              dlg.streamingActive = false;
              assistantTurn.isStreaming = false;
              updateStreamTurn(true);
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
              if (dlg.streamSeq !== myStreamSeq) return;
              opts.onSessionsChanged?.();
              await opts.onRefreshEnvAndRail?.();
              if (dlg.streamSeq !== myStreamSeq) return;
              dlg._forceScrollBottomOnce = true;
              rerenderDialogue();
              scrollDialogueStreamToBottom(host, streamEl, dlg, true);
            },
          },
          onReconnecting({ attempt, maxRetries }) {
            if (dlg.streamSeq !== myStreamSeq) return;
            onToast?.(`流式连接暂时中断，正在携带断点自动续连（第 ${attempt}/${maxRetries} 次）…`, { tone: 'zinc', durationMs: 2200 });
          },
          onReconnected() {
            if (dlg.streamSeq !== myStreamSeq) return;
            onToast?.('流式连接已续连，继续接收输出', { tone: 'emerald', durationMs: 2000 });
          },
          onExhausted() {
            if (dlg.streamSeq !== myStreamSeq) return;
            if (dlg.eventSource === es) dlg.eventSource = null;
            clearStreamTicker();
            dlg.streamingActive = false;
            assistantTurn.isStreaming = false;
            updateStreamTurn(true);
            if (!assistantTurn.text) assistantTurn.text = '流式通道多次重连未恢复，请稍后重试。';
            onToast?.('流式通道重连已达上限，已保留已接收输出', { tone: 'warn' });
            rerenderDialogue();
          },
        });
        dlg.eventSource = es;
        return;
      }
      clearStreamTicker();
      dlg.streamingActive = false;
      assistantTurn.isStreaming = false;
      assistantTurn.text = started?.reply || started?.message || `已接收指令并关联项目「${curRepoName}」上下文。`;
      opts.onSessionsChanged?.();
      rerenderDialogue();
    } catch (err) {
      clearStreamTicker();
      dlg._lastSendSig = '';
      dlg._lastSendAt = 0;
      if (dlg.streamSeq !== myStreamSeq) {
        assistantTurn.isStreaming = false;
        return;
      }
      dlg.streamingActive = false;
      const { status, code } = extractErrorCodeAndStatus(err);
      if (status === 409 && code === 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED') {
        const uIdx = curTurns.indexOf(userTurn);
        if (uIdx >= 0) curTurns.splice(uIdx, 1);
        const aIdx = curTurns.indexOf(assistantTurn);
        if (aIdx >= 0) curTurns.splice(aIdx, 1);
        const clientCheck = inspectClientChatSensitivity(safePrompt);
        if (!fromOverride && state?.repoId === curRepoId) dlg.composerText = safePrompt;
        dlg.redactionModal = {
          rawText: safePrompt,
          maskedText: err?.payload?.maskedText || clientCheck.maskedText,
          reasons: err?.payload?.reasons || clientCheck.reasons,
          reasonLabels: clientCheck.reasonLabels,
          tableColumns: clientCheck.tableColumns,
          sensitiveColumns: clientCheck.sensitiveColumns,
          selectedColKeys: clientCheck.sensitiveColumns.map(c => c.key),
        };
        onToast?.(err?.message || '检测到敏感信息，请确认脱敏版本后再发送', { tone: 'warn' });
        rerenderDialogue();
        return;
      }
      assistantTurn.isStreaming = false;
      assistantTurn.failed = true;
      if (!fromOverride && state?.repoId === curRepoId && !String(dlg.composerText || '').trim()) {
        dlg.composerText = safePrompt;
      }
      assistantTurn.text = `发送对话失败（已为你保留输入草稿）：${err?.message || '请确认本机 CLI 与后端服务状态'}`;
      onToast?.(assistantTurn.text, { tone: 'error' });
      rerenderDialogue();
    }
  };

  const triggerSend = async (overridePrompt = null, sendExtra = {}) => {
    const fromOverride = overridePrompt !== null && overridePrompt !== undefined;
    const prompt = String(overridePrompt ?? compTa.value ?? dlg.composerText ?? '').trim();
    if (!prompt || dlg.streamingActive) return;
    const isIntranetTier = state?.navState?.securityTier === 'intranet' || state?.navState?.securityTier === 'intranet_private';
    if (!isIntranetTier) {
      const sensCheck = inspectClientChatSensitivity(prompt);
      if (sensCheck.intercepted) {
        if (!fromOverride) dlg.composerText = prompt;
        dlg.redactionModal = {
          rawText: prompt,
          maskedText: sensCheck.maskedText,
          reasons: sensCheck.reasons,
          reasonLabels: sensCheck.reasonLabels,
          tableColumns: sensCheck.tableColumns,
          sensitiveColumns: sensCheck.sensitiveColumns,
          selectedColKeys: sensCheck.sensitiveColumns.map(c => c.key),
        };
        rerenderDialogue();
        return;
      }
    }
    await dispatchSendPrompt(prompt, sendExtra, { fromOverride });
  };
  dlg._triggerDialogueSend = (overridePrompt, sendExtra = {}) => triggerSend(overridePrompt, sendExtra);

  const sendBtn = testBtn('发送', 'clean-acp-send-btn', 'st-btn st-btn-send', () => { void triggerSend(); }, !writable || Boolean(dlg.streamingActive));
  const execBtn = testBtn('受控执行', 'clean-acp-exec-btn', 'st-btn st-btn-secondary', () => {
    void triggerSend(null, { dispatchTier: 'exec', toolProfile: 'doc_edit' });
  }, !writable || Boolean(dlg.streamingActive));
  execBtn.title = writable
    ? '以受控执行模式（exec / accept-edits）运行本轮构想，支持按确认或工作树写盘'
    : '当前为只读模式（--readonly），无法触发受控执行';
  execBtn.setAttribute('data-dispatch', 'exec');

  const syncSendBtnVisual = () => {
    const hasInputText = String(compTa.value || '').trim().length > 0;
    const isDisabled = !writable || Boolean(dlg.streamingActive);
    sendBtn.disabled = isDisabled;
    execBtn.disabled = isDisabled;
    sendBtn.className = (!isDisabled && hasInputText)
      ? 'st-btn st-btn-send st-btn-install-cta'
      : (isDisabled ? 'st-btn st-btn-send st-btn-disabled-neutral' : 'st-btn st-btn-send');
  };
  if (!writable) {
    sendBtn.title = '当前为只读模式（--readonly），不可发起对话或写入项目';
  }
  syncSendBtnVisual();
  compTa.addEventListener('input', syncSendBtnVisual);
  compTa.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !dlg.mentionsOpen) {
      ev.preventDefault?.();
      if (writable && String(compTa.value || '').trim()) void triggerSend();
    }
  });
  sendBtn.setAttribute('data-dispatch', 'think');
  sendBtn.hidden = Boolean(dlg.streamingActive);
  sendBtn.classList?.toggle('hidden', Boolean(dlg.streamingActive));
  execBtn.hidden = Boolean(dlg.streamingActive) || !writable;
  execBtn.classList?.toggle('hidden', Boolean(dlg.streamingActive) || !writable);

  const abortBtn = testBtn('停止并改写', 'clean-acp-abort-btn', 'st-btn st-btn-amber clean-acp-abort-btn', async () => {
    dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
    clearStreamTicker();
    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
    dlg.streamingActive = false;
    const runIdToAbort = dlg.activeRunId;
    dlg.activeRunId = null;
    const repoTurns = Array.isArray(dlg.turnsByRepo?.[curRepoId]) ? dlg.turnsByRepo[curRepoId] : [];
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
      await apiPost('/api/studio/sessions/abort', { sessionId: dlg.activeSessionId, runId: runIdToAbort }).catch(() => null);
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
        ? '「发送」仅做只读探讨（Enter），「受控执行」可生成草稿并预览确认；Shift+Enter 换行，@ 引用文件'
        : '当前为只读浏览模式（--readonly），对话发送已禁用；可前往 ② 方案设计逐篇查阅并记录本地返工清单',
      'st-composer-legend',
    ),
    (() => {
      const btnPair = mk('div', null, 'st-graph-controls');
      btnPair.append(sendBtn, execBtn, abortBtn);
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
      { dispatchTier: 'exec', role: 'build', title: `生成初版：${curRepoName}` },
    ),
    lpDimMap,
    confirmedDims,
  });

  const nodes = [mPop, compWrap, clarifyFoldCardEl];
  if (dlg.redactionModal) {
    const redModal = renderChatRedactionModal(doc, {
      dlg,
      onConfirmSend: maskedText => {
        dlg.redactionModal = null;
        void dispatchSendPrompt(maskedText);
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
