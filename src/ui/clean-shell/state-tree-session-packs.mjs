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

import { createDom } from './shared-dom.mjs';

export function getRequiredUiPackForPreview(relPath, content = '') {
  const pathStr = String(relPath || '').toLowerCase();
  const ext = pathStr.includes('.') ? `.${pathStr.split('.').pop()}` : '';
  if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xls' || ext === '.csv') {
    return {
      packId: 'studio-pack-data-workbench',
      title: '大数据虚拟表格包',
      license: 'MIT',
      desc: '69 列双向虚拟分页与宽表增强浏览',
    };
  }
  if (['.mjs', '.js', '.ts', '.jsx', '.tsx', '.py', '.java', '.go', '.sh', '.json', '.yaml', '.yml', '.toml', '.css'].includes(ext)) {
    return {
      packId: 'studio-pack-code-and-diff',
      title: '代码高亮与 Diff 对比包',
      license: 'MIT / BSD-3-Clause',
      desc: '词法高亮与逐行结构对照',
    };
  }
  if ((ext === '.md' || ext === '.markdown') && /```(?:mermaid|math)\b|\$\$[\s\S]+?\$\$/i.test(String(content || ''))) {
    return {
      packId: 'studio-pack-diagram-and-math',
      title: '关系图谱与公式增强包',
      license: 'MIT',
      desc: '矢量拓扑图与离线数学公式渲染',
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
        ? `流式输出中 (${Math.floor(Number(elapsedSec))}s)…`
        : `正在连接并思考 (${Math.floor(Number(elapsedSec))}s)…`,
      tone: 'indigo',
    };
  }
  const stopReason = String(turn?.stopReason || '');
  if (stopReason === 'permission_denied') return { text: '等待权限授权', tone: 'amber' };
  if (['idle_timeout', 'wall_timeout', 'timed_out', 'timeout'].includes(stopReason)) {
    return { text: '等待超时', tone: 'amber' };
  }
  if (Boolean(turn?.aborted)) return { text: '已中止待纠偏', tone: 'amber' };
  if (['error', 'process_failed', 'tool_aborted', 'cancelled'].includes(stopReason)) {
    return { text: '执行中断', tone: 'amber' };
  }
  return { text: '已完成', tone: 'zinc' };
}

export function resolveEmptyTurnFallback(turn) {
  if (String(turn?.text || '').trim()) return '';
  const stopReason = String(turn?.stopReason || '');
  if (stopReason === 'permission_denied') {
    return '当前只读模式下该操作触发了权限边界，未产出直接正文；可点击下方「授权并续跑」或在输入框改问只读分析问题。';
  }
  if ((Array.isArray(turn?.changes) && turn.changes.length > 0)
    || (Array.isArray(turn?.fileDiffs) && turn.fileDiffs.length > 0)) {
    return '本轮已生成文件变更，请查看下方修订对比并决定是否采纳。';
  }
  if (['idle_timeout', 'wall_timeout', 'timed_out', 'timeout'].includes(stopReason)) {
    return '本轮执行等待超时，暂未返回最终正文；可展开思考过程核对已执行步骤后重试。';
  }
  if (Boolean(turn?.aborted) || ['error', 'process_failed', 'tool_aborted', 'aborted', 'cancelled'].includes(stopReason)) {
    return '本轮执行中途停止，未生成最终正文；可展开上方过程摘要核对进展后继续。';
  }
  return '本轮引擎已结束但未返回可见正文，可重试或切换执行引擎。';
}

export function hydrateSessionTurnsFromPayload(sess) {
  const rawMsgs = Array.isArray(sess?.messages) ? sess.messages : [];
  const rawTurns = Array.isArray(sess?.turns) ? sess.turns : [];
  const pickTurnMeta = t => ({
    ...(t?.txnId ? { txnId: t.txnId } : {}),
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
      item.text = resolveEmptyTurnFallback(item);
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
  const btn = testBtn('就地启用', 'clean-inline-uipack-enable-btn', 'st-btn st-btn-emerald st-btn-xs inline-pack-btn', async () => {
    btn.disabled = true;
    btn.textContent = '启用中…';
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
        onToast?.(`已就地启用扩展组件「${packMeta.title}」`, { tone: 'emerald' });
      }
    } catch (err) {
      onToast?.(err?.message || '启用扩展组件失败', { tone: 'warn' });
    } finally {
      onRerender();
    }
  });
  bar.append(desc, btn);
  return bar;
}
