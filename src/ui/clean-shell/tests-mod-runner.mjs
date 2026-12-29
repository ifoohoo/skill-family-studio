// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-025
// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU026
// @scenario S-027
// @scenario S-031
// @design design-studio-ui-architecture
// 测试流式执行控制器、实测工具栏与人类可读结构化测试结果面板（含可折叠原始日志与阶段④轻量可观测渲染）

import { t, resolveServerMessage } from '../../i18n.mjs';
import { describeDocumentIdentity, formatEntityHoverTooltip } from '../../human-semantic-summary.mjs';
import { formatHumanDurationMs } from './state-and-tree.mjs';
import { applyReadOnlyLockToButton } from './shared-dom.mjs';
import { applyStageObservationAttributes, deriveStageObservation } from './stage-observation.mjs';
import { renderRemoteOnlyExecToolbar } from './profile-verify-facets.mjs';
import { renderTestFailureHighlightsCard } from './tests-mod-bugfix.mjs';
import { renderTestConsoleDiagnostics } from './tests-mod-runner-diagnostics.mjs';
import { createTestStreamConnector } from './tests-mod-runner-stream.mjs';
import { humanizeTestScriptTitle } from './tests-mod-status.mjs';
import { parseTestRunOutput } from './tests-tap-parser.mjs';

function buildStructuredConclusionText({ parsed, tsState, elapsedSecNow }) {
  const sum = parsed.summary;
  const exitText = t('tests.runner.exit_code', { exit_code: tsState.exitCode ?? (tsState.runStatus === 'passed' ? 0 : 1) });
  const durMs = Number.isFinite(Number(tsState.durationMs)) && Number(tsState.durationMs) > 0 ? Number(tsState.durationMs) : sum.durationMs;
  const durStr = durMs !== null && durMs !== undefined ? formatHumanDurationMs(durMs) : '';
  if (tsState.runStatus === 'running') {
    const { total, passed, failed, skipped } = sum;
    const rawLogCount = Array.isArray(tsState.consoleLogs) ? tsState.consoleLogs.length : 0;
    const prog = total <= 0
      ? (rawLogCount > 0 ? t('tests.runner.waiting_first_with_logs', { count: rawLogCount }) : t('tests.runner.waiting_first'))
      : failed > 0 && skipped > 0 ? t('tests.runner.progress_failed_skipped', { total: total, passed: passed, failed: failed, skipped: skipped }) : failed > 0 ? t('tests.runner.progress_failed', { total: total, passed: passed, failed: failed }) : skipped > 0 ? t('tests.runner.progress_skipped', { total: total, passed: passed, skipped: skipped }) : t('tests.runner.progress_plain', { total: total, passed: passed });
    const curHint = parsed.currentSubtest ? ` | ${t('tests.runner.current_subtest', { subtest: parsed.currentSubtest })}` : '';
    return t('tests.runner.running_line', { seconds: elapsedSecNow, progress: prog, hint: curHint });
  }
  if (tsState.runStatus === 'aborted') return durStr ? t('tests.runner.aborted_duration', { count: sum.total, duration: durStr }) : t('tests.runner.aborted_plain', { count: sum.total });
  if (tsState.runStatus === 'failed') {
    if (sum.total > 0) {
      const p = { total: sum.total, failed: Math.max(sum.failed, 1), passed: sum.passed, skipped: sum.skipped, exit_text: exitText };
      if (sum.skipped > 0) return durStr ? t('tests.runner.failed_summary_skipped_duration', { total: p.total, failed: p.failed, passed: p.passed, skipped: p.skipped, exit_text: p.exit_text, duration: durStr }) : t('tests.runner.failed_summary_skipped', { total: p.total, failed: p.failed, passed: p.passed, skipped: p.skipped, exit_text: p.exit_text });
      return durStr ? t('tests.runner.failed_summary_duration', { total: p.total, failed: p.failed, passed: p.passed, exit_text: p.exit_text, duration: durStr }) : t('tests.runner.failed_summary', { total: p.total, failed: p.failed, passed: p.passed, exit_text: p.exit_text });
    }
    return durStr ? t('tests.runner.failed_duration', { exit_text: exitText, duration: durStr }) : t('tests.runner.failed_plain', { exit_text: exitText });
  }
  if (sum.total > 0) {
    if (sum.skipped > 0) return durStr ? t('tests.runner.skipped_summary_duration', { total: sum.total, passed: sum.passed, skipped: sum.skipped, exit_text: exitText, duration: durStr }) : t('tests.runner.skipped_summary', { total: sum.total, passed: sum.passed, skipped: sum.skipped, exit_text: exitText });
    return durStr ? t('tests.runner.all_passed_duration', { total: sum.total, exit_text: exitText, duration: durStr }) : t('tests.runner.all_passed', { total: sum.total, exit_text: exitText });
  }
  return durStr ? t('tests.runner.completed_duration', { exit_text: exitText, duration: durStr }) : t('tests.runner.completed', { exit_text: exitText });
}

export function renderParsedTestResultsContent({
  mk,
  badge,
  testBtn = null,
  tsState,
  elapsedSecNow = 0,
  curRepoId = '',
  curRepoName = '',
  canDispatch = false,
  isAuthorView = true,
  onOpenAnchorSession = null,
  onAttachActiveRun = null,
}) {
  const frag = [];
  const parsed = parseTestRunOutput(tsState.consoleLogs, {
    runStatus: tsState.runStatus,
    exitCode: tsState.exitCode,
    durationMs: tsState.durationMs,
    runningMode: tsState.runningMode,
    testFile: tsState.runningTestFile,
  });
  if (curRepoId) {
    tsState.lastParsedResultByRepo = tsState.lastParsedResultByRepo || {};
    tsState.lastParsedResultByRepo[curRepoId] = parsed;
  }

  // 1. 结论句与计数胶囊条
  const summaryBox = mk('div', null, 'st-tests-result-summary');
  summaryBox.setAttribute('data-testid', 'tests-result-summary');
  const conclusionEl = mk('div', buildStructuredConclusionText({ parsed, tsState, elapsedSecNow }), 'st-tests-conclusion-text');
  conclusionEl.setAttribute('data-testid', 'tests-conclusion-text');
  summaryBox.append(conclusionEl);

  const pills = mk('div', null, 'st-graph-controls st-tests-summary-pills');
  const sum = parsed.summary;
  if (sum.total > 0 || tsState.runStatus !== 'running') {
    pills.append(badge(t('tests.sum_total_items', { total: sum.total }), 'zinc'));
    pills.append(badge(t('tests.passed_sum_passed', { passed: sum.passed }), sum.passed > 0 ? 'emerald' : 'zinc', { withDot: sum.passed > 0 }));
    if (sum.failed > 0 || tsState.runStatus === 'failed') {
      pills.append(badge(t('tests.failed_sum_failed', { failed: sum.failed }), 'rose', { withDot: true }));
    }
    if (sum.skipped > 0) {
      pills.append(badge(t('tests.skipped_sum_skipped', { skipped: sum.skipped }), 'amber', { withDot: true }));
    }
  }
  const durMs = Number.isFinite(Number(tsState.durationMs)) && Number(tsState.durationMs) > 0
    ? Number(tsState.durationMs)
    : sum.durationMs;
  if (durMs !== null && durMs !== undefined) {
    const durBadge = badge(t('tests.duration_wall_vs_tap_badge', { format_human_duration_ms: formatHumanDurationMs(durMs) }), 'indigo');
    durBadge.title = sum.durationMs !== null && sum.durationMs !== undefined && Number.isFinite(Number(tsState.durationMs)) && Number(tsState.durationMs) > 0
      ? t('tests.duration_dual_tooltip', { wall: formatHumanDurationMs(Number(tsState.durationMs)), tap: formatHumanDurationMs(sum.durationMs) })
      : t('tests.duration_wall_tooltip');
    pills.append(durBadge);
  }
  summaryBox.append(pills);
  frag.push(summaryBox);

  // 1b. 阶段④终端内轻量可观测渲染（409 一键附着、静默提醒、可读终止原因、作者视角脱敏进程诊断）
  if (typeof testBtn === 'function' || tsState.terminationReason || tsState.hangDiagnostics || tsState.heartbeatSoftWarnMs) {
    const diagNodes = renderTestConsoleDiagnostics({
      mk,
      badge,
      testBtn: typeof testBtn === 'function'
        ? testBtn
        : ((label, tid, cls, fn, dis) => {
            const b = mk('button', label, cls || 'st-btn st-btn-sm');
            if (tid) b.setAttribute('data-testid', tid);
            if (dis) b.disabled = true;
            if (typeof fn === 'function') b.addEventListener?.('click', fn);
            return b;
          }),
      tsState,
      isAuthorView,
      onAttachActiveRun,
    });
    for (const node of diagNodes) frag.push(node);
  }

  // 2. 失败用例与错误高亮诊断区（含一键排查/派修 Bug）
  const failCard = renderTestFailureHighlightsCard({
    mk,
    testBtn,
    parsed,
    tsState,
    curRepoId,
    curRepoName,
    canDispatch,
    onOpenAnchorSession,
  });
  if (failCard) frag.push(failCard);

  // 3. 逐项可读测试列表
  const listHost = mk('div', null, 'st-tests-parsed-list');
  listHost.setAttribute('data-testid', 'tests-parsed-items-list');
  if (parsed.items.length > 0) {
    const distinctSuites = new Set(parsed.items.map(it => it.suiteName).filter(Boolean));
    const showSuiteContext = distinctSuites.size > 1;
    for (const item of parsed.items) {
      const row = mk('div', null, `list-row st-test-result-row is-${item.status}`);
      row.setAttribute('data-testid', `tests-result-item-${item.status}`);
      const left = mk('div', null, 'st-tests-item-main');
      const titleLine = mk('div', null, 'st-tests-case-title-line');
      const statusLabel = item.status === 'passed'
        ? t('tests.passed_ui_3218')
        : (item.status === 'failed' ? t('tests.failed_ui_3219') : (item.status === 'todo' ? t('tests.todo') : t('tests.skipped_ui_3220')));
      const statusTone = item.status === 'passed' ? 'emerald' : (item.status === 'failed' ? 'rose' : 'amber');
      titleLine.append(
        badge(statusLabel, statusTone, { withDot: true }),
        mk('span', item.title, 'st-test-case-title'),
      );
      left.append(titleLine);
      if (showSuiteContext && item.suiteName) {
        left.append(mk('div', t('tests.item_suitename', { suite_name: item.suiteName }), 'st-muted-xs'));
      }
      if (item.status === 'skipped' && item.skipReason) {
        left.append(mk('div', t('tests.skipped_note_item_skipreason', { skip_reason: item.skipReason }), 'st-muted-xs'));
      }
      if (item.status === 'failed' && item.errorSummary) {
        left.append(mk('div', item.errorSummary.split('\n')[0], 'st-muted-xs st-tests-error-detail'));
      }
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      if (item.durationMs !== null && item.durationMs !== undefined) {
        right.append(mk('span', formatHumanDurationMs(item.durationMs), 'st-muted-xs st-tabular'));
      }
      row.append(left, right);
      listHost.append(row);
    }
  } else if (tsState.runStatus === 'running') {
    const waitMsg = parsed.latestLine
      ? t('tests.in_progress_run_tests_script_current_output_parsed_latestline_slice_0_140', { slice: parsed.latestLine.slice(0, 140) })
      : t('tests.in_progress_start_run_tests_script_case_result_update');
    listHost.append(mk('div', waitMsg, 'st-muted-xs st-tests-live-placeholder'));
  } else {
    listHost.append(mk(
      'div',
      t('tests.script_output_standard_case_items_record_total_parsed_rawlinecount_row_raw_output_expand_view', { raw_line_count: parsed.rawLineCount }),
      'st-muted-xs st-tests-live-placeholder',
    ));
  }
  frag.push(listHost);
  if (parsed.items.length > 5) {
    const hint = mk('div', t('tests.total_parsed_items_length_items_result_column_view_item', { length: parsed.items.length }), 'st-tests-scroll-hint');
    hint.setAttribute('data-testid', 'tests-parsed-scroll-hint');
    frag.push(hint);
  }
  return { frag, parsed };
}

export function createTestsRunnerController({
  doc,
  mk,
  badge,
  testBtn,
  state,
  tsState,
  curRepoId,
  statusQueryTrack,
  statusQuerySliceId,
  statusKey,
  testFiles,
  writable, reviewGateBlocked = false, reviewGateCount = 0,
  apiJson = null,
  apiPost,
  onToast,
  onRefreshRepo,
  onLoadTrials,
  fetchTestsStatus,
  remountTestsIfActive,
  opts,
}) {
  let consoleBodyRef = null;
  let rawLogSummaryRef = null;
  let rawLogFoldRef = null;
  let resultsBodyRef = null;
  let lastParsedSnapshot = null;
  let liveRefreshTimer = null;

  const isAuthorView = Boolean(
    state?.navState?.entryRole !== 'colleague'
    && state?.navState?.previewRole !== 'colleague'
    && state?.navState?.consumerLockMode !== 'locked_consumer',
  );

  const computeElapsedSec = () => (
    tsState.startedAtMs ? Math.max(0, Math.floor((Date.now() - tsState.startedAtMs) / 1000)) : 0
  );

  const refreshLiveConclusionTextOnly = elapsedSec => {
    const conclusionNode = resultsBodyRef?.querySelector?.('[data-testid="tests-conclusion-text"]')
      || doc?.querySelector?.('[data-testid="tests-conclusion-text"]');
    if (!conclusionNode) return;
    const parsedSnapshot = lastParsedSnapshot || parseTestRunOutput(tsState.consoleLogs, {
      runStatus: tsState.runStatus,
      exitCode: tsState.exitCode,
      durationMs: tsState.durationMs,
      runningMode: tsState.runningMode,
      testFile: tsState.runningTestFile,
    });
    lastParsedSnapshot = parsedSnapshot;
    conclusionNode.textContent = buildStructuredConclusionText({ parsed: parsedSnapshot, tsState, elapsedSecNow: elapsedSec });
  };

  const syncTestRunLiveBadges = (elapsedSecOverride = null, { syncConclusion = true } = {}) => {
    const elapsedSec = Number.isFinite(elapsedSecOverride) ? elapsedSecOverride : computeElapsedSec();
    const passedHits = tsState.progressPassedCount || 0;
    const failedHits = tsState.progressFailedCount || 0;
    const scriptHits = tsState.progressScriptCount || 0;
    const totalScripts = testFiles.length;
    const liveStatusEl = doc?.querySelector?.('[data-testid="tests-live-status-badge"]');
    if (liveStatusEl && tsState.runStatus === 'running') {
      const progParts = [t('tests.running_elapsedsec_s', { elapsed_sec: elapsedSec })];
      if (scriptHits > 0 && totalScripts > 0 && tsState.runningMode !== 'single') {
        progParts.push(t('tests.script_math_min_scripthits_totalscripts', { min: Math.min(scriptHits, totalScripts), total_scripts: totalScripts }));
      }
      if (passedHits > 0 || failedHits > 0) {
        progParts.push(failedHits > 0
          ? t('tests.runner.progress_passed_failed', { passed: passedHits, failed: failedHits })
          : t('tests.runner.progress_passed', { passed: passedHits }));
      }
      liveStatusEl.textContent = progParts.join(' | ');
    }
    const triggerTestId = tsState.runningMode === 'full'
      ? 'tests-run-full-btn'
      : (tsState.runningMode === 'smoke' ? 'tests-run-smoke-btn' : null);
    if (triggerTestId && tsState.runStatus === 'running') {
      const btnEl = doc?.querySelector?.(`[data-testid="${triggerTestId}"]`);
      if (btnEl) {
        btnEl.textContent = tsState.runningMode === 'full'
          ? t('tests.full_tests_running_elapsedsec_s', { elapsed_sec: elapsedSec })
          : t('tests.smoke_tests_running_elapsedsec_s', { elapsed_sec: elapsedSec });
      }
    }
    if (syncConclusion && tsState.runStatus === 'running') refreshLiveConclusionTextOnly(elapsedSec);
    opts?.onBackgroundTestStateChange?.({
      running: tsState.runStatus === 'running',
      mode: tsState.runningMode,
      elapsedSec,
      repoId: curRepoId,
      passedHits,
      scriptHits,
      totalScripts,
    });
  };

  const clearTestRunTicker = () => {
    if (tsState.runTimer) { clearInterval(tsState.runTimer); tsState.runTimer = null; }
    if (liveRefreshTimer) { clearTimeout(liveRefreshTimer); liveRefreshTimer = null; }
  };

  let attachActiveTestRun = null;

  const refreshStructuredResultsInPlace = () => {
    if (!resultsBodyRef) return;
    const elapsedSec = computeElapsedSec();
    const { frag, parsed } = renderParsedTestResultsContent({
      mk,
      badge,
      testBtn,
      tsState,
      elapsedSecNow: elapsedSec,
      curRepoId,
      isAuthorView,
      onAttachActiveRun: attachActiveTestRun,
    });
    lastParsedSnapshot = parsed;
    resultsBodyRef.replaceChildren(...frag);
    if (rawLogSummaryRef) {
      rawLogSummaryRef.textContent = t('tests.view_raw_terminal_log_total_parsed_rawlinecount_row', { raw_line_count: parsed.rawLineCount });
    }
    if (tsState.runStatus === 'running') syncTestRunLiveBadges(elapsedSec, { syncConclusion: false });
  };

  const scheduleStructuredRefresh = (immediate = false) => {
    if (immediate) {
      if (liveRefreshTimer) { clearTimeout(liveRefreshTimer); liveRefreshTimer = null; }
      refreshStructuredResultsInPlace();
      return;
    }
    if (liveRefreshTimer) return;
    liveRefreshTimer = setTimeout(() => {
      liveRefreshTimer = null;
      refreshStructuredResultsInPlace();
    }, 100);
  };

  const appendConsoleLine = text => {
    const raw = String(text ?? '');
    if (!raw) return;
    const withNl = raw.endsWith('\n') ? raw : `${raw}\n`;
    tsState.consoleLogs.push(withNl);
    if (consoleBodyRef) {
      consoleBodyRef.textContent = tsState.consoleLogs.join('');
      if (rawLogFoldRef?.open && typeof consoleBodyRef.scrollHeight === 'number') {
        consoleBodyRef.scrollTop = consoleBodyRef.scrollHeight;
      }
    }
    const hasStructuralMarker = /(?:^|\n)\s*(?:ok|not ok)\s+\d+|#\s*(?:Subtest|tests|pass|fail)|\[完成\]|\[stderr\]/i.test(withNl);
    scheduleStructuredRefresh(hasStructuralMarker);
  };

  const trackLogProgress = text => {
    const lines = String(text || '').split(/\r?\n/);
    for (const ln of lines) {
      const lineText = ln.trim();
      if (!lineText) continue;
      if (/^(?:ok\s+\d+|✔|✓|PASS\b)/i.test(lineText) && !/#\s*(?:SKIP|TODO)\b/i.test(lineText)) {
        tsState.progressPassedCount = (tsState.progressPassedCount || 0) + 1;
      }
      if (/^(?:not ok\s+\d+|✖|✗|FAIL\b)/i.test(lineText)) {
        tsState.progressFailedCount = (tsState.progressFailedCount || 0) + 1;
      }
      if (/\.test\.(?:mjs|js|ts)\b/.test(lineText)) {
        tsState.progressScriptCount = (tsState.progressScriptCount || 0) + 1;
      }
    }
    syncTestRunLiveBadges();
  };

  const streamConnector = createTestStreamConnector({
    tsState,
    curRepoId,
    statusQueryTrack,
    statusQuerySliceId,
    statusKey,
    apiJson,
    onToast,
    onRefreshRepo,
    fetchTestsStatus,
    remountTestsIfActive,
    appendConsoleLine,
    trackLogProgress,
    clearTestRunTicker,
    syncTestRunLiveBadges,
  });

  const startLiveTicker = () => {
    if (typeof setInterval === 'function' && !tsState.runTimer) {
      tsState.runTimer = setInterval(() => {
        if (tsState.runStatus !== 'running') { clearTestRunTicker(); return; }
        syncTestRunLiveBadges();
      }, 1000);
    }
  };

  const syncTestsHostObservation = (activeRunIdOverride = undefined) => {
    const cleanHostEl = doc?.getElementById?.('cleanShellHost') || doc?.querySelector?.('#cleanShellHost') || null;
    if (!cleanHostEl || !state) return;
    const obs = deriveStageObservation({
      state,
      snap: state?.snap || null,
      repoId: curRepoId || state?.repoId || '',
      cleanTab: state?.cleanTab || 'tests',
      ...(activeRunIdOverride !== undefined ? { activeRunId: String(activeRunIdOverride || '') } : {}),
    });
    applyStageObservationAttributes(cleanHostEl, obs);
  };

  attachActiveTestRun = activeJobId => {
    const cleanId = String(activeJobId || tsState.conflictActiveJobId || '').trim();
    if (!cleanId) return;
    clearTestRunTicker();
    streamConnector.stopStatusPolling();
    tsState.activeJobId = cleanId;
    tsState.conflictActiveJobId = null;
    tsState.terminationReason = null;
    tsState.hangDiagnostics = null;
    tsState.runStatus = 'running';
    tsState.startedAtMs = tsState.startedAtMs || Date.now();
    tsState.lastOutputAtMs = Date.now();
    tsState.consoleLogs = [`${t('tests.runner.attaching_active_run')}\n`];
    startLiveTicker();
    syncTestRunLiveBadges();
    syncTestsHostObservation(cleanId);
    remountTestsIfActive();
    streamConnector.attachToJobStream({
      jobId: cleanId,
      mode: tsState.runningMode || 'smoke',
      testFile: tsState.runningTestFile || null,
    });
    void streamConnector.pollRunStatusOnce({
      jobId: cleanId,
      mode: tsState.runningMode || 'smoke',
      testFile: tsState.runningTestFile || null,
    });
  };

  const startTestRun = async ({ mode, testFile = null }) => {
    if (!writable || tsState.runStatus === 'running' || tsState.aborting) return;
    opts?.onUserBusinessAction?.();
    const mySeq = tsState.startRunSeq = (tsState.startRunSeq || 0) + 1;
    tsState.pendingAbortSeq = 0;
    tsState.aborting = false;
    clearTestRunTicker();
    streamConnector.stopStatusPolling();
    if (tsState.eventSource) { try { tsState.eventSource.close(); } catch {} tsState.eventSource = null; }
    tsState.activeJobId = null;
    tsState.runStatus = 'running';
    tsState.runningMode = mode;
    tsState.runningTestFile = testFile;
    tsState.startedAtMs = Date.now();
    tsState.lastOutputAtMs = Date.now();
    tsState.progressPassedCount = 0;
    tsState.progressFailedCount = 0;
    tsState.progressScriptCount = 0;
    tsState.exitCode = null;
    tsState.durationMs = null;
    tsState.terminationReason = null;
    tsState.hangDiagnostics = null;
    tsState.conflictActiveJobId = null;
    tsState.heartbeatSoftWarnMs = null;
    tsState.heartbeatHardIdleKillMs = null;
    tsState.rawLogOpen = false;
    const modeLabel = mode === 'single' ? t('tests.single_script_trial') : (mode === 'smoke' ? t('tests.smoke_tests') : t('tests.full_regression_ui_3234'));
    const scriptHint = mode === 'single'
      ? (testFile ? ` | ${t('tests.runner.script_hint_file', { file: testFile })}` : '')
      : (testFiles.length > 0 ? ` | ${t('tests.runner.script_hint_expected', { count: testFiles.length })}` : '');
    tsState.consoleLogs = [t('tests.in_progress_start_tests_run_modelabel_scripthint_n', { mode_label: modeLabel, script_hint: scriptHint })];
    startLiveTicker();
    syncTestRunLiveBadges();
    syncTestsHostObservation('');
    remountTestsIfActive();

    try {
      if (typeof apiPost !== 'function') throw new Error(t('tests.tests_run'));
      const started = await apiPost('/api/studio/tests/run', {
        repo: curRepoId,
        mode,
        ...(testFile ? { testFile } : {}),
        ...(statusQueryTrack ? { track: statusQueryTrack, sliceId: statusQuerySliceId } : {}),
      });
      if (tsState.pendingAbortSeq === mySeq || tsState.startRunSeq !== mySeq) {
        if (started?.jobId && typeof apiPost === 'function') {
          await apiPost('/api/studio/tests/abort', { repo: curRepoId, jobId: started.jobId }).catch(() => null);
        }
        clearTestRunTicker();
        streamConnector.stopStatusPolling();
        tsState.aborting = false;
        tsState.pendingAbortSeq = 0;
        tsState.activeJobId = null;
        tsState.runStatus = 'aborted';
        tsState.terminationReason = 'aborted';
        syncTestRunLiveBadges();
        appendConsoleLine(`\n${t('tests.runner.aborted_log')}\n`);
        remountTestsIfActive();
        return;
      }
      tsState.activeJobId = started?.jobId || null;
      syncTestsHostObservation(tsState.activeJobId || '');
      const streamUrl = started?.streamUrl
        || (started?.jobId ? `/api/studio/tests/stream?jobId=${encodeURIComponent(started.jobId)}` : null);

      if (streamUrl && typeof EventSource !== 'undefined') {
        streamConnector.attachToJobStream({ jobId: started?.jobId, streamUrl, mode, testFile });
        return;
      }

      clearTestRunTicker();
      const code = Number.isFinite(Number(started?.exitCode)) ? Number(started.exitCode) : (started?.ok === false ? 1 : 0);
      tsState.exitCode = code;
      tsState.durationMs = Number(started?.durationMs) || 0;
      tsState.runStatus = code === 0 ? 'passed' : 'failed';
      if (testFile) {
        tsState.singleRunResults[testFile] = { status: tsState.runStatus, exitCode: code, durationMs: tsState.durationMs };
      }
      syncTestRunLiveBadges();
      if (started?.output) appendConsoleLine(started.output);
      delete tsState.statusByKey[statusKey];
      delete tsState.statusByRepo[curRepoId];
      fetchTestsStatus(true);
      await onRefreshRepo?.();
      remountTestsIfActive();
    } catch (err) {
      clearTestRunTicker();
      streamConnector.stopStatusPolling();
      if (tsState.startRunSeq === mySeq) { tsState.aborting = false; tsState.pendingAbortSeq = 0; }
      tsState.runStatus = 'failed';
      const errCode = err?.code || err?.data?.code || err?.body?.code || '';
      const errStatus = Number(err?.statusCode ?? err?.status ?? 0);
      const conflictId = err?.activeJobId || err?.data?.activeJobId || err?.body?.activeJobId || null;
      if ((errStatus === 409 || errCode === 'TEST_RUN_ALREADY_ACTIVE') && typeof conflictId === 'string' && conflictId.trim()) {
        tsState.conflictActiveJobId = conflictId.trim();
      }
      syncTestRunLiveBadges();
      const startErrorMessage = resolveServerMessage(err, 'tests.runner.start_failed');
      appendConsoleLine(t('tests.runner.console_error', { message: startErrorMessage }));
      onToast?.(startErrorMessage, { tone: 'warn' });
      remountTestsIfActive();
    }
  };

  const renderExecToolbarAndConsole = (root, { isSmokeAvailable, isRemoteOnlySuite = false, elapsedSecNow, isRunningFull, isRunningSmoke, renderCustomToolbar = null }) => {
    const execLocked = !writable || reviewGateBlocked;
    const lockTip = reviewGateBlocked
      ? t('tests.runner.review_gate_locked', { count: reviewGateCount || t('tests.runner.review_pending') })
      : t('tests.runner.readonly_locked');
    if (isRemoteOnlySuite) {
      const { execBar, roleGuide } = renderRemoteOnlyExecToolbar({
        mk, testBtn, testFilesCount: testFiles.length, isRunning: tsState.runStatus === 'running',
        writable, reviewGateBlocked, reviewGateCount,
        onJumpToRemoteImport: () => {
          tsState.remoteImportOpen = true;
          tsState.remoteImportError = null;
          remountTestsIfActive();
          const targetEl = doc?.querySelector?.('[data-testid="tests-remote-receipt-card"]');
          targetEl?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        },
      });
      root.append(execBar, roleGuide);
    } else {
      const smokeActionSpec = {
        label: isRunningSmoke ? t('tests.smoke_tests_running_elapsedsecnow_s', { elapsed_sec_now: elapsedSecNow }) : t('tests.run_smoke'),
        testId: 'tests-run-smoke-btn',
        ...(isSmokeAvailable ? { accentClass: isRunningSmoke ? 'st-btn is-loading' : 'st-btn-install-cta' } : { className: `st-btn${isRunningSmoke ? ' is-loading' : ''}` }),
        disabled: !isSmokeAvailable || tsState.runStatus === 'running' || tsState.aborting === true || execLocked,
        title: reviewGateBlocked
          ? lockTip
          : (!writable
            ? lockTip
            : (!isSmokeAvailable ? t('tests.current_project_none_independent_smoke_case_smoke_0_items_run_full_tests') : '')),
        onClick: () => { void startTestRun({ mode: 'smoke' }); },
      };
      const fullActionSpec = {
        label: isRunningFull ? t('tests.full_tests_running_elapsedsecnow_s', { elapsed_sec_now: elapsedSecNow }) : t('tests.run_full_tests'),
        testId: 'tests-run-full-btn',
        ...(!isSmokeAvailable ? { accentClass: isRunningFull ? 'st-btn is-loading' : 'st-btn-install-cta' } : { className: `st-btn${isRunningFull ? ' is-loading' : ''}` }),
        disabled: tsState.runStatus === 'running' || tsState.aborting === true || execLocked,
        title: !execLocked ? t('tests.run_all_automated_tests_script_all_passed_unlock_official_publish') : lockTip,
        onClick: () => { void startTestRun({ mode: 'full' }); },
      };
      const testsSecondary = [
        {
          label: tsState.sampleTrialOpen ? t('tests.collapse_minimal_sample_trial') : t('tests.minimal_sample_trial'),
          testId: 'tests-run-sample-trial-btn',
          className: `st-btn${tsState.sampleTrialOpen ? ' is-active' : ''}`,
          disabled: tsState.runStatus === 'running' || !writable,
          title: writable ? t('tests.expand_view_history_trial_record_prepare_minimal_input_preview') : t('tests.current_places_readonly_mode_none_start_minimal_sample_trial'),
          onClick: () => {
            if (!writable) return;
            tsState.sampleTrialOpen = !tsState.sampleTrialOpen;
            if (tsState.sampleTrialOpen && !state.trials && typeof onLoadTrials === 'function') {
              void Promise.resolve(onLoadTrials()).finally(() => {
                if ((!state.cleanTab || state.cleanTab === 'tests') && (!state.repoId || state.repoId === curRepoId)) remountTestsIfActive();
              });
            }
            remountTestsIfActive();
          },
        },
        isSmokeAvailable ? fullActionSpec : smokeActionSpec,
      ];
      if (tsState.runStatus === 'running') {
        testsSecondary.push({
          label: t('tests.stop_run'),
          testId: 'tests-abort-run-btn',
          className: 'st-btn st-btn-amber',
          disabled: tsState.aborting === true,
          onClick: async () => {
            const mySeq = tsState.startRunSeq || 0;
            tsState.aborting = true;
            tsState.pendingAbortSeq = mySeq;
            clearTestRunTicker();
            streamConnector.stopStatusPolling();
            if (tsState.eventSource) { try { tsState.eventSource.close(); } catch {} tsState.eventSource = null; }
            syncTestRunLiveBadges();
            remountTestsIfActive();
            const jobId = tsState.activeJobId;
            if (!jobId) return;
            if (typeof apiPost === 'function') {
              await apiPost('/api/studio/tests/abort', { repo: curRepoId, jobId }).catch(() => null);
            }
            tsState.aborting = false;
            tsState.pendingAbortSeq = 0;
            tsState.runStatus = 'aborted';
            tsState.terminationReason = 'aborted';
            syncTestRunLiveBadges();
            appendConsoleLine(`\n${t('tests.runner.aborted_log')}\n`);
            remountTestsIfActive();
          },
        });
      }
      const buildExecActionBtn = spec => {
        const cls = spec.accentClass ? `st-btn st-btn-xs ${spec.accentClass}` : (spec.className || 'st-btn st-btn-xs');
        const b = testBtn(spec.label, spec.testId || null, cls, spec.onClick, Boolean(spec.disabled));
        if (spec.title) b.title = spec.title;
        if (!writable && spec.disabled && !reviewGateBlocked) {
          applyReadOnlyLockToButton(b, spec.title || lockTip);
        }
        return b;
      };
      const actionButtonEls = [
        ...testsSecondary.map(buildExecActionBtn),
        buildExecActionBtn(isSmokeAvailable ? smokeActionSpec : fullActionSpec),
      ];
      if (typeof renderCustomToolbar === 'function') {
        root.append(renderCustomToolbar(actionButtonEls));
      } else {
        const execBar = mk('div', null, 'st-card st-tests-exec-toolbar');
        execBar.setAttribute('data-testid', 'tests-action-toolbar');
        const execBarLeft = mk('div', null, 'st-focus-title-row');
        execBarLeft.append(
          mk('strong', t('tests.local_measured_execute')),
          mk('span', testFiles.length > 0 ? t('tests.full_coverage_testfiles_length_items_script_run_abort', { length: testFiles.length }) : t('tests.scan_execute_tests_script'), 'st-muted-xs'),
        );
        const execBarBtns = mk('div', null, 'st-graph-controls');
        for (const btnEl of actionButtonEls) execBarBtns.append(btnEl);
        execBar.append(execBarLeft, execBarBtns);
        const roleGuide = mk(
          'div',
          isSmokeAvailable
            ? t('tests.note_run_smoke_review_run_full_tests_all_script_unlock_publish_minimal_sample_trial_minimal')
            : t('tests.note_run_full_tests_all_script_unlock_publish_project_none_independent_smoke_minimal_sample_trial'),
          'st-tests-role-guide',
        );
        roleGuide.setAttribute('data-testid', 'tests-action-role-guide');
        root.append(execBar, roleGuide);
      }
    }

    const showConsole = tsState.runStatus !== 'idle' || tsState.consoleLogs.length > 0 || Boolean(tsState.conflictActiveJobId);
    const consoleCard = mk('section', null, 'st-card st-wb-panel-card st-tests-result-card');
    consoleCard.setAttribute('data-testid', 'tests-live-console');
    consoleCard.hidden = !showConsole;
    if (showConsole) {
      const cHead = mk('div', null, 'st-focus-card-head');
      const statusBadge = tsState.runStatus === 'running'
        ? badge(t('tests.running_elapsedsecnow_s', { elapsed_sec_now: elapsedSecNow }), 'indigo', { withDot: true })
        : (tsState.runStatus === 'passed'
          ? badge(t('tests.passed_formathumandurationms_tsstate_durationms_0', { format_human_duration_ms: formatHumanDurationMs(tsState.durationMs || 0) }), 'emerald', { withDot: true })
          : (tsState.runStatus === 'failed'
            ? badge(t('tests.failed_exit_code_tsstate_exitcode', { exit_code: tsState.exitCode ?? '?' }), 'rose', { withDot: true })
            : badge(t('tests.abort'), 'zinc', { withDot: true })));
      statusBadge.setAttribute('data-testid', 'tests-live-status-badge');

      const singleTitle = tsState.runningTestFile
        ? (() => {
            const idInfo = describeDocumentIdentity(tsState.runningTestFile, '');
            const baseName = String(tsState.runningTestFile || '').split('/').pop() || tsState.runningTestFile;
            const customFallback = idInfo.title && idInfo.title !== tsState.runningTestFile && idInfo.title !== baseName ? idInfo.title : '';
            return humanizeTestScriptTitle(tsState.runningTestFile, customFallback);
          })()
        : '';
      const consoleHeading = tsState.runningMode === 'single' && singleTitle
        ? t('tests.single_script_measured_result_singletitle', { single_title: singleTitle })
        : (tsState.runningMode === 'smoke'
          ? t('tests.smoke_tests_measured_result')
          : (tsState.runningMode === 'full' ? t('tests.full_tests_measured_result') : t('tests.local_measured_result')));
      const headingEl = mk('strong', consoleHeading);
      if (tsState.runningTestFile) {
        consoleCard.dataset.filePath = tsState.runningTestFile;
        headingEl.title = formatEntityHoverTooltip({ title: singleTitle || consoleHeading, path: tsState.runningTestFile });
      }

      const controls = mk('div', null, 'st-graph-controls');
      const rerunBtn = testBtn(t('tests.rerun_run'), 'tests-console-rerun-btn', 'st-btn st-btn-xs', () => {
        void startTestRun({ mode: tsState.runningMode || 'smoke', testFile: tsState.runningTestFile || null });
      }, tsState.runStatus === 'running' || execLocked);
      if (execLocked) rerunBtn.title = lockTip;
      controls.append(
        statusBadge,
        rerunBtn,
        testBtn(t('tests.clear_output'), 'tests-console-clear-btn', 'st-btn st-btn-xs', () => {
          tsState.consoleLogs = [];
          tsState.rawLogOpen = false;
          tsState.conflictActiveJobId = null;
          remountTestsIfActive();
        }, tsState.runStatus === 'running'),
        testBtn(t('tests.collapse_result'), 'tests-console-close-btn', 'st-btn st-btn-xs', () => {
          tsState.consoleLogs = [];
          tsState.runStatus = 'idle';
          tsState.rawLogOpen = false;
          tsState.conflictActiveJobId = null;
          tsState.terminationReason = null;
          tsState.hangDiagnostics = null;
          remountTestsIfActive();
        }, tsState.runStatus === 'running'),
      );
      cHead.append(headingEl, controls);

      const resultsHost = mk('div', null, 'st-tests-results-body');
      resultsHost.setAttribute('data-testid', 'tests-results-body');
      const { frag, parsed } = renderParsedTestResultsContent({
        mk,
        badge,
        testBtn,
        tsState,
        elapsedSecNow,
        curRepoId,
        curRepoName: state?.snap?.projectName || state?.snap?.repoName || curRepoId,
        canDispatch: Boolean(writable && isAuthorView),
        isAuthorView,
        onOpenAnchorSession: opts?.onOpenAnchorSession,
        onAttachActiveRun: attachActiveTestRun,
      });
      lastParsedSnapshot = parsed;
      resultsHost.append(...frag);
      resultsBodyRef = resultsHost;

      const rawFold = mk('details', null, 'st-tests-raw-log-fold');
      rawFold.setAttribute('data-testid', 'tests-raw-log-fold');
      rawFold.setAttribute('data-preserve-key', 'tests-raw-log-fold');
      rawFold.open = Boolean(tsState.rawLogOpen);
      const rawSummary = mk('summary', t('tests.view_raw_terminal_log_total_parsed_rawlinecount_row', { raw_line_count: parsed.rawLineCount }));
      rawSummary.setAttribute('data-testid', 'tests-raw-log-summary');
      rawFold.addEventListener('toggle', () => {
        tsState.rawLogOpen = Boolean(rawFold.open);
        if (rawFold.open && consoleBodyRef && typeof consoleBodyRef.scrollHeight === 'number') {
          consoleBodyRef.scrollTop = consoleBodyRef.scrollHeight;
        }
      });
      const pre = mk('pre', tsState.consoleLogs.join(''), 'st-exec-log clean-tests-console-body');
      pre.setAttribute('data-preserve-scroll', 'tests-live-console');
      consoleBodyRef = pre;
      rawLogSummaryRef = rawSummary;
      rawLogFoldRef = rawFold;
      rawFold.append(rawSummary, pre);

      consoleCard.append(cHead, resultsHost, rawFold);
    } else {
      consoleBodyRef = null;
      rawLogSummaryRef = null;
      rawLogFoldRef = null;
      resultsBodyRef = null;
    }
    root.append(consoleCard);
  };

  return { startTestRun, attachActiveTestRun, renderExecToolbarAndConsole };
}
