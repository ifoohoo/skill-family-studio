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
// 测试轨道查询解析、测试脚本中文命名与测试台账汇总模型派生

import { t } from '../../i18n.mjs';
import { normalizeRealTestSuite } from '../overview-ui.mjs';
import {
  ensureCleanShellState,
  formatHumanDurationMs,
  normalizeCleanSliceId,
} from './state-and-tree.mjs';

export function resolveActiveTestStatusQuery(state, curRepoId, lp = null, { useReleaseSelectedTrack = false } = {}) {
  const cleanState = ensureCleanShellState(state);
  const relState = cleanState.release || {};
  const effLp = lp || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const ptr = state?.currentRelease?.pointer || state?.currentRelease?.currentRelease || state?.currentRelease || null;
  const ptrSlices = ptr?.slices || state?.currentRelease?.slices || {};
  const sliceKeys = Object.keys(ptrSlices || {});
  const draftFromWizard = Object.values(state?.navState?.wizardBySlice || {}).find(s => s?.iterationDraft?.status === 'draft');
  const activeDraftSliceId = relState.draftStartedSliceByRepo?.[curRepoId]
    || draftFromWizard?.sliceId
    || (effLp?.activeTrack === 'draft' ? effLp?.activeSliceId : null)
    || null;
  const hasActiveDraft = Boolean(effLp?.activeTrack === 'draft' || activeDraftSliceId);
  const defaultSliceId = activeDraftSliceId
    || effLp?.activeSliceId
    || sliceKeys[0]
    || normalizeCleanSliceId(curRepoId);
  const selectedTrack = useReleaseSelectedTrack
    ? (relState.selectedTrackByRepo?.[curRepoId] || (hasActiveDraft ? 'draft' : 'release'))
    : (hasActiveDraft ? 'draft' : null);
  const querySliceId = selectedTrack === 'draft' ? defaultSliceId : null;
  const statusKey = `${curRepoId}::${selectedTrack || 'release'}::${querySliceId || ''}`;
  const statusUrl = `/api/studio/tests/status?repo=${encodeURIComponent(curRepoId)}${selectedTrack ? `&track=${encodeURIComponent(selectedTrack)}` : ''}${querySliceId ? `&sliceId=${encodeURIComponent(querySliceId)}` : ''}`;
  return { selectedTrack, querySliceId, defaultSliceId, hasActiveDraft, statusKey, statusUrl };
}

export function humanizeTestScriptTitle(filePath, fallbackTitle = '') {
  const base = String(filePath || '').split('/').pop() || '';
  const stem = base
    .replace(/\.test\.(?:mjs|js|ts|py)$/i, '')
    .replace(/\.(?:mjs|js|ts|py)$/i, '');
  const knownMap = [
    [/check-project/i, t('tests.project_doc_health_verify')],
    [/check-layout/i, t('tests.page_verify')],
    [/check-stale|stale-limits/i, t('tests.text_ui_3277')],
    [/coverage/i, t('tests.doc_coverage_version_lock_verify')],
    [/editorial/i, t('tests.edit_spec_verify')],
    [/render-site|site-render|doc-render/i, t('tests.doc_verify')],
    [/search-index|search/i, t('tests.search_verify')],
    [/mermaid|diagram|svg/i, t('tests.architecture_diagram_verify')],
    [/adapter|plugin|manifest/i, t('tests.list_sync_verify')],
    [/smoke/i, t('tests.smoke_verify')],
    [/security|privacy|redact/i, t('tests.privacy_redact_security_boundary_verify')],
    [/link|anchor|route/i, t('tests.verify_ui_3286')],
    [/theme|dark|visual|css|style/i, t('tests.verify_ui_3287')],
    [/nav|sidebar|toc|menu/i, t('tests.nav_dir_verify')],
    [/asset|media|image|lightbox/i, t('tests.verify_ui_3289')],
    [/markdown|md|parse/i, t('tests.markdown_parse_verify')],
    [/build|pack|dist|release/i, t('tests.publish_verify')],
    [/e2e|journey/i, t('tests.user_path_regression_verify')],
    [/cli/i, t('tests.command_row_entry_verify')],
    [/config/i, t('tests.config_parse_contract_validate')],
    [/math/i, t('tests.module_verify')],
    [/rule/i, t('tests.rule_validate')],
  ];
  if (fallbackTitle && /[\u4e00-\u9fff]/.test(fallbackTitle)) return fallbackTitle;
  for (const [re, cn] of knownMap) {
    if (re.test(stem)) return cn;
  }
  return fallbackTitle || (stem ? t('tests.stem_automated_verify', { stem: stem }) : t('tests.automated_verify_script'));
}

export function formatDisambiguatedTestScriptDisplay(tf, allTestFiles = [], fallbackTitle = '') {
  const filePath = String(tf?.path || tf?.name || '').trim();
  const norm = filePath.replace(/\\/g, '/');
  const parts = norm.split('/').filter(Boolean);
  const baseName = parts[parts.length - 1] || norm;
  const dupCount = (Array.isArray(allTestFiles) ? allTestFiles : []).filter(item => {
    const p = String(item?.path || item?.name || '').replace(/\\/g, '/');
    return (p.split('/').pop() || p) === baseName;
  }).length;
  const dirSegs = parts.slice(0, -1).filter(s => s !== 'tests' && s !== 'test' && s !== '__tests__');
  const modulePrefix = dirSegs.length > 0 ? dirSegs.slice(-2).join('/') : (parts.length > 1 ? parts.slice(0, -1).join('/') : '');
  const cnTitle = humanizeTestScriptTitle(filePath, fallbackTitle);
  const isPython = tf?.runtimeKind === 'python' || /\.py$/i.test(baseName);
  if (dupCount > 1 && modulePrefix) {
    return {
      primaryTitle: `${modulePrefix} / ${baseName}`,
      secondaryMeta: tf?.suiteGroup || modulePrefix,
      showBaseNameMeta: false,
    };
  }
  if (isPython && modulePrefix) {
    return {
      primaryTitle: `${modulePrefix} / ${baseName}`,
      secondaryMeta: tf?.suiteGroup || modulePrefix,
      showBaseNameMeta: false,
    };
  }
  return {
    primaryTitle: cnTitle,
    secondaryMeta: tf?.suiteGroup || tf?.moduleArea || (cnTitle !== baseName ? baseName : ''),
    showBaseNameMeta: cnTitle !== baseName,
  };
}

const RUNTIME_RECEIPT_REASON_KEYS = Object.freeze({
  passed_none: 'tests.status.runtime_receipt_passed',
  passed_files: 'tests.status.runtime_receipt_passed_files',
  passed_duration: 'tests.status.runtime_receipt_passed_duration',
  passed_files_duration: 'tests.status.runtime_receipt_passed_files_duration',
  failed_none: 'tests.status.runtime_receipt_failed',
  failed_files: 'tests.status.runtime_receipt_failed_files',
  failed_duration: 'tests.status.runtime_receipt_failed_duration',
  failed_files_duration: 'tests.status.runtime_receipt_failed_files_duration',
});

function formatRuntimeReceiptReason({ passed, testFilesCount, durationMs }) {
  const prefix = passed ? 'passed' : 'failed';
  const hasFiles = testFilesCount > 0;
  const hasDuration = Boolean(durationMs);
  const bucket = hasFiles && hasDuration ? 'files_duration' : hasFiles ? 'files' : hasDuration ? 'duration' : 'none';
  return t(RUNTIME_RECEIPT_REASON_KEYS[`${prefix}_${bucket}`], {
    files: testFilesCount,
    duration: hasDuration ? formatHumanDurationMs(durationMs) : '',
  });
}

const TESTS_METRICS_KEYS = Object.freeze({
  local_pass: 'tests.status.metrics_local_pass',
  local_pass_spec: 'tests.status.metrics_local_pass_spec',
  historical_pass: 'tests.status.metrics_historical_pass',
  historical_pass_spec: 'tests.status.metrics_historical_pass_spec',
  fallback_pass_scripts_done: 'tests.status.metrics_fallback_pass_scripts_done',
  fallback_pass_scripts_spec: 'tests.status.metrics_fallback_pass_scripts_spec',
  remote_verified: 'tests.status.metrics_remote_verified',
  remote_verified_spec: 'tests.status.metrics_remote_verified_spec',
  remote_receipt: 'tests.status.metrics_remote_receipt',
  remote_receipt_spec: 'tests.status.metrics_remote_receipt_spec',
  remote_receipt_stale: 'tests.status.metrics_remote_receipt_stale',
  remote_receipt_stale_spec: 'tests.status.metrics_remote_receipt_stale_spec',
  discovered_python: 'tests.status.metrics_discovered_python',
  discovered_python_spec: 'tests.status.metrics_discovered_python_spec',
  pending_first_run: 'tests.status.metrics_pending_first_run',
  pending_first_run_spec: 'tests.status.metrics_pending_first_run_spec',
  unconfigured: 'tests.status.metrics_unconfigured',
  unconfigured_spec: 'tests.status.metrics_unconfigured_spec',
});

function buildTestsMetricsSentence({
  normalizedSuite,
  hasLocalPass,
  runtimeFallbackReceipt,
  isPythonOnlySuite,
  remoteReceipt,
  testFiles,
  specCoverageClause,
}) {
  if (normalizedSuite.summary.executedTotal > 0) {
    const key = hasLocalPass
      ? (specCoverageClause ? TESTS_METRICS_KEYS.local_pass_spec : TESTS_METRICS_KEYS.local_pass)
      : (specCoverageClause ? TESTS_METRICS_KEYS.historical_pass_spec : TESTS_METRICS_KEYS.historical_pass);
    return t(key, {
      passed: normalizedSuite.summary.passedCount,
      total: normalizedSuite.summary.executedTotal,
      clause: specCoverageClause,
    });
  }
  if (runtimeFallbackReceipt && runtimeFallbackReceipt.status) {
    const total = Math.max(testFiles.length, 1);
    const passed = runtimeFallbackReceipt.status === 'passed' ? total : 0;
    return specCoverageClause
      ? t(TESTS_METRICS_KEYS.fallback_pass_scripts_spec, { passed, total, clause: specCoverageClause })
      : t(TESTS_METRICS_KEYS.fallback_pass_scripts_done, { passed, total });
  }
  if (isPythonOnlySuite) {
    if (remoteReceipt?.verifiedIndirect) {
      const key = specCoverageClause ? TESTS_METRICS_KEYS.remote_verified_spec : TESTS_METRICS_KEYS.remote_verified;
      return t(key, { passed: remoteReceipt.passed, count: testFiles.length, clause: specCoverageClause });
    }
    if (remoteReceipt) {
      const isRemotePassedUnverified = remoteReceipt.status === 'passed'
        && Number(remoteReceipt.failed || 0) === 0
        && remoteReceipt.verifiedIndirect !== true;
      if (isRemotePassedUnverified) {
        if (specCoverageClause) {
          return t('tests.status.metrics_remote_pending_spec', {
            passed: remoteReceipt.passed ?? 0,
            matched: remoteReceipt.matchedPythonCount ?? 0,
            total: testFiles.length,
            clause: specCoverageClause,
          });
        }
        return t('tests.status.metrics_remote_pending', {
          passed: remoteReceipt.passed ?? 0,
          matched: remoteReceipt.matchedPythonCount ?? 0,
          total: testFiles.length,
        });
      }
      const hasStale = Boolean(remoteReceipt.staleReason);
      const key = hasStale
        ? (specCoverageClause ? TESTS_METRICS_KEYS.remote_receipt_stale_spec : TESTS_METRICS_KEYS.remote_receipt_stale)
        : (specCoverageClause ? TESTS_METRICS_KEYS.remote_receipt_spec : TESTS_METRICS_KEYS.remote_receipt);
      return t(key, {
        passed: remoteReceipt.passed ?? 0,
        failed: remoteReceipt.failed ?? 0,
        matched: remoteReceipt.matchedPythonCount ?? 0,
        total: testFiles.length,
        stale_reason: remoteReceipt.staleReason || '',
        clause: specCoverageClause,
      });
    }
    const key = specCoverageClause ? TESTS_METRICS_KEYS.discovered_python_spec : TESTS_METRICS_KEYS.discovered_python;
    return t(key, { count: testFiles.length, clause: specCoverageClause });
  }
  const key = testFiles.length > 0
    ? (specCoverageClause ? TESTS_METRICS_KEYS.pending_first_run_spec : TESTS_METRICS_KEYS.pending_first_run)
    : (specCoverageClause ? TESTS_METRICS_KEYS.unconfigured_spec : TESTS_METRICS_KEYS.unconfigured);
  return t(key, { count: testFiles.length, clause: specCoverageClause });
}

export function deriveTestsStatusModel({
  tsState,
  statusPayload,
  snap,
  curRepoId,
  statusQueryTrack,
}) {
  const activeSnap = snap && snap.repoId === curRepoId ? snap : null;
  const suiteSnap = (activeSnap?.testSuite && (
    activeSnap.testSuite.available
    || activeSnap.testSuite.e2eSpecs?.length
    || activeSnap.testSuite.planCriteria?.length
    || activeSnap.testSuite.runItems?.length
    || activeSnap.testSuite.testFiles?.length
  ))
    ? activeSnap
    : (statusPayload?.testSuite
      ? { testSuite: statusPayload.testSuite, nodes: activeSnap?.nodes || [], edges: activeSnap?.edges || [] }
      : activeSnap);
  const normalizedSuite = normalizeRealTestSuite(suiteSnap);
  const baseTestFiles = (Array.isArray(statusPayload?.testSuite?.testFiles) && statusPayload.testSuite.testFiles.length > 0)
    ? statusPayload.testSuite.testFiles
    : ((Array.isArray(statusPayload?.scripts) && statusPayload.scripts.length > 0)
      ? statusPayload.scripts
      : (normalizedSuite.testFiles.length > 0
        ? normalizedSuite.testFiles
        : (Array.isArray(statusPayload?.discoveredTestFilesDetailed) ? statusPayload.discoveredTestFilesDetailed : [])));
  const testFiles = baseTestFiles;
  const pythonFilesCount = testFiles.filter(f => f?.runtimeKind === 'python' || /\.py$/i.test(String(f?.path || f || ''))).length;
  const isPythonOnlySuite = testFiles.length > 0 && pythonFilesCount === testFiles.length;
  const remoteReceipt = statusPayload?.remoteReceipt || null;

  const latestReceiptStatus = statusPayload?.latestReceipt?.status || statusPayload?.lastRun?.status || null;
  const hasLocalPass = Boolean(statusPayload?.hasValidPassReceipt);
  const isSingleModeOnly = Boolean(statusPayload?.latestReceipt && statusPayload.latestReceipt.mode === 'single' && !hasLocalPass && !statusPayload?.lastPassedReceipt);
  const sftOverall = String(normalizedSuite.summary?.overallStatus || '');
  const sftSuiteCleanPass = Boolean(
    !isSingleModeOnly
    && normalizedSuite.summary.passedCount > 0
    && normalizedSuite.summary.failedCount === 0
    && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(sftOverall),
  );
  const hasLocalSuiteReceipt = Boolean(
    hasLocalPass
    || statusPayload?.lastPassedReceipt
    || (statusPayload?.latestReceipt && statusPayload.latestReceipt.mode !== 'single'),
  );
  const isDirtyAfterSuitePass = Boolean(statusPayload?.dirtySinceLastPass) && hasLocalSuiteReceipt;
  const lastFailed = latestReceiptStatus === 'failed' || normalizedSuite.summary.failedCount > 0 || tsState.runStatus === 'failed';
  const hasPassed = latestReceiptStatus === 'passed' || tsState.runStatus === 'passed';
  const isFullSuiteValidPass = Boolean(
    hasLocalPass
    && !statusPayload?.dirtySinceLastPass
    && !lastFailed,
  );
  const hasHistoricalSftPassOnly = Boolean(
    sftSuiteCleanPass
    && !hasLocalPass
    && !isDirtyAfterSuitePass
    && !lastFailed,
  );
  const isSmokeEmptyExplicit = Boolean(
    statusPayload?.hasSmokeScript !== true
    && normalizedSuite.summary.smokeCaseCount === 0
    && (normalizedSuite.summary.executedTotal > 0 || normalizedSuite.summary.e2eCaseCount > 0),
  );
  const isSmokeAvailable = !isSmokeEmptyExplicit;
  const hasVisualSignoffStale = Boolean(
    statusPayload?.threeTrackSummary?.eligible
    && statusPayload?.threeTrackSummary?.track1?.visualStale,
  );
  const hasRemotePassed = Boolean(isPythonOnlySuite && remoteReceipt && remoteReceipt.status === 'passed' && Number(remoteReceipt.failed || 0) === 0);
  const hasRemoteFailed = Boolean(isPythonOnlySuite && remoteReceipt && (remoteReceipt.status === 'failed' || Number(remoteReceipt.failed || 0) > 0));
  const remoteState = !remoteReceipt
    ? 'none'
    : ((remoteReceipt.status === 'failed' || Number(remoteReceipt.failed || 0) > 0)
      ? 'failed'
      : (remoteReceipt.verifiedIndirect === true
        ? 'verified'
        : ((remoteReceipt.status === 'passed' && Number(remoteReceipt.failed || 0) === 0) ? 'pending' : 'none')));
  const hasRemotePending = remoteState === 'pending';
  const remotePassedGateLabel = hasRemotePending
    ? t('tests.remote.pending_inflight_partial_passed')
    : t('tests.imported_remote_tests_receipt_alignment_submit_full_coverage');
  const gateMeta = isDirtyAfterSuitePass
    ? { label: t('tests.code_change_rerun_measured'), tone: 'amber' }
    : (lastFailed
      ? { label: t('tests.measured_failed'), tone: 'rose' }
      : (hasRemoteFailed
        ? { label: t('tests.remote_measured_failed_items'), tone: 'rose' }
        : (isPythonOnlySuite && remoteReceipt?.verifiedIndirect
          ? { label: t('tests.remote_measured_passed_evidence'), tone: 'indigo' }
          : (hasRemotePassed
            ? { label: remotePassedGateLabel, tone: 'amber' }
            : (isFullSuiteValidPass && hasVisualSignoffStale
              ? { label: t('tests.rerun'), tone: 'amber' }
              : (isFullSuiteValidPass
                ? { label: t('tests.latest_full_suite_tests_passed'), tone: 'emerald' }
                : (hasHistoricalSftPassOnly
                  ? { label: t('tests.history_measured_receipt_local'), tone: 'indigo' }
                  : (hasPassed
                    ? { label: isSmokeAvailable ? t('tests.full_suite_smoke') : t('tests.single_script_full_unlock_publish'), tone: 'amber' }
                    : { label: t('tests.not_yet_local_trial'), tone: 'zinc' }))))))));

  const elapsedSecNow = tsState.runStatus === 'running' && tsState.startedAtMs
    ? Math.max(0, Math.floor((Date.now() - tsState.startedAtMs) / 1000))
    : 0;
  const isRunningFull = tsState.runStatus === 'running' && tsState.runningMode === 'full';
  const isRunningSmoke = tsState.runStatus === 'running' && tsState.runningMode === 'smoke';

  const summaryMeta = [
    ...(statusQueryTrack
      ? [{ label: statusQueryTrack === 'draft' ? t('tests.current_verify_draft_env') : t('tests.current_verify_official_env'), tone: 'indigo' }]
      : []),
  ];

  const runtimeFallbackReceipt = statusPayload?.latestReceipt || statusPayload?.lastPassedReceipt || statusPayload?.lastRun || null;
  const effectiveRunItems = normalizedSuite.runItems.length > 0
    ? normalizedSuite.runItems
    : (runtimeFallbackReceipt && runtimeFallbackReceipt.status
      ? [{
          id: runtimeFallbackReceipt.receiptId || runtimeFallbackReceipt.jobId || 'runtime-suite-run',
          title: runtimeFallbackReceipt.mode === 'smoke' ? t('tests.repo_smoke_verify_suite') : t('tests.repo_full_tests_suite'),
          verdict: runtimeFallbackReceipt.status === 'passed' ? 'passed' : 'failed',
          passed: runtimeFallbackReceipt.status === 'passed',
          disposition: 'executed',
          reason: formatRuntimeReceiptReason({ passed: runtimeFallbackReceipt.status === 'passed', testFilesCount: testFiles.length, durationMs: runtimeFallbackReceipt.durationMs }),
        }]
      : []);
  const allSpecCases = normalizedSuite.e2eSpecs.flatMap(s => s.cases || []);
  const isScenarioTraceOnly = normalizedSuite.e2eSpecs.length > 0 && normalizedSuite.e2eSpecs.every(s => s.isScenarioProjection);
  const linkedScenarioCount = allSpecCases.filter(c => Array.isArray(c.linkedTestFiles) && c.linkedTestFiles.length > 0).length;
  const specCoverageClause = normalizedSuite.summary.e2eCaseCount > 0
    ? (isScenarioTraceOnly
      ? t('tests.acceptance_scenario_coverage_linkedscenariocount_normalizedsuite_summary_e2ecasecount_items', { linked_scenario_count: linkedScenarioCount, e2e_case_count: normalizedSuite.summary.e2eCaseCount })
      : t('tests.case_normalizedsuite_summary_e2ecasecount_items_smoke_normalizedsuite_summary_smokecasecount_items', { e2e_case_count: normalizedSuite.summary.e2eCaseCount, smoke_case_count: normalizedSuite.summary.smokeCaseCount }))
    : '';
  const testsMetricsSentence = buildTestsMetricsSentence({
    normalizedSuite,
    hasLocalPass,
    runtimeFallbackReceipt,
    isPythonOnlySuite,
    remoteReceipt,
    testFiles,
    specCoverageClause,
  });

  return {
    normalizedSuite,
    testFiles,
    pythonFilesCount,
    isPythonOnlySuite,
    gateMeta,
    isFullSuiteValidPass,
    hasHistoricalSftPassOnly,
    isSmokeAvailable,
    elapsedSecNow,
    isRunningFull,
    isRunningSmoke,
    summaryMeta,
    effectiveRunItems,
    testsMetricsSentence,
    remoteState,
  };
}
