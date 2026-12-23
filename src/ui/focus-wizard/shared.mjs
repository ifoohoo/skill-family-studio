// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 规则向导共享常量、初始状态、DOM 辅助工厂与单切片视图模型适配器。

import { t } from '../../i18n.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';

export const FOCUS_WIZARD_STEPS = Object.freeze([
  { id: 'chat', num: '①', get label() { return t('wizard_env.x_1_sheet_select'); } },
  { id: 'steps', num: '②', get label() { return t('wizard_env.x_2_pause'); } },
  { id: 'decision', num: '③', get label() { return t('wizard_env.x_3_boundary_confirm'); } },
  { id: 'verify', num: '④', get label() { return t('wizard_env.x_4_human_blind_eval'); } },
  { id: 'activate', num: '⑤', get label() { return t('wizard_env.x_5_enable'); } },
]);
export const FOCUS_THEATER_TILES = Object.freeze([
  { id: 'draft', get title() { return t('wizard_env.text_ui_3869'); }, get desc() { return t('wizard_env.rule_baseline_constraint'); } },
  { id: 'deterministic', get title() { return t('wizard_env.check'); }, get desc() { return t('wizard_env.field'); } },
  { id: 'review', get title() { return t('wizard_env.independent_review'); }, get desc() { return t('wizard_env.readonly_cold_read_check_boundary'); } },
  { id: 'ready', get title() { return t('wizard_env.prepare_ready'); }, get desc() { return t('wizard_env.boundary_confirm_list'); } },
]);
export const EXAMPLE_BUBBLES = Object.freeze([
  {
    id: 'expense-check',
    get label() { return t('wizard_env.check_item'); },
    get prompt() { return t('wizard_env.check_batch_column_field_change'); },
    get sample() { return t('wizard_env.amount_480_2026_11_28_batch'); },
  },
  {
    id: 'meeting-todos',
    get label() { return t('wizard_env.todo'); },
    get prompt() { return t('wizard_env.item_blocked_column_todo_list'); },
    get sample() { return t('wizard_env.complete_api_user_manual_permission_batch'); },
  },
  {
    id: 'weekly-sensitive-check',
    get label() { return t('wizard_env.check_sensitive'); },
    get prompt() { return t('wizard_env.scan_internal_path_redact_security'); },
    get sample() { return t('wizard_env.dir_api_timeout_test'); },
  },
]);
export const DEFAULT_MOCK_SHEETS = Object.freeze([
  { sheetId: 'sheet-1', get sheetName() { return t('wizard_env.text_ui_3886'); }, checked: true, sensitive: false, headerColumns: [t('wizard_env.text_ui_3887'), t('wizard_env.text_ui_3888'), t('wizard_env.text_ui_3889'), t('wizard_env.amount')] },
  { sheetId: 'sheet-2', get sheetName() { return t('wizard_env.text_ui_3891'); }, checked: true, sensitive: true, headerColumns: [t('wizard_env.text_ui_3892'), t('wizard_env.standard'), t('wizard_env.amount_ui_3894'), t('wizard_env.text_ui_3895')] },
  { sheetId: 'sheet-3', get sheetName() { return t('wizard_env.text_ui_3896'); }, checked: false, sensitive: true, headerColumns: [t('wizard_env.text_ui_3897'), t('wizard_env.text_ui_3898'), t('wizard_env.row_ui_2941'), t('wizard_env.text_ui_3899')] },
]);
export function createInitialFocusState() {
  return {
    focusStep: 'chat',
    focusSessionId: `focus-${Date.now().toString(36)}`,
    focusSampleText: '',
    focusChatInput: '',
    focusChatMessages: [],
    focusChatBusy: false,
    focusSkillTitle: '',
    focusDistilled: null,
    focusDistilling: false,
    focusRunningStage: null,
    focusJobId: null,
    focusTheater: {
      draft: { status: 'pending', note: t('wizard_env.pending_start') },
      deterministic: { status: 'pending', note: t('wizard_env.verify') },
      review: { status: 'pending', note: t('wizard_env.review'), reworking: false },
      ready: { status: 'pending', note: t('wizard_env.complete') },
    },
    focusLiveBroadcast: '',
    focusTechLogs: [],
    focusTechLogExpanded: false,
    focusDecisionCard: null,
    focusDecisionAnswers: {},
    focusRevisionNote: '',
    focusVerificationCard: null,
    focusActivationResult: null,
    focusAdvancedMenuOpen: false,
    focusError: null,
  };
}

export function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc') => createStatusBadgeNode(doc, text, tone);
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

/**
 * 统一适配单切片对象（wizardBySlice[activeWizardSliceId]）与旧版扁平 state，确保双轨完全兼容。
 */
export function resolveSliceViewModel(state, navState) {
  const slice = navState?.wizardBySlice?.[navState?.activeWizardSliceId] || null;
  if (!slice) return { slice: null, view: state };

  return {
    slice,
    view: new Proxy(slice, {
      get(target, prop) {
        if (prop === 'focusStep') return target.focusStep;
        if (prop === 'focusSessionId') return target.sessionId;
        if (prop === 'focusSampleText') return target.sampleText;
        if (prop === 'focusChatInput') return target.chatInput;
        if (prop === 'focusChatMessages') return target.chatMessages;
        if (prop === 'focusChatBusy') return state.focusChatBusy;
        if (prop === 'focusSkillTitle') return target.skillTitle || target.displayName;
        if (prop === 'focusDistilled') return target.distilled;
        if (prop === 'focusDistilling') return state.focusDistilling;
        if (prop === 'focusRunningStage') return target.runningStage ?? state.focusRunningStage;
        if (prop === 'focusJobId') return target.jobId ?? state.focusJobId;
        if (prop === 'focusTheater') return target.theater || state.focusTheater;
        if (prop === 'focusLiveBroadcast') return target.liveBroadcast ?? state.focusLiveBroadcast;
        if (prop === 'focusTechLogs') return target.techLogs || state.focusTechLogs;
        if (prop === 'focusTechLogExpanded') return target.techLogExpanded ?? state.focusTechLogExpanded;
        if (prop === 'focusDecisionCard') return target.decisionCard;
        if (prop === 'focusDecisionAnswers') return target.decisionAnswers;
        if (prop === 'focusRevisionNote') return state.focusRevisionNote;
        if (prop === 'focusVerificationCard') return target.verificationCard;
        if (prop === 'focusActivationResult') return target.activationResult;
        if (prop === 'focusAdvancedMenuOpen') return state.focusAdvancedMenuOpen;
        if (prop === 'focusError') return state.focusError;
        if (prop === 'envState') return state.envState;
        return target[prop];
      },
      set(target, prop, value) {
        if (prop === 'focusStep') target.focusStep = value;
        else if (prop === 'focusSampleText') target.sampleText = value;
        else if (prop === 'focusChatInput') { target.chatInput = value; target.draftDirty = true; }
        else if (prop === 'focusChatMessages') target.chatMessages = value;
        else if (prop === 'focusSkillTitle') { target.skillTitle = value; target.draftDirty = true; }
        else if (prop === 'focusDistilled') target.distilled = value;
        else if (prop === 'focusRunningStage') target.runningStage = value;
        else if (prop === 'focusTechLogExpanded') target.techLogExpanded = value;
        else if (prop === 'focusDecisionCard') target.decisionCard = value;
        else if (prop === 'focusDecisionAnswers') target.decisionAnswers = value;
        else if (prop === 'focusVerificationCard') target.verificationCard = value;
        else if (prop === 'focusActivationResult') target.activationResult = value;
        else if (prop === 'focusRevisionNote') state.focusRevisionNote = value;
        else if (prop === 'focusAdvancedMenuOpen') state.focusAdvancedMenuOpen = value;
        else if (prop === 'focusError') state.focusError = value;
        else target[prop] = value;
        return true;
      },
    }),
  };
}

export function stepOrderIndex(stepId) {
  const idx = FOCUS_WIZARD_STEPS.findIndex(s => s.id === stepId);
  return idx >= 0 ? idx : 0;
}
