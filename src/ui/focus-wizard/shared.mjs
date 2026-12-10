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

import { createStatusBadgeNode } from '../tri-shell-state.mjs';

export const FOCUS_WIZARD_STEPS = Object.freeze([
  { id: 'chat', num: '①', label: '1. 试做与选表' },
  { id: 'steps', num: '②', label: '2. 提炼与暂停' },
  { id: 'decision', num: '③', label: '3. 人话拍板' },
  { id: 'verify', num: '④', label: '4. 人工盲测' },
  { id: 'activate', num: '⑤', label: '5. 启用与分享' },
]);

export const FOCUS_THEATER_TILES = Object.freeze([
  { id: 'draft', title: '理解诉求与初稿', desc: '梳理规则口径与业务约束' },
  { id: 'deterministic', title: '核对常识与硬检', desc: '核查结构与字段完整度' },
  { id: 'review', title: '专家把关独立复核', desc: '只读冷读检查遗漏边界' },
  { id: 'ready', title: '准备就绪', desc: '整理为人话拍板清单' },
]);

export const EXAMPLE_BUBBLES = Object.freeze([
  {
    id: 'expense-check',
    label: '帮我核对报销单缺项',
    prompt: '帮我核对报销单是否缺少发票号、消费事由或审批人签字，列出缺失字段和修改建议。',
    sample: '报销人：张三 | 金额：480元 | 日期：2026-11-28 | 事由：客户拜访打车 | 发票号：缺失 | 审批人：未填写',
  },
  {
    id: 'meeting-todos',
    label: '把会议纪要整理成待办表',
    prompt: '把这段会议纪要拆解成“事项、负责人、截止时间、阻塞风险”四列待办清单。',
    sample: '周会纪要：本周五前小王完成接口联调；下周一小李补齐操作手册截图；服务器权限还在等运维审批。',
  },
  {
    id: 'weekly-sensitive-check',
    label: '检查周报里的敏感词',
    prompt: '扫描这段对外周报，标出内部路径、客户真实姓名、未脱敏口令或绝对化用语，并给出安全改写。',
    sample: '本周在示例研发目录修复了客户王五的接口超时，测试临时口令已替换。',
  },
]);

export const DEFAULT_MOCK_SHEETS = Object.freeze([
  { sheetId: 'sheet-1', sheetName: '报销主表', checked: true, sensitive: false, headerColumns: ['报销人', '出发地', '目的地', '合计金额'] },
  { sheetId: 'sheet-2', sheetName: '费用明细', checked: true, sensitive: true, headerColumns: ['日期', '住宿标准', '报销金额', '底价'] },
  { sheetId: 'sheet-3', sheetName: '高管薪资附表（含工资卡号）', checked: false, sensitive: true, headerColumns: ['姓名', '薪资', '银行卡号', '身份证号'] },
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
      draft: { status: 'pending', note: '等待开始' },
      deterministic: { status: 'pending', note: '等待校验' },
      review: { status: 'pending', note: '等待复核', reworking: false },
      ready: { status: 'pending', note: '等待完成' },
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
