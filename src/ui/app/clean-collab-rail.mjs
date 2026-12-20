// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-029
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段②至⑤桌面端右侧常驻协作对话栏、窄屏底置追问条与 76% 上拉抽屉（零 innerHTML、双键强隔离）

import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { hasValidSelectedRepo } from '../clean-shell/shared-dom.mjs';
import {
  captureBoundRedactionSendExtra,
  ensureSessionBucket,
  getSessionDraftText,
  normalizeSessionSlotId,
  reconcileStartedSessionBucket,
  routeStreamPayloadToBucket,
  setSessionDraftText,
  shouldTriggerChatSendKeydown,
} from '../clean-shell/dialogue-mod-composer-keys.mjs';
import { extractInlineArtifactDraftFromText } from '../clean-shell/dialogue-mod-draft-card.mjs';
import { resolveBoundModelForTier } from '../clean-shell/dialogue-review-and-compact.mjs';
import { inspectClientChatSensitivity } from '../clean-shell/sensitivity-guard.mjs';
import { extractErrorCodeAndStatus, formatStudioHostLabel } from '../clean-shell/state-and-tree.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { StreamingBlockRenderer } from '../rich-content-sanitized-mount.mjs';
import { createResilientEventSource, createStatusBadgeNode } from '../tri-shell-state.mjs';
import { apiJson, apiJsonWithSilentCsrf, showStudioToast } from './api-and-feedback.mjs';
import { appActions, el, state } from './state-and-dom.mjs';

const COLLAB_STAGE_TABS = new Set(['requirements', 'graph', 'orchestration', 'tests', 'release']);
const STAGE_ANCHOR_LABELS = Object.freeze({
  requirements: '方案设计',
  graph: '制品图谱',
  orchestration: '开发与任务',
  tests: '测试与验证',
  release: '试用与发布',
});
const STAGE_QUICK_PROMPTS = Object.freeze({
  requirements: ['帮我梳理当前需求条目还有哪些边界未覆盖？', '当前待审文档的核心变更点是什么？'],
  graph: ['请解读当前制品图谱的关键依赖路径与缺口', '哪些节点存在版本锁漂移需要优先核对？'],
  orchestration: ['当前阶段有哪些开发任务适合下一步推进？', '帮我排查未归属会话与规格任务的对应关系'],
  tests: ['帮我总结当前测试与门禁尚未通过的原因', '如果要补齐行为验证，优先覆盖哪几条场景？'],
  release: ['当前距离正式交付或分享包导出还差哪些核验项？', '帮我起草本轮变更的平实中文交付摘要'],
});

const railRenderers = new Map();
const drawerRenderers = new Map();
let railGeometryObserver = null;
let railGeometryFrame = 0;

function syncCollabRailViewportHeight(rail) {
  if (!rail || rail.hidden || typeof window === 'undefined') return;
  const top = typeof rail.getBoundingClientRect === 'function' ? rail.getBoundingClientRect().top : 0;
  const available = Math.max(180, Math.floor(window.innerHeight - top - 12));
  rail.style.setProperty('--st-collab-rail-available-h', `${available}px`);
}

function readCollabRailWidth(rail) {
  const width = typeof rail?.getBoundingClientRect === 'function'
    ? Math.round(rail.getBoundingClientRect().width)
    : 0;
  return width || 380;
}

function scheduleCollabRailViewportHeight(rail) {
  if (typeof requestAnimationFrame !== 'function') { syncCollabRailViewportHeight(rail); return; }
  if (railGeometryFrame) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(railGeometryFrame);
    railGeometryFrame = 0;
  }
  railGeometryFrame = requestAnimationFrame(() => {
    railGeometryFrame = 0;
    syncCollabRailViewportHeight(rail);
  });
}

function observeCollabRailViewportHeight(rail) {
  if (railGeometryObserver || typeof ResizeObserver !== 'function') return;
  railGeometryObserver = new ResizeObserver(() => scheduleCollabRailViewportHeight(rail));
  for (const node of [document.getElementById('st-main-canvas'), document.getElementById('st-banner-stack'), document.getElementById('cleanShellHost')]) {
    if (node) railGeometryObserver.observe(node);
  }
  window.addEventListener('resize', () => scheduleCollabRailViewportHeight(rail), { passive: true });
}

function readCollapsedPref() {
  if (typeof state.collabRailCollapsed === 'boolean') return state.collabRailCollapsed;
  try { state.collabRailCollapsed = typeof localStorage !== 'undefined' && localStorage.getItem('studio.collabRail.collapsed') === '1'; } catch {}
  return Boolean(state.collabRailCollapsed);
}

function readCollabWidthPref() {
  if (Number.isFinite(state.collabRailWidth) && state.collabRailWidth >= 260 && state.collabRailWidth <= 520) return state.collabRailWidth;
  try {
    const n = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('studio.collabRail.width')) : NaN;
    if (Number.isFinite(n) && n >= 260 && n <= 520) { state.collabRailWidth = Math.round(n); return state.collabRailWidth; }
  } catch {}
  return null;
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

async function sendCollabMessage(dlg, curRepoId, rawPrompt, sendExtra = {}, { fromOverride = false } = {}) {
  const prompt = String(rawPrompt ?? '').trim();
  if (!prompt || !state.writable || !curRepoId) return;
  const sidAtStart = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
  const startBucket = ensureSessionBucket(dlg, curRepoId, sidAtStart);
  if (startBucket.streamingActive) return;

  const isIntranet = state.navState?.securityTier === 'intranet' || state.navState?.securityTier === 'intranet_private';
  if (!isIntranet && !sendExtra._confirmedMasked) {
    const sens = inspectClientChatSensitivity(prompt);
    if (sens.intercepted) {
      if (!fromOverride) setSessionDraftText(dlg, curRepoId, sidAtStart, prompt);
      dlg._collabRedactionPending = { ...captureBoundRedactionSendExtra(sendExtra, curRepoId, dlg), maskedText: sens.maskedText, fromOverride: Boolean(fromOverride) };
      renderCleanCollabRail();
      return;
    }
  }
  dlg._collabRedactionPending = null;

  const nowMs = Date.now();
  const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || startBucket.meta || {};
  const cleanFirst = prompt.replace(/\s+/g, ' ').trim();
  const resolvedTitle = sendExtra.title || activeMeta.title || (cleanFirst.length > 14 ? `${cleanFirst.slice(0, 14)}…` : cleanFirst);
  const stageAnchor = sendExtra.anchor || activeMeta.anchor || { uid: `stage:${state.cleanTab || 'requirements'}`, title: STAGE_ANCHOR_LABELS[state.cleanTab] || '阶段协作' };
  const envData = state.env || state.envState || null;
  const tierSlot = (sendExtra.role || activeMeta.role) === 'review' ? 'review' : ((sendExtra.dispatchTier || 'think') === 'exec' ? 'exec' : 'explore');
  const boundSlot = resolveBoundModelForTier(state, tierSlot, envData?.preferredHostId || 'auto');
  const resolvedHost = sendExtra.hostId || boundSlot.hostId || envData?.preferredHostId || 'auto';
  const resolvedModel = sendExtra.modelId || activeMeta.modelId || boundSlot.modelId || undefined;

  const userTurn = { id: `u-${nowMs}`, role: 'user', text: prompt };
  const assistantToolProfile = sendExtra.toolProfile
    || ((sendExtra.dispatchTier || 'think') === 'exec' ? 'code_and_test' : 'readonly');
  const assistantTurn = { id: `a-${nowMs}`, role: 'assistant', thought: '正在结合当前阶段上下文分析…', thoughtIsPlaceholder: true, startedAt: nowMs, thoughtSeconds: '0.3', text: '', userPrompt: prompt, dispatchTier: sendExtra.dispatchTier || 'think', toolProfile: assistantToolProfile, runId: sendExtra.runId || null, isStreaming: true, hostId: resolvedHost };
  startBucket.turns.push(userTurn, assistantTurn);
  if (!fromOverride) { setSessionDraftText(dlg, curRepoId, sidAtStart, ''); syncDraftAcrossInputs(''); }
  if (startBucket.eventSource) { try { startBucket.eventSource.close(); } catch {} startBucket.eventSource = null; }
  const mySeq = (startBucket.streamSeq = (Number(startBucket.streamSeq) || 0) + 1);
  startBucket.streamingActive = true;
  dlg.streamingActive = true;
  renderCleanCollabRail();

  let targetSid = sidAtStart;
  try {
    const started = await apiJsonWithSilentCsrf('/api/studio/sessions/send', {
      repo: curRepoId,
      sessionId: sidAtStart || undefined,
      hostId: resolvedHost,
      ...(resolvedModel ? { modelId: resolvedModel } : {}),
      dispatchTier: sendExtra.dispatchTier || 'think',
      ...(sendExtra.toolProfile ? { toolProfile: sendExtra.toolProfile } : {}),
      role: sendExtra.role || activeMeta.role || undefined,
      anchor: stageAnchor,
      title: resolvedTitle,
      reviewTargets: Array.isArray(sendExtra.reviewTargets) ? sendExtra.reviewTargets : undefined,
      prompt,
      message: prompt,
    });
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
      if (started?.runId) void apiJsonWithSilentCsrf('/api/studio/sessions/abort', { sessionId: targetSid, runId: started.runId }).catch(() => null);
      renderCleanCollabRail();
      return;
    }
    assistantTurn.serverSessionId = targetSid;
    if (started?.hostId) assistantTurn.hostId = started.hostId;

    if (started?.streamUrl && typeof EventSource !== 'undefined') {
      const runId = started.runId || null;
      const route = applyFn => routeStreamPayloadToBucket(dlg, { repoId: curRepoId, sessionId: targetSid, runId, streamSeq: mySeq, applyFn });
      const es = createResilientEventSource(started.streamUrl, {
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
          turn_complete(ev) {
            const res = route(b => {
              try {
                const d = JSON.parse(ev.data || '{}');
                if (d.txnId) assistantTurn.txnId = d.txnId;
                if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                if (d.artifactDraft) assistantTurn.artifactDraft = d.artifactDraft;
                if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                  const cur = String(assistantTurn.text || '').trim();
                  const nxt = d.assistantText.trim();
                  if (!cur || (nxt.startsWith(cur) && nxt.length > cur.length)) assistantTurn.text = nxt;
                }
              } catch {}
              if (!assistantTurn.artifactDraft && assistantTurn.text) assistantTurn.artifactDraft = extractInlineArtifactDraftFromText(assistantTurn.text);
              if (!String(assistantTurn.text || '').trim() && !assistantTurn.aborted) assistantTurn.text = '本轮对话已完成，请查看输出或继续追问。';
              if (b.eventSource === es) b.eventSource = null;
              b.streamingActive = false;
              b.activeRunId = null;
              assistantTurn.isStreaming = false;
              if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
            });
            if (!res.routed) return;
            void appActions.loadStudioSessionsForRepo?.(curRepoId, { force: true });
            if (res.isActiveSession) renderCleanCollabRail();
          },
        },
        onExhausted() {
          route((b, { isActiveSession }) => {
            if (b.eventSource === es) b.eventSource = null;
            b.streamingActive = false;
            b.activeRunId = null;
            assistantTurn.isStreaming = false;
            if (!assistantTurn.text) assistantTurn.text = '流式连接多次重连未恢复，已保留已接收内容。';
            if (isActiveSession) renderCleanCollabRail();
          });
        },
      });
      liveBucket.eventSource = es;
      return;
    }
    liveBucket.streamingActive = false;
    dlg.streamingActive = false;
    assistantTurn.isStreaming = false;
    assistantTurn.text = started?.reply || started?.message || '已收到你的追问。';
    void appActions.loadStudioSessionsForRepo?.(curRepoId, { force: true });
    renderCleanCollabRail();
  } catch (err) {
    const { status, code } = extractErrorCodeAndStatus(err);
    startBucket.streamingActive = false;
    dlg.streamingActive = false;
    assistantTurn.isStreaming = false;
    if (status === 409 && (code === 'CONCURRENT_EXEC_BUSY' || code === 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED')) {
      const uIdx = startBucket.turns.indexOf(userTurn); if (uIdx >= 0) startBucket.turns.splice(uIdx, 1);
      const aIdx = startBucket.turns.indexOf(assistantTurn); if (aIdx >= 0) startBucket.turns.splice(aIdx, 1);
    } else {
      assistantTurn.failed = true;
      assistantTurn.text = `发送失败（已保留草稿）：${err?.message || '请检查执行引擎状态'}`;
    }
    if (!fromOverride) setSessionDraftText(dlg, curRepoId, sidAtStart, prompt);
    showStudioToast(err?.message || '发送协作消息失败', { tone: 'warn' });
    renderCleanCollabRail();
  }
}

function buildWaterfallStream(turns, rendererMap, scrollKey, activeClean, onPickQuickPrompt) {
  const stream = el('div', null, 'st-collab-rail-stream');
  stream.setAttribute('data-testid', scrollKey);
  stream.setAttribute('data-preserve-scroll', scrollKey);
  if (turns.length === 0) {
    const empty = el('div', null, 'st-collab-empty');
    empty.append(el('span', `当前位于「${STAGE_ANCHOR_LABELS[activeClean] || '协作阶段'}」，可随时就地追问或从左栏切换会话，不会跳离本页。`));
    const chips = el('div', null, 'st-collab-quick-chips');
    for (const q of (STAGE_QUICK_PROMPTS[activeClean] || STAGE_QUICK_PROMPTS.requirements)) {
      const chip = el('button', q, 'st-btn st-btn-xs');
      chip.type = 'button';
      chip.addEventListener('click', () => onPickQuickPrompt(q));
      chips.append(chip);
    }
    empty.append(chips);
    stream.append(empty);
    return stream;
  }
  for (const turn of turns) {
    const card = el('div', null, `st-collab-turn is-${turn.role || 'assistant'}`);
    const head = el('div', null, 'st-collab-turn-head');
    head.append(el('strong', turn.role === 'user' ? '我' : `助手 (${formatStudioHostLabel(turn.hostId || 'auto')})`));
    if (turn.role !== 'user') {
      head.append(createStatusBadgeNode(document, turn.isStreaming ? '输出中…' : (turn.aborted ? '已停止' : '已完成'), turn.isStreaming ? 'indigo' : 'zinc'));
    }
    const body = el('div', null, 'st-md-prose');
    if (turn.role === 'user') {
      body.textContent = turn.text || '';
    } else {
      let renderer = rendererMap.get(turn.id);
      if (!renderer || renderer.container !== body) {
        renderer = new StreamingBlockRenderer(body, { doc: document, turnId: turn.id, scrollContainer: stream, uiPacks: state.v8?.uiPacks || {}, onEnablePack: id => appActions.handleInstallOrEnablePack?.(id) });
        rendererMap.set(turn.id, renderer);
      }
      renderer.update(String(turn.text || ''), { isFinal: !turn.isStreaming });
    }
    card.append(head, body);
    stream.append(card);
  }
  return stream;
}

function buildComposerFooter(dlg, curRepoId, activeSid, activeBucket, { inputTestId, sendBtnTestId }) {
  const footer = el('div', null, 'st-collab-rail-footer');
  const activePrefill = (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) ? dlg.pendingExecPrefill : null;
  const redPending = dlg._collabRedactionPending;
  if (redPending && redPending.boundRepoId === curRepoId && normalizeSessionSlotId(redPending.boundSessionId) === activeBucket.sessionId) {
    const redBar = el('div', null, 'st-collab-empty');
    redBar.setAttribute('data-testid', 'collab-rail-redaction-confirm');
    const okBtn = el('button', '发送脱敏版', 'st-btn st-btn-xs');
    okBtn.type = 'button';
    okBtn.addEventListener('click', () => {
      const snap = dlg._collabRedactionPending; dlg._collabRedactionPending = null;
      if (snap) void sendCollabMessage(dlg, curRepoId, snap.maskedText, { ...(snap.boundSendExtra || {}), _confirmedMasked: true }, { fromOverride: snap.fromOverride });
    });
    const cancelBtn = el('button', '取消', 'st-btn st-btn-xs');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { dlg._collabRedactionPending = null; renderCleanCollabRail(); });
    const redBtns = el('div', null, 'st-collab-quick-chips');
    redBtns.append(okBtn, cancelBtn);
    redBar.append(el('span', '检测到敏感字段，确认以自动脱敏版本发送：'), redBtns);
    footer.append(redBar);
  }

  const ta = el('textarea', null, 'st-collab-rail-input');
  ta.rows = 2;
  ta.placeholder = activePrefill ? '核对下方修订指令后，点击「执行修订」按钮启动…' : '围绕当前页继续追问，Shift+Enter 换行…';
  ta.setAttribute('data-testid', inputTestId);
  ta.setAttribute('data-preserve-focus', inputTestId);
  ta.value = getSessionDraftText(dlg, curRepoId, activeSid);
  ta.addEventListener('input', () => { setSessionDraftText(dlg, curRepoId, activeSid, ta.value); syncDraftAcrossInputs(ta.value, ta); });
  ta.addEventListener('keydown', ev => {
    const isWrite = Boolean(activePrefill);
    if (shouldTriggerChatSendKeydown(ev, { mentionsOpen: false, isWriteAction: isWrite, hasBlockingModal: Boolean(dlg._collabRedactionPending) })) {
      ev.preventDefault();
      if (String(ta.value || '').trim()) void sendCollabMessage(dlg, curRepoId, ta.value);
    } else if (isWrite && (ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
      ev.preventDefault();
    }
  });

  const actions = el('div', null, 'st-collab-rail-actions');
  actions.append(el('span', activePrefill ? '写入需点击显式按钮启动' : 'Enter 发送 / Shift+Enter 换行', 'st-muted-xs'));
  const btnGroup = el('div', null, 'st-collab-rail-btn-group');
  if (activeBucket.streamingActive) {
    const abortBtn = el('button', '停止', 'st-btn st-btn-xs st-btn-amber');
    abortBtn.type = 'button';
    abortBtn.setAttribute('data-testid', 'collab-rail-abort-btn');
    abortBtn.addEventListener('click', async () => {
      activeBucket.streamSeq = (Number(activeBucket.streamSeq) || 0) + 1;
      if (activeBucket.eventSource) { try { activeBucket.eventSource.close(); } catch {} activeBucket.eventSource = null; }
      const runToAbort = activeBucket.activeRunId;
      activeBucket.streamingActive = false; activeBucket.activeRunId = null; dlg.streamingActive = false;
      for (const t of activeBucket.turns) { if (t?.isStreaming) { t.isStreaming = false; t.aborted = true; } }
      renderCleanCollabRail();
      if (runToAbort) await apiJsonWithSilentCsrf('/api/studio/sessions/abort', { sessionId: activeSid, runId: runToAbort }).catch(() => null);
    });
    btnGroup.append(abortBtn);
  } else {
    if (activePrefill) {
      const execBtn = el('button', '执行修订', 'st-btn st-btn-sm');
      execBtn.type = 'button';
      execBtn.setAttribute('data-testid', 'collab-rail-exec-btn');
      execBtn.setAttribute('data-dispatch', 'exec');
      execBtn.addEventListener('click', () => {
        const pf = dlg.pendingExecPrefill; dlg.pendingExecPrefill = null;
        void sendCollabMessage(dlg, curRepoId, ta.value, { dispatchTier: 'exec', toolProfile: pf?.toolProfile || 'doc_edit', role: pf?.role, anchor: pf?.anchor, title: pf?.title });
      });
      btnGroup.append(execBtn);
    }
    const sendBtn = el('button', '发送', 'st-btn st-btn-sm');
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
  if (!dlg.sessionHydratedByRepo[curRepoId] && !dlg.sessionHydratingByRepo[curRepoId]) {
    dlg.sessionHydratingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/explore/session?repo=${encodeURIComponent(curRepoId)}`).catch(() => null).then(sess => {
      dlg.sessionHydratedByRepo[curRepoId] = true; dlg.sessionHydratingByRepo[curRepoId] = false;
      if (sess?.ok && sess.sessionId && !dlg.activeSessionByRepo?.[curRepoId]) {
        appActions.hydrateCleanExploreSession?.(curRepoId, { replaceTurns: false })?.then(() => renderCleanCollabRail());
      }
    });
  }

  const activeSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
  const activeBucket = ensureSessionBucket(dlg, curRepoId, activeSid);
  const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || activeBucket.meta || {};
  const sessionTitle = String(activeMeta.title || '当前项目协作对话').trim();
  const anchorTitle = String(activeMeta.anchor?.title || STAGE_ANCHOR_LABELS[activeClean] || '阶段协作').trim();
  const isCollapsed = readCollapsedPref();
  const customW = readCollabWidthPref();

  if (dlg.pendingAnchorDispatch && dlg.pendingAnchorDispatch.repoId === curRepoId) {
    const p = dlg.pendingAnchorDispatch; dlg.pendingAnchorDispatch = null;
    if (p.autoSend && p.prompt && !activeBucket.streamingActive) {
      queueMicrotask(() => void sendCollabMessage(dlg, curRepoId, p.prompt, { dispatchTier: p.dispatchTier || 'think', toolProfile: p.toolProfile || undefined, role: p.role, hostId: p.hostId || undefined, anchor: p.anchor, title: p.title, reviewTargets: p.reviewTargets }, { fromOverride: true }));
    }
  }

  rail.hidden = false;
  rail.classList.toggle('is-collapsed', isCollapsed);
  if (!isCollapsed && customW) rail.style.setProperty('--st-collab-rail-w', `${customW}px`);
  else rail.style.removeProperty('--st-collab-rail-w');

  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();
    const resizer = el('div', null, 'st-collab-rail-resizer');
    resizer.setAttribute('data-testid', 'collab-rail-resizer');
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', '拖拽调节协作对话栏宽度');
    resizer.setAttribute('aria-valuemin', '260');
    resizer.setAttribute('aria-valuemax', '520');
    const applyRailWidth = nextWidth => {
      const nextW = Math.max(260, Math.min(520, Math.round(nextWidth)));
      state.collabRailWidth = nextW;
      rail.style.setProperty('--st-collab-rail-w', `${nextW}px`);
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
    const collapseBtn = el('button', isCollapsed ? '◂' : '收起 ▸', 'st-btn st-btn-xs');
    collapseBtn.type = 'button';
    collapseBtn.setAttribute('data-testid', 'collab-rail-collapse-btn');
    collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
    collapseBtn.setAttribute('aria-label', isCollapsed ? '展开右侧协作对话栏' : '收起右侧协作对话栏');
    collapseBtn.addEventListener('click', () => toggleCollabRailCollapsed());
    if (isCollapsed) {
      head.append(collapseBtn, el('span', '协作对话', 'st-collab-rail-collapsed-label'));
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
      buildWaterfallStream(activeBucket.turns, railRenderers, 'collab-rail-stream', activeClean, q => void sendCollabMessage(dlg, curRepoId, q)),
      buildComposerFooter(dlg, curRepoId, activeSid, activeBucket, { inputTestId: 'collab-rail-input', sendBtnTestId: 'collab-rail-send-btn' }),
    );
  }, { doc: document });

  dock.hidden = false;
  preserveScrollAndFocus(dock, () => {
    dock.replaceChildren();
    const expandBtn = el('button', activeBucket.turns.length > 0 ? `对话 (${activeBucket.turns.length}) ▴` : '对话 ▴', 'st-btn st-btn-sm');
    expandBtn.type = 'button';
    expandBtn.setAttribute('data-testid', 'mobile-chat-expand-btn');
    expandBtn.setAttribute('aria-expanded', String(Boolean(state.mobileChatDrawerOpen)));
    expandBtn.setAttribute('aria-controls', 'mobileChatDrawer');
    expandBtn.addEventListener('click', () => openMobileChatDrawer());

    const dockInput = el('input', null, 'st-input st-mobile-chat-dock-input');
    dockInput.type = 'text';
    dockInput.placeholder = '向助手追问当前页…';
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
    const dockSend = el('button', '发送', 'st-btn st-btn-sm');
    dockSend.type = 'button';
    dockSend.setAttribute('data-testid', 'mobile-chat-dock-send-btn');
    dockSend.setAttribute('data-dispatch', 'think');
    dockSend.addEventListener('click', () => { if (String(dockInput.value || '').trim()) void sendCollabMessage(dlg, curRepoId, dockInput.value); });
    dock.append(expandBtn, dockInput, dockSend);
  }, { doc: document });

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
    const closeBtn = el('button', '收起', 'st-btn st-btn-sm');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-testid', 'mobile-chat-drawer-close-btn');
    closeBtn.addEventListener('click', () => closeMobileChatDrawer());
    dHead.append(dTitleWrap, closeBtn);
    drawer.append(
      grabber,
      dHead,
      buildWaterfallStream(activeBucket.turns, drawerRenderers, 'mobile-chat-drawer-stream', activeClean, q => void sendCollabMessage(dlg, curRepoId, q)),
      buildComposerFooter(dlg, curRepoId, activeSid, activeBucket, { inputTestId: 'mobile-chat-drawer-input', sendBtnTestId: 'mobile-chat-drawer-send-btn' }),
    );
  }, { doc: document });
}
