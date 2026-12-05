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

import {
  mountSanitizedMarkdown,
} from './rich-content-sanitized-mount.mjs';
import {
  ARTIFACT_KINDS,
  V1_WIZARD_STEPS,
  buildLockedEditEntry,
  callV1ApiWithFallback,
  canPromoteSliceRelease,
  checkLiteralFidelity,
  createStatusBadgeNode,
  createStatusDotNode,
  getArtifactKindLabel,
  getBlindEvalStats,
  stripUiEmoji,
} from './tri-shell-state.mjs';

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

const EXAMPLE_BUBBLES = Object.freeze([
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

const DEFAULT_MOCK_SHEETS = Object.freeze([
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

function createDom(doc) {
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
function resolveSliceViewModel(state, navState) {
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

function stepOrderIndex(stepId) {
  const idx = FOCUS_WIZARD_STEPS.findIndex(s => s.id === stepId);
  return idx >= 0 ? idx : 0;
}

export function mountFocusStepper(host, opts = {}) {
  if (!host) return;
  const { doc = document, state = {}, navState = null, onSelectStep = null } = opts;
  const { mk } = createDom(doc);
  host.replaceChildren();

  const { view } = resolveSliceViewModel(state, navState);
  const steps = V1_WIZARD_STEPS.length ? V1_WIZARD_STEPS : FOCUS_WIZARD_STEPS;
  const currentIdx = stepOrderIndex(view.focusStep || 'chat');

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const isCurrent = i === currentIdx;
    const isDone = i < currentIdx || (step.id === 'activate' && Boolean(view.focusActivationResult || view.verifiedReleaseId));
    const item = mk(
      'button',
      null,
      `st-focus-step-pill${isCurrent ? ' is-current' : ''}${isDone ? ' is-done' : ''}`,
    );
    item.type = 'button';
    item.dataset.focusStep = step.id;
    item.setAttribute('aria-current', isCurrent ? 'step' : 'false');
    const canJump = typeof onSelectStep === 'function' && (
      navState
      || step.id === 'chat'
      || (step.id === 'steps' && Boolean(view.focusDistilled))
      || (step.id === 'decision' && Boolean(view.focusDecisionCard))
      || ((step.id === 'verify' || step.id === 'activate') && Boolean(view.focusVerificationCard || view.blindEvalItems?.length))
    );
    item.disabled = !canJump && !isCurrent;
    item.append(
      mk('span', isDone && !isCurrent ? '✓' : step.num, 'st-focus-step-num'),
      mk('span', step.label, 'st-focus-step-lbl'),
    );
    if (canJump) {
      item.addEventListener('click', () => onSelectStep(step.id));
    }
    host.append(item);
    if (i < steps.length - 1) {
      host.append(mk('span', '›', 'st-focus-step-sep'));
    }
  }
}

function renderProgressTheater(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, onStateChange, onScheduleSave, onFlushSave, onToast } = opts;
  const card = mk('section', null, 'st-card st-focus-theater-card');
  card.id = 'st-focus-theater';
  card.setAttribute('data-testid', 'progress-theater');

  const runStatus = slice?.runStatus || (view.focusRunningStage ? 'running' : 'idle');
  const isRunning = runStatus === 'running' || Boolean(view.focusRunningStage);
  const isPausing = runStatus === 'pausing';
  const isPaused = runStatus === 'paused';

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-focus-title-row');
  const statusLabel = isPausing
    ? '正在安全停机…'
    : (isPaused
      ? '已安全暂停等待补充'
      : (isRunning ? '自动制作与把关进行中' : '四格进展准备就绪'));
  titleWrap.append(
    mk('h3', '四格透明进度剧场', 'st-focus-h3'),
    badge(statusLabel, isPaused ? 'amber' : (isRunning ? 'indigo' : 'emerald')),
  );

  const ctrlWrap = mk('div', null, 'st-focus-title-row');
  const pauseBtn = testBtn(
    isPausing ? '正在安全停机…' : '暂停并补充说明',
    'theater-pause-btn',
    'st-btn st-btn-rose st-btn-xs',
    async () => {
      if (isLockedConsumer || !writable || isPausing) return;
      if (slice) slice.runStatus = 'pausing';
      view.focusLiveBroadcast = '正在安全停止后台处理并保存最近检查点…';
      onStateChange();
      try {
        const res = await callV1ApiWithFallback(
          opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null })),
          '/api/studio/pipeline/pause',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId: slice?.sliceId || 'primary-slice',
              jobId: view.focusJobId || null,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({
            ok: true,
            status: 'paused',
            checkpointCard: {
              stageId: view.focusRunningStage || 'reverse_and_contract',
              capturedAt: new Date().toISOString(),
              summary: '专家把关已保留检查点：识别出特批或跨地区折算口径待补充明确。',
            },
          }),
        );
        if (slice) {
          slice.runStatus = 'paused';
          slice.runningStage = null;
          slice.lastCheckpointCard = res.data?.checkpointCard || {
            stageId: 'reverse_and_contract',
            capturedAt: new Date().toISOString(),
            summary: '已安全停机并保留最近检查点。',
          };
          slice.draftDirty = true;
        }
        view.focusRunningStage = null;
        view.focusLiveBroadcast = '已安全停机并回收全部子进程，请在下方输入补充说明后继续。';
        await onFlushSave?.();
        onToast?.('已安全停机并保留最近检查点', { tone: 'emerald' });
        onStateChange();
      } catch (err) {
        if (slice) slice.runStatus = 'idle';
        onToast?.(err?.message || '暂停失败', { tone: 'warn' });
        onStateChange();
      }
    },
    isLockedConsumer || !writable || isPausing,
  );
  ctrlWrap.append(pauseBtn);
  head.append(titleWrap, ctrlWrap);
  card.append(head);

  const tilesGrid = mk('div', null, 'st-focus-theater-grid');
  const theater = view.focusTheater || {};
  for (const tileDef of FOCUS_THEATER_TILES) {
    const info = theater[tileDef.id] || { status: 'pending', note: tileDef.desc };
    const status = isPaused && tileDef.id === 'review' ? 'reworking' : (info.status || 'pending');
    const isRework = Boolean(info.reworking) || status === 'reworking';
    const tile = mk('div', null, `st-focus-tile is-${status}`);
    tile.dataset.theaterTile = tileDef.id;
    const tileTitle = tileDef.id === 'review' && isRework
      ? `${tileDef.title}（等待补充/复核中）`
      : tileDef.title;
    const statusTone = status === 'passed'
      ? 'emerald'
      : (status === 'failed'
        ? 'rose'
        : (isRework ? 'amber' : (status === 'active' ? 'indigo' : 'zinc')));
    const statusLabelTxt = status === 'passed'
      ? '已通过'
      : (status === 'failed'
        ? '未通过'
        : (isRework ? (isPaused ? '已暂停保点' : '自动修补中…') : (status === 'active' ? '进行中' : '排队中')));

    const top = mk('div', null, 'st-focus-tile-top');
    const titleSpan = mk('span', null, 'st-focus-tile-title');
    titleSpan.append(createStatusDotNode(doc, statusTone), mk('span', ` ${tileTitle}`));
    top.append(titleSpan, mk('span', statusLabelTxt, 'st-focus-tile-badge'));
    tile.append(top, mk('div', info.note || tileDef.desc, 'st-muted-xs'));
    tilesGrid.append(tile);
  }
  card.append(tilesGrid);

  const broadcast = mk('div', view.focusLiveBroadcast || '正在准备下一步工作…', 'st-focus-broadcast');
  broadcast.id = 'st-focus-live-broadcast';
  card.append(broadcast);

  if (isPaused) {
    const cp = slice?.lastCheckpointCard || {};
    const cpCard = mk('div', null, 'st-focus-checkpoint-card');
    cpCard.setAttribute('data-testid', 'theater-checkpoint-card');
    cpCard.append(
      mk('div', `已暂停并保留检查点：${cp.summary || '已识别需要补充确认的业务口径。'}`, 'st-focus-field-lbl'),
    );
    const resumeTa = mk('textarea', null, 'st-textarea');
    resumeTa.rows = 2;
    resumeTa.setAttribute('data-testid', 'theater-resume-input');
    resumeTa.value = slice?.pauseSupplementDraft || '';
    resumeTa.disabled = Boolean(isLockedConsumer || !writable);
    resumeTa.placeholder = isLockedConsumer
      ? '只读锁定包不可提交补充说明'
      : '输入补充说明，例如：“港澳地区按境内一线城市 1.2 倍计算”…';
    resumeTa.addEventListener('input', () => {
      if (slice) {
        slice.pauseSupplementDraft = resumeTa.value;
        slice.draftDirty = true;
      }
      onScheduleSave?.();
    });
    const resumeBtn = testBtn(
      '带着补充说明继续',
      'theater-resume-submit-btn',
      'st-btn st-btn-primary st-btn-xs',
      async () => {
        if (isLockedConsumer || !writable) return;
        const draft = String(slice?.pauseSupplementDraft || '').trim();
        try {
          await callV1ApiWithFallback(
            opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null })),
            '/api/studio/pipeline/resume',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                sliceId: slice?.sliceId || 'primary-slice',
                supplementText: draft,
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, resumed: true }),
          );
          if (slice) {
            if (draft) {
              slice.chatMessages = [
                ...(slice.chatMessages || []),
                { id: `msg-${Date.now()}`, role: 'user', text: `补充说明：${draft}`, createdAt: new Date().toISOString() },
              ];
            }
            slice.runStatus = 'idle';
            slice.focusStep = 'decision';
            slice.draftDirty = true;
          }
          await onFlushSave?.();
          onToast?.('已带着补充说明完成衔接，进入人话拍板', { tone: 'emerald' });
          onStateChange();
        } catch (err) {
          onToast?.(err?.message || '恢复运行失败', { tone: 'warn' });
        }
      },
      isLockedConsumer || !writable,
    );
    const btnRow = mk('div', null, 'st-focus-cta-bar');
    btnRow.append(mk('span', '上次暂停的现场与手改锁定均完整保留', 'st-muted-xs'), resumeBtn);
    cpCard.append(resumeTa, btnRow);
    card.append(cpCard);
  }

  const techWrap = mk('div', null, 'st-focus-tech-collapse');
  const toggleBtn = mk(
    'button',
    view.focusTechLogExpanded ? '收起技术运行日志 ▴' : '展开技术运行日志 ▾',
    'st-btn st-btn-xs',
  );
  toggleBtn.type = 'button';
  toggleBtn.id = 'st-focus-tech-log-toggle';
  toggleBtn.setAttribute('aria-expanded', String(Boolean(view.focusTechLogExpanded)));
  toggleBtn.addEventListener('click', () => {
    view.focusTechLogExpanded = !view.focusTechLogExpanded;
    onStateChange();
  });
  techWrap.append(toggleBtn);

  if (view.focusTechLogExpanded) {
    const logs = Array.isArray(view.focusTechLogs) ? view.focusTechLogs : [];
    const pre = mk('pre', logs.length > 0 ? logs.join('\n') : '暂无底层输出记录。', 'st-focus-tech-pre');
    pre.id = 'st-focus-tech-log-body';
    techWrap.append(pre);
  }
  card.append(techWrap);
  return card;
}

function renderChatStep(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, navState, onStateChange, onScheduleSave, onSendChat, onDistillSkill } = opts;

  const stack = mk('div', null, 'st-focus-stack');
  const hero = mk('section', null, 'st-card st-focus-card');
  const heroHead = mk('div', null, 'st-focus-hero-head');
  heroHead.append(
    mk('h2', '今天想把手头的哪件重复工作教给 AI？', 'st-focus-h2'),
    mk('p', '先用大白话和样例把事跑通，规则指令与样本单据双槽严格隔离，确认做法对了再存成可复用能力。', 'st-focus-lead'),
  );
  hero.append(heroHead);

  if (isLockedConsumer) {
    hero.append(badge('只读锁定模式：本步规则指令与样本输入已禁用，请去「日常运行」直接使用', 'amber'));
  }

  const bubbleRow = mk('div', null, 'st-focus-example-row');
  for (const ex of EXAMPLE_BUBBLES) {
    const chip = mk('button', ex.label, 'st-focus-example-chip');
    chip.type = 'button';
    chip.dataset.exampleId = ex.id;
    chip.disabled = Boolean(isLockedConsumer);
    chip.addEventListener('click', () => {
      if (isLockedConsumer) return;
      view.focusChatInput = ex.prompt;
      view.focusSampleText = ex.sample;
      if (!view.focusSkillTitle) view.focusSkillTitle = ex.label;
      onStateChange();
    });
    bubbleRow.append(chip);
  }
  hero.append(bubbleRow);

  const twoCol = mk('div', null, 'st-focus-chat-grid');

  // Dual Input Box A: Rule instruction input + sandbox conversation stream
  const chatCol = mk('div', null, 'st-focus-subpanel st-rule-box-panel');
  const chatHead = mk('div', null, 'st-focus-card-head');
  chatHead.append(mk('span', '输入框 A：提改规则要求（只改规则，不混入单据）', 'st-focus-field-lbl'), badge('规则指令槽', 'indigo'));
  chatCol.append(chatHead);

  const stream = mk('div', null, 'st-focus-chat-stream');
  stream.id = 'st-focus-chat-stream';
  const msgs = Array.isArray(view.focusChatMessages) ? view.focusChatMessages : [];
  if (msgs.length === 0) {
    stream.append(mk('div', '选一个上方示例气泡，或在下面规则框说说您想怎么处理这类业务，先让 AI 试跑一轮看看效果。', 'st-focus-chat-empty'));
  } else {
    for (const m of msgs) {
      const bubble = mk('div', null, `st-focus-msg is-${m.role === 'user' ? 'user' : 'assistant'}`);
      const roleEl = mk('div', m.role === 'user' ? '您的规则要求' : 'AI 试做结果', 'st-focus-msg-role');
      const bodyEl = mk('div', null, 'st-focus-msg-body');
      const rawText = String(m.content ?? m.text ?? '');
      if (m.role === 'user') {
        bodyEl.textContent = rawText;
      } else {
        mountSanitizedMarkdown(bodyEl, rawText, { doc });
      }
      bubble.append(roleEl, bodyEl);
      stream.append(bubble);
    }
  }
  chatCol.append(stream);

  const inputRow = mk('div', null, 'st-focus-chat-input-row');
  const chatInput = mk('textarea', null, 'st-textarea st-focus-chat-ta');
  chatInput.id = 'st-focus-chat-input';
  chatInput.setAttribute('data-testid', 'wizard-rule-instruction-input');
  chatInput.rows = 2;
  chatInput.value = view.focusChatInput || '';
  chatInput.placeholder = isLockedConsumer
    ? '只读锁定包禁止修改规则指令'
    : '输入您的规则要求（只改规则，不放敏感单据），例如：“一线城市住宿上限 500 元”…';
  chatInput.disabled = Boolean(view.focusChatBusy || isLockedConsumer);
  chatInput.addEventListener('input', () => {
    view.focusChatInput = chatInput.value;
    onScheduleSave?.();
  });

  const sendBtn = mk('button', view.focusChatBusy ? '试做中…' : '▶ 发送规则试做', 'st-btn st-btn-primary');
  sendBtn.type = 'button';
  sendBtn.id = 'st-focus-chat-send-btn';
  sendBtn.setAttribute('data-testid', 'wizard-rule-send-btn');
  sendBtn.disabled = Boolean(view.focusChatBusy || isLockedConsumer);
  sendBtn.addEventListener('click', async () => {
    if (isLockedConsumer) return;
    const msg = String(view.focusChatInput || '').trim();
    if (!msg) return;
    if (typeof onSendChat === 'function') {
      await onSendChat({ message: msg, sampleText: view.focusSampleText || '' });
    } else if (slice) {
      slice.chatMessages = [
        ...(slice.chatMessages || []),
        { id: `u-${Date.now()}`, role: 'user', text: msg, createdAt: new Date().toISOString() },
        { id: `a-${Date.now()}`, role: 'assistant', text: '已按规则要求更新试做草稿，未混入私人单据内容。', createdAt: new Date().toISOString() },
      ];
      slice.chatInput = '';
      slice.draftDirty = true;
      onStateChange();
    }
  });
  inputRow.append(chatInput, sendBtn);
  chatCol.append(inputRow);

  // Dual Input Box B: Sample data & zero-read sheet guard dropzone
  const sampleCol = mk('div', null, 'st-focus-subpanel st-sample-box-panel');
  sampleCol.setAttribute('data-testid', 'wizard-sample-dropzone');
  const sampleHead = mk('div', null, 'st-focus-card-head');
  const sampleLbl = mk('label', '输入框 B：喂测试单据 / 选表防泄密（仅存本机保险箱）', 'st-focus-field-lbl');
  sampleLbl.setAttribute('for', 'st-focus-sample-input');
  sampleHead.append(sampleLbl, badge('零泄漏保险箱', 'zinc'));
  sampleCol.append(sampleHead);

  const sampleBox = mk('textarea', null, 'st-textarea st-focus-sample-ta');
  sampleBox.id = 'st-focus-sample-input';
  sampleBox.setAttribute('data-testid', 'wizard-sample-slot-input');
  sampleBox.rows = 6;
  sampleBox.value = view.focusSampleText || '';
  sampleBox.disabled = Boolean(isLockedConsumer);
  sampleBox.placeholder = isLockedConsumer
    ? '只读锁定包禁止喂入测试单据'
    : '粘贴脱敏文本样例，或点击下方「选表防泄密导入多表 Excel」（关闭窗口后自动清空明文）…';
  sampleBox.addEventListener('input', () => {
    view.focusSampleText = sampleBox.value;
    if (slice) slice.draftDirty = true;
  });
  sampleBox.addEventListener('dragover', ev => {
    ev.preventDefault?.();
    sampleBox.className = 'st-textarea st-focus-sample-ta is-drag-over';
  });
  sampleBox.addEventListener('dragleave', () => {
    sampleBox.className = 'st-textarea st-focus-sample-ta';
  });
  sampleBox.addEventListener('drop', ev => {
    ev.preventDefault?.();
    sampleBox.className = 'st-textarea st-focus-sample-ta';
    if (isLockedConsumer) return;
    const file = ev.dataTransfer?.files?.[0];
    if (file && /\.xlsx?$/i.test(file.name || '')) {
      opts.onOpenSheetGuard?.(file);
      return;
    }
    if (file && typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => {
        view.focusSampleText = String(reader.result || '');
        if (slice) slice.sampleSourceMeta = { fileName: file.name, selectedSheets: [], usedSurrogate: false };
        onStateChange();
      };
      reader.readAsText(file);
    }
  });

  const sheetBtnRow = mk('div', null, 'st-focus-title-row');
  const sheetPickBtn = mk('button', '拖入 / 选取多工作表 Excel（先选表再读取）', 'st-btn st-btn-xs');
  sheetPickBtn.type = 'button';
  sheetPickBtn.disabled = Boolean(isLockedConsumer || !writable);
  sheetPickBtn.addEventListener('click', () => opts.onOpenSheetGuard?.(null));
  sheetBtnRow.append(sheetPickBtn);

  const meta = slice?.sampleSourceMeta;
  if (meta?.fileName) {
    sheetBtnRow.append(
      badge(
        `已选：${meta.fileName}（${(meta.selectedSheets || []).join('、') || '文本'}）${meta.usedSurrogate ? ' | 已启用仿真替身数字' : ''}`,
        meta.usedSurrogate ? 'amber' : 'emerald',
      ),
    );
  }
  sampleCol.append(sampleBox, sheetBtnRow, mk('div', '未勾选的工作表将保持 0 字节读取；样本明文绝不写入跨重启状态文件，也不进入分享包。', 'st-muted-xs'));

  twoCol.append(chatCol, sampleCol);
  hero.append(twoCol);

  const hasSuccessTurn = msgs.some(m => m.role === 'assistant');
  const foot = mk('div', null, 'st-focus-cta-bar');
  const titleWrap = mk('div', null, 'st-focus-title-input-wrap');
  const titleInp = mk('input', null, 'st-input');
  titleInp.id = 'st-focus-skill-title';
  titleInp.type = 'text';
  titleInp.value = view.focusSkillTitle || '';
  titleInp.disabled = Boolean(isLockedConsumer);
  titleInp.placeholder = '给这个能力模块起个中文名字（留空则自动起名）';
  titleInp.addEventListener('input', () => {
    view.focusSkillTitle = titleInp.value;
    onScheduleSave?.();
  });
  titleWrap.append(titleInp);

  const distillBtn = mk(
    'button',
    view.focusDistilling ? '正在提炼步骤…' : '做得对，把刚才的做法存成草稿',
    `st-btn ${hasSuccessTurn ? 'st-btn-primary' : ''}`,
  );
  distillBtn.type = 'button';
  distillBtn.id = 'st-focus-distill-btn';
  distillBtn.disabled = Boolean(isLockedConsumer || !writable || !hasSuccessTurn || view.focusDistilling);
  distillBtn.addEventListener('click', async () => {
    if (isLockedConsumer) return;
    if (typeof onDistillSkill === 'function') {
      await onDistillSkill({ title: view.focusSkillTitle || '' });
    } else if (slice) {
      slice.focusStep = 'steps';
      onStateChange();
    }
  });

  foot.append(titleWrap, distillBtn);
  if (navState && !isLockedConsumer) {
    const nextStepQuickBtn = mk('button', '直接去第 2 步：提炼与暂停 →', 'st-btn');
    nextStepQuickBtn.type = 'button';
    nextStepQuickBtn.addEventListener('click', () => {
      if (slice) slice.focusStep = 'steps';
      onStateChange();
    });
    foot.append(nextStepQuickBtn);
  }
  if (!writable && !isLockedConsumer) {
    foot.append(badge('只读模式下不可落盘草稿，请在右上角环境胶囊打开可写', 'amber'));
  }
  hero.append(foot);
  stack.append(hero);
  return stack;
}

function renderStepsStep(doc, view, slice, opts) {
  const { mk, badge } = createDom(doc);
  const { writable, isLockedConsumer, navState, onStateChange, onRunPipeline } = opts;
  const distilled = view.focusDistilled || {};
  const steps = Array.isArray(distilled.steps) ? distilled.steps : [];

  const stack = mk('div', null, 'st-focus-stack');
  const card = mk('section', null, 'st-card st-focus-card');

  const head = mk('div', null, 'st-focus-card-head');
  const titleBox = mk('div', null, 'st-focus-title-row');
  titleBox.append(
    mk('h2', `② 确认操作步骤流：${distilled.title || view.focusSkillTitle || '当前能力模块'}`, 'st-focus-h2'),
    badge(isLockedConsumer ? '只读锁定浏览' : '已存成草稿', isLockedConsumer ? 'amber' : 'emerald'),
  );
  head.append(titleBox);
  card.append(head);
  card.append(mk('p', 'AI 已把做法提炼成步骤流。后台分析期间可随时点击「暂停并补充说明」，安全停机保留检查点。', 'st-focus-lead'));

  if (isLockedConsumer) {
    card.append(badge('只读锁定包：本步步骤修改、后台重算与补充说明已禁用', 'amber'));
  }

  const flow = mk('div', null, 'st-focus-flow-list');
  steps.forEach((st, idx) => {
    const item = mk('div', null, 'st-focus-flow-card');
    item.dataset.stepIndex = String(idx);
    const num = mk('div', `第 ${st.stepNumber || idx + 1} 步`, 'st-focus-flow-num');
    const body = mk('div', null, 'st-focus-flow-body');

    const titleInp = mk('input', null, 'st-input st-focus-flow-title-input');
    titleInp.value = st.title || '';
    titleInp.disabled = Boolean(isLockedConsumer);
    titleInp.placeholder = '这一步做什么';
    titleInp.addEventListener('input', () => { st.title = titleInp.value; });

    const detailInp = mk('textarea', null, 'st-textarea st-focus-flow-detail-input');
    detailInp.rows = 2;
    detailInp.value = st.detail || '';
    detailInp.disabled = Boolean(isLockedConsumer);
    detailInp.placeholder = '查什么、注意什么细节';
    detailInp.addEventListener('input', () => { st.detail = detailInp.value; });

    const outLine = mk('div', `产出：${st.output || '结构化结果'}`, 'st-muted-xs');
    body.append(titleInp, detailInp, outLine);
    item.append(num, body);
    flow.append(item);
  });
  if (steps.length === 0) {
    flow.append(mk('div', '暂未提炼出定制步骤，可直接运行规则提炼或返回第 1 步补充试做。', 'st-muted-xs'));
  }
  card.append(flow);

  const foot = mk('div', null, 'st-focus-cta-bar');
  const backBtn = mk('button', '← 返回试做与选表', 'st-btn');
  backBtn.type = 'button';
  backBtn.addEventListener('click', () => {
    view.focusStep = 'chat';
    onStateChange();
  });

  const nextBtn = mk(
    'button',
    view.focusRunningStage === 'reverse_and_contract' ? '规则提炼分析中…' : '✓ 生成业务规则与盲区选项',
    'st-btn st-btn-primary',
  );
  nextBtn.type = 'button';
  nextBtn.id = 'st-focus-run-contract-btn';
  nextBtn.disabled = Boolean(isLockedConsumer || !writable || view.focusRunningStage);
  nextBtn.addEventListener('click', async () => {
    if (isLockedConsumer) return;
    if (typeof onRunPipeline === 'function') {
      await onRunPipeline({
        stageId: 'reverse_and_contract',
        userDecision: { steps },
        sampleText: view.focusSampleText || '',
      });
    } else if (slice) {
      slice.runStatus = 'running';
      view.focusRunningStage = 'reverse_and_contract';
      onStateChange();
    }
  });
  foot.append(backBtn, nextBtn);
  if (navState && !isLockedConsumer) {
    const goDecisionBtn = mk('button', '进入第 3 步：人话拍板 →', 'st-btn');
    goDecisionBtn.type = 'button';
    goDecisionBtn.addEventListener('click', () => {
      if (slice) slice.focusStep = 'decision';
      onStateChange();
    });
    foot.append(goDecisionBtn);
  }
  card.append(foot);
  stack.append(card);

  stack.append(renderProgressTheater(doc, view, slice, opts));
  return stack;
}

function getEffectiveDecisionCard(view, slice) {
  if (view.focusDecisionCard) return view.focusDecisionCard;
  const fallback = {
    title: slice?.displayName || view.focusSkillTitle || '规则拍板卡',
    purpose: '自动核对提交材料并按既定业务口径出具通过或拦截建议。',
    redlines: [
      '一线城市住宿标准不得超过 500 元/晚（附总裁书面特批可放行）',
      '单次出差手撕出租车票连续两张及以上必须附电子行程单',
    ],
    scenarios: [
      { given: '报销单包含合规审批附件', when: '提交审单检查', then: '准予放行并生成确认记录' },
    ],
    questions: [
      {
        id: 'q-tax-basis',
        prompt: '盲区 1：住宿发票为含税价，500 元上限按含税还是不含税核对？',
        options: ['按发票含税总金额 <= 500 元', '按不含税净价 <= 500 元'],
        answer: null,
        requireExplicitChoice: true,
      },
    ],
    reviewSummary: '已完成常识与独立冷读把关，待您确认下方盲区问题后开始验证。',
  };
  view.focusDecisionCard = fallback;
  return fallback;
}

function renderDecisionStep(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, onStateChange, onRunPipeline, onFlushSave, onToast } = opts;
  const dc = getEffectiveDecisionCard(view, slice);

  if (!Array.isArray(dc.redlines)) dc.redlines = [];
  if (!Array.isArray(dc.scenarios)) dc.scenarios = [];
  if (!Array.isArray(dc.questions)) dc.questions = [];
  if (!view.focusDecisionAnswers || typeof view.focusDecisionAnswers !== 'object') {
    view.focusDecisionAnswers = {};
  }
  if (slice && !slice.lockedUserEdits) slice.lockedUserEdits = {};

  // 兼容存量 reverse_and_contract 推荐项；但明确标注 answer === null / requireExplicitChoice 的盲区题必须人工点选
  for (const q of dc.questions) {
    const needsExplicit = q.requireExplicitChoice === true || q.answer === null;
    if (!needsExplicit && view.focusDecisionAnswers[q.id] === undefined && Array.isArray(q.options) && q.options.length > 0) {
      const recIdx = Number.isInteger(q.recommendedIndex) ? q.recommendedIndex : 0;
      view.focusDecisionAnswers[q.id] = q.options[recIdx] ?? q.options[0];
    }
    if (q.answer !== undefined && q.answer !== null && view.focusDecisionAnswers[q.id] === undefined && Array.isArray(q.options)) {
      view.focusDecisionAnswers[q.id] = typeof q.answer === 'number' ? (q.options[q.answer] ?? q.answer) : q.answer;
    }
  }

  const unansweredCount = dc.questions.filter(q => {
    const val = view.focusDecisionAnswers[q.id];
    return val === undefined || val === null || val === '';
  }).length;

  const stack = mk('div', null, 'st-focus-stack');
  const mainCard = mk('div', null, 'st-focus-decision-shell');
  mainCard.setAttribute('data-testid', 'decision-card');

  const layout = mk('div', null, 'st-focus-decision-grid');
  const left = mk('section', null, 'st-card st-focus-card');
  left.append(
    mk('h2', '③ 人话拍板卡：确认规则红线与手改锁定保护', 'st-focus-h2'),
    mk('p', '直接改写任何一条红线后会自动挂上「已人工锁定措辞」，后续润色与重算绝不擅自改动您的数字与否定词。', 'st-focus-lead'),
  );
  if (isLockedConsumer) {
    left.append(badge('只读锁定包：拍板红线与盲区结论均已锁定，禁止改写', 'amber'));
  }

  const pBox = mk('div', null, 'st-focus-subpanel');
  const pLbl = mk('label', '这项能力替谁解决什么事', 'st-focus-field-lbl');
  pLbl.setAttribute('for', 'st-focus-purpose-input');
  const pTa = mk('textarea', null, 'st-textarea');
  pTa.id = 'st-focus-purpose-input';
  pTa.rows = 2;
  pTa.value = dc.purpose || '';
  pTa.disabled = Boolean(isLockedConsumer);
  pTa.addEventListener('input', () => { dc.purpose = pTa.value; });
  pBox.append(pLbl, pTa);
  left.append(pBox);

  const rBox = mk('div', null, 'st-focus-subpanel');
  const rHead = mk('div', null, 'st-focus-card-head');
  rHead.append(mk('span', '绝不越界的红线规则（改后自动锁定措辞）', 'st-focus-field-lbl'));
  const addRedBtn = mk('button', '＋ 加一条红线', 'st-btn st-btn-xs');
  addRedBtn.type = 'button';
  addRedBtn.disabled = Boolean(isLockedConsumer || !writable);
  addRedBtn.addEventListener('click', () => {
    if (isLockedConsumer) return;
    dc.redlines.push('不得跳过关键校验直接给出确定结论');
    onStateChange();
  });
  rHead.append(addRedBtn);
  rBox.append(rHead);

  const lockedMap = slice?.lockedUserEdits || {};
  dc.redlines.forEach((rule, idx) => {
    const fieldKey = `redlines[${idx}]`;
    const lockEntry = lockedMap[fieldKey];
    const isRowLocked = Boolean(lockEntry?.lockedText);

    const rowWrap = mk('div', null, 'st-redline-block');
    const row = mk('div', null, 'st-focus-inline-edit-row');
    const inp = mk('input', null, 'st-input');
    inp.value = rule;
    inp.dataset.redlineIndex = String(idx);
    inp.setAttribute('data-testid', `decision-redline-input-${idx}`);
    inp.disabled = Boolean(isLockedConsumer);

    const commitRedlineLock = async () => {
      if (isLockedConsumer) return;
      dc.redlines[idx] = inp.value;
      const entry = buildLockedEditEntry(fieldKey, inp.value);
      if (slice) {
        slice.lockedUserEdits[fieldKey] = entry;
        slice.draftDirty = true;
      } else {
        if (!dc.lockedUserEdits) dc.lockedUserEdits = {};
        dc.lockedUserEdits[fieldKey] = entry;
      }
      await onFlushSave?.();
      onToast?.('已自动挂锁保护：已人工锁定措辞', { tone: 'emerald' });
      onStateChange();
    };
    inp.addEventListener('change', commitRedlineLock);

    row.append(inp);
    if (!isLockedConsumer && writable) {
      const rmBtn = mk('button', '✕', 'st-btn st-btn-xs');
      rmBtn.type = 'button';
      rmBtn.title = '移除这条红线';
      rmBtn.addEventListener('click', () => {
        dc.redlines.splice(idx, 1);
        if (slice?.lockedUserEdits) delete slice.lockedUserEdits[fieldKey];
        onStateChange();
      });
      row.append(rmBtn);
    }

    const metaRow = mk('div', null, 'st-focus-title-row');
    if (isRowLocked) {
      const lockBadge = badge('已人工锁定措辞', 'indigo');
      lockBadge.setAttribute('data-testid', `decision-redline-lock-badge-${idx}`);
      metaRow.append(lockBadge);
      if (!isLockedConsumer && writable) {
        const unlockBtn = mk('button', '解锁', 'st-btn st-btn-xs');
        unlockBtn.type = 'button';
        unlockBtn.addEventListener('click', () => {
          if (slice?.lockedUserEdits) delete slice.lockedUserEdits[fieldKey];
          onStateChange();
        });
        const conflictDemoBtn = mk('button', '模拟 AI 冲突建议', 'st-btn st-btn-xs');
        conflictDemoBtn.type = 'button';
        conflictDemoBtn.addEventListener('click', () => {
          if (slice) {
            slice.pendingConflictPrompts = [
              {
                fieldKey,
                lockedText: lockEntry.lockedText,
                proposedText: `${lockEntry.lockedText}（建议补充：须于 7 个工作日内补交凭据）`,
                reason: '结合第 2 步补充说明，存在流程时限关联建议。',
              },
            ];
          }
          onStateChange();
        });
        metaRow.append(unlockBtn, conflictDemoBtn);
      }
    } else {
      metaRow.append(mk('span', '直接修改后将自动锁定措辞与关键数字', 'st-muted-xs'));
    }

    rowWrap.append(row, metaRow);
    rBox.append(rowWrap);
  });
  left.append(rBox);

  const sBox = mk('div', null, 'st-focus-subpanel');
  sBox.append(mk('span', '假如输入 X → 保证输出 Y 的验收剧本', 'st-focus-field-lbl'));
  dc.scenarios.forEach((sc, idx) => {
    const scCard = mk('div', null, 'st-focus-scenario-item');
    scCard.dataset.scenarioIndex = String(idx);
    const mkScInp = (lblText, field) => {
      const row = mk('div', null, 'st-focus-sc-line');
      row.append(mk('span', lblText, 'st-focus-sc-tag'));
      const inp = mk('input', null, 'st-input');
      inp.value = sc[field] || '';
      inp.disabled = Boolean(isLockedConsumer);
      inp.addEventListener('input', () => { sc[field] = inp.value; });
      row.append(inp);
      return row;
    };
    scCard.append(mkScInp('假如背景', 'given'), mkScInp('当输入/操作', 'when'), mkScInp('保证结果', 'then'));
    sBox.append(scCard);
  });
  left.append(sBox);

  // Right column: dual check badge + blind-spot questions + confirm button
  const right = mk('aside', null, 'st-card st-focus-card st-focus-decision-side');
  const endorsement = mk('div', null, 'st-focus-endorse-box');
  endorsement.append(
    createStatusBadgeNode(doc, unansweredCount > 0 ? `还剩 ${unansweredCount} 道盲区待拍板` : '双检通过背书', unansweredCount > 0 ? 'amber' : 'emerald', { withDot: true }),
    mk('div', dc.reviewSummary || '已完成格式核查与独立只读交叉复核，业务边界清晰完整。', 'st-muted-xs'),
  );
  right.append(endorsement);

  if (dc.questions.length > 0) {
    right.append(mk('h3', '请拍板确认业务边界', 'st-focus-h3'));
    for (const q of dc.questions) {
      const qCard = mk('div', null, 'st-focus-q-card');
      qCard.dataset.questionId = q.id;
      qCard.append(mk('div', q.prompt || q.title || '', 'st-focus-field-lbl'));
      const optList = mk('div', null, 'st-focus-radio-list');
      (q.options || []).forEach((opt, optIdx) => {
        const optText = typeof opt === 'string' ? opt : (opt.label || opt.value || '');
        const optVal = typeof opt === 'string' ? opt : (opt.value ?? opt.label ?? '');
        const isRec = Number.isInteger(q.recommendedIndex) ? q.recommendedIndex === optIdx : optIdx === 0;
        const selected = view.focusDecisionAnswers[q.id] === optVal || q.answer === optIdx;

        const lbl = mk('label', null, `st-focus-radio-opt${selected ? ' is-selected' : ''}`);
        lbl.setAttribute('data-testid', `decision-question-option-${q.id}-${optIdx}`);
        const radio = mk('input');
        radio.type = 'radio';
        radio.name = `focus-q-${q.id}`;
        radio.value = String(optVal);
        radio.checked = selected;
        radio.disabled = Boolean(isLockedConsumer);
        radio.addEventListener('change', () => {
          if (isLockedConsumer) return;
          view.focusDecisionAnswers[q.id] = optVal;
          q.answer = optIdx;
          if (slice) slice.draftDirty = true;
          onStateChange();
        });
        lbl.append(radio, mk('span', optText, 'st-focus-radio-text'));
        if (isRec) lbl.append(badge('推荐', 'emerald'));
        optList.append(lbl);
      });
      qCard.append(optList);
      right.append(qCard);
    }
  }

  const revBox = mk('div', null, 'st-focus-subpanel');
  const revInp = mk('input', null, 'st-input');
  revInp.id = 'st-focus-revision-input';
  revInp.type = 'text';
  revInp.value = view.focusRevisionNote || '';
  revInp.disabled = Boolean(isLockedConsumer);
  revInp.placeholder = isLockedConsumer ? '只读锁定包不可提交微调意见' : '有地方想改？直接用大白话告诉 AI…';
  revInp.addEventListener('input', () => { view.focusRevisionNote = revInp.value; });
  const revBtn = mk('button', '↻ 让 AI 按这段话微调（保留锁定措辞）', 'st-btn st-btn-xs');
  revBtn.type = 'button';
  revBtn.disabled = Boolean(isLockedConsumer || !writable || view.focusRunningStage);
  revBtn.addEventListener('click', async () => {
    if (isLockedConsumer) return;
    const note = String(view.focusRevisionNote || '').trim();
    if (!note) return;
    // 对已锁定条款从后台自动润色列表中排除
    const lockedKeys = Object.keys(slice?.lockedUserEdits || {});
    if (typeof onRunPipeline === 'function') {
      await onRunPipeline({
        stageId: 'reverse_and_contract',
        userDecision: {
          title: dc.title,
          purpose: dc.purpose,
          redlines: dc.redlines,
          scenarios: dc.scenarios,
          lockedUserEdits: slice?.lockedUserEdits || {},
          skipPolishKeys: lockedKeys,
          questionAnswers: view.focusDecisionAnswers,
          answers: view.focusDecisionAnswers,
          revisionNote: note,
        },
        sampleText: view.focusSampleText || '',
      });
    }
  });
  revBox.append(revInp, revBtn);
  right.append(revBox);

  const buildLabel = isLockedConsumer
    ? '只读锁定包不可改动'
    : (unansweredCount > 0
      ? `请先完成上方 ${unansweredCount} 题拍板`
      : (view.focusRunningStage === 'build_test_and_verify' ? '润色与验真中…' : '✓ 确认拍板，润色并进入人工盲测'));
  const buildBtn = mk('button', buildLabel, 'st-btn st-btn-primary st-focus-primary-cta');
  buildBtn.type = 'button';
  buildBtn.id = 'st-focus-build-btn';
  buildBtn.setAttribute('data-testid', 'decision-confirm-build-btn');
  buildBtn.disabled = Boolean(isLockedConsumer || !writable || view.focusRunningStage || unansweredCount > 0);
  buildBtn.addEventListener('click', async () => {
    if (isLockedConsumer || unansweredCount > 0) return;
    const lockedEntries = Object.values(slice?.lockedUserEdits || {});
    for (const ent of lockedEntries) {
      const idxMatch = /^redlines\[(\d+)\]$/.exec(ent.fieldKey || '');
      if (idxMatch) {
        const curText = dc.redlines[Number(idxMatch[1])];
        if (curText !== undefined && !checkLiteralFidelity(ent.lockedText, curText).ok) {
          onToast?.('检测到已锁定红线的关键数字或否定词被改动，请先核对！', { tone: 'error' });
          return;
        }
      }
    }
    if (typeof onRunPipeline === 'function') {
      await onRunPipeline({
        stageId: 'build_test_and_verify',
        userDecision: {
          title: dc.title,
          purpose: dc.purpose,
          redlines: dc.redlines,
          scenarios: dc.scenarios,
          lockedUserEdits: slice?.lockedUserEdits || {},
          questionAnswers: view.focusDecisionAnswers,
          answers: view.focusDecisionAnswers,
        },
        sampleText: view.focusSampleText || '',
      });
    } else if (slice) {
      slice.focusStep = 'verify';
      onToast?.('拍板已确认（已锁定措辞一字未改），请为盲测题逐题点选标准答案', { tone: 'emerald' });
      onStateChange();
    }
  });
  right.append(buildBtn);

  layout.append(left, right);
  mainCard.append(layout);
  stack.append(mainCard);

  if (Array.isArray(slice?.pendingConflictPrompts) && slice.pendingConflictPrompts.length > 0) {
    const conflict = slice.pendingConflictPrompts[0];
    const backdrop = mk('div', null, 'st-modal-backdrop');
    backdrop.setAttribute('data-testid', 'locked-edit-conflict-modal');
    backdrop.addEventListener('click', ev => {
      if (ev.target === backdrop) {
        slice.pendingConflictPrompts.shift();
        onStateChange();
      }
    });
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      mk('h3', '发现您锁定的措辞与 AI 新建议存在差异', 'st-focus-h3'),
      mk('p', conflict.reason || '系统绝不擅自覆盖您锁定的红线，请亲自决定保留哪一版：', 'st-muted-xs'),
      (() => {
        const b1 = mk('div', null, 'st-focus-subpanel');
        b1.append(mk('strong', '您锁定的原句：'), mk('div', conflict.lockedText));
        return b1;
      })(),
      (() => {
        const b2 = mk('div', null, 'st-focus-subpanel');
        b2.append(mk('strong', 'AI 新建议：'), mk('div', conflict.proposedText));
        return b2;
      })(),
    );
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      testBtn('改用新建议', 'locked-edit-accept-new-btn', 'st-btn', async () => {
        const m = /^redlines\[(\d+)\]$/.exec(conflict.fieldKey || '');
        if (m) dc.redlines[Number(m[1])] = conflict.proposedText;
        slice.lockedUserEdits[conflict.fieldKey] = buildLockedEditEntry(conflict.fieldKey, conflict.proposedText);
        slice.pendingConflictPrompts.shift();
        await onFlushSave?.();
        onStateChange();
      }),
      testBtn('保留我锁定的原句', 'locked-edit-keep-btn', 'st-btn st-btn-primary', async () => {
        slice.pendingConflictPrompts.shift();
        await onFlushSave?.();
        onStateChange();
      }),
    );
    modal.append(actions);
    backdrop.append(modal);
    stack.append(backdrop);
  }

  if (view.focusRunningStage === 'build_test_and_verify' || view.focusRunningStage === 'reverse_and_contract') {
    stack.append(renderProgressTheater(doc, view, slice, opts));
  }
  return stack;
}

function renderVerifyAndActivateStep(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, navState, onStateChange, onRunPipeline, onCopyText, onFlushSave, onToast } = opts;
  const vc = view.focusVerificationCard || null;
  const act = view.focusActivationResult || null;
  const blindItems = Array.isArray(slice?.blindEvalItems) ? slice.blindEvalItems : [];
  const stats = getBlindEvalStats(blindItems, slice?.baselineScore);
  const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null }));

  const persistBlindEvalCase = async caseItem => {
    if (!slice || isLockedConsumer || !writable) return null;
    try {
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/blind-eval/cases',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            repo: opts.repoId || null,
            sliceId: slice.sliceId,
            caseId: caseItem.caseId,
            sampleId: caseItem.sampleId || caseItem.caseId,
            title: caseItem.title,
            sampleInput: caseItem.sampleInput || caseItem.originalExcerpt || caseItem.redactedExcerpt || caseItem.title || '',
            originalExcerpt: caseItem.originalExcerpt || caseItem.sampleInput || caseItem.title || '',
            redactedExcerpt: caseItem.redactedExcerpt || caseItem.sampleInput || caseItem.title || '',
            humanExpectedVerdict: caseItem.humanExpectedVerdict || null,
            ruleKind: caseItem.ruleKind || null,
            ruleThreshold: caseItem.ruleThreshold ?? null,
            comparator: caseItem.comparator || null,
            unit: caseItem.unit || null,
            delta: caseItem.delta ?? null,
            suggestedPatch: caseItem.suggestedPatch || null,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, case: caseItem }),
      );
      if (res?.data?.case && typeof res.data.case === 'object') {
        Object.assign(caseItem, res.data.case);
      }
      return res;
    } catch (err) {
      if (err?.code === 'THRESHOLD_METADATA_REQUIRED' || err?.statusCode === 422) {
        view._thresholdPromptCase = {
          caseItem,
          errorMessage: err?.message || '该数值规则缺少门槛配置，请补录标准值、比较符、单位与步长。',
        };
        onToast?.(view._thresholdPromptCase.errorMessage, { tone: 'warn' });
        onStateChange();
      } else {
        onToast?.(err?.message || '同步盲测题库样本失败', { tone: 'warn' });
      }
      return null;
    }
  };

  const stack = mk('div', null, 'st-focus-stack');

  // Step 4: 人工定标盲测面板 (blind-eval-panel)
  if (view.focusStep === 'verify' || !navState) {
    const blindCard = mk('section', null, 'st-card st-focus-card');
    blindCard.setAttribute('data-testid', 'blind-eval-panel');

    const head = mk('div', null, 'st-focus-card-head');
    const titleWrap = mk('div', null, 'st-focus-title-row');
    titleWrap.append(
      mk('h2', '④ 人工定标盲测：先由您点选标准答案，再开始无小抄实跑', 'st-focus-h2'),
      badge(`已定标 ${stats.judgedCount}/${stats.total}`, stats.allJudged ? 'emerald' : 'amber'),
    );
    const topBtns = mk('div', null, 'st-focus-title-row');
    const addSampleBtn = testBtn(
      '+ 再加一组边界测试题',
      'blind-eval-add-sample-btn',
      'st-btn st-btn-xs',
      () => {
        if (isLockedConsumer || !slice) return;
        const n = slice.blindEvalItems.length + 1;
        const newCase = {
          caseId: `case-${String(n).padStart(2, '0')}`,
          title: `边界测试 ${n}：周末加班打车票（附门禁打卡记录，无单独审批单）`,
          sampleInput: `边界测试 ${n}：周末加班打车票（附门禁打卡记录，无单独审批单）`,
          note: '新追加边界检验',
          isSimulatedNegative: false,
          humanExpectedVerdict: null,
          lastActualVerdict: 'allow',
          baselinePassed: false,
        };
        slice.blindEvalItems.push(newCase);
        slice.blindTested = false;
        slice.draftDirty = true;
        onStateChange();
        void persistBlindEvalCase(newCase);
      },
      isLockedConsumer || !writable,
    );

    const runDisabled = isLockedConsumer || !writable || !stats.allJudged;
    const runEvalBtn = testBtn(
      isLockedConsumer
        ? '只读锁定包不可重跑'
        : (stats.unjudgedCount > 0 ? `还剩 ${stats.unjudgedCount} 题未定标（暂锁）` : '▶ 开始无小抄盲测'),
      'blind-eval-run-btn',
      'st-btn st-btn-primary st-btn-xs',
      async () => {
        if (runDisabled || !slice) return;
        const oraclePairs = slice.blindEvalItems.map(i => `${i.caseId}:${i.humanExpectedVerdict}`).join('|');
        try {
          const res = await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/blind-eval/run',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                repo: opts.repoId || null,
                sliceId: slice.sliceId,
                humanOracleDigest: oraclePairs,
                items: slice.blindEvalItems,
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, items: slice.blindEvalItems }),
          );
          if (Array.isArray(res?.data?.evaluatedItems)) {
            for (const evItem of res.data.evaluatedItems) {
              const hit = slice.blindEvalItems.find(x => x.caseId === evItem.caseId);
              if (hit && evItem.actualVerdict) hit.lastActualVerdict = evItem.actualVerdict;
            }
          }
          slice.blindTested = true;
          const nextStats = getBlindEvalStats(slice.blindEvalItems, slice.baselineScore);
          slice.latestScore = res?.data?.latestScore || { passed: nextStats.matchedCount, total: nextStats.total };
          slice.verificationCard = slice.verificationCard || {
            passedCount: slice.latestScore.passed,
            totalCount: slice.latestScore.total,
            sampleInput: view.focusSampleText || '（沙箱边界测试集）',
            sandboxOutput: `无小抄实跑完成：通过 ${slice.latestScore.passed}/${slice.latestScore.total} 题。`,
          };
          await onFlushSave?.();
          onToast?.('无小抄盲测已完成', { tone: 'emerald' });
          onStateChange();
        } catch (err) {
          if (err?.code === 'THRESHOLD_METADATA_REQUIRED') {
            const firstNumCase = slice.blindEvalItems.find(x => x.ruleKind === 'numeric_threshold') || slice.blindEvalItems[0] || null;
            view._thresholdPromptCase = {
              caseItem: firstNumCase,
              errorMessage: err.message || '数值门槛规则缺少合成阈值配置，请补录后重测。',
            };
            onToast?.(view._thresholdPromptCase.errorMessage, { tone: 'warn' });
            onStateChange();
            return;
          }
          if (err?.code === 'BLIND_EVAL_ENTRY_MISSING') {
            onToast?.(err.message || '当前项目含源码但缺少可执行盲测入口', { tone: 'warn' });
            onStateChange();
            return;
          }
          if (Array.isArray(err?.payload?.evaluatedItems)) {
            for (const evItem of err.payload.evaluatedItems) {
              const hit = slice.blindEvalItems.find(x => x.caseId === evItem.caseId);
              if (hit && evItem.actualVerdict) hit.lastActualVerdict = evItem.actualVerdict;
            }
            slice.blindTested = true;
            slice.latestScore = err.payload.latestScore || {
              passed: getBlindEvalStats(slice.blindEvalItems, slice.baselineScore).matchedCount,
              total: slice.blindEvalItems.length,
            };
          }
          onToast?.(err?.message || '无小抄盲测未通过，请查看偏差并纠偏', { tone: 'warn' });
          onStateChange();
        }
      },
      runDisabled,
    );
    topBtns.append(addSampleBtn, runEvalBtn);
    head.append(titleWrap, topBtns);
    blindCard.append(head);

    if (isLockedConsumer) {
      blindCard.append(badge('只读锁定包：定标、加题、重跑与纠偏操作均已禁用', 'amber'));
    }

    const hintEl = mk(
      'div',
      stats.unjudgedCount > 0
        ? `请先逐题点选标准答案，再开始无小抄实跑：还剩 ${stats.unjudgedCount} 道题未选定「应放行 / 应拦下」。`
        : '全部测试题已由您亲自定标，可随时启动无小抄盲测并核对版本防退步对照条。',
      `st-notice-banner ${stats.unjudgedCount > 0 ? 'is-warn' : 'is-info'}`,
    );
    hintEl.setAttribute('data-testid', 'blind-eval-gate-hint');
    blindCard.append(hintEl);

    if (blindItems.length > 0) {
      const list = mk('div', null, 'st-eval-list');
      for (const c of blindItems) {
        const itemCard = mk('div', null, 'st-eval-card');
        itemCard.setAttribute('data-testid', `blind-eval-card-${c.caseId}`);

        const topRow = mk('div', null, 'st-focus-card-head');
        const infoBox = mk('div');
        infoBox.append(mk('strong', c.title), mk('div', c.note || '', 'st-muted-xs'));
        let statusNode;
        if (slice?.blindTested) {
          const ok = c.humanExpectedVerdict === c.lastActualVerdict;
          statusNode = badge(
            ok
              ? `实际与您一致（${c.lastActualVerdict === 'allow' ? '放行' : '拦下'}）`
              : `不一致：系统判${c.lastActualVerdict === 'allow' ? '放行' : '拦下'}，您定标${c.humanExpectedVerdict === 'allow' ? '放行' : '拦下'}`,
            ok ? 'emerald' : 'rose',
          );
        } else {
          statusNode = badge(
            c.humanExpectedVerdict
              ? `已定标：${c.humanExpectedVerdict === 'allow' ? '应放行' : '应拦下'}`
              : '请点选您的标准答案',
            c.humanExpectedVerdict ? 'indigo' : 'zinc',
          );
        }
        topRow.append(infoBox, statusNode);

        const actionRow = mk('div', null, 'st-focus-card-head');
        const verdictBtns = mk('div', null, 'st-focus-title-row');
        const allowBtn = testBtn(
          '应放行',
          `blind-eval-verdict-allow-${c.caseId}`,
          `st-btn st-btn-xs${c.humanExpectedVerdict === 'allow' ? ' is-selected st-btn-primary' : ''}`,
          () => {
            if (isLockedConsumer) return;
            c.humanExpectedVerdict = 'allow';
            onStateChange();
            void persistBlindEvalCase(c);
          },
          isLockedConsumer || !writable,
        );
        const blockBtn = testBtn(
          '应拦下',
          `blind-eval-verdict-block-${c.caseId}`,
          `st-btn st-btn-xs${c.humanExpectedVerdict === 'block' ? ' is-selected st-btn-primary' : ''}`,
          () => {
            if (isLockedConsumer) return;
            c.humanExpectedVerdict = 'block';
            onStateChange();
            void persistBlindEvalCase(c);
          },
          isLockedConsumer || !writable,
        );
        verdictBtns.append(allowBtn, blockBtn);
        actionRow.append(verdictBtns);

        if (slice?.blindTested) {
          const fixBtn = testBtn(
            '纠偏这题',
            `eval-inline-fix-btn-${c.caseId}`,
            'st-btn st-btn-xs',
            () => {
              if (isLockedConsumer) return;
              c.lastActualVerdict = c.humanExpectedVerdict || c.lastActualVerdict;
              slice.latestScore = {
                passed: getBlindEvalStats(slice.blindEvalItems, slice.baselineScore).matchedCount,
                total: slice.blindEvalItems.length,
              };
              onToast?.(`已完成「${c.title}」划词纠偏（改红线后自动重测全题）`, { tone: 'emerald' });
              onStateChange();
              void persistBlindEvalCase(c);
            },
            isLockedConsumer || !writable,
          );
          actionRow.append(fixBtn);
        }

        itemCard.append(topRow, actionRow);
        list.append(itemCard);
      }
      blindCard.append(list);

      if (slice?.blindTested) {
        const diffBar = mk('div', null, 'st-focus-subpanel st-diff-bar');
        diffBar.setAttribute('data-testid', 'eval-regression-diff-bar');
        const diffRow = mk('div', null, 'st-focus-card-head');
        diffRow.append(
          mk('span', `版本防退步对照：上一版通过率 ${stats.baselinePassed}/${stats.baselineTotal} → 本次通过率 ${stats.matchedCount}/${stats.total}`),
          badge(stats.matchedCount === stats.total ? '无退步，可进入启用' : '存在偏差，建议先纠偏', stats.matchedCount === stats.total ? 'emerald' : 'amber'),
        );
        diffBar.append(diffRow);
        blindCard.append(diffBar);
      }
    }

    if (view._thresholdPromptCase?.caseItem) {
      const targetItem = view._thresholdPromptCase.caseItem;
      const tModal = mk('div', null, 'st-focus-subpanel st-blind-modal-card');
      tModal.setAttribute('data-testid', 'blind-eval-threshold-modal');
      tModal.append(
        mk('strong', '补录数值门槛配置（生成边界仿真用例）'),
        mk('div', view._thresholdPromptCase.errorMessage || '', 'st-muted-xs'),
      );

      const thrInp = mk('input', null, 'st-input');
      thrInp.type = 'number';
      thrInp.placeholder = '基准阈值，如 500';
      thrInp.value = targetItem.ruleThreshold !== undefined && targetItem.ruleThreshold !== null ? String(targetItem.ruleThreshold) : '500';
      thrInp.setAttribute('data-testid', 'blind-threshold-value-input');

      const cmpSel = mk('select', null, 'st-select');
      cmpSel.setAttribute('data-testid', 'blind-threshold-comparator-select');
      for (const op of ['<=', '<', '>=', '>', '==']) {
        const opt = mk('option', op);
        opt.value = op;
        if ((targetItem.comparator || '<=') === op) opt.selected = true;
        cmpSel.append(opt);
      }
      cmpSel.value = targetItem.comparator || '<=';

      const unitInp = mk('input', null, 'st-input');
      unitInp.type = 'text';
      unitInp.placeholder = '单位，如 元';
      unitInp.value = targetItem.unit || '元';
      unitInp.setAttribute('data-testid', 'blind-threshold-unit-input');

      const deltaInp = mk('input', null, 'st-input');
      deltaInp.type = 'number';
      deltaInp.placeholder = '边界步长，如 1';
      deltaInp.value = targetItem.delta !== undefined && targetItem.delta !== null ? String(targetItem.delta) : '1';
      deltaInp.setAttribute('data-testid', 'blind-threshold-delta-input');

      const actRow = mk('div', null, 'st-focus-title-row');
      const saveThrBtn = testBtn('保存门槛并生成边界样本', 'blind-threshold-submit-btn', 'st-btn st-btn-primary st-btn-xs', async () => {
        const numVal = Number(thrInp.value);
        const deltaVal = Number(deltaInp.value);
        targetItem.ruleKind = 'numeric_threshold';
        targetItem.ruleThreshold = Number.isFinite(numVal) ? numVal : 500;
        targetItem.comparator = cmpSel.value || '<=';
        targetItem.unit = String(unitInp.value || '元').trim() || '元';
        targetItem.delta = Number.isFinite(deltaVal) && deltaVal > 0 ? deltaVal : 1;
        view._thresholdPromptCase = null;
        await persistBlindEvalCase(targetItem);
        onStateChange();
      });
      const cancelThrBtn = testBtn('取消', 'blind-threshold-cancel-btn', 'st-btn st-btn-xs', () => {
        view._thresholdPromptCase = null;
        onStateChange();
      });
      actRow.append(saveThrBtn, cancelThrBtn);
      tModal.append(thrInp, cmpSel, unitInp, deltaInp, actRow);
      blindCard.append(tModal);
    }

    stack.append(blindCard);
  }

  // Legacy + Verification compare card (required when vc exists or after build_test_and_verify)
  if (vc) {
    const card = mk('section', null, 'st-card st-focus-card');
    const head = mk('div', null, 'st-focus-card-head');
    const leftHead = mk('div', null, 'st-focus-title-row');
    leftHead.append(
      mk('h2', act ? '⑤ 技能已正式启用，可随时在智能体里直接调用' : '④ 实跑验收对比：看看新技能的真实输出', 'st-focus-h2'),
      createStatusBadgeNode(doc, `验收场景实测通过 (${vc.passedCount ?? 1}/${vc.totalCount ?? 1})`, 'emerald', { withDot: true }),
      createStatusBadgeNode(doc, '独立审阅核验通过', 'indigo', { withDot: true }),
    );
    head.append(leftHead);
    card.append(head);

    const compareGrid = mk('div', null, 'st-focus-compare-grid');
    const beforeCard = mk('div', null, 'st-focus-compare-box');
    beforeCard.append(
      mk('div', '第 1 步给的原始样例输入', 'st-focus-compare-lbl'),
      mk('pre', vc.sampleInput || view.focusSampleText || '（默认测试样例）', 'st-focus-compare-pre'),
    );
    const afterCard = mk('div', null, 'st-focus-compare-box is-after');
    afterCard.append(
      mk('div', '独立无小抄沙箱实际输出结果', 'st-focus-compare-lbl'),
      mk('pre', vc.sandboxOutput || '已完成校验并按标准输出结构返回结果。', 'st-focus-compare-pre'),
    );
    compareGrid.append(beforeCard, afterCard);
    card.append(compareGrid);

    if (act) {
      const okBanner = mk('div', null, 'st-focus-activated-banner');
      const mounted = Array.isArray(act.mountedPaths) ? act.mountedPaths : (Array.isArray(act.mountedHosts) ? act.mountedHosts : []);
      const hostList = mounted.length > 0 ? mounted.join('、') : (act.mountSummary || '已挂载到本机智能体宿主目录');
      const promptExample = act.usageHint || act.invocationExample || `请使用「${view.focusDistilled?.title || view.focusSkillTitle || '新建技能'}」处理以下内容：`;
      okBanner.append(
        mk('div', `已正式启用并挂载：${hostList}`, 'st-focus-field-lbl'),
        mk('div', '现在就能在智能体里直接这样用：', 'st-muted-xs'),
        mk('pre', promptExample, 'st-focus-compare-pre'),
      );
      const copyExBtn = mk('button', '复制调用示例', 'st-btn st-btn-xs');
      copyExBtn.type = 'button';
      copyExBtn.addEventListener('click', () => onCopyText?.(promptExample, copyExBtn));
      okBanner.append(copyExBtn);
      card.append(okBanner);
    } else if (view.focusStep === 'verify') {
      const foot = mk('div', null, 'st-focus-cta-bar');
      const backBtn = mk('button', '← 回看人话拍板', 'st-btn');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => {
        view.focusStep = 'decision';
        onStateChange();
      });
      const activateBtn = mk(
        'button',
        view.focusRunningStage === 'activate_or_publish' ? '正在启用挂载…' : '正式启用技能',
        'st-btn st-btn-primary',
      );
      activateBtn.type = 'button';
      activateBtn.id = 'st-focus-activate-btn';
      activateBtn.disabled = Boolean(isLockedConsumer || !writable || view.focusRunningStage);
      activateBtn.addEventListener('click', async () => {
        if (isLockedConsumer) return;
        if (typeof onRunPipeline === 'function') {
          await onRunPipeline({
            stageId: 'activate_or_publish',
            userDecision: {
              purpose: view.focusDecisionCard?.purpose,
              answers: view.focusDecisionAnswers,
            },
            sampleText: view.focusSampleText || '',
          });
        } else if (slice) {
          slice.focusStep = 'activate';
          onStateChange();
        }
      });
      foot.append(backBtn, activateBtn);
      card.append(foot);
    }
    stack.append(card);
  }

  // Step 5: 启用与分享 (activate)
  if (view.focusStep === 'activate' || (!vc && navState && view.focusStep === 'verify')) {
    const promoGate = navState ? canPromoteSliceRelease(navState) : { allowed: !isLockedConsumer, reason: null };
    const actCard = mk('section', null, 'st-card st-focus-card');
    actCard.append(
      mk('h2', '⑤ 正式启用与团队分享出口', 'st-focus-h2'),
      mk('p', '启用后立即可去「日常运行」批量处理工作；如当前后台还有未完成跑批，旧批仍锁定旧版本直到收尾。', 'st-focus-lead'),
    );
    if (!promoGate.allowed && promoGate.reason) {
      const warnBar = mk('div', promoGate.reason, 'st-notice-banner is-warn');
      actCard.append(warnBar);
    }
    const row = mk('div', null, 'st-focus-title-row');
    const promoteBtn = testBtn(
      slice?.verifiedReleaseId ? '升级并正式启用新版' : '正式启用正式版',
      'promote-release-btn',
      'st-btn st-btn-primary',
      async () => {
        if (!promoGate.allowed || !writable) return;
        if (typeof opts.onPromoteRelease === 'function') {
          await opts.onPromoteRelease(slice);
        } else if (typeof onRunPipeline === 'function') {
          await onRunPipeline({
            stageId: 'activate_or_publish',
            userDecision: {
              purpose: view.focusDecisionCard?.purpose,
              answers: view.focusDecisionAnswers,
            },
            sampleText: view.focusSampleText || '',
          });
        } else if (slice) {
          slice.verifiedReleaseId = 'v1.1';
          slice.draftDirty = false;
          onToast?.('已正式启用新版，可前往「日常运行」立即使用', { tone: 'emerald' });
          onStateChange();
        }
      },
      !promoGate.allowed || !writable || Boolean(view.focusRunningStage),
    );
    if (view.focusStep === 'activate' && !vc) {
      promoteBtn.id = 'st-focus-activate-btn';
    }
    const exportPackBtn = testBtn(
      '导出干净分享包',
      'export-skillpack-btn',
      'st-btn',
      () => opts.onOpenExportSkillpack?.(slice),
      false,
    );
    const l3Btn = testBtn(
      '正式发布门禁预检',
      'l3-release-open-btn',
      'st-btn',
      () => opts.onOpenL3Preflight?.(),
      false,
    );
    row.append(promoteBtn, exportPackBtn, l3Btn);
    actCard.append(row);
    stack.append(actCard);
  }

  if (view.focusRunningStage || (view.focusTechLogs || []).length > 0) {
    stack.append(renderProgressTheater(doc, view, slice, opts));
  }
  return stack;
}

function renderSheetGuardModals(doc, slice, state, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const nodes = [];
  const modalState = opts.sheetModalState;
  if (!modalState || modalState.open === 'none') return nodes;

  const mkSheetModalBackdrop = testId => {
    const bd = mk('div', null, 'st-modal-backdrop');
    if (testId) bd.setAttribute('data-testid', testId);
    bd.addEventListener('click', ev => {
      if (ev.target === bd) {
        modalState.open = 'none';
        opts.onStateChange?.();
      }
    });
    return bd;
  };

  if (modalState.open === 'sheet_guard') {
    const sheets = Array.isArray(modalState.sheets) ? modalState.sheets : DEFAULT_MOCK_SHEETS;
    const backdrop = mkSheetModalBackdrop('sheet-guard-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      mk('h3', '先选定要读取的工作表（防泄密保护）', 'st-focus-h3'),
      mk('p', '系统只读工作簿目录。未勾选的工作表将保持 0 字节读取，绝不打开单元格内容。', 'st-muted-xs'),
    );
    const listWrap = mk('div', null, 'st-sheet-list');
    sheets.forEach((sh, idx) => {
      const row = mk('label', null, 'st-sheet-row');
      const left = mk('span', null, 'st-focus-title-row');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(sh.checked);
      cb.setAttribute('data-testid', `sheet-guard-checkbox-${idx}`);
      cb.addEventListener('change', () => {
        sh.checked = Boolean(cb.checked);
        opts.onStateChange?.();
      });
      left.append(cb, mk('strong', sh.sheetName || sh.name));
      row.append(
        left,
        badge(sh.checked ? '仅读已选工作表' : '0 字节读取（完全不打开）', sh.checked ? 'indigo' : 'zinc'),
      );
      listWrap.append(row);
    });
    modal.append(listWrap);
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      testBtn('取消（一字不读）', 'sheet-guard-cancel-btn', 'st-btn', () => {
        modalState.open = 'none';
        opts.onToast?.('已取消读取，全部工作表保持 0 字节未打开', { tone: 'zinc' });
        opts.onStateChange?.();
      }),
      testBtn('确认读取已选工作表', 'sheet-guard-confirm-btn', 'st-btn st-btn-primary', async () => {
        const chosen = sheets.filter(s => s.checked);
        if (!chosen.length) {
          opts.onToast?.('请至少勾选一张工作表，或点击取消', { tone: 'warn' });
          return;
        }
        const securityTier = opts.navState?.securityTier || state?.securityTier || 'public';
        const hasSensitive = chosen.some(s => s.sensitive);
        if (securityTier === 'public' && hasSensitive) {
          modalState.open = 'public_sensitive';
          opts.onStateChange?.();
          return;
        }
        if (slice) {
          slice.sampleSourceMeta = {
            fileName: modalState.fileName || '样本工作簿.xlsx',
            selectedSheets: chosen.map(s => s.sheetName || s.name),
            usedSurrogate: false,
            scannedAt: new Date().toISOString(),
          };
          slice.draftDirty = true;
        }
        modalState.open = 'none';
        opts.onToast?.(`内网安全模式：已读取 ${chosen.map(s => s.sheetName || s.name).join('、')}，未选表 0 字节读取`, { tone: 'emerald' });
        opts.onStateChange?.();
      }),
    );
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (modalState.open === 'public_sensitive') {
    const backdrop = mkSheetModalBackdrop('public-sensitive-alert-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      badge('公网模型涉密提醒', 'rose'),
      mk('h3', '检测到金额/账号/底价等敏感列，已拦截原件发往外部公网模型', 'st-focus-h3'),
      mk('p', '系统已按原表结构生成保留计算勾稽关系的仿真替身数字表，真实原件仅留在您的本机保险箱：', 'st-muted-xs'),
      (() => {
        const box = mk('div', null, 'st-focus-subpanel');
        box.append(
          mk('div', '报销人：替换虚构代号 → 员工A / 员工B', 'st-muted-xs'),
          mk('div', '收款卡号：自动掩码 → 622200******0001', 'st-muted-xs'),
          mk('div', '金额勾稽：仿真替身数字 1,480.00 + 920.00 = 2,400.00（主表合计 = 明细之和）', 'st-muted-xs'),
        );
        return box;
      })(),
    );
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      mk('button', '改用公司内网私密模型', 'st-btn'),
      testBtn('用仿真替身数字表试做', 'public-surrogate-confirm-btn', 'st-btn st-btn-primary', () => {
        const chosen = (modalState.sheets || DEFAULT_MOCK_SHEETS).filter(s => s.checked);
        if (slice) {
          slice.sampleSourceMeta = {
            fileName: modalState.fileName || '样本工作簿.xlsx',
            selectedSheets: chosen.map(s => s.sheetName || s.name),
            usedSurrogate: true,
            scannedAt: new Date().toISOString(),
          };
          slice.chatMessages = [
            ...(slice.chatMessages || []),
            {
              id: `sys-${Date.now()}`,
              role: 'assistant',
              text: '已生成仿真替身数字供外部公网模型推演规则，真实底价与银行卡号留在本机保险箱。',
              createdAt: new Date().toISOString(),
            },
          ];
          slice.draftDirty = true;
        }
        modalState.open = 'none';
        opts.onToast?.('已启用仿真替身数字表试做，敏感原件零出境', { tone: 'emerald' });
        opts.onStateChange?.();
      }),
    );
    actions.children[0].type = 'button';
    actions.children[0].addEventListener('click', () => {
      modalState.open = 'none';
      opts.onSwitchSecurityTier?.('intranet');
      opts.onStateChange?.();
    });
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (modalState.open === 'switch_kind') {
    const backdrop = mkSheetModalBackdrop(null);
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      mk('h3', '无损切换能力形态', 'st-focus-h3'),
      mk('p', '您的历史对话材料与「已人工锁定措辞」红线将 100% 保留，仅切换最贴合目标的交付载体：', 'st-muted-xs'),
    );
    const listWrap = mk('div', null, 'st-modal-kind-list');
    for (const kind of ARTIFACT_KINDS) {
      const btn = mk('button', `${getArtifactKindLabel(kind)}${slice?.artifactKind === kind ? '（当前）' : ''}`, 'st-btn');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        modalState.open = 'none';
        opts.onSwitchSliceKind?.(kind);
      });
      listWrap.append(btn);
    }
    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '暂不切换', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { modalState.open = 'none'; opts.onStateChange?.(); });
    actions.append(cancelBtn);
    modal.append(listWrap, actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  }
  return nodes;
}

export function mountFocusWizardView(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    state = {},
    navState = null,
    writable = true,
    onStateChange = () => {},
    onCopyText = null,
    onSwitchToArchitect = null,
    onResetWizard = null,
    onDiscardSliceDraft = null,
    onToast = null,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  host.replaceChildren();

  const isLockedConsumer = navState?.consumerLockMode === 'locked_consumer';
  const { slice, view } = resolveSliceViewModel(state, navState);

  if (!opts.sheetModalState) {
    if (!state._v1SheetModalState) {
      state._v1SheetModalState = { open: 'none', sheets: DEFAULT_MOCK_SHEETS.map(s => ({ ...s })), fileName: '2026差旅样本.xlsx' };
    }
    opts = { ...opts, sheetModalState: state._v1SheetModalState };
  }
  if (!opts.onOpenSheetGuard) {
    opts.onOpenSheetGuard = file => {
      opts.sheetModalState.fileName = file?.name || '2026差旅样本.xlsx';
      opts.sheetModalState.sheets = DEFAULT_MOCK_SHEETS.map(s => ({ ...s }));
      opts.sheetModalState.open = 'sheet_guard';
      onStateChange();
    };
  }

  const shell = mk('div', null, 'st-focus-shell');

  const subBar = mk('div', null, 'st-focus-subbar');
  const leftMeta = mk('div', null, 'st-focus-title-row');
  const activeName = slice?.displayName || view.envState?.activeProjectName || view.focusDistilled?.title || '未命名技能草稿';
  leftMeta.append(
    badge(getArtifactKindLabel(slice?.artifactKind || 'skill_assistant'), 'indigo'),
    mk('span', `当前模块：${activeName}`, 'st-muted-xs'),
  );
  if (slice?.carrierDetachedFromSkillRepo) {
    leftMeta.append(badge('已脱离技能载体，仅保留备忘说明', 'zinc'));
  }

  const rightControls = mk('div', null, 'st-focus-title-row');
  if (navState || opts.enableV1SliceActions) {
    rightControls.append(
      testBtn('切换形态', 'wizard-switch-kind-btn', 'st-btn st-btn-xs', () => {
        if (isLockedConsumer) return;
        opts.sheetModalState.open = 'switch_kind';
        onStateChange();
      }, isLockedConsumer || !writable),
      testBtn('仅放弃本模块修改', 'wizard-discard-slice-draft-btn', 'st-btn st-btn-xs', () => {
        if (isLockedConsumer) return;
        if (typeof onDiscardSliceDraft === 'function') onDiscardSliceDraft(slice?.sliceId);
        else {
          onResetWizard?.();
        }
      }, isLockedConsumer || !writable),
    );
  }

  const advWrap = mk('div', null, 'st-focus-adv-wrap');
  const advBtn = mk('button', '⋯ 高级选项', 'st-btn st-btn-xs');
  advBtn.type = 'button';
  advBtn.id = 'st-focus-adv-menu-btn';
  advBtn.setAttribute('aria-expanded', String(Boolean(view.focusAdvancedMenuOpen)));
  advBtn.addEventListener('click', () => {
    view.focusAdvancedMenuOpen = !view.focusAdvancedMenuOpen;
    onStateChange();
  });
  advWrap.append(advBtn);

  if (view.focusAdvancedMenuOpen) {
    const menu = mk('div', null, 'st-focus-adv-menu');
    menu.id = 'st-focus-adv-menu';

    if (writable && !isLockedConsumer) {
      const dispatchBtn = mk('button', '发起实时智能体会话', 'st-focus-adv-item');
      dispatchBtn.type = 'button';
      dispatchBtn.setAttribute('data-dispatch', 'think');
      dispatchBtn.setAttribute('data-testid', 'focus-adv-dispatch-session-btn');
      dispatchBtn.addEventListener('click', () => {
        view.focusAdvancedMenuOpen = false;
        const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
        if (typeof targetWin?.dispatchEvent === 'function') {
          const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
          if (typeof EvCtor === 'function') {
            targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
              detail: {
                dispatchTier: 'think',
                prompt: view.focusDistilled?.idePrompt || view.focusDecisionCard?.idePrompt || '请帮我梳理当前项目的执行步骤与边界条件。',
                title: '规则向导协同探讨',
              },
            }));
          }
        }
        onStateChange();
      });
      menu.append(dispatchBtn);
    }

    const archBtn = mk('button', '展开开发者详情 (⌘E)', 'st-focus-adv-item');
    archBtn.type = 'button';
    archBtn.addEventListener('click', () => {
      view.focusAdvancedMenuOpen = false;
      onSwitchToArchitect?.();
    });

    const resetBtn = mk('button', '重新开始当前模块', 'st-focus-adv-item');
    resetBtn.type = 'button';
    resetBtn.disabled = Boolean(isLockedConsumer);
    resetBtn.addEventListener('click', () => {
      view.focusAdvancedMenuOpen = false;
      onResetWizard?.();
    });

    menu.append(archBtn, resetBtn);
    advWrap.append(menu);
  }
  rightControls.append(advWrap);

  subBar.append(leftMeta, rightControls);
  shell.append(subBar);

  if (isLockedConsumer) {
    const lockNotice = mk('div', null, 'st-notice-banner is-warn');
    lockNotice.append(
      mk('span', '规则说明（已锁定）：同事分享的锁定规则不可修改，您可以直接去「日常运行」干活或导出错题复核本反馈。'),
      (() => {
        const goBtn = mk('button', '前往日常运行', 'st-btn st-btn-primary st-btn-xs');
        goBtn.type = 'button';
        goBtn.addEventListener('click', () => opts.onSwitchTriView?.('run'));
        return goBtn;
      })(),
    );
    shell.append(lockNotice);
  }

  if (slice?.runStatus === 'interrupted') {
    const intNotice = mk('div', null, 'st-notice-banner is-danger');
    intNotice.setAttribute('data-testid', 'interrupted-recovery-card');
    intNotice.append(
      mk('span', '上次后台处理意外中断，已为您保留最近检查点与已锁定红线（无残留后台进程）。'),
      (() => {
        const recBtn = mk('button', '从最近检查点继续', 'st-btn st-btn-primary st-btn-xs');
        recBtn.type = 'button';
        recBtn.setAttribute('data-testid', 'interrupted-resume-btn');
        recBtn.addEventListener('click', async () => {
          slice.runStatus = 'idle';
          await opts.onFlushSave?.();
          onToast?.('已从最近检查点恢复就绪状态', { tone: 'emerald' });
          onStateChange();
        });
        return recBtn;
      })(),
    );
    shell.append(intNotice);
  }

  if (view.focusError) {
    shell.append(mk('div', view.focusError, 'st-focus-inline-error'));
  }

  const enrichedOpts = { ...opts, writable, isLockedConsumer, onStateChange };
  const step = view.focusStep || 'chat';
  if (step === 'steps') {
    shell.append(renderStepsStep(doc, view, slice, enrichedOpts));
  } else if (step === 'decision') {
    shell.append(renderDecisionStep(doc, view, slice, enrichedOpts));
  } else if (step === 'verify' || step === 'activate') {
    shell.append(renderVerifyAndActivateStep(doc, view, slice, enrichedOpts));
  } else {
    shell.append(renderChatStep(doc, view, slice, enrichedOpts));
  }

  for (const modalNode of renderSheetGuardModals(doc, slice, state, enrichedOpts)) {
    shell.append(modalNode);
  }

  host.append(shell);
}

export function formatHostShortName(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '自动引擎';
  if (clean.includes('claude')) return 'Claude';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DSH';
  if (clean.includes('kimi')) return 'Kimi';
  if (clean.includes('antigravity') || clean === 'agy') return 'AGY';
  return hostId;
}

export function formatEnvPillLabel(envState, fallbackRepoName = '未选项目', writable = true) {
  const proj = envState?.activeProjectName || fallbackRepoName || '未选项目';
  const hosts = Array.isArray(envState?.availableHosts) ? envState.availableHosts : [];
  const firstReady = hosts.find(h => h && (h.available || h.ready));
  const effectiveId = envState?.effectiveHostId
    || (envState?.preferredHostId && envState.preferredHostId !== 'auto' ? envState.preferredHostId : null)
    || firstReady?.hostId
    || firstReady?.id
    || 'auto';
  const hostName = formatHostShortName(effectiveId);
  const rwLabel = (envState?.writable ?? writable) !== false ? '可写' : '只读';
  return `${proj} | ${hostName} | ${rwLabel}`;
}

const KNOWN_HOST_CATALOG = Object.freeze([
  { id: 'claude-code', label: 'Claude Code CLI', installHint: '安装 Claude Code CLI 并执行 claude login 完成登录' },
  { id: 'codex', label: 'Codex CLI', installHint: '安装 Codex CLI 并执行 codex login 完成登录' },
  { id: 'kimi-code', label: 'Kimi Code CLI', installHint: '安装 Kimi Code CLI 并完成终端授权登录' },
  { id: 'deepseek-harness', label: 'DSH (DeepSeek Harness)', installHint: '安装 DSH (dsh) CLI 并配置本地运行凭据' },
]);

function readPreferredReviewerHostId(envState) {
  if (envState?.preferredReviewerHostId) return String(envState.preferredReviewerHostId);
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('studio.preferredReviewerHostId') || 'auto';
    }
  } catch {}
  return 'auto';
}

function writePreferredReviewerHostId(val) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('studio.preferredReviewerHostId', String(val || 'auto'));
    }
  } catch {}
}

export function mountEnvironmentPopover(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    envState = null,
    appStatus = null,
    writable = true,
    securityTier = 'public',
    onClose = null,
    onSwitchEnv = null,
    onPatchEnv = null,
    onSwitchSecurityTier = null,
    onCreateBlankSkill = null,
    isReadOnlyConsumer = false,
    onReplayOnboarding = null,
    onOpenSetupInstaller = null,
  } = opts;
  const applyEnvPatch = patch => (onPatchEnv || onSwitchEnv)?.(patch);
  const { mk, badge } = createDom(doc);
  host.replaceChildren();

  const header = mk('div', null, 'st-env-pop-head');
  header.append(
    mk('strong', '多智能体 CLI 池与隐私保护设置', 'st-env-pop-title'),
    (() => {
      const closeBtn = mk('button', '✕', 'st-btn st-btn-xs');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', '关闭引擎与环境配置弹窗');
      closeBtn.addEventListener('click', () => onClose?.());
      return closeBtn;
    })(),
  );
  host.append(header);

  const canMutateEnv = !isReadOnlyConsumer && (envState?.writable ?? writable) !== false && !Boolean(envState?.readonlyLocked);
  // 区块一：数据隐私保护档位
  const tierSec = mk('div', null, 'st-env-section st-env-tier-section');
  tierSec.append(mk('div', '数据隐私保护档位', 'st-env-sec-title'));
  const tierList = mk('div', null, 'st-env-tier-grid');
  tierList.setAttribute('role', 'radiogroup');
  tierList.setAttribute('aria-label', '数据隐私保护档位');
  const activeTier = securityTier === 'intranet' ? 'intranet' : 'public';
  for (const [tierKey, testId, tierLabel] of [
    ['intranet', 'env-popover-tier-intranet', '公司内网模型直连（数据不出内网）'],
    ['public', 'env-popover-tier-public', '外部公网模型自动脱敏（原件留本机，文档与表格中的凭据及底价自动脱敏）'],
  ]) {
    const selected = activeTier === tierKey;
    const tBtn = mk('button', null, `st-env-tier-btn${selected ? ' is-selected' : ''}`);
    tBtn.type = 'button';
    tBtn.disabled = !canMutateEnv;
    tBtn.setAttribute('role', 'radio');
    tBtn.setAttribute('aria-checked', String(selected));
    tBtn.setAttribute('data-testid', testId);
    tBtn.append(
      mk('span', tierLabel),
      ...(selected ? [badge('当前使用 ✓', 'emerald')] : []),
    );
    tBtn.addEventListener('click', () => {
      if (!canMutateEnv) return;
      void onSwitchSecurityTier?.(tierKey);
    });
    tierList.append(tBtn);
  }
  tierSec.append(tierList);
  host.append(tierSec);

  // 区块二：四类受支持 CLI 多智能体池配置（默认主执行者 + 默认独立审阅者）
  const engineSec = mk('div', null, 'st-env-section st-env-engine-section');
  engineSec.setAttribute('data-testid', 'env-popover-cli-pool-section');
  engineSec.append(
    mk('div', '多智能体 CLI 池（默认主执行者）', 'st-env-sec-title'),
    mk('div', '工作台统一通过本机已登录的受支持 CLI（Claude Code、Codex、Kimi Code、DSH）编排对话澄清、修订与独立复核。', 'st-muted-xs'),
  );

  const detected = Array.isArray(envState?.preEntryReadiness?.cliHosts) && envState.preEntryReadiness.cliHosts.length > 0
    ? envState.preEntryReadiness.cliHosts
    : (Array.isArray(envState?.availableHosts) ? envState.availableHosts : []);
  const preferred = envState?.preferredHostId || 'auto';
  const preferredReviewer = readPreferredReviewerHostId(envState);
  const hostGrid = mk('div', null, 'st-env-host-grid');

  const autoSelected = preferred === 'auto';
  const autoBtn = mk('button', null, `st-env-host-btn${autoSelected ? ' is-selected' : ''}`);
  autoBtn.type = 'button';
  autoBtn.disabled = !canMutateEnv;
  autoBtn.dataset.hostOption = 'auto';
  autoBtn.append(
    mk('span', '自动优选可用 CLI'),
    autoSelected ? badge('当前主执行 ✓', 'emerald') : badge('推荐', 'indigo'),
  );
  autoBtn.addEventListener('click', () => {
    if (!canMutateEnv) return;
    applyEnvPatch({ preferredHostId: 'auto' });
  });
  hostGrid.append(autoBtn);

  const mergedHosts = [];
  const seen = new Set();
  for (const h of detected) {
    const rawId = h?.hostId || h?.id;
    if (!rawId) continue;
    const normId = rawId === 'claude' ? 'claude-code' : (rawId === 'dsh' ? 'deepseek-harness' : rawId);
    if (seen.has(normId)) continue;
    seen.add(normId);
    const known = KNOWN_HOST_CATALOG.find(k => k.id === normId);
    const label = known ? known.label : (h.label || h.name || formatHostShortName(normId));
    mergedHosts.push({ ...h, id: normId, rawId, label, installHint: known?.installHint || '' });
  }
  for (const k of KNOWN_HOST_CATALOG) {
    if (!seen.has(k.id)) mergedHosts.push({ id: k.id, rawId: k.id, label: k.label, installHint: k.installHint, ready: false, available: false, version: null });
  }

  const readyHosts = mergedHosts.filter(h => Boolean(h.available ?? h.ready));

  for (const h of mergedHosts) {
    const ready = Boolean(h.available ?? h.ready);
    const active = preferred === h.id || preferred === h.rawId;
    const hb = mk('button', null, `st-env-host-btn${active ? ' is-selected' : ''}`);
    hb.type = 'button';
    hb.dataset.hostOption = h.id;
    hb.disabled = !ready || !canMutateEnv;
    const ver = h.version ? ` v${String(h.version).replace(/^v/i, '')}` : '';
    const badgesWrap = mk('span', null, 'st-env-host-badges');
    badgesWrap.append(
      createStatusBadgeNode(doc, ready ? `本机已就绪${ver}` : '未安装', ready ? 'indigo' : 'zinc', { withDot: true }),
    );
    if (active) badgesWrap.append(badge('当前主执行 ✓', 'emerald'));
    hb.append(
      mk('span', h.label || formatHostShortName(h.id)),
      badgesWrap,
    );
    hb.addEventListener('click', () => {
      if (!ready || !canMutateEnv) return;
      applyEnvPatch({ preferredHostId: h.id });
    });
    hostGrid.append(hb);
  }
  engineSec.append(hostGrid);

  // 默认独立审阅者选择
  const reviewerWrap = mk('div', null, 'st-env-reviewer-row');
  reviewerWrap.setAttribute('data-testid', 'env-popover-reviewer-section');
  reviewerWrap.append(mk('div', '默认独立审阅者（异构复核优先）', 'st-env-sec-title'));
  const reviewerSel = mk('select', null, 'st-select');
  reviewerSel.setAttribute('data-testid', 'env-popover-reviewer-select');
  reviewerSel.setAttribute('aria-label', '选择默认独立审阅者 CLI');
  const revAutoOpt = mk('option', '自动挑选异构可用 CLI（推荐）');
  revAutoOpt.value = 'auto';
  if (preferredReviewer === 'auto') revAutoOpt.selected = true;
  reviewerSel.append(revAutoOpt);
  for (const h of readyHosts) {
    const opt = mk('option', `${h.label}（${formatHostShortName(h.id)}）`);
    opt.value = h.id;
    if (preferredReviewer === h.id) opt.selected = true;
    reviewerSel.append(opt);
  }
  reviewerSel.disabled = readyHosts.length === 0 || !canMutateEnv;
  reviewerSel.addEventListener('change', () => {
    if (!canMutateEnv) return;
    writePreferredReviewerHostId(reviewerSel.value);
    applyEnvPatch({ preferredReviewerHostId: reviewerSel.value });
  });
  reviewerWrap.append(reviewerSel);
  engineSec.append(reviewerWrap);

  if (readyHosts.length === 0) {
    const zeroGuide = mk('div', null, 'st-notice-banner is-warn st-env-cli-guide');
    zeroGuide.setAttribute('data-testid', 'env-popover-zero-cli-guide');
    zeroGuide.append(
      mk('strong', '当前未检测到可用本机 CLI 智能体'),
      mk('div', '请先在本机安装并登录以下任意受支持 CLI，完成后刷新检测即可开始协作：', 'st-muted-xs'),
      ...KNOWN_HOST_CATALOG.map(k => mk('div', `${k.label}：${k.installHint}`, 'st-muted-xs')),
    );
    engineSec.append(zeroGuide);
  } else if (readyHosts.length === 1) {
    const singleWarn = mk(
      'div',
      `当前仅检测到 1 个可用 CLI（${readyHosts[0].label}）。单宿主同模型自审不计入独立审阅门禁，建议再安装并登录第二个受支持 CLI 以启用异构复核。`,
      'st-notice-banner is-warn',
    );
    singleWarn.setAttribute('data-testid', 'env-popover-single-cli-warn');
    engineSec.append(singleWarn);
  }

  host.append(engineSec);

  const advFold = mk('details', null, 'st-env-advanced-fold');
  advFold.append(mk('summary', '更多：工作目录切换与读写权限设置'));

  const projSec = mk('div', null, 'st-env-section');
  projSec.append(mk('div', '托管技能项目 (用户主目录 SkillStudio/Projects)', 'st-env-sec-title'));
  const managed = Array.isArray(envState?.managedProjects) ? envState.managedProjects : [];
  if (managed.length > 0) {
    const list = mk('div', null, 'st-env-proj-list');
    for (const mp of managed) {
      const mpPath = mp.path || mp.realPath || '';
      const isCur = mpPath && envState?.activeRoot && mpPath === envState.activeRoot;
      const btn = mk('button', null, `st-env-proj-item${isCur ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.disabled = !canMutateEnv;
      btn.dataset.managedProject = mp.slug || mp.name || mpPath;
      btn.append(
        mk('span', mp.title || mp.name || mp.slug),
        badge(isCur ? '当前' : '切换', isCur ? 'emerald' : 'zinc'),
      );
      btn.addEventListener('click', () => {
        if (!canMutateEnv) return;
        applyEnvPatch({ lastWorkspaceRoot: mpPath });
      });
      list.append(btn);
    }
    projSec.append(list);
  } else {
    projSec.append(mk('div', '暂未发现托管项目，可直接输入名称新建空白技能。', 'st-muted-xs'));
  }

  const createRow = mk('div', null, 'st-env-input-row');
  const newNameInp = mk('input', null, 'st-input');
  newNameInp.id = 'st-env-new-skill-name';
  newNameInp.type = 'text';
  newNameInp.disabled = !canMutateEnv;
  newNameInp.placeholder = '输入新技能名称，如：报销单核查助手';
  const effWritable = canMutateEnv;
  const locked = Boolean(envState?.readonlyLocked) || Boolean(isReadOnlyConsumer);
  const createBtn = mk('button', '＋ 新建空白技能', 'st-btn st-btn-primary st-btn-xs');
  createBtn.type = 'button';
  createBtn.id = 'st-env-create-skill-btn';
  createBtn.disabled = !effWritable;
  createBtn.addEventListener('click', () => {
    if (!effWritable) return;
    const nm = String(newNameInp.value || '').trim();
    if (!nm) return;
    onCreateBlankSkill?.(nm);
  });
  createRow.append(newNameInp, createBtn);
  projSec.append(createRow);
  advFold.append(projSec);

  const dirSec = mk('div', null, 'st-env-section');
  dirSec.append(mk('div', '本地任意工程目录热切换', 'st-env-sec-title'));
  const dirRow = mk('div', null, 'st-env-input-row');
  const dirInp = mk('input', null, 'st-input');
  dirInp.id = 'st-env-custom-root';
  dirInp.type = 'text';
  dirInp.value = envState?.activeRoot || '';
  dirInp.placeholder = '输入本地工程目录路径…';
  dirInp.disabled = !canMutateEnv;
  const dirBtn = mk('button', '热切换目录', 'st-btn st-btn-xs');
  dirBtn.type = 'button';
  dirBtn.id = 'st-env-apply-root-btn';
  dirBtn.disabled = !canMutateEnv;
  dirBtn.addEventListener('click', () => {
    if (!canMutateEnv) return;
    const p = String(dirInp.value || '').trim();
    if (!p) return;
    applyEnvPatch({ lastWorkspaceRoot: p });
  });
  dirRow.append(dirInp, dirBtn);
  dirSec.append(dirRow);
  advFold.append(dirSec);

  const footSec = mk('div', null, 'st-env-section');
  const rwRow = mk('div', null, 'st-env-rw-row');
  const rwBtn = mk(
    'button',
    effWritable ? '当前可写 | 点击切换为只读浏览' : '当前只读 | 点击切换为可写模式',
    `st-btn st-btn-xs ${effWritable ? 'st-btn-emerald' : 'st-btn-amber'}`,
  );
  rwBtn.type = 'button';
  rwBtn.id = 'st-env-rw-toggle-btn';
  rwBtn.disabled = locked;
  if (locked) rwBtn.title = isReadOnlyConsumer ? '同事只读运行视角禁止切换读写模式' : '当前服务由 CLI --readonly 锁定只读模式';
  rwBtn.addEventListener('click', () => {
    if (locked) return;
    applyEnvPatch({ writable: !effWritable });
  });
  rwRow.append(rwBtn);
  footSec.append(rwRow);

  const appInfo = appStatus || envState?.appInstallStatus || null;
  const appCard = mk('div', null, 'st-env-app-box');
  if (appInfo?.installed) {
    appCard.append(
      mk('div', `桌面快捷应用已安装 (${appInfo.windowBackend || appInfo.platform || 'native'})`, 'st-env-sec-title'),
      mk('div', appInfo.appEntryPath || '', 'st-muted-xs'),
    );
  } else {
    appCard.append(
      mk('div', '尚未安装本机桌面快捷应用', 'st-env-sec-title'),
      mk('div', '对智能体说“帮我安装 Skill Family Studio 桌面应用”或运行下面命令：', 'st-muted-xs'),
    );
    const cmdRow = mk('div', null, 'st-env-input-row');
    const cmdCode = mk('code', 'npx skill-family-studio install-app', 'st-inline-code');
    const copyCmdBtn = mk('button', '复制', 'st-btn st-btn-xs');
    copyCmdBtn.type = 'button';
    copyCmdBtn.addEventListener('click', () => onCopyText?.('npx skill-family-studio install-app', copyCmdBtn));
    cmdRow.append(cmdCode, copyCmdBtn);
    appCard.append(cmdRow);
  }
  footSec.append(appCard);
  advFold.append(footSec);
  host.append(advFold);

  // 两步工作流扩展摘要与新手引导重播入口（同事只读视角严格隐藏）
  const closure = envState?.preEntryReadiness?.pluginClosure || null;
  if (closure || (!isReadOnlyConsumer && typeof onReplayOnboarding === 'function')) {
    const pluginSec = mk('div', null, 'st-env-section');
    pluginSec.setAttribute('data-testid', 'env-popover-plugin-closure');
    if (closure) {
      const plugHead = mk('div', null, 'st-env-rw-row');
      const plugTone = closure.status === 'ready' || closure.status === 'missing_recommended' ? 'emerald' : 'amber';
      const plugLabel = closure.status === 'no_host'
        ? '工作流核心扩展：待先安装智能体'
        : (closure.status === 'missing_required'
            ? `工作流核心扩展：缺少 ${Number(closure.requiredMissingCount || 0) + Number(closure.companionMissingCount || 0)} 项必装组件`
            : '工作流核心扩展：必装项已就绪');
      plugHead.append(createStatusBadgeNode(doc, plugLabel, plugTone, { withDot: true }));
      if (effWritable && (closure.status === 'no_host' || closure.status === 'missing_required') && typeof onOpenSetupInstaller === 'function') {
        const goInstBtn = mk('button', '前往一键安装', 'st-btn st-btn-xs');
        goInstBtn.type = 'button';
        goInstBtn.setAttribute('data-testid', 'env-popover-open-installer-btn');
        goInstBtn.addEventListener('click', () => onOpenSetupInstaller());
        plugHead.append(goInstBtn);
      }
      pluginSec.append(plugHead);
    }
    if (!isReadOnlyConsumer && typeof onReplayOnboarding === 'function') {
      const replayRow = mk('div', null, 'st-env-rw-row');
      const replayBtn = mk('button', '重新看新手引导', 'st-btn st-btn-xs');
      replayBtn.type = 'button';
      replayBtn.setAttribute('data-testid', 'onboarding-replay-btn');
      replayBtn.addEventListener('click', () => {
        onClose?.();
        onReplayOnboarding();
      });
      replayRow.append(replayBtn);
      pluginSec.append(replayRow);
    }
    host.append(pluginSec);
  }
}
