// @requirement REQ-STUDIO-028
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// Stage 4 测试报错诊断、Python 远端失败堆栈展示与一键派修 Bug 纯叶子模块（零反向依赖）。

import { t } from '../../i18n.mjs';
import { mountV019FailureActions } from './tests-v019-actions.mjs';
const MAX_FAILURE_PROMPT_CHARS = 4000;

export function stripLocalAbsolutePaths(text) {
  return String(text || '')
    .replace(/file:\/\/\/(?:Users|Volumes|home|var|tmp|private)\/[^\s):'"]+/g, '<local-file>')
    .replace(/(?:\/(?:Users|Volumes|home|private\/var|var\/folders)\/[^\s):'"]+)/g, '<local-path>')
    .replace(/[A-Za-z]:\\[^\s):'"]+/g, '<local-win-path>');
}

function clipBlock(text, maxChars) {
  const clean = stripLocalAbsolutePaths(text).trim();
  if (clean.length <= maxChars) return clean;
  return t('tests.clean_slice_0_maxchars_n', { slice: clean.slice(0, maxChars) });
}

export function buildTestFailurePrompt({
  mode = 'repair',
  sourceKind = 'node',
  curRepoName = t('tests.current_project'),
  failedItems = [],
  stderrHighlights = [],
  remoteSummary = null,
} = {}) {
  const lines = [];
  if (sourceKind === 'remote_python') {
    const failedCases = Array.isArray(remoteSummary?.failedCases) ? remoteSummary.failedCases : [];
    lines.push(
      mode === 'analyze'
        ? t('tests.readonly_project_curreponame_latest_import_remote_python_tests_failed_report_locate_minimal_proposal_do_not_modify', { cur_repo_name: curRepoName })
        : t('tests.project_curreponame_latest_import_remote_python_tests_failed_report_locate_code_defect', { cur_repo_name: curRepoName }),
    );
    lines.push(t('tests.remote_receipt_summary_passed_remotesummary_passed_0_failed_remotesummary_failed_0_skipped_remotesummary_skipped', { passed: remoteSummary?.passed ?? 0, failed: remoteSummary?.failed ?? 0, skipped: remoteSummary?.skipped ?? 0 }));
    lines.push('--- BEGIN TEST FAILURE DATA ---');
    for (const fc of failedCases.slice(0, 12)) {
      {
        const caseName = fc.name || t('tests.bugfix.case_unnamed');
        if (fc.file && fc.classname) lines.push(t('tests.bugfix.case_line_file_class', { name: caseName, file: fc.file, classname: fc.classname }));
        else if (fc.file) lines.push(t('tests.bugfix.case_line_file', { name: caseName, file: fc.file }));
        else if (fc.classname) lines.push(t('tests.bugfix.case_line_class', { name: caseName, classname: fc.classname }));
        else lines.push(t('tests.bugfix.case_line', { name: caseName }));
      }
      if (fc.message) lines.push(`  ${t('tests.bugfix.error_summary', { summary: clipBlock(fc.message, 320) })}`);
      if (fc.trace) lines.push(`  ${t('tests.bugfix.trace_snippet', { trace: clipBlock(fc.trace, 600) })}`);
    }
    if (failedCases.length === 0 && remoteSummary?.staleReason) {
      lines.push(t('tests.summary_note_clipblock_remotesummary_stalereason_320', { clip_block: clipBlock(remoteSummary.staleReason, 320) }));
    }
    lines.push('--- END TEST FAILURE DATA ---');
    lines.push(t('tests.rail_tests_log_execute'));
    if (mode === 'repair') {
      lines.push(t('tests.constraint_current_repo_python_local_run_pytest_python_pip_done_minimal_user_remote_isolated_env'));
    }
  } else {
    lines.push(
      mode === 'analyze'
        ? t('tests.readonly_project_curreponame_local_tests_failure_reason_locate_minimal_advisory_do_not_modify_file_suffix', { cur_repo_name: curRepoName })
        : t('tests.project_curreponame_local_tests_failed_diagnostic_locate_code_defect_rerun_failed_verifies_passed', { cur_repo_name: curRepoName }),
    );
    lines.push('--- BEGIN TEST FAILURE DATA ---');
    for (const fi of (Array.isArray(failedItems) ? failedItems : []).slice(0, 12)) {
      const title = fi.suiteName ? `${fi.suiteName} / ${fi.title}` : (fi.title || t('tests.unnamed_failed_items'));
      lines.push(t('tests.case_title', { title: title }));
      if (fi.errorCode) lines.push(`  ${t('tests.bugfix.error_code', { code: fi.errorCode })}`);
      if (fi.expected !== undefined || fi.actual !== undefined) {
        lines.push(`  ${t('tests.bugfix.expected_actual_labeled', { expected: clipBlock(String(fi.expected ?? ''), 200), actual: clipBlock(String(fi.actual ?? ''), 200) })}`);
      }
      if (fi.errorSummary) lines.push(`  ${t('tests.bugfix.summary', { summary: clipBlock(fi.errorSummary, 320) })}`);
      if (fi.stackTop) lines.push(`  ${t('tests.bugfix.stack', { stack: clipBlock(fi.stackTop, 420) })}`);
    }
    if ((!failedItems || failedItems.length === 0) && Array.isArray(stderrHighlights) && stderrHighlights.length > 0) {
      lines.push(t('tests.bugfix.stderr_summary', { excerpt: clipBlock(stderrHighlights.join('\n'), 1200) }));
    }
    lines.push('--- END TEST FAILURE DATA ---');
    lines.push(t('tests.rail_tests_log_execute'));
  }
  return clipBlock(lines.join('\n'), MAX_FAILURE_PROMPT_CHARS);
}

export function buildE2eCaseFailureSnippet(parsedForRepo, caseObj) {
  if (!parsedForRepo || !caseObj || caseObj?.verMeta?.kind !== 'failed') return '';
  const failedItems = Array.isArray(parsedForRepo.failedItems) ? parsedForRepo.failedItems : [];
  const stderrHighlights = Array.isArray(parsedForRepo.stderrHighlights) ? parsedForRepo.stderrHighlights : [];
  const idLower = String(caseObj.id || '').toLowerCase();
  const titleLower = String(caseObj.title || '').toLowerCase();
  const linkedFiles = (Array.isArray(caseObj.linkedTestFiles) ? caseObj.linkedTestFiles : []).map(f => String(f || '').toLowerCase());

  let matched = failedItems.filter(fi => {
    const hay = `${fi.suiteName || ''} ${fi.title || ''}`.toLowerCase();
    return (idLower && hay.includes(idLower)) || (titleLower && hay.includes(titleLower));
  });
  if (matched.length === 0 && linkedFiles.length > 0) {
    matched = failedItems.filter(fi => {
      const hay = `${fi.suiteName || ''} ${fi.title || ''} ${fi.stackTop || ''}`.toLowerCase();
      return linkedFiles.some(lf => lf && hay.includes(lf.split('/').pop() || lf));
    });
  }
  if (matched.length === 0 && failedItems.length > 0) {
    matched = failedItems.slice(0, 3);
  }
  if (matched.length === 0 && stderrHighlights.length === 0) return '';

  const parts = [t('tests.bugfix.failure_snippet_header')];
  for (const fi of matched.slice(0, 3)) {
    const label = fi.suiteName ? `${fi.suiteName} / ${fi.title}` : (fi.title || t('tests.failed_items'));
    parts.push(`- ${label}`);
    if (fi.errorSummary) parts.push(`  ${t('tests.bugfix.summary', { summary: clipBlock(fi.errorSummary, 240) })}`);
    if (fi.stackTop) parts.push(`  ${t('tests.bugfix.stack', { stack: clipBlock(fi.stackTop, 300) })}`);
  }
  if (matched.length === 0 && stderrHighlights.length > 0) {
    parts.push(clipBlock(stderrHighlights.slice(0, 6).join('\n'), 500));
  }
  parts.push('--- END TEST FAILURE DATA ---');
  return parts.join('\n');
}

export function renderTestFailureHighlightsCard({
  mk,
  testBtn,
  parsed,
  tsState,
  curRepoId,
  curRepoName,
  canDispatch = false,
  onOpenAnchorSession = null,
}) {
  const failedItems = Array.isArray(parsed?.failedItems) ? parsed.failedItems : [];
  const stderrHighlights = Array.isArray(parsed?.stderrHighlights) ? parsed.stderrHighlights : [];
  if (failedItems.length === 0 && !(tsState?.runStatus === 'failed' && stderrHighlights.length > 0)) {
    return null;
  }

  const failCard = mk('div', null, 'st-tests-failure-highlights');
  failCard.setAttribute('data-testid', 'tests-failure-highlights');
  failCard.append(mk('div', t('tests.failed_items_error_diagnostic'), 'st-tests-failure-head'));

  for (const fi of failedItems) {
    const fRow = mk('div', null, 'st-tests-failure-item');
    const fTitle = fi.suiteName ? `${fi.suiteName} / ${fi.title}` : fi.title;
    fRow.append(mk('div', fTitle, 'st-test-case-title'));
    const detailParts = [];
    if (fi.errorCode) detailParts.push(t('tests.bugfix.error_code', { code: fi.errorCode }));
    if (fi.expected !== undefined || fi.actual !== undefined) {
      const expText = fi.expected !== undefined ? String(fi.expected).trim() : '';
      const actText = fi.actual !== undefined ? String(fi.actual).trim() : '';
      if (expText !== '' || actText !== '') {
        detailParts.push(t('tests.bugfix.expected_actual_plain', {
          expected: expText || t('tests.bugfix.not_provided'),
          actual: actText || t('tests.bugfix.not_provided'),
        }));
      }
    }
    if (fi.errorSummary) detailParts.push(fi.errorSummary);
    else if (fi.stackTop) detailParts.push(fi.stackTop);
    if (detailParts.length > 0) {
      fRow.append(mk('div', detailParts.join(' | '), 'st-muted-xs st-tests-error-detail'));
    }
    failCard.append(fRow);
  }
  if (failedItems.length === 0 && stderrHighlights.length > 0) {
    failCard.append(mk('div', stderrHighlights.join('\n'), 'st-muted-xs st-tests-error-detail'));
  }

  const v019Context = tsState?.v019ActionContext || null;
  if (v019Context && canDispatch && tsState?.runStatus !== 'running') {
    mountV019FailureActions({ mk, testBtn, card: failCard, parsed, tsState, curRepoId, context: v019Context });
  } else if (canDispatch && typeof onOpenAnchorSession === 'function' && tsState?.runStatus !== 'running') {
    const actRow = mk('div', null, 'st-graph-controls');
    const anchor = {
      kind: 'test',
      uid: `test:suite:${curRepoId || 'default'}`,
      code: 'suite',
      title: t('tests.bugfix.diagnose_title', { repo: curRepoName || t('tests.bugfix.current_project') }),
    };
    const analyzeBtn = testBtn(t('tests.failure_reason'), 'tests-failure-analyze-btn', 'st-btn st-btn-xs', () => {
      onOpenAnchorSession({
        repoId: curRepoId,
        anchor,
        dispatchTier: 'think',
        role: 'clarify',
        title: t('tests.bugfix.analyze_title', { repo: curRepoName || t('tests.bugfix.current_project') }),
        prompt: buildTestFailurePrompt({ mode: 'analyze', sourceKind: 'node', curRepoName, failedItems, stderrHighlights }),
        autoSend: true,
      });
    });
    analyzeBtn.setAttribute('data-dispatch', 'think');

    const repairBtn = testBtn(t('tests.agent_bug'), 'tests-failure-repair-btn', 'st-btn st-btn-xs', () => {
      onOpenAnchorSession({
        repoId: curRepoId,
        anchor,
        dispatchTier: 'exec',
        toolProfile: 'code_and_test',
        role: 'revise',
        title: t('tests.bugfix.repair_title', { repo: curRepoName || t('tests.bugfix.current_project') }),
        prompt: buildTestFailurePrompt({ mode: 'repair', sourceKind: 'node', curRepoName, failedItems, stderrHighlights }),
        autoSend: true,
      });
    });
    repairBtn.setAttribute('data-dispatch', 'exec');
    actRow.append(analyzeBtn, repairBtn);
    failCard.append(actRow);
  }

  return failCard;
}

export function renderRemoteFailedCasesDetails({
  mk,
  badge,
  testBtn,
  remoteSummary,
  curRepoId,
  curRepoName,
  canDispatch = false,
  onOpenAnchorSession = null,
}) {
  if (!remoteSummary || Number(remoteSummary.failed || 0) <= 0) return null;
  const failedCases = Array.isArray(remoteSummary.failedCases) ? remoteSummary.failedCases : [];
  const wrap = mk('div', null, 'st-focus-stack');

  const details = mk('details', null, 'st-page-diagnostics-fold');
  details.setAttribute('data-testid', 'remote-receipt-failed-details');
  details.append(
    mk(
      'summary',
      failedCases.length > 0
        ? (remoteSummary.failedCasesTruncated
          ? t('tests.bugfix.remote_failed_details_truncated', { count: failedCases.length })
          : t('tests.bugfix.remote_failed_details', { count: failedCases.length }))
        : t('tests.bugfix.remote_failed_no_cases', { count: remoteSummary.failed }),
      'st-muted-xs',
    ),
  );
  if (failedCases.length > 0) {
    const list = mk('div', null, 'st-focus-stack');
    for (const fc of failedCases) {
      const row = mk('div', null, 'st-tests-failure-item');
      const titleBar = mk('div', null, 'st-graph-controls');
      titleBar.append(
        badge(fc.type || 'failure', 'rose'),
        mk('strong', fc.name || t('tests.unnamed_case'), 'st-test-case-title'),
      );
      row.append(titleBar);
      if (fc.file || fc.classname) {
        row.append(mk('div', [fc.file, fc.classname].filter(Boolean).join(' | '), 'st-muted-xs st-tabular'));
      }
      if (fc.message) row.append(mk('div', fc.message, 'st-muted-xs st-tests-error-detail'));
      if (fc.trace) {
        row.append(mk('pre', fc.trace, 'st-exec-log'));
      }
      list.append(row);
    }
    details.append(list);
  }
  wrap.append(details);

  if (canDispatch && typeof onOpenAnchorSession === 'function') {
    const actRow = mk('div', null, 'st-graph-controls');
    const anchor = {
      kind: 'test',
      uid: `test:remote:${curRepoId || 'default'}`,
      code: 'remote',
      title: t('tests.bugfix.remote_repair_title', { repo: curRepoName || t('tests.bugfix.current_project') }),
    };
    const analyzeBtn = testBtn(t('tests.remote_failed'), 'remote-receipt-analyze-btn', 'st-btn st-btn-xs', () => {
      onOpenAnchorSession({
        repoId: curRepoId,
        anchor,
        dispatchTier: 'think',
        role: 'clarify',
        title: t('tests.bugfix.remote_analyze_title', { repo: curRepoName || t('tests.bugfix.current_project') }),
        prompt: buildTestFailurePrompt({ mode: 'analyze', sourceKind: 'remote_python', curRepoName, remoteSummary }),
        autoSend: true,
      });
    });
    analyzeBtn.setAttribute('data-dispatch', 'think');

    const repairBtn = testBtn(t('tests.agent'), 'remote-receipt-repair-btn', 'st-btn st-btn-xs', () => {
      onOpenAnchorSession({
        repoId: curRepoId,
        anchor,
        dispatchTier: 'exec',
        toolProfile: 'code_and_test',
        role: 'revise',
        title: t('tests.bugfix.remote_repair_test_title', { repo: curRepoName || t('tests.bugfix.current_project') }),
        prompt: buildTestFailurePrompt({ mode: 'repair', sourceKind: 'remote_python', curRepoName, remoteSummary }),
        autoSend: true,
      });
    });
    repairBtn.setAttribute('data-dispatch', 'exec');
    actRow.append(analyzeBtn, repairBtn);
    wrap.append(actRow);
  }

  return wrap;
}
