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
// 日常运行台各类安全确认弹窗（涂黑脱敏、版本回退、分享包导入导出、会议终审导入与样本退回）

import { t, formatList } from '../../i18n.mjs';
import {
  callV1ApiWithFallback,
  evaluateRollbackSafety,
} from '../tri-shell-state.mjs';
import {
  DEFAULT_REDACTION_ZONES,
  createDom,
  getDefaultFetch,
} from './state.mjs';

export function renderDailyModals(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const nodes = [];
  const makeModalBackdrop = testId => {
    const bd = mk('div', null, 'st-modal-backdrop');
    if (testId) bd.setAttribute('data-testid', testId);
    bd.addEventListener('click', ev => {
      if (ev.target === bd) {
        extra.activeModal = 'none';
        opts.onStateChange?.();
      }
    });
    return bd;
  };

  if (extra.activeModal === 'redaction') {
    const activeWizardSlice = navState.wizardBySlice?.[navState.activeWizardSliceId];
    const dirtyWizardSlice = activeWizardSlice?.draftDirty
      ? activeWizardSlice
      : Object.values(navState.wizardBySlice || {}).find(s => Boolean(s?.draftDirty));
    const backdrop = makeModalBackdrop('redaction-preview-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', extra.redactionMode === 'feedback' ? t('release.export_wrong_case_review_book_redact_sensitive_price') : t('release.department_question_bank_redact_sensitive_price_items_privacy'), 'st-focus-h3'),
      mk('p', t('release.auto_file_row_manual_redact_1_places_price_save'), 'st-muted-xs'),
    );
    if (dirtyWizardSlice?.draftDirty) {
      modal.append(
        mk('div', t('release.hint_rule_wizard_dirtywizardslice_displayname_unsaved_draft_this_redact_save_single_record_never_cover_wizard', { display_name: dirtyWizardSlice.displayName }), 'st-notice-banner is-warn'),
      );
    }

    const canvas = mk('div', null, 'st-focus-subpanel st-redaction-canvas');
    canvas.setAttribute('data-testid', 'redaction-canvas');
    canvas.append(
      mk('div', t('release.bundle_inv_2026_1189_expense_charts_auto_redact')),
      mk('div', t('release.file_3101_1234_row_622200_0098')),
    );
    for (const z of DEFAULT_REDACTION_ZONES) {
      const isBlacked = extra.redactedZoneIds.includes(z.id);
      const zRow = mk('div', null, 'st-focus-title-row');
      zRow.append(mk('span', `${z.label}：`));
      const zBtn = mk('button', isBlacked ? t('release.z_placeholder_restore', { placeholder: z.placeholder }) : t('release.z_secretsample_redact', { secret_sample: z.secretSample }), `st-redaction-zone${isBlacked ? ' is-blacked' : ''}`);
      zBtn.type = 'button';
      zBtn.dataset.redactionZone = z.id;
      zBtn.addEventListener('click', () => {
        if (isBlacked) extra.redactedZoneIds = extra.redactedZoneIds.filter(id => id !== z.id);
        else extra.redactedZoneIds = [...extra.redactedZoneIds, z.id];
        extra.redactionError = '';
        opts.onStateChange?.();
      });
      zRow.append(zBtn);
      canvas.append(zRow);
    }
    modal.append(canvas);

    const statusTxt = extra.redactionError
      || (extra.redactedZoneIds.length > 0
        ? t('release.add_extra_redactedzoneids_length_places_manual_redact_confirm_commit', { length: extra.redactedZoneIds.length })
        : t('release.current_add_0_places_manual_redact_1_places_save'));
    modal.append(mk('div', statusTxt, `st-notice-banner ${extra.redactionError ? 'is-danger' : 'is-info'}`));

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', t('common.action.cancel'), 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });

    const saveBtn = testBtn(t('release.confirm_redact_save'), 'redaction-confirm-save-btn', 'st-btn st-btn-primary', async () => {
      if (extra.redactedZoneIds.length < 1) {
        extra.redactionError = t('release.intercept_reminder_manual_redact_1_places_price_internal_commit_save');
        opts.onStateChange?.();
        return;
      }
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/redact-reflow',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            mode: extra.redactionMode,
            bundleId: navState.dailyRunCursor?.selectedBundleId,
            findingId: navState.dailyRunCursor?.selectedFindingId,
            redactedZones: extra.redactedZoneIds,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, mode: extra.redactionMode }),
      );
      extra.activeModal = 'none';
      opts.onToast?.(
        extra.redactionMode === 'feedback'
          ? t('release.completed_extra_redactedzoneids_length_places_redact_export_wrong_case_review_book', { length: extra.redactedZoneIds.length })
          : t('release.completed_extra_redactedzoneids_length_places_price_redact_single_local_department_question_bank', { length: extra.redactedZoneIds.length }),
        { tone: 'emerald' },
      );
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, saveBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'rollback') {
    const w = extra.webapp;
    const runSliceId = navState.dailyRunCursor?.activeRunSliceId || 'slice-3-booking';
    const safety = evaluateRollbackSafety({
      slicesById: navState.wizardBySlice,
      targetSliceId: runSliceId,
      targetContractVersion: 1,
      incrementalRecordCount: w.incrementalExported ? 0 : w.incrementalCount,
    });

    const backdrop = makeModalBackdrop('rollback-incremental-guard-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      badge(t('release.data_downstream_dependency_protect'), safety.blockedByDownstream ? 'rose' : 'amber'),
      mk('h3', t('release.v1_0_pre_check'), 'st-focus-h3'),
    );

    if (safety.blockedByDownstream) {
      const names = formatList(safety.incompatibleDownstreams.map(d => navState.wizardBySlice?.[d.sliceId]?.displayName || d.sliceId));
      modal.append(
        mk('div', t('release.downstream_dependency_intercept_names_explicit_dependency_current_new_version_field_baseline_requirement_contract_version_v1', { names: names }), 'st-notice-banner is-danger'),
      );
      const fixCompatBtn = mk('button', t('release.downstream_field_dependency_sync_v1_0'), 'st-btn st-btn-xs');
      fixCompatBtn.type = 'button';
      fixCompatBtn.setAttribute('data-testid', 'rollback-fix-compat-btn');
      fixCompatBtn.addEventListener('click', () => {
        for (const item of safety.incompatibleDownstreams) {
          const s = navState.wizardBySlice?.[item.sliceId];
          if (s?.requiredUpstreamContracts) {
            s.requiredUpstreamContracts[runSliceId] = 1;
          }
        }
        opts.onToast?.(t('release.synced_downstream_module_new_version_field_dependency'), { tone: 'emerald' });
        opts.onStateChange?.();
      });
      modal.append(fixCompatBtn);
    } else {
      modal.append(mk('div', t('release.downstream_related_module_dependency_check_passed'), 'st-notice-banner is-info'));
    }

    modal.append(
      mk(
        'p',
        w.incrementalCount > 0 && !w.incrementalExported
          ? t('release.new_version_enable_add_w_incrementalcount_item_registration_record_new_version_field_return_legacy_ui_none', { incremental_count: w.incrementalCount })
          : t('release.all_record_exported_file_safe_return_v1_0'),
        'st-muted-xs',
      ),
    );

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', t('release.cancel_return'), 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });

    const rollbackActionBtn = testBtn(
      safety.blockedByDownstream
        ? t('release.downstream_dependency')
        : (w.incrementalCount > 0 && !w.incrementalExported ? t('release.export_add_record_safe_return_v1_0') : t('release.confirm_safe_return_v1_0')),
      'rollback-export-incremental-btn',
      'st-btn st-btn-primary',
      async () => {
        if (safety.blockedByDownstream) return;
        await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/releases/rollback',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId: runSliceId,
              targetVersion: 'v1.0',
              slicesById: navState.wizardBySlice,
              exportIncrementalFirst: true,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({ ok: true, rolledBackTo: 'v1.0' }),
        );
        w.incrementalExported = true;
        w.currentVersion = 'v1.0';
        w.contractVersion = 1;
        if (navState.wizardBySlice?.[runSliceId]) {
          navState.wizardBySlice[runSliceId].verifiedReleaseId = 'v1.0';
          navState.wizardBySlice[runSliceId].contractVersion = 1;
        }
        navState.dailyRunCursor.pinnedBatchReleaseId = 'v1.0';
        extra.activeModal = 'none';
        await opts.onFlushSave?.();
        opts.onToast?.(t('release.exported_w_incrementalcount_item_add_record_file_run_version_safe_return_v1_0', { incremental_count: w.incrementalCount }), { tone: 'emerald' });
        opts.onStateChange?.();
      },
      safety.blockedByDownstream,
    );
    actions.append(cancelBtn, rollbackActionBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'export_skillpack') {
    const backdrop = makeModalBackdrop('export-skillpack-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(mk('h3', t('release.export_clean_skillpack_skillpack'), 'st-focus-h3'));
    const cleanBadge = badge(t('release.passed_auto_exclude_tests_bundle_local_question_bank_account_data'), 'emerald');
    cleanBadge.setAttribute('data-testid', 'skillpack-private-excluded-badge');
    modal.append(cleanBadge);

    const optList = mk('div', null, 'st-sheet-list');
    const lockRow = mk('label', null, 'st-sheet-row');
    const lockCb = mk('input');
    lockCb.type = 'checkbox';
    lockCb.checked = Boolean(extra.skillpackOptions.lockRules);
    lockCb.setAttribute('data-testid', 'skillpack-lock-rules-checkbox');
    lockCb.addEventListener('change', () => { extra.skillpackOptions.lockRules = Boolean(lockCb.checked); });
    lockRow.append(lockCb, mk('span', t('release.lock_rule_forbid_change_department_readonly_lock')));

    const netRow = mk('label', null, 'st-sheet-row');
    const netCb = mk('input');
    netCb.type = 'checkbox';
    netCb.checked = Boolean(extra.skillpackOptions.includeIntranet);
    netCb.setAttribute('data-testid', 'skillpack-include-intranet-checkbox');
    netCb.addEventListener('change', () => { extra.skillpackOptions.includeIntranet = Boolean(netCb.checked); });
    netRow.append(netCb, mk('span', t('release.department_intranet_model_connection_config_plaintext_key')));
    optList.append(lockRow, netRow);
    modal.append(optList);

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', t('common.action.cancel'), 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const confirmBtn = mk('button', t('release.confirm_generate_skillpack'), 'st-btn st-btn-primary');
    confirmBtn.type = 'button';
    confirmBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/skillpack/export',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            lockRules: extra.skillpackOptions.lockRules,
            includeIntranetPreset: extra.skillpackOptions.includeIntranet,
            runtimeLlm: opts.state?._cleanShell?.release?.runtimeLlm || extra.skillpackOptions?.runtimeLlm || 'none',
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      extra.activeModal = 'none';
      opts.onToast?.(t('release.generated_skillpack'), { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, confirmBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'import_skillpack') {
    const backdrop = makeModalBackdrop('skillpack-upgrade-diff-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', t('release.same_name_workpack_upgrade_v1_0_v1_1_0'), 'st-focus-h3'),
      mk('p', t('release.verified_all_file_verify_none_path_independent_business_data_pack_history_ledger_lossless_keep_smooth_link'), 'st-muted-xs'),
      mk('div', opts.cleanShellMode
        ? t('release.upgrade_diff_summary_rule_field_contract_verify_passed_history_ledger_keep_all_record_smooth_link')
        : t('release.upgrade_diff_summary_add_overseas_travel_exchange_rate_review_redline_registration_ledger_keep_all_field_auto_blank_extend'), 'st-focus-subpanel'),
    );
    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', t('common.action.cancel'), 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const okBtn = mk('button', t('release.confirm_graceful_upgrade'), 'st-btn st-btn-primary');
    okBtn.type = 'button';
    okBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/skillpack/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, version: 'v1.1.0' }),
      );
      extra.activeModal = 'none';
      opts.onToast?.(t('release.lossless_upgrade_v1_1_0_history_ledger_full_keep'), { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, okBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'meeting_import') {
    const backdrop = makeModalBackdrop(null);
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', t('release.import_offline_review_meeting_package'), 'st-focus-h3'),
      mk('p', t('release.meeting_page_locked_confirm_meeting_final_draft_lossless_update_four_piece_suite_unfinalized_draft_policy_file_keep_unchanged'), 'st-muted-xs'),
    );
    const btnList = mk('div', null, 'st-modal-kind-list');
    const tryUnfinalized = mk('button', t('release.tests_drop_meeting_draft_unfinalized_verify_protect'), 'st-btn st-btn-rose');
    tryUnfinalized.type = 'button';
    tryUnfinalized.addEventListener('click', () => {
      extra.activeModal = 'none';
      opts.onToast?.(t('release.rejected_meeting_draft_unfinalized_process_round_1_draft_policy_file_keep_change'), { tone: 'error' });
      opts.onStateChange?.();
    });
    const tryFinal = mk('button', t('release.import_meeting_final_draft_lossless_advance_round_2_revision_draft'), 'st-btn st-btn-primary');
    tryFinal.type = 'button';
    tryFinal.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/process/import-meeting',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ isFinal: true, csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, revision: 2 }),
      );
      for (const g of extra.processGaps) g.resolved = true;
      extra.activeModal = 'none';
      opts.onToast?.(t('release.verified_meeting_final_draft_all_to_confirm_confirmed_four_piece_suite_update_round_2_revision_draft'), { tone: 'emerald' });
      opts.onStateChange?.();
    });
    btnList.append(tryUnfinalized, tryFinal);
    const actions = mk('div', null, 'st-modal-actions');
    const closeBtn = mk('button', t('common.action.close'), 'st-btn');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    actions.append(closeBtn);
    modal.append(btnList, actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'return_sample') {
    const cb = extra.colleagueBatch || { flaggedTicketId: '#08503', targetCategory: t('release.network_vpn_error') };
    const backdrop = makeModalBackdrop('return-sample-confirm-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', t('release.sample_cb_flaggedticketid_return_author_revise', { flagged_ticket_id: cb.flaggedTicketId }), 'st-focus-h3'),
      mk('p', t('release.commit_current_check_page_continue_handle_none_dissent_details_author_isolated_workbench_sample_regression_case'), 'st-muted-xs'),
    );
    const catInp = mk('input', null, 'st-input');
    catInp.type = 'text';
    catInp.setAttribute('data-testid', 'return-sample-target-category-input');
    catInp.value = cb.targetCategory || t('release.network_vpn_error');
    catInp.addEventListener('input', () => { cb.targetCategory = catInp.value; });
    modal.append(mk('label', t('release.expected_advice_direction'), 'st-focus-field-lbl'), catInp);

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', t('common.action.cancel'), 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const confirmBtn = testBtn(t('release.commit_return_order_current_check_page'), 'return-sample-confirm-btn', 'st-btn st-btn-primary', async () => {
      const sliceId = navState.dailyRunCursor?.activeRunSliceId || navState.activeWizardSliceId || 'primary-slice';
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/return-sample',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            action: 'submit',
            returnId: '#RET-202607-01',
            sampleId: cb.flaggedTicketId,
            targetCat: cb.targetCategory,
            targetCategory: cb.targetCategory,
            summary: cb.targetCategory ? t('release.advice_cb_targetcategory', { target_category: cb.targetCategory }) : t('release.colleague_mark_misjudge_return_re_review'),
            sliceId,
            repo: opts.repoId || null,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({
          ok: true,
          action: 'submit',
          returnedSampleTodo: {
            returnId: '#RET-202607-01',
            receiptId: '#RET-202607-01',
            sampleId: cb.flaggedTicketId,
            ticketId: cb.flaggedTicketId,
            targetCat: cb.targetCategory,
            targetCategory: cb.targetCategory,
            authorProgressText: t('release.author_revision_progress_pending_release_v1_5'),
            createdAt: new Date().toISOString(),
          },
        }),
      );
      const rawTodo = res?.data?.returnedSampleTodo || {};
      const receiptId = rawTodo.receiptId || rawTodo.returnId || res?.data?.receiptId || '#RET-202607-01';
      navState.returnedSampleTodo = {
        ...rawTodo,
        returnId: rawTodo.returnId || receiptId,
        receiptId,
        sampleId: rawTodo.sampleId || cb.flaggedTicketId,
        ticketId: rawTodo.ticketId || rawTodo.sampleId || cb.flaggedTicketId,
        targetCat: rawTodo.targetCat || cb.targetCategory,
        targetCategory: rawTodo.targetCategory || rawTodo.targetCat || cb.targetCategory,
        authorProgressText: rawTodo.authorProgressText || t('release.author_revision_progress_pending_release_v1_5'),
        createdAt: rawTodo.createdAt || new Date().toISOString(),
      };
      extra.activeModal = 'none';
      await opts.onFlushSave?.();
      opts.onToast?.(t('release.submitted_return_order_receiptid_none_dissent_result_18_419_item', { receipt_id: receiptId }), { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, confirmBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  }
  return nodes;
}
