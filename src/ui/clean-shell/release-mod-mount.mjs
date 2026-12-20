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
  const curRepoName = repo?.displayName || repo?.name || snap?.repoName || '当前项目';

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
      ? '前往 ④ 运行脚本测试 →'
      : '前往 ④ 测试与盲测 →';
    const verifyStageShortLabel = (gateDeterministicExempt || gatePureDocsExempt)
      ? '前往 ④ 运行脚本测试'
      : '前往 ④ 测试与盲测';
    const refreshReleaseAction = {
      label: isProfileMode ? '刷新门禁状态' : '刷新发布状态',
      testId: 'page-primary-release-refresh-btn',
      onClick: async () => {
        testsState.needsStatusRefresh = true;
        relState.preflightLoaded = false;
        if (relState.deliverySummaryByRepo) delete relState.deliverySummaryByRepo[curRepoId];
        await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
        remountReleaseIfActive();
      },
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
        conclusionText: `只读查阅视角：「${curRepoName}」当前为普通本地目录（原始文件零改动），尚未发布可用工具或交付检查单。`,
        primaryAction: null,
        secondaryActions: [],
      }));
      const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
      const roUnconfCard = mk('section', null, 'st-card st-wb-panel-card');
      roUnconfCard.setAttribute('data-testid', 'colleague-unconfigured-readonly-card');
      const roHead = mk('div', null, 'st-focus-card-head');
      roHead.append(
        mk('h2', `只读目录概览（${curRepoName}）`, 'st-wb-h3'),
        badge('普通目录只读保护', 'zinc'),
      );
      roUnconfCard.append(
        roHead,
        mk(
          'p',
          `当前目录共识别 ${totalCnt} 份本地文件（脚本 ${scriptsCnt} 份 | 表格 ${sheetsCnt} 份 | 报告 ${reportsCnt} 份 | 文档 ${docsCnt} 份），原始磁盘文件全程保持只读零改动。`,
          'st-muted-xs',
        ),
        mk(
          'p',
          '当前目录尚未配置并发布面向同事使用的正式工具或交付检查单；如需切换至其他已发布项目，可从左侧可用工具列表或顶部项目切换器安全返回。',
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
          conclusionText: `「${curRepoName}」尚未初始化项目配置，请先前往 ① 构想与对话完成建链。`,
          secondaryActions: isReadOnlyConsumer
            ? []
            : [{ label: '前往 ① 建链', testId: 'release-unconf-go-dialogue-btn', onClick: () => onOpenTab?.('dialogue') }],
        }));
        const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
        const emptyCard = mk('section', null, 'st-card st-wb-panel-card');
        emptyCard.setAttribute('data-testid', 'release-unconfigured-card');
        const preflightList = mk('ul', null, 'st-muted-xs');
        preflightList.append(
          mk('li', '1. 初始化项目配置：选择这个业务目录所属的领域画像。'),
          mk('li', '2. 建链并补齐制品图谱：让需求、设计、验收和测试能追溯到同一组交付目标。'),
          mk('li', '3. 完成阶段④的测试与三轨检查后，交付检查单才会给出可发布结论。'),
        );
        emptyCard.append(
          mk('strong', '待建链后激活交付检查单'),
          mk('p', '从选中文档提取需求只是整理草稿，不会跳过以下准备。完成项目画像初始化与制品图谱建链后，本页才会呈现该领域画像对应的交付就绪检查单。', 'st-muted-xs'),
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
          conclusionText: `「${curRepoName}」的画像配置校验未通过，请先修复 artifact-graph.config.yaml 中的 profilePacks 配置。`,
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
      relState.deliverySummaryByRepo = relState.deliverySummaryByRepo || {};
      relState.deliverySummaryLoadingByRepo = relState.deliverySummaryLoadingByRepo || {};
      const cachedDeliverySummary = resolvedRepoId ? (relState.deliverySummaryByRepo[resolvedRepoId] || null) : null;
      if (resolvedRepoId && !isReadOnlyConsumer && typeof apiJson === 'function' && !cachedDeliverySummary && !relState.deliverySummaryLoadingByRepo[resolvedRepoId]) {
        relState.deliverySummaryLoadingByRepo[resolvedRepoId] = true;
        void apiJson(`/api/studio/delivery/summary?repo=${encodeURIComponent(resolvedRepoId)}`)
          .then(res => {
            relState.deliverySummaryByRepo[resolvedRepoId] = res;
          })
          .catch(() => {
            relState.deliverySummaryByRepo[resolvedRepoId] = { ok: false, hasGit: false, openReturnCount: 0 };
          })
          .finally(() => {
            relState.deliverySummaryLoadingByRepo[resolvedRepoId] = false;
            if (!state.repoId || state.repoId === resolvedRepoId) {
              remountReleaseIfActive();
            }
          });
      }
      const openReturnCountNow = Number(cachedDeliverySummary?.openReturnCount || 0);
      const allOk = Boolean(profileExitGates?.allBlockingPassed) && openReturnCountNow === 0;
      const hasIndirect = Boolean(profileExitGates?.hasIndirectEvidence);
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: allOk ? 'indigo' : 'amber',
        exitAssertionsPassed: false,
        conclusionText: isReadOnlyConsumer
          ? `只读查阅视角：「${curRepoName}」${allOk ? '全部阻断门禁已达标，当前处于可交付就绪态。' : '尚有阻断门禁待作者补齐。'}`
          : (allOk
            ? `「${curRepoName}」全部阻断门禁已达标${hasIndirect ? '（含远端间接证据）' : ''}，可按本项目既定流程执行交付收口。`
            : (openReturnCountNow > 0
              ? `「${curRepoName}」尚有 ${openReturnCountNow} 项未处理返工单，结项后即可进入交付收口。`
              : `「${curRepoName}」尚有阻断门禁待补齐，补齐下方核验项后即可进入交付。`)),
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
      primaryCanvas.append(renderProfileDeliveryChecklistCard({
        mk,
        badge,
        testBtn,
        curRepoId,
        curRepoName,
        profileContext,
        profileExitGates,
        deliverySummary: cachedDeliverySummary,
        isReadOnlyConsumer,
        writable,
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
              ...(openReturnCountNow > 0 ? [`尚有 ${openReturnCountNow} 项未处理返工单`] : []),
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
          ? `「${curRepoName}」已发布正式可用版本，可在下方日常运行台中直接使用与核验签字。`
          : `「${curRepoName}」尚未发布正式版本；作者完成验证并发布后将在此开放使用。`,
      }));
    } else if (!hasRealRelease && promoteBlockedAny) {
      const missingCount = Math.max(1, gateMissingReasons.length);
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'amber',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: `「${curRepoName}」尚有 ${missingCount} 项发布准出核验待补齐，补齐下方检查项后即可启用正式版本。`,
        secondaryActions: [refreshReleaseAction],
      }));
    } else if (!hasRealRelease) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'indigo',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: `「${curRepoName}」尚未启用已签名正式版本；可预检试用分享包或在下方发布门禁中批准启用正式版本。`,
        secondaryActions: [
          { label: verifyStageShortLabel, testId: 'release-summary-go-tests-btn', onClick: () => onOpenTab?.('tests') },
        ],
      }));
    } else if (hasActiveDraft) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'indigo',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: `「${curRepoName}」正在运行正式版本，同时存在隔离修改草稿；验证通过后可晋升草稿替换正式版。`,
        secondaryActions: [
          { label: '前往 ④ 检查草稿实测', testId: 'release-summary-go-tests-btn', onClick: () => onOpenTab?.('tests') },
        ],
        primaryAction: {
          label: relState.draftBusy ? '处理中…' : '晋升草稿为正式版',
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
        conclusionText: `「${curRepoName}」线上正式版本运行稳定；如需调整规则而不影响同事日常使用，可开启下一版隔离草稿。`,
        primaryAction: {
          label: relState.draftBusy ? '处理中…' : '＋ 开启下一版迭代草稿',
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
        mk('h2', `正式工具待交付（${curRepoName}）`, 'st-wb-h3'),
        badge('待作者发布正式版', 'zinc'),
      );
      const pActRow = mk('div', null, 'st-graph-controls');
      pActRow.style.marginTop = '8px';
      pActRow.append(
        testBtn('↻ 刷新检查发布状态', 'colleague-refresh-release-btn', 'st-btn st-btn-xs', async () => {
          try {
            await opts.onRefreshRelease?.();
            onToast?.('已重新检查正式版本发布状态', { tone: 'zinc' });
          } catch {
            onToast?.('刷新状态失败，请稍后重试', { tone: 'warn' });
          }
        }),
      );
      pendingCard.append(
        pHead,
        mk('p', '当前项目尚未发布已签名的正式版本。请等待制作人完成测试与盲测并发布正式版后，点击下方按钮刷新即可在此直接使用。', 'st-muted-xs'),
        pActRow,
      );
      primaryCanvas.append(pendingCard);
    } else if (!hasRealRelease && !promoteBlockedAny) {
      const guideCard = mk('section', null, 'st-card st-focus-card');
      guideCard.setAttribute('data-testid', 'clean-release-empty-guide');
      const gHead = mk('div', null, 'st-focus-card-head');
      gHead.append(
        mk('h2', `受控发布与试用分享（${curRepoName}）`, 'st-wb-h3'),
        badge('准出核验已达标，可启用正式版', 'emerald'),
      );
      guideCard.append(
        gHead,
        mk('p', '当前项目已完成全部准出核验，可直接批准启用正式版本，或在下方导出离线试用分享包。', 'st-muted-xs'),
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
