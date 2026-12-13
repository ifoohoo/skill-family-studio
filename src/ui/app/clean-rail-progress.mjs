// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 右侧进展导航栏生命周期进度树构建、五阶段归并与环境告警计算

import { deriveVersionLockRailNodeState } from '../../human-semantic-summary/version-lock-rail.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  CLARIFY_DIM_FALLBACK,
  GUIDE_CHAPTER_META,
  countRepoProgress,
  state,
} from './state-and-dom.mjs';

export function ensureGuideRailState() {
  const cs = ensureCleanShellState(state);
  if (!cs.guide || typeof cs.guide !== 'object') {
    cs.guide = { visitedIds: {}, activeChapterId: null };
  }
  if (!cs.guide.visitedIds || typeof cs.guide.visitedIds !== 'object') {
    cs.guide.visitedIds = {};
  }
  return cs.guide;
}

export function railStatusSymbol(status) {
  if (status === 'completed') return '✓';
  if (status === 'rework') return '◉';
  if (status === 'inactive') return '–';
  return '○';
}

export function extractGraphTopologyMetrics(snap) {
  const snapNodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const isConfiguredRepo = Boolean(snap && snap.configStatus !== 'unconfigured');
  const isEmptyGraphNodes = Boolean(isConfiguredRepo && snapNodes.length === 0);
  const hasGraph = Boolean(isConfiguredRepo && snapNodes.length > 0);
  const isolatedCount = Number(
    snap?.graphValidation?.isolatedCount
    ?? snap?.counts?.isolatedNodes
    ?? snapNodes.filter(n => n?.isIsolated).length,
  );
  const graphErrorCount = Number(snap?.graphValidation?.errorCount || 0);
  const hasTopologyGap = isolatedCount > 0 || graphErrorCount > 0;
  return {
    snapNodes,
    isConfiguredRepo,
    isEmptyGraphNodes,
    hasGraph,
    isolatedCount,
    graphErrorCount,
    hasTopologyGap,
  };
}

export function buildFallbackSubpathTrees() {
  const dlg = ensureCleanShellState(state).dialogue;
  const draft = dlg.clarifyTreeDraft || null;
  const envData = state.env || state.envState || null;
  const envPre = envData?.preEntryReadiness || null;
  const hasAvailHost = envPre
    ? Boolean(envPre.hasAvailableCli)
    : Boolean(Array.isArray(envData?.availableHosts) && envData.availableHosts.some(h => h && h.available));
  const hasMissingOptionalExt = envPre?.pluginClosure?.status === 'missing_required'
    || envPre?.pluginClosure?.status === 'missing_recommended';
  const envStatus = hasAvailHost ? 'completed' : 'pending';
  const envReadinessLabel = hasAvailHost
    ? (hasMissingOptionalExt ? '执行引擎已连通（有扩展待装）' : '执行引擎与凭据连通')
    : '执行引擎待安装连通';
  const isNonSkillProfile = state.snap?.profileContext?.hasSkillFamilyPack === false;
  const engDimLabels = {
    C1: '项目目标与核心场景',
    C2: '架构约束与数据事实',
    C3: '交付范围与非目标',
    C4: '验收标准与质量门禁',
  };
  const dimNodes = CLARIFY_DIM_FALLBACK.map(meta => {
    const raw = draft?.dimensions?.[meta.id] || null;
    const status = raw?.status || 'pending';
    const children = Array.isArray(draft?.subQuestions)
      ? draft.subQuestions
          .filter(sq => sq.parentDimId === meta.id)
          .map(sq => ({
            id: sq.id,
            label: sq.question || sq.title || sq.id,
            status: sq.status || 'pending',
            symbol: railStatusSymbol(sq.status),
            reason: sq.reworkReason || null,
          }))
      : [];
    return {
      id: meta.id,
      label: (isNonSkillProfile ? engDimLabels[meta.id] : null) || raw?.label || meta.label,
      status,
      symbol: railStatusSymbol(status),
      confirmed: status === 'completed',
      conclusion: raw?.conclusion || '',
      reason: raw?.reworkReason || null,
      children,
    };
  });
  const unconfirmedDims = dimNodes.filter(d => d.status !== 'completed').length;
  const openSubs = dimNodes.reduce((acc, d) => acc + (d.children || []).filter(c => c.status !== 'completed').length, 0);
  const {
    snapNodes,
    hasGraph,
    isolatedCount,
    graphErrorCount,
    hasTopologyGap,
  } = extractGraphTopologyMetrics(state.snap);
  const reqCount = snapNodes.filter(n => n.type === 'requirement').length;
  const storyCount = snapNodes.filter(n => n.type === 'user_story' || n.type === 'feature').length;
  const specCount = snapNodes.filter(n => n.type === 'spec' || n.type === 'scenario').length;
  const cachedReqItems = ensureCleanShellState(state).requirements?.dataByRepo?.[state.repoId || 'default']?.items || [];
  const allocatedCount = cachedReqItems.filter(it =>
    (Array.isArray(it.allocations) && it.allocations.length > 0)
    || (Array.isArray(it.inRepoTargets) && it.inRepoTargets.length > 0)
    || (Array.isArray(it.allocatedTargets) && it.allocatedTargets.length > 0)
    || it.disposition === 'allocated',
  ).length;
  const reqSplitDone = reqCount > 0 && (storyCount > 0 || specCount > 0 || allocatedCount > 0);
  const vLock = state.snap?.versionLock || null;
  const lockDrifted = Boolean(vLock && (Number(vLock.issueCount || 0) > 0 || vLock.status === 'stale'));
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const rp = curRepoObj ? countRepoProgress(curRepoObj) : { approved: 0, reviewing: 0, changes: 0, deferred: 0, decided: 0, total: reqCount };
  const reviewedCount = (rp.decided || 0) + (rp.reviewing || 0);
  const zeroReviewed = rp.total > 0 && reviewedCount === 0;
  const ts = ensureCleanShellState(state).tests.statusByRepo?.[state.repoId || 'default'] || null;
  const hasLocalPass = Boolean(ts?.hasValidPassReceipt);
  const singlePassedOnly = Boolean(
    !hasLocalPass
    && ts?.latestReceipt?.mode === 'single'
    && ts?.latestReceipt?.status === 'passed',
  );
  const lastRunFailed = Boolean(ts?.latestReceipt?.status === 'failed');
  const dirty = Boolean(ts?.dirtySinceLastPass && hasLocalPass);
  const needsLocalReverify = Boolean(ts && !hasLocalPass && !singlePassedOnly && ts.dirtySinceLastPass);
  const tsSummary = state.snap?.testSuite?.summary || null;
  const tsOverall = String(tsSummary?.overallStatus || '');
  const sftHasPassingReceipt = Boolean(
    tsSummary
    && Number(tsSummary.passedCount) > 0
    && Number(tsSummary.failedCount || 0) === 0
    && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(tsOverall),
  );
  const blindLastRun = dlg.blindEval?.lastRunByRepo?.[state.repoId || 'default'] || null;
  const evalCases = Array.isArray(state.evalVaultCases) ? state.evalVaultCases : [];
  const blindAllCalibrated = evalCases.length > 0 && evalCases.every(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block');
  const blindRunPassed = Boolean(blindLastRun?.passed);
  const slicesList = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices : null;
  const hasSlicesSyncNeeded = Boolean(slicesList && slicesList.some(s => (
    s?.overallState === 'needs_sync'
    || Object.values(s?.cells || {}).some(c => c?.state === 'needs_sync')
  )));
  const hasSlicesIncomplete = Boolean(slicesList && slicesList.length > 0 && slicesList.some(s => s?.overallState !== 'verified'));
  const reqSliceStatus = hasSlicesSyncNeeded
    ? 'rework'
    : (slicesList && slicesList.length > 0
      ? (hasSlicesIncomplete ? 'pending' : 'completed')
      : (reqSplitDone ? 'completed' : 'pending'));
  const ptr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const hasLive = Boolean(
    ptr?.releaseId
    || ptr?.verifiedReleaseId
    || Object.values(ptr?.slices || {}).some(s => Boolean(s?.verifiedReleaseId)),
  );
  const guideState = ensureGuideRailState();
  const reqReviewStatus = zeroReviewed
    ? 'pending'
    : (rp.changes > 0 ? 'rework' : (rp.total > 0 && rp.approved >= rp.total ? 'completed' : 'pending'));
  const graphLockNode = deriveVersionLockRailNodeState({
    isConfigured: Boolean(state.snap && state.snap.configStatus !== 'unconfigured'),
    lockPresent: Boolean(vLock?.present),
    lockStatus: vLock?.status ?? null,
    lockDrifted,
    issueCount: Number(vLock?.issueCount || 0),
  });
  const graphLockStatus = graphLockNode.status;
  const visualStale = Boolean(ts?.threeTrackSummary?.eligible && ts?.threeTrackSummary?.track1?.visualStale);
  const testsRunStatus = (dirty || lastRunFailed || (hasLocalPass && visualStale))
    ? 'rework'
    : (hasLocalPass ? 'completed' : 'pending');
  const testsRunLabel = dirty
    ? '代码变更后待重跑全量实测'
    : (lastRunFailed
      ? '最近一次实测存在失败项'
      : (hasLocalPass && visualStale
        ? '单测已过，版面巡检待重跑'
        : (hasLocalPass
          ? '全套脚本实测通过'
          : (singlePassedOnly
            ? '单脚本抽测已过（待跑全量）'
            : (sftHasPassingReceipt ? '待本机复验解锁（历史收据有效）' : '待运行全套实测验证')))));
  const testsDirtyZeroLabel = dirty
    ? '存在代码变动待重跑验证'
    : (hasLocalPass
      ? '无待重跑改动项'
      : (singlePassedOnly
        ? '源码未改动（待跑全量）'
        : (needsLocalReverify || sftHasPassingReceipt ? '待首次本机全量实测核验' : '无待重跑改动项（首次实测通过后生效）')));
  const hasArchifyDiagrams = Array.isArray(state.snap?.archifyDiagrams) && state.snap.archifyDiagrams.length > 0;
  const blindCalStatus = blindAllCalibrated ? 'completed' : 'pending';
  const blindSandboxStatus = blindRunPassed ? 'completed' : 'pending';
  return {
    dialogue: {
      moduleId: 'dialogue',
      title: '本页核对：构想与边界',
      remainingQuestionsCount: draft?.remainingQuestionsCount ?? (unconfirmedDims + openSubs),
      nodes: [
        { id: 'env_readiness', label: envReadinessLabel, status: envStatus, symbol: railStatusSymbol(envStatus) },
        ...dimNodes,
      ],
    },
    requirements: {
      moduleId: 'requirements',
      title: '本页核对：需求与审阅',
      nodes: [
        { id: 'req_intake_dedup', label: `需求查重无冲突 (${reqCount} 条)`, status: reqCount > 0 ? 'completed' : 'pending', symbol: railStatusSymbol(reqCount > 0 ? 'completed' : 'pending') },
        {
          id: 'req_slice_split',
          label: slicesList && slicesList.length > 0
            ? `需求交付进度 ${slicesList.filter(s => s?.overallState === 'verified').length}/${slicesList.length}`
            : '功能模块拆分就绪',
          status: reqSliceStatus,
          symbol: railStatusSymbol(reqSliceStatus),
        },
        { id: 'req_review_mark', label: `逐篇审阅通过 ${rp.approved}/${rp.total}`, status: reqReviewStatus, symbol: railStatusSymbol(reqReviewStatus) },
      ],
    },
    graph: {
      moduleId: 'graph',
      title: '本页核对：图谱与对齐',
      nodes: [
        {
          id: 'graph_topology',
          label: !hasGraph
            ? '依赖拓扑连通 (0 项)'
            : (hasTopologyGap
              ? `存在 ${isolatedCount || graphErrorCount} 个孤立节点，待拆解补链`
              : `依赖拓扑连通 (${snapNodes.length} 项)`),
          status: hasGraph ? (hasTopologyGap ? 'rework' : 'completed') : 'pending',
          symbol: railStatusSymbol(hasGraph ? (hasTopologyGap ? 'rework' : 'completed') : 'pending'),
          reason: hasTopologyGap ? '存在孤立节点，请前往阶段②「需求清单」或「拆分进度」补齐关联' : null,
        },
        { id: 'graph_archify', label: hasArchifyDiagrams ? '业务架构视图已核对' : '业务架构视图未生成（可选）', status: hasArchifyDiagrams ? 'completed' : 'pending', symbol: railStatusSymbol(hasArchifyDiagrams ? 'completed' : 'pending') },
        { id: 'graph_version_lock', label: graphLockNode.label, status: graphLockStatus, symbol: railStatusSymbol(graphLockStatus), reason: graphLockNode.reason },
      ],
    },
    tests: {
      moduleId: 'tests',
      title: '本页核对：测试与盲测',
      nodes: [
        { id: 'tests_suite_run', label: testsRunLabel, status: testsRunStatus, symbol: railStatusSymbol(testsRunStatus) },
        {
          id: 'blind_eval_calibrate',
          label: `盲测样本已定标 ${evalCases.filter(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block').length}/${evalCases.length}`,
          status: blindCalStatus,
          symbol: railStatusSymbol(blindCalStatus),
        },
        { id: 'tests_blind_sandbox', label: '沙箱样例与盲测核验', status: blindSandboxStatus, symbol: railStatusSymbol(blindSandboxStatus) },
        { id: 'tests_dirty_zero', label: testsDirtyZeroLabel, status: testsRunStatus, symbol: railStatusSymbol(testsRunStatus) },
      ],
    },
    orchestration: {
      moduleId: 'orchestration',
      title: '本页核对：开发与会话',
      nodes: (() => {
        const hasOrchTasks = Array.isArray(state.realOrchestration?.tasks)
          ? state.realOrchestration.tasks.length > 0
          : reqCount > 0;
        const hasBoundSess = (state.realOrchestration?.sessions || []).some(s => (
          s && (
            s.boundTaskId
            || s.taskId
            || (Array.isArray(s.boundTaskIds) && s.boundTaskIds.length > 0)
            || (Array.isArray(s.taskIds) && s.taskIds.length > 0)
          )
        ));
        return [
          { id: 'orch_spec_split', label: '变更规格任务已拆解', status: hasOrchTasks ? 'completed' : 'pending', symbol: railStatusSymbol(hasOrchTasks ? 'completed' : 'pending') },
          {
            id: 'orch_session_bind',
            label: '执行会话已归属绑定',
            status: hasBoundSess ? 'completed' : 'pending',
            symbol: railStatusSymbol(hasBoundSess ? 'completed' : 'pending'),
          },
          { id: 'orch_orphan_recover', label: '游离未完成任务清零', status: 'pending', symbol: '○' },
        ];
      })(),
    },
    release: {
      moduleId: 'release',
      title: '本页核对：试用与发布',
      nodes: [
        ...(hasLive
          ? [
              { id: 'release_live_verify', label: '线上正式版稳定可用', status: 'completed', symbol: railStatusSymbol('completed') },
              { id: 'release_draft_track', label: '新版隔离草稿预检就绪', status: 'completed', symbol: railStatusSymbol('completed') },
            ]
          : []),
        { id: 'release_pack_export', label: '发布准出检查全过', status: hasLive && !dirty ? 'completed' : (dirty ? 'rework' : 'pending'), symbol: railStatusSymbol(hasLive && !dirty ? 'completed' : (dirty ? 'rework' : 'pending')) },
      ],
    },
    lifecycle: {
      moduleId: 'lifecycle',
      title: '本页核对：多仓协同与基线',
      nodes: [
        { id: 'lifecycle_baseline_align', label: '多仓基线依赖对齐', status: state.lifecycleSummary?.available ? 'completed' : 'pending', symbol: railStatusSymbol(state.lifecycleSummary?.available ? 'completed' : 'pending') },
        { id: 'lifecycle_risk_zero', label: '跨仓风险与退回清零', status: dirty ? 'rework' : 'pending', symbol: railStatusSymbol(dirty ? 'rework' : 'pending') },
      ],
    },
    guide: {
      moduleId: 'guide',
      title: '操作手册章节导览',
      nodes: GUIDE_CHAPTER_META.map((ch, idx) => {
        const chSt = guideState.visitedIds[ch.id] ? 'completed' : 'pending';
        return {
          id: ch.id,
          label: ch.label,
          targetId: ch.targetId,
          status: chSt,
          symbol: `${idx + 1}`,
          isGuideNav: true,
        };
      }),
    },
  };
}

export function getEffectiveLifecycleProgress() {
  const backendLp = state.snap?.lifecycleProgress || state.lifecycleProgress || null;
  const fallbackTrees = buildFallbackSubpathTrees();
  const ptr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const hasFallbackLive = Boolean(
    ptr?.releaseId
    || ptr?.verifiedReleaseId
    || Object.values(ptr?.slices || {}).some(s => Boolean(s?.verifiedReleaseId)),
  );
  const {
    snapNodes,
    isEmptyGraphNodes,
    hasGraph,
    isolatedCount,
    graphErrorCount,
    hasTopologyGap,
  } = extractGraphTopologyMetrics(state.snap);
  if (backendLp && Array.isArray(backendLp.macroStages) && backendLp.macroStages.length > 0) {
    const mergedTrees = {
      ...fallbackTrees,
      ...(backendLp.subpathTreesByModule || {}),
      guide: fallbackTrees.guide,
    };
    const fbEnvNode = fallbackTrees.dialogue?.nodes?.find(n => n.id === 'env_readiness');
    const isNonSkillProfileMerged = state.snap?.profileContext?.hasSkillFamilyPack === false;
    const engDimMapMerged = {
      C1: '项目目标与核心场景',
      C2: '架构约束与数据事实',
      C3: '交付范围与非目标',
      C4: '验收标准与质量门禁',
    };
    if (mergedTrees.dialogue?.nodes) {
      mergedTrees.dialogue = {
        ...mergedTrees.dialogue,
        nodes: mergedTrees.dialogue.nodes.map(n => {
          if (fbEnvNode && n?.id === 'env_readiness') {
            return { ...n, label: fbEnvNode.label, status: fbEnvNode.status, symbol: fbEnvNode.symbol };
          }
          if (isNonSkillProfileMerged && n?.id && engDimMapMerged[n.id]) {
            return { ...n, label: engDimMapMerged[n.id] };
          }
          return n;
        }),
      };
    }
    const slicesListLive = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices : null;
    if (slicesListLive && slicesListLive.length > 0 && mergedTrees.requirements?.nodes) {
      const fbSliceNode = fallbackTrees.requirements.nodes.find(n => n.id === 'req_slice_split');
      if (fbSliceNode) {
        mergedTrees.requirements = {
          ...mergedTrees.requirements,
          nodes: mergedTrees.requirements.nodes.map(n => (
            n?.id === 'req_slice_split'
              ? { ...n, status: fbSliceNode.status, symbol: fbSliceNode.symbol }
              : n
          )),
        };
      }
    }
    if (mergedTrees.tests?.nodes && fallbackTrees.tests?.nodes) {
      const fbTestsById = new Map(fallbackTrees.tests.nodes.map(n => [n.id, n]));
      const tsLive = ensureCleanShellState(state).tests.statusByRepo?.[state.repoId || 'default'] || null;
      const singlePassedLive = Boolean(
        !tsLive?.hasValidPassReceipt
        && tsLive?.latestReceipt?.mode === 'single'
        && tsLive?.latestReceipt?.status === 'passed',
      );
      mergedTrees.tests = {
        ...mergedTrees.tests,
        nodes: mergedTrees.tests.nodes.map(n => {
          const fb = fbTestsById.get(n?.id);
          if (!fb) return n;
          if (n?.status === 'inactive') return n;
          if (singlePassedLive && (n?.id === 'tests_suite_run' || n?.id === 'tests_dirty_zero')) {
            return {
              ...n,
              label: fb.label,
              status: 'pending',
              symbol: railStatusSymbol('pending'),
              reason: n.id === 'tests_suite_run' ? '单脚本抽测已通过，尚需运行全量测试以解锁发布' : null,
            };
          }
          if (fb.status === 'rework' || (n?.status === 'pending' && fb.status === 'completed')) {
            return { ...n, status: fb.status, symbol: fb.symbol };
          }
          return n;
        }),
      };
    }
    if (mergedTrees.release?.nodes && fallbackTrees.release?.nodes && !hasFallbackLive) {
      const fbRelById = new Map(fallbackTrees.release.nodes.map(n => [n.id, n]));
      mergedTrees.release = {
        ...mergedTrees.release,
        nodes: mergedTrees.release.nodes.map(n => {
          if (n?.id === 'release_live_verify' || n?.id === 'release_draft_track') {
            const fbNode = fbRelById.get(n.id);
            if (fbNode) return { ...n, label: fbNode.label, status: 'inactive', symbol: railStatusSymbol('inactive'), isInformational: true, reason: null };
          }
          return n;
        }),
      };
    }
    if (state.realOrchestration && mergedTrees.orchestration?.nodes && fallbackTrees.orchestration?.nodes) {
      const fbOrchById = new Map(fallbackTrees.orchestration.nodes.map(n => [n.id, n]));
      mergedTrees.orchestration = {
        ...mergedTrees.orchestration,
        nodes: mergedTrees.orchestration.nodes.map(n => {
          if (n?.id === 'orch_spec_split' || n?.id === 'orch_session_bind') {
            const fbNode = fbOrchById.get(n.id);
            if (fbNode) return { ...n, status: fbNode.status, symbol: fbNode.symbol };
          }
          return n;
        }),
      };
    }
    const orchLoadedZeroTasks = Boolean(
      state.realOrchestration
      && Array.isArray(state.realOrchestration.tasks)
      && state.realOrchestration.tasks.length === 0,
    );
    const curRepoObjLive = state.repos.find(r => r.id === state.repoId) || null;
    const reqCountLive = snapNodes.filter(n => n.type === 'requirement').length;
    const fallbackTotalLive = Array.isArray(state.snap?.reviewItems) ? state.snap.reviewItems.length : reqCountLive;
    const rpLive = curRepoObjLive
      ? countRepoProgress(curRepoObjLive)
      : { approved: 0, reviewing: 0, changes: 0, deferred: 0, decided: 0, total: fallbackTotalLive };
    const pendingCountLive = Math.max(0, Number(rpLive.total || 0) - Number(rpLive.decided || 0));
    const hasPendingDesignLive = pendingCountLive > 0 || (rpLive.total > 0 && (rpLive.decided + rpLive.reviewing) === 0);
    const stageAfterEmptyGraph = backendLp.macroStages.map(st => {
      if (isEmptyGraphNodes && st?.id === 'design' && st.status === 'completed') {
        return { ...st, status: 'pending', symbol: railStatusSymbol('pending') };
      }
      if (st?.id === 'design' && st.status === 'completed' && !hasFallbackLive && hasPendingDesignLive) {
        return { ...st, status: 'pending', symbol: railStatusSymbol('pending') };
      }
      if (hasGraph && graphErrorCount > 0 && st?.id === 'design') {
        return {
          ...st,
          status: 'rework',
          symbol: railStatusSymbol('rework'),
          reason: st.reason || `图谱校验发现 ${graphErrorCount} 项拓扑结构问题`,
        };
      }
      return st;
    });
    const designMacroNow = stageAfterEmptyGraph.find(st => st?.id === 'design');
    const designNotDoneNow = Boolean(designMacroNow && designMacroNow.status !== 'completed');
    const normalizedMacro = stageAfterEmptyGraph.map(st => {
      if (st?.id === 'build' && st.status === 'completed' && !hasFallbackLive && (orchLoadedZeroTasks || designNotDoneNow)) {
        return { ...st, status: 'pending', symbol: railStatusSymbol('pending') };
      }
      return st;
    });
    if (isEmptyGraphNodes && mergedTrees.graph?.nodes) {
      mergedTrees.graph = {
        ...mergedTrees.graph,
        nodes: mergedTrees.graph.nodes.map(n => (
          (n?.id === 'graph_topology' || n?.id === 'graph_archify') && n.status === 'completed'
            ? { ...n, status: 'pending', symbol: railStatusSymbol('pending') }
            : n
        )),
      };
    } else if (hasGraph && hasTopologyGap && mergedTrees.graph?.nodes) {
      mergedTrees.graph = {
        ...mergedTrees.graph,
        nodes: mergedTrees.graph.nodes.map(n => (
          n?.id === 'graph_topology'
            ? {
                ...n,
                label: `存在 ${isolatedCount || graphErrorCount} 个孤立节点，待拆解补链`,
                status: 'rework',
                symbol: railStatusSymbol('rework'),
                reason: '存在孤立节点，请前往阶段②「需求清单」或「拆分进度」补齐关联',
              }
            : n
        )),
      };
    }
    return {
      ...backendLp,
      macroStages: normalizedMacro,
      liveReleaseBadge: backendLp.liveReleaseBadge || (hasFallbackLive ? { hasLiveRelease: true, label: '线上正式版：稳定运行 ✓', draftIsolated: false } : null),
      subpathTreesByModule: mergedTrees,
    };
  }
  const vLock = state.snap?.versionLock || null;
  const lockDrifted = Boolean(vLock && (Number(vLock.issueCount || 0) > 0 || vLock.status === 'stale'));
  const reqCount = (state.snap?.nodes || []).filter(n => n.type === 'requirement').length;
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const fallbackTotal = Array.isArray(state.snap?.reviewItems) ? state.snap.reviewItems.length : reqCount;
  const rp = curRepoObj
    ? countRepoProgress(curRepoObj)
    : { approved: 0, reviewing: 0, changes: 0, deferred: 0, unresolvedAnnotations: 0, decided: 0, total: fallbackTotal };
  const pendingCount = Math.max(0, Number(rp.total || 0) - Number(rp.decided || 0));
  const zeroReviewed = rp.total > 0 && (rp.decided + rp.reviewing) === 0;
  const hasPendingDesignReview = pendingCount > 0 || zeroReviewed || Number(rp.reviewing || 0) > 0;
  const clarifySt = fallbackTrees.dialogue.remainingQuestionsCount === 0 ? 'completed' : 'pending';
  const designSt = (lockDrifted || (hasGraph && graphErrorCount > 0) || rp.changes > 0 || rp.unresolvedAnnotations > 0)
    ? ((vLock?.present || reqCount > 0 || hasGraph) ? 'rework' : 'pending')
    : ((reqCount > 0 || hasGraph) && (!hasPendingDesignReview || hasFallbackLive) ? 'completed' : 'pending');
  let buildSt = lockDrifted
    ? ((vLock?.present || hasGraph) ? 'rework' : 'pending')
    : (hasGraph ? 'completed' : 'pending');
  const fbOrchZeroTasks = Boolean(
    state.realOrchestration
    && Array.isArray(state.realOrchestration.tasks)
    && state.realOrchestration.tasks.length === 0,
  );
  if (buildSt === 'completed' && (designSt !== 'completed' || fbOrchZeroTasks) && !hasFallbackLive) {
    buildSt = 'pending';
  }
  const releaseSt = hasFallbackLive ? 'completed' : 'pending';
  return {
    liveReleaseBadge: hasFallbackLive ? { hasLiveRelease: true, label: '线上正式版：稳定运行 ✓', draftIsolated: false } : { hasLiveRelease: false },
    activeTrack: 'release',
    macroStages: [
      { id: 'clarify', label: '① 构想与对话', status: clarifySt, symbol: railStatusSymbol(clarifySt) },
      { id: 'design', label: '② 方案设计', status: designSt, symbol: railStatusSymbol(designSt), reason: graphErrorCount > 0 ? `图谱校验发现 ${graphErrorCount} 项拓扑结构问题` : (lockDrifted ? '版本锁漂移，待刷新' : null) },
      { id: 'build', label: '③ 开发与任务', status: buildSt, symbol: railStatusSymbol(buildSt), reason: lockDrifted ? '版本锁漂移，待刷新' : null },
      { id: 'verify', label: '④ 测试与盲测', status: 'pending', symbol: '○' },
      { id: 'release', label: '⑤ 试用与发布', status: releaseSt, symbol: railStatusSymbol(releaseSt) },
    ],
    subpathTreesByModule: fallbackTrees,
    reworkReasons: [],
    threeTruthGate: { passed: false },
  };
}

export function computeEnvRailWarning() {
  const envData = state.env || state.envState || null;
  if (!envData) return null;
  const pre = envData.preEntryReadiness || null;
  const hosts = Array.isArray(envData.availableHosts) ? envData.availableHosts : [];
  const hasAvail = pre
    ? Boolean(pre.hasAvailableCli)
    : hosts.some(h => h && h.available);
  if (!hasAvail) {
    return '未检测到可用的本机智能体 CLI，请安装并登录 Claude Code、Codex、Kimi Code 或 DeepSeek Harness 后点击重新检测。';
  }
  return null;
}
