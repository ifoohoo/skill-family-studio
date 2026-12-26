// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 方案 D 阶段 ④ 核收切面渲染器（Profile Pack 门禁清单 + 远端测试收据内联导入卡，零服务端导入，严禁使用 U+00B7）

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { renderRemoteFailedCasesDetails } from './tests-mod-bugfix.mjs';

function toneForGateStatus(status) {
  if (status === 'completed') return 'emerald';
  if (status === 'verified_indirect') return 'indigo';
  if (status === 'rework') return 'rose';
  return 'zinc';
}

function labelForGateStatus(status) {
  if (status === 'completed') return t('tests.passed');
  if (status === 'verified_indirect') return t('tests.remote_measured_passed_submit_evidence');
  if (status === 'rework') return t('tests.text');
  if (status === 'declared_external') return t('tests.verify');
  return t('tests.done');
}
function resolveRemoteReceiptState(remoteSummary) {
  if (!remoteSummary) return 'none';
  if (remoteSummary.status === 'failed' || Number(remoteSummary.failed || 0) > 0) return 'failed';
  if (remoteSummary.verifiedIndirect === true) return 'verified';
  if (remoteSummary.status === 'passed' && Number(remoteSummary.failed || 0) === 0) return 'pending';
  return 'none';
}
function buildRemoteReceiptFiveChecks(remoteSummary) {
  const hasReceipt = Boolean(remoteSummary);
  const passedZeroFail = Boolean(
    hasReceipt
    && remoteSummary.status === 'passed'
    && Number(remoteSummary.failed || 0) === 0,
  );
  const matched = Number(remoteSummary?.matchedPythonCount ?? 0);
  const total = Number(remoteSummary?.discoveredPythonCount ?? 0);
  const commitStatus = !hasReceipt
    ? 'missing'
    : (remoteSummary.commitMatchesHead === true
      ? 'passed'
      : (remoteSummary.commitMatchesHead === false ? 'failed' : 'missing'));
  const treeStatus = !hasReceipt
    ? 'missing'
    : (remoteSummary.trackedTreeClean === true ? 'passed' : 'missing');
  const coverageStatus = !hasReceipt
    ? 'missing'
    : (remoteSummary.coversAllPythonFiles === true ? 'passed' : 'missing');
  const hasStoredFingerprint = Boolean(
    hasReceipt
    && typeof remoteSummary.sourceFingerprint === 'string'
    && remoteSummary.sourceFingerprint.trim() !== '',
  );
  const fingerprintOk = Boolean(hasReceipt && (!hasStoredFingerprint || remoteSummary.sourceFingerprintMatches === true));
  const fingerprintStatus = !hasReceipt
    ? 'missing'
    : (fingerprintOk ? 'passed' : (remoteSummary.sourceFingerprintMatches === false ? 'failed' : 'missing'));
  return [
    {
      key: 'passed',
      label: t('tests.remote.check_zero_failures'),
      status: !hasReceipt ? 'missing' : (passedZeroFail ? 'passed' : 'failed'),
    },
    {
      key: 'commitMatchesHead',
      label: t('tests.remote.check_commit_matches_head'),
      status: commitStatus,
    },
    {
      key: 'trackedTreeClean',
      label: t('tests.remote.check_tracked_tree_clean'),
      status: treeStatus,
    },
    {
      key: 'coversAllPythonFiles',
      label: t('tests.remote.check_covers_all_python'),
      status: coverageStatus,
      detail: t('tests.remote.check_coverage_detail', { matched: matched, total: total }),
    },
    {
      key: 'fingerprintOk',
      label: t('tests.remote.check_fingerprint_ok'),
      status: fingerprintStatus,
    },
  ];
}
function appendPocRoleGuideCard({ mk, card, profileContext, isReadOnlyConsumer }) {
  if (profileContext?.hasSkillFamilyPack !== false || isReadOnlyConsumer) return;
  const fold = mk('details', null, 'st-page-diagnostics-fold');
  fold.setAttribute('data-testid', 'profile-poc-role-guide-fold');
  fold.append(mk('summary', t('tests.skill_family_engineering_poc_collab_reference_readonly_note')));
  const body = mk('div', null, 'st-page-diagnostics-body');
  body.append(
    mk('div', t('tests.proposal_freeze_variable_verify_advisory_repo_remote_isolated_poc_phase_review_gate_repo_source'), 'st-muted-xs'),
    mk('div', t('tests.collab_requirement_scope_item_by_item_proposal_signoff_delivery_release_gate_execute_host_freeze_spec_implementation_run'), 'st-muted-xs'),
  );
  fold.append(body);
  card.append(fold);
}
export function renderProfileExitGatesCard({
  mk,
  badge,
  testBtn,
  profileContext,
  profileExitGates,
  onOpenExecutionDrawer,
  onOpenTab,
  isReadOnlyConsumer = false,
  reviewGateBlocked = false,
}) {
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-exit-gates-card');
  const head = mk('div', null, 'st-focus-card-head');
  const specsLabel = (profileContext?.declaredSpecs || []).join(' + ') || t('tests.current_profile');
  const allOk = Boolean(profileExitGates?.allBlockingPassed);
  head.append(
    mk('strong', t('tests.profile_gate_list_specslabel', { specs_label: specsLabel })),
    badge(
      allOk
        ? (profileExitGates?.hasIndirectEvidence ? t('tests.blocked_gate_passed_remote_evidence') : t('tests.all_blocked_gate_passed'))
        : t('tests.pending_fill_gate'),
      allOk ? 'emerald' : 'amber',
      { withDot: true },
    ),
  );
  card.append(head);
  const gates = Array.isArray(profileExitGates?.gates) ? profileExitGates.gates : [];
  if (gates.length === 0) {
    card.append(mk('div', t('tests.current_profile_claim_blocked_gate_in_progress_sync_config_status'), 'st-muted-xs'));
    appendPocRoleGuideCard({ mk, card, profileContext, isReadOnlyConsumer });
    return card;
  }
  const list = mk('div', null, 'real-repo-case-list');
  for (const g of gates) {
    const row = mk('div', null, 'list-row');
    row.setAttribute('data-testid', `profile-gate-row-${g.id}`);
    const left = mk('div', null, 'st-focus-stack');
    const titleRow = mk('div', null, 'st-focus-title-row');
    titleRow.append(
      mk('strong', g.blocking === false ? t('tests.profile_verify.gate_title_recommended', { title: g.title }) : g.title, 'st-primary-title'),
      badge(g.source === 'studio-core' ? t('tests.text_ui_2304') : t('tests.profile_claim'), g.source === 'studio-core' ? 'indigo' : 'zinc'),
      ...(g.stackApplicable === false ? [badge(t('tests.current_repo_execute'), 'zinc')] : []),
    );
    left.append(titleRow);
    const subParts = [];
    if (g.reason) subParts.push(g.reason);
    if (g.applicableNote) subParts.push(g.stackApplicable === false && /glaf4|java/i.test(String(g.applicableNote)) ? t('tests.profile_gate_external_runner_not_applicable') : g.applicableNote);
    if (subParts.length > 0) left.append(mk('div', subParts.join(' | '), 'st-muted-xs'));
    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    right.append(badge(labelForGateStatus(g.status), toneForGateStatus(g.status), { withDot: true }));
    if (g.actionId && typeof onOpenExecutionDrawer === 'function') {
      right.append(
        testBtn(t('tests.open_validate_drawer'), `profile-gate-action-${g.id}`, 'st-btn st-btn-xs', () => {
          onOpenExecutionDrawer({ actionId: g.actionId });
        }),
      );
    } else if (g.id === 'studio-core-review' && g.status !== 'completed' && !reviewGateBlocked && typeof onOpenTab === 'function') {
      right.append(
        testBtn(t('tests.go_item_by_item_review'), 'profile-gate-goto-review-btn', 'st-btn st-btn-xs', () => {
          onOpenTab('requirements');
        }),
      );
    }
    row.append(left, right);
    list.append(row);
  }
  card.append(list);
  appendPocRoleGuideCard({ mk, card, profileContext, isReadOnlyConsumer });
  return card;
}
export function renderProfileConfigInvalidCard({ mk, badge, testBtn, profileContext, onOpenExecutionDrawer }) {
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-config-invalid-card');
  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', t('tests.project_profile_config_validate_error')),
    badge(t('tests.config'), 'rose', { withDot: true }),
  );
  card.append(head);
  const errs = Array.isArray(profileContext?.configErrors) ? profileContext.configErrors : [];
  if (errs.length === 0) {
    card.append(mk('div', t('tests.artifact_graph_config_yaml_profilepacks_validate_failed_retry'), 'st-muted-xs'));
  } else {
    for (const e of errs.slice(0, 6)) {
      card.append(mk('div', `[${e.code}] ${e.path}: ${e.message}`, 'st-muted-xs'));
    }
  }
  if (typeof onOpenExecutionDrawer === 'function') {
    const acts = mk('div', null, 'st-graph-controls');
    acts.append(
      testBtn(t('tests.run_graph_config_validate'), 'profile-invalid-run-validate-btn', 'st-btn st-btn-xs', () => {
        onOpenExecutionDrawer({ actionId: 'artifact_validate' });
      }),
    );
    card.append(acts);
  }
  return card;
}

function detectJunitMissingFileAttr(rawXml) {
  const raw = String(rawXml || '');
  const tags = raw.match(/<testcase\b[^>]*>/gi) || [];
  if (tags.length === 0) return false;
  return tags.some(tag => !/\bfile\s*=\s*(?:"[^"]+"|'[^']+')/i.test(tag));
}

function resolveCurrentHeadSha(statusPayload, snap = null) {
  const candidates = [
    statusPayload?.remoteGitState?.headSha,
    statusPayload?.remoteGitState?.gitHead,
    statusPayload?.headSha,
    statusPayload?.gitHead,
    snap?.headSha,
    snap?.gitHead,
    snap?.git?.headSha,
  ];
  for (const val of candidates) {
    const clean = String(val ?? '').trim();
    if (clean) return clean;
  }
  return '';
}

export function renderRemoteReceiptImportCard({
  mk,
  badge,
  testBtn,
  tsState,
  statusPayload,
  curRepoId,
  curRepoName = '',
  writable,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  canDispatch = false,
  apiPost,
  apiJson = null,
  snap = null,
  onToast,
  onRefreshRepo,
  onOpenAnchorSession = null,
  fetchTestsStatus,
  remountTestsIfActive,
}) {
  const remoteSummary = statusPayload?.remoteReceipt || null;
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'tests-remote-receipt-card');
  if (!tsState.remoteImportCandidatesByRepo || typeof tsState.remoteImportCandidatesByRepo !== 'object') {
    tsState.remoteImportCandidatesByRepo = {};
  }
  if (!tsState.remoteImportCandidatesLoadedByRepo || typeof tsState.remoteImportCandidatesLoadedByRepo !== 'object') {
    tsState.remoteImportCandidatesLoadedByRepo = {};
  }
  if (!tsState.remoteImportCandidatesLoadingByRepo || typeof tsState.remoteImportCandidatesLoadingByRepo !== 'object') {
    tsState.remoteImportCandidatesLoadingByRepo = {};
  }
  const fetchCandidatesJson = typeof apiJson === 'function'
    ? apiJson
    : (typeof fetch === 'function'
        ? (url, init) => fetch(url, init).then(r => r.json())
        : null);
  const loadRemoteCandidates = (force = false) => {
    if (!curRepoId || typeof fetchCandidatesJson !== 'function') return;
    if (!force && (tsState.remoteImportCandidatesLoadedByRepo[curRepoId] || tsState.remoteImportCandidatesLoadingByRepo[curRepoId])) return;
    tsState.remoteImportCandidatesLoadingByRepo[curRepoId] = true;
    void fetchCandidatesJson(
      `/api/studio/tests/local-receipt-candidates?repo=${encodeURIComponent(curRepoId)}`,
      { headers: { 'X-Studio-Request': '1' }, cache: 'no-store' },
    )
      .then(res => {
        const list = Array.isArray(res?.candidates)
          ? res.candidates
          : (Array.isArray(res?.items) ? res.items : []);
        tsState.remoteImportCandidatesByRepo[curRepoId] = list;
        tsState.remoteImportCandidatesLoadedByRepo[curRepoId] = true;
      })
      .catch(() => {
        tsState.remoteImportCandidatesByRepo[curRepoId] = [];
        tsState.remoteImportCandidatesLoadedByRepo[curRepoId] = true;
      })
      .finally(() => {
        tsState.remoteImportCandidatesLoadingByRepo[curRepoId] = false;
        remountTestsIfActive?.();
      });
  };
  const currentHeadSha = resolveCurrentHeadSha(statusPayload, snap);
  const remoteCandidates = Array.isArray(tsState.remoteImportCandidatesByRepo[curRepoId])
    ? tsState.remoteImportCandidatesByRepo[curRepoId]
    : [];
  const candidatesLoading = Boolean(tsState.remoteImportCandidatesLoadingByRepo[curRepoId]);

  const submitRemoteImport = async ({ content = null, candidateRelPath = null } = {}) => {
    if (typeof apiPost !== 'function') return;
    if (tsState.remoteImportBusy) return;
    tsState.remoteImportBusy = true;
    tsState.remoteImportError = null;
    remountTestsIfActive?.();
    try {
      const body = {
        repo: curRepoId,
        format: tsState.remoteImportFormat || 'junit_xml',
        originHost: tsState.remoteImportHost || '',
        commitSha: tsState.remoteImportCommitSha || '',
        command: recommendedCmd,
      };
      if (candidateRelPath) body.candidateRelPath = candidateRelPath;
      else body.content = content;
      await apiPost('/api/studio/tests/import-receipt', body);
      tsState.remoteImportOpen = false;
      tsState.remoteImportPayload = '';
      onToast?.(t('tests.saved_remote_tests_receipt_independent_isolated_impact_local_signature'), { tone: 'emerald' });
      fetchTestsStatus?.(true);
      await onRefreshRepo?.();
    } catch (err) {
      tsState.remoteImportError = resolveServerMessage(err, 'tests.remote_receipt_import_failed');
    } finally {
      tsState.remoteImportBusy = false;
      remountTestsIfActive?.();
    }
  };

  const head = mk('div', null, 'st-focus-card-head');
  const headLeft = mk('div', null, 'st-graph-controls');
  const remoteState = resolveRemoteReceiptState(remoteSummary);
  const isRemoteFailed = remoteState === 'failed';
  const isRemotePending = remoteState === 'pending';
  const isStagedIndirectPass = Boolean(reviewGateBlocked && remoteSummary?.verifiedIndirect);
  card.setAttribute('data-remote-state', remoteState);
  const remoteBadgeLabel = isStagedIndirectPass
    ? t('tests.remote_passed_receipt_phase_proposal_review_signoff_official_active')
    : (remoteState === 'verified'
      ? t('tests.remote_measured_passed_submit_evidence')
      : (isRemoteFailed
        ? t('tests.remote_measured_failed_items')
        : (isRemotePending
          ? t('tests.remote.pending_inflight_partial_passed')
          : t('tests.import_remote_receipt'))));
  const remoteBadgeTone = isStagedIndirectPass
    ? 'amber'
    : (remoteState === 'verified'
      ? 'indigo'
      : (isRemoteFailed ? 'rose' : (remoteSummary ? 'amber' : 'zinc')));
  const remoteBadgeNode = badge(remoteBadgeLabel, remoteBadgeTone, { withDot: true });
  remoteBadgeNode.setAttribute('data-remote-state', remoteState);
  headLeft.append(
    mk('strong', t('tests.remote_env_tests_receipt_verify_local_run_node_script')),
    remoteBadgeNode,
  );
  const importLocked = !writable;
  const importLockTip = t('tests.current_places_readonly_mode_none_import_remote_tests_receipt');
  const toggleBtn = testBtn(
    tsState.remoteImportOpen ? t('tests.collapse_import_panel') : t('tests.import_remote_tests_receipt'),
    'tests-toggle-remote-import-btn',
    'st-btn st-btn-xs',
    () => {
      tsState.remoteImportOpen = !tsState.remoteImportOpen;
      tsState.remoteImportError = null;
      if (tsState.remoteImportOpen) loadRemoteCandidates(false);
      remountTestsIfActive();
    },
    importLocked,
  );
  toggleBtn.title = !importLocked
    ? t('tests.expand_collapse_remote_tests_receipt_import_panel')
    : importLockTip;
  head.append(headLeft, toggleBtn);
  card.append(head);

  const recommendedCmd = statusPayload?.remoteRecommendedCommand
    || 'pytest -o junit_family=xunit1 --junitxml=remote-junit.xml';
  const cmdRow = mk('div', null, 'st-focus-card-head');
  const cmdText = mk('span', t('tests.remote_recommended_command_recommendedcmd', { recommended_cmd: recommendedCmd }), 'st-muted-xs st-tabular');
  cmdText.setAttribute('data-testid', 'tests-remote-recommended-cmd');
  const copyBtn = testBtn(t('tests.copy_remote_command'), 'tests-copy-remote-cmd-btn', 'st-btn st-btn-xs', () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(recommendedCmd);
      }
      onToast?.(t('tests.copied_remote_tests_execute_command_junit_family_xunit1'), { tone: 'emerald' });
    } catch {
      onToast?.(t('tests.manual_copy_remote_command'), { tone: 'zinc' });
    }
  });
  cmdRow.append(cmdText, copyBtn);
  card.append(cmdRow);

  const fiveChecks = buildRemoteReceiptFiveChecks(remoteSummary);
  const checksBox = mk('div', null, 'st-wb-subcard st-focus-stack');
  checksBox.setAttribute('data-testid', 'remote-receipt-five-checks');
  checksBox.setAttribute('data-remote-state', remoteState);
  checksBox.append(mk('div', t('tests.remote.five_checks_title'), 'sidebar-section-lbl'));
  for (const check of fiveChecks) {
    const row = mk('div', null, 'st-focus-title-row');
    row.setAttribute('data-check-key', check.key);
    row.setAttribute('data-check-status', check.status);
    const statusLabel = check.status === 'passed'
      ? t('tests.remote.check_status_passed')
      : (check.status === 'failed' ? t('tests.remote.check_status_failed') : t('tests.remote.check_status_missing'));
    const checkTone = check.status === 'passed'
      ? 'emerald'
      : (check.status === 'failed' && isRemoteFailed ? 'rose' : 'amber');
    row.append(
      mk('span', check.label, 'st-muted-xs'),
      badge(statusLabel, checkTone, { withDot: true }),
    );
    if (check.detail) {
      row.append(mk('span', check.detail, 'st-muted-xs st-tabular'));
    }
    checksBox.append(row);
  }
  card.append(checksBox);

  if (remoteState !== 'verified' && canDispatch && typeof onOpenAnchorSession === 'function') {
    const missingChecks = fiveChecks.filter(check => check.status !== 'passed').map(check => check.label);
    const missingFiles = Array.isArray(remoteSummary?.missingFiles) ? remoteSummary.missingFiles : [];
    const gapFilesText = missingFiles.length > 0
      ? formatList(missingFiles)
      : (remoteSummary ? t('tests.profile_verify.none') : t('tests.remote.gap_files_pending_import'));
    const repoLabel = curRepoName || curRepoId || t('tests.current_project');
    const diagnoseTitle = t('tests.remote.diagnose_gap_title', { repo: repoLabel });
    const diagnosePrompt = t('tests.remote.diagnose_gap_prompt', {
      repo: repoLabel,
      missing_checks: formatList(missingChecks),
      missing_files: gapFilesText,
      stale_reason: remoteSummary?.staleReason || t('tests.profile_verify.none'),
    });
    const diagnoseRow = mk('div', null, 'st-graph-controls');
    diagnoseRow.setAttribute('data-testid', 'tests-remote-diagnose-gap-row');
    const diagnoseBtn = testBtn(
      t('tests.remote.diagnose_gap'),
      'tests-remote-diagnose-gap-btn',
      'st-btn st-btn-xs',
      () => {
        onOpenAnchorSession({
          repoId: curRepoId,
          anchor: {
            kind: 'test',
            uid: `test:remote-receipt:${curRepoId || 'default'}`,
            code: 'remote-receipt',
            title: diagnoseTitle,
          },
          dispatchTier: 'think',
          role: 'clarify',
          title: diagnoseTitle,
          prompt: diagnosePrompt,
          autoSend: false,
        });
      },
    );
    diagnoseBtn.setAttribute('data-dispatch', 'think');
    diagnoseBtn.setAttribute('data-auto-send', 'false');
    diagnoseBtn.title = t('tests.remote.diagnose_gap');
    diagnoseRow.append(diagnoseBtn);
    card.append(diagnoseRow);
  }

  if (remoteSummary) {
    const matchedCnt = Number(remoteSummary.matchedPythonCount ?? 0);
    const totalPyCnt = Number(remoteSummary.discoveredPythonCount ?? 0);
    const shaStateTxt = remoteSummary.commitMatchesHead ? t('tests.local_submit') : t('tests.local_submit_ui_2328');
    const treeStateTxt = remoteSummary.trackedTreeClean ? t('tests.text_ui_2329') : t('tests.submit_ui_2330');
    const metaParts = [
      t('tests.profile_verify.source_host', { host: remoteSummary.originHost || t('tests.profile_verify.host_unfilled') }),
      t('tests.submit_check_shastatetxt', { sha_state_txt: shaStateTxt }),
      t('tests.local_treestatetxt', { tree_state_txt: treeStateTxt }),
      t('tests.case_passed_remotesummary_passed_0_failed_remotesummary_failed_0_skipped_remotesummary_skipped_0', { passed: remoteSummary.passed ?? 0, failed: remoteSummary.failed ?? 0, skipped: remoteSummary.skipped ?? 0 }),
      ...(totalPyCnt > 0 ? [t('tests.script_coverage_matchedcnt_totalpycnt', { matched_cnt: matchedCnt, total_py_cnt: totalPyCnt })] : []),
    ];
    card.append(mk('div', metaParts.join(' | '), 'st-muted-xs st-tabular'));
    if (isRemotePending) {
      const pendingText = remoteSummary.staleReason
        ? t('tests.remote.pending_notice_with_reason', { stale_reason: remoteSummary.staleReason })
        : t('tests.remote.pending_inflight_partial_passed');
      card.append(mk('div', pendingText, 'st-notice-banner is-warn'));
    } else if (remoteSummary.staleReason) {
      const reasonTone = isRemoteFailed ? 'is-danger' : 'is-info';
      card.append(mk('div', t('tests.verify_note_remotesummary_stalereason', { stale_reason: remoteSummary.staleReason }), `st-notice-banner ${reasonTone}`));
    }
    const matchedFiles = Array.isArray(remoteSummary.matchedFiles) ? remoteSummary.matchedFiles : [];
    const missingFiles = Array.isArray(remoteSummary.missingFiles) ? remoteSummary.missingFiles : [];
    const hasCoverageDetails = totalPyCnt > 0 && (matchedFiles.length > 0 || missingFiles.length > 0) && !remoteSummary.coversAllPythonFiles;
    const hasShaDiag = Boolean(remoteSummary.commitSha || remoteSummary.localHeadSha);
    if (hasCoverageDetails || hasShaDiag) {
      const covDet = mk('details', null, 'st-page-diagnostics-fold');
      covDet.setAttribute('data-testid', 'remote-receipt-coverage-details');
      covDet.setAttribute('data-preserve-key', 'remote-receipt-coverage-details');
      const detTitle = totalPyCnt > 0
        ? t('tests.view_remote_receipt_verify_coverage_details_matchedcnt_totalpycnt_items_python_script', { matched_cnt: matchedCnt, total_py_cnt: totalPyCnt })
        : t('tests.view_remote_receipt_submit_verify_details');
      covDet.append(mk('summary', detTitle));
      const covBody = mk('div', null, 'st-page-diagnostics-body');
      if (hasShaDiag) {
        const repShort = remoteSummary.commitSha ? String(remoteSummary.commitSha).slice(0, 12) : t('tests.text_ui_2339');
        const headShort = remoteSummary.localHeadSha ? String(remoteSummary.localHeadSha).slice(0, 12) : t('tests.profile_verify.none');
        covBody.append(mk('div', t('tests.remote_submit_repshort_local_current_submit_headshort_shastatetxt', { rep_short: repShort, head_short: headShort, sha_state_txt: shaStateTxt }), 'st-muted-xs st-tabular'));
      }
      if (matchedFiles.length > 0) {
        const coveredFilesText = formatList(matchedFiles);
        covBody.append(mk('div', matchedCnt > matchedFiles.length
          ? t('tests.profile_verify.covered_scripts_truncated', { count: matchedCnt, files: coveredFilesText })
          : t('tests.profile_verify.covered_scripts_exact', { count: matchedCnt, files: coveredFilesText }), 'st-muted-xs st-tabular'));
      }
      if (missingFiles.length > 0) {
        const missingCount = totalPyCnt - matchedCnt;
        const missingFilesText = formatList(missingFiles);
        covBody.append(mk('div', missingCount > missingFiles.length
          ? t('tests.profile_verify.missing_scripts_truncated', { count: missingCount, files: missingFilesText })
          : t('tests.profile_verify.missing_scripts_exact', { count: missingCount, files: missingFilesText }), 'st-muted-xs st-tabular'));
      }
      covDet.append(covBody);
      card.append(covDet);
    }
    const failedDetailsEl = renderRemoteFailedCasesDetails({
      mk,
      badge,
      testBtn,
      remoteSummary,
      curRepoId,
      curRepoName: curRepoName || curRepoId,
      canDispatch: Boolean(writable && canDispatch),
      onOpenAnchorSession,
    });
    if (failedDetailsEl) card.append(failedDetailsEl);
  }

  if (tsState.remoteImportOpen && !importLocked) {
    if (!tsState.remoteImportCandidatesLoadedByRepo[curRepoId] && !tsState.remoteImportCandidatesLoadingByRepo[curRepoId]) {
      loadRemoteCandidates(false);
    }
    const formBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    formBox.setAttribute('data-testid', 'tests-remote-import-form');

    const layerBox = mk('div', null, 'st-notice-banner is-info st-focus-stack');
    layerBox.setAttribute('data-testid', 'remote-import-layer-distinction');
    layerBox.append(
      mk('div', t('tests.remote.layer_tdd_reference'), 'st-muted-xs'),
      mk('div', t('tests.remote.layer_delivery_gate'), 'st-muted-xs'),
    );
    formBox.append(layerBox);

    const candidateBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    candidateBox.setAttribute('data-testid', 'remote-import-candidates-box');
    candidateBox.append(mk('div', t('tests.remote.candidates_title'), 'sidebar-section-lbl'));
    if (candidatesLoading) {
      candidateBox.append(mk('div', t('tests.remote.candidates_loading'), 'st-muted-xs'));
    } else if (remoteCandidates.length === 0) {
      candidateBox.append(mk('div', t('tests.remote.candidates_empty'), 'st-muted-xs'));
    } else {
      remoteCandidates.forEach((cand, idx) => {
        const cRow = mk('div', null, 'st-focus-title-row');
        cRow.setAttribute('data-testid', `remote-import-candidate-row-${idx}`);
        cRow.setAttribute('data-candidate-rel-path', String(cand?.relPath || ''));
        const cInfo = mk(
          'span',
          t('tests.remote.candidate_meta', {
            rel_path: String(cand?.relPath || ''),
            format: String(cand?.format || ''),
            size: Number(cand?.sizeBytes || 0),
          }),
          'st-muted-xs st-tabular',
        );
        const cBtn = testBtn(
          t('tests.remote.import_candidate_directly'),
          `remote-import-candidate-btn-${idx}`,
          'st-btn st-btn-xs',
          () => {
            const rel = String(cand?.relPath || '').trim();
            if (!rel || tsState.remoteImportBusy) return;
            tsState.remoteImportFormat = cand?.format === 'sft_json' ? 'sft_json' : 'junit_xml';
            void submitRemoteImport({ candidateRelPath: rel });
          },
          Boolean(tsState.remoteImportBusy),
        );
        cRow.append(cInfo, cBtn);
        candidateBox.append(cRow);
      });
    }
    formBox.append(candidateBox);

    const localGit = statusPayload?.remoteGitState || null;
    if (localGit?.isGitRepo) {
      const hintTxt = localGit.trackedTreeClean
        ? t('tests.local_tracked_remote_execute_commit_sha_server_local_submit_independent_check')
        : t('tests.local_submit_remote_execute_commit_sha_tdd_reference_official_delivery_submit_keep');
      formBox.append(mk('div', hintTxt, 'st-muted-xs'));
    }

    const rowMeta = mk('div', null, 'grid-2');
    const hostLbl = mk('label', null, 'st-field');
    hostLbl.append(mk('span', t('tests.remote_execute_host_optional'), 'st-field-label'));
    const hostInp = mk('input', null, 'st-input');
    hostInp.value = tsState.remoteImportHost || '';
    hostInp.placeholder = t('tests.remote_ci_host');
    hostInp.setAttribute('data-testid', 'remote-import-host-input');
    hostInp.addEventListener('input', () => { tsState.remoteImportHost = hostInp.value; });
    hostLbl.append(hostInp);

    const shaLbl = mk('label', null, 'st-field');
    shaLbl.append(mk('span', t('tests.remote_execute_git_commit_sha_import'), 'st-field-label'));
    const shaInp = mk('input', null, 'st-input');
    shaInp.value = tsState.remoteImportCommitSha || '';
    shaInp.placeholder = t('tests.input_40_sha_local_head');
    shaInp.setAttribute('data-testid', 'remote-import-sha-input');
    shaInp.addEventListener('input', () => { tsState.remoteImportCommitSha = shaInp.value; });
    const fillHeadBtn = testBtn(
      t('tests.remote.fill_current_commit'),
      'remote-import-fill-head-btn',
      'st-btn st-btn-xs',
      () => {
        if (!currentHeadSha) {
          onToast?.(t('tests.remote.current_commit_unavailable'), { tone: 'warn' });
          return;
        }
        tsState.remoteImportCommitSha = currentHeadSha;
        remountTestsIfActive?.();
      },
      !currentHeadSha || Boolean(tsState.remoteImportBusy),
    );
    fillHeadBtn.title = t('tests.remote.fill_current_commit_hint');
    shaLbl.append(shaInp, fillHeadBtn);
    rowMeta.append(hostLbl, shaLbl);

    const fmtLbl = mk('label', null, 'st-field');
    fmtLbl.append(mk('span', t('tests.receipt_cells'), 'st-field-label'));
    const fmtSel = mk('select', null, 'st-select');
    fmtSel.setAttribute('data-testid', 'remote-import-format-select');
    for (const [val, txt] of [
      ['junit_xml', 'JUnit XML（pytest -o junit_family=xunit1 --junitxml）'],
      ['sft_json', t('tests.sft_receipt_json_sft_runs_json_cells')],
    ]) {
      const opt = mk('option', txt);
      opt.value = val;
      if ((tsState.remoteImportFormat || 'junit_xml') === val) opt.selected = true;
      fmtSel.append(opt);
    }
    fmtSel.addEventListener('change', () => { tsState.remoteImportFormat = fmtSel.value; });
    fmtLbl.append(fmtSel);

    const rawLbl = mk('label', null, 'st-field');
    rawLbl.append(mk('span', t('tests.paste_remote_receipt_parse_write_git_repo'), 'st-field-label'));
    const fileLbl = mk('label', null, 'st-field');
    fileLbl.append(mk('span', t('tests.select_local_receipt_file_junit_xml_json_2mb'), 'st-field-label'));
    const fileInp = mk('input', null, 'st-input');
    fileInp.type = 'file';
    fileInp.accept = '.xml,.json,application/xml,text/xml,application/json';
    fileInp.setAttribute('type', 'file');
    fileInp.setAttribute('accept', '.xml,.json,application/xml,text/xml,application/json');
    fileInp.setAttribute('data-testid', 'remote-import-file-input');
    fileInp.addEventListener('change', async () => {
      const picked = fileInp.files?.[0] || fileInp.files?.item?.(0) || null;
      if (!picked) return;
      if (Number(picked.size || 0) > 2 * 1024 * 1024) {
        tsState.remoteImportError = t('tests.file_2mb_compact_import');
        remountTestsIfActive();
        return;
      }
      let content = '';
      try {
        if (typeof picked.text === 'function') content = await picked.text();
        else if (typeof FileReader !== 'undefined') {
          content = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ''));
            reader.onerror = () => reject(reader.error || new Error('read failed'));
            reader.readAsText(picked);
          });
        }
      } catch {
        tsState.remoteImportError = t('tests.read_file_failed_confirm_file_retry');
        remountTestsIfActive();
        return;
      }
      const nextText = String(content ?? '');
      const lowerName = String(picked.name || '').toLowerCase();
      const trimmedHead = nextText.trimStart();
      tsState.remoteImportPayload = nextText;
      tsState.remoteImportError = null;
      if (lowerName.endsWith('.json') || trimmedHead.startsWith('{')) {
        tsState.remoteImportFormat = 'sft_json';
      } else if (lowerName.endsWith('.xml') || trimmedHead.startsWith('<')) {
        tsState.remoteImportFormat = 'junit_xml';
      }
      remountTestsIfActive();
    });
    fileLbl.append(fileInp);
    const rawTa = mk('textarea', null, 'st-textarea');
    rawTa.rows = 4;
    rawTa.value = tsState.remoteImportPayload || '';
    rawTa.placeholder = t('tests.paste_import_record_auto_detect_cells');
    rawTa.setAttribute('data-testid', 'remote-import-payload-input');
    rawTa.addEventListener('input', () => { tsState.remoteImportPayload = rawTa.value; });
    rawLbl.append(rawTa);

    const hasMissingFileAttr = (tsState.remoteImportFormat || 'junit_xml') === 'junit_xml'
      && detectJunitMissingFileAttr(tsState.remoteImportPayload || '');
    if (hasMissingFileAttr) {
      const xmlWarn = mk('div', t('tests.remote.junit_missing_file_attr_warning'), 'st-notice-banner is-warn');
      xmlWarn.setAttribute('data-testid', 'remote-import-xml-file-warning');
      formBox.append(xmlWarn);
    }
    if (tsState.remoteImportError) {
      formBox.append(mk('div', tsState.remoteImportError, 'st-notice-banner is-warn'));
    }

    const submitRow = mk('div', null, 'st-graph-controls');
    submitRow.append(
      testBtn(
        tsState.remoteImportBusy ? t('tests.verify_import') : t('tests.verify_save_remote_receipt'),
        'remote-import-submit-btn',
        'st-btn st-btn-emerald',
        async () => {
          if (!String(tsState.remoteImportPayload || '').trim()) {
            tsState.remoteImportError = t('tests.paste_remote_tests_receipt');
            remountTestsIfActive();
            return;
          }
          if (hasMissingFileAttr) {
            tsState.remoteImportError = t('tests.remote.junit_missing_file_attr_warning');
            remountTestsIfActive();
            return;
          }
          await submitRemoteImport({ content: tsState.remoteImportPayload });
        },
        importLocked || Boolean(tsState.remoteImportBusy),
      ),
    );

    formBox.append(rowMeta, fmtLbl, fileLbl, rawLbl, submitRow);
    card.append(formBox);
  }
  return card;
}

export function renderRemoteOnlyExecToolbar({
  mk,
  testBtn,
  testFilesCount,
  isRunning = false,
  writable = true,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  onJumpToRemoteImport,
  onDiagnoseGap = null,
}) {
  const execBar = mk('div', null, 'st-card st-tests-exec-toolbar is-remote-only');
  execBar.setAttribute('data-testid', 'tests-action-toolbar');
  execBar.setAttribute('data-execution-mode', 'remote-only');
  execBar.setAttribute('data-remote-state', 'pending');
  const execBarLeft = mk('div', null, 'st-focus-title-row');
  execBarLeft.append(
    mk('strong', t('tests.remote_tests_mode_current_repo_undetected_local_execute_script')),
    mk('span', t('tests.scan_testfilescount_items_remote_execute_script_local_disable_import_remote_receipt', { test_files_count: testFilesCount }), 'st-muted-xs'),
  );
  const execBarBtns = mk('div', null, 'st-graph-controls');
  const jumpLocked = isRunning || !writable;
  const importJumpBtn = testBtn(
    t('tests.remote.import_or_refresh_receipt'),
    'tests-jump-remote-import-btn',
    'st-btn st-btn-xs st-btn-install-cta',
    () => onJumpToRemoteImport?.(),
    jumpLocked,
  );
  importJumpBtn.title = !jumpLocked
    ? (reviewGateBlocked
      ? t('tests.expand_locate_remote_tests_receipt_import_panel_import_phase_proposal_review_signoff_official_active')
      : t('tests.expand_locate_remote_tests_receipt_import_panel'))
    : t('tests.current_places_readonly_mode_none_import_remote_tests_receipt');
  execBarBtns.append(importJumpBtn);
  if (typeof onDiagnoseGap === 'function') {
    const diagnoseBtn = testBtn(
      t('tests.remote.diagnose_gap'),
      'tests-remote-diagnose-gap-btn',
      'st-btn st-btn-xs',
      () => onDiagnoseGap({ dispatchTier: 'think', autoSend: false }),
      isRunning || !writable,
    );
    diagnoseBtn.setAttribute('data-dispatch', 'think');
    diagnoseBtn.setAttribute('data-auto-send', 'false');
    diagnoseBtn.title = t('tests.remote.diagnose_gap');
    execBarBtns.append(diagnoseBtn);
  }
  execBar.append(execBarLeft, execBarBtns);

  const roleGuide = mk(
    'div',
    t('tests.execute_boundary_note_current_scan_python_local_node_execute_script_local_smoke_full_minimal_sample'),
    'st-tests-role-guide',
  );
  roleGuide.setAttribute('data-testid', 'tests-action-role-guide');
  return { execBar, roleGuide };
}
