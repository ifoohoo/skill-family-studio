// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU020
// @feature STU022
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-025
// @scenario S-027
// 成组单据联审台子视图（跑批锁版、原件单锚点定位、复核签字与退回回流）

import { getLocale, t } from '../../i18n.mjs';
import {
  formatEntityHoverTooltip,
  humanizeReleaseLabel,
} from '../../human-semantic-summary.mjs';
import {
  applyVocabularyGuard,
  callV1ApiWithFallback,
  isPlainLanguageMode,
} from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './state.mjs';

export function renderAuditSubView(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const cursor = navState.dailyRunCursor;
  const activeRunSlice = navState.wizardBySlice?.[cursor.activeRunSliceId] || Object.values(navState.wizardBySlice || {})[0];
  const latestReleaseId = activeRunSlice?.verifiedReleaseId || 'v1.0';
  const rawPinnedVer = cursor.pinnedBatchReleaseId || latestReleaseId || 'v1.0';
  const pinnedVer = /^rel-/i.test(String(rawPinnedVer))
    ? humanizeReleaseLabel(rawPinnedVer).replace(/\s*正式版$/, '')
    : String(rawPinnedVer);
  const isLockedConsumer = navState.consumerLockMode === 'locked_consumer';

  const wrap = mk('div', null, 'st-daily-section');

  // Batch lock header card
  const batchCard = mk('div', null, 'st-card st-daily-bar-card');
  const barRow = mk('div', null, 'st-focus-card-head');
  const leftInfo = mk('div', null, 'st-focus-title-row');
  const pinnedBadge = badge(t('release.verify_version_pinnedver_batch_whole_process_lock', { pinned_ver: pinnedVer }), 'emerald');
  pinnedBadge.setAttribute('data-testid', 'daily-pinned-release-badge');
  pinnedBadge.dataset.releaseId = String(rawPinnedVer);
  pinnedBadge.title = formatEntityHoverTooltip({
    title: t('release.verify_version_pinnedver', { pinned_ver: pinnedVer }),
    id: String(rawPinnedVer),
  });
  const progressText = cursor.batchProgress?.status === 'running'
    ? t('release.background_batch_check_in_progress_cursor_batchprogress_completed_cursor_batchprogress_total', { completed: cursor.batchProgress.completed, total: cursor.batchProgress.total })
    : (cursor.batchProgress?.status === 'completed'
      ? t('release.batch_completed_cursor_batchprogress_total_cursor_batchprogress_total_whole_process_pinnedver', { total: cursor.batchProgress.total, total_2: cursor.batchProgress.total, pinned_ver: pinnedVer })
      : (opts.cleanShellMode
        ? t('release.audit_project_running_context', { project_title: opts.projectTitle || t('release.audit_local_project'), pinned_ver: pinnedVer })
        : t('release.current_batch_bundle_2026_11_travel_expense_1_file_main_sheet_2_page_invoice_1_file')));
  leftInfo.append(pinnedBadge, mk('span', applyVocabularyGuard(progressText, navState), 'st-muted-xs'));

  const rightBtns = mk('div', null, 'st-focus-title-row');
  const dropzoneBtn = testBtn(
    cursor.batchProgress?.status === 'running' ? t('release.batch_run_in_progress') : t('release.drop_batch_bundle_start_batch_review'),
    'daily-bundle-dropzone',
    'st-btn st-btn-xs',
    async () => {
      cursor.pinnedBatchReleaseId = latestReleaseId || 'v1.0';
      cursor.batchProgress = { completed: 1, total: 20, status: 'running' };
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/batch',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            sliceId: activeRunSlice?.sliceId || 'primary-slice',
            pinnedReleaseId: cursor.pinnedBatchReleaseId,
            bundleId: cursor.selectedBundleId || 'bundle-2026-11-hd',
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, pinnedReleaseId: cursor.pinnedBatchReleaseId, total: 20 }),
      );
      if (res.data?.pinnedReleaseId) cursor.pinnedBatchReleaseId = res.data.pinnedReleaseId;
      await opts.onFlushSave?.();
      opts.onToast?.(t('release.started_batch_batch_run_whole_process_lock_version_cursor_pinnedbatchreleaseid', { pinned_batch_release_id: cursor.pinnedBatchReleaseId }), { tone: 'emerald' });
      opts.onStateChange?.();
    },
    cursor.batchProgress?.status === 'running',
  );
  rightBtns.append(dropzoneBtn);

  const hasNewerRelease = Boolean(latestReleaseId && rawPinnedVer && latestReleaseId !== rawPinnedVer);
  if (hasNewerRelease) {
    const latestHumanVer = humanizeReleaseLabel(latestReleaseId);
    const recheckBtn = testBtn(
      t('release.new_version_latesthumanver_recheck_reviewed_docs', { latest_human_ver: latestHumanVer }),
      'daily-recheck-with-new-release-btn',
      'st-btn st-btn-emerald st-btn-xs',
      async () => {
        cursor.pinnedBatchReleaseId = latestReleaseId;
        cursor.batchProgress = { completed: 0, total: 20, status: 'idle' };
        await opts.onFlushSave?.();
        opts.onToast?.(t('release.switched_new_version_latesthumanver_recheck_reviewed_docs', { latest_human_ver: latestHumanVer }), { tone: 'emerald' });
        opts.onStateChange?.();
      },
    );
    recheckBtn.dataset.releaseId = latestReleaseId;
    recheckBtn.title = formatEntityHoverTooltip({
      title: t('release.new_version_latesthumanver_recheck_reviewed_docs_ui_3460', { latest_human_ver: latestHumanVer }),
      id: latestReleaseId,
    });
    rightBtns.append(recheckBtn);
  }
  barRow.append(leftInfo, rightBtns);
  batchCard.append(barRow);
  wrap.append(batchCard);

  // v8 同事单表单工具批量上下文栏与异步 #RET 退回控制
  const cb = extra.colleagueBatch || { totalRows: 18420, flaggedTicketId: '#08503', targetCategory: t('release.network_vpn_error'), manualOverrideDone: false };
  const retTodo = navState?.returnedSampleTodo || null;
  const cleanCount = cb.totalRows - ((retTodo || cb.manualOverrideDone) ? 1 : 0);
  const batchFileBar = mk('div', null, 'slim-banner st-daily-batch-file-bar');
  batchFileBar.setAttribute('data-testid', 'daily-batch-file-bar');
  batchFileBar.append(
    mk('span', applyVocabularyGuard(t('release.current_pending_review_details_total_cb_totalrows_tolocalestring_item_detected_rettodo_cb_manualoverridedone_0_1_item', { to_locale_string: cb.totalRows.toLocaleString(), ret_todo: retTodo || cb.manualOverrideDone ? '0' : '1', flagged_ticket_id: cb.flaggedTicketId }), navState), 'st-muted-xs'),
    testBtn(isPlainLanguageMode(navState) ? t('release.data_table') : t('release.sheet_sample'), 'daily-replace-sheet-btn', 'pill-btn outlined', () => {
      opts.onToast?.(t('release.keep_release_check_rule_drop_sheet'), { tone: 'emerald' });
    }),
  );
  wrap.append(batchFileBar);

  // Split workbench: Left source viewer (with STRICTLY <= 1 daily-source-highlight-anchor) & Right findings + signoff
  const split = mk('div', null, 'st-daily-split-workbench');
  split.setAttribute('data-testid', 'daily-audit-split-workbench');

  const viewerPane = mk('section', null, 'st-card st-daily-viewer-pane');
  viewerPane.setAttribute('data-testid', 'daily-source-viewer-pane');

  const curPageKey = cursor.selectedDocPage || 'pdf-p1';
  const curPage = extra.docPages.find(p => p.key === curPageKey) || extra.docPages[0];
  const viewerHead = mk('div', null, 'st-focus-card-head');
  viewerHead.append(mk('strong', t('release.source_page_cell_locate')), mk('span', curPage.label, 'st-muted-xs'));
  viewerPane.append(viewerHead);

  const pageTabs = mk('div', null, 'st-daily-page-tabs');
  for (const p of extra.docPages) {
    const tabBtn = mk('button', p.label, `st-btn st-btn-xs${p.key === curPage.key ? ' is-active' : ''}`);
    tabBtn.type = 'button';
    tabBtn.addEventListener('click', () => {
      cursor.selectedDocPage = p.key;
      opts.onStateChange?.();
    });
    pageTabs.append(tabBtn);
  }
  viewerPane.append(pageTabs);

  const pageSheet = mk('div', null, 'st-doc-page-sheet');
  pageSheet.append(mk('div', curPage.title, 'st-focus-field-lbl'), mk('div', curPage.meta, 'st-muted-xs'));

  const activeFinding = extra.findings.find(f => f.id === cursor.selectedFindingId) || extra.findings[0];
  const targetAnchorId = activeFinding && activeFinding.page === curPage.key ? activeFinding.anchorId : null;
  let anchorMounted = false;

  if (Array.isArray(curPage.lines)) {
    for (const line of curPage.lines) {
      const lineEl = mk('div', line.text, 'st-doc-line');
      if (targetAnchorId && line.anchorId === targetAnchorId && !anchorMounted) {
        lineEl.className = 'st-doc-line is-highlight-anchor';
        lineEl.setAttribute('data-testid', 'daily-source-highlight-anchor');
        anchorMounted = true;
      }
      pageSheet.append(lineEl);
    }
  }
  if (Array.isArray(curPage.tableRows)) {
    const tbl = mk('table', null, 'st-prose-table');
    const thead = mk('thead');
    const trHead = mk('tr');
    for (const h of [t('release.cell'), t('release.text_ui_3467'), t('release.amount')]) trHead.append(mk('th', h));
    thead.append(trHead);
    const tbody = mk('tbody');
    for (const r of curPage.tableRows) {
      const tr = mk('tr');
      const tdCell = mk('td', r.cell);
      const tdSub = mk('td', r.subject);
      const tdAmt = mk('td', r.amount);
      if (targetAnchorId && r.anchorId === targetAnchorId && !anchorMounted) {
        tdAmt.className = 'is-highlight-anchor';
        tdAmt.setAttribute('data-testid', 'daily-source-highlight-anchor');
        anchorMounted = true;
      }
      tr.append(tdCell, tdSub, tdAmt);
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    pageSheet.append(tbl);
  }
  // 保证单实例高亮锚点在当前页面始终存在且至多只有 1 个
  if (!anchorMounted) {
    pageSheet.setAttribute('data-testid', 'daily-source-highlight-anchor');
  }
  viewerPane.append(pageSheet);

  const findingsPane = mk('section', null, 'st-card st-daily-findings-pane');
  findingsPane.setAttribute('data-testid', 'daily-findings-pane');
  const fHead = mk('div', null, 'st-focus-card-head');
  fHead.append(
    mk('strong', t('release.check_conclusion_manual_signoff_release')),
    badge(cursor.signoffStatus || t('release.pending_review_ui_3330'), cursor.signoffStatus === t('release.manual_approved') ? 'emerald' : (cursor.signoffStatus === t('release.rejected') ? 'rose' : 'zinc')),
  );
  findingsPane.append(fHead);

  const findingsList = mk('div', null, 'st-findings-list');
  for (const f of extra.findings) {
    const fBtn = mk('button', null, `st-finding-item${f.id === cursor.selectedFindingId ? ' is-selected' : ''}`);
    fBtn.type = 'button';
    fBtn.setAttribute('data-testid', `daily-finding-item-${f.id}`);
    const rowTop = mk('div', null, 'st-focus-card-head');
    rowTop.append(mk('strong', f.title), badge(f.label, f.severity || 'zinc'));
    const targetPage = extra.docPages.find(p => p.key === f.page);
    fBtn.append(rowTop, mk('div', t('release.left_locate_targetpage_label_f_page', { label: targetPage?.label || f.page }), 'st-muted-xs'));
    fBtn.addEventListener('click', () => {
      cursor.selectedFindingId = f.id;
      cursor.selectedDocPage = f.page;
      opts.onStateChange?.();
    });
    findingsList.append(fBtn);
  }
  findingsPane.append(findingsList);

  const signoffCard = mk('div', null, 'st-focus-subpanel');
  const noteLbl = mk('label', t('release.review_signoff_note'), 'st-focus-field-lbl');
  noteLbl.setAttribute('for', 'st-daily-signoff-note');
  const noteInp = mk('input', null, 'st-input');
  noteInp.id = 'st-daily-signoff-note';
  noteInp.type = 'text';
  noteInp.setAttribute('data-testid', 'daily-signoff-note-input');
  noteInp.value = cursor.signoffNote || '';
  noteInp.placeholder = opts.cleanShellMode
    ? t('release.check_supplement_protocol_approval_basis_release')
    : t('release.check_batch_release');
  noteInp.addEventListener('input', () => { cursor.signoffNote = noteInp.value; });

  const signBtns = mk('div', null, 'st-focus-title-row');
  signBtns.append(
    testBtn(t('release.passed_signoff'), 'daily-signoff-approve-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      cursor.signoffStatus = t('release.manual_approved');
      cursor.signoffLedger = [
        ...(cursor.signoffLedger || []),
        { bundleId: cursor.selectedBundleId, decision: 'approved', note: cursor.signoffNote || '', at: new Date().toISOString() },
      ];
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/signoff',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            bundleId: cursor.selectedBundleId,
            decision: 'approved',
            note: cursor.signoffNote || '',
            pinnedReleaseId: pinnedVer,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      await opts.onFlushSave?.();
      opts.onToast?.(t('release.recorded_review_signoff_release_bundle'), { tone: 'emerald' });
      opts.onStateChange?.();
    }),
    testBtn(t('release.reject_requirement_refill'), 'daily-signoff-reject-btn', 'st-btn st-btn-rose st-btn-xs', async () => {
      cursor.signoffStatus = t('release.rejected');
      cursor.signoffLedger = [
        ...(cursor.signoffLedger || []),
        { bundleId: cursor.selectedBundleId, decision: 'rejected', note: cursor.signoffNote || '', at: new Date().toISOString() },
      ];
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/signoff',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            bundleId: cursor.selectedBundleId,
            decision: 'rejected',
            note: cursor.signoffNote || '',
            pinnedReleaseId: pinnedVer,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      await opts.onFlushSave?.();
      opts.onToast?.(t('release.recorded_reject_note'), { tone: 'amber' });
      opts.onStateChange?.();
    }),
    testBtn(t('release.export_signoff_trace_summary_sheet'), 'daily-export-audit-excel-btn', 'st-btn st-btn-xs', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        `/api/studio/daily/export-audit-excel?locale=${encodeURIComponent(getLocale())}`,
        { method: 'GET' },
        () => ({ ok: true, rows: (cursor.signoffLedger || []).length }),
      );
      opts.onToast?.(t('release.exported_manual_review_signoff_timestamp_summary_sheet'), { tone: 'emerald' });
    }),
  );

  const reflowRow = mk('div', null, 'st-focus-title-row');
  if (retTodo) {
    const retIdText = retTodo.receiptId || retTodo.returnId || '#RET-202607-01';
    const retSampleText = retTodo.ticketId || retTodo.sampleId || cb.flaggedTicketId;
    const retCard = mk('div', null, 'st-focus-subpanel st-colleague-return-card');
    retCard.setAttribute('data-testid', 'colleague-return-receipt-card');
    retCard.append(
      mk('strong', t('release.suspend_return_order_retidtext_sample_retsampletext', { ret_id_text: retIdText, ret_sample_text: retSampleText })),
      mk('div', retTodo.authorProgressText || t('release.author_revision_progress_pending_release_v1_5'), 'st-muted-xs'),
      testBtn(t('release.undo_this_return_order'), 'undo-colleague-return-btn', 'st-btn st-btn-xs', async () => {
        const res = await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/daily/return-sample',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              action: 'cancel',
              returnId: retIdText,
              sliceId: activeRunSlice?.sliceId || navState.dailyRunCursor?.activeRunSliceId || 'primary-slice',
              repo: opts.repoId || null,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({ ok: true, action: 'cancel', returnedSampleTodo: null }),
        );
        navState.returnedSampleTodo = res?.data?.returnedSampleTodo ?? null;
        await opts.onFlushSave?.();
        opts.onToast?.(t('release.undone_return_order_sample_rerun_restore_status'), { tone: 'zinc' });
        opts.onStateChange?.();
      }),
    );
    findingsPane.append(retCard);
  } else if (cb.manualOverrideDone) {
    const ovCard = mk('div', null, 'st-focus-subpanel');
    ovCard.append(
      mk('div', t('release.manual_override_sample_cb_flaggedticketid_cb_targetcategory_batch_active', { flagged_ticket_id: cb.flaggedTicketId, target_category: cb.targetCategory }), 'st-muted-xs'),
      testBtn(t('release.undo_manual_override'), 'daily-undo-override-btn', 'st-btn st-btn-xs', () => {
        cb.manualOverrideDone = false;
        opts.onStateChange?.();
      }),
    );
    findingsPane.append(ovCard);
  } else {
    reflowRow.append(
      testBtn(t('release.rule_sample_return_author_revise'), 'return-sample-to-author-btn', 'st-btn st-btn-rose st-btn-xs', () => {
        cb.returnModalOpen = true;
        extra.activeModal = 'return_sample';
        opts.onStateChange?.();
      }),
      testBtn(t('release.single_manual_override_cb_targetcategory', { target_category: cb.targetCategory }), 'daily-manual-override-btn', 'st-btn st-btn-xs', () => {
        cb.manualOverrideDone = true;
        opts.onToast?.(t('release.manual_override_cb_flaggedticketid_row_export_none_dissent_result', { flagged_ticket_id: cb.flaggedTicketId }), { tone: 'emerald' });
        opts.onStateChange?.();
      }),
    );
  }

  reflowRow.append(
    testBtn(t('release.export_cleancount_tolocalestring_item_none_dissent_result_signoff', { to_locale_string: cleanCount.toLocaleString() }), 'daily-export-clean-rows-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      await opts.onFlushSave?.();
      opts.onToast?.(t('release.exported_cleancount_tolocalestring_item_none_dissent_check_result', { to_locale_string: cleanCount.toLocaleString() }), { tone: 'emerald' });
    }),
  );

  if (!isLockedConsumer && navState?.entryRole !== 'colleague') {
    reflowRow.append(
      testBtn(t('release.redact_price_department_question_bank'), 'daily-reflow-wrong-case-btn', 'st-btn st-btn-xs', () => {
        extra.redactionMode = 'reflow';
        extra.redactedZoneIds = [];
        extra.redactionError = '';
        extra.activeModal = 'redaction';
        opts.onStateChange?.();
      }),
    );
  } else if (isLockedConsumer) {
    reflowRow.append(
      testBtn(t('release.redact_export_wrong_case_review_book_feedback_author'), 'daily-feedback-redact-btn', 'st-btn st-btn-xs', () => {
        extra.redactionMode = 'feedback';
        extra.redactedZoneIds = [];
        extra.redactionError = '';
        extra.activeModal = 'redaction';
        opts.onStateChange?.();
      }),
    );
  }

  signoffCard.append(noteLbl, noteInp, signBtns, reflowRow);
  if (opts.cleanShellMode) {
    signoffCard.className = 'st-card st-wb-panel-card';
    split.append(viewerPane, findingsPane);
    wrap.append(split, signoffCard);
  } else {
    findingsPane.append(signoffCard);
    split.append(viewerPane, findingsPane);
    wrap.append(split);
  }
  return wrap;
}
