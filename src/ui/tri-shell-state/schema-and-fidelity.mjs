// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-017
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// 形态与流水线 Schema 常量、字面保真锁定、切片 ID 归一化与首次运行导览真源。

import { t } from '../../i18n.mjs';
export const ARTIFACT_KINDS = Object.freeze([
  'skill_assistant',
  'internal_webapp',
  'process_governance',
  'hybrid_skill_webapp',
]);

export const ARTIFACT_KIND_LABELS = Object.freeze({
  get skill_assistant() { return t('common.single_assistant'); },
  get internal_webapp() { return t('common.internal_webapp'); },
  get process_governance() { return t('common.department_process'); },
  get hybrid_skill_webapp() { return t('common.page_single'); },
});
export const V1_WIZARD_STEPS = Object.freeze([
  { id: 'chat', key: 'chat', num: '①', get label() { return t('common.x_1_sheet_select'); } },
  { id: 'steps', key: 'steps', num: '②', get label() { return t('common.x_2_paused'); } },
  { id: 'decision', key: 'decision', num: '③', get label() { return t('common.x_3_boundary_confirm'); } },
  { id: 'verify', key: 'verify', num: '④', get label() { return t('common.x_4_manual_blind_eval'); } },
  { id: 'activate', key: 'activate', num: '⑤', get label() { return t('common.x_5_enable_share'); } },
]);
export const ALL_COMPLETENESS_DIMENSIONS = Object.freeze([
  'value',
  'ontology',
  'epistemology',
  'methodology',
]);

export const COMPLETENESS_DIMENSION_LABELS = Object.freeze({
  get value() { return t('common.lock_unit'); },
  get ontology() { return t('common.boundary_define'); },
  get epistemology() { return t('common.verify_basis'); },
  get methodology() { return t('common.safe_action_process'); },
});
export const NON_REMOVABLE_PIPELINE_NODES = Object.freeze([
  'sheet_privacy_guard',
  'human_decision_gate',
  'human_truth_blind_eval',
  'redaction_export_guard',
]);

export const DEFAULT_PIPELINE_NODES = Object.freeze([
  Object.freeze({
    id: 'sheet_privacy_guard',
    get name() { return t('common.sheet_select'); },
    get label() { return t('common.sheet_select'); },
    removable: false,
    enabled: true,
    dim: 'methodology',
    dimensions: Object.freeze(['methodology']),
  }),
  Object.freeze({
    id: 'human_decision_gate',
    get name() { return t('common.blind_spot_boundary_confirm_redline_lock'); },
    get label() { return t('common.blind_spot_boundary_confirm_redline_lock'); },
    removable: false,
    enabled: true,
    dim: 'value',
    dimensions: Object.freeze(['value']),
  }),
  Object.freeze({
    id: 'human_truth_blind_eval',
    get name() { return t('common.manual_label_blind_eval_gate'); },
    get label() { return t('common.manual_label_blind_eval_gate'); },
    removable: false,
    enabled: true,
    dim: 'epistemology',
    dimensions: Object.freeze(['epistemology']),
  }),
  Object.freeze({
    id: 'redaction_export_guard',
    get name() { return t('common.sensitive_redact_export'); },
    get label() { return t('common.sensitive_redact_export'); },
    removable: false,
    enabled: true,
    dim: 'ontology',
    dimensions: Object.freeze(['ontology']),
  }),
  Object.freeze({
    id: 'industry_glossary',
    get name() { return t('common.row_baseline_review'); },
    get label() { return t('common.row_baseline_review'); },
    removable: true,
    enabled: true,
    dim: 'ontology',
    dimensions: Object.freeze(['ontology']),
  }),
  Object.freeze({
    id: 'humanize_expression',
    get name() { return t('common.confirm_polish'); },
    get label() { return t('common.confirm_polish'); },
    removable: true,
    enabled: false,
    dim: 'methodology',
    dimensions: Object.freeze(['methodology']),
  }),
  Object.freeze({
    id: 'adversarial_recheck',
    get name() { return t('common.sample_retest'); },
    get label() { return t('common.sample_retest'); },
    removable: true,
    enabled: false,
    dim: 'epistemology',
    dimensions: Object.freeze(['epistemology']),
  }),
]);
export const LEGACY_OVERVIEW_TABS = new Set(['lifecycle', 'review', 'graph', 'runtime', 'guide', 'overview', 'monitor']);
export const LEGACY_WIZARD_TABS = new Set(['wizard', 'guided', 'workbench']);
const VALID_DEV_TABS = new Set(['workbench', 'lifecycle', 'review', 'graph', 'runtime', 'guide']);

export const TRANSIENT_OR_SECRET_SLICE_FIELDS = Object.freeze([
  'sampleText',
  'apiKey',
  'realApiKey',
  'ephemeralToken',
  'csrfToken',
  'submitterToken',
  'adminToken',
  'blindEvalItems',
  'evalPassed',
  'blindTested',
  'latestScore',
  'baselineScore',
  'humanOracleDigest',
  'evaluatedAt',
  'evaluatedCaseCount',
  'evalReceiptDigest',
  'everCompletedNodeIds',
  'verifiedReleaseId',
  'contractVersion',
  'iterationDraft',
]);

export const TRANSIENT_OR_SECRET_ROOT_FIELDS = Object.freeze([
  'apiKey',
  'realApiKey',
  'ephemeralToken',
  'csrfToken',
  'submitterToken',
  'adminToken',
  'batchTimer',
  'dailyRunCursor',
  'returnedSampleTodo',
  'everCompletedNodeIds',
  'verifiedReleaseId',
  'evalPassed',
  'blindTested',
  'latestScore',
  'humanOracleDigest',
  'contractVersion',
  'iterationDraft',
  'blindEvalItems',
]);

function stableHexHash(input) {
  const str = String(input ?? '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 将任意名称归一化为符合 ^[a-z0-9][a-z0-9-]{0,62}$ 的稳定纯 ASCII 切片标识。
 */
export function normalizeSliceId(rawName) {
  const raw = String(rawName ?? '').trim();
  if (!raw) return 'primary-slice';
  const lower = raw.toLowerCase();
  const hasNonAscii = /[^\x20-\x7e]/.test(raw);
  const asciiSlug = lower
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!hasNonAscii && /^[a-z0-9][a-z0-9-]{0,62}$/.test(asciiSlug)) {
    return asciiSlug;
  }

  const suffix = stableHexHash(raw).slice(0, 8);
  const prefix = asciiSlug ? asciiSlug.slice(0, 52).replace(/-+$/g, '') : 'slice';
  const combined = `${prefix || 'slice'}-${suffix}`;
  return combined.slice(0, 63).replace(/-+$/g, '') || `slice-${suffix}`;
}

export function normalizeLegacyDevTab(raw) {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (clean === 'overview') return 'guide';
  if (clean === 'monitor') return 'runtime';
  if (clean === 'wizard' || clean === 'guided') return 'workbench';
  return VALID_DEV_TABS.has(clean) ? clean : 'graph';
}

export function getArtifactKindLabel(kind) {
  return ARTIFACT_KIND_LABELS[kind] || ARTIFACT_KIND_LABELS.skill_assistant;
}

export function getModuleSwitcherLayout(sliceCount) {
  const count = Number(sliceCount) || 0;
  if (count <= 1) return 'single';
  if (count <= 4) return 'flat';
  return 'collapsed';
}

export function extractNumbersAndComparators(text) {
  const matches = String(text ?? '').match(/(?:>=|<=|!=|>|<|=|\d+(?:\.\d+)?%?)/g);
  return matches ? [...new Set(matches)] : [];
}

export function buildLockedEditEntry(fieldKey, text) {
  return {
    fieldKey: String(fieldKey || 'redlines[0]'),
    lockedText: String(text ?? ''),
    lockedNumbersAndComparators: extractNumbersAndComparators(text),
    lockedAt: new Date().toISOString(),
    source: 'user_inline_edit',
  };
}

const NEGATION_TOKENS = Object.freeze([
  t('common.text_ui_5286'),
  t('common.forbid'),
  t('common.forbid_ui_5288'),
  t('common.text_ui_5289'),
  t('common.cannot'),
  t('common.text_ui_5291'),
  t('common.text_ui_5292'),
  t('common.text_ui_5293'),
  t('common.text_ui_5294'),
]);

/**
 * 校验确认后润色文本是否保持了全部数值、金额、比较符与关键否定词字面一致。
 */
export function checkLiteralFidelity(originalText, candidateText) {
  const orig = String(originalText ?? '');
  const cand = String(candidateText ?? '');
  const origTokens = extractNumbersAndComparators(orig);
  const candTokens = extractNumbersAndComparators(cand);

  const missingTokens = origTokens.filter(tok => !candTokens.includes(tok));
  const extraTokens = candTokens.filter(tok => !origTokens.includes(tok));

  const missingNegations = NEGATION_TOKENS.filter(tok => orig.includes(tok) && !cand.includes(tok));
  const ok = missingTokens.length === 0 && extraTokens.length === 0 && missingNegations.length === 0;
  return {
    ok,
    missingTokens,
    extraTokens,
    missingNegations,
  };
}

/**
 * 首次运行全主线 6 站区域与按钮导览（唯一源码真源，由 DOM 契约门禁做锚点双射校验）。
 */
export const FIRST_RUN_ONBOARDING_STEPS = Object.freeze([
  Object.freeze({
    id: 'step_env_and_skeleton',
    stepNum: 1,
    totalSteps: 6,
    targetTab: null,
    get title() { return t('common.workbench_confirm_env_ready'); },
    get layoutSummary() { return t('common.workbench_left_rail_project_engine_topbar_advance_current_stage_workspace_stage_dialogue_enter_stage_right_collab_dialogue_rail'); },
    get actionTip() { return t('common.confirm_left_project_engine_local_agent_new_project_import_dir_switch_workspace'); },
    get missingEnvActionTip() { return t('common.current_not_yet_local_agent_engine_install_missing_component_preview_whitelist_target_dir_confirm_auto'); },
    get optionalExtActionTip() { return t('common.local_agent_dialogue_config_project_topbar_profile_badge_switch_project_config_dir_tool_init'); },
    primarySelector: '[data-testid="env-pill-btn"]',
    highlightSelectors: Object.freeze([
      '[data-testid="env-pill-btn"]',
    ]),
    zoneSelectors: Object.freeze([
      '[data-testid="agent-sidebar"]',
      '[data-testid="studio-module-tabs"]',
      '[data-testid="clean-shell-host"]',
      '[data-testid="topbar-health-btn"]',
    ]),
  }),
  Object.freeze({
    id: 'step_dialogue',
    stepNum: 2,
    totalSteps: 6,
    targetTab: 'dialogue',
    get title() { return t('common.concept_dialogue_lock_unit'); },
    get layoutSummary() { return t('common.agent_dialogue_doc_requirement_session_rail_project_file_expand_collapse_dir_tree'); },
    get actionTip() { return t('common.input_target_doc_requirement_trial_run_readonly_preview_direction_write_draft_enter_proposal_design'); },
    get configuredActionTip() { return t('common.input_target_passed_reference_project_file_proposal_doc_start_per_doc_review_enter_proposal_design'); },
    primarySelector: '[data-testid="clean-acp-composer-input"]',
    highlightSelectors: Object.freeze([
      '[data-testid="clean-acp-composer-input"]',
      '[data-testid="page-primary-go-requirements-btn"]',
      '[data-testid="page-primary-focus-clarify-btn"]',
    ]),
  }),
  Object.freeze({
    id: 'step_design',
    stepNum: 3,
    totalSteps: 6,
    targetTab: 'requirements',
    get title() { return t('common.proposal_design_requirement_item_per_doc_review_link'); },
    get layoutSummary() { return t('common.canvas_column_charts_view_requirement_list_per_doc_doc_review_progress_artifact_graph_list_body_signoff_switch'); },
    get actionTip() { return t('common.add_requirement_per_doc_doc_review_per_doc_annotation_signoff_artifact_graph_view_doc_global_dependency'); },
    get emptyStateActionTip() { return t('common.current_not_yet_requirement_item_highlight_doc_requirement_doc_full_requirement_add_requirement_entry'); },
    primarySelector: '[data-testid="module-tab-graph"]',
    highlightSelectors: Object.freeze([
      '[data-testid="req-create-open-btn"]',
      '[data-testid="req-ledger-table"]',
      '[data-testid="module-tab-graph"]',
    ]),
  }),
  Object.freeze({
    id: 'step_orchestration',
    stepNum: 4,
    totalSteps: 6,
    targetTab: 'orchestration',
    get title() { return t('common.develop_task_trace_develop_advance_session_collab'); },
    get layoutSummary() { return t('common.switch_task_session_topology_run_log_lock_troubleshoot_topology_view_left_column_spec_task'); },
    get actionTip() { return t('common.proposal_confirm_check_spec_task_agent_sessions_independent_review_progress_run_log_lock_troubleshoot'); },
    primarySelector: '[data-testid="orch-subview-topology"]',
    highlightSelectors: Object.freeze([
      '[data-testid="orch-subview-topology"]',
      '[data-testid="orch-subview-runtime"]',
    ]),
  }),
  Object.freeze({
    id: 'step_tests',
    stepNum: 5,
    totalSteps: 6,
    targetTab: 'tests',
    get title() { return t('common.tests_verify_measured_acceptance'); },
    get layoutSummary() { return t('common.toolbar_tests_execute_view_case_blind_eval_list_collapse_run_measured_record_receipt'); },
    get actionTip() { return t('common.daily_change_run_smoke_verify_release_run_full_tests_minimal_sample_trial_run_isolated_sandbox_output'); },
    primarySelector: '[data-testid="tests-run-smoke-btn"]',
    highlightSelectors: Object.freeze([
      '[data-testid="tests-run-smoke-btn"]',
      '[data-testid="tests-run-full-btn"]',
      '[data-testid="tests-run-sample-trial-btn"]',
      '[data-testid="real-repo-e2e-specs-card"]',
      '[data-testid="tests-diagnostics-fold"]',
    ]),
  }),
  Object.freeze({
    id: 'step_release_and_rail',
    stepNum: 6,
    totalSteps: 6,
    targetTab: 'release',
    get title() { return t('common.trial_release_deliver_topbar_process_health'); },
    get layoutSummary() { return t('common.release_status_online_dual_track_feedback_reclaim_offline_pack_official_release_gate_process_health_rework_reminder'); },
    get actionTip() { return t('common.measured_all_passed_approve_release_pack_colleague_trial_guide_next_topbar_process_health_expand'); },
    primarySelector: '[data-testid="clean-collab-rail"]',
    highlightSelectors: Object.freeze([
      '[data-testid="clean-dual-track-card"]',
      '[data-testid="clean-skillpack-card"]',
      '[data-testid="clean-collab-rail"]',
    ]),
  }),
]);
export function normalizeOnboardingState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { completed: false, dismissed: false, currentStepId: null };
  }
  const stepId = typeof raw.currentStepId === 'string' && FIRST_RUN_ONBOARDING_STEPS.some(s => s.id === raw.currentStepId)
    ? raw.currentStepId
    : null;
  return {
    completed: Boolean(raw.completed),
    dismissed: Boolean(raw.dismissed),
    currentStepId: stepId,
  };
}
