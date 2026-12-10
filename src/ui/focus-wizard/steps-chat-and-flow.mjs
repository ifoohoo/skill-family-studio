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
// 向导第 1 步（试做与选表双槽）与第 2 步（操作步骤流提炼与暂停）。

import { mountSanitizedMarkdown } from '../rich-content-sanitized-mount.mjs';
import { EXAMPLE_BUBBLES, createDom } from './shared.mjs';
import { renderProgressTheater } from './theater-and-stepper.mjs';

export function renderChatStep(doc, view, slice, opts) {
  const { mk, badge } = createDom(doc);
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

export function renderStepsStep(doc, view, slice, opts) {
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
