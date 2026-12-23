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
// Clean Shell 统一状态树、澄清维度元数据、CLI 宿主池与基础格式化工具

import { t } from '../../i18n.mjs';
export function ensureCleanShellState(state) {
  if (!state._cleanShell) {
    state._cleanShell = {
      dialogue: {
        treeByRepo: {},
        treeLoadingByRepo: {},
        treeFilter: '',
        selectedPathByRepo: {},
        selectedFile: null,
        previewDismissedByRepo: {},
        previewAutoSelectedByRepo: {},
        previewByKey: {},
        previewLoadingKey: null,
        previewCollapsed: true,
        previewManualOpen: false,
        toolsExpanded: false,
        readinessExpanded: false,
        activeToolDrawer: null,
        handoffByRepo: {},
        handoffLoadingByRepo: {},
        sessionHydratedByRepo: {},
        sessionHydratingByRepo: {},
        activeSessionByRepo: {},
        userClearedDraftByRepo: {},
        hydrateReqSeq: 0,
        streamingBySessionId: {},
        execProfileByRepo: {},
        lastStreamActivityAt: 0,
        clarifyDraftByRepo: {},
        clarifyEditsByRepo: {},
        clarifyErrorByRepo: {},
        clarifyBusyByRepo: {},
        distillBusy: false,
        distillTitle: '',
        sheetPreviewByPath: {},
        envRecheckBusy: false,
        credFormOpen: null,
        credProfileId: '',
        credBaseUrl: '',
        credModel: '',
        credLabel: '',
        credBindBusy: false,
        credBindError: null,
        credBindSuccess: null,
        credProbeBusy: false,
        credProbeMessage: null,
        redactionModal: null,
        blindEval: {
          casesByRepo: {},
          digestByRepo: {},
          loadingByRepo: {},
          sampleInput: '',
          title: '',
          verdict: 'block',
          isNumericRule: false,
          busy: false,
          error: null,
          lastRunByRepo: {},
        },
        thresholdModal: null,
        sheetGuard: {
          selectedPath: '',
          inspectRes: null,
          scanRes: null,
          surrogateRes: null,
          selectedSheets: [],
          loading: false,
          error: null,
        },
        turnsByRepo: {},
        composerText: '',
        streamingActive: false,
        activeRunId: null,
        activeSessionId: null,
        eventSource: null,
        mentionsOpen: false,
        mentionsItems: [],
        turnRenderers: new Map(),
      },
      requirements: {
        subView: 'ledger',
        dataByRepo: {},
        loadingByRepo: {},
        filterQuery: '',
        statusFilter: 'all',
        createFormOpen: false,
        draftForm: {
          title: '',
          quote: '',
          context: '',
          outcome: '',
          pendingQuestions: '',
          category: 'business',
          status: '',
          customId: '',
        },
        dedupResult: null,
        dedupLoading: false,
        createError: null,
        createReadOnlyHandoff: null,
        createSaving: false,
        editingDispositionId: null,
        dispositionValue: 'retained',
        dispositionStatus: '',
        dispositionReason: '',
        dispositionMergeTarget: '',
        dispositionSaving: false,
        highlightedReqId: null,
        expandedQuotes: new Set(),
        downstreamCreateOpen: false,
        downstreamForm: {
          type: 'feature',
          customId: '',
          title: '',
          status: 'active',
          summary: '',
          content: '',
          acceptanceCriteria: '',
          parentReqId: '',
          parentReqIds: [],
          featureId: '',
          decisionId: '',
          decisionIds: [],
          scenarioId: '',
          scenarioIds: [],
          designId: '',
          specIds: [],
          autoLinkDesign: false,
        },
        downstreamPreview: null,
        downstreamBusy: false,
        downstreamError: null,
        decomposeOpenReqId: null,
        decomposeDraftByReqId: {},
        decomposeBusyByReqId: {},
        statusSavingByReqId: {},
        statusValueByReqId: {},
      },
      tests: {
        statusByRepo: {},
        loadingByRepo: {},
        statusByKey: {},
        loadingByKey: {},
        needsStatusRefresh: false,
        activeJobId: null,
        runningMode: null,
        runningTestFile: null,
        consoleLogs: [],
        rawLogOpen: false,
        runStatus: 'idle',
        exitCode: null,
        durationMs: null,
        singleRunResults: {},
        sampleTrialOpen: false,
        trialRunning: false,
        trialError: null,
        stbOpen: false,
        eventSource: null,
      },
      orchestration: {
        subView: 'topology',
      },
      graph: {
        initBusy: false,
      },
      release: {
        preflight: null,
        preflightLoaded: false,
        returnSamplesByRepo: {},
        dryRunResult: null,
        dryRunBusy: false,
        lockRules: true,
        skillpackBusy: false,
        syncBusy: false,
        skillpackByRepo: {},
        selectedTrackByRepo: {},
        draftStartedSliceByRepo: {},
        draftBusy: false,
        draftError: null,
        draftEvalByRepo: {},
        lcByRepo: {},
        lcLoadingByRepo: {},
        feedbackImportOpen: false,
        feedbackReturnId: '',
        feedbackSampleId: '',
        feedbackTargetCat: '',
        feedbackReason: '',
        feedbackBusy: false,
      },
      webUsability: {
        statusByKey: {},
        loadingByKey: {},
        runningByKey: {},
        ackByRepo: {},
        prepareCmdAckDigestByRepo: {},
        disposeDraftByKey: {},
        skipDraftByKey: {},
        errorByRepo: {},
      },
    };
  }
  const cs = state._cleanShell;
  cs.webUsability ??= {
    statusByKey: {},
    loadingByKey: {},
    runningByKey: {},
    ackByRepo: {},
    prepareCmdAckDigestByRepo: {},
    disposeDraftByKey: {},
    skipDraftByKey: {},
    errorByRepo: {},
  };
  cs.dialogue.sessionHydratedByRepo ??= {};
  cs.dialogue.sessionHydratingByRepo ??= {};
  cs.dialogue.activeSessionByRepo ??= {};
  cs.dialogue.userClearedDraftByRepo ??= {};
  cs.dialogue.hydrateReqSeq = Number(cs.dialogue.hydrateReqSeq) || 0;
  cs.dialogue.streamingBySessionId ??= {};
  cs.dialogue.execProfileByRepo ??= {};
  cs.dialogue.lastStreamActivityAt = Number(cs.dialogue.lastStreamActivityAt) || 0;
  cs.dialogue.clarifyDraftByRepo ??= {};
  cs.dialogue.clarifyEditsByRepo ??= {};
  cs.dialogue.clarifyErrorByRepo ??= {};
  cs.dialogue.clarifyBusyByRepo ??= {};
  cs.dialogue.sheetPreviewByPath ??= {};
  cs.dialogue.previewDismissedByRepo ??= {};
  cs.dialogue.previewAutoSelectedByRepo ??= {};
  cs.dialogue.previewManualOpen ??= false;
  cs.dialogue.toolsExpanded ??= false;
  cs.dialogue.readinessExpanded ??= false;
  cs.dialogue.treePrefixGroupOpenByRepo ??= {};
  if (!('selectedFile' in cs.dialogue)) cs.dialogue.selectedFile = null;
  if (!(cs.requirements.expandedQuotes instanceof Set)) {
    cs.requirements.expandedQuotes = new Set(Array.isArray(cs.requirements.expandedQuotes) ? cs.requirements.expandedQuotes : []);
  }
  cs.dialogue.blindEval ??= {
    casesByRepo: {},
    digestByRepo: {},
    loadingByRepo: {},
    sampleInput: '',
    title: '',
    verdict: 'block',
    isNumericRule: false,
    busy: false,
    error: null,
    lastRunByRepo: {},
  };
  cs.tests.statusByKey ??= {};
  cs.tests.loadingByKey ??= {};
  cs.tests.e2eFilterQuery ??= '';
  cs.tests.rawLogOpen ??= false;
  cs.graph ??= { initBusy: false };
  cs.release.skillpackByRepo ??= {};
  cs.release.selectedTrackByRepo ??= {};
  cs.release.draftStartedSliceByRepo ??= {};
  cs.release.draftEvalByRepo ??= {};
  cs.release.lcByRepo ??= {};
  cs.release.lcLoadingByRepo ??= {};
  return cs;
}

export function getReleaseSkillpackState(relState, repoId, { defaultPackId = '', defaultVersion = '1.0.0' } = {}) {
  const target = relState && typeof relState === 'object' ? relState : {};
  target.skillpackByRepo ??= {};
  const key = String(repoId || '__primary__');
  if (!target.skillpackByRepo[key]) {
    target.skillpackByRepo[key] = {
      packId: defaultPackId,
      packVersion: defaultVersion,
      packVersionUserEdited: false,
      skillpackResult: null,
      syncResult: null,
    };
  }
  const entry = target.skillpackByRepo[key];
  if (!entry.packId && defaultPackId) {
    entry.packId = defaultPackId;
  }
  if (!entry.packVersionUserEdited && (!entry.packVersion || entry.packVersion === '1.0.0') && defaultVersion) {
    entry.packVersion = defaultVersion;
  }
  return entry;
}

const COMMON_META_I18N_KEYS = Object.freeze({
  clarify_c1_title: 'common.tool_locate_scope',
  clarify_c1_desc: 'common.input_output',
  clarify_c2_title: 'common.reference_basis',
  clarify_c2_desc: 'common.policy_file_sample_manual_confirm_place',
  clarify_c3_title: 'common.done_standard',
  clarify_c3_desc: 'common.scope',
  clarify_c4_title: 'common.action_step_redline',
  clarify_c4_desc: 'common.handle_step_disposition_wrong_case_intercept_acceptance',
  clarify_eng_c1_title: 'common.project_target_scenario',
  clarify_eng_c1_desc: 'common.engineering_problem_entry_input_output',
  clarify_eng_c2_title: 'common.architecture_constraint_data',
  clarify_eng_c2_desc: 'common.code_boundary_api_contract_constraint_basis',
  clarify_eng_c3_title: 'common.deliver_scope_target',
  clarify_eng_c3_desc: 'common.current_feature_scope_role_explicit_boundary',
  clarify_eng_c4_title: 'common.acceptance_criteria_gate',
  clarify_eng_c4_desc: 'common.acceptance_condition_anomaly_boundary_automated_verify',
  cli_antigravity_hint: 'common.install_antigravity_command_row_tool_agy_done_login',
  cli_claude_hint: 'common.install_claude_code_command_row_tool_execute_claude_login_done_login',
  cli_codex_hint: 'common.install_codex_command_row_tool_execute_codex_login_done_login',
  cli_kimi_hint: 'common.install_kimi_code_command_row_tool_done_terminal_login',
  cli_dsh_hint: 'common.install_deepseek_dsh_command_row_tool_config_local_credential',
  cli_dsh_short: 'common.deepseek_assistant',
});

function defineClarifyDimMeta(id, legacyId, titleKey, descKey) {
  return {
    id,
    legacyId,
    get title() { return t(titleKey); },
    get desc() { return t(descKey); },
  };
}

export const CLARIFY_DIM_META = Object.freeze([
  defineClarifyDimMeta('C1', 'D1', 'common.tool_locate_scope', 'common.input_output'),
  defineClarifyDimMeta('C2', 'D2', 'common.reference_basis', 'common.policy_file_sample_manual_confirm_place'),
  defineClarifyDimMeta('C3', 'D3', 'common.done_standard', 'common.scope'),
  defineClarifyDimMeta('C4', 'D4', 'common.action_step_redline', 'common.handle_step_disposition_wrong_case_intercept_acceptance'),
]);

export const CLARIFY_DIM_META_ENGINEERING = Object.freeze([
  defineClarifyDimMeta('C1', 'D1', 'common.project_target_scenario', 'common.engineering_problem_entry_input_output'),
  defineClarifyDimMeta('C2', 'D2', 'common.architecture_constraint_data', 'common.code_boundary_api_contract_constraint_basis'),
  defineClarifyDimMeta('C3', 'D3', 'common.deliver_scope_target', 'common.current_feature_scope_role_explicit_boundary'),
  defineClarifyDimMeta('C4', 'D4', 'common.acceptance_criteria_gate', 'common.acceptance_condition_anomaly_boundary_automated_verify'),
]);

export function getClarifyDimMetaForProfile(profileContext = null) {
  if (profileContext && profileContext.hasSkillFamilyPack === false) {
    return CLARIFY_DIM_META_ENGINEERING;
  }
  return CLARIFY_DIM_META;
}

export function readClarifyDimensionEntry(dimsObj, meta) {
  if (!dimsObj || typeof dimsObj !== 'object') return null;
  return dimsObj[meta.id] || dimsObj[meta.legacyId] || null;
}

export function normalizeClarifyDimKey(rawId) {
  const s = String(rawId || '').trim().toUpperCase();
  if (s === 'D1' || s === 'C1') return 'C1';
  if (s === 'D2' || s === 'C2') return 'C2';
  if (s === 'D3' || s === 'C3') return 'C3';
  if (s === 'D4' || s === 'C4') return 'C4';
  return null;
}

function defineCliPoolEntry(id, short, installHintKey, shortKey = null) {
  return {
    id,
    get short() { return shortKey ? t(shortKey) : short; },
    get installHint() { return t(installHintKey); },
  };
}

export const SUPPORTED_CLI_POOL = Object.freeze([
  defineCliPoolEntry('antigravity', 'Antigravity', 'common.install_antigravity_command_row_tool_agy_done_login'),
  defineCliPoolEntry('claude-code', 'Claude Code', 'common.install_claude_code_command_row_tool_execute_claude_login_done_login'),
  defineCliPoolEntry('codex', 'Codex', 'common.install_codex_command_row_tool_execute_codex_login_done_login'),
  defineCliPoolEntry('kimi-code', 'Kimi Code', 'common.install_kimi_code_command_row_tool_done_terminal_login'),
  defineCliPoolEntry('deepseek-harness', 'DeepSeek Harness', 'common.install_deepseek_dsh_command_row_tool_config_local_credential', 'common.deepseek_assistant'),
]);

export function formatStudioHostLabel(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return t('common.auto_select');
  if (clean.includes('antigravity') || clean === 'agy') return 'Antigravity';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return t('common.deepseek_assistant');
  return String(hostId);
}

export function extractNumbersAndComparators(text) {
  const matches = String(text || '').match(/(?:>=|<=|>|<|≥|≤|不超过|不少于|大于|小于|至少|至多)?\s*\d+(?:\.\d+)?%?/g) || [];
  return [...new Set(matches.map(m => m.replace(/\s+/g, '')).filter(Boolean))];
}

export function normalizeCleanSliceId(raw = '') {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'primary-slice';
}

export function extractErrorCodeAndStatus(err) {
  const status = Number(err?.status ?? err?.statusCode ?? err?.payload?.statusCode ?? 0) || 0;
  const code = String(err?.code || err?.payload?.code || '');
  return { status, code };
}

export function formatHumanDurationMs(rawMs) {
  const ms = Number(rawMs);
  if (!Number.isFinite(ms) || ms <= 0) return t('common.x_0_1_second_extra');
  if (ms < 1000) return t('common.math_max_1_math_round_ms', { max: Math.max(1, Math.round(ms)) });
  return t('common.ms_1000_tofixed_1_second_extra', { seconds: (ms / 1000).toFixed(1) });
}

export function summarizeShortCriterionTitle(rawText, maxLen = 36) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return t('common.row_acceptance');
  const firstClause = clean.split(/[。；;\n]/)[0].trim() || clean;
  if (firstClause.length <= maxLen) return firstClause;
  return `${firstClause.slice(0, maxLen)}…`;
}
