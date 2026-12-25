// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t } from '../../i18n.mjs';

export const DRAWER_ACTION_META = [
  { id: 'artifact_validate', get label() { return t('requirements.graph_validate_artifact_graph_validate'); }, get idePrompt() { return t('requirements.current_repo_dir_run_npx_artifact_graph_validate_root_items_graph'); } },
  { id: 'version_lock_refresh', get label() { return t('requirements.refresh_traceability_version_lock_version_lock_refresh'); }, get idePrompt() { return t('requirements.current_repo_dir_run_npx_artifact_graph_version_lock_refresh_all_root_npx'); } },
  { id: 'semantic_triage', get label() { return t('requirements.change_triage_semantic_triage'); }, get idePrompt() { return t('requirements.current_repo_run_npx_artifact_graph_triage_root_polish_auto_lock_sync_downstream'); } },
  { id: 'sft_validate_plan', get label() { return t('requirements.test_proposal_receipt_verify_sft_test_plan_sft_runs'); }, get idePrompt() { return t('requirements.drawer_prompt_sft_validate'); } },
  { id: 'sop_reverse_preview', get label() { return t('requirements.sop_draft_reverse_preview_sop_reverse'); }, get idePrompt() { return t('requirements.user_story_sop_reverse_mjs_current_dialogue_draft_reverse_spec_requirement_user_story'); } },
  { id: 'dsh_headless_trial', get label() { return t('requirements.none_isolated_minimal_sample_trial_deepseek_harness'); }, get idePrompt() { return t('requirements.isolated_skill_family_execution_driver_execute_minimal_sample_trial_check_sessiontracebundle_summary'); } },
  { id: 'foundation_core_check', get label() { return t('requirements.foundation_managed_file_lock_verify_corecheck'); }, get idePrompt() { return t('requirements.current_repo_foundation_managed_file_lock_items_done'); } },
  { id: 'project_synth', get label() { return t('requirements.engineering_config_projen_synth'); }, get idePrompt() { return t('requirements.current_repo_check_projenrc_js_config_execute_synth_sync_file'); } },
  { id: 'foundation_relock', get label() { return t('requirements.managed_file_summary_lock_runrelock'); }, get idePrompt() { return t('requirements.current_repo_check_managed_file_change_refresh_skill_family_managed_file_lock_json'); } },
  { id: 'deps_install_controlled', get label() { return t('requirements.controlled_install_pnpm_npm_install_human_confirm'); }, get idePrompt() { return t('requirements.current_repo_check_package_json_lock_file_done_controlled_install'); }, requiresSecondaryHitl: true },
  { id: 'public_package_build', get label() { return t('requirements.scripts_build'); }, get idePrompt() { return t('requirements.current_repo_verify_scripts_build_pass'); } },
  { id: 'docs_site_check', get label() { return t('requirements.doc_items_readonly_check_isolated_dir_preview'); }, get idePrompt() { return t('requirements.skill_family_docs_check_site_doc_validate'); } },
  { id: 'docs_site_refresh_lock', get label() { return t('requirements.refresh_doc_coverage_lock_human_confirm'); }, get idePrompt() { return t('requirements.done_doc_body_check_refresh_doc_coverage_lock'); }, requiresSecondaryHitl: true },
  { id: 'skill_family_audit', get label() { return t('requirements.independent_spec_audit_skill_family_audit'); }, get idePrompt() { return t('requirements.items_check_skill_family_audit_spec_items'); } },
];

export const ALLOWED_DRAWER_ACTION_IDS = Object.freeze(DRAWER_ACTION_META.map(a => a.id));

export function findDrawerIdePrompt(actionId) {
  return DRAWER_ACTION_META.find(a => a.id === actionId)?.idePrompt || '';
}

export function createExecDrawerRefreshCoordinator({ maxCompleted = 64 } = {}) {
  const limit = Number.isInteger(maxCompleted) && maxCompleted > 0 ? maxCompleted : 64;
  let refreshEpoch = 0;
  const inFlightRefreshByRunId = new Map();
  const refreshedRunIds = new Set();

  function resetForRepoSwitch() {
    refreshEpoch += 1;
    inFlightRefreshByRunId.clear();
    refreshedRunIds.clear();
  }

  function addCompleted(runId) {
    if (refreshedRunIds.has(runId)) {
      refreshedRunIds.delete(runId);
    }
    refreshedRunIds.add(runId);
    if (refreshedRunIds.size > limit) {
      const oldestKey = refreshedRunIds.values().next().value;
      if (oldestKey !== undefined) refreshedRunIds.delete(oldestKey);
    }
  }

  function triggerRefresh(runId, refreshFn) {
    if (typeof runId !== 'string' || !runId.trim()) {
      if (typeof refreshFn !== 'function') return Promise.resolve();
      try {
        return Promise.resolve(refreshFn());
      } catch (err) {
        return Promise.reject(err);
      }
    }
    if (refreshedRunIds.has(runId)) {
      return Promise.resolve({ skipped: true, reason: 'already_refreshed' });
    }
    if (inFlightRefreshByRunId.has(runId)) {
      return inFlightRefreshByRunId.get(runId);
    }
    const capturedEpoch = refreshEpoch;
    let p;
    p = Promise.resolve()
      .then(() => (typeof refreshFn === 'function' ? refreshFn() : undefined))
      .then(result => {
        if (capturedEpoch === refreshEpoch) {
          addCompleted(runId);
        }
        return result;
      })
      .finally(() => {
        if (capturedEpoch === refreshEpoch && inFlightRefreshByRunId.get(runId) === p) {
          inFlightRefreshByRunId.delete(runId);
        }
      });
    inFlightRefreshByRunId.set(runId, p);
    return p;
  }

  function getInFlight(runId) {
    return typeof runId === 'string' && runId.trim()
      ? (inFlightRefreshByRunId.get(runId) || null)
      : null;
  }

  function getState() {
    return {
      refreshEpoch,
      inFlightCount: inFlightRefreshByRunId.size,
      refreshedCount: refreshedRunIds.size,
      hasRefreshed: id => refreshedRunIds.has(id),
    };
  }

  return {
    resetForRepoSwitch,
    addCompleted,
    triggerRefresh,
    getInFlight,
    getState,
  };
}

export function buildValidateSummarySection(mk, state) {
  const rawValidationSummary = state.execActionId === 'artifact_validate' && state.execValidationSummary
    && typeof state.execValidationSummary === 'object'
    ? state.execValidationSummary
    : null;
  const validateBlocking = Array.isArray(rawValidationSummary?.blockingIssues) ? rawValidationSummary.blockingIssues : [];
  const validateWarnings = Array.isArray(rawValidationSummary?.warningGroups) ? rawValidationSummary.warningGroups : [];
  const validateParseError = rawValidationSummary?.parseError ? String(rawValidationSummary.parseError) : '';
  const validateStderrText = rawValidationSummary?.stderrText ? String(rawValidationSummary.stderrText) : '';
  const hasValidateSummary = Boolean(rawValidationSummary && (
    Array.isArray(rawValidationSummary.blockingIssues)
    || Array.isArray(rawValidationSummary.warningGroups)
    || validateParseError
    || validateStderrText
    || Number.isFinite(rawValidationSummary.blockingCount)
    || Number.isFinite(rawValidationSummary.warningCount)
  ));
  const useRawLogFold = Boolean(
    hasValidateSummary
    && !validateParseError
    && rawValidationSummary?.rawTruncated !== true
    && Array.isArray(rawValidationSummary?.blockingIssues)
    && Array.isArray(rawValidationSummary?.warningGroups),
  );
  if (!hasValidateSummary) return { summaryBlock: null, useRawLogFold };

  const summaryBlock = mk('div', null, 'st-wb-subcard');
  summaryBlock.setAttribute('data-testid', 'exec-validate-summary');
  summaryBlock.append(mk('div', t('requirements.structured_validate_result'), 'st-muted-xs'));
  const blockingLines = [];
  for (const issue of validateBlocking) {
    const code = String(issue?.code || 'UNKNOWN');
    const loc = `${issue?.path || 'artifact-graph validate'}:${issue?.line || 1}`;
    const msg = String(issue?.message || '');
    blockingLines.push(`[ERROR] ${code} ${loc} ${msg}`.trim());
  }
  if (validateParseError && !blockingLines.some(line => line.includes(validateParseError))) {
    blockingLines.push(`[ERROR] ARTIFACT_VALIDATE_PARSE_ERROR artifact-graph validate:1 ${validateParseError}`);
  }
  if (validateStderrText && !blockingLines.some(line => line.includes(validateStderrText))) {
    blockingLines.push(`[ERROR] ARTIFACT_VALIDATE_STDERR stderr:1 ${validateStderrText}`);
  }
  if (blockingLines.length > 0) {
    const blockingList = mk('div', null, 'st-wb-field');
    blockingList.setAttribute('data-testid', 'exec-validate-blocking-list');
    blockingList.setAttribute('role', 'alert');
    blockingList.append(mk('div', t('requirements.blocking_error_blockinglines_length_items_default_all_expand', { length: blockingLines.length }), 'st-muted-xs'));
    for (const line of blockingLines) {
      blockingList.append(mk('div', line, 'st-muted-xs st-tabular'));
    }
    summaryBlock.append(blockingList);
  }
  if (validateWarnings.length > 0) {
    const warningFold = mk('details', null, 'st-page-diagnostics-fold');
    warningFold.setAttribute('data-testid', 'exec-validate-warnings-fold');
    const warningTotal = validateWarnings.reduce((sum, group) => sum + (Number(group?.count) || 0), 0)
      || (Number(rawValidationSummary.warningCount) || 0);
    warningFold.append(mk('summary', t('requirements.blocking_warning_total_warningtotal_items_validatewarnings_length_default', { warning_total: warningTotal, length: validateWarnings.length })));
    const warningBody = mk('div', null, 'st-page-diagnostics-body');
    for (const group of validateWarnings) {
      const code = String(group?.code || 'UNKNOWN');
      const count = Number(group?.count) || 0;
      const samples = Array.isArray(group?.samples) ? group.samples : [];
      warningBody.append(mk('div', `${code} ×${count}`, 'st-muted-xs st-tabular'));
      for (const sample of samples) {
        warningBody.append(mk('div', `  ${sample}`, 'st-muted-xs'));
      }
    }
    warningFold.append(warningBody);
    summaryBlock.append(warningFold);
  }
  return { summaryBlock, useRawLogFold };
}
