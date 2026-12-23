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

import { t, formatList } from '../../i18n.mjs';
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
    mk('h2', t('wizard_env.ai_ui_4005'), 'st-focus-h2'),
    mk('p', t('wizard_env.sample_rule_sample_isolated_confirm_capability'), 'st-focus-lead'),
  );
  hero.append(heroHead);

  if (isLockedConsumer) {
    hero.append(badge(t('wizard_env.readonly_lock_rule_sample_input_disable_run'), 'amber'));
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
  chatHead.append(mk('span', t('wizard_env.input_a_rule_requirement_rule'), 'st-focus-field-lbl'), badge(t('wizard_env.rule'), 'indigo'));
  chatCol.append(chatHead);

  const stream = mk('div', null, 'st-focus-chat-stream');
  stream.id = 'st-focus-chat-stream';
  const msgs = Array.isArray(view.focusChatMessages) ? view.focusChatMessages : [];
  if (msgs.length === 0) {
    stream.append(mk('div', t('wizard_env.count_rule_change_count_ai_trial_round'), 'st-focus-chat-empty'));
  } else {
    for (const m of msgs) {
      const bubble = mk('div', null, `st-focus-msg is-${m.role === 'user' ? 'user' : 'assistant'}`);
      const roleEl = mk('div', m.role === 'user' ? t('wizard_env.rule_requirement') : t('wizard_env.ai_result'), 'st-focus-msg-role');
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
    ? t('wizard_env.readonly_lock_forbid_change_rule')
    : t('wizard_env.input_rule_requirement_rule_sensitive_500');
  chatInput.disabled = Boolean(view.focusChatBusy || isLockedConsumer);
  chatInput.addEventListener('input', () => {
    view.focusChatInput = chatInput.value;
    onScheduleSave?.();
  });

  const sendBtn = mk('button', view.focusChatBusy ? t('wizard_env.text_ui_4015') : t('wizard_env.send_rule'), 'st-btn st-btn-primary');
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
        { id: `a-${Date.now()}`, role: 'assistant', text: t('wizard_env.rule_requirement_update_draft'), createdAt: new Date().toISOString() },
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
  const sampleLbl = mk('label', t('wizard_env.input_b_test_sheet_select'), 'st-focus-field-lbl');
  sampleLbl.setAttribute('for', 'st-focus-sample-input');
  sampleHead.append(sampleLbl, badge(t('wizard_env.text_ui_4019'), 'zinc'));
  sampleCol.append(sampleHead);

  const sampleBox = mk('textarea', null, 'st-textarea st-focus-sample-ta');
  sampleBox.id = 'st-focus-sample-input';
  sampleBox.setAttribute('data-testid', 'wizard-sample-slot-input');
  sampleBox.rows = 6;
  sampleBox.value = view.focusSampleText || '';
  sampleBox.disabled = Boolean(isLockedConsumer);
  sampleBox.placeholder = isLockedConsumer
    ? t('wizard_env.readonly_lock_forbid_test')
    : t('wizard_env.paste_redact_sample_sheet_select_import_excel_close_auto_clear');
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
  const sheetPickBtn = mk('button', t('wizard_env.drag_in_sheet_excel_sheet_select_read'), 'st-btn st-btn-xs');
  sheetPickBtn.type = 'button';
  sheetPickBtn.disabled = Boolean(isLockedConsumer || !writable);
  sheetPickBtn.addEventListener('click', () => opts.onOpenSheetGuard?.(null));
  sheetBtnRow.append(sheetPickBtn);

  const meta = slice?.sampleSourceMeta;
  if (meta?.fileName) {
    sheetBtnRow.append(
      badge(
        (meta.usedSurrogate ? t('wizard_env.selected_file_sheets_surrogate', { file: meta.fileName, sheets: formatList(meta.selectedSheets || []) || t('wizard_env.sheets_text_fallback') }) : t('wizard_env.selected_file_sheets', { file: meta.fileName, sheets: formatList(meta.selectedSheets || []) || t('wizard_env.sheets_text_fallback') })),
        meta.usedSurrogate ? 'amber' : 'emerald',
      ),
    );
  }
  sampleCol.append(sampleBox, sheetBtnRow, mk('div', t('wizard_env.sheet_keep_0_byte_read_sample_write_restart_status_file_enter'), 'st-muted-xs'));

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
  titleInp.placeholder = t('wizard_env.count_capability_module_count_leave_blank_auto');
  titleInp.addEventListener('input', () => {
    view.focusSkillTitle = titleInp.value;
    onScheduleSave?.();
  });
  titleWrap.append(titleInp);

  const distillBtn = mk(
    'button',
    view.focusDistilling ? t('wizard_env.in_progress_step') : t('wizard_env.draft'),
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
    const nextStepQuickBtn = mk('button', t('wizard_env.x_2_pause_ui_4028'), 'st-btn');
    nextStepQuickBtn.type = 'button';
    nextStepQuickBtn.addEventListener('click', () => {
      if (slice) slice.focusStep = 'steps';
      onStateChange();
    });
    foot.append(nextStepQuickBtn);
  }
  if (!writable && !isLockedConsumer) {
    foot.append(badge(t('wizard_env.readonly_draft_env_pill_open'), 'amber'));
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
    mk('h2', t('wizard_env.steps_flow_title', { title: distilled.title || view.focusSkillTitle || t('wizard_env.default_capability_module') }), 'st-focus-h2'),
    badge(isLockedConsumer ? t('wizard_env.readonly_lock_ui_4031') : t('wizard_env.draft_ui_4032'), isLockedConsumer ? 'amber' : 'emerald'),
  );
  head.append(titleBox);
  card.append(head);
  card.append(mk('p', t('wizard_env.ai_step_background_pause_supplement_note_security_retained_checkpoint'), 'st-focus-lead'));

  if (isLockedConsumer) {
    card.append(badge(t('wizard_env.readonly_lock_step_change_background_supplement_note_disable'), 'amber'));
  }

  const flow = mk('div', null, 'st-focus-flow-list');
  steps.forEach((st, idx) => {
    const item = mk('div', null, 'st-focus-flow-card');
    item.dataset.stepIndex = String(idx);
    const num = mk('div', t('wizard_env.st_stepnumber_idx_1', { step_number: st.stepNumber || idx + 1 }), 'st-focus-flow-num');
    const body = mk('div', null, 'st-focus-flow-body');

    const titleInp = mk('input', null, 'st-input st-focus-flow-title-input');
    titleInp.value = st.title || '';
    titleInp.disabled = Boolean(isLockedConsumer);
    titleInp.placeholder = t('wizard_env.text_ui_4036');
    titleInp.addEventListener('input', () => { st.title = titleInp.value; });

    const detailInp = mk('textarea', null, 'st-textarea st-focus-flow-detail-input');
    detailInp.rows = 2;
    detailInp.value = st.detail || '';
    detailInp.disabled = Boolean(isLockedConsumer);
    detailInp.placeholder = t('wizard_env.text_ui_4037');
    detailInp.addEventListener('input', () => { st.detail = detailInp.value; });

    const outLine = mk('div', t('wizard_env.step_output_line', { output: st.output || t('wizard_env.structured_result_fallback') }), 'st-muted-xs');
    body.append(titleInp, detailInp, outLine);
    item.append(num, body);
    flow.append(item);
  });
  if (steps.length === 0) {
    flow.append(mk('div', t('wizard_env.step_run_rule_back_1_supplement'), 'st-muted-xs'));
  }
  card.append(flow);

  const foot = mk('div', null, 'st-focus-cta-bar');
  const backBtn = mk('button', t('wizard_env.back_sheet_select'), 'st-btn');
  backBtn.type = 'button';
  backBtn.addEventListener('click', () => {
    view.focusStep = 'chat';
    onStateChange();
  });

  const nextBtn = mk(
    'button',
    view.focusRunningStage === 'reverse_and_contract' ? t('wizard_env.rule_ui_4041') : t('wizard_env.generate_rule_blind_spot_item'),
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
    const goDecisionBtn = mk('button', t('wizard_env.enter_3_boundary_confirm'), 'st-btn');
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
