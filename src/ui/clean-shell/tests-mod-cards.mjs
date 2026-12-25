// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-025
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU026
// @scenario S-027
// @scenario S-031
// @design design-studio-ui-architecture
// 测试工作台主区卡片：最小样例试跑面板、首屏脚本与收据摘要卡、验收场景覆盖追踪与端到端用例卡

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import { buildE2eCaseFailureSnippet } from './tests-mod-bugfix.mjs';
import {
  classifyRunItemOutcome,
  sanitizeRealInspectorCopy,
} from '../overview-ui.mjs';
import { mountSampleTrialPanel } from '../stb-ui.mjs';
import { formatTestCaseDisplayId } from '../tri-shell-state.mjs';
import {
  extractErrorCodeAndStatus,
  formatHumanDurationMs,
} from './state-and-tree.mjs';
import { formatDisambiguatedTestScriptDisplay, humanizeTestScriptTitle } from './tests-mod-status.mjs';
import {
  appendRemoteBindingBadge,
  isRemoteNonNodeTestFile,
} from './tests-remote-binding-label.mjs';

export function renderTestsSampleTrialSection({
  doc,
  mk,
  state,
  tsState,
  writable,
  opts,
  onLoadTrials,
  onToast,
  remountTestsIfActive,
}) {
  const trialWrap = mk('div', null, 'st-focus-stack');
  if (tsState.trialError) {
    const errBanner = mk('div', tsState.trialError, 'st-notice-banner is-warn');
    errBanner.setAttribute('data-testid', 'tests-trial-error-banner');
    if (tsState.trialErrorDetail) errBanner.title = t('tests.error_tsstate_trialerrordetail', { trial_error_detail: tsState.trialErrorDetail });
    trialWrap.append(errBanner);
  }
  const trialHost = mk('div');
  mountSampleTrialPanel(trialHost, {
    doc,
    state,
    trialsData: state.trials,
    writable,
    onRunTrial: async (spec, triggerBtn) => {
      if (typeof opts.onRunTrial !== 'function' || tsState.trialRunning) return;
      tsState.trialRunning = true;
      tsState.trialError = null;
      tsState.trialErrorDetail = '';
      remountTestsIfActive();
      try {
        const res = await opts.onRunTrial({ ...spec, hitlConfirmed: true }, triggerBtn);
        if (res?.trial?.trialId) state.rtSelectedTrialId = res.trial.trialId;
        if (res?.stbEntry?.id) state.rtSelectedStbId = res.stbEntry.id;
        if (typeof onLoadTrials === 'function') {
          await Promise.resolve(onLoadTrials()).catch(() => null);
        }
        onToast?.(t('tests.minimal_sample_trial_completed'), { tone: 'emerald' });
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        const noAvailableHost = status === 503 || code === 'NO_AVAILABLE_HOST';
        tsState.trialError = noAvailableHost
          ? t('tests.current_undetected_local_engine_install_claude_code_codex_kimi_code_deepseek_harness_start_trial')
          : (resolveServerMessage(err, 'tests.minimal_sample_trial_failed'));
        tsState.trialErrorDetail = noAvailableHost
          ? `HTTP ${status || 503}${code ? ` ${code}` : ''}`
          : '';
        onToast?.(tsState.trialError, { tone: 'warn' });
      } finally {
        tsState.trialRunning = false;
        remountTestsIfActive();
      }
    },
    onOpenStbTrace: () => {
      tsState.stbOpen = true;
      remountTestsIfActive();
    },
  });
  trialWrap.append(trialHost);
  return trialWrap;
}

export function renderTestsPrimacyScriptsCard({
  doc,
  mk,
  badge,
  testBtn,
  state,
  tsState,
  statusPayload,
  normalizedSuite,
  testFiles,
  effectiveRunItems,
  isFullSuiteValidPass,
  hasHistoricalSftPassOnly,
  writable,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  startTestRun,
}) {
  const primacyCard = mk('section', null, 'st-card real-repo-panel-card');
  primacyCard.setAttribute('data-testid', 'tests-primacy-scripts-summary-card');
  const pHead = mk('div', null, 'st-focus-card-head');
  const pHeadLeft = mk('div', null, 'st-graph-controls');
  pHeadLeft.append(
    mk('strong', t('tests.round_verify_script_testfiles_length_items_history_archived_receipt_effectiverunitems_length_items_traceability', { length: testFiles.length, length_2: effectiveRunItems.length })),
    badge(
      normalizedSuite.summary.executedTotal > 0
        ? (normalizedSuite.summary.skippedCount > 0
          ? t('tests.cards.historical_baseline_skipped', { passed: normalizedSuite.summary.passedCount, total: normalizedSuite.summary.executedTotal, skipped: normalizedSuite.summary.skippedCount })
          : t('tests.cards.historical_baseline', { passed: normalizedSuite.summary.passedCount, total: normalizedSuite.summary.executedTotal }))
        : (testFiles.every(f => f?.runtimeKind === 'python' || /\.py$/i.test(String(f?.path || f || '')))
          ? t('tests.testfiles_length_items_remote_script', { length: testFiles.length })
          : t('tests.testfiles_length_items_script_ready', { length: testFiles.length })),
      normalizedSuite.summary.failedCount > 0 ? 'rose' : (normalizedSuite.summary.skippedCount > 0 ? 'amber' : 'indigo'),
      { withDot: true },
    ),
  );
  const expandAllBtn = testBtn(t('tests.expand_all_testfiles_length_items_script_receipt_details', { length: testFiles.length }), 'tests-primacy-expand-all-btn', 'st-btn st-btn-xs', () => {
    const fold = doc?.querySelector?.('[data-testid="tests-diagnostics-fold"]');
    if (fold) {
      fold.open = true;
      fold.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  });
  pHead.append(pHeadLeft, expandAllBtn);
  primacyCard.append(pHead);

  if (effectiveRunItems.length > 0) {
    const skippedItems = effectiveRunItems.filter(r => classifyRunItemOutcome(r).tone === 'amber' || String(r.disposition || '').includes('skip'));
    const failedItems = effectiveRunItems.filter(r => classifyRunItemOutcome(r).tone === 'rose');
    const passedItems = effectiveRunItems.filter(r => classifyRunItemOutcome(r).tone === 'emerald');
    const recSummaryParts = [t('tests.effectiverunitems_length_items_receipt_passed_passeditems_length_items', { length: effectiveRunItems.length, length_2: passedItems.length })];
    if (skippedItems.length > 0) {
      const rawSkipReason = sanitizeRealInspectorCopy(skippedItems[0]?.reason || skippedItems[0]?.title || t('tests.skipped_by_scope'), state.navState).trim();
      const skipReason = rawSkipReason.length > 72
        ? `${rawSkipReason.slice(0, 72).replace(/[，、；：,\s（(]+$/, '')}…`
        : rawSkipReason;
      recSummaryParts.push(t('tests.skipped_by_scope_skippeditems_length_items_skipreason', { length: skippedItems.length, skip_reason: skipReason }));
    }
    if (failedItems.length > 0) recSummaryParts.push(t('tests.failed_faileditems_length_items', { length: failedItems.length }));
    primacyCard.append(mk('div', recSummaryParts.join(' | '), 'st-muted-xs'));
  }

  if (testFiles.length > 0) {
    const quickList = mk('div', null, 'real-repo-case-list st-primacy-scripts-list');
    testFiles.slice(0, 4).forEach((tf, idx) => {
      const filePath = tf.path || tf.name || '';
      const isRemoteNonNode = isRemoteNonNodeTestFile(tf);
      const isPythonFile = tf.runtimeKind === 'python' || /\.py$/i.test(filePath);
      const tfIdentity = describeDocumentIdentity(filePath, tf.displayTitle || tf.title || '');
      const baseName = filePath.split('/').pop() || filePath;
      const disp = formatDisambiguatedTestScriptDisplay(tf, testFiles, tfIdentity.title !== tf.name ? tfIdentity.title : '');
      const row = mk('div', null, 'list-row');
      row.title = formatEntityHoverTooltip({ title: disp.primaryTitle, path: filePath });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', disp.primaryTitle, 'st-primary-title'),
        ...(isPythonFile ? [badge('Python', 'zinc')] : []),
        ...(disp.showBaseNameMeta ? [mk('span', baseName, 'st-muted-xs')] : []),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      const singleRes = tsState.singleRunResults[filePath] || statusPayload?.scriptStatuses?.[filePath] || null;
      if (isRemoteNonNode) {
        appendRemoteBindingBadge({ badge, target: right, testFile: tf });
        const rr = statusPayload?.remoteReceipt || null;
        const rrFailed = Boolean(rr && (rr.status === 'failed' || Number(rr.failed || 0) > 0));
        const rrVerified = Boolean(rr && rr.verifiedIndirect === true);
        const rrPassed = Boolean(rr && !rrFailed && rr.status === 'passed' && Number(rr.failed || 0) === 0);
        const pyState = rrFailed ? 'failed' : (rrVerified ? 'verified' : (rrPassed ? 'pending' : 'none'));
        const pyBadge = rrFailed
          ? badge(t('tests.remote_measured_failed_items'), 'rose', { withDot: true })
          : (rrVerified
            ? badge(t('tests.remote.certified_passed'), 'indigo', { withDot: true })
            : (rrPassed
              ? badge(t('tests.remote.pending_inflight_partial_passed'), 'amber', { withDot: true })
              : badge(t('tests.import_remote_receipt'), 'zinc')));
        pyBadge.setAttribute('data-remote-state', pyState);
        right.append(pyBadge);
      } else {
        if (tsState.runStatus === 'running' && tsState.runningMode === 'single' && tsState.runningTestFile === filePath) {
          right.append(badge(t('tests.running_ui_3087'), 'indigo', { withDot: true }));
        } else if (singleRes) {
          right.append(badge(
            singleRes.status === 'passed' ? t('tests.passed_formathumandurationms_singleres_durationms', { format_human_duration_ms: formatHumanDurationMs(singleRes.durationMs) }) : t('tests.failed_singleres_exitcode', { exit_code: singleRes.exitCode }),
            singleRes.status === 'passed' ? 'emerald' : 'rose',
            { withDot: true },
          ));
        } else if (isFullSuiteValidPass) {
          right.append(badge(t('tests.full'), 'emerald', { withDot: true }));
        } else if (hasHistoricalSftPassOnly) {
          right.append(badge(t('tests.history_local'), 'zinc'));
        } else {
          right.append(badge(t('tests.local_run'), 'zinc'));
        }
        const singleRunBtn = testBtn(t('tests.single_script_trial'), `tests-primacy-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {
          void startTestRun({ mode: 'single', testFile: filePath });
        }, tsState.runStatus === 'running' || !filePath || !writable);
        if (reviewGateBlocked) {
          singleRunBtn.title = t('tests.runner.review_gate_locked', { count: reviewGateCount || t('tests.runner.review_pending') });
        }
        right.append(singleRunBtn);
      }
      row.append(left, right);
      quickList.append(row);
    });
    primacyCard.append(quickList);
  }
  return primacyCard;
}

function resolveScriptHumanTitle(filePath) {
  const idInfo = describeDocumentIdentity(filePath, '');
  const baseName = String(filePath || '').split('/').pop() || filePath;
  return humanizeTestScriptTitle(filePath, idInfo.title && idInfo.title !== baseName ? idInfo.title : '');
}

function resolveCaseVerificationState({
  linkedTestFiles,
  tsState,
  statusPayload,
  isFullSuiteValidPass,
  hasHistoricalSftPassOnly,
}) {
  if (!Array.isArray(linkedTestFiles) || linkedTestFiles.length === 0) {
    return {
      kind: 'unlinked',
      label: t('tests.unbound_verify_script'),
      tone: 'amber',
      primaryScript: null,
      scriptItems: [],
    };
  }
  const scriptItems = linkedTestFiles.map(fp => {
    const isRunningThis = tsState.runStatus === 'running' && tsState.runningMode === 'single' && tsState.runningTestFile === fp;
    const runRes = tsState.singleRunResults?.[fp] || statusPayload?.scriptStatuses?.[fp] || null;
    const priorPassed = Boolean((runRes && runRes.status === 'passed') || (!runRes && isFullSuiteValidPass));
    let status = 'pending';
    let statusText = t('tests.trial');
    if (isRunningThis) {
      status = 'running';
      statusText = priorPassed ? t('tests.rerun_round') : t('tests.running');
    } else if (runRes) {
      status = runRes.status === 'passed' ? 'passed' : 'failed';
      statusText = runRes.status === 'passed'
        ? t('tests.formathumandurationms_runres_durationms', { format_human_duration_ms: formatHumanDurationMs(runRes.durationMs) })
        : t('tests.failed_exit_code_runres_exitcode_1', { exit_code: runRes.exitCode ?? 1 });
    } else if (isFullSuiteValidPass) {
      status = 'passed';
      statusText = t('tests.full_suite');
    } else if (hasHistoricalSftPassOnly) {
      status = 'historical';
      statusText = t('tests.history');
    }
    return {
      path: fp,
      title: resolveScriptHumanTitle(fp),
      status,
      statusText,
      wasPassed: priorPassed,
    };
  });

  const runningOne = scriptItems.find(s => s.status === 'running');
  if (runningOne) {
    const allRunningOrPassed = scriptItems.every(s => s.status === 'passed' || (s.status === 'running' && s.wasPassed));
    return {
      kind: 'running',
      wasPassed: allRunningOrPassed,
      label: allRunningOrPassed ? t('tests.link_script_trial_round') : t('tests.link_script_trial'),
      tone: 'indigo',
      primaryScript: runningOne.path,
      scriptItems,
    };
  }
  const failedOne = scriptItems.find(s => s.status === 'failed');
  if (failedOne) {
    return { kind: 'failed', label: t('tests.link_script_failed'), tone: 'rose', primaryScript: failedOne.path, scriptItems };
  }
  const allPassed = scriptItems.every(s => s.status === 'passed');
  if (allPassed) {
    const passedLabel = scriptItems.length === 1 && scriptItems[0].statusText.startsWith(t('tests.text_ui_3104'))
      ? t('tests.measured_scriptitems_0_statustext', { script_items: scriptItems[0].statusText })
      : t('tests.local_measured');
    return { kind: 'passed', label: passedLabel, tone: 'emerald', primaryScript: scriptItems[0].path, scriptItems };
  }
  if (scriptItems.some(s => s.status === 'historical')) {
    return {
      kind: 'historical',
      label: t('tests.bound_scriptitems_length_items_script_history', { length: scriptItems.length }),
      tone: 'indigo',
      primaryScript: scriptItems[0].path,
      scriptItems,
    };
  }
  return {
    kind: 'linked',
    label: t('tests.bound_scriptitems_length_items_script_trial', { length: scriptItems.length }),
    tone: 'zinc',
    primaryScript: scriptItems[0].path,
    scriptItems,
  };
}

export function renderTestsE2eSpecsCard({
  mk,
  badge,
  testBtn,
  state,
  tsState,
  statusPayload = null,
  normalizedSuite,
  isFullSuiteValidPass = false,
  hasHistoricalSftPassOnly = false,
  writable,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  onOpenArtifactDoc,
  startTestRun = null,
  opts,
}) {
  const gateLockTip = reviewGateBlocked
    ? t('tests.review_gate_locked_action', { count: reviewGateCount || t('tests.runner.review_pending') })
    : '';
  const isScenarioTraceMode = Boolean(
    normalizedSuite.e2eSpecs.length > 0
    && normalizedSuite.e2eSpecs.every(sp => sp?.isScenarioProjection),
  );

  const specLinksRow = mk('div', null, 'st-graph-controls');
  const specBtnDisambig = computeDisambiguatedLabels(normalizedSuite.e2eSpecs, {
    getTitle: sp => humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || t('tests.verify_spec_note'),
    getId: sp => sp.specId || sp.uid || '',
    getContextHint: sp => extractPathDisambiguator(sp.path || '', sp.specId || ''),
  });
  normalizedSuite.e2eSpecs.forEach((sp, spIdx) => {
    if (sp.path || sp.uid) {
      const dSpec = specBtnDisambig[spIdx];
      const specBtnLabel = dSpec?.fullLabel || humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || t('tests.view_spec');
      const btn = testBtn(
        specBtnLabel,
        `clean-tests-open-spec-${sp.specId || sp.uid}`,
        'st-btn st-btn-xs',
        () => { onOpenArtifactDoc?.({ path: sp.path, uid: sp.uid, code: sp.specId, title: sp.title }); },
      );
      btn.dataset.specId = String(sp.specId || sp.uid || '');
      btn.title = formatEntityHoverTooltip({
        title: dSpec?.title || sp.title || '',
        id: sp.specId || sp.uid || '',
        path: sp.path || '',
      });
      specLinksRow.append(btn);
    }
  });

  const flatCases = [];
  for (const sp of normalizedSuite.e2eSpecs) {
    const cleanSpecName = humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || sp.specId || '';
    for (const c of sp.cases || []) {
      const cleanCaseTitle = stripLeadingMachineIdPrefix(
        String(c.title || c.id || '')
          .replace(/^\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*[:：-]?\s*/i, '')
          .replace(/\s*\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*$/i, '')
          .trim(),
      ) || c.id;
      const rawId = c.id || 'TC';
      const displayCode = formatTestCaseDisplayId(sp, rawId);
      const linkedTestFiles = Array.isArray(c.linkedTestFiles) ? c.linkedTestFiles : [];
      const verMeta = resolveCaseVerificationState({
        linkedTestFiles,
        tsState,
        statusPayload,
        isFullSuiteValidPass,
        hasHistoricalSftPassOnly,
      });
      flatCases.push({
        id: rawId,
        displayCode,
        title: sanitizeRealInspectorCopy(cleanCaseTitle, state.navState),
        isSmoke: String(c.tier || '').toLowerCase() === 'smoke',
        isScenarioOrigin: Boolean(sp.isScenarioProjection || String(c.tier || '') === 'scenario_trace'),
        specTitle: cleanSpecName,
        specPath: c.specPath || sp.path || '',
        linkedTestFiles,
        coverageLinkKind: c.coverageLinkKind || (linkedTestFiles.length > 0 ? 'direct' : 'unlinked'),
        verMeta,
      });
    }
  }
  const flatCasesDisambig = computeDisambiguatedLabels(flatCases, {
    getTitle: c => c.title,
    getId: c => c.displayCode || c.id,
    getContextHint: c => c.specTitle,
  });
  flatCases.forEach((c, idx) => {
    c.isColliding = Boolean(flatCasesDisambig[idx]?.isColliding);
    c.disambigSuffix = flatCasesDisambig[idx]?.disambigSuffix || '';
  });

  const e2eCard = mk('section', null, `st-card real-repo-panel-card${flatCases.length === 0 ? ' is-compact-empty-card' : ''}`);
  e2eCard.setAttribute('data-testid', 'real-repo-e2e-specs-card');
  const e2eHead = mk('div', null, 'st-focus-card-head');
  const e2eHeadLeft = mk('div', null, 'st-graph-controls');
  if (isScenarioTraceMode) {
    const unlinkedCount = flatCases.filter(c => c.verMeta.kind === 'unlinked').length;
    const failedCount = flatCases.filter(c => c.verMeta.kind === 'failed').length;
    const runningCount = flatCases.filter(c => c.verMeta.kind === 'running').length;
    const passedCount = flatCases.filter(c => c.verMeta.kind === 'passed' || (c.verMeta.kind === 'running' && c.verMeta.wasPassed)).length;
    const linkedCount = flatCases.length - unlinkedCount;
    e2eHeadLeft.append(mk('strong', t('tests.acceptance_scenario_coverage_trace_flatcases_length_items_phase', { length: flatCases.length })));
    if (failedCount > 0) {
      e2eHeadLeft.append(badge(t('tests.link_script_failed_failedcount_flatcases_length', { failed_count: failedCount, length: flatCases.length }), 'rose', { withDot: true }));
    } else if (unlinkedCount > 0) {
      e2eHeadLeft.append(badge(t('tests.unbound_script_unlinkedcount_flatcases_length', { unlinked_count: unlinkedCount, length: flatCases.length }), 'amber', { withDot: true }));
    } else if (passedCount === flatCases.length && flatCases.length > 0) {
      if (runningCount > 0) {
        e2eHeadLeft.append(badge(
          isFullSuiteValidPass
            ? t('tests.measured_passedcount_flatcases_length_trial', { passed_count: passedCount, length: flatCases.length })
            : t('tests.link_script_passedcount_flatcases_length_trial', { passed_count: passedCount, length: flatCases.length }),
          'indigo',
          { withDot: true },
        ));
      } else {
        e2eHeadLeft.append(badge(
          isFullSuiteValidPass
            ? t('tests.measured_passedcount_flatcases_length', { passed_count: passedCount, length: flatCases.length })
            : t('tests.link_script_passedcount_flatcases_length_full', { passed_count: passedCount, length: flatCases.length }),
          isFullSuiteValidPass ? 'emerald' : 'amber',
          { withDot: true },
        ));
      }
    } else if (runningCount > 0) {
      e2eHeadLeft.append(badge(
        passedCount > 0
          ? t('tests.link_script_trial_passedcount_flatcases_length', { passed_count: passedCount, length: flatCases.length })
          : t('tests.link_script_trial_total_linkedcount_flatcases_length', { linked_count: linkedCount, length: flatCases.length }),
        'indigo',
        { withDot: true },
      ));
    } else if (hasHistoricalSftPassOnly) {
      e2eHeadLeft.append(badge(t('tests.bound_script_linkedcount_flatcases_length_history', { linked_count: linkedCount, length: flatCases.length }), 'indigo', { withDot: true }));
    } else {
      e2eHeadLeft.append(badge(t('tests.bound_verify_script_linkedcount_flatcases_length', { linked_count: linkedCount, length: flatCases.length }), 'zinc'));
    }
  } else {
    e2eHeadLeft.append(mk('strong', t('tests.acceptance_case_flatcases_length_items', { length: flatCases.length })));
    if (normalizedSuite.summary.smokeCaseCount > 0) {
      e2eHeadLeft.append(badge(t('tests.smoke_normalizedsuite_summary_smokecasecount_full_flatcases_length', { smoke_case_count: normalizedSuite.summary.smokeCaseCount, length: flatCases.length }), 'indigo'));
    }
  }

  const e2eFilterInp = mk('input', null, 'st-input');
  e2eFilterInp.type = 'search';
  e2eFilterInp.style.maxWidth = '240px';
  e2eFilterInp.placeholder = t('tests.scenario_case_script_filter');
  e2eFilterInp.value = tsState.e2eFilterQuery || '';
  e2eFilterInp.hidden = flatCases.length === 0 && !tsState.e2eFilterQuery;
  e2eFilterInp.setAttribute('data-testid', 'tests-e2e-filter-input');
  e2eFilterInp.setAttribute('data-preserve-focus', 'tests-e2e-filter-input');
  e2eHead.append(e2eHeadLeft, e2eFilterInp);
  e2eCard.append(e2eHead);

  if (flatCases.length > 0) {
    const guideText = isScenarioTraceMode
      ? t('tests.scenario_proposal_design_freeze_scenario_check_bound_verify_script_done_measured_human_label_blindwalk')
      : t('tests.phase_verify_spec_verify_smoke_full_coverage_scope_case_view_link_script_run_single_script');
    const guideStrip = mk('div', guideText, 'st-muted-xs st-tests-guidance-strip');
    guideStrip.setAttribute('data-testid', 'tests-scenario-guidance-strip');
    e2eCard.append(guideStrip);
  }

  const e2eListHost = mk('div', null, 'st-wb-section-stack');

  const renderCaseRow = c => {
    const caseKey = c.displayCode || c.id;
    const isExpanded = tsState.expandedCaseId === caseKey;
    const itemWrap = mk('div', null, 'st-case-item-wrap');
    const row = mk('div', null, `list-row st-clickable-row${isExpanded ? ' is-detail-open' : ''}`);
    row.dataset.caseId = caseKey;
    row.dataset.rawCaseId = c.id;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    row.title = formatEntityHoverTooltip({
      title: c.title,
      id: caseKey,
      path: c.specPath || '',
      extra: c.linkedTestFiles.length > 0
        ? t('tests.cards.linked_scripts', { scripts: formatList(c.linkedTestFiles) })
        : t('tests.cards.case_identity', { case_key: caseKey }),
    });

    const left = mk('div', null, 'st-tests-case-main');
    const titleRow = mk('div', null, 'st-focus-title-row');
    const normTitle = String(c.title || '').trim();
    const startsWithCaseKey = Boolean(
      caseKey
      && (normTitle.toLowerCase().startsWith(String(caseKey).toLowerCase())
        || (c.id && normTitle.toLowerCase().startsWith(String(c.id).trim().toLowerCase()))),
    );
    // 仅对业务场景（S-01 等）保留前置编号徽章；E2E 内部用例编号（TC-001 / TC-J-001 等）移入悬停提示与展开详情，避免主视觉裸露（G17）
    const isInternalTestCaseCode = /^TC-(?:[A-Z]+-)?\d+/i.test(String(caseKey || ''));
    if (caseKey && !startsWithCaseKey && !isInternalTestCaseCode) {
      const codeBadge = badge(caseKey, 'zinc');
      codeBadge.className = `${codeBadge.className} st-case-code-badge st-tabular`.trim();
      codeBadge.setAttribute('data-testid', `e2e-case-code-badge-${caseKey}`);
      titleRow.append(codeBadge);
    }
    titleRow.append(mk('span', c.title, 'st-primary-title'));
    if (c.isColliding && c.disambigSuffix) {
      const disHint = mk('span', `（${c.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      titleRow.append(disHint);
    }
    left.append(titleRow);
    if (c.verMeta.scriptItems.length > 0) {
      const firstScriptTitle = c.verMeta.scriptItems[0].title;
      const scriptHint = c.verMeta.scriptItems.length > 1
        ? t('tests.link_verify_script_firstscripttitle_c_vermeta_scriptitems_length_items', { first_script_title: firstScriptTitle, length: c.verMeta.scriptItems.length })
        : t('tests.link_verify_script_firstscripttitle', { first_script_title: firstScriptTitle });
      left.append(mk('div', scriptHint, 'st-muted-xs'));
    }

    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    if (c.isScenarioOrigin) {
      right.append(badge(c.verMeta.label, c.verMeta.tone, { withDot: true }));
    } else {
      right.append(badge(c.isSmoke ? t('tests.smoke') : t('tests.full_regression'), c.isSmoke ? 'emerald' : 'zinc'));
      if (c.verMeta.scriptItems.length > 0) {
        right.append(badge(c.verMeta.label, c.verMeta.tone, { withDot: true }));
      }
    }
    right.append(mk('span', isExpanded ? t('tests.collapse') : t('tests.view_action'), 'st-muted-xs st-row-expand-hint'));
    row.append(left, right);
    row.addEventListener('click', () => {
      tsState.expandedCaseId = tsState.expandedCaseId === caseKey ? null : caseKey;
      renderE2eCasesInPlace();
    });
    itemWrap.append(row);

    if (isExpanded) {
      const detBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
      detBox.setAttribute('data-testid', 'e2e-case-detail-panel');
      detBox.dataset.caseId = caseKey;
      detBox.append(
        mk(
          'div',
          c.isScenarioOrigin
            ? t('tests.source_locate_proposal_design_freeze_scenario_trace_verify_coverage_measured_status_review_requirement')
            : t('tests.cards.spec_and_tier', {
              spec: c.specTitle || t('tests.cards.default_e2e_spec'),
              tier: c.isSmoke ? t('tests.cards.tier_smoke') : t('tests.cards.tier_full'),
            }),
          'st-muted-xs',
        ),
      );
      const linkedBox = mk(
        'div',
        c.verMeta.scriptItems.length > 0
          ? t('tests.cards.script_linkage', { items: formatList(c.verMeta.scriptItems.map(s => `${s.title}（${s.statusText}）`)) })
          : t('tests.coverage_gap_notice_scan_binding_item_automated_verify_script_advisory_tests_coverage'),
        'st-muted-xs',
      );
      linkedBox.setAttribute('data-testid', 'e2e-case-linked-scripts');
      detBox.append(
        linkedBox,
        mk('div', t('tests.blindwalk_automated_script_verify_flow_regression_model_boundary_human_label_blindwalk_supplement_sample_none'), 'st-muted-xs'),
      );

      const isColleagueView = Boolean(
        state?.navState?.entryRole === 'colleague'
        || state?.navState?.previewRole === 'colleague'
        || state?.navState?.consumerLockMode === 'locked_consumer',
      );
      const acts = mk('div', null, 'st-graph-controls');
      if (c.verMeta.scriptItems.length > 0 && typeof startTestRun === 'function') {
        const scriptsToExpose = c.verMeta.scriptItems.slice(0, 3);
        scriptsToExpose.forEach((scriptItem, sIdx) => {
          const btnId = sIdx === 0
            ? `e2e-case-run-script-btn-${caseKey}`
            : `e2e-case-run-script-btn-${caseKey}-${sIdx}`;
          const btnLabel = scriptsToExpose.length === 1
            ? t('tests.trial_link_script')
            : t('tests.trial_scriptitem_title', { title: scriptItem.title });
          const runBtn = testBtn(
            btnLabel,
            btnId,
            'st-btn st-btn-xs',
            () => { void startTestRun({ mode: 'single', testFile: scriptItem.path }); },
            tsState.runStatus === 'running' || !writable,
          );
          runBtn.title = reviewGateBlocked
            ? gateLockTip
            : formatEntityHoverTooltip({ title: scriptItem.title, path: scriptItem.path });
          acts.append(runBtn);
        });
      }
      if (c.specPath) {
        acts.append(
          testBtn(
            c.isScenarioOrigin ? t('tests.view_phase_scenario') : t('tests.open_spec'),
            `e2e-case-open-spec-${caseKey}`,
            'st-btn st-btn-xs',
            () => { onOpenArtifactDoc?.({ path: c.specPath, title: c.specTitle }); },
          ),
        );
      }
      if (!isColleagueView) {
        const caseAnchor = { kind: 'test', uid: `test:${caseKey}`, code: caseKey, path: c.specPath || '', title: c.title };
        const repoKeyNow = state?.repoId || '';
        const failureSnippet = buildE2eCaseFailureSnippet(tsState?.lastParsedResultByRepo?.[repoKeyNow], c);
        const analyzeLabel = c.verMeta.kind === 'failed'
          ? t('tests.agent_failure_reason')
          : (c.verMeta.kind === 'unlinked' ? t('tests.agent_coverage_gap') : t('tests.agent_check_coverage_boundary'));
        const analyzeBtn = testBtn(analyzeLabel, 'e2e-case-analyze-btn', 'st-btn st-btn-xs', () => {
          if (!writable) return;
          opts.onOpenAnchorSession?.({
            anchor: caseAnchor,
            dispatchTier: 'think',
            role: 'clarify',
            title: t('tests.coverage_c_title', { title: c.title }),
            prompt: t('tests.cards.analyze_prompt', {
              title: c.title,
              source: c.specTitle || c.specPath || t('tests.cards.default_acceptance_spec'),
              scripts: formatList(c.linkedTestFiles) || t('tests.cards.no_scripts'),
              failure_snippet: failureSnippet,
            }),
            autoSend: true,
          });
        }, !writable);
        if (reviewGateBlocked) analyzeBtn.title = gateLockTip;
        else if (!writable) analyzeBtn.title = t('tests.current_places_readonly_mode_agent_session');
        analyzeBtn.setAttribute('data-dispatch', 'think');

        const repairLabel = c.verMeta.kind === 'unlinked'
          ? t('tests.scenario_verify_script')
          : (c.verMeta.kind === 'failed' ? t('tests.verify_script') : t('tests.scenario_verify_case'));
        const repairBtn = testBtn(repairLabel, 'e2e-case-repair-btn', 'st-btn st-btn-xs', () => {
          if (!writable) return;
          opts.onOpenAnchorSession?.({
            anchor: caseAnchor,
            dispatchTier: 'exec',
            toolProfile: 'code_and_test',
            role: 'revise',
            title: t('tests.verify_c_title', { title: c.title }),
            prompt: t('tests.cards.repair_prompt', {
              title: c.title,
              source: c.specPath || t('tests.cards.default_acceptance_spec'),
              scripts: formatList(c.linkedTestFiles) || t('tests.cards.new_script_placeholder'),
              failure_snippet: failureSnippet,
            }),
            autoSend: false,
          });
        }, !writable);
        if (reviewGateBlocked) repairBtn.title = gateLockTip;
        else if (!writable) repairBtn.title = t('tests.current_places_readonly_mode_session');
        repairBtn.setAttribute('data-dispatch', 'exec');

        acts.append(analyzeBtn, repairBtn);
      }
      detBox.append(acts);
      itemWrap.append(detBox);
    }
    return itemWrap;
  };

  function renderE2eCasesInPlace() {
    e2eListHost.replaceChildren();
    const q = String(tsState.e2eFilterQuery || '').trim().toLowerCase();
    const filteredCases = q
      ? flatCases.filter(c => {
          const scriptText = c.verMeta.scriptItems.map(s => `${s.title} ${s.path}`).join(' ');
          return `${c.displayCode || ''} ${c.id} ${c.title} ${c.specTitle} ${scriptText}`.toLowerCase().includes(q);
        })
      : flatCases;
    if (flatCases.length === 0) {
      e2eListHost.append(mk('div', t('tests.current_repo_none_verify_case_phase_acceptance_scenario_record'), 'st-muted-xs'));
    } else if (filteredCases.length === 0) {
      e2eListHost.append(mk('div', t('tests.no_current_acceptance_scenario_case'), 'st-muted-xs'));
    } else if (filteredCases.length > 6 && isScenarioTraceMode) {
      const traceBuckets = [
        { baseTitle: t('tests.link_script_failed_ui_3156'), items: [] },
        { baseTitle: t('tests.unbound_verify_script_pending_fill_automated_coverage'), items: [] },
        { baseTitle: t('tests.bound_verify_script_regression_trace'), items: [] },
      ];
      for (const c of filteredCases) {
        if (c.verMeta.kind === 'failed') traceBuckets[0].items.push(c);
        else if (c.verMeta.kind === 'unlinked') traceBuckets[1].items.push(c);
        else traceBuckets[2].items.push(c);
      }
      const cnNums = [t('tests.cards.ordinal_1'), t('tests.cards.ordinal_2'), t('tests.cards.ordinal_3')];
      let visGroupIdx = 0;
      for (const bk of traceBuckets) {
        if (bk.items.length === 0) continue;
        const grp = mk('div', null, 'st-e2e-group-box');
        const gHead = mk('div', null, 'st-e2e-group-title');
        gHead.append(mk('strong', t('tests.cards.group_heading', { ordinal: cnNums[visGroupIdx] || '', title: bk.baseTitle })), mk('span', t('tests.cards.count_items', { count: bk.items.length }), 'st-muted-xs st-tabular'));
        visGroupIdx += 1;
        grp.append(gHead);
        for (const c of bk.items) grp.append(renderCaseRow(c));
        e2eListHost.append(grp);
      }
    } else if (filteredCases.length > 6) {
      const buckets = [
        { baseTitle: t('tests.mount_engine_config_privacy_protect'), items: [] },
        { baseTitle: t('tests.requirement_graph_traceability_task_collab'), items: [] },
        { baseTitle: t('tests.isolated_trial_blindwalk_label_security_publish'), items: [] },
      ];
      for (const c of filteredCases) {
        const hay = `${c.id} ${c.title} ${c.specTitle}`;
        if (/(?:首次|接入|冷启动|导览|向导|新建|导入|引擎|密钥|防泄密|脱敏|隐私|J1|J3|TC-001|TC-002|TC-003|TC-011|TC-013)/i.test(hay)) {
          buckets[0].items.push(c);
        } else if (/(?:需求|查重|图谱|拓扑|切片|审阅|澄清|编排|会话|任务|指纹|J2|J5|J6|J8|TC-004|TC-006|TC-007|TC-008|TC-009|TC-012|TC-015|TC-016|TC-018)/i.test(hay)) {
          buckets[1].items.push(c);
        } else {
          buckets[2].items.push(c);
        }
      }
      const cnNums = [t('tests.cards.ordinal_1'), t('tests.cards.ordinal_2'), t('tests.cards.ordinal_3'), t('tests.cards.ordinal_4')];
      let visGroupIdx = 0;
      for (const bk of buckets) {
        if (bk.items.length === 0) continue;
        const grp = mk('div', null, 'st-e2e-group-box');
        const gHead = mk('div', null, 'st-e2e-group-title');
        gHead.append(mk('strong', t('tests.cards.group_heading', { ordinal: cnNums[visGroupIdx] || '', title: bk.baseTitle })), mk('span', t('tests.cards.count_items', { count: bk.items.length }), 'st-muted-xs st-tabular'));
        visGroupIdx += 1;
        grp.append(gHead);
        for (const c of bk.items) grp.append(renderCaseRow(c));
        e2eListHost.append(grp);
      }
    } else {
      const flatList = mk('div', null, 'real-repo-case-list');
      for (const c of filteredCases) flatList.append(renderCaseRow(c));
      e2eListHost.append(flatList);
    }
  }

  e2eFilterInp.addEventListener('input', () => {
    tsState.e2eFilterQuery = e2eFilterInp.value;
    renderE2eCasesInPlace();
  });
  renderE2eCasesInPlace();
  e2eCard.append(e2eListHost);
  return { e2eCard, specLinksRow };
}
