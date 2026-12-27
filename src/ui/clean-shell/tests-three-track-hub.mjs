// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段 ④ 三轨验证总控：自动化阻断项与原生多模态双轨核收，冻结实拍指纹并结构化回写

import { t, resolveServerMessage } from '../../i18n.mjs';
import { applyReadOnlyLockToButton } from './shared-dom.mjs';
function mapTrack1Badge(t1, isHydrating, isFullSuiteValidPass) {
  if (isHydrating) return { label: t('tests.syncing'), tone: 'zinc' };
  const status = t1?.status || (isFullSuiteValidPass ? 'passed' : 'pending');
  switch (status) {
    case 'passed': return { label: t('tests.passed'), tone: 'emerald' };
    case 'failed': return { label: t('tests.failed'), tone: 'rose' };
    case 'visual_stale': return { label: t('tests.expired'), tone: 'amber' };
    case 'visual_pending': return { label: t('tests.pending_fill'), tone: 'amber' };
    case 'tests_dirty': return { label: t('tests.code_change_rerun'), tone: 'amber' };
    default: return { label: t('tests.pending_run'), tone: 'zinc' };
  }
}

function mapTrack2Badge(t2, wuStatus, isHydrating) {
  if (isHydrating) return { label: t('tests.syncing'), tone: 'zinc' };
  if (wuStatus?.enabled) {
    if (wuStatus.errorCode === 'CONFIG_ERROR' || wuStatus.blocked) return { label: t('tests.auto_walkthrough_pending'), tone: 'rose' };
    if (wuStatus.evidenceStale) return { label: t('tests.code_updated_pending_review'), tone: 'amber' };
  }
  switch (t2?.status) {
    case 'passed': return { label: t('tests.passed'), tone: 'emerald' };
    case 'needs_fix': return { label: t('tests.text_ui_2546'), tone: 'rose' };
    case 'stale': return { label: t('tests.code_screenshot_update_pending_review'), tone: 'amber' };
    case 'no_frames': return { label: t('tests.snapshot_screenshot'), tone: 'zinc' };
    default: return { label: t('tests.walkthrough'), tone: 'zinc' };
  }
}

function mapTrack3Badge(t3, isHydrating) {
  if (isHydrating) return { label: t('tests.syncing'), tone: 'zinc' };
  switch (t3?.status) {
    case 'passed': return { label: t('tests.passed'), tone: 'emerald' };
    case 'needs_fix': return { label: t('tests.rework'), tone: 'rose' };
    case 'stale': return { label: t('tests.code_screenshot_update_pending_review'), tone: 'amber' };
    case 'no_frames': return { label: t('tests.snapshot_screenshot'), tone: 'zinc' };
    default: return { label: t('tests.pending_review'), tone: 'zinc' };
  }
}

const REVIEW_SUMMARY_KEYS = Object.freeze({
  base: 'tests.hub.review_summary',
  stale: 'tests.hub.review_summary_stale',
  host: 'tests.hub.review_summary_host',
  note: 'tests.hub.review_summary_note',
  stale_host: 'tests.hub.review_summary_stale_host',
  stale_note: 'tests.hub.review_summary_stale_note',
  host_note: 'tests.hub.review_summary_host_note',
  stale_host_note: 'tests.hub.review_summary_stale_host_note',
});

function formatReviewSummaryText(record, stale, emptyText) {
  if (!record) return emptyText;
  const verdictText = record.verdict === 'passed' ? t('tests.hub.verdict_passed') : t('tests.hub.verdict_needs_fix');
  const counts = `P0 ${record.p0Count} / P1 ${record.p1Count} / P2 ${record.p2Count}`;
  const hasStale = Boolean(stale);
  const hasHost = Boolean(record.hostId && record.nativeMultimodal);
  const hasNote = Boolean(record.summary);
  const combo = hasStale && hasHost && hasNote ? 'stale_host_note'
    : hasStale && hasHost ? 'stale_host'
    : hasStale && hasNote ? 'stale_note'
    : hasHost && hasNote ? 'host_note'
    : hasStale ? 'stale'
    : hasHost ? 'host'
    : hasNote ? 'note'
    : 'base';
  return t(REVIEW_SUMMARY_KEYS[combo], {
    verdict: verdictText,
    counts,
    host: record.hostId || '',
    summary: record.summary || '',
  });
}

function formatAssignmentText(assignment) {
  if (!assignment || assignment.status !== 'dispatched') return '';
  return t('tests.dispatch_assignment_assignmentid_slice_0_8_freeze_assignment_framemanifest_length_0_frame_host_structured', { slice: assignment.assignmentId.slice(0, 8), length: assignment.frameManifest?.length || 0 });
}

function reviewVerdictText(record) {
  return record?.verdict === 'passed' ? t('tests.passed') : t('tests.rework_passed');
}

function buildReviewDiscussionPrompt(trackKey, label, record) {
  const findings = Array.isArray(record.findings) ? record.findings.slice() : [];
  const rank = { P0: 0, P1: 1, P2: 2 };
  findings.sort((a, b) => (rank[a?.severity] ?? 9) - (rank[b?.severity] ?? 9));
  const lines = [
    t('tests.studio_verify_hub_copies_passed_report_proposal_change_code_artifact_confirm_proposal_enter_round'),
    '',
    t('tests.hub.discussion_report_line', {
      label: label,
      track_key: trackKey,
      assignment_id: record.assignmentId || t('tests.hub.unknown'),
      verdict: reviewVerdictText(record),
    }),
    t('tests.p0_record_p0count_p1_record_p1count_p2_record_p2count', { p0_count: record.p0Count, p1_count: record.p1Count, p2_count: record.p2Count }),
    t('tests.hub.discussion_skill_line', {
      skill: record.skillId || t('tests.hub.not_recorded'),
      sha: record.skillSha256 || t('tests.hub.not_recorded'),
    }),
    t('tests.hub.discussion_summary_line', { summary: record.summary || t('tests.hub.none') }),
    '',
    t('tests.findings_length_items', { length: findings.length }),
    ...(findings.length
      ? findings.map(f => t('tests.hub.finding_bullet', {
        severity: f.severity || 'P2',
        state: f.stateId || t('tests.hub.unknown_state'),
        summary: f.summary || '',
      }))
      : [t('tests.hub.no_findings_bullet')]),
    '',
    t('tests.x_1_2_advisory_deferred_3_update_requirement_design_tests_artifact_4_items_verify_rerun'),
  ];
  return lines.join('\n');
}

function renderReviewReport({ trackKey, label, record, tsState, mk, badge, testBtn, writable, curRepoId, onOpenAnchorSession }) {
  const details = mk('details', null, 'st-three-track-report');
  details.setAttribute('data-testid', `three-track-report-${trackKey}`);
  details.setAttribute('data-preserve-key', `three-track-report-${trackKey}`);
  details.title = t('tests.hub.report_diagnostic_files_title');
  tsState.threeTrackReportOpen = tsState.threeTrackReportOpen || {};
  if (tsState.threeTrackReportOpen[trackKey]) details.open = true;
  details.addEventListener('toggle', () => { tsState.threeTrackReportOpen[trackKey] = Boolean(details.open); });
  const findings = Array.isArray(record.findings) ? record.findings.slice() : [];
  const rank = { P0: 0, P1: 1, P2: 2 };
  findings.sort((a, b) => (rank[a?.severity] ?? 9) - (rank[b?.severity] ?? 9));
  details.append(mk('summary', t('tests.hub.report_summary_line', {
    label: label,
    verdict: reviewVerdictText(record),
    p0: record.p0Count,
    p1: record.p1Count,
    p2: record.p2Count,
  }), 'st-three-track-report-summary'));
  const body = mk('div', null, 'st-three-track-report-body');
  body.append(mk('div', t('tests.hub.report_meta_line', {
    host: record.hostId || t('tests.hub.unknown'),
    skill: record.skillId || t('tests.hub.not_recorded'),
    sha_short: String(record.skillSha256 || '').slice(0, 12),
    recorded_at: record.recordedAt || t('tests.hub.unknown'),
  }), 'st-muted-xs'));
  if (record.summary) body.append(mk('p', record.summary, 'st-three-track-report-abstract'));
  if (findings.length === 0) {
    body.append(mk('div', t('tests.report_none'), 'st-muted-xs'));
  } else {
    const list = mk('ul', null, 'st-three-track-finding-list');
    for (const finding of findings) {
      const row = mk('li', null, 'st-three-track-finding');
      row.append(badge(finding.severity || 'P2', finding.severity === 'P0' ? 'rose' : (finding.severity === 'P1' ? 'amber' : 'zinc')));
      const text = mk('div', null, 'st-three-track-finding-text');
      text.append(mk('strong', finding.stateId || t('tests.unknown_status'), 'st-three-track-finding-state'));
      text.append(mk('span', finding.summary || '', 'st-three-track-finding-summary'));
      row.append(text);
      list.append(row);
    }
    body.append(list);
  }
  const canDiscuss = Boolean(writable && typeof onOpenAnchorSession === 'function' && record.verdict !== 'passed');
  if (canDiscuss) {
    const btn = testBtn(t('tests.ai_proposal'), `three-track-${trackKey === 'track2' ? 't2' : 't3'}-discuss-btn`, 'st-btn st-btn-xs', () => {
      void onOpenAnchorSession({
        repoId: curRepoId,
        anchor: { kind: 'verify', uid: `three-track:${trackKey}:${record.assignmentId}:discussion`, title: t('tests.label_report', { label: label }) },
        dispatchTier: 'think',
        role: 'clarify',
        hostId: 'kimi-code',
        forceNew: true,
        autoSend: true,
        title: t('tests.proposal_label', { label: label }),
        prompt: buildReviewDiscussionPrompt(trackKey, label, record),
      });
    });
    btn.setAttribute('data-testid', `three-track-${trackKey === 'track2' ? 't2' : 't3'}-discuss-btn`);
    body.append(mk('div', t('tests.session_copies_report_proposal_code'), 'st-muted-xs'));
    const act = mk('div', null, 'st-three-track-actions');
    act.append(btn);
    body.append(act);
  }
  details.append(body);
  return details;
}


export function renderThreeTrackVerificationConsole({
  mk,
  badge,
  testBtn,
  tsState,
  curRepoId,
  writable,
  testFiles,
  isHydrating,
  isFullSuiteValidPass,
  threeTrackSummary,
  readonlyLocked = null,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  actionButtonEls,
  wuStatus,
  wuPanelEl,
  apiPost,
  onToast,
  onRefreshRepo,
  onOpenAnchorSession,
  fetchTestsStatus,
  remountTestsIfActive,
}) {
  const tt = threeTrackSummary || {};
  const t1 = tt.track1 || {};
  const t2 = tt.track2 || {};
  const t3 = tt.track3 || {};
  const rawT1Badge = mapTrack1Badge(t1, isHydrating, isFullSuiteValidPass);
  const t1Badge = reviewGateBlocked && t1.status === 'passed' && !isHydrating
    ? { label: t('tests.hub.historical_baseline_badge'), tone: 'zinc' }
    : rawT1Badge;
  const t2Badge = mapTrack2Badge(t2, wuStatus, isHydrating);
  const t3Badge = mapTrack3Badge(t3, isHydrating);
  const isReadOnlyLocked = typeof readonlyLocked === 'boolean' ? readonlyLocked : Boolean(!writable && !reviewGateBlocked);
  const readonlyActionTip = t('tests.readonly_locked_action_tip');
  const gateLockTip = reviewGateBlocked
    ? t('tests.hub.review_gate_locked_dispatch', { count: reviewGateCount || t('tests.runner.review_pending') })
    : '';

  const section = mk('section', null, 'st-card st-wb-panel-card st-three-track-hub');
  section.setAttribute('data-testid', 'tests-action-toolbar');
  const hub = mk('div', null, 'st-three-track-hub');
  hub.setAttribute('data-testid', 'tests-three-track-hub');

  const head = mk('div', null, 'st-three-track-head');
  const headLeft = mk('div', null, 'st-focus-title-row');
  headLeft.append(
    mk('strong', t('tests.verify_hub_three_track_view')),
    mk('span', t('tests.walkthrough_review_all_binding_current_source_snapshot_frame'), 'st-muted-xs'),
  );
  const headRight = mk('div', null, 'st-three-track-badges');
  headRight.append(
    badge(t('tests.script_t1badge_label', { label: t1Badge.label }), t1Badge.tone, { withDot: true }),
    badge(t('tests.walkthrough_t2badge_label', { label: t2Badge.label }), t2Badge.tone),
    badge(t('tests.review_t3badge_label', { label: t3Badge.label }), t3Badge.tone),
  );
  head.append(headLeft, headRight);
  hub.append(head);
  if (isReadOnlyLocked) {
    const roHint = mk('div', t('tests.readonly_locked_hub_hint'), 'st-notice-banner is-info st-muted-xs');
    roHint.setAttribute('data-testid', 'tests-three-track-readonly-hint');
    hub.append(roHint);
  }

  tsState.threeTrackDispatchBusy ??= {};
  const launchMultimodalReview = async trackKey => {
    if (!writable || tsState.threeTrackDispatchBusy[trackKey] || typeof apiPost !== 'function' || typeof onOpenAnchorSession !== 'function') return;
    tsState.threeTrackDispatchBusy[trackKey] = true;
    remountTestsIfActive();
    try {
      const out = await apiPost('/api/studio/tests/three-track-dispatch', { repo: curRepoId, track: trackKey });
      const isWalkthrough = trackKey === 'track2';
      const assignmentHostId = typeof out.assignment?.hostId === 'string' && out.assignment.hostId.trim()
        ? out.assignment.hostId.trim()
        : 'kimi-code';
      await onOpenAnchorSession({
        anchor: {
          kind: 'verify',
          uid: `three-track:${trackKey}:${out.assignment.assignmentId}`,
          title: isWalkthrough ? t('tests.onboarding_walkthrough') : t('tests.ui_none'),
        },
        dispatchTier: 'think',
        role: 'review',
        hostId: assignmentHostId,
        forceNew: true,
        autoSend: true,
        title: isWalkthrough ? t('tests.onboarding_walkthrough_review') : t('tests.ui_none_independent_review'),
        prompt: out.prompt,
      });
      onToast?.(t('tests.freeze_latest_snapshot_frame_dispatch_review'), { tone: 'emerald' });
      fetchTestsStatus?.(true);
      await onRefreshRepo?.();
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'tests.dispatch_review_failed'), { tone: 'warn' });
    } finally {
      tsState.threeTrackDispatchBusy[trackKey] = false;
      remountTestsIfActive();
    }
  };

  const grid = mk('div', null, 'st-three-track-grid');
  const col1 = mk('div', null, 'st-three-track-col');
  col1.setAttribute('data-testid', 'three-track-col-1');
  const c1Head = mk('div', null, 'st-three-track-col-head');
  const c1Badges = mk('div', null, 'st-three-track-badges');
  c1Badges.append(badge(t('tests.publish_passed'), 'indigo'), badge(t1Badge.label, t1Badge.tone, { withDot: true }));
  c1Head.append(mk('div', t('tests.x_1_automated_script'), 'st-three-track-col-title'), c1Badges);
  const c1VisualText = isHydrating
    ? t('tests.in_progress_check_local_tests_ledger_receipt')
    : (t1.visualPresent
      ? (reviewGateBlocked
        ? t('tests.hub.track1_visual_meta_historical', { scripts: testFiles.length, frames: t1.frameCount || 0, states: t1.coveredStates || 0, findings: t1.findingCount || 0 })
        : (t1.status === 'passed' && t1.digestConsistent !== false
          ? t('tests.hub.track1_visual_meta', { scripts: testFiles.length, frames: t1.frameCount || 0, states: t1.coveredStates || 0, findings: t1.findingCount || 0 })
          : (t1.digestConsistent === false
            ? t('tests.hub.track1_visual_meta_stale', { scripts: testFiles.length, frames: t1.frameCount || 0, states: t1.coveredStates || 0, findings: t1.findingCount || 0 })
            : t('tests.hub.track1_visual_meta_historical', { scripts: testFiles.length, frames: t1.frameCount || 0, states: t1.coveredStates || 0, findings: t1.findingCount || 0 }))))
      : t('tests.script_testfiles_length_items_not_yet_generate_snapshot_receipt', { length: testFiles.length }));
  const c1Actions = mk('div', null, 'st-three-track-actions');
  for (const btnEl of actionButtonEls || []) {
    if (isReadOnlyLocked && btnEl?.disabled) applyReadOnlyLockToButton(btnEl, btnEl.title || readonlyActionTip);
    c1Actions.append(btnEl);
  }
  col1.append(
    c1Head,
    mk('p', t('tests.run_full_tests_e2e_frame_execute_trace_none_rule_execute_blocked_items'), 'st-three-track-desc'),
    mk('div', c1VisualText, 'st-three-track-meta'),
    ...(reviewGateBlocked
      ? [mk('div', t('tests.hub.current_round_pending_gate', { count: reviewGateCount || t('tests.runner.review_pending') }), 'st-three-track-meta')]
      : []),
    c1Actions,
  );

  const col2 = mk('div', null, 'st-three-track-col');
  col2.setAttribute('data-testid', 'three-track-col-2');
  const c2Head = mk('div', null, 'st-three-track-col-head');
  const c2Badges = mk('div', null, 'st-three-track-badges');
  c2Badges.append(badge(t('tests.ui_passed'), 'indigo'), badge(t2Badge.label, t2Badge.tone, { withDot: true }));
  c2Head.append(mk('div', t('tests.x_2_onboarding_walkthrough'), 'st-three-track-col-title'), c2Badges);
  const t2FrameCount = Array.isArray(t2.frameManifest) ? t2.frameManifest.length : 0;
  const t2CanDispatch = Boolean(writable && t1.visualPassed && t2FrameCount > 0 && typeof apiPost === 'function' && typeof onOpenAnchorSession === 'function');
  const c2MetaText = isHydrating
    ? t('tests.in_progress_read_walkthrough_record')
    : (t2.record ? '' : formatReviewSummaryText(null, false, t('tests.not_yet_done_independent_host_freeze_snapshot_frame_structured_conclusion')));
  const c2Actions = mk('div', null, 'st-three-track-actions');
  if (wuPanelEl && wuStatus?.enabled) {
    const wuMustAutoExpand = Boolean(wuStatus.blocked || wuStatus.errorCode === 'CONFIG_ERROR' || wuStatus.evidenceStale || wuStatus.stageDecision === 'SKIPPED_NOT_EVALUATED');
    const expanded = Boolean(wuMustAutoExpand || tsState.threeTrackWuExpanded);
    c2Actions.append(testBtn(expanded ? t('tests.collapse_auto_walkthrough_details') : t('tests.view_auto_walkthrough_details'), 'three-track-toggle-wu-btn', 'st-btn st-btn-xs', () => {
      tsState.threeTrackWuExpanded = !expanded;
      remountTestsIfActive();
    }));
  }
  const launchT2Btn = testBtn(
    tsState.threeTrackDispatchBusy.track2 ? t('tests.in_progress_dispatch') : t('tests.dispatch_walkthrough'),
    'three-track-launch-blindwalk-btn',
    'st-btn st-btn-xs',
    () => { void launchMultimodalReview('track2'); },
    !t2CanDispatch || Boolean(tsState.threeTrackDispatchBusy.track2),
  );
  launchT2Btn.setAttribute('data-dispatch', 'think');
  if (isReadOnlyLocked) {
    applyReadOnlyLockToButton(launchT2Btn, readonlyActionTip);
  } else {
    launchT2Btn.title = reviewGateBlocked
      ? gateLockTip
      : (t2CanDispatch ? t('tests.freeze_latest_frame_independent_kimi_code_session_auto_walkthrough') : t('tests.done_snapshot_confirm_current_places_writable_author_view'));
  }
  c2Actions.append(launchT2Btn);
  col2.append(
    c2Head,
    mk('p', t('tests.independent_host_read_source_doc_latest_snapshot_frame_first_use_entry_status'), 'st-three-track-desc'),
    ...(c2MetaText ? [mk('div', c2MetaText, 'st-three-track-meta')] : []),
    ...(formatAssignmentText(t2.latestAssignment) ? [mk('div', formatAssignmentText(t2.latestAssignment), 'st-three-track-meta')] : []),
    c2Actions,
  );

  const col3 = mk('div', null, 'st-three-track-col');
  col3.setAttribute('data-testid', 'three-track-col-3');
  const c3Head = mk('div', null, 'st-three-track-col-head');
  const c3Badges = mk('div', null, 'st-three-track-badges');
  c3Badges.append(badge(t('tests.ui_passed'), 'indigo'), badge(t3Badge.label, t3Badge.tone, { withDot: true }));
  c3Head.append(mk('div', t('tests.x_3_ui_none'), 'st-three-track-col-title'), c3Badges);
  const totalFrames = Number(t3.track1FrameCount || 0);
  const t3CanDispatch = Boolean(writable && t1.visualPassed && totalFrames > 0 && typeof apiPost === 'function' && typeof onOpenAnchorSession === 'function');
  const c3FrameLine = isHydrating
    ? t('tests.in_progress_snapshot_screenshot')
    : (totalFrames > 0 ? t('tests.freeze_snapshot_totalframes_frame_dispatch_record_frame_path_sha_256', { total_frames: totalFrames }) : t('tests.current_none_snapshot_screenshot_run_automated'));
  const c3ReviewLine = isHydrating ? '' : (t3.record ? '' : formatReviewSummaryText(null, false, t('tests.not_yet_done_none')));
  const c3Actions = mk('div', null, 'st-three-track-actions');
  const launchT3Btn = testBtn(
    tsState.threeTrackDispatchBusy.track3 ? t('tests.in_progress_dispatch') : t('tests.dispatch_review'),
    'three-track-launch-uiux-btn',
    'st-btn st-btn-xs',
    () => { void launchMultimodalReview('track3'); },
    !t3CanDispatch || Boolean(tsState.threeTrackDispatchBusy.track3),
  );
  launchT3Btn.setAttribute('data-dispatch', 'think');
  if (isReadOnlyLocked) {
    applyReadOnlyLockToButton(launchT3Btn, readonlyActionTip);
  } else {
    launchT3Btn.title = reviewGateBlocked
      ? gateLockTip
      : (t3CanDispatch ? t('tests.freeze_latest_frame_independent_kimi_code_session_auto_review') : t('tests.done_snapshot_confirm_current_places_writable_author_view'));
  }
  c3Actions.append(launchT3Btn);
  col3.append(
    c3Head,
    mk('p', t('tests.host_frame_diff_items_structured'), 'st-three-track-desc'),
    mk('div', t('tests.track3_independent_skill_meta'), 'st-three-track-meta'),
    mk('div', c3FrameLine, 'st-three-track-meta'),
    ...(c3ReviewLine ? [mk('div', c3ReviewLine, 'st-three-track-meta')] : []),
    ...(formatAssignmentText(t3.latestAssignment) ? [mk('div', formatAssignmentText(t3.latestAssignment), 'st-three-track-meta')] : []),
    c3Actions,
  );

  grid.append(col1, col2, col3);
  hub.append(grid);

  const reportRows = [];
  if (t2.record) reportRows.push(renderReviewReport({ trackKey: 'track2', label: t('tests.onboarding_walkthrough'), record: t2.record, tsState, mk, badge, testBtn, writable, curRepoId, onOpenAnchorSession }));
  if (t3.record) reportRows.push(renderReviewReport({ trackKey: 'track3', label: t('tests.ui_none'), record: t3.record, tsState, mk, badge, testBtn, writable, curRepoId, onOpenAnchorSession }));
  if (reportRows.length > 0) {
    const reports = mk('div', null, 'st-three-track-reports');
    reports.setAttribute('data-testid', 'three-track-reports');
    for (const row of reportRows) reports.append(row);
    hub.append(reports);
  }

  if (wuPanelEl && wuStatus?.enabled && (tsState.threeTrackWuExpanded || wuStatus.blocked || wuStatus.evidenceStale)) {
    const wuInline = mk('div', null, 'st-three-track-wu-inline');
    wuInline.setAttribute('data-testid', 'three-track-wu-inline');
    wuInline.append(wuPanelEl);
    hub.append(wuInline);
  }
  const footerNote = mk('div', t('tests.ui_done_1_none_snapshot_blocked_items_done_2_3_source_screenshot_conclusion_p0'), 'st-tests-role-guide');
  footerNote.setAttribute('data-testid', 'tests-action-role-guide');
  hub.append(footerNote);
  section.append(hub);
  return section;
}
