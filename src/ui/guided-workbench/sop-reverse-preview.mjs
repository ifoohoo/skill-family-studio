// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t, resolveServerMessage } from '../../i18n.mjs';
/**
 * 入口 ①（对话 / SOP 逆推）只读预演卡片、行内微调与二步隔离草稿写入确认栏。
 */

import { createStatusBadgeNode, createStatusDotNode } from '../tri-shell-state.mjs';
import {
  createDomHelpers,
  detectSopPreviewStepCount,
  parseStructuredPreviewCards,
  resetWorkbenchScrollTop,
  sanitizePreviewLineForHumans,
  sanitizeRolePhraseForHumans,
} from './shared.mjs';

export function renderSopReversePreviewCard(doc, state, opts, { scannedFiles, selectedDocDisplayTitle }) {
  const { mk, badge } = createDomHelpers(doc);
  const { repoId, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  const pv = state.wbSopPreview;
  const selectedDocsMeta = state.wbSopSelectedPaths
    .map(p => scannedFiles.find(x => x.path === p))
    .filter(Boolean);
  const pvDisplayTitle = selectedDocsMeta.length > 1
    ? t('requirements.selecteddocsmeta_0_displaytitle_selecteddocsmeta_length_copies_doc', { selected_docs_meta: selectedDocsMeta[0].displayTitle, length: selectedDocsMeta.length })
    : (selectedDocDisplayTitle || pv.title || t('requirements.requirement_draft'));
  const detectedStepCount = detectSopPreviewStepCount(pv);
  const cleanedStories = (pv.userStories || []).map(us => ({
    ...us,
    cleanTitle: sanitizePreviewLineForHumans(
      String(us.title || t('requirements.story_ui_4370')).replace(/^(?:US-CAND-[A-Za-z0-9_-]+\s*[|：:]\s*)/i, ''),
      { stepCount: detectedStepCount },
    ) || t('requirements.story_ui_4370'),
    cleanRole: sanitizeRolePhraseForHumans(us.role),
    cleanAction: sanitizePreviewLineForHumans(us.action || t('requirements.pending_confirm_ui_4371'), { stepCount: detectedStepCount }),
    cleanValue: sanitizePreviewLineForHumans(us.value || t('requirements.pending_confirm_ui_4372'), { stepCount: detectedStepCount }),
  }));
  const previewModel = pv.previewModel && typeof pv.previewModel === 'object' ? pv.previewModel : null;
  const storiesToRender = Array.isArray(previewModel?.userStories) && previewModel.userStories.length > 0
    ? previewModel.userStories.map(us => ({
        cleanTitle: us.title || t('requirements.story_ui_4370'),
        cleanRole: us.role || t('requirements.pending_fill_role_ui_4373'),
        cleanAction: us.action || t('requirements.pending_confirm_ui_4371'),
        cleanValue: us.value || t('requirements.pending_confirm_ui_4372'),
        acceptanceCriteria: us.acceptanceCriteria || [],
      }))
    : cleanedStories;
  if (!state.wbSopPreviewItemEdits || typeof state.wbSopPreviewItemEdits !== 'object') {
    state.wbSopPreviewItemEdits = {};
  }
  if (!state.wbSopPreviewExcluded || typeof state.wbSopPreviewExcluded !== 'object') {
    state.wbSopPreviewExcluded = {};
  }
  let pendingConfirmCount = 0;
  for (const [usIdx, us] of storiesToRender.entries()) {
    for (const [fieldKey, defaultVal] of [
      [`us:${usIdx}:role`, t('requirements.role_us_cleanrole', { clean_role: us.cleanRole || '' })],
      [`us:${usIdx}:action`, t('requirements.row_us_cleanaction', { clean_action: us.cleanAction || '' })],
      [`us:${usIdx}:value`, t('requirements.us_cleanvalue', { clean_value: us.cleanValue || '' })],
    ]) {
      if (state.wbSopPreviewExcluded[fieldKey]) continue;
      const effVal = Object.hasOwn(state.wbSopPreviewItemEdits, fieldKey)
        ? state.wbSopPreviewItemEdits[fieldKey]
        : defaultVal;
      if (/待确认|待补充/.test(String(effVal || ''))) pendingConfirmCount += 1;
    }
  }
  const cleanOpenQuestions = (pv.openQuestions || [])
    .map(q => sanitizePreviewLineForHumans(q, { stepCount: detectedStepCount }))
    .filter(Boolean);
  const hasAnyUserDisposition = Object.keys(state.wbSopPreviewItemEdits).length > 0
    || Object.values(state.wbSopPreviewExcluded).some(Boolean);
  const isIncompleteDraft = Boolean(
    !pv.validation?.ok
    || pendingConfirmCount > 0
    || (cleanOpenQuestions.length > 0 && !hasAnyUserDisposition)
    || detectedStepCount === 0,
  );
  const pvCard = mk('div', null, 'st-card st-wb-panel-card st-sop-preview-card st-sop-workspace-card');
  pvCard.setAttribute('data-testid', 'sop-preview-result-card');
  const pvHead = mk('div', null, 'st-wb-card-head st-sop-card-fixed-head');
  const statusLabel = !pv.validation?.ok
    ? t('requirements.pending_fill')
    : (pendingConfirmCount > 0
      ? t('requirements.pendingconfirmcount_items_pending_confirm', { pending_confirm_count: pendingConfirmCount })
      : (isIncompleteDraft ? t('requirements.steps_done_pending_confirm_items') : t('requirements.all_item_check')));
  const statusTone = isIncompleteDraft ? 'amber' : 'emerald';
  const pvHeadLeft = mk('div', null, 'st-sop-head-title-col');
  pvHeadLeft.append(
    mk('h3', t('requirements.preview_result_pvdisplaytitle', { pv_display_title: pvDisplayTitle }), 'st-wb-h3'),
    mk(
      'span',
      t('requirements.current_preview_original_folder_no_change_item_confirm_write_isolated_draft_original_doc'),
      'st-muted-xs',
    ),
  );
  const pvHeadRight = mk('div', null, 'st-graph-controls');
  const pvScrollBody = mk('div', null, 'st-sop-scroll-body');
  let jumpPendingBtn = null;
  if (pendingConfirmCount > 0) {
    jumpPendingBtn = mk('button', t('requirements.pending_confirm_items_pendingconfirmcount', { pending_confirm_count: pendingConfirmCount }), 'st-btn st-btn-xs st-btn-amber');
    jumpPendingBtn.type = 'button';
    jumpPendingBtn.setAttribute('data-testid', 'sop-jump-pending-btn');
    jumpPendingBtn.addEventListener('click', () => {
      const targetRow = pvCard.querySelector?.('.st-sop-review-row.is-pending-confirm');
      if (targetRow) {
        // A-P1-03: 仅滚动内层预演列表容器，绝不上卷外层 #st-main-canvas 顶走顶部安全退出横幅
        if (typeof pvScrollBody.getBoundingClientRect === 'function' && typeof targetRow.getBoundingClientRect === 'function') {
          const bodyRect = pvScrollBody.getBoundingClientRect();
          const rowRect = targetRow.getBoundingClientRect();
          const nextTop = pvScrollBody.scrollTop + (rowRect.top - bodyRect.top) - Math.max(16, (bodyRect.height - rowRect.height) / 2);
          pvScrollBody.scrollTop = Math.max(0, nextTop);
        }
        targetRow.querySelector?.('textarea, input')?.focus?.({ preventScroll: true });
      }
    });
    pvHeadRight.append(jumpPendingBtn);
  }
  const statusBadgeEl = createStatusBadgeNode(doc, statusLabel, statusTone, { withDot: true });
  statusBadgeEl.setAttribute('data-testid', 'sop-preview-status-badge');
  pvHeadRight.append(statusBadgeEl);
  pvHead.append(pvHeadLeft, pvHeadRight);
  pvCard.append(pvHead);

  const sanitizeOpts = { stepCount: detectedStepCount };
  const cols = mk('div', null, 'st-sop-preview-flow');
  let pendingHintSpan = null;
  let openQuestionsBoxEl = null;
  let enterWriteBtnRef = null;
  const syncLivePendingSummary = () => {
    const rem = pvCard.querySelectorAll ? pvCard.querySelectorAll('.st-sop-review-row.is-pending-confirm').length : 0;
    if (jumpPendingBtn) {
      jumpPendingBtn.hidden = rem === 0;
      if (rem > 0) jumpPendingBtn.textContent = t('requirements.pending_confirm_items_rem', { rem: rem });
    }
    if (statusBadgeEl) {
      const nextTone = rem > 0 ? 'amber' : 'emerald';
      const nextText = rem > 0 ? t('requirements.rem_items_pending_confirm', { rem: rem }) : t('requirements.all_item_check');
      statusBadgeEl.className = `st-badge st-badge-${nextTone}`;
      const nextLblSpan = doc.createElement('span');
      nextLblSpan.textContent = nextText;
      statusBadgeEl.replaceChildren(createStatusDotNode(doc, nextTone), nextLblSpan);
    }
    if (openQuestionsBoxEl) {
      openQuestionsBoxEl.hidden = rem === 0;
    }
    if (enterWriteBtnRef && writable) {
      enterWriteBtnRef.className = rem === 0 ? 'st-btn st-btn-install-cta' : 'st-btn st-btn-amber';
    }
    if (pendingHintSpan) {
      pendingHintSpan.textContent = rem > 0
        ? t('requirements.rem_items_pending_confirm_check_writable_isolated_draft', { rem: rem })
        : t('requirements.all_item_check_writable_isolated_draft_original_folder');
    }
  };

  const renderEditableBulletRow = (itemKey, defaultText) => {
    const excluded = Boolean(state.wbSopPreviewExcluded[itemKey]);
    const currentText = Object.hasOwn(state.wbSopPreviewItemEdits, itemKey)
      ? state.wbSopPreviewItemEdits[itemKey]
      : defaultText;
    const needsConfirm = !excluded && /待确认|待补充/.test(String(currentText || ''));
    const li = mk('li', null, `st-sop-review-row${excluded ? ' is-excluded' : ''}${needsConfirm ? ' is-pending-confirm' : ''}`);
    const keepCb = mk('input');
    keepCb.type = 'checkbox';
    keepCb.checked = !excluded;
    keepCb.setAttribute('aria-label', t('requirements.retained_item'));
    keepCb.setAttribute('data-testid', 'sop-preview-item-toggle');
    keepCb.addEventListener('change', () => {
      state.wbSopPreviewExcluded[itemKey] = !keepCb.checked;
      onStateChange();
    });
    const textInp = mk('textarea', currentText, 'st-textarea st-sop-inline-edit-input');
    textInp.rows = String(currentText || '').length > 42 ? 2 : 1;
    textInp.value = currentText;
    textInp.disabled = excluded;
    textInp.setAttribute('data-testid', 'sop-preview-item-input');
    const pBadge = badge(t('requirements.pending_confirm_supplement'), 'amber');
    pBadge.title = t('requirements.left_role_confirm');
    pBadge.hidden = !needsConfirm;
    textInp.addEventListener('input', () => {
      state.wbSopPreviewItemEdits[itemKey] = textInp.value;
      const stillPending = !excluded && /待确认|待补充/.test(String(textInp.value || ''));
      li.classList?.toggle?.('is-pending-confirm', stillPending);
      pBadge.hidden = !stillPending;
      syncLivePendingSummary();
    });
    li.append(keepCb, textInp, pBadge);
    return li;
  };

  if (selectedDocsMeta.length > 1) {
    const sourceBar = mk('div', null, 'st-sop-source-summary');
    sourceBar.append(
      mk('span', t('requirements.selecteddocsmeta_length_copies_source_doc', { length: selectedDocsMeta.length }), 'st-muted-xs'),
      ...selectedDocsMeta.map(d => badge(d.displayTitle, 'zinc')),
    );
    pvScrollBody.append(sourceBar);
  }

  const c1 = mk('div', null, 'st-wb-subcard');
  c1.append(mk('h4', t('requirements.x_1_requirement_source'), 'st-wb-h4'));
  const reqSections = Array.isArray(previewModel?.reqSections) && previewModel.reqSections.length > 0
    ? previewModel.reqSections
    : parseStructuredPreviewCards(
        pv.requirementMarkdown,
        [{ title: pvDisplayTitle, items: [t('requirements.doc_requirement_draft')] }],
        sanitizeOpts,
      ).filter(sec => sec.items.length > 0 && !/\.md$/i.test(sec.title));
  for (const [secIdx, sec] of reqSections.slice(0, 8).entries()) {
    if (!Array.isArray(sec.items) || sec.items.length === 0) continue;
    const box = mk('div', null, 'st-wb-story-item');
    const secHead = mk('div', null, 'st-focus-card-head');
    secHead.append(mk('strong', sec.title));
    if (sec.sourcePath && sec.sourcePath.replace(/\.[^.]+$/, '') !== sec.title) {
      secHead.append(badge(t('requirements.file_sec_sourcepath', { source_path: sec.sourcePath }), 'zinc'));
    }
    box.append(secHead);
    const ul = mk('ul', null, 'st-sop-review-list');
    for (const [itemIdx, item] of sec.items.slice(0, 8).entries()) {
      ul.append(renderEditableBulletRow(`req:${secIdx}:${itemIdx}`, item));
    }
    box.append(ul);
    c1.append(box);
  }

  const c2 = mk('div', null, 'st-wb-subcard');
  c2.append(mk('h4', t('requirements.x_2_role'), 'st-wb-h4'));
  for (const [usIdx, us] of storiesToRender.entries()) {
    const uBox = mk('div', null, 'st-wb-story-item');
    uBox.append(mk('strong', us.cleanTitle));
    const kvList = mk('ul', null, 'st-sop-review-list');
    kvList.append(
      renderEditableBulletRow(`us:${usIdx}:role`, t('requirements.role_us_cleanrole_ui_4396', { clean_role: us.cleanRole })),
      renderEditableBulletRow(`us:${usIdx}:action`, t('requirements.row_us_cleanaction_ui_4397', { clean_action: us.cleanAction })),
      renderEditableBulletRow(`us:${usIdx}:value`, t('requirements.us_cleanvalue_ui_4398', { clean_value: us.cleanValue })),
    );
    for (const [acIdx, ac] of (us.acceptanceCriteria || []).entries()) {
      const cleanAc = sanitizePreviewLineForHumans(ac, sanitizeOpts);
      if (cleanAc) kvList.append(renderEditableBulletRow(`us:${usIdx}:ac:${acIdx}`, t('requirements.rule_cleanac', { clean_ac: cleanAc })));
    }
    uBox.append(kvList);
    c2.append(uBox);
  }
  if ((pv.openQuestions || []).length > 0) {
    const oq = mk('div', null, 'st-wb-open-q');
    oq.hidden = pendingConfirmCount === 0;
    oq.append(mk('strong', t('requirements.pending_confirm_ui_4400')));
    for (const q of pv.openQuestions) {
      const cleanQ = sanitizePreviewLineForHumans(q, sanitizeOpts);
      if (cleanQ) oq.append(mk('div', `• ${cleanQ}`, 'st-muted-xs'));
    }
    openQuestionsBoxEl = oq;
    c2.append(oq);
  }

  const c3 = mk('div', null, 'st-wb-subcard');
  c3.append(mk('h4', t('requirements.x_3_acceptance_check_scenario'), 'st-wb-h4'));
  const scenSections = Array.isArray(previewModel?.scenSections) && previewModel.scenSections.length > 0
    ? previewModel.scenSections
    : parseStructuredPreviewCards(
        pv.scenariosMarkdown,
        [{ title: t('requirements.acceptance_scenario_ui_4402'), items: [t('requirements.boundary_supplement_items_result')] }],
        sanitizeOpts,
      ).filter(sec => sec.items.length > 0);
  for (const [secIdx, sec] of scenSections.slice(0, 8).entries()) {
    if (!Array.isArray(sec.items) || sec.items.length === 0) continue;
    const box = mk('div', null, 'st-wb-story-item');
    box.append(mk('strong', sec.title));
    const ul = mk('ul', null, 'st-sop-review-list');
    for (const [itemIdx, item] of sec.items.slice(0, 8).entries()) {
      ul.append(renderEditableBulletRow(`scen:${secIdx}:${itemIdx}`, item));
    }
    box.append(ul);
    c3.append(box);
  }

  cols.append(c1, c2, c3);
  pvScrollBody.append(cols);

  // 底层工程原始文本折叠在诊断区，不打扰业务用户阅读
  const rawFold = mk('details', null, 'st-inline-files-fold st-sop-raw-fold');
  rawFold.setAttribute('data-testid', 'sop-raw-diagnostics-fold');
  rawFold.append(mk('summary', t('requirements.expand_diagnostic_original_scan_draft_summary_optional')));
  const rawBody = mk('div', null, 'st-wb-section-stack');
  if (pv.engine) {
    rawBody.append(mk('div', t('requirements.parse_pv_engine', { engine: pv.engine }), 'st-muted-xs'));
  }
  const diagReq = pv.rawDiagnostics?.requirementMarkdown || pv.requirementMarkdown;
  const diagScen = pv.rawDiagnostics?.scenariosMarkdown || pv.scenariosMarkdown;
  if (diagReq) {
    rawBody.append(mk('div', t('requirements.original_requirement_draft'), 'st-muted-xs'), mk('pre', diagReq, 'st-wb-pre'));
  }
  if (diagScen) {
    rawBody.append(mk('div', t('requirements.original_acceptance_scenario'), 'st-muted-xs'), mk('pre', diagScen, 'st-wb-pre'));
  }
  rawFold.append(rawBody);
  pvScrollBody.append(rawFold);
  pvCard.append(pvScrollBody);

  // P0-2: 吸底固定单行操作条（左次右主，保留底部留白，1440x900 首屏免滚直达）
  if (!state.wbSopWriteStepOpen) {
    const readonlyBar = mk('div', null, 'st-wb-hitl-bar st-sop-action-footer');
    readonlyBar.setAttribute('data-testid', 'sop-readonly-action-bar');
    const leftGroup = mk('div', null, 'st-sop-footer-left');
    const rightGroup = mk('div', null, 'st-sop-footer-right');

    const changeDocBtn = mk('button', t('requirements.select_doc'), 'st-btn');
    changeDocBtn.type = 'button';
    changeDocBtn.setAttribute('data-testid', 'sop-change-doc-btn');
    changeDocBtn.addEventListener('click', () => {
      state.wbSopFormCollapsed = false;
      state.wbSopWriteStepOpen = false;
      state.wbSopDiscardConfirmOpen = false;
      onStateChange();
      resetWorkbenchScrollTop(doc);
    });

    const performDiscard = () => {
      state.wbSopPreview = null;
      state.wbSopFormCollapsed = false;
      state.wbSopWriteStepOpen = false;
      state.wbSopDiscardConfirmOpen = false;
      state.wbSopHitl = false;
      state.wbSopSelectedPaths = [];
      state.wbSopInputPath = '';
      state.wbSopUserCleared = true;
      state.wbSopPreviewItemEdits = {};
      state.wbSopPreviewExcluded = {};
      onToast?.(t('requirements.discard_preview_write_local_file_original_folder_no_change'), { tone: 'emerald' });
      onStateChange();
      resetWorkbenchScrollTop(doc);
    };

    const discardBtn = mk(
      'button',
      state.wbSopDiscardConfirmOpen ? t('requirements.confirm_discard_change') : t('requirements.discard_preview'),
      state.wbSopDiscardConfirmOpen ? 'st-btn st-btn-amber' : 'st-btn',
    );
    discardBtn.type = 'button';
    discardBtn.setAttribute('data-testid', 'sop-discard-preview-btn');
    discardBtn.addEventListener('click', () => {
      const hasUnsavedNow = Object.keys(state.wbSopPreviewItemEdits || {}).length > 0
        || Object.values(state.wbSopPreviewExcluded || {}).some(Boolean);
      if (hasUnsavedNow && !state.wbSopDiscardConfirmOpen) {
        state.wbSopDiscardConfirmOpen = true;
        onToast?.(t('requirements.preview_item_discard_preview_clear_back'), { tone: 'amber' });
        onStateChange();
        return;
      }
      performDiscard();
    });
    leftGroup.append(discardBtn, changeDocBtn);

    const enterWriteBtn = mk(
      'button',
      t('requirements.confirm_write_isolated_draft'),
      !writable ? 'st-btn' : (isIncompleteDraft ? 'st-btn st-btn-amber' : 'st-btn st-btn-install-cta'),
    );
    enterWriteBtnRef = enterWriteBtn;
    if (pendingConfirmCount > 0) {
      pendingHintSpan = mk('span', t('requirements.pendingconfirmcount_items_pending_confirm_check_writable_isolated_draft', { pending_confirm_count: pendingConfirmCount }), 'st-muted-xs');
      rightGroup.append(pendingHintSpan);
    } else if (isIncompleteDraft) {
      pendingHintSpan = mk('span', t('requirements.check_writable_isolated_draft_original_folder'), 'st-muted-xs');
      rightGroup.append(pendingHintSpan);
    }
    enterWriteBtn.type = 'button';
    enterWriteBtn.setAttribute('data-testid', 'sop-enter-write-step-btn');
    enterWriteBtn.disabled = !writable;
    enterWriteBtn.addEventListener('click', () => {
      state.wbSopWriteStepOpen = true;
      state.wbSopDiscardConfirmOpen = false;
      state.wbSopHitl = false;
      onStateChange();
    });
    if ((pv.writtenPaths || []).length > 0) {
      rightGroup.append(badge(t('requirements.write_pv_writtenpaths_length_copies_draft', { pv: (pv.writtenPaths || []).length }), 'emerald'));
    }
    rightGroup.append(enterWriteBtn);
    readonlyBar.append(leftGroup, rightGroup);
    pvCard.append(readonlyBar);
  } else {
    const writeBox = mk('div', null, 'st-wb-hitl-bar st-sop-write-confirm-step st-sop-action-footer');
    writeBox.setAttribute('data-testid', 'sop-write-confirm-step');
    writeBox.append(
      mk('strong', t('requirements.steps_confirm_check_requirement_draft_write_project_draft_dir')),
      mk('div', t('requirements.note_original_doc_keep_readonly_do_not_modify_confirm_retained_row_result_project_draft'), 'st-muted-xs'),
    );
    const chkWrap = mk('label', null, 'st-wb-check-label');
    const chk = mk('input');
    chk.type = 'checkbox';
    chk.id = 'st-wb-sop-hitl';
    chk.checked = Boolean(state.wbSopHitl);
    chk.disabled = !writable;
    chk.addEventListener('change', () => {
      state.wbSopHitl = chk.checked;
      onStateChange();
    });
    chkWrap.append(chk, mk('span', t('requirements.check_preview_confirm_project_draft_dir_create_requirement_file_doc_readonly')));

    const stepBtns = mk('div', null, 'st-wb-action-bar');
    const cancelWriteBtn = mk('button', t('requirements.cancel_back_readonly_preview'), 'st-btn');
    cancelWriteBtn.type = 'button';
    cancelWriteBtn.setAttribute('data-testid', 'sop-cancel-write-step-btn');
    cancelWriteBtn.addEventListener('click', () => {
      state.wbSopWriteStepOpen = false;
      state.wbSopHitl = false;
      onStateChange();
    });
    const writeBtn = mk('button', state.wbSopWriting ? t('requirements.in_progress_write_draft') : t('requirements.confirm_write_draft'), 'st-btn st-btn-emerald');
    writeBtn.type = 'button';
    writeBtn.id = 'st-wb-sop-write-btn';
    writeBtn.disabled = !writable || !state.wbSopHitl || Boolean(state.wbSopWriting);
    writeBtn.addEventListener('click', async () => {
      state.wbSopWriting = true;
      onStateChange();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
        const excludedKeys = Object.keys(state.wbSopPreviewExcluded || {}).filter(k => Boolean(state.wbSopPreviewExcluded[k]));
        const payload = {
          repo: repoId,
          candidateId: state.wbSopCandidateId,
          reqId: state.wbSopReqId,
          writeToRepo: true,
          csrfToken: csrf.token,
          hitlConfirmed: true,
          candidateEdits: state.wbSopPreviewItemEdits || {},
          excludedKeys,
        };
        if (state.wbSopInputMode === 'repo_file') {
          payload.inputPath = state.wbSopSelectedPaths[0] || state.wbSopInputPath;
          if (state.wbSopSelectedPaths.length > 1) {
            payload.inputPaths = state.wbSopSelectedPaths;
          }
        } else {
          payload.rawMarkdown = state.wbSopRawMarkdown;
        }
        const written = await apiJson('/api/studio/workbench/sop-reverse', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.wbSopPreview = written;
        state.wbSopWriteStepOpen = false;
        onToast?.(t('requirements.write_written_writtenpaths_length_copies_requirement_draft_original_file_change', { written: (written.writtenPaths || []).length }), { tone: 'emerald' });
        await onRefreshRepo?.();
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'requirements.write_failed'), { tone: 'warn' });
      } finally {
        state.wbSopWriting = false;
        onStateChange();
      }
    });
    stepBtns.append(cancelWriteBtn, writeBtn);
    writeBox.append(chkWrap, stepBtns);
    if ((pv.writtenPaths || []).length > 0) {
      writeBox.append(badge(t('requirements.write_pv_writtenpaths_length_copies_draft', { pv: (pv.writtenPaths || []).length }), 'emerald'));
    }
    pvCard.append(writeBox);
  }
  return pvCard;
}
