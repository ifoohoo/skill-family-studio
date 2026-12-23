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
// 向导第 3 步：边界确认卡、手改措辞锁定保护、盲区点选与冲突裁决弹窗。

import { t } from '../../i18n.mjs';
import {
  buildLockedEditEntry,
  checkLiteralFidelity,
  createStatusBadgeNode,
} from '../tri-shell-state.mjs';
import { createDom } from './shared.mjs';
import { renderProgressTheater } from './theater-and-stepper.mjs';

function getEffectiveDecisionCard(view, slice) {
  if (view.focusDecisionCard) return view.focusDecisionCard;
  const fallback = {
    title: slice?.displayName || view.focusSkillTitle || t('wizard_env.rule_confirm'),
    purpose: t('wizard_env.auto_check_submit_baseline_pass_intercept'),
    redlines: [
      t('wizard_env.standard_500_batch_row'),
      t('wizard_env.row_ui_3907'),
    ],
    scenarios: [
      { given: t('wizard_env.batch'), when: t('wizard_env.submit_check'), then: t('wizard_env.row_generate_confirm_record') },
    ],
    questions: [
      {
        id: 'q-tax-basis',
        prompt: t('wizard_env.blind_spot_1_500_check'),
        options: [t('wizard_env.amount_500'), t('wizard_env.x_500')],
        answer: null,
        requireExplicitChoice: true,
      },
    ],
    reviewSummary: t('wizard_env.completed_independent_cold_read_confirm_blind_spot_start_verify'),
  };
  view.focusDecisionCard = fallback;
  return fallback;
}

export function renderDecisionStep(doc, view, slice, opts) {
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
    mk('h2', t('wizard_env.boundary_confirm_rule_lock_protect'), 'st-focus-h2'),
    mk('p', t('wizard_env.item_count_auto_manually_locked'), 'st-focus-lead'),
  );
  if (isLockedConsumer) {
    left.append(badge(t('wizard_env.readonly_lock_confirm_blind_spot_conclusion_locked_forbid'), 'amber'));
  }

  const pBox = mk('div', null, 'st-focus-subpanel');
  const pLbl = mk('label', t('wizard_env.item_capability'), 'st-focus-field-lbl');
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
  rHead.append(mk('span', t('wizard_env.rule_auto_lock'), 'st-focus-field-lbl'));
  const addRedBtn = mk('button', t('wizard_env.item_count'), 'st-btn st-btn-xs');
  addRedBtn.type = 'button';
  addRedBtn.disabled = Boolean(isLockedConsumer || !writable);
  addRedBtn.addEventListener('click', () => {
    if (isLockedConsumer) return;
    dc.redlines.push(t('wizard_env.skipped_verify_conclusion'));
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
      onToast?.(t('wizard_env.auto_lock_protect_manually_locked'), { tone: 'emerald' });
      onStateChange();
    };
    inp.addEventListener('change', commitRedlineLock);

    row.append(inp);
    if (!isLockedConsumer && writable) {
      const rmBtn = mk('button', '✕', 'st-btn st-btn-xs');
      rmBtn.type = 'button';
      rmBtn.title = t('wizard_env.remove_item_count');
      rmBtn.addEventListener('click', () => {
        dc.redlines.splice(idx, 1);
        if (slice?.lockedUserEdits) delete slice.lockedUserEdits[fieldKey];
        onStateChange();
      });
      row.append(rmBtn);
    }

    const metaRow = mk('div', null, 'st-focus-title-row');
    if (isRowLocked) {
      const lockBadge = badge(t('wizard_env.manually_locked'), 'indigo');
      lockBadge.setAttribute('data-testid', `decision-redline-lock-badge-${idx}`);
      metaRow.append(lockBadge);
      if (!isLockedConsumer && writable) {
        const unlockBtn = mk('button', t('wizard_env.unlock'), 'st-btn st-btn-xs');
        unlockBtn.type = 'button';
        unlockBtn.addEventListener('click', () => {
          if (slice?.lockedUserEdits) delete slice.lockedUserEdits[fieldKey];
          onStateChange();
        });
        const conflictDemoBtn = mk('button', t('wizard_env.ai'), 'st-btn st-btn-xs');
        conflictDemoBtn.type = 'button';
        conflictDemoBtn.addEventListener('click', () => {
          if (slice) {
            slice.pendingConflictPrompts = [
              {
                fieldKey,
                lockedText: lockEntry.lockedText,
                proposedText: t('wizard_env.lockentry_lockedtext_supplement_7_count', { locked_text: lockEntry.lockedText }),
                reason: t('wizard_env.x_2_supplement_note_flow_anchor'),
              },
            ];
          }
          onStateChange();
        });
        metaRow.append(unlockBtn, conflictDemoBtn);
      }
    } else {
      metaRow.append(mk('span', t('wizard_env.change_auto_lock'), 'st-muted-xs'));
    }

    rowWrap.append(row, metaRow);
    rBox.append(rowWrap);
  });
  left.append(rBox);

  const sBox = mk('div', null, 'st-focus-subpanel');
  sBox.append(mk('span', t('wizard_env.input_x_y_acceptance_scenario'), 'st-focus-field-lbl'));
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
    scCard.append(mkScInp(t('wizard_env.text_ui_3931'), 'given'), mkScInp(t('wizard_env.input_action'), 'when'), mkScInp(t('wizard_env.result'), 'then'));
    sBox.append(scCard);
  });
  left.append(sBox);

  // Right column: dual check badge + blind-spot questions + confirm button
  const right = mk('aside', null, 'st-card st-focus-card st-focus-decision-side');
  const endorsement = mk('div', null, 'st-focus-endorse-box');
  endorsement.append(
    createStatusBadgeNode(doc, unansweredCount > 0 ? t('wizard_env.unansweredcount_blind_spot_pending_confirm', { unanswered_count: unansweredCount }) : t('wizard_env.double_check_pass'), unansweredCount > 0 ? 'amber' : 'emerald', { withDot: true }),
    mk('div', dc.reviewSummary || t('wizard_env.completed_independent_readonly_review_boundary'), 'st-muted-xs'),
  );
  right.append(endorsement);

  if (dc.questions.length > 0) {
    right.append(mk('h3', t('wizard_env.confirm_boundary'), 'st-focus-h3'));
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
        if (isRec) lbl.append(badge(t('wizard_env.recommended'), 'emerald'));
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
  revInp.placeholder = isLockedConsumer ? t('wizard_env.readonly_lock_submit') : t('wizard_env.ai_ui_3939');
  revInp.addEventListener('input', () => { view.focusRevisionNote = revInp.value; });
  const revBtn = mk('button', t('wizard_env.ai_retained_lock'), 'st-btn st-btn-xs');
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
    ? t('wizard_env.readonly_lock')
    : (unansweredCount > 0
      ? t('wizard_env.complete_unansweredcount_confirm', { unanswered_count: unansweredCount })
      : (view.focusRunningStage === 'build_test_and_verify' ? t('wizard_env.text_ui_3943') : t('wizard_env.confirm_boundary_enter_human_blind_eval')));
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
          onToast?.(t('wizard_env.locked_check'), { tone: 'error' });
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
      onToast?.(t('wizard_env.boundary_confirmed_locked_blind_eval_standard'), { tone: 'emerald' });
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
      mk('h3', t('wizard_env.lock_ai_create_diff'), 'st-focus-h3'),
      mk('p', conflict.reason || t('wizard_env.coverage_lock_retained'), 'st-muted-xs'),
      (() => {
        const b1 = mk('div', null, 'st-focus-subpanel');
        b1.append(mk('strong', t('wizard_env.lock')), mk('div', conflict.lockedText));
        return b1;
      })(),
      (() => {
        const b2 = mk('div', null, 'st-focus-subpanel');
        b2.append(mk('strong', t('wizard_env.ai_create')), mk('div', conflict.proposedText));
        return b2;
      })(),
    );
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      testBtn(t('wizard_env.create'), 'locked-edit-accept-new-btn', 'st-btn', async () => {
        const m = /^redlines\[(\d+)\]$/.exec(conflict.fieldKey || '');
        if (m) dc.redlines[Number(m[1])] = conflict.proposedText;
        slice.lockedUserEdits[conflict.fieldKey] = buildLockedEditEntry(conflict.fieldKey, conflict.proposedText);
        slice.pendingConflictPrompts.shift();
        await onFlushSave?.();
        onStateChange();
      }),
      testBtn(t('wizard_env.retained_lock'), 'locked-edit-keep-btn', 'st-btn st-btn-primary', async () => {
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
