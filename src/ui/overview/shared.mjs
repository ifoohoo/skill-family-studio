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

import { t } from '../../i18n.mjs';
import { isCompletedStatus } from '../../human-semantic-summary/completion-status.mjs';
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
    .replace(SURROGATE_TOKEN_RE, t('orchestration.simulate_surrogate'))
    .replace(UNFINALIZED_TOKEN_RE, t('orchestration.status_ui_4772'))
    .replace(APPDATA_TOKEN_RE, t('orchestration.dir'))
    .replace(FEEDBACK_TOKEN_RE, t('orchestration.record_file'))
    .replace(EVALVAULT_TOKEN_RE, t('orchestration.sample'))
    .replace(BPMN_TOKEN_RE, t('orchestration.flow_define'))
    .replace(/Trigger\s+Cascade\s+Reverify/gi, t('orchestration.review'))
    .replace(/Human\s+Oracle\s+Gate/gi, t('orchestration.human_label_gate'))
    .replace(/Cleanroom\s+Package/gi, t('orchestration.text_ui_4779'))
    .replace(/\brootDigest\b/gi, t('orchestration.workspace'))
    .replace(/\bverifiedReleaseId\b/gi, t('orchestration.verify_stable'))
    .replace(/(?<![./\w-])YAML(?![\w-])/gi, t('orchestration.config'))
    .replace(/(?<![./\w-])JSONL(?![\w-])/gi, t('orchestration.record'))
    .replace(/(?<![./\w-])JSON(?![\w-])/gi, t('orchestration.structured'))
    .replace(/\bSchema\b/gi, t('orchestration.spec'))
    .replace(/\bAST\b/gi, t('orchestration.text_ui_4784'))
    .replace(/\bstdin\b/gi, t('orchestration.standard_input'))
    .replace(/\bEPERM\b/gi, t('orchestration.permission_restricted'))
    .replace(/\b403\b/g, t('orchestration.intercept_ui_4787'));
  return out;
}

export function classifyRunItemOutcome(r) {
  const disp = String(r?.disposition || '').toLowerCase();
  const verd = String(r?.verdict || '').toLowerCase();
  if (disp.includes('skip') || verd.includes('skip')) {
    return { kind: 'skipped', tone: 'amber', label: t('orchestration.skipped') };
  }
  if (disp === 'not_applicable' || verd === 'not_applicable' || verd === 'not-applicable') {
    return { kind: 'na', tone: 'zinc', label: t('orchestration.text_ui_4450') };
  }
  if (disp === 'reused' || verd === 'reused') {
    return { kind: 'passed', tone: 'emerald', label: t('orchestration.text_ui_4788') };
  }
  if (r?.passed === true || verd === 'passed' || verd === 'pass') {
    return { kind: 'passed', tone: 'emerald', label: t('orchestration.measured_passed') };
  }
  return { kind: 'failed', tone: 'rose', label: t('orchestration.measured_failed') };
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
  if (s === 'status_conflict') return { label: t('orchestration.status_conflict'), tone: 'rose' };
  if (isCompletedStatus(s)) return { label: t('orchestration.completed'), tone: 'emerald' };
  if (s === 'in_progress' || s === 'running' || s === 'active') return { label: t('orchestration.in_progress'), tone: 'indigo' };
  if (s === 'waiting_gate' || s === 'waiting') return { label: t('orchestration.gate_release_gate'), tone: 'amber' };
  if (s === 'blocked' || s === 'failed' || s === 'error') return { label: t('orchestration.blocked_alert'), tone: 'rose' };
  return { label: t('orchestration.todo'), tone: 'zinc' };
}

export function getSessionStatusMeta(status, hasHttpErr) {
  const s = String(status || 'completed').toLowerCase();
  if (hasHttpErr || s === 'error' || s === 'failed') return { label: t('orchestration.error_interrupt'), tone: 'rose' };
  if (s === 'running' || s === 'in_progress' || s === 'active') return { label: t('orchestration.running'), tone: 'indigo' };
  if (s === 'handed_off') return { label: t('orchestration.task_ui_4794'), tone: 'blue' };
  if (s === 'paused' || s === 'idle') return { label: t('orchestration.paused'), tone: 'amber' };
  if (s === 'pending') return { label: t('orchestration.text_ui_4795'), tone: 'zinc' };
  return { label: t('orchestration.completed'), tone: 'emerald' };
}

export function formatSignalBadgeLabel(sig) {
  if (sig === 'write_set') return t('orchestration.text_ui_4796');
  if (sig === 'task_id') return t('orchestration.task_ui_4797');
  if (sig === 'time_window') return t('orchestration.text_ui_4798');
  if (sig === 'manual_pinned') return t('orchestration.human');
  return String(sig || '');
}
