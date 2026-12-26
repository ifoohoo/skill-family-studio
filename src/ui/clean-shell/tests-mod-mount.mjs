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
// 模块 4 挂载入口：测试与盲测（统一测试台账 + 一键冒烟/全量/单脚本实时流式试跑 + 会话轨迹防伪核验）

import { t, resolveServerMessage } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
  renderReviewGateBlockerBanner,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import { renderBlindEvalCard } from './dialogue-clarify-eval-cards.mjs';
import {
  ensureWebUsabilityStatusLoaded,
  renderWebUsabilityPanel,
} from './web-usability-panel.mjs';
import { renderThreeTrackVerificationConsole } from './tests-three-track-hub.mjs';
import {
  deriveTestsStatusModel,
  resolveActiveTestStatusQuery,
} from './tests-mod-status.mjs';
import { createTestsRunnerController } from './tests-mod-runner.mjs';
import {
  renderTestsE2eSpecsCard,
  renderTestsPrimacyScriptsCard,
  renderTestsSampleTrialSection,
} from './tests-mod-cards.mjs';
import { renderTestsDiagnosticsFold } from './tests-mod-diagnostics.mjs';
import { renderTestsPanelLocalOverflowMenu, resolveRunContextFromSources } from './tests-v019-actions.mjs';
import { createTestsRunsReportSection } from './tests-runs-report-viewer.mjs';
import { renderIsolatedBlindwalkCard } from './tests-isolated-blindwalk.mjs';
import {
  renderProfileConfigInvalidCard,
  renderProfileExitGatesCard,
  renderRemoteReceiptImportCard,
} from './profile-verify-facets.mjs';

export function mountCleanTestsModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onRefreshRepo,
    onOpenArtifactDoc,
    onOpenExecutionDrawer,
    onLoadTrials,
    onLoadStb,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  if (!hasValidSelectedRepo(state, { repoId, repo: opts.repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'tests',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const cleanState = ensureCleanShellState(state);
  const tsState = cleanState.tests;
  const curRepoId = repoId || state.repoId || 'default';

  const lp = opts.lifecycleProgress || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const profileContext = snap?.profileContext || null;
  const exitGatePolicy = lp?.exitGatePolicy || profileContext?.exitGatePolicy || 'skill-family-three-truth';
  const isProfileMode = Boolean(profileContext && exitGatePolicy !== 'skill-family-three-truth');
  const verifyFacets = new Set(Array.isArray(profileContext?.verifyFacets) ? profileContext.verifyFacets : []);
  const profileExitGates = lp?.profileExitGates || null;
  const {
    selectedTrack: statusQueryTrack,
    querySliceId: statusQuerySliceId,
    statusKey,
    statusUrl,
  } = resolveActiveTestStatusQuery(state, curRepoId, lp, { useReleaseSelectedTrack: false });

  tsState.onStatusSettledByKey ??= {};
  const remountTestsIfActive = () => {
    if ((!state.cleanTab || state.cleanTab === 'tests') && (!state.repoId || state.repoId === curRepoId)) {
      mountCleanTestsModule(host, opts);
    }
  };
  const fetchTestsStatus = (force = false) => {
    const needsForce = force || Boolean(tsState.needsStatusRefresh);
    if (!needsForce && Object.hasOwn(tsState.statusByKey, statusKey)) return;
    if (tsState.loadingByKey[statusKey] && !force) {
      tsState.onStatusSettledByKey[statusKey] = remountTestsIfActive;
      return;
    }
    if (typeof apiJson !== 'function') return;
    tsState.needsStatusRefresh = false;
    tsState.loadingByKey[statusKey] = true;
    void apiJson(statusUrl)
      .then(res => {
        tsState.statusByKey[statusKey] = res;
        tsState.statusByRepo[curRepoId] = res;
      })
      .catch(() => {
        tsState.statusByKey[statusKey] = null;
        tsState.statusByRepo[curRepoId] = null;
      })
      .finally(() => {
        tsState.loadingByKey[statusKey] = false;
        const settledCb = tsState.onStatusSettledByKey?.[statusKey];
        if (tsState.onStatusSettledByKey) delete tsState.onStatusSettledByKey[statusKey];
        remountTestsIfActive();
        if (typeof settledCb === 'function' && settledCb !== remountTestsIfActive) settledCb();
      });
  };
  fetchTestsStatus(false);

  const statusPayload = tsState.statusByKey[statusKey] || tsState.statusByRepo[curRepoId] || null;
  const {
    normalizedSuite,
    testFiles,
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
  } = deriveTestsStatusModel({
    tsState,
    statusPayload,
    snap,
    curRepoId,
    statusQueryTrack,
  });

  const testsReviewGate = computeActiveReviewGateState(state, snap, curRepoId);
  const reviewGateBlocked = Boolean(testsReviewGate.blocked && !opts.isReadOnlyConsumer);
  const reviewGateCount = testsReviewGate.blockingCount || testsReviewGate.unresolvedAnnotations || 0;
  const effectiveTestWritable = Boolean(writable && !reviewGateBlocked);
  const getRunContext = () => resolveRunContextFromSources({
    statusPayload: tsState.statusByKey[statusKey] || tsState.statusByRepo[curRepoId] || statusPayload,
    snap,
    normalizedSuite,
    tsState,
  });
  const v019ActionContext = {
    state,
    cleanState,
    tsState,
    repoId: curRepoId,
    repoName: snap?.projectName || snap?.repoName || curRepoId,
    writable: effectiveTestWritable,
    apiPost,
    onToast,
    onOpenTab: opts.onOpenTab,
    rootCauseTimeoutMs: opts.rootCauseTimeoutMs,
    getRunContext,
    runContext: getRunContext(),
  };
  tsState.v019ActionContext = v019ActionContext;
  const refreshApprovalStatus = async () => {
    if (typeof apiJson !== 'function') return null;
    try {
      const res = await apiJson(statusUrl, { cache: 'no-store' });
      if (res) {
        tsState.statusByKey[statusKey] = res;
        tsState.statusByRepo[curRepoId] = res;
      }
      return res;
    } catch {
      return null;
    }
  };

  const { startTestRun, attachActiveTestRun, renderExecToolbarAndConsole } = createTestsRunnerController({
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
    writable,
    reviewGateBlocked,
    reviewGateCount,
    apiJson,
    apiPost,
    onToast,
    onRefreshRepo,
    onLoadTrials,
    fetchTestsStatus,
    remountTestsIfActive,
    opts,
  });

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const root = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    root.setAttribute('data-testid', 'clean-panel-tests');

    const isInitialStatusSyncing = Boolean(!statusPayload && tsState.loadingByKey[statusKey]);
    const hasPythonTests = testFiles.some(f => f?.runtimeKind === 'python' || String(f?.path || f || '').endsWith('.py'))
      || (Array.isArray(statusPayload?.discoveredRuntimeKinds) && statusPayload.discoveredRuntimeKinds.includes('python'));

    if (isProfileMode && exitGatePolicy === 'profile-config-invalid') {
      root.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'tests',
        statusTone: 'rose',
        exitAssertionsPassed: false,
        conclusionText: t('tests.project_profile_config_validate_failed_artifact_graph_config_yaml_profilepacks_config'),
        metaBadges: [],
        secondaryActions: [],
      }));
      const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
      if (reviewGateBlocked) {
        const tGateBanner = renderReviewGateBlockerBanner(doc, testsReviewGate, {
          onGoReview: () => {
            cleanState.requirements.subView = 'review';
            opts.onOpenTab?.('requirements');
          },
        });
        if (tGateBanner) primaryCanvas.append(tGateBanner);
      }
      primaryCanvas.append(renderProfileConfigInvalidCard({
        mk,
        badge,
        testBtn,
        profileContext,
        onOpenExecutionDrawer,
      }));
      root.append(primaryCanvas);
      host.append(root);
      return;
    }

    const effectiveGateMeta = isInitialStatusSyncing
      ? { label: t('tests.in_progress_sync_local_tests_status'), tone: 'zinc' }
      : (isProfileMode && exitGatePolicy === 'unconfigured'
        ? { label: t('tests.initialize_project_config'), tone: 'zinc' }
        : (isProfileMode && profileExitGates
          ? (profileExitGates.allBlockingPassed
            ? { label: profileExitGates.hasIndirectEvidence ? t('tests.profile_gate_passed_remote_evidence') : t('tests.profile_blocked_gate_passed'), tone: 'emerald' }
            : { label: t('tests.profile_gate_pending_fill'), tone: 'amber' })
          : gateMeta));
    const effectiveConclusionText = isInitialStatusSyncing
      ? (testFiles.length > 0
        ? t('tests.mount.syncing_scripts', { label: effectiveGateMeta.label, count: testFiles.length })
        : t('tests.mount.syncing_idle', { label: effectiveGateMeta.label }))
      : (isProfileMode && exitGatePolicy === 'unconfigured'
        ? (testFiles.length > 0
          ? t('tests.mount.unconfigured_scripts', { label: effectiveGateMeta.label, count: testFiles.length })
          : t('tests.mount.unconfigured_no_scripts', { label: effectiveGateMeta.label }))
        : `${effectiveGateMeta.label} | ${testsMetricsSentence}`);

    const isColleagueViewer = Boolean(
      state.navState?.entryRole === 'colleague'
      || state.navState?.previewRole === 'colleague'
      || state.navState?.consumerLockMode === 'locked_consumer',
    );
    const canDispatchAuthor = Boolean(writable && !isColleagueViewer);
    const isReadOnlyConsumer = Boolean(
      isColleagueViewer
      || state?.uiPersona === 'colleague'
      || state?.consumerLocked
      || !writable,
    );
    const summaryStrip = renderCanonicalPageSummaryStrip(doc, {
      pageId: 'tests',
      statusTone: effectiveGateMeta.tone,
      exitAssertionsPassed: !isInitialStatusSyncing && effectiveGateMeta.tone === 'emerald' && areModuleExitAssertionsAllPassed(state, snap, opts, 'tests', true),
      conclusionText: effectiveConclusionText,
      metaBadges: summaryMeta,
      secondaryActions: [],
    });
    if (isInitialStatusSyncing) {
      summaryStrip.setAttribute('data-tests-status-syncing', '1');
    }
    root.append(summaryStrip);
    const localOverflowMenu = renderTestsPanelLocalOverflowMenu({
      mk,
      canDispatch: canDispatchAuthor,
      onOpenReworkDialog: opts.onOpenReworkDialog,
      defaultStage: 'design',
      defaultReason: effectiveGateMeta.tone === 'emerald'
        ? t('tests.current_tests_passed_full_requirement_scope_design_proposal')
        : t('tests.current_verify_phase_failed_gate_failed_items_check_revision_requirement_design_proposal'),
    });
    if (localOverflowMenu) root.append(localOverflowMenu);

    if (reviewGateBlocked) {
      const tGateBanner = renderReviewGateBlockerBanner(doc, testsReviewGate, {
        onGoReview: () => {
          cleanState.requirements.subView = 'review';
          opts.onOpenTab?.('requirements');
        },
      });
      if (tGateBanner) {
        tGateBanner.setAttribute('data-tests-review-gate-blocked', '1');
        root.append(tGateBanner);
      }
    }

    const showTestSuiteFacet = !isProfileMode || exitGatePolicy === 'unconfigured' || verifyFacets.has('test-suite');
    const showE2eSpecsFacet = !isProfileMode || verifyFacets.has('e2e-specs');
    const showBlindEvalFacet = !isProfileMode;
    const showWebUsabilityFacet = !isProfileMode || verifyFacets.has('web-usability');
    const threeTrackSummary = statusPayload?.threeTrackSummary || null;
    const isThreeTrackEligible = Boolean(
      !isColleagueViewer
      && !isProfileMode
      && exitGatePolicy === 'skill-family-three-truth'
      && (threeTrackSummary
        ? threeTrackSummary.eligible === true
        : snap?.testSuite?.threeTrackEligible === true),
    );
    let wuPanelHostedInThreeTrack = false;
    let wuStatusForThreeTrack = null;
    let wuPanelElForThreeTrack = null;
    if (isThreeTrackEligible && showWebUsabilityFacet) {
      wuStatusForThreeTrack = ensureWebUsabilityStatusLoaded(state, curRepoId, 'build_test_and_verify', apiJson, remountTestsIfActive);
      wuPanelElForThreeTrack = renderWebUsabilityPanel(doc, {
        stageId: 'build_test_and_verify',
        curRepoId,
        writable: effectiveTestWritable,
        state,
        apiJson,
        apiPost,
        onToast,
        onRemount: remountTestsIfActive,
        onRefreshLifecycle: opts.onRefreshRepo,
      });
      wuPanelHostedInThreeTrack = Boolean(wuPanelElForThreeTrack);
    }

    const isRemoteOnlySuite = Boolean(isPythonOnlySuite && statusPayload?.hasLocalRunnableTests !== true);
    if (showTestSuiteFacet) {
      renderExecToolbarAndConsole(root, {
        isSmokeAvailable,
        isRemoteOnlySuite,
        elapsedSecNow,
        isRunningFull,
        isRunningSmoke,
        renderCustomToolbar: isThreeTrackEligible
          ? actionButtonEls => renderThreeTrackVerificationConsole({
            mk,
            badge,
            testBtn,
            tsState,
            curRepoId,
            writable: effectiveTestWritable,
            testFiles,
            isHydrating: isInitialStatusSyncing,
            isFullSuiteValidPass,
            threeTrackSummary,
            readonlyLocked: !writable,
            reviewGateBlocked,
            reviewGateCount,
            actionButtonEls,
            wuStatus: wuStatusForThreeTrack,
            wuPanelEl: wuPanelElForThreeTrack,
            apiPost,
            onToast,
            onRefreshRepo,
            onOpenAnchorSession: opts.onOpenAnchorSession,
            fetchTestsStatus,
            remountTestsIfActive,
          })
          : null,
      });
    }

    const hasReceiptDriftNotice = Boolean(
      writable
      && snap?.configStatus !== 'unconfigured'
      && typeof opts.apiPost === 'function'
      && (
        statusPayload?.receiptDigestDrift
        || effectiveRunItems.some(r => String(r?.reason || r?.status || '').includes('mismatch') || String(r?.reason || '').includes(t('tests.drift')))
        || (statusPayload?.sftRunsPresent && statusPayload?.dirtySinceLastPass)
      ),
    );
    if (hasReceiptDriftNotice || tsState.receiptSyncFeedback) {
      const syncBar = mk('div', null, `st-notice-banner ${tsState.receiptSyncFeedback?.tone === 'emerald' ? 'is-info' : 'is-warn'}`);
      syncBar.setAttribute('data-testid', 'tests-receipt-sync-banner');
      syncBar.append(
        mk(
          'span',
          tsState.receiptSyncFeedback?.text || t('tests.disk_tests_receipt_managed_tests_run_ledger_summary_drift_controlled_verify_passed_source_fingerprint'),
        ),
      );
      if (hasReceiptDriftNotice) {
        const syncBtn = testBtn(
          tsState.receiptSyncBusy ? t('tests.in_progress_verify_sync') : t('tests.verify_sync_receipt_summary'),
          'tests-sync-receipt-digest-btn',
          'st-btn st-btn-xs st-btn-amber',
          async () => {
            if (tsState.receiptSyncBusy) return;
            tsState.receiptSyncBusy = true;
            tsState.receiptSyncFeedback = null;
            remountTestsIfActive();
            try {
              const out = await opts.apiPost('/api/studio/tests/sync-receipt-digest', { repo: curRepoId });
              tsState.receiptSyncFeedback = {
                tone: 'emerald',
                text: out?.updatedCount > 0
                  ? (out.lockRefreshed
                    ? t('tests.mount.receipt_synced_with_lock', { count: out.updatedCount })
                    : t('tests.mount.receipt_synced', { count: out.updatedCount }))
                  : t('tests.mount.receipt_already_synced'),
              };
              onToast?.(tsState.receiptSyncFeedback.text, { tone: 'emerald' });
              await opts.onRefreshRepo?.();
            } catch (err) {
              tsState.receiptSyncFeedback = {
                tone: 'warn',
                text: resolveServerMessage(err, 'tests.receipt_verify_failed_forbid_sync_summary_rerun_tests_signoff'),
              };
              onToast?.(tsState.receiptSyncFeedback.text, { tone: 'warn' });
            } finally {
              tsState.receiptSyncBusy = false;
              remountTestsIfActive();
            }
          },
          tsState.receiptSyncBusy || reviewGateBlocked,
        );
        if (reviewGateBlocked) syncBtn.title = t('tests.reviewgatecount_items_unreviewed_go_phase_review_done_signoff_sync_tests_receipt_summary', { review_gate_count: reviewGateCount });
        syncBar.append(syncBtn);
      }
      root.append(syncBar);
    }

    if (showBlindEvalFacet && tsState.sampleTrialOpen) {
      root.append(renderTestsSampleTrialSection({
        doc,
        mk,
        state,
        tsState,
        writable: effectiveTestWritable,
        opts,
        onLoadTrials,
        onToast,
        remountTestsIfActive,
      }));
    }

    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
    const reportSection = createTestsRunsReportSection({
      doc,
      mk,
      badge,
      testBtn,
      state,
      cleanState,
      tsState,
      repoId: curRepoId,
      apiJson,
      apiPost,
      onToast,
      onOpenTab: opts.onOpenTab,
      actionContext: v019ActionContext,
      statusPayload,
      snap,
      normalizedSuite,
      runContext: getRunContext(),
    });
    if (reportSection) primaryCanvas.append(reportSection);

    if (isProfileMode && exitGatePolicy === 'profile-exit-gates') {
      primaryCanvas.append(renderProfileExitGatesCard({
        mk,
        badge,
        testBtn,
        profileContext,
        profileExitGates,
        onOpenExecutionDrawer,
        onOpenTab: opts.onOpenTab,
        isReadOnlyConsumer,
        reviewGateBlocked,
      }));
    }

    if (showTestSuiteFacet && (testFiles.length > 0 || effectiveRunItems.length > 0)) {
      primaryCanvas.append(renderTestsPrimacyScriptsCard({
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
        writable: effectiveTestWritable,
        reviewGateBlocked,
        reviewGateCount,
        startTestRun,
      }));
    }

    if (showTestSuiteFacet && (hasPythonTests || statusPayload?.remoteReceipt)) {
      primaryCanvas.append(renderRemoteReceiptImportCard({
        mk,
        badge,
        testBtn,
        tsState,
        statusPayload,
        curRepoId,
        curRepoName: snap?.projectName || snap?.repoName || curRepoId,
        writable,
        reviewGateBlocked,
        reviewGateCount,
        canDispatch: canDispatchAuthor && !reviewGateBlocked,
        apiPost,
        apiJson,
        snap,
        onToast,
        onRefreshRepo,
        onOpenAnchorSession: opts.onOpenAnchorSession,
        fetchTestsStatus,
        remountTestsIfActive,
      }));
    }

    let specLinksRow = null;
    if (showE2eSpecsFacet) {
      const e2eRes = renderTestsE2eSpecsCard({
        mk,
        badge,
        testBtn,
        state,
        tsState,
        statusPayload,
        normalizedSuite,
        isFullSuiteValidPass,
        hasHistoricalSftPassOnly,
        writable: effectiveTestWritable,
        reviewGateBlocked,
        reviewGateCount,
        onOpenArtifactDoc,
        startTestRun,
        opts,
      });
      specLinksRow = e2eRes.specLinksRow;
      primaryCanvas.append(e2eRes.e2eCard);
    }

    if (showBlindEvalFacet) {
      const buildBlindEvalCardEl = () => renderBlindEvalCard(doc, {
        state,
        dlg: cleanState.dialogue,
        opts,
        curRepoId,
        writable: effectiveTestWritable,
        apiJson,
        apiPost,
        onToast,
        onRerender: repaintBlindEvalInPlace,
      });
      let blindCardRef = null;
      function repaintBlindEvalInPlace() {
        if (!blindCardRef || (!blindCardRef.isConnected && !primaryCanvas.contains?.(blindCardRef))) {
          remountTestsIfActive();
          return;
        }
        const nextBlind = buildBlindEvalCardEl();
        preserveScrollAndFocus(nextBlind, () => {
          if (typeof blindCardRef.replaceWith === 'function') {
            blindCardRef.replaceWith(nextBlind);
          } else if (blindCardRef.parentNode?.replaceChild) {
            blindCardRef.parentNode.replaceChild(nextBlind, blindCardRef);
          }
        }, { doc });
        opts.onAfterModuleRender?.();
        blindCardRef = nextBlind;
      }
      blindCardRef = buildBlindEvalCardEl();
      primaryCanvas.append(blindCardRef);
    }

    if (showWebUsabilityFacet && !wuPanelHostedInThreeTrack) {
      const wuTestsPanel = renderWebUsabilityPanel(doc, {
        stageId: 'build_test_and_verify',
        curRepoId,
        writable: effectiveTestWritable,
        state,
        apiJson,
        apiPost,
        onToast,
        onRemount: remountTestsIfActive,
        onRefreshLifecycle: opts.onRefreshRepo,
      });
      if (wuTestsPanel) {
        primaryCanvas.append(wuTestsPanel);
      }
    }
    root.append(primaryCanvas);

    if (showTestSuiteFacet) {
      root.append(renderTestsDiagnosticsFold({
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
        specLinksRow,
        writable: effectiveTestWritable,
        apiPost,
        onToast,
        startTestRun,
        onOpenExecutionDrawer,
        onLoadStb,
        remountTestsIfActive,
        refreshApprovalStatus,
      }));
    }
    const isolatedCard = renderIsolatedBlindwalkCard(doc, {
      state,
      tsState,
      curRepoId,
      writable,
      reviewGateBlocked,
      reviewGateCount,
      apiPost,
      onToast,
      onRefreshRepo,
      remountTestsIfActive,
    });
    if (isolatedCard) root.append(isolatedCard);

    host.append(root);
  }, { doc });
  opts.onAfterModuleRender?.();
}
