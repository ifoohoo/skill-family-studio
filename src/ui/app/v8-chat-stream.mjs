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
// @design design-studio-ui-architecture
// ACP 流式对话发送、断线续连事件处理与本地高频流式降级演示。

import { t } from '../../i18n.mjs';
import {
  callV1ApiWithFallback,
  createResilientEventSource,
} from '../tri-shell-state.mjs';
import { appActions, el, state } from './state-and-dom.mjs';
import { fetchV1WithCsrf, showStudioToast } from './api-and-feedback.mjs';

export async function sendAcpChatMessage(customPrompt = null) {
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  const scKey = appActions.getScenarioKey();
  const text = String(customPrompt ?? v8.acpComposerText ?? '').trim();
  if (!text) return;

  const turns = appActions.getScenarioTurns(scKey);
  turns.push({ id: `u-${Date.now()}`, role: 'user', text });
  if (customPrompt === null) v8.acpComposerText = '';

  const assistantTurn = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    thought: t('dialogue.in_progress_project_context_rule_boundary'),
    thoughtSeconds: '0.4',
    tools: [{ name: 'analyze_context', target: scKey, status: 'running', duration: '0.1s' }],
    text: '',
    isStreaming: true,
    diffs: [],
  };
  turns.push(assistantTurn);
  if (v8.acpEventSource) {
    try { v8.acpEventSource.close(); } catch {}
    v8.acpEventSource = null;
  }
  const myStreamSeq = (v8.acpStreamSeq = (Number(v8.acpStreamSeq) || 0) + 1);
  v8.acpStreamingActive = true;
  v8.acpActiveRunId = null;
  v8.acpMentionsOpen = false;
  appActions.renderTriView();

  const abortBtn = document.querySelector('[data-testid="acp-abort-btn"]');
  if (abortBtn) {
    abortBtn.classList.remove('hidden');
    abortBtn.hidden = false;
    abortBtn.disabled = false;
  }

  const sendPromise = callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/explore/send',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({ sessionId: scKey, prompt: text, csrfToken: state.csrfToken || null }),
    },
    () => ({ ok: true, usedFallback: true, sessionId: scKey, runId: `local-${Date.now()}` }),
  ).catch(() => ({ data: { ok: true, usedFallback: true, runId: `local-${Date.now()}` } }));
  v8.acpPendingSendPromise = sendPromise;
  const started = await sendPromise;
  if (v8.acpPendingSendPromise === sendPromise) v8.acpPendingSendPromise = null;

  v8.acpActiveRunId = started.data?.runId || null;
  v8.acpActiveSessionId = started.data?.sessionId || scKey;
  assistantTurn.serverSessionId = started.data?.sessionId || scKey;
  if (Number.isInteger(started.data?.turnIndex)) {
    assistantTurn.serverTurnIndex = started.data.turnIndex;
  }
  if (!v8.acpStreamingActive || v8.acpStreamSeq !== myStreamSeq) {
    return;
  }

  const syncAbortButtonIdle = () => {
    const btn = document.querySelector('[data-testid="acp-abort-btn"]');
    if (btn) {
      btn.hidden = true;
      btn.disabled = true;
      btn.classList.add('hidden');
    }
  };
  const syncTurnToolsInPlace = () => {
    const tHost = document.querySelector(`[data-turn-tools="${assistantTurn.id}"]`);
    if (!tHost) return;
    tHost.replaceChildren();
    for (const tl of assistantTurn.tools) {
      tHost.append(el('span', `${tl.name} (${tl.target}) | ${tl.status}`, 'st-tool-pill'));
    }
  };
  const syncTurnThoughtInPlace = () => {
    const thBody = document.querySelector(`[data-turn-thought-body="${assistantTurn.id}"]`);
    if (thBody) thBody.textContent = assistantTurn.thought || '';
  };
  const syncTurnDiffChipsInPlace = () => {
    const fHost = document.querySelector(`[data-turn-foot="${assistantTurn.id}"]`);
    if (!fHost) return;
    for (const df of assistantTurn.diffs) {
      if (fHost.querySelector(`[data-testid="acp-diff-chip-${df.fileId}"]`)) continue;
      const dChip = el('button', null, 'diff-chip tabular');
      dChip.type = 'button';
      dChip.setAttribute('data-testid', `acp-diff-chip-${df.fileId}`);
      dChip.append(
        el('span', t('dialogue.df_file', { file: df.file })),
        el('span', `+${df.added}`, 'diff-chip-add'),
        el('span', `-${df.removed}`, 'diff-chip-del'),
      );
      dChip.addEventListener('click', () => {
        nav.rightTab = 'diff';
        nav.rightCanvasOpen = true;
        appActions.renderTriView();
      });
      fHost.prepend(dChip);
    }
  };

  if (!started.data?.usedFallback && started.data?.streamUrl && typeof EventSource !== 'undefined') {
    const updateStreamingRenderer = isFinal => {
      const r = v8.turnRenderers.get(assistantTurn.id);
      if (r) r.update(assistantTurn.text, { isFinal });
    };
    const es = createResilientEventSource(started.data.streamUrl, {
      events: {
        thought_delta(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.thought = `${assistantTurn.thought}${d.delta || ''}`;
            syncTurnThoughtInPlace();
          } catch {}
        },
        message_delta(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.text = `${assistantTurn.text}${d.delta || ''}`;
            updateStreamingRenderer(false);
          } catch {}
        },
        tool_call(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.tools.push({ name: d.name || 'tool', target: d.target || '', status: 'running', duration: '0.1s' });
            syncTurnToolsInPlace();
          } catch {}
        },
        tool_call_update(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            const last = assistantTurn.tools[assistantTurn.tools.length - 1];
            if (last) last.status = d.status || 'done';
            syncTurnToolsInPlace();
          } catch {}
        },
        file_diff(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.diffs.push({ fileId: d.fileId || 'patch', file: d.file || 'rule.md', added: d.added || 1, removed: d.removed || 0 });
            syncTurnDiffChipsInPlace();
          } catch {}
        },
        plan_update() {},
        turn_complete() {
          assistantTurn.isStreaming = false;
          assistantTurn.tools.forEach(t => { if (t.status === 'running') t.status = 'done'; });
          syncTurnToolsInPlace();
          syncTurnDiffChipsInPlace();
          updateStreamingRenderer(true);
          if (v8.acpStreamSeq === myStreamSeq) {
            if (v8.acpEventSource === es) v8.acpEventSource = null;
            v8.acpStreamingActive = false;
            syncAbortButtonIdle();
          }
        },
      },
      onReconnecting({ attempt, maxRetries }) {
        if (v8.acpStreamSeq !== myStreamSeq) return;
        showStudioToast(t('dialogue.explore_connect_interrupt_in_progress_auto_attempt_maxretries', { attempt: attempt, max_retries: maxRetries }), { tone: 'zinc', durationMs: 2200 });
      },
      onReconnected() {
        if (v8.acpStreamSeq !== myStreamSeq) return;
        showStudioToast(t('dialogue.explore_auto_continue'), { tone: 'emerald', durationMs: 2000 });
      },
      onExhausted() {
        assistantTurn.isStreaming = false;
        updateStreamingRenderer(true);
        if (v8.acpStreamSeq === myStreamSeq) {
          if (v8.acpEventSource === es) v8.acpEventSource = null;
          v8.acpStreamingActive = false;
          syncAbortButtonIdle();
          showStudioToast(t('dialogue.explore_reconnect_retained'), { tone: 'warn' });
        }
      },
    });
    v8.acpEventSource = es;
    return;
  }

  // Fallback high-frequency local streaming (chunked incrementally with StreamingBlockRenderer)
  const fallbackChunks = [
    t('dialogue.completed_round_supplement_revision') + '\n\n',
    '```js\nfunction checkEntry(input) {\n',
    '  if (!input) return { ok: false, reason: "MISSING_INPUT" };\n',
    t('dialogue.stream_fallback_patch_chunk'),
  ];
  for (let i = 0; i < fallbackChunks.length; i += 1) {
    if (!v8.acpStreamingActive) break;
    assistantTurn.text += fallbackChunks[i];
    const r = v8.turnRenderers.get(assistantTurn.id);
    if (r) r.update(assistantTurn.text, { isFinal: false });
    await new Promise(resolve => setTimeout(resolve, 45));
  }
  assistantTurn.tools.forEach(t => { t.status = 'done'; });
  assistantTurn.diffs = [{ fileId: 'patch-1', file: 'rule-policy.mjs', added: 4, removed: 0 }];
  assistantTurn.isStreaming = false;
  v8.acpStreamingActive = false;
  const rFinal = v8.turnRenderers.get(assistantTurn.id);
  if (rFinal) rFinal.update(assistantTurn.text, { isFinal: true });
  syncTurnToolsInPlace();
  syncTurnDiffChipsInPlace();
  syncAbortButtonIdle();
  void nav;
}

export async function runStreamingDemo() {
  await sendAcpChatMessage(t('dialogue.demo_15_30_chunk_s_xss_security'));
}
