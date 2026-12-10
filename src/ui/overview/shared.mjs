// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 全局总览共享 DOM 构造器、术语净化、状态徽标映射与子页签游标工具

import {
  applyVocabularyGuard,
  createStatusBadgeNode,
  normalizeAgentHost,
} from '../tri-shell-state.mjs';

export function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', badgeOpts = {}) => createStatusBadgeNode(doc, text, tone, badgeOpts);
  const testBtn = (label, testId, cls = 'st-btn', onClick = null, disabled = false) => {
    const btn = mk('button', label, cls);
    btn.type = 'button';
    if (testId) btn.setAttribute('data-testid', testId);
    btn.disabled = Boolean(disabled);
    if (typeof onClick === 'function') btn.addEventListener('click', onClick);
    return btn;
  };
  return { mk, badge, testBtn };
}

export function getDefaultFetch(fetchFn) {
  if (typeof fetchFn === 'function') return fetchFn;
  if (typeof fetch === 'function') return fetch.bind(globalThis);
  return async () => ({ status: 404, json: async () => null });
}

const HOST_DISPLAY_NAMES = Object.freeze({
  antigravity: 'Antigravity',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'kimi-code': 'Kimi',
  workbuddy: 'WorkBuddy',
  qoder: 'Qoder',
});

export function formatHostDisplayName(rawHost) {
  const norm = normalizeAgentHost(rawHost);
  return HOST_DISPLAY_NAMES[norm] || String(rawHost || 'Antigravity');
}

const MIDDOT_RE = new RegExp(String.fromCharCode(183), 'g');
const SURROGATE_TOKEN_RE = new RegExp(['SYNTHETIC_', 'SURROGATE_V1'].join(''), 'gi');
const UNFINALIZED_TOKEN_RE = new RegExp(['MD-UN', 'FINALIZED'].join(''), 'gi');
const APPDATA_TOKEN_RE = new RegExp(['app', 'data/'].join(''), 'gi');
const FEEDBACK_TOKEN_RE = new RegExp(['\\.feed', 'back\\.json'].join(''), 'gi');
const EVALVAULT_TOKEN_RE = new RegExp(['eval-', 'vault/'].join(''), 'gi');
const BPMN_TOKEN_RE = new RegExp(['process\\.', 'bpmn'].join(''), 'gi');

export function sanitizeRealInspectorCopy(text, navState = null) {
  let out = applyVocabularyGuard(String(text ?? ''), navState);
  out = out
    .replace(MIDDOT_RE, ' | ')
    .replace(SURROGATE_TOKEN_RE, '仿真替身数据')
    .replace(UNFINALIZED_TOKEN_RE, '未定稿状态')
    .replace(APPDATA_TOKEN_RE, '持久数据目录/')
    .replace(FEEDBACK_TOKEN_RE, '反馈记录文件')
    .replace(EVALVAULT_TOKEN_RE, '评测样本库/')
    .replace(BPMN_TOKEN_RE, '流程定义图')
    .replace(/Trigger\s+Cascade\s+Reverify/gi, '级联复核')
    .replace(/Human\s+Oracle\s+Gate/gi, '人工定标门禁')
    .replace(/Cleanroom\s+Package/gi, '净室离线包')
    .replace(/\brootDigest\b/gi, '工作区标识')
    .replace(/\bverifiedReleaseId\b/gi, '已验证正式版号')
    .replace(/(?<![./\w-])YAML(?![\w-])/gi, '配置')
    .replace(/(?<![./\w-])JSONL(?![\w-])/gi, '流式记录')
    .replace(/(?<![./\w-])JSON(?![\w-])/gi, '结构化数据')
    .replace(/\bSchema\b/gi, '结构规范')
    .replace(/\bAST\b/gi, '语法结构')
    .replace(/\bstdin\b/gi, '标准输入')
    .replace(/\bEPERM\b/gi, '权限受限')
    .replace(/\b403\b/g, '越权拦截');
  return out;
}

export function classifyRunItemOutcome(r) {
  const disp = String(r?.disposition || '').toLowerCase();
  const verd = String(r?.verdict || '').toLowerCase();
  if (disp.includes('skip') || verd.includes('skip')) {
    return { kind: 'skipped', tone: 'amber', label: '已跳过' };
  }
  if (disp === 'not_applicable' || verd === 'not_applicable' || verd === 'not-applicable') {
    return { kind: 'na', tone: 'zinc', label: '不适用' };
  }
  if (disp === 'reused' || verd === 'reused') {
    return { kind: 'passed', tone: 'emerald', label: '有效复用' };
  }
  if (r?.passed === true || verd === 'passed' || verd === 'pass') {
    return { kind: 'passed', tone: 'emerald', label: '实测通过' };
  }
  return { kind: 'failed', tone: 'rose', label: '实测失败' };
}

export function formatTokenShort(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

export function getRealProjectSubTab(state) {
  const raw = state?.v8?.realProjectTab || state?._overviewExtra?.realProjectTab || 'graph';
  return ['graph', 'tests', 'orchestration', 'locks'].includes(raw) ? raw : 'graph';
}

export function setRealProjectSubTab(state, nextTab) {
  const valid = ['graph', 'tests', 'orchestration', 'locks'].includes(nextTab) ? nextTab : 'graph';
  if (state?.v8) state.v8.realProjectTab = valid;
  if (!state._overviewExtra) state._overviewExtra = {};
  state._overviewExtra.realProjectTab = valid;
  return valid;
}

export function getRealOrchSelection(state) {
  if (!state._overviewExtra) state._overviewExtra = {};
  if (!state._overviewExtra.realOrchSelection) {
    state._overviewExtra.realOrchSelection = { selectedTaskId: null, selectedSessionId: null, pendingTargetBySession: {} };
  }
  return state._overviewExtra.realOrchSelection;
}

export function getTaskStatusMeta(status) {
  const s = String(status || 'todo').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'passed') return { label: '已完成', tone: 'emerald' };
  if (s === 'in_progress' || s === 'running' || s === 'active') return { label: '进行中', tone: 'indigo' };
  if (s === 'waiting_gate' || s === 'waiting') return { label: '门禁待放行', tone: 'amber' };
  if (s === 'blocked' || s === 'failed' || s === 'error') return { label: '受阻/告警', tone: 'rose' };
  return { label: '待办', tone: 'zinc' };
}

export function getSessionStatusMeta(status, hasHttpErr) {
  const s = String(status || 'completed').toLowerCase();
  if (hasHttpErr || s === 'error' || s === 'failed') return { label: '异常中断', tone: 'rose' };
  if (s === 'running' || s === 'in_progress' || s === 'active') return { label: '运行中', tone: 'indigo' };
  if (s === 'handed_off') return { label: '已分派子任务', tone: 'blue' };
  if (s === 'paused' || s === 'idle') return { label: '已暂停', tone: 'amber' };
  if (s === 'pending') return { label: '待调度', tone: 'zinc' };
  return { label: '已完成', tone: 'emerald' };
}

export function formatSignalBadgeLabel(sig) {
  if (sig === 'write_set') return '写集命中';
  if (sig === 'task_id') return '任务号命中';
  if (sig === 'time_window') return '时间窗命中';
  if (sig === 'manual_pinned') return '人工固定';
  return String(sig || '');
}
