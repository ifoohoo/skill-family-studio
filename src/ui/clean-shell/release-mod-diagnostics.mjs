// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 受控发布准出批准门禁卡片与 Tier 3 发布署名预检明细及本地模拟发版演练折叠区

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { describeBlindEvalMissingReason } from './release-runtime-llm-helpers.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import { formatWebUsabilityDecisionBadge } from './web-usability-panel.mjs';

export function renderReleaseGateCard({
  mk,
  badge,
  testBtn,
  state,
  gate,
  verifyStageButtonLabel,
  writable,
  onOpenTab,
  onOpenExecutionDrawer = null,
  handlePromoteLive,
}) {
  const {
    promoteBlockedAny,
    promoteBlockedByTest,
    gateMissingReasons,
    gateTruth1Ok,
    gateTruth2Ok,
    gateTruth3Ok,
    gateHasUnreviewedDocs,
    gateDeterministicExempt,
    isReallyDirtyAfterPass,
    needsFirstRunNotice,
  } = gate;

  const l3Card = mk('section', null, 'st-card st-wb-panel-card');
  l3Card.setAttribute('data-testid', 'clean-l3-preflight-card');
  const l3Head = mk('div', null, 'st-focus-card-head');
  l3Head.append(
    mk('strong', t('release.release_check_approve')),
    badge(
      promoteBlockedAny
        ? t('release.release_gate_check_pending_supplement_math_max_1_gatemissingreasons_length_items', { max: Math.max(1, gateMissingReasons.length) })
        : t('release.release_gate_check_passed'),
      promoteBlockedAny ? 'amber' : 'emerald',
      { withDot: true },
    ),
  );
  l3Card.append(l3Head);

  if (promoteBlockedAny) {
    const gateWarn = mk('div', null, 'st-notice-banner is-warn st-gate-blocker-box');
    gateWarn.setAttribute('data-testid', promoteBlockedByTest ? 'release-dirty-test-blocker' : 'release-three-truth-blocker');
    const missCnt = Math.max(1, gateMissingReasons.length);
    const warnTitle = missCnt === 1 && promoteBlockedByTest && gateTruth1Ok
      ? (isReallyDirtyAfterPass
        ? t('release.code_measured_passed_change_forbid_approve_official_release')
        : (needsFirstRunNotice
          ? t('release.not_yet_local_workbench_done_first_measured_verify_forbid_approve_official_release')
          : t('release.measured_failed_items_forbid_approve_official_release')))
      : t('release.misscnt_items_release_items_pending_supplement_done_unlock_release_enable_client_sync', { miss_cnt: missCnt });
    gateWarn.append(mk('div', warnTitle));
    if (gateMissingReasons.length > 0) {
      const missList = mk('ul', null, 'st-gate-missing-list');
      for (const reason of gateMissingReasons) {
        missList.append(mk('li', reason));
      }
      gateWarn.append(missList);
    }
    if (typeof onOpenTab === 'function') {
      const blockerCtaRow = mk('div', null, 'st-graph-controls');
      blockerCtaRow.style.marginTop = '8px';
      if (!gateTruth1Ok && (!gate?.reviewGate?.blocked || !writable)) {
        blockerCtaRow.append(testBtn(
          !writable
            ? t('release.go_stage_proposal_doc')
            : t('release.go_stage_review'),
          'page-primary-release-go-review-btn',
          'st-btn st-btn-xs',
          () => {
            ensureCleanShellState(state).requirements.subView = 'review';
            onOpenTab('requirements');
          },
        ));
      }
      if (!gateTruth2Ok || (!gateTruth3Ok && !gateDeterministicExempt)) {
        blockerCtaRow.append(testBtn(
          verifyStageButtonLabel,
          'page-primary-release-go-tests-btn',
          'st-btn st-btn-xs',
          () => onOpenTab('tests'),
        ));
      }
      if (Number(gate?.gatePendingConfirm || 0) > 0) {
        blockerCtaRow.append(testBtn(
          t('release.go_stage_handle_to_confirm_revise'),
          'page-primary-release-go-pending-confirm-btn',
          'st-btn st-btn-xs',
          () => onOpenTab('dialogue'),
        ));
      }
      if (typeof onOpenExecutionDrawer === 'function') {
        const lockStale = (state?.snap)?.versionLock?.status === 'stale' || Number((state?.snap)?.versionLock?.issueCount || 0) > 0;
        if (lockStale || Number(gate?.aiReceiptDrift || 0) > 0) {
          const vlBtn = testBtn(
            t('requirements.refresh_version_lock_btn'),
            'stage5-refresh-version-lock-btn',
            'st-btn st-btn-xs',
            () => {
              if (!writable) return;
              onOpenExecutionDrawer({ actionId: 'version_lock_refresh' });
            },
            !writable,
          );
          vlBtn.title = t('requirements.refresh_version_lock_tip');
          blockerCtaRow.append(vlBtn);
        }
      }
      gateWarn.append(blockerCtaRow);
    }
    l3Card.append(gateWarn);
  }

  const l3Btns = mk('div', null, 'st-graph-controls');
  const isPromoteDisabled = Boolean(promoteBlockedAny || !writable);
  const promoteLabel = promoteBlockedAny ? t('release.done_todo_unlock_release_approval') : t('release.approve_confirm_enable_current_release');
  const promoteBtn = testBtn(
    isPromoteDisabled ? null : promoteLabel,
    'clean-l3-promote-btn',
    promoteBlockedAny ? 'st-btn st-btn-promote-locked' : 'st-btn st-btn-emerald',
    () => { void handlePromoteLive(); },
    isPromoteDisabled,
  );
  if (isPromoteDisabled) {
    const lockIcon = mk('span', '🔒', 'st-btn-lock-icon');
    lockIcon.setAttribute('aria-hidden', 'true');
    promoteBtn.dataset.locked = '1';
    promoteBtn.append(lockIcon, mk('span', promoteLabel));
  }
  l3Btns.append(promoteBtn);
  l3Card.append(l3Btns);
  return l3Card;
}

export function renderReleaseDiagnosticsFold({
  doc,
  mk,
  badge,
  testBtn,
  relState,
  curRepoName,
  gate,
  selectedRuntimeLlm,
  apiPost,
  onToast,
  remountReleaseIfActive,
}) {
  const {
    gateTruth1Ok,
    gateTotalReviewCount,
    gateApprovedCount,
    gateHasUnreviewedDocs,
    gateUnreviewedCount,
    gateUnresolvedAnns,
    gateChangesReq,
    gateOpenReturns,
    gatePendingConfirm,
    gateTruth2Ok,
    testRunPhrase,
    gatePrivacyOk,
    gateTruth3Ok,
    gateDeterministicExempt,
    gatePureDocsExempt,
    wuReleaseEnabled,
    wuReleaseBlocked,
    wuReleaseStatus,
    ttGate,
    promoteBlockedAny,
    gateMissingReasons,
  } = gate;

  const relFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  relFold.setAttribute('data-testid', 'release-diagnostics-fold');
  relFold.setAttribute('data-preserve-key', 'release-diagnostics-fold');
  relFold.append(mk('summary', t('release.release_preflight_details_local_simulate_release_dry_run')));
  const relFoldBody = mk('div', null, 'st-wb-section-stack st-page-diagnostics-body');
  relFoldBody.append(mk('div', relState.preflight?.summary || t('release.in_progress_check_release_config_privacy_leak_guard_gate'), 'st-muted-xs'));

  const preflightChecklist = mk('div', null, 'st-wb-subcard st-focus-stack');
  preflightChecklist.setAttribute('data-testid', 'release-preflight-checklist');
  preflightChecklist.append(mk('strong', t('release.release_release_gate_verify_details_pack_boundary')));
  const checkItems = [
    {
      label: t('release.x_1_review_signoff_return_order'),
      ok: gateTruth1Ok,
      tone: gateTruth1Ok ? 'emerald' : 'amber',
      statusText: gateTruth1Ok ? t('release.passed') : (gateHasUnreviewedDocs && gateUnresolvedAnns === 0 && gateChangesReq === 0 && gateOpenReturns === 0 ? t('release.pending_review') : t('release.not_met')),
      detail: gateTruth1Ok
        ? (gateTotalReviewCount > 0 ? t('release.reviewed_signoff_gateapprovedcount_gatetotalreviewcount_unresolved_annotation_return_order_0_item', { gate_approved_count: gateApprovedCount, gate_total_review_count: gateTotalReviewCount }) : t('release.none_unresolved_annotation_return_order'))
        : [
            gateHasUnreviewedDocs ? t('release.gateunreviewedcount_docs_doc_pending_review', { gate_unreviewed_count: gateUnreviewedCount }) : '',
            gateUnresolvedAnns > 0 ? t('release.unresolved_annotation_gateunresolvedanns_item', { gate_unresolved_anns: gateUnresolvedAnns }) : '',
            gateChangesReq > 0 ? t('release.changes_requested_gatechangesreq_items', { gate_changes_req: gateChangesReq }) : '',
            gateOpenReturns > 0 ? t('release.open_return_order_gateopenreturns_charts', { gate_open_returns: gateOpenReturns }) : '',
            gatePendingConfirm > 0 ? t('release.to_confirm_revise_gatependingconfirm_items', { gate_pending_confirm: gatePendingConfirm }) : '',
          ].filter(Boolean).join('；'),
    },
    {
      label: t('release.x_2_full_tests_passed_record'),
      ok: gateTruth2Ok,
      tone: gateTruth2Ok ? 'emerald' : 'amber',
      statusText: gateTruth2Ok ? t('release.passed') : t('release.not_met'),
      detail: gateTruth2Ok ? t('release.current_code_fingerprint_full_automated_tests_passed_record') : t('release.done_full_suite_testrunphrase', { test_run_phrase: testRunPhrase }),
    },
    {
      label: t('release.x_3_privacy_leak_guard_whitelist_redact_verify'),
      ok: gatePrivacyOk,
      tone: gatePrivacyOk ? 'emerald' : 'amber',
      statusText: gatePrivacyOk ? t('release.passed') : t('release.not_met'),
      detail: gatePrivacyOk
        ? t('release.signature_whitelist_config_auto_exclude_private_key_credential_sample')
        : t('release.check_release_config_privacy_redact_rule'),
    },
    {
      label: t('release.x_4_blind_eval_result_verify'),
      ok: gateTruth3Ok,
      tone: gateTruth3Ok ? 'emerald' : (gateDeterministicExempt ? 'zinc' : 'amber'),
      statusText: gateTruth3Ok ? t('release.passed') : (gateDeterministicExempt ? t('release.pending_test_cover') : t('release.not_met')),
      detail: gatePureDocsExempt
        ? t('release.doc_project_rule_waiver_blind_eval')
        : (gateDeterministicExempt
          ? (gateTruth2Ok
            ? t('release.script_project_deterministic_automated_tests_cover_model_blind_eval')
            : t('release.script_project_model_blind_eval_full_automated_tests_passed_auto'))
          : (gateTruth3Ok ? t('release.blind_eval_all_hit_fingerprint') : describeBlindEvalMissingReason(selectedRuntimeLlm))),
    },
    ...(wuReleaseEnabled
      ? [{
          label: t('release.x_5_web_usability_blind_eval_gate'),
          ok: !wuReleaseBlocked,
          tone: wuReleaseBlocked ? 'amber' : (wuReleaseStatus?.stageDecision === 'SKIPPED_NOT_EVALUATED' ? 'amber' : 'emerald'),
          statusText: wuReleaseBlocked
            ? t('release.not_met')
            : (wuReleaseStatus?.stageDecision === 'SKIPPED_NOT_EVALUATED' ? t('release.release_ui_2464') : t('release.release')),
          detail: wuReleaseBlocked
            ? ((wuReleaseStatus?.reasons || ttGate?.webUsability?.reasons || []).join('；') || t('release.passed_web_usability_blind_eval_done_disposition'))
            : (wuReleaseStatus?.stageDecision === 'SKIPPED_NOT_EVALUATED'
              ? t('release.passed_env_blocked_skipped_registration_release_skipped_not_evaluated_release')
              : (wuReleaseStatus?.stageDecision === 'NOT_APPLICABLE_STAGE'
                ? t('release.current_release_stage_gate')
                : t('release.web_usability_blind_eval_conclusion_formatwebusabilitydecisionbadge_wureleasestatus_stagedecision_ttgate_webusability_stagedecision_allow_label', { format_web_usability_decision_badge: formatWebUsabilityDecisionBadge(wuReleaseStatus?.stageDecision || ttGate?.webUsability?.stageDecision || 'ALLOW').label }))),
        }]
      : []),
  ];
  for (const item of checkItems) {
    const r = mk('div', null, 'st-focus-card-head st-preflight-row');
    const rLeft = mk('div', null, 'st-focus-stack');
    rLeft.append(mk('strong', item.label, 'st-muted-xs'), mk('span', item.detail, 'st-muted-xs'));
    r.append(rLeft, badge(item.statusText || (item.ok ? t('release.passed') : t('release.not_met')), item.tone || (item.ok ? 'emerald' : 'amber'), { withDot: true }));
    preflightChecklist.append(r);
  }
  const whitelistSummary = Array.isArray(relState.preflight?.includedFiles) && relState.preflight.includedFiles.length > 0
    ? t('release.pack_whitelist_cover_relstate_preflight_includedfiles_length_items_public_file_auto_exclude_env_eval', { length: relState.preflight.includedFiles.length })
    : t('release.pack_whitelist_public_skill_define_source_auto_exclude_env_eval_vault_question_bank_items_credential');
  preflightChecklist.append(mk('div', whitelistSummary, 'st-muted-xs'));
  relFoldBody.append(preflightChecklist);

  const dryRunRow = mk('div', null, 'clean-l3-dry-run-row');
  dryRunRow.append(testBtn(
    relState.dryRunBusy ? t('release.dry_run') : t('release.local_simulate_release_dry_run'),
    'clean-l3-dry-run-btn',
    relState.dryRunBusy ? 'st-btn is-loading' : 'st-btn',
    async () => {
      if (typeof apiPost !== 'function') return;
      relState.dryRunBusy = true;
      remountReleaseIfActive();
      try {
        const res = await apiPost('/api/studio/release/dry-run', { tier: relState.preflight?.tier || 'L1' });
        const { csrfToken: _dropCsrf, nextCsrfToken: _dropNextCsrf, ...cleanDryRun } = (res && typeof res === 'object') ? res : {};
        relState.dryRunResult = cleanDryRun;
        onToast?.(t('release.completed_local_simulate_release_dry_run_remote_write'), { tone: 'emerald' });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'release.simulate_release_dry_run_blocked'), { tone: 'warn' });
      } finally {
        relState.dryRunBusy = false;
        remountReleaseIfActive();
        const scrollDryRunIntoView = () => {
          try {
            const resNode = doc?.querySelector?.('[data-testid="clean-l3-dry-run-result"]');
            resNode?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          } catch {}
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => requestAnimationFrame(scrollDryRunIntoView));
        } else {
          scrollDryRunIntoView();
        }
      }
    },
    relState.dryRunBusy,
  ));
  relFoldBody.append(dryRunRow);
  if (relState.dryRunResult) {
    const dr = relState.dryRunResult;
    const drBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    drBox.setAttribute('data-testid', 'clean-l3-dry-run-result');
    const drHead = mk('div', null, 'st-focus-card-head');
    const drBadgeText = dr.ok === false
      ? t('release.dry_run_blocked_alert')
      : (promoteBlockedAny
        ? t('release.offline_preflight_dry_run_passed_verify_pack_redact_official_release_release_gate_items_constraint')
        : t('release.offline_preflight_dry_run_passed_remote_write'));
    const drBadgeTone = dr.ok === false ? 'amber' : (promoteBlockedAny ? 'indigo' : 'emerald');
    drHead.append(
      mk('strong', t('release.local_simulate_release_dry_run_summary_digest')),
      badge(drBadgeText, drBadgeTone, { withDot: true }),
    );
    const summaryGrid = mk('div', null, 'st-dry-run-summary-grid');
    const unitsArr = Array.isArray(dr.units) ? dr.units : (Array.isArray(dr.releaseUnits) ? dr.releaseUnits : []);
    const unitsCount = unitsArr.length || dr.unitCount || 1;
    const unitNames = formatList(unitsArr
      .map(u => String(u?.name || u?.id || u?.pkgName || '').trim())
      .filter(Boolean)
      .slice(0, 3)
    ) || curRepoName;
    const rawDigest = String(dr.configDigest || dr.planDigest || dr.digest || dr.sha256 || '').trim();
    const digestShort = rawDigest ? `${rawDigest.slice(0, 16)}…` : t('release.curreponame_v_relstate_packversion_1_0_offline_list_check', { cur_repo_name: curRepoName, pack_version: relState.packVersion || '1.0.0' });
    const dryRunFacts = [
      [
        t('release.dry_run_scope_conclusion'),
        dr.ok !== false
          ? (promoteBlockedAny
            ? t('release.pack_redact_config_preflight_passed_official_release_supplement_math_max_1_gatemissingreasons_length_items_release_gate', { max: Math.max(1, gateMissingReasons.length) })
            : t('release.pack_redact_release_release_gate_config_all_passed'))
          : (resolveServerMessage(dr, 'release.blocked_items')),
      ],
      [t('release.remote_side_effect'), dr.remoteSideEffects === false || dr.offlineDryRunOnly !== false ? t('release.remote_write_push_label_release') : t('release.check_remote_settings')],
      [t('release.check_release_unit'), t('release.unitscount_items_managed_release_unit_unitnames', { units_count: unitsCount, unit_names: unitNames })],
      [t('release.whitelist_exclude_boundary'), t('release.public_skill_source_whitelist_exclude_env_eval_vault_private_key_local_cache')],
      [t('release.digest_check_id'), digestShort],
    ];
    for (const [kLbl, vTxt] of dryRunFacts) {
      const kv = mk('div', null, 'st-dry-run-kv');
      kv.append(mk('span', kLbl, 'st-muted-xs'), mk('strong', String(vTxt)));
      summaryGrid.append(kv);
    }
    const rawJsonFold = mk('details', null, 'st-inline-files-fold');
    rawJsonFold.setAttribute('data-testid', 'release-dry-run-raw-json');
    rawJsonFold.append(
      mk('summary', t('release.view_raw_dry_run_json')),
      mk('pre', JSON.stringify(dr, null, 2), 'st-code-block'),
    );
    drBox.append(drHead, summaryGrid, rawJsonFold);
    relFoldBody.append(drBox);
  }
  relFold.append(relFoldBody);
  return relFold;
}
