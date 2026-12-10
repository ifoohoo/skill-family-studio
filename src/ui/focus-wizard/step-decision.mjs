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
// 向导第 3 步：人话拍板卡、手改措辞锁定保护、盲区点选与冲突裁决弹窗。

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
