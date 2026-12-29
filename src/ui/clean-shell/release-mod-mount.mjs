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
// 发布与使用模块挂载入口：编排顶栏摘要、日常运行台、双轨演进、准出批准门禁、分享包与预检明细

import { t } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  areModuleExitAssertionsAllPassed,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
  renderReviewGateBlockerBanner,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import { renderWebUsabilityPanel } from './web-usability-panel.mjs';
import {
  computeReleaseGateContext,
  createReleaseActions,
  initReleaseRepoState,
} from './release-mod-gate.mjs';
import { renderReleaseDualTrackCard } from './release-mod-dual-track.mjs';
import { renderReleaseSkillpackCard } from './release-mod-skillpack.mjs';
import {
  renderReleaseDiagnosticsFold,
  renderReleaseGateCard,
} from './release-mod-diagnostics.mjs';
import { renderProfileConfigInvalidCard } from './profile-verify-facets.mjs';
import { renderProfileDeliveryChecklistCard } from './profile-deliver-facets.mjs';
import { renderReleaseGitAndWorkflowPanel } from './release-git-and-workflow-panel.mjs';
import { renderCausalAcceptanceCard, renderCausalUnknownActionStrip } from './causal-acceptance-card.mjs';
import { renderStage5PendingCleanupCard } from './stage5-pending-cleanup-card.mjs';
import { renderStage5InboxResolveCard } from './stage5-inbox-resolve-card.mjs';

export function mountCleanReleaseModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    repo,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onOpenTab,
    mountRealDailyPanel,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const isReadOnlyConsumer = Boolean(opts.isReadOnlyConsumer);
  if (!hasValidSelectedRepo(state, { repoId, repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'release',
        writable,
        isReadOnlyConsumer,
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const cleanState = ensureCleanShellState(state);
  const relState = cleanState.release;
  const testsState = cleanState.tests;
  const resolvedRepoId = String(repoId || state.repoId || snap?.repoId || repo?.id || '').trim();
  const curRepoId = resolvedRepoId || 'default';
  const curRepoName = repo?.displayName || repo?.name || snap?.repoName || t('release.current_project');

  const {
    relSlug,
    selectedRuntimeLlm,
    ptr,
    ptrSlices,
    hasRealRelease,
    lp,
    activeQuery: {
      selectedTrack,
      defaultSliceId,
      hasActiveDraft,
      statusKey: statusCacheKey,
      statusUrl,
    },
  } = initReleaseRepoState(relState, { curRepoId, repo, state, opts });

  const remountReleaseIfActive = () => {
    if ((!state.cleanTab || state.cleanTab === 'release') && (!state.repoId || state.repoId === curRepoId)) {
      mountCleanReleaseModule(host, opts);
    }
  };

  const profileContext = snap?.profileContext || null;
  const rawDeclaredSpecs = Array.isArray(profileContext?.declaredSpecs) ? profileContext.declaredSpecs : [];
  const inferredNonSfProfile = Boolean(
    profileContext
    && (
      profileContext.hasSkillFamilyPack === false
      || (rawDeclaredSpecs.length > 0 && !rawDeclaredSpecs.some(s => String(s || '').startsWith('skill-family')))
    ),
  );
  const exitGatePolicy = lp?.exitGatePolicy
    || profileContext?.exitGatePolicy
    || (snap?.configStatus === 'unconfigured'
      ? 'unconfigured'
      : (inferredNonSfProfile ? 'profile-exit-gates' : 'skill-family-three-truth'));
  const isUnconfiguredDir = snap?.configStatus === 'unconfigured' || exitGatePolicy === 'unconfigured';
  const isProfileMode = Boolean(profileContext && exitGatePolicy !== 'skill-family-three-truth');

  if (!isReadOnlyConsumer && !isProfileMode && !relState.preflightLoaded && typeof apiJson === 'function') {
    relState.preflightLoaded = true;
    void apiJson('/api/studio/release/preflight')
      .then(res => { relState.preflight = res; })
      .catch(() => null)
      .finally(() => {
        remountReleaseIfActive();
      });
  }
  testsState.onStatusSettledByKey ??= {};
  const needStatusFetch = Boolean(testsState.needsStatusRefresh) || !Object.hasOwn(testsState.statusByKey, statusCacheKey);
  if (resolvedRepoId && !isReadOnlyConsumer && needStatusFetch && testsState.loadingByKey[statusCacheKey]) {
    testsState.onStatusSettledByKey[statusCacheKey] = remountReleaseIfActive;
  } else if (resolvedRepoId && !isReadOnlyConsumer && needStatusFetch && typeof apiJson === 'function') {
    testsState.needsStatusRefresh = false;
    testsState.loadingByKey[statusCacheKey] = true;
    void apiJson(statusUrl)
      .then(res => {
        testsState.statusByKey[statusCacheKey] = res;
        testsState.statusByRepo[curRepoId] = res;
      })
      .catch(() => null)
      .finally(() => {
        testsState.loadingByKey[statusCacheKey] = false;
        const settledCb = testsState.onStatusSettledByKey?.[statusCacheKey];
        if (testsState.onStatusSettledByKey) delete testsState.onStatusSettledByKey[statusCacheKey];
        remountReleaseIfActive();
        if (typeof settledCb === 'function' && settledCb !== remountReleaseIfActive) settledCb();
      });
  }

  const gate = computeReleaseGateContext({
    state,
    snap,
    curRepoId,
    relState,
    testsState,
    statusCacheKey,
    selectedRuntimeLlm,
    hasRealRelease,
    lp,
    isReadOnlyConsumer,
    apiJson: resolvedRepoId ? apiJson : null,
    remountReleaseIfActive,
  });
  const {
    promoteBlockedByTest,
    gatePureDocsExempt,
    gateDeterministicExempt,
    gateMissingReasons,
    promoteBlockedAny,
    aiReceiptDrift,
  } = gate;

  const { handlePromoteLive, handleStartDraft, handlePromoteDraft } = createReleaseActions({
    state,
    curRepoId,
    relSlug,
    defaultSliceId,
    selectedRuntimeLlm,
    ptr,
    ptrSlices,
    relState,
    testsState,
    promoteBlockedAny,
    writable,
    apiPost,
    onToast,
    opts,
    remountReleaseIfActive,
  });
  relState.deliverySummaryByRepo = relState.deliverySummaryByRepo || {};
  relState.deliverySummaryLoadingByRepo = relState.deliverySummaryLoadingByRepo || {};
  const cachedDeliverySummary = resolvedRepoId ? (relState.deliverySummaryByRepo[resolvedRepoId] || null) : null;
  if (isProfileMode && resolvedRepoId && !isReadOnlyConsumer && typeof apiJson === 'function' && !cachedDeliverySummary && !relState.deliverySummaryLoadingByRepo[resolvedRepoId]) {
    relState.deliverySummaryLoadingByRepo[resolvedRepoId] = true;
    void apiJson(`/api/studio/delivery/summary?repo=${encodeURIComponent(resolvedRepoId)}`)
      .then(res => { relState.deliverySummaryByRepo[resolvedRepoId] = res; })
      .catch(() => { relState.deliverySummaryByRepo[resolvedRepoId] = { ok: false, hasGit: false, openReturnCount: 0, pendingConfirmCount: 0 }; })
      .finally(() => {
        relState.deliverySummaryLoadingByRepo[resolvedRepoId] = false;
        if (!state.repoId || state.repoId === resolvedRepoId) remountReleaseIfActive();
      });
  }

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-release');

    const releaseExitPassed = !isReadOnlyConsumer
      && hasRealRelease
      && !promoteBlockedByTest
      && areModuleExitAssertionsAllPassed(state, snap, opts, 'release', true);
    const verifyStageButtonLabel = (gateDeterministicExempt || gatePureDocsExempt)
      ? t('release.go_run_script_tests')
      : t('release.go_tests_blind_eval');
    const verifyStageShortLabel = (gateDeterministicExempt || gatePureDocsExempt)
      ? t('release.go_run_script_tests_ui_2559')
      : t('release.go_tests_blind_eval_ui_2560');
    const refreshReleaseAction = {
      label: relState._refreshBusy
        ? t('release.refresh_release_status_loading')
        : (isProfileMode ? t('release.refresh_gate_status') : t('release.refresh_release_status')),
      testId: 'page-primary-release-refresh-btn',
      disabled: Boolean(relState._refreshBusy),
      onClick: async () => {
        if (relState._refreshBusy) return;
        relState._refreshBusy = true;
        remountReleaseIfActive();
        try {
          testsState.needsStatusRefresh = true;
          relState.preflightLoaded = false;
          const prevCausal = relState.deliverySummaryByRepo?.[curRepoId]?.causalAcceptance || null;
          if (prevCausal) {
            relState.lastCausalAcceptanceByRepo = relState.lastCausalAcceptanceByRepo || Object.create(null);
            relState.lastCausalAcceptanceByRepo[curRepoId] = prevCausal;
          }
          if (relState.deliverySummaryByRepo) delete relState.deliverySummaryByRepo[curRepoId];
          if (relState.gitWorkflowByRepo?.[curRepoId]) relState.gitWorkflowByRepo[curRepoId].summary = null;
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
        } finally {
          relState._refreshBusy = false;
          remountReleaseIfActive();
        }
      },
    };

    const renderReceiptDriftRemediation = () => {
      if (isReadOnlyConsumer || !(Number(aiReceiptDrift) > 0)) return null;
      const driftRow = mk('div', null, 'st-notice-banner is-warn st-graph-controls');
      driftRow.setAttribute('role', 'alert');
      driftRow.setAttribute('data-testid', 'release-drift-blocker-row');
      driftRow.append(
        mk('span', t('release.receipt_drift_author_hint', { ai_receipt_drift: Number(aiReceiptDrift) })),
        testBtn(
          t('release.receipt_drift_go_stage2_review'),
          'release-drift-go-review-btn',
          'st-btn st-btn-xs',
          () => {
            cleanState.requirements.subView = 'review';
            onOpenTab?.('requirements');
          },
        ),
      );
      return driftRow;
    };

    if (isReadOnlyConsumer && isUnconfiguredDir) {
      const ov = snap?.unconfiguredOverview || {};
      const scriptsCnt = Array.isArray(ov.scripts) ? ov.scripts.length : 0;
      const sheetsCnt = Array.isArray(ov.spreadsheets) ? ov.spreadsheets.length : 0;
      const reportsCnt = Array.isArray(ov.htmlReports) ? ov.htmlReports.length : 0;
      const docsCnt = Array.isArray(ov.docs) ? ov.docs.length : 0;
      const totalCnt = Number(ov.totalFiles ?? (scriptsCnt + sheetsCnt + reportsCnt + docsCnt)) || 0;
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'zinc',
        exitAssertionsPassed: false,
        conclusionText: t('release.readonly_view_curreponame_current_plain_local_dir_raw_file_zero_change_not_yet_release_tool_delivery_checklist', { cur_repo_name: curRepoName }),
        primaryAction: null,
        secondaryActions: [],
      }));
      const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
      const roUnconfCard = mk('section', null, 'st-card st-wb-panel-card');
      roUnconfCard.setAttribute('data-testid', 'colleague-unconfigured-readonly-card');
      const roHead = mk('div', null, 'st-focus-card-head');
      roHead.append(
        mk('h2', t('release.readonly_dir_overview_curreponame', { cur_repo_name: curRepoName }), 'st-wb-h3'),
        badge(t('release.plain_dir_readonly_protect'), 'zinc'),
      );
      roUnconfCard.append(
        roHead,
        mk(
          'p',
          t('release.mount_readonly_dir_inventory_summary', { total: totalCnt, scripts: scriptsCnt, sheets: sheetsCnt, reports: reportsCnt, docs: docsCnt }),
          'st-muted-xs',
        ),
        mk(
          'p',
          t('release.current_dir_not_configured_release_colleague_official_tool_delivery_checklist_switch_published_project_left_available_tools_list_project_switcher_safe_back'),
          'st-muted-xs',
        ),
      );
      primaryCanvas.append(roUnconfCard);
      wrap.append(primaryCanvas);
      host.append(wrap);
      return;
    }

    if (isProfileMode) {
      if (exitGatePolicy === 'unconfigured') {
        wrap.append(renderCanonicalPageSummaryStrip(doc, {
          pageId: 'release',
          statusTone: 'zinc',
          exitAssertionsPassed: false,
          conclusionText: t('release.curreponame_not_yet_init_project_config_go_concept_dialogue_done_setup_chain', { cur_repo_name: curRepoName }),
          secondaryActions: isReadOnlyConsumer
            ? []
            : [{ label: t('release.go_setup_chain'), testId: 'release-unconf-go-dialogue-btn', onClick: () => onOpenTab?.('dialogue') }],
        }));
        const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
        const emptyCard = mk('section', null, 'st-card st-wb-panel-card');
        emptyCard.setAttribute('data-testid', 'release-unconfigured-card');
        const preflightList = mk('ul', null, 'st-muted-xs st-plain-list');
        preflightList.append(
          mk('li', t('release.x_1_init_project_config_select_items_business_dir_profile')),
          mk('li', t('release.x_2_setup_chain_supplement_artifact_graph_requirement_design_acceptance_tests_traceability_deliver')),
          mk('li', t('release.x_3_done_stage_tests_three_track_check_delivery_checklist_release_conclusion')),
        );
        emptyCard.append(
          mk('strong', t('release.pending_chain_delivery_checklist')),
          mk('p', t('release.doc_requirement_full_draft_skipped_prepare_done_project_profile_init_artifact_graph_setup_chain_page_profile'), 'st-muted-xs'),
          preflightList,
        );
        primaryCanvas.append(emptyCard);
        wrap.append(primaryCanvas);
        host.append(wrap);
        return;
      }
      if (exitGatePolicy === 'profile-config-invalid') {
        wrap.append(renderCanonicalPageSummaryStrip(doc, {
          pageId: 'release',
          statusTone: 'rose',
          exitAssertionsPassed: false,
          conclusionText: t('release.curreponame_profile_config_check_failed_fix_artifact_graph_config_yaml_profilepacks_config', { cur_repo_name: curRepoName }),
          secondaryActions: isReadOnlyConsumer ? [] : [refreshReleaseAction],
        }));
        const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
        primaryCanvas.append(renderProfileConfigInvalidCard({
          mk,
          badge,
          testBtn,
          profileContext,
          onOpenExecutionDrawer: isReadOnlyConsumer ? null : opts.onOpenExecutionDrawer,
        }));
        wrap.append(primaryCanvas);
        host.append(wrap);
        return;
      }

      const profileExitGates = lp?.profileExitGates || null;
      const openReturnCountNow = Number(cachedDeliverySummary?.openReturnCount || 0);
      const fallbackPendingConfirmCount = Number(lp?.threeTruthGate?.pendingConfirmCount || 0);
      const pendingConfirmCountNow = Math.max(
        Number(cachedDeliverySummary?.pendingConfirmCount || 0),
        fallbackPendingConfirmCount,
      );
      const allOk = Boolean(profileExitGates?.allBlockingPassed) && openReturnCountNow === 0 && pendingConfirmCountNow === 0;
      const hasIndirect = Boolean(profileExitGates?.hasIndirectEvidence);
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: allOk ? 'indigo' : 'amber',
        exitAssertionsPassed: false,
        conclusionText: isReadOnlyConsumer
          ? (allOk ? t('release.mount_profile_readonly_all_ok', { repo: curRepoName }) : t('release.mount_profile_readonly_still_blocked', { repo: curRepoName }))
          : (allOk
            ? (hasIndirect ? t('release.mount_profile_all_ok_with_indirect', { repo: curRepoName }) : t('release.mount_profile_all_ok', { repo: curRepoName }))
            : (openReturnCountNow > 0
              ? t('release.curreponame_openreturncountnow_items_open_rework_items_enter_deliver', { cur_repo_name: curRepoName, open_return_count_now: openReturnCountNow })
              : (pendingConfirmCountNow > 0
                ? t('release.curreponame_pendingconfirmcountnow_items_to_confirm_revise_confirm_rollback_enter_deliver', { cur_repo_name: curRepoName, pending_confirm_count_now: pendingConfirmCountNow })
                : t('release.curreponame_blocked_gate_pending_supplement_supplement_verify_items_enter_deliver', { cur_repo_name: curRepoName })))),
        secondaryActions: isReadOnlyConsumer ? [] : [refreshReleaseAction],
      }));
      const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
      if (gate.reviewGate?.blocked && !isReadOnlyConsumer) {
        const relGateBanner = renderReviewGateBlockerBanner(doc, gate.reviewGate, {
          onGoReview: () => {
            cleanState.requirements.subView = 'review';
            onOpenTab?.('requirements');
          },
        });
        if (relGateBanner) primaryCanvas.append(relGateBanner);
      }
      const relDriftRowProfile = renderReceiptDriftRemediation();
      if (relDriftRowProfile) primaryCanvas.append(relDriftRowProfile);
      primaryCanvas.append(renderProfileDeliveryChecklistCard({
        mk,
        badge,
        testBtn,
        curRepoId,
        curRepoName,
        profileContext,
        profileExitGates,
        deliverySummary: cachedDeliverySummary,
        fallbackPendingConfirmCount,
        isReadOnlyConsumer,
        writable,
        apiPost,
        relState,
        onRefresh: async () => {
          testsState.needsStatusRefresh = true;
          delete relState.deliverySummaryByRepo[curRepoId];
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
          remountReleaseIfActive();
        },
        onOpenTab: isReadOnlyConsumer ? null : onOpenTab,
        onOpenExecutionDrawer: isReadOnlyConsumer ? null : opts.onOpenExecutionDrawer,
        onOpenAnchorSession: isReadOnlyConsumer ? null : opts.onOpenAnchorSession,
      }));
      const profileGitPanel = resolvedRepoId
        ? renderReleaseGitAndWorkflowPanel(doc, {
            curRepoId: resolvedRepoId,
            curRepoName,
            relState,
            writable,
            isReadOnlyConsumer,
            reviewGate: gate.reviewGate,
            releaseBlocked: !allOk || Boolean(gate.reviewGate?.blocked),
            releaseBlockedReasons: [
              ...(Array.isArray(profileExitGates?.blockingReasons) ? profileExitGates.blockingReasons : []),
              ...(openReturnCountNow > 0 ? [t('release.openreturncountnow_items_open_rework', { open_return_count_now: openReturnCountNow })] : []),
              ...(pendingConfirmCountNow > 0 ? [t('release.pendingconfirmcountnow_items_to_confirm_revise', { pending_confirm_count_now: pendingConfirmCountNow })] : []),
            ],
            apiJson,
            apiPost,
            onToast,
            onOpenAnchorSession: opts.onOpenAnchorSession,
            remountReleaseIfActive,
          })
        : null;
      if (profileGitPanel) primaryCanvas.append(profileGitPanel);
      wrap.append(primaryCanvas);
      host.append(wrap);
      return;
    }
    if (isReadOnlyConsumer) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: hasRealRelease ? 'emerald' : 'zinc',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: hasRealRelease
          ? t('release.curreponame_published_official_version_daily_run_console_verify_signoff', { cur_repo_name: curRepoName })
          : t('release.curreponame_not_yet_release_author_done_verify_release', { cur_repo_name: curRepoName }),
      }));
    } else if (!hasRealRelease && promoteBlockedAny) {
      const missingCount = Math.max(1, gateMissingReasons.length);
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'amber',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: t('release.curreponame_missingcount_items_release_release_gate_verify_pending_supplement_supplement_check_items_enable_release', { cur_repo_name: curRepoName, missing_count: missingCount }),
        secondaryActions: [refreshReleaseAction],
      }));
    } else if (!hasRealRelease) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'indigo',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: t('release.curreponame_not_yet_enable_signature_release_preflight_trial_skillpack_release_gate_approve_enable_release', { cur_repo_name: curRepoName }),
        secondaryActions: [
          { label: verifyStageShortLabel, testId: 'release-summary-go-tests-btn', onClick: () => onOpenTab?.('tests') },
        ],
      }));
    } else if (hasActiveDraft) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'indigo',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: t('release.curreponame_in_progress_run_release_isolated_edit_draft_verify_passed_promote_draft_release', { cur_repo_name: curRepoName }),
        secondaryActions: [
          { label: t('release.go_check_draft_measured'), testId: 'release-summary-go-tests-btn', onClick: () => onOpenTab?.('tests') },
        ],
        primaryAction: {
          label: relState.draftBusy ? t('release.handle') : t('release.promote_draft_release'),
          testId: 'page-primary-release-promote-draft-btn',
          disabled: relState.draftBusy || !writable,
          onClick: () => { void handlePromoteDraft(); },
        },
      }));
    } else {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'emerald',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: t('release.curreponame_online_release_run_full_rule_impact_colleague_daily_isolated_draft', { cur_repo_name: curRepoName }),
        primaryAction: {
          label: relState.draftBusy ? t('release.handle') : t('release.iteration_draft'),
          testId: 'page-primary-release-start-draft-btn',
          disabled: relState.draftBusy || !writable,
          onClick: () => { void handleStartDraft(); },
        },
      }));
    }

    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
    if (gate.reviewGate?.blocked && !isReadOnlyConsumer) {
      const relGateBanner = renderReviewGateBlockerBanner(doc, gate.reviewGate, {
        onGoReview: () => {
          cleanState.requirements.subView = 'review';
          onOpenTab?.('requirements');
        },
      });
      if (relGateBanner) primaryCanvas.append(relGateBanner);
    }
    const relDriftRow = renderReceiptDriftRemediation();
    if (relDriftRow) primaryCanvas.append(relDriftRow);
    const stableCausalAcceptance = cachedDeliverySummary?.causalAcceptance
      || relState.lastCausalAcceptanceByRepo?.[curRepoId]
      || null;
    if (cachedDeliverySummary?.causalAcceptance) {
      relState.lastCausalAcceptanceByRepo = relState.lastCausalAcceptanceByRepo || Object.create(null);
      relState.lastCausalAcceptanceByRepo[curRepoId] = cachedDeliverySummary.causalAcceptance;
    }
    const relCausalCard = renderCausalAcceptanceCard({ mk, badge, causalAcceptance: stableCausalAcceptance });
    if (relCausalCard) {
      primaryCanvas.append(relCausalCard);
      const unknownStrip = renderCausalUnknownActionStrip({
        mk,
        testBtn,
        causalAcceptance: stableCausalAcceptance,
        isReadOnlyConsumer,
        writable,
        onOpenExecutionDrawer: opts.onOpenExecutionDrawer,
        onOpenTab,
      });
      if (unknownStrip) primaryCanvas.append(unknownStrip);
    }
    const pendingConfirmForCleanup = Math.max(Number(cachedDeliverySummary?.pendingConfirmCount || 0), Number(lp?.threeTruthGate?.pendingConfirmCount || 0));
    const hasStage5CleanupDone = Boolean(relState.stage5CleanupByRepo?.[curRepoId]?.done);
    if (!isReadOnlyConsumer && (pendingConfirmForCleanup > 0 || hasStage5CleanupDone)) {
      const cleanupCard = renderStage5PendingCleanupCard({
        mk, badge, testBtn, curRepoId, writable, apiPost, relState,
        onRefresh: async () => {
          testsState.needsStatusRefresh = true;
          const prevCausal = relState.deliverySummaryByRepo?.[curRepoId]?.causalAcceptance || null;
          if (prevCausal) {
            relState.lastCausalAcceptanceByRepo = relState.lastCausalAcceptanceByRepo || Object.create(null);
            relState.lastCausalAcceptanceByRepo[curRepoId] = prevCausal;
          }
          delete relState.deliverySummaryByRepo[curRepoId];
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
          remountReleaseIfActive();
        },
      });
      if (cleanupCard) primaryCanvas.append(cleanupCard);
    }
    if (!isReadOnlyConsumer) {
      const inboxResolveCard = renderStage5InboxResolveCard(doc, { state, relState, curRepoId, writable, isReadOnlyConsumer, apiJson, apiPost, onToast });
      if (inboxResolveCard) primaryCanvas.append(inboxResolveCard);
    }
    wrap.append(primaryCanvas);
    host.append(wrap);

    if (hasRealRelease && typeof mountRealDailyPanel === 'function') {
      const dailySlot = mk('div', null, 'clean-daily-run-slot');
      primaryCanvas.append(dailySlot);
      mountRealDailyPanel(dailySlot);
    } else if (isReadOnlyConsumer && !hasRealRelease) {
      const pendingCard = mk('section', null, 'st-card st-focus-card');
      pendingCard.setAttribute('data-testid', 'clean-consumer-pending-release');
      const pHead = mk('div', null, 'st-focus-card-head');
      pHead.append(
        mk('h2', t('release.official_tool_deliver_curreponame', { cur_repo_name: curRepoName }), 'st-wb-h3'),
        badge(t('release.author_release'), 'zinc'),
      );
      const workspaceRepos = Array.isArray(state?.repos) ? state.repos.filter(Boolean) : [];
      const switchableRepos = workspaceRepos.filter(r => String(r?.id || '') !== String(curRepoId));
      const openProjectSwitcherFallback = () => {
        const docRef = doc || (typeof document !== 'undefined' ? document : null);
        if (!docRef) return;
        for (const authorId of ['st-wizard-repo-btn', 'st-add-repo-btn']) {
          const authorNode = docRef.getElementById?.(authorId);
          if (!authorNode) continue;
          if (typeof authorNode.remove === 'function') authorNode.remove();
          else authorNode.parentNode?.removeChild?.(authorNode);
        }
        const pop = docRef.getElementById?.('st-repo-popover');
        const trig = docRef.getElementById?.('st-repo-trigger');
        if (pop) pop.hidden = false;
        trig?.setAttribute?.('aria-expanded', 'true');
      };
      const pActRow = mk('div', null, 'st-graph-controls');
      pActRow.style.marginTop = '8px';
      pActRow.append(
        testBtn(t('release.refresh_check_release_status'), 'colleague-refresh-release-btn', 'st-btn st-btn-xs', async () => {
          try {
            await opts.onRefreshRelease?.();
            onToast?.(t('release.rerun_check_release_status'), { tone: 'zinc' });
          } catch {
            onToast?.(t('release.refresh_status_failed_retry'), { tone: 'warn' });
          }
        }),
        testBtn(t('release.switch_other_project'), 'colleague-switch-project-btn', 'st-btn st-btn-xs', () => {
          if (switchableRepos.length > 0) {
            if (typeof opts.onOpenProjectSwitcher === 'function') opts.onOpenProjectSwitcher();
            else openProjectSwitcherFallback();
            return;
          }
          onToast?.(t('release.switch_other_project_empty_single'), { tone: 'zinc' });
        }),
      );
      pendingCard.append(
        pHead,
        mk('p', t('release.current_project_not_yet_release_signature_release_done_tests_blind_eval_release_button_refresh'), 'st-muted-xs'),
        pActRow,
      );
      if (switchableRepos.length === 0) {
        const switchEmptyHint = mk('p', t('release.switch_other_project_empty_single'), 'st-muted-xs');
        switchEmptyHint.setAttribute('data-testid', 'colleague-switch-project-empty');
        pendingCard.append(switchEmptyHint);
      }
      primaryCanvas.append(pendingCard);
    } else if (!hasRealRelease && !promoteBlockedAny) {
      const guideCard = mk('section', null, 'st-card st-focus-card');
      guideCard.setAttribute('data-testid', 'clean-release-empty-guide');
      const gHead = mk('div', null, 'st-focus-card-head');
      gHead.append(
        mk('h2', t('release.controlled_release_trial_share_curreponame', { cur_repo_name: curRepoName }), 'st-wb-h3'),
        badge(t('release.release_gate_verify_passed_enable_release'), 'emerald'),
      );
      guideCard.append(
        gHead,
        mk('p', t('release.current_project_completed_all_release_gate_verify_approve_enable_release_export_offline_trial_skillpack'), 'st-muted-xs'),
      );
      primaryCanvas.append(guideCard);
    }

    if (isReadOnlyConsumer) {
      return;
    }

    if (hasRealRelease) {
      primaryCanvas.append(renderReleaseDualTrackCard({
        mk,
        badge,
        testBtn,
        state,
        relState,
        testsState,
        curRepoId,
        defaultSliceId,
        selectedTrack,
        hasActiveDraft,
        ptr,
        ptrSlices,
        writable,
        apiJson,
        apiPost,
        onToast,
        opts,
        remountReleaseIfActive,
        handleStartDraft,
        handlePromoteDraft,
      }));
    }

    const packCard = renderReleaseSkillpackCard({
      mk,
      badge,
      testBtn,
      state,
      relState,
      repo,
      curRepoId,
      defaultSliceId,
      selectedRuntimeLlm,
      promoteBlockedAny,
      writable,
      apiPost,
      onToast,
      opts,
      remountReleaseIfActive,
    });

    primaryCanvas.append(renderReleaseGateCard({
      mk,
      badge,
      testBtn,
      state,
      gate,
      verifyStageButtonLabel,
      writable,
      onOpenTab,
      onOpenExecutionDrawer: isReadOnlyConsumer ? null : opts.onOpenExecutionDrawer,
      handlePromoteLive,
    }));

    if (!isReadOnlyConsumer) {
      const wuRelPanel = renderWebUsabilityPanel(doc, {
        stageId: 'activate_or_publish',
        curRepoId,
        writable,
        state,
        apiJson,
        apiPost,
        onToast,
        onRemount: remountReleaseIfActive,
        onRefreshLifecycle: opts.onRefreshRelease || opts.onRefreshEnvAndRail,
      });
      if (wuRelPanel) {
        primaryCanvas.append(wuRelPanel);
      }
    }

    primaryCanvas.append(packCard);

    const sfGitPanel = resolvedRepoId
      ? renderReleaseGitAndWorkflowPanel(doc, {
          curRepoId: resolvedRepoId,
          curRepoName,
          relState,
          writable,
          isReadOnlyConsumer,
          reviewGate: gate.reviewGate,
          releaseBlocked: promoteBlockedAny || Boolean(gate.reviewGate?.blocked),
          releaseBlockedReasons: gateMissingReasons,
          apiJson,
          apiPost,
          onToast,
          onOpenAnchorSession: opts.onOpenAnchorSession,
          remountReleaseIfActive,
        })
      : null;
    if (sfGitPanel) wrap.append(sfGitPanel);

    wrap.append(renderReleaseDiagnosticsFold({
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
    }));
  }, { doc });
  opts.onAfterModuleRender?.();
}
