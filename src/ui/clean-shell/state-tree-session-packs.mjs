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
// 预览扩展包映射、环境数据同步、会话轮次恢复与就地扩展启用条

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';

export function getRequiredUiPackForPreview(relPath, content = '') {
  const pathStr = String(relPath || '').toLowerCase();
  const ext = pathStr.includes('.') ? `.${pathStr.split('.').pop()}` : '';
  if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xls' || ext === '.csv') {
    return {
      packId: 'studio-pack-data-workbench',
      title: t('common.data_table'),
      license: 'MIT',
      desc: t('common.x_69_column_page_wide_grid'),
    };
  }
  if (['.mjs', '.js', '.ts', '.jsx', '.tsx', '.py', '.java', '.go', '.sh', '.json', '.yaml', '.yml', '.toml', '.css'].includes(ext)) {
    return {
      packId: 'studio-pack-code-and-diff',
      title: t('common.code_highlight_diff'),
      license: 'MIT / BSD-3-Clause',
      desc: t('common.highlight_row'),
    };
  }
  if ((ext === '.md' || ext === '.markdown') && /```(?:mermaid|math)\b|\$\$[\s\S]+?\$\$/i.test(String(content || ''))) {
    return {
      packId: 'studio-pack-diagram-and-math',
      title: t('common.graph'),
      license: 'MIT',
      desc: t('common.topology_offline'),
    };
  }
  return null;
}

export function resolveEnvData(opts, state, dlg) {
  if (opts?.envState && opts.envState !== dlg._lastSeenOptsEnv) {
    dlg._lastSeenOptsEnv = opts.envState;
    dlg._activeEnvData = opts.envState;
  }
  const stateEnv = state?.env || state?.envState || null;
  if (stateEnv && stateEnv !== dlg._lastSeenStateEnv) {
    dlg._lastSeenStateEnv = stateEnv;
    dlg._activeEnvData = stateEnv;
  }
  if (dlg._envOverride && dlg._envOverride === dlg._activeEnvData) {
    return dlg._envOverride;
  }
  return dlg._activeEnvData || stateEnv || opts?.envState || dlg._envOverride || null;
}

export function syncEnvDataOverride(state, dlg, opts, nextEnv) {
  if (!nextEnv || typeof nextEnv !== 'object') return;
  dlg._envOverrideBase = opts?.envState || null;
  dlg._envOverride = nextEnv;
  dlg._activeEnvData = nextEnv;
  dlg._lastSeenStateEnv = nextEnv;
  if (opts && typeof opts === 'object' && !Object.isFrozen(opts)) {
    try {
      opts.envState = nextEnv;
      dlg._lastSeenOptsEnv = nextEnv;
    } catch {}
  }
  if (state && typeof state === 'object') {
    state.env = nextEnv;
    state.envState = nextEnv;
    state._envMutationSeq = (Number(state._envMutationSeq) || 0) + 1;
  }
}

export function resolveTurnStatusBadge(turn, elapsedSec) {
  if (turn?.isStreaming) {
    return {
      text: turn.text
        ? t('common.stream_output_math_floor_number_elapsedsec_s', { floor: Math.floor(Number(elapsedSec)) })
        : t('common.in_progress_connect_thought_math_floor_number_elapsedsec_s', { floor: Math.floor(Number(elapsedSec)) }),
      tone: 'indigo',
    };
  }
  const stopReason = String(turn?.stopReason || '');
  if (stopReason === 'permission_denied') return { text: t('common.permission'), tone: 'amber' };
  if (['idle_timeout', 'wall_timeout', 'timed_out', 'timeout'].includes(stopReason)) {
    return { text: t('common.timeout'), tone: 'amber' };
  }
  if (Boolean(turn?.aborted)) return { text: t('common.abort_fix'), tone: 'amber' };
  if (['error', 'process_failed', 'tool_aborted', 'cancelled'].includes(stopReason)) {
    return { text: t('common.running'), tone: 'amber' };
  }
  return { text: t('common.done'), tone: 'zinc' };
}

export function resolveEmptyTurnFallback(turn) {
  if (String(turn?.text || '').trim()) return '';
  const stopReason = String(turn?.stopReason || '');
  if (stopReason === 'permission_denied') {
    return t('common.current_readonly_mode_action_trigger_permission_boundary_output_body_input_readonly_problem');
  }
  if ((Array.isArray(turn?.changes) && turn.changes.length > 0)
    || (Array.isArray(turn?.fileDiffs) && turn.fileDiffs.length > 0)) {
    return t('common.current_generated_file_change_view_revise_diff_accept');
  }
  if (['idle_timeout', 'wall_timeout', 'timed_out', 'timeout'].includes(stopReason)) {
    return t('common.current_execute_timeout_back_body_expand_thought_check_execute_step_retry');
  }
  if (Boolean(turn?.aborted) || ['error', 'process_failed', 'tool_aborted', 'aborted', 'cancelled'].includes(stopReason)) {
    return t('common.current_running_stop_generate_body_expand_summary_check_continue');
  }
  return t('common.current_engine_exited_back_body_retry_switch_engine');
}

export function isAssistantTurnMissingRealText(turn) {
  return !turn || turn.role === 'user' ? false : (!String(turn.text || '').trim() || turn._isEmptyFallback === true);
}

export function applyAuthoritativeTurnSnapshot(turn, snapshotOrTurn) {
  if (!turn || typeof turn !== 'object' || turn.role === 'user') return false;
  const snapshot = snapshotOrTurn && typeof snapshotOrTurn === 'object' ? snapshotOrTurn : null;
  if (!snapshot) return false;
  let matched = null;
  if (Array.isArray(snapshot.turns)) {
    const runId = String(turn.runId || '').trim();
    if (runId) matched = snapshot.turns.find(t => t && String(t.runId || '').trim() === runId) || null;
    if (!matched) {
      const turnId = String(turn.turnId || '').trim();
      if (turnId) matched = snapshot.turns.find(t => t && String(t.turnId || '').trim() === turnId) || null;
    }
  }
  let rawText = '';
  if (matched) {
    if (matched._isEmptyFallback === true) {
      rawText = snapshot._isEmptyFallback === true ? '' : (snapshot.assistantText ?? '');
    } else {
      rawText = matched.assistantText ?? matched.text ?? matched.reply ?? snapshot.assistantText ?? '';
    }
  } else if (snapshot._isEmptyFallback !== true) {
    rawText = snapshot.assistantText ?? snapshot.text ?? snapshot.reply ?? '';
  }
  const realText = String(rawText || '').trim();
  let updated = false;
  const curText = String(turn.text || '').trim();
  if (realText && (isAssistantTurnMissingRealText(turn) || (realText.startsWith(curText) && realText.length > curText.length))) {
    turn.text = realText;
    delete turn._isEmptyFallback;
    updated = true;
  }
  const source = matched || snapshot;
  if (source && typeof source === 'object') {
    for (const field of ['txnId', 'txnStatus', 'stopReason']) {
      if (!turn[field] && source[field]) {
        turn[field] = source[field];
        updated = true;
      }
    }
    for (const field of ['restoredDerivedFiles', 'restoredOutOfScopeFiles', 'changes']) {
      const src = Array.isArray(source[field]) ? source[field] : null;
      const cur = Array.isArray(turn[field]) ? turn[field] : null;
      if (src && src.length > 0 && (!cur || cur.length === 0)) {
        turn[field] = [...src];
        updated = true;
      }
    }
  }
  return updated;
}

export function hydrateSessionTurnsFromPayload(sess) {
  const rawMsgs = Array.isArray(sess?.messages) ? sess.messages : [];
  const rawTurns = Array.isArray(sess?.turns) ? sess.turns : [];
  const pickTurnMeta = t => ({
    ...(t?.txnId ? { txnId: t.txnId } : {}),
    ...(t?.txnStatus ? { txnStatus: t.txnStatus } : {}),
    ...(t?.parentTxnId ? { parentTxnId: t.parentTxnId } : {}),
    ...(Array.isArray(t?.changes) ? { changes: t.changes } : {}),
    ...(Array.isArray(t?.fileDiffs) ? { fileDiffs: t.fileDiffs } : {}),
    ...(Array.isArray(t?.restoredDerivedFiles) ? { restoredDerivedFiles: t.restoredDerivedFiles } : {}),
    ...(t?.sourceMutationAlert ? { sourceMutationAlert: t.sourceMutationAlert } : {}),
    ...(t?.usage ? { usage: t.usage } : {}),
    ...(t?.stopReason ? { stopReason: t.stopReason } : {}),
    ...(t?.hostId ? { hostId: t.hostId } : {}),
    ...(t?.dispatchTier ? { dispatchTier: t.dispatchTier } : {}),
    ...(t?.toolProfile ? { toolProfile: t.toolProfile } : {}),
    ...(t?.runId ? { runId: t.runId } : {}),
    ...(t?.turnId ? { turnId: t.turnId } : {}),
    ...(t?.artifactDraft ? { artifactDraft: t.artifactDraft } : {}),
    ...(Array.isArray(t?.permissionDenials) && t.permissionDenials.length > 0 ? { permissionDenials: t.permissionDenials } : {}),
    ...(t?.userPrompt ? { userPrompt: t.userPrompt } : {}),
    ...(t?.aborted ? { aborted: true } : {}),
  });
  const fillEmptyAssistantFallback = item => {
    if (item.role !== 'user' && item.text === '') {
      const fallbackText = resolveEmptyTurnFallback(item);
      item.text = fallbackText;
      if (fallbackText) item._isEmptyFallback = true;
    }
    return item;
  };
  if (rawTurns.length > 0 && rawTurns[0] && ('role' in rawTurns[0] || 'text' in rawTurns[0] || 'content' in rawTurns[0])) {
    return rawTurns.map((t, idx) => fillEmptyAssistantFallback({
      id: t.id || `sess-t-${idx}`,
      role: t.role === 'user' ? 'user' : 'assistant',
      text: String(t.text ?? t.content ?? ''),
      thought: String(t.thought ?? t.thoughtText ?? ''),
      thoughtSeconds: String(t.thoughtSeconds || '0.3'),
      isStreaming: false,
      serverSessionId: sess?.sessionId || null,
      serverTurnIndex: idx,
      ...pickTurnMeta(t),
    }));
  }
  if (rawMsgs.length > 0) {
    return rawMsgs.map((m, idx) => fillEmptyAssistantFallback({
      id: m.id || `sess-m-${idx}`,
      role: m.role === 'user' ? 'user' : 'assistant',
      text: String(m.text ?? m.content ?? ''),
      thought: String(m.thought ?? m.thoughtText ?? ''),
      thoughtSeconds: String(m.thoughtSeconds || '0.3'),
      isStreaming: false,
      serverSessionId: sess?.sessionId || null,
      serverTurnIndex: idx,
      ...pickTurnMeta(m),
    }));
  }
  if (rawTurns.length > 0) {
    const out = [];
    rawTurns.forEach((t, idx) => {
      if (t?.prompt) {
        out.push({
          id: `${t.id || `sess-t-${idx}`}-u`,
          role: 'user',
          text: String(t.prompt),
          isStreaming: false,
          serverSessionId: sess?.sessionId || null,
          serverTurnIndex: idx,
        });
      }
      if (t?.assistantText || t?.reply || t?.thought || t?.thoughtText || t?.txnId || t?.stopReason === 'permission_denied'
        || (Array.isArray(t?.changes) && t.changes.length > 0) || Boolean(t?.stopReason) || Boolean(t?.aborted)) {
        out.push(fillEmptyAssistantFallback({
          id: `${t.id || `sess-t-${idx}`}-a`,
          role: 'assistant',
          text: String(t.assistantText ?? t.reply ?? ''),
          thought: String(t.thought ?? t.thoughtText ?? ''),
          thoughtSeconds: String(t.thoughtSeconds || '0.3'),
          isStreaming: false,
          serverSessionId: sess?.sessionId || null,
          serverTurnIndex: idx,
          ...pickTurnMeta(t),
        }));
      }
    });
    return out;
  }
  return [];
}

export function buildInlineUiPackBar(doc, packMeta, state, apiPost, onEnableUiPack, onToast, onRerender) {
  const { mk, testBtn } = createDom(doc);
  const pState = state?.v8?.uiPacks?.[packMeta.packId];
  if (pState && pState.installed === true && pState.enabled === true) return null;
  const bar = mk('div', null, 'inline-pack-bar');
  bar.setAttribute('data-testid', 'clean-inline-uipack-bar');
  bar.setAttribute('data-pack-id', packMeta.packId);
  bar.style.height = '36px';
  bar.style.minHeight = '36px';
  bar.style.maxHeight = '36px';
  const desc = mk('span', `${packMeta.title} | ${packMeta.license} | ${packMeta.desc}`, 'inline-pack-desc');
  const btn = testBtn(t('common.enable'), 'clean-inline-uipack-enable-btn', 'st-btn st-btn-emerald st-btn-xs inline-pack-btn', async () => {
    btn.disabled = true;
    btn.textContent = t('common.enable_ui_3010');
    try {
      if (typeof onEnableUiPack === 'function') {
        await onEnableUiPack(packMeta.packId);
      } else if (typeof apiPost === 'function') {
        await apiPost('/api/studio/ui-packs/install', {
          packId: packMeta.packId,
          version: pState?.version || '1.0.0',
          mode: 'online',
          enableAfterInstall: true,
        });
        if (state?.v8?.uiPacks?.[packMeta.packId]) {
          state.v8.uiPacks[packMeta.packId].installed = true;
          state.v8.uiPacks[packMeta.packId].enabled = true;
        }
        onToast?.(t('common.enable_extension_component_packmeta_title', { title: packMeta.title }), { tone: 'emerald' });
      }
    } catch (err) {
      onToast?.(resolveServerMessage(err?.payload || err, 'common.enable_extension_component_failed'), { tone: 'warn' });
    } finally {
      onRerender();
    }
  });
  bar.append(desc, btn);
  return bar;
}
