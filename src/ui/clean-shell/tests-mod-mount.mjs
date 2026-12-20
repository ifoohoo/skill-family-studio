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

  const { startTestRun, renderExecToolbarAndConsole } = createTestsRunnerController({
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
        conclusionText: '项目画像配置校验未通过，请先修复 artifact-graph.config.yaml 中的 profilePacks 配置后再核收。',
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
      ? { label: '正在同步本机测试状态…', tone: 'zinc' }
      : (isProfileMode && exitGatePolicy === 'unconfigured'
        ? { label: '待初始化项目配置', tone: 'zinc' }
        : (isProfileMode && profileExitGates
          ? (profileExitGates.allBlockingPassed
            ? { label: profileExitGates.hasIndirectEvidence ? '画像门禁已达标（含远端间接证据）' : '画像阻断门禁已达标', tone: 'emerald' }
            : { label: '画像门禁待补齐', tone: 'amber' })
          : gateMeta));
    const effectiveConclusionText = isInitialStatusSyncing
      ? `${effectiveGateMeta.label} | ${testFiles.length > 0 ? `已发现 ${testFiles.length} 个验证脚本，正在核对运行收据` : '正在拉取本机测试台账与运行收据'}。`
      : (isProfileMode && exitGatePolicy === 'unconfigured'
        ? `${effectiveGateMeta.label} | ${testFiles.length > 0 ? `已扫描到 ${testFiles.length} 个测试脚本；初始化项目配置后即可按领域画像开展门禁核收。` : '请先前往 ① 构想与对话完成项目画像初始化。'}`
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
    const testsSecondaryActions = (canDispatchAuthor && typeof opts.onOpenReworkDialog === 'function')
      ? [{
          label: '效果不理想？退回改需求/设计',
          testId: 'tests-return-to-design-btn',
          onClick: () => {
            const reasonHint = effectiveGateMeta.tone === 'emerald'
              ? '当前测试已通过但实际效果未达预期，请回溯调整需求范围或设计方案。'
              : '当前验证阶段存在未通过门禁或失败项，需回溯核对并修订需求或设计方案。';
            opts.onOpenReworkDialog({
              defaultStage: 'design',
              defaultReason: reasonHint,
            });
          },
        }]
      : [];

    const summaryStrip = renderCanonicalPageSummaryStrip(doc, {
      pageId: 'tests',
      statusTone: effectiveGateMeta.tone,
      exitAssertionsPassed: !isInitialStatusSyncing && effectiveGateMeta.tone === 'emerald' && areModuleExitAssertionsAllPassed(state, snap, opts, 'tests', true),
      conclusionText: effectiveConclusionText,
      metaBadges: summaryMeta,
      secondaryActions: testsSecondaryActions,
    });
    if (isInitialStatusSyncing) {
      summaryStrip.setAttribute('data-tests-status-syncing', '1');
    }
    root.append(summaryStrip);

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
        || effectiveRunItems.some(r => String(r?.reason || r?.status || '').includes('mismatch') || String(r?.reason || '').includes('漂移'))
        || (statusPayload?.sftRunsPresent && statusPayload?.dirtySinceLastPass)
      ),
    );
    if (hasReceiptDriftNotice || tsState.receiptSyncFeedback) {
      const syncBar = mk('div', null, `st-notice-banner ${tsState.receiptSyncFeedback?.tone === 'emerald' ? 'is-info' : 'is-warn'}`);
      syncBar.setAttribute('data-testid', 'tests-receipt-sync-banner');
      syncBar.append(
        mk(
          'span',
          tsState.receiptSyncFeedback?.text || '检测到磁盘测试或版面巡检收据与受管测试运行台账摘要存在漂移；可受控核验通过态与源码指纹后自动同步摘要。',
        ),
      );
      if (hasReceiptDriftNotice) {
        const syncBtn = testBtn(
          tsState.receiptSyncBusy ? '正在核验同步…' : '核验并同步收据摘要',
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
                  ? `已核验通过并同步 ${out.updatedCount} 处收据摘要${out.lockRefreshed ? '（已自动刷新追溯锁）' : ''}。`
                  : '磁盘收据摘要已与受管测试运行台账保持一致，无需更新。',
              };
              onToast?.(tsState.receiptSyncFeedback.text, { tone: 'emerald' });
              await opts.onRefreshRepo?.();
            } catch (err) {
              tsState.receiptSyncFeedback = {
                tone: 'warn',
                text: err?.message || '收据核验未通过，禁止同步摘要（请先重跑测试或视觉签收）。',
              };
              onToast?.(tsState.receiptSyncFeedback.text, { tone: 'warn' });
            } finally {
              tsState.receiptSyncBusy = false;
              remountTestsIfActive();
            }
          },
          tsState.receiptSyncBusy || reviewGateBlocked,
        );
        if (reviewGateBlocked) syncBtn.title = `存在 ${reviewGateCount} 项未审阅内容，请先前往阶段②审阅并完成签收后再同步测试收据摘要`;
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
    if (reviewGateBlocked) {
      const tGateBanner = renderReviewGateBlockerBanner(doc, testsReviewGate, {
        onGoReview: () => {
          cleanState.requirements.subView = 'review';
          opts.onOpenTab?.('requirements');
        },
      });
      if (tGateBanner) primaryCanvas.append(tGateBanner);
    }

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
        startTestRun,
        onOpenExecutionDrawer,
        onLoadStb,
        remountTestsIfActive,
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
