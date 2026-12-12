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
  createDom,
  renderCanonicalPageSummaryStrip,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import { renderBlindEvalCard } from './dialogue-clarify-eval-cards.mjs';
import { renderWebUsabilityPanel } from './web-usability-panel.mjs';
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
  const cleanState = ensureCleanShellState(state);
  const tsState = cleanState.tests;
  const curRepoId = repoId || state.repoId || 'default';

  const lp = opts.lifecycleProgress || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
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
    const effectiveGateMeta = isInitialStatusSyncing
      ? { label: '正在同步本机测试状态…', tone: 'zinc' }
      : gateMeta;
    const effectiveConclusionText = isInitialStatusSyncing
      ? `${effectiveGateMeta.label} | ${testFiles.length > 0 ? `已发现 ${testFiles.length} 个验证脚本，正在核对运行收据` : '正在拉取本机测试台账与运行收据'}。`
      : `${gateMeta.label} | ${testsMetricsSentence}`;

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

    renderExecToolbarAndConsole(root, {
      isSmokeAvailable,
      elapsedSecNow,
      isRunningFull,
      isRunningSmoke,
    });

    if (tsState.sampleTrialOpen) {
      root.append(renderTestsSampleTrialSection({
        doc,
        mk,
        state,
        tsState,
        writable,
        opts,
        onLoadTrials,
        onToast,
        remountTestsIfActive,
      }));
    }

    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    if (testFiles.length > 0 || effectiveRunItems.length > 0) {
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
        writable,
        startTestRun,
      }));
    }

    const { e2eCard, specLinksRow } = renderTestsE2eSpecsCard({
      mk,
      badge,
      testBtn,
      state,
      tsState,
      statusPayload,
      normalizedSuite,
      isFullSuiteValidPass,
      hasHistoricalSftPassOnly,
      writable,
      onOpenArtifactDoc,
      startTestRun,
      opts,
    });
    primaryCanvas.append(e2eCard);

    const buildBlindEvalCardEl = () => renderBlindEvalCard(doc, {
      state,
      dlg: cleanState.dialogue,
      opts,
      curRepoId,
      writable,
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

    const wuTestsPanel = renderWebUsabilityPanel(doc, {
      stageId: 'build_test_and_verify',
      curRepoId,
      writable,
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
    root.append(primaryCanvas);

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
      writable,
      startTestRun,
      onOpenExecutionDrawer,
      onLoadStb,
      remountTestsIfActive,
    }));

    host.append(root);
  }, { doc });
  opts.onAfterModuleRender?.();
}
