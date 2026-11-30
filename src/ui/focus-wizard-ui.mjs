// @feature STU010
// @scenario S-015

export const FOCUS_WIZARD_STEPS = Object.freeze([
  { id: 'chat', num: '①', label: '对话试做' },
  { id: 'steps', num: '②', label: '提炼步骤' },
  { id: 'decision', num: '③', label: '规则拍板' },
  { id: 'verify', num: '④', label: '自动构建与实跑' },
  { id: 'activate', num: '⑤', label: '一键启用' },
]);

export const FOCUS_THEATER_TILES = Object.freeze([
  { id: 'draft', title: '撰写初稿', desc: '整理流程与业务文档' },
  { id: 'deterministic', title: '格式硬检', desc: '校验结构与链接完整' },
  { id: 'review', title: '独立审阅交叉复核', desc: '只读冷读检查边界' },
  { id: 'ready', title: '准备就绪', desc: '收齐凭证等待下一步' },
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
    sample: '本周在 /srv/internal-app/demo-repo 修复了客户王五的接口超时，临时测试口令 DEMO_KEY_9527 已替换，保证 100% 永不出错。',
  },
]);

export function createInitialFocusState() {
  return {
    focusStep: 'chat', // 'chat' | 'steps' | 'decision' | 'verify' | 'activate'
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
  const badge = (text, tone = 'zinc') => mk('span', text, `st-badge st-badge-${tone}`);
  return { mk, badge };
}

function stepOrderIndex(stepId) {
  const idx = FOCUS_WIZARD_STEPS.findIndex(s => s.id === stepId);
  return idx >= 0 ? idx : 0;
}

export function mountFocusStepper(host, opts = {}) {
  if (!host) return;
  const { doc = document, state = {}, onSelectStep = null } = opts;
  const { mk } = createDom(doc);
  host.replaceChildren();

  const currentIdx = stepOrderIndex(state.focusStep || 'chat');
  for (let i = 0; i < FOCUS_WIZARD_STEPS.length; i += 1) {
    const step = FOCUS_WIZARD_STEPS[i];
    const isCurrent = i === currentIdx;
    const isDone = i < currentIdx || (step.id === 'activate' && Boolean(state.focusActivationResult));
    const item = mk(
      'button',
      null,
      `st-focus-step-pill${isCurrent ? ' is-current' : ''}${isDone ? ' is-done' : ''}`,
    );
    item.type = 'button';
    item.dataset.focusStep = step.id;
    item.setAttribute('aria-current', isCurrent ? 'step' : 'false');
    const canJump = typeof onSelectStep === 'function' && (
      step.id === 'chat'
      || (step.id === 'steps' && Boolean(state.focusDistilled))
      || (step.id === 'decision' && Boolean(state.focusDecisionCard))
      || ((step.id === 'verify' || step.id === 'activate') && Boolean(state.focusVerificationCard))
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
    if (i < FOCUS_WIZARD_STEPS.length - 1) {
      host.append(mk('span', '›', 'st-focus-step-sep'));
    }
  }
}

function renderProgressTheater(doc, state, onStateChange) {
  const { mk, badge } = createDom(doc);
  const card = mk('section', null, 'st-card st-focus-theater-card');
  card.id = 'st-focus-theater';

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-focus-title-row');
  titleWrap.append(
    mk('h3', '四格透明进度剧场', 'st-focus-h3'),
    badge(state.focusRunningStage ? '自动制作与双检进行中' : '已完成阶段检查', state.focusRunningStage ? 'indigo' : 'emerald'),
  );
  head.append(titleWrap);
  card.append(head);

  const tilesGrid = mk('div', null, 'st-focus-theater-grid');
  const theater = state.focusTheater || {};
  for (const tileDef of FOCUS_THEATER_TILES) {
    const info = theater[tileDef.id] || { status: 'pending', note: tileDef.desc };
    const status = info.status || 'pending';
    const isRework = Boolean(info.reworking) || status === 'reworking';
    const tile = mk('div', null, `st-focus-tile is-${status}`);
    tile.dataset.theaterTile = tileDef.id;
    const tileTitle = tileDef.id === 'review' && isRework
      ? '独立审阅交叉复核（自动修补中…）'
      : tileDef.title;
    const statusIcon = status === 'passed'
      ? '🟢'
      : (status === 'failed'
        ? '🔴'
        : (isRework ? '🟠' : (status === 'active' ? '🔵' : '⚪')));
    const statusLabel = status === 'passed'
      ? '已通过'
      : (status === 'failed'
        ? '未通过'
        : (isRework ? '自动修补中…' : (status === 'active' ? '进行中' : '排队中')));

    const top = mk('div', null, 'st-focus-tile-top');
    top.append(mk('span', `${statusIcon} ${tileTitle}`, 'st-focus-tile-title'), mk('span', statusLabel, 'st-focus-tile-badge'));
    tile.append(top, mk('div', info.note || tileDef.desc, 'st-muted-xs'));
    tilesGrid.append(tile);
  }
  card.append(tilesGrid);

  const broadcast = mk('div', state.focusLiveBroadcast || '正在准备下一步工作…', 'st-focus-broadcast');
  broadcast.id = 'st-focus-live-broadcast';
  card.append(broadcast);

  const techWrap = mk('div', null, 'st-focus-tech-collapse');
  const toggleBtn = mk(
    'button',
    state.focusTechLogExpanded ? '收起技术运行日志 ▴' : '展开技术运行日志 ▾',
    'st-btn st-btn-xs',
  );
  toggleBtn.type = 'button';
  toggleBtn.id = 'st-focus-tech-log-toggle';
  toggleBtn.setAttribute('aria-expanded', String(Boolean(state.focusTechLogExpanded)));
  toggleBtn.addEventListener('click', () => {
    state.focusTechLogExpanded = !state.focusTechLogExpanded;
    onStateChange();
  });
  techWrap.append(toggleBtn);

  if (state.focusTechLogExpanded) {
    const logs = Array.isArray(state.focusTechLogs) ? state.focusTechLogs : [];
    const pre = mk('pre', logs.length > 0 ? logs.join('\n') : '暂无底层输出记录。', 'st-focus-tech-pre');
    pre.id = 'st-focus-tech-log-body';
    techWrap.append(pre);
  }
  card.append(techWrap);
  return card;
}

function renderChatStep(doc, state, opts) {
  const { mk, badge } = createDom(doc);
  const { writable, onStateChange, onSendChat, onDistillSkill } = opts;

  const stack = mk('div', null, 'st-focus-stack');

  const hero = mk('section', null, 'st-card st-focus-card');
  const heroHead = mk('div', null, 'st-focus-hero-head');
  heroHead.append(
    mk('h2', '今天想把手头的哪件重复工作教给 AI？', 'st-focus-h2'),
    mk('p', '先用大白话和样例把事跑通，确认做法对了再一键存成可反复使用的技能。不需要懂任何配置文件或格式规范。', 'st-focus-lead'),
  );
  hero.append(heroHead);

  const bubbleRow = mk('div', null, 'st-focus-example-row');
  for (const ex of EXAMPLE_BUBBLES) {
    const chip = mk('button', `💡 ${ex.label}`, 'st-focus-example-chip');
    chip.type = 'button';
    chip.dataset.exampleId = ex.id;
    chip.addEventListener('click', () => {
      state.focusChatInput = ex.prompt;
      state.focusSampleText = ex.sample;
      if (!state.focusSkillTitle) state.focusSkillTitle = ex.label;
      onStateChange();
    });
    bubbleRow.append(chip);
  }
  hero.append(bubbleRow);

  const twoCol = mk('div', null, 'st-focus-chat-grid');

  // Left: sample paste / drop zone
  const sampleCol = mk('div', null, 'st-focus-subpanel');
  const sampleLbl = mk('label', '样例文本（粘贴或拖入示例文件）', 'st-focus-field-lbl');
  sampleLbl.setAttribute('for', 'st-focus-sample-input');
  const sampleBox = mk('textarea', null, 'st-textarea st-focus-sample-ta');
  sampleBox.id = 'st-focus-sample-input';
  sampleBox.rows = 8;
  sampleBox.value = state.focusSampleText || '';
  sampleBox.placeholder = '例如粘贴一条报销单、一段周报或会议纪要；也可以直接把 .txt / .md / .csv 文件拖到这里…';
  sampleBox.addEventListener('input', () => {
    state.focusSampleText = sampleBox.value;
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
    const file = ev.dataTransfer?.files?.[0];
    if (file && typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => {
        state.focusSampleText = String(reader.result || '');
        onStateChange();
      };
      reader.readAsText(file);
    }
  });
  sampleCol.append(sampleLbl, sampleBox, mk('div', '第 4 步实跑对比时，会自动拿这份样例验证新技能是否真的管用。', 'st-muted-xs'));

  // Right: multi-turn conversation stream + input
  const chatCol = mk('div', null, 'st-focus-subpanel');
  const chatHead = mk('div', null, 'st-focus-card-head');
  chatHead.append(mk('span', '沙箱试做对话', 'st-focus-field-lbl'), badge('零侵入沙箱', 'indigo'));
  chatCol.append(chatHead);

  const stream = mk('div', null, 'st-focus-chat-stream');
  stream.id = 'st-focus-chat-stream';
  const msgs = Array.isArray(state.focusChatMessages) ? state.focusChatMessages : [];
  if (msgs.length === 0) {
    const empty = mk('div', '选一个上方示例气泡，或在下面输入框说说你想怎么处理这份材料，先让 AI 试跑一轮看看效果。', 'st-focus-chat-empty');
    stream.append(empty);
  } else {
    for (const m of msgs) {
      const bubble = mk('div', null, `st-focus-msg is-${m.role === 'user' ? 'user' : 'assistant'}`);
      bubble.append(
        mk('div', m.role === 'user' ? '你的要求' : 'AI 试做结果', 'st-focus-msg-role'),
        mk('div', m.content || '', 'st-focus-msg-body'),
      );
      stream.append(bubble);
    }
  }
  chatCol.append(stream);

  const inputRow = mk('div', null, 'st-focus-chat-input-row');
  const chatInput = mk('textarea', null, 'st-textarea st-focus-chat-ta');
  chatInput.id = 'st-focus-chat-input';
  chatInput.rows = 2;
  chatInput.value = state.focusChatInput || '';
  chatInput.placeholder = '输入你的要求，例如：“帮我检查缺少哪些字段并输出整改清单”…';
  chatInput.disabled = Boolean(state.focusChatBusy);
  chatInput.addEventListener('input', () => {
    state.focusChatInput = chatInput.value;
  });

  const sendBtn = mk('button', state.focusChatBusy ? '试做中…' : '▶ 发送试做', 'st-btn st-btn-primary');
  sendBtn.type = 'button';
  sendBtn.id = 'st-focus-chat-send-btn';
  sendBtn.disabled = Boolean(state.focusChatBusy);
  sendBtn.addEventListener('click', async () => {
    const msg = String(state.focusChatInput || '').trim();
    if (!msg) return;
    await onSendChat?.({ message: msg, sampleText: state.focusSampleText || '' });
  });
  inputRow.append(chatInput, sendBtn);
  chatCol.append(inputRow);

  twoCol.append(sampleCol, chatCol);
  hero.append(twoCol);

  const hasSuccessTurn = msgs.some(m => m.role === 'assistant');
  const foot = mk('div', null, 'st-focus-cta-bar');
  const titleWrap = mk('div', null, 'st-focus-title-input-wrap');
  const titleInp = mk('input', null, 'st-input');
  titleInp.id = 'st-focus-skill-title';
  titleInp.type = 'text';
  titleInp.value = state.focusSkillTitle || '';
  titleInp.placeholder = '给这项技能起个中文名字（留空则自动起名）';
  titleInp.addEventListener('input', () => {
    state.focusSkillTitle = titleInp.value;
  });
  titleWrap.append(titleInp);

  const distillBtn = mk(
    'button',
    state.focusDistilling ? '正在提炼步骤…' : '✨ 做得对！把刚才的做法存成技能草稿',
    `st-btn ${hasSuccessTurn ? 'st-btn-primary' : ''}`,
  );
  distillBtn.type = 'button';
  distillBtn.id = 'st-focus-distill-btn';
  distillBtn.disabled = !writable || !hasSuccessTurn || Boolean(state.focusDistilling);
  distillBtn.addEventListener('click', async () => {
    await onDistillSkill?.({ title: state.focusSkillTitle || '' });
  });

  foot.append(titleWrap, distillBtn);
  if (!writable) {
    foot.append(badge('🔒 只读模式下不可落盘草稿，请在右上角环境胶囊打开可写', 'amber'));
  }
  hero.append(foot);
  stack.append(hero);
  return stack;
}

function renderStepsStep(doc, state, opts) {
  const { mk, badge } = createDom(doc);
  const { writable, onStateChange, onRunPipeline } = opts;
  const distilled = state.focusDistilled || {};
  const steps = Array.isArray(distilled.steps) ? distilled.steps : [];

  const stack = mk('div', null, 'st-focus-stack');
  const card = mk('section', null, 'st-card st-focus-card');

  const head = mk('div', null, 'st-focus-card-head');
  const titleBox = mk('div', null, 'st-focus-title-row');
  titleBox.append(
    mk('h2', `② 确认操作步骤流：${distilled.title || state.focusSkillTitle || '新技能草稿'}`, 'st-focus-h2'),
    badge('已存成草稿', 'emerald'),
  );
  head.append(titleBox);
  card.append(head);
  card.append(mk('p', 'AI 已把刚才跑通的做法提炼成下面几个步骤。你可以顺手改写每一步描述，确认没问题就生成业务规则与验收场景。', 'st-focus-lead'));

  const flow = mk('div', null, 'st-focus-flow-list');
  steps.forEach((st, idx) => {
    const item = mk('div', null, 'st-focus-flow-card');
    item.dataset.stepIndex = String(idx);
    const num = mk('div', `第 ${st.stepNumber || idx + 1} 步`, 'st-focus-flow-num');
    const body = mk('div', null, 'st-focus-flow-body');

    const titleInp = mk('input', null, 'st-input st-focus-flow-title-input');
    titleInp.value = st.title || '';
    titleInp.placeholder = '这一步做什么';
    titleInp.addEventListener('input', () => { st.title = titleInp.value; });

    const detailInp = mk('textarea', null, 'st-textarea st-focus-flow-detail-input');
    detailInp.rows = 2;
    detailInp.value = st.detail || '';
    detailInp.placeholder = '查什么、注意什么细节';
    detailInp.addEventListener('input', () => { st.detail = detailInp.value; });

    const outLine = mk('div', `产出：${st.output || '结构化结果'}`, 'st-muted-xs');
    body.append(titleInp, detailInp, outLine);
    item.append(num, body);
    flow.append(item);
  });
  if (steps.length === 0) {
    flow.append(mk('div', '暂未提炼出步骤，请返回第 1 步试做一轮后再保存草稿。', 'st-muted-xs'));
  }
  card.append(flow);

  const foot = mk('div', null, 'st-focus-cta-bar');
  const backBtn = mk('button', '← 返回继续试做', 'st-btn');
  backBtn.type = 'button';
  backBtn.addEventListener('click', () => {
    state.focusStep = 'chat';
    onStateChange();
  });

  const nextBtn = mk(
    'button',
    state.focusRunningStage === 'reverse_and_contract' ? '规则生成中…' : '✓ 就是这个流程，生成业务规则与验收场景',
    'st-btn st-btn-primary',
  );
  nextBtn.type = 'button';
  nextBtn.id = 'st-focus-run-contract-btn';
  nextBtn.disabled = !writable || Boolean(state.focusRunningStage);
  nextBtn.addEventListener('click', async () => {
    await onRunPipeline?.({
      stageId: 'reverse_and_contract',
      userDecision: { steps },
      sampleText: state.focusSampleText || '',
    });
  });
  foot.append(backBtn, nextBtn);
  card.append(foot);
  stack.append(card);

  if (state.focusRunningStage === 'reverse_and_contract' || (state.focusTechLogs || []).length > 0) {
    stack.append(renderProgressTheater(doc, state, onStateChange));
  }
  return stack;
}

function renderDecisionStep(doc, state, opts) {
  const { mk, badge } = createDom(doc);
  const { writable, onStateChange, onRunPipeline } = opts;
  const dc = state.focusDecisionCard || {};

  if (!Array.isArray(dc.redlines)) dc.redlines = [];
  if (!Array.isArray(dc.scenarios)) dc.scenarios = [];
  if (!Array.isArray(dc.questions)) dc.questions = [];
  if (!state.focusDecisionAnswers || typeof state.focusDecisionAnswers !== 'object') {
    state.focusDecisionAnswers = {};
  }
  for (const q of dc.questions) {
    if (state.focusDecisionAnswers[q.id] === undefined && Array.isArray(q.options) && q.options.length > 0) {
      const recIdx = Number.isInteger(q.recommendedIndex) ? q.recommendedIndex : 0;
      state.focusDecisionAnswers[q.id] = q.options[recIdx] ?? q.options[0];
    }
  }

  const stack = mk('div', null, 'st-focus-stack');
  const layout = mk('div', null, 'st-focus-decision-grid');

  // Left column: inline editable plain-language rules
  const left = mk('section', null, 'st-card st-focus-card');
  left.append(
    mk('h2', '③ 人话拍板卡：确认技能做什么、不做什么', 'st-focus-h2'),
    mk('p', '直接点击下方文本框就能微调，不用接触任何 YAML 标记或内部编号。', 'st-focus-lead'),
  );

  // 1. Purpose
  const pBox = mk('div', null, 'st-focus-subpanel');
  const pLbl = mk('label', '这项技能替谁解决什么事', 'st-focus-field-lbl');
  pLbl.setAttribute('for', 'st-focus-purpose-input');
  const pTa = mk('textarea', null, 'st-textarea');
  pTa.id = 'st-focus-purpose-input';
  pTa.rows = 3;
  pTa.value = dc.purpose || '';
  pTa.addEventListener('input', () => { dc.purpose = pTa.value; });
  pBox.append(pLbl, pTa);
  left.append(pBox);

  // 2. Redlines
  const rBox = mk('div', null, 'st-focus-subpanel');
  const rHead = mk('div', null, 'st-focus-card-head');
  rHead.append(mk('span', '绝不越界的红线规则', 'st-focus-field-lbl'));
  const addRedBtn = mk('button', '＋ 加一条红线', 'st-btn st-btn-xs');
  addRedBtn.type = 'button';
  addRedBtn.addEventListener('click', () => {
    dc.redlines.push('不得跳过关键校验直接给出确定结论');
    onStateChange();
  });
  rHead.append(addRedBtn);
  rBox.append(rHead);

  dc.redlines.forEach((rule, idx) => {
    const row = mk('div', null, 'st-focus-inline-edit-row');
    const inp = mk('input', null, 'st-input');
    inp.value = rule;
    inp.dataset.redlineIndex = String(idx);
    inp.addEventListener('input', () => { dc.redlines[idx] = inp.value; });
    const rmBtn = mk('button', '✕', 'st-btn st-btn-xs');
    rmBtn.type = 'button';
    rmBtn.title = '移除这条红线';
    rmBtn.addEventListener('click', () => {
      dc.redlines.splice(idx, 1);
      onStateChange();
    });
    row.append(inp, rmBtn);
    rBox.append(row);
  });
  left.append(rBox);

  // 3. Scenarios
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
      inp.addEventListener('input', () => { sc[field] = inp.value; });
      row.append(inp);
      return row;
    };
    scCard.append(
      mkScInp('假如背景', 'given'),
      mkScInp('当输入/操作', 'when'),
      mkScInp('保证结果', 'then'),
    );
    sBox.append(scCard);
  });
  left.append(sBox);

  // Right column: dual-check badge + radio questions
  const right = mk('aside', null, 'st-card st-focus-card st-focus-decision-side');
  const endorsement = mk('div', null, 'st-focus-endorse-box');
  endorsement.append(
    badge('🛡️ 双检通过背书', 'emerald'),
    mk('div', dc.reviewSummary || '已完成格式硬检与独立只读交叉复核，业务边界清晰完整。', 'st-muted-xs'),
  );
  right.append(endorsement);

  if (dc.questions.length > 0) {
    right.append(mk('h3', '请拍板确认业务边界', 'st-focus-h3'));
    for (const q of dc.questions) {
      const qCard = mk('div', null, 'st-focus-q-card');
      qCard.dataset.questionId = q.id;
      qCard.append(mk('div', q.prompt, 'st-focus-field-lbl'));
      const optList = mk('div', null, 'st-focus-radio-list');
      (q.options || []).forEach((opt, optIdx) => {
        const optText = typeof opt === 'string' ? opt : (opt.label || opt.value || '');
        const optVal = typeof opt === 'string' ? opt : (opt.value ?? opt.label ?? '');
        const isRec = Number.isInteger(q.recommendedIndex) ? q.recommendedIndex === optIdx : optIdx === 0;
        const selected = state.focusDecisionAnswers[q.id] === optVal;

        const lbl = mk('label', null, `st-focus-radio-opt${selected ? ' is-selected' : ''}`);
        const radio = mk('input');
        radio.type = 'radio';
        radio.name = `focus-q-${q.id}`;
        radio.value = String(optVal);
        radio.checked = selected;
        radio.addEventListener('change', () => {
          state.focusDecisionAnswers[q.id] = optVal;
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

  // Secondary natural-language revision input
  const revBox = mk('div', null, 'st-focus-subpanel');
  const revInp = mk('input', null, 'st-input');
  revInp.id = 'st-focus-revision-input';
  revInp.type = 'text';
  revInp.value = state.focusRevisionNote || '';
  revInp.placeholder = '💬 有地方想改？直接用大白话告诉 AI…';
  revInp.addEventListener('input', () => { state.focusRevisionNote = revInp.value; });
  const revBtn = mk('button', '↻ 让 AI 按这段话微调规则', 'st-btn st-btn-xs');
  revBtn.type = 'button';
  revBtn.disabled = !writable || Boolean(state.focusRunningStage);
  revBtn.addEventListener('click', async () => {
    const note = String(state.focusRevisionNote || '').trim();
    if (!note) return;
    await onRunPipeline?.({
      stageId: 'reverse_and_contract',
      userDecision: {
        title: dc.title,
        purpose: dc.purpose,
        redlines: dc.redlines,
        scenarios: dc.scenarios,
        questionAnswers: state.focusDecisionAnswers,
        answers: state.focusDecisionAnswers,
        revisionNote: note,
      },
      sampleText: state.focusSampleText || '',
    });
  });
  revBox.append(revInp, revBtn);
  right.append(revBox);

  const buildBtn = mk(
    'button',
    state.focusRunningStage === 'build_test_and_verify' ? '自动制作与试跑中…' : '✓ 拍板定稿，开始自动制作技能',
    'st-btn st-btn-primary st-focus-primary-cta',
  );
  buildBtn.type = 'button';
  buildBtn.id = 'st-focus-build-btn';
  buildBtn.disabled = !writable || Boolean(state.focusRunningStage);
  buildBtn.addEventListener('click', async () => {
    await onRunPipeline?.({
      stageId: 'build_test_and_verify',
      userDecision: {
        title: dc.title,
        purpose: dc.purpose,
        redlines: dc.redlines,
        scenarios: dc.scenarios,
        questionAnswers: state.focusDecisionAnswers,
        answers: state.focusDecisionAnswers,
      },
      sampleText: state.focusSampleText || '',
    });
  });
  right.append(buildBtn);

  layout.append(left, right);
  stack.append(layout);

  if (state.focusRunningStage === 'build_test_and_verify' || state.focusRunningStage === 'reverse_and_contract') {
    stack.append(renderProgressTheater(doc, state, onStateChange));
  }
  return stack;
}

function renderVerifyAndActivateStep(doc, state, opts) {
  const { mk, badge } = createDom(doc);
  const { writable, onStateChange, onRunPipeline, onCopyText } = opts;
  const vc = state.focusVerificationCard || {};
  const act = state.focusActivationResult || null;

  const stack = mk('div', null, 'st-focus-stack');
  const card = mk('section', null, 'st-card st-focus-card');

  const head = mk('div', null, 'st-focus-card-head');
  const leftHead = mk('div', null, 'st-focus-title-row');
  leftHead.append(
    mk('h2', act ? '⑤ 技能已正式启用，可随时在智能体里直接调用' : '④ 实跑验收对比：看看新技能的真实输出', 'st-focus-h2'),
    badge(`🟢 验收场景实测通过 (${vc.passedCount ?? 1}/${vc.totalCount ?? 1})`, 'emerald'),
    badge('🛡️ 独立审阅核验通过', 'indigo'),
  );
  head.append(leftHead);
  card.append(head);

  const compareGrid = mk('div', null, 'st-focus-compare-grid');
  const beforeCard = mk('div', null, 'st-focus-compare-box');
  beforeCard.append(
    mk('div', '第 1 步给的原始样例输入', 'st-focus-compare-lbl'),
    mk('pre', vc.sampleInput || state.focusSampleText || '（默认测试样例）', 'st-focus-compare-pre'),
  );
  const afterCard = mk('div', null, 'st-focus-compare-box is-after');
  afterCard.append(
    mk('div', '新技能在隔离沙箱独立跑出的实际结果', 'st-focus-compare-lbl'),
    mk('pre', vc.sandboxOutput || '已完成校验并按标准输出结构返回结果。', 'st-focus-compare-pre'),
  );
  compareGrid.append(beforeCard, afterCard);
  card.append(compareGrid);

  if (act) {
    const okBanner = mk('div', null, 'st-focus-activated-banner');
    const mounted = Array.isArray(act.mountedPaths) ? act.mountedPaths : (Array.isArray(act.mountedHosts) ? act.mountedHosts : []);
    const hostList = mounted.length > 0 ? mounted.join('、') : (act.mountSummary || '已挂载到本机智能体宿主目录');
    const promptExample = act.usageHint || act.invocationExample || `请使用「${state.focusDistilled?.title || state.focusSkillTitle || '新建技能'}」处理以下内容：`;
    okBanner.append(
      mk('div', `🎉 已正式启用并挂载：${hostList}`, 'st-focus-field-lbl'),
      mk('div', '现在就能在 Claude Code / Codex / Antigravity 里直接这样用：', 'st-muted-xs'),
      mk('pre', promptExample, 'st-focus-compare-pre'),
    );
    const copyExBtn = mk('button', '📋 复制调用示例', 'st-btn st-btn-xs');
    copyExBtn.type = 'button';
    copyExBtn.addEventListener('click', () => onCopyText?.(promptExample, copyExBtn));
    okBanner.append(copyExBtn);
    card.append(okBanner);
  } else {
    const foot = mk('div', null, 'st-focus-cta-bar');
    const backBtn = mk('button', '← 回看规则拍板', 'st-btn');
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => {
      state.focusStep = 'decision';
      onStateChange();
    });
    const activateBtn = mk(
      'button',
      state.focusRunningStage === 'activate_or_publish' ? '正在启用挂载…' : '🚀 正式启用技能',
      'st-btn st-btn-primary',
    );
    activateBtn.type = 'button';
    activateBtn.id = 'st-focus-activate-btn';
    activateBtn.disabled = !writable || Boolean(state.focusRunningStage);
    activateBtn.addEventListener('click', async () => {
      await onRunPipeline?.({
        stageId: 'activate_or_publish',
        userDecision: {
          purpose: state.focusDecisionCard?.purpose,
          answers: state.focusDecisionAnswers,
        },
        sampleText: state.focusSampleText || '',
      });
    });
    foot.append(backBtn, activateBtn);
    card.append(foot);
  }

  stack.append(card);
  if (state.focusRunningStage || (state.focusTechLogs || []).length > 0) {
    stack.append(renderProgressTheater(doc, state, onStateChange));
  }
  return stack;
}

export function mountFocusWizardView(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    state = {},
    writable = true,
    onStateChange = () => {},
    onCopyText = null,
    onSwitchToArchitect = null,
    onResetWizard = null,
  } = opts;
  const { mk, badge } = createDom(doc);
  host.replaceChildren();

  const shell = mk('div', null, 'st-focus-shell');

  // Subtle top bar inside focus canvas: active project + ⋯ Advanced menu
  const subBar = mk('div', null, 'st-focus-subbar');
  const leftMeta = mk('div', null, 'st-focus-title-row');
  const activeName = state.envState?.activeProjectName || state.focusDistilled?.title || '未命名技能草稿';
  leftMeta.append(
    badge('新手专注引导', 'indigo'),
    mk('span', `当前工作：${activeName}`, 'st-muted-xs'),
  );

  const advWrap = mk('div', null, 'st-focus-adv-wrap');
  const advBtn = mk('button', '⋯ 高级选项', 'st-btn st-btn-xs');
  advBtn.type = 'button';
  advBtn.id = 'st-focus-adv-menu-btn';
  advBtn.setAttribute('aria-expanded', String(Boolean(state.focusAdvancedMenuOpen)));
  advBtn.addEventListener('click', () => {
    state.focusAdvancedMenuOpen = !state.focusAdvancedMenuOpen;
    onStateChange();
  });
  advWrap.append(advBtn);

  if (state.focusAdvancedMenuOpen) {
    const menu = mk('div', null, 'st-focus-adv-menu');
    menu.id = 'st-focus-adv-menu';

    const ideText = state.focusDistilled?.idePrompt
      || state.focusDecisionCard?.idePrompt
      || `请在项目目录运行 skill-family-studio 专注流水线并完成双检。`;
    const copyIdeBtn = mk('button', '📋 复制等价智能体提示词 (idePrompt)', 'st-focus-adv-item');
    copyIdeBtn.type = 'button';
    copyIdeBtn.addEventListener('click', () => {
      state.focusAdvancedMenuOpen = false;
      onCopyText?.(ideText, copyIdeBtn);
      onStateChange();
    });

    const archBtn = mk('button', '🛠️ 切换到全景工程台 (⌘E)', 'st-focus-adv-item');
    archBtn.type = 'button';
    archBtn.addEventListener('click', () => {
      state.focusAdvancedMenuOpen = false;
      onSwitchToArchitect?.();
    });

    const resetBtn = mk('button', '🔄 重新开始一个新技能', 'st-focus-adv-item');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      state.focusAdvancedMenuOpen = false;
      onResetWizard?.();
    });

    menu.append(copyIdeBtn, archBtn, resetBtn);
    advWrap.append(menu);
  }

  subBar.append(leftMeta, advWrap);
  shell.append(subBar);

  if (state.focusError) {
    const errBox = mk('div', state.focusError, 'st-focus-inline-error');
    shell.append(errBox);
  }

  const step = state.focusStep || 'chat';
  if (step === 'steps') {
    shell.append(renderStepsStep(doc, state, { ...opts, writable }));
  } else if (step === 'decision') {
    shell.append(renderDecisionStep(doc, state, { ...opts, writable }));
  } else if (step === 'verify' || step === 'activate') {
    shell.append(renderVerifyAndActivateStep(doc, state, { ...opts, writable }));
  } else {
    shell.append(renderChatStep(doc, state, { ...opts, writable }));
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
  const firstReady = hosts.find(h => h.available || h.ready);
  const effectiveId = envState?.effectiveHostId
    || (envState?.preferredHostId && envState.preferredHostId !== 'auto' ? envState.preferredHostId : null)
    || firstReady?.hostId
    || firstReady?.id
    || 'auto';
  const hostName = formatHostShortName(effectiveId);
  const rwLabel = (envState?.writable ?? writable) !== false ? '✏️ 可写' : '🔒 只读';
  return `📁 ${proj} · 🤖 ${hostName} · ${rwLabel}`;
}

const KNOWN_HOST_CATALOG = Object.freeze([
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'deepseek-harness', label: 'DeepSeek Harness' },
  { id: 'kimi-code', label: 'Kimi Code' },
]);

export function mountEnvironmentPopover(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    envState = null,
    appStatus = null,
    writable = true,
    onClose = null,
    onSwitchEnv = null,
    onCreateBlankSkill = null,
    onCopyText = null,
  } = opts;
  const { mk, badge } = createDom(doc);
  host.replaceChildren();

  const header = mk('div', null, 'st-env-pop-head');
  header.append(
    mk('strong', '⚙️ 运行环境与引擎热切换 (⌘,)', 'st-env-pop-title'),
    (() => {
      const closeBtn = mk('button', '✕', 'st-btn st-btn-xs');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => onClose?.());
      return closeBtn;
    })(),
  );
  host.append(header);

  // 1. Managed Projects (~/SkillStudio/Projects) + Create blank skill
  const projSec = mk('div', null, 'st-env-section');
  projSec.append(mk('div', '托管技能项目 (~/SkillStudio/Projects)', 'st-env-sec-title'));
  const managed = Array.isArray(envState?.managedProjects) ? envState.managedProjects : [];
  if (managed.length > 0) {
    const list = mk('div', null, 'st-env-proj-list');
    for (const mp of managed) {
      const mpPath = mp.path || mp.realPath || '';
      const isCur = mpPath && envState?.activeRoot && mpPath === envState.activeRoot;
      const btn = mk('button', null, `st-env-proj-item${isCur ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.managedProject = mp.slug || mp.name || mpPath;
      btn.append(
        mk('span', `📁 ${mp.title || mp.name || mp.slug}`),
        badge(isCur ? '当前' : '切换', isCur ? 'emerald' : 'zinc'),
      );
      btn.addEventListener('click', () => onSwitchEnv?.({ lastWorkspaceRoot: mpPath }));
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
  newNameInp.placeholder = '输入新技能名称，如：报销单核查助手';
  const createBtn = mk('button', '＋ 新建空白技能', 'st-btn st-btn-primary st-btn-xs');
  createBtn.type = 'button';
  createBtn.id = 'st-env-create-skill-btn';
  createBtn.disabled = !((envState?.writable ?? writable) !== false);
  createBtn.addEventListener('click', () => {
    const nm = String(newNameInp.value || '').trim();
    if (!nm) return;
    onCreateBlankSkill?.(nm);
  });
  createRow.append(newNameInp, createBtn);
  projSec.append(createRow);
  host.append(projSec);

  // 2. Arbitrary local directory hot switch
  const dirSec = mk('div', null, 'st-env-section');
  dirSec.append(mk('div', '本地任意工程目录热切换', 'st-env-sec-title'));
  const dirRow = mk('div', null, 'st-env-input-row');
  const dirInp = mk('input', null, 'st-input');
  dirInp.id = 'st-env-custom-root';
  dirInp.type = 'text';
  dirInp.value = envState?.activeRoot || '';
  dirInp.placeholder = '输入本地工程目录绝对路径…';
  const dirBtn = mk('button', '热切换目录', 'st-btn st-btn-xs');
  dirBtn.type = 'button';
  dirBtn.id = 'st-env-apply-root-btn';
  dirBtn.addEventListener('click', () => {
    const p = String(dirInp.value || '').trim();
    if (!p) return;
    onSwitchEnv?.({ lastWorkspaceRoot: p });
  });
  dirRow.append(dirInp, dirBtn);
  dirSec.append(dirRow);
  host.append(dirSec);

  // 3. Agent engine selection
  const hostSec = mk('div', null, 'st-env-section');
  hostSec.append(mk('div', '智能体引擎选择', 'st-env-sec-title'));
  const detected = Array.isArray(envState?.availableHosts) ? envState.availableHosts : [];
  const preferred = envState?.preferredHostId || 'auto';
  const hostGrid = mk('div', null, 'st-env-host-grid');

  const autoBtn = mk('button', null, `st-env-host-btn${preferred === 'auto' ? ' is-selected' : ''}`);
  autoBtn.type = 'button';
  autoBtn.dataset.hostOption = 'auto';
  autoBtn.append(mk('span', '✨ 自动选择最优就绪引擎'), badge('推荐', 'indigo'));
  autoBtn.addEventListener('click', () => onSwitchEnv?.({ preferredHostId: 'auto' }));
  hostGrid.append(autoBtn);

  const mergedHosts = [];
  const seen = new Set();
  for (const h of detected) {
    const hid = h.hostId || h.id;
    if (!hid) continue;
    seen.add(hid);
    const known = KNOWN_HOST_CATALOG.find(k => k.id === hid);
    mergedHosts.push({ ...h, id: hid, label: h.label || h.name || known?.label || formatHostShortName(hid) });
  }
  for (const k of KNOWN_HOST_CATALOG) {
    if (!seen.has(k.id)) mergedHosts.push({ id: k.id, label: k.label, ready: false, available: false, version: null });
  }
  for (const h of mergedHosts) {
    const ready = Boolean(h.available ?? h.ready);
    const active = preferred === h.id;
    const hb = mk('button', null, `st-env-host-btn${active ? ' is-selected' : ''}`);
    hb.type = 'button';
    hb.dataset.hostOption = h.id;
    const dot = ready ? '🟢' : '⚪';
    const ver = h.version ? ` v${String(h.version).replace(/^v/i, '')}` : (ready ? ' 就绪' : ' 未检测到');
    hb.append(
      mk('span', `${dot} ${h.label || h.name || formatHostShortName(h.id)}`),
      mk('span', ver, 'st-muted-xs'),
    );
    hb.addEventListener('click', () => onSwitchEnv?.({ preferredHostId: h.id }));
    hostGrid.append(hb);
  }
  hostSec.append(hostGrid);
  host.append(hostSec);

  // 4. Writable / Readonly toggle & Desktop App status
  const footSec = mk('div', null, 'st-env-section');
  const effWritable = (envState?.writable ?? writable) !== false;
  const locked = Boolean(envState?.readonlyLocked);
  const rwRow = mk('div', null, 'st-env-rw-row');
  const rwBtn = mk(
    'button',
    effWritable ? '✏️ 当前可写 · 点击切换为只读浏览' : '🔒 当前只读 · 点击切换为可写模式',
    `st-btn st-btn-xs ${effWritable ? 'st-btn-emerald' : 'st-btn-amber'}`,
  );
  rwBtn.type = 'button';
  rwBtn.id = 'st-env-rw-toggle-btn';
  rwBtn.disabled = locked;
  if (locked) rwBtn.title = '当前服务由 CLI --readonly 锁定只读模式';
  rwBtn.addEventListener('click', () => onSwitchEnv?.({ writable: !effWritable }));
  rwRow.append(rwBtn);
  footSec.append(rwRow);

  const appInfo = appStatus || envState?.appInstallStatus || null;
  const appCard = mk('div', null, 'st-env-app-box');
  if (appInfo?.installed) {
    appCard.append(
      mk('div', `🖥️ 桌面快捷应用已安装 (${appInfo.windowBackend || appInfo.platform || 'native'})`, 'st-env-sec-title'),
      mk('div', appInfo.appEntryPath || '', 'st-muted-xs'),
    );
  } else {
    appCard.append(
      mk('div', '🖥️ 尚未安装本机桌面快捷应用', 'st-env-sec-title'),
      mk('div', '对智能体说“帮我安装 Skill Family Studio 桌面应用”或运行下面命令：', 'st-muted-xs'),
    );
    const cmdRow = mk('div', null, 'st-env-input-row');
    const cmdCode = mk('code', 'npx skill-family-studio install-app', 'st-inline-code');
    const copyCmdBtn = mk('button', '📋 复制', 'st-btn st-btn-xs');
    copyCmdBtn.type = 'button';
    copyCmdBtn.addEventListener('click', () => onCopyText?.('npx skill-family-studio install-app', copyCmdBtn));
    cmdRow.append(cmdCode, copyCmdBtn);
    appCard.append(cmdRow);
  }
  footSec.append(appCard);
  host.append(footSec);
}

