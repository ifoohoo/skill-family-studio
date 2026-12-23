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

import { t } from '../../i18n.mjs';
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
    ? (hasMissingOptionalExt ? t('dialogue.engine_plugin') : t('dialogue.engine'))
    : t('dialogue.engine_install');
  const isNonSkillProfile = state.snap?.profileContext?.hasSkillFamilyPack === false;
  const engDimLabels = {
    C1: t('dialogue.project_scenario'),
    C2: t('dialogue.constraint'),
    C3: t('dialogue.delivery_scope'),
    C4: t('dialogue.acceptance_criteria'),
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
    ? t('dialogue.code_change_measured')
    : (lastRunFailed
      ? t('dialogue.measured_failed_item')
      : (hasLocalPass && visualStale
        ? t('dialogue.text_ui_0273')
        : (hasLocalPass
          ? t('dialogue.measured_pass')
          : (singlePassedOnly
            ? t('dialogue.text_ui_0275')
            : (sftHasPassingReceipt ? t('dialogue.unlock_history_receipt') : t('dialogue.run_measured_verify'))))));
  const testsDirtyZeroLabel = dirty
    ? t('dialogue.code_changed_verify')
    : (hasLocalPass
      ? t('dialogue.none_item')
      : (singlePassedOnly
        ? t('dialogue.source')
        : (needsLocalReverify || sftHasPassingReceipt ? t('dialogue.measured_verify') : t('dialogue.none_item_measured_pass_active'))));
  const hasArchifyDiagrams = Array.isArray(state.snap?.archifyDiagrams) && state.snap.archifyDiagrams.length > 0;
  const blindCalStatus = blindAllCalibrated ? 'completed' : 'pending';
  const blindSandboxStatus = blindRunPassed ? 'completed' : 'pending';
  return {
    dialogue: {
      moduleId: 'dialogue',
      title: t('dialogue.check_concept'),
      remainingQuestionsCount: draft?.remainingQuestionsCount ?? (unconfirmedDims + openSubs),
      nodes: [
        { id: 'env_readiness', label: envReadinessLabel, status: envStatus, symbol: railStatusSymbol(envStatus) },
        ...dimNodes,
      ],
    },
    requirements: {
      moduleId: 'requirements',
      title: t('dialogue.check_requirement_review'),
      nodes: [
        { id: 'req_intake_dedup', label: t('dialogue.requirement_none_reqcount_item_count', { req_count: reqCount }), status: reqCount > 0 ? 'completed' : 'pending', symbol: railStatusSymbol(reqCount > 0 ? 'completed' : 'pending') },
        {
          id: 'req_slice_split',
          label: slicesList && slicesList.length > 0
            ? t('dialogue.rail_progress_requirement_delivery', { verified: slicesList.filter(s => s?.overallState === 'verified').length, total: slicesList.length })
            : t('dialogue.module_ready'),
          status: reqSliceStatus,
          symbol: railStatusSymbol(reqSliceStatus),
        },
        { id: 'req_review_mark', label: t('dialogue.doc_count_review_pass_rp_approved_rp_total', { approved: rp.approved, total: rp.total }), status: reqReviewStatus, symbol: railStatusSymbol(reqReviewStatus) },
      ],
    },
    graph: {
      moduleId: 'graph',
      title: t('dialogue.check_graph_alignment'),
      nodes: [
        {
          id: 'graph_topology',
          label: !hasGraph
            ? t('dialogue.x_0_item')
            : (hasTopologyGap
              ? t('dialogue.isolatedcount_grapherrorcount_count_node', { isolated_count: isolatedCount || graphErrorCount })
              : t('dialogue.snapnodes_length_item', { length: snapNodes.length })),
          status: hasGraph ? (hasTopologyGap ? 'rework' : 'completed') : 'pending',
          symbol: railStatusSymbol(hasGraph ? (hasTopologyGap ? 'rework' : 'completed') : 'pending'),
          reason: hasTopologyGap ? t('dialogue.node_go_stage_requirement_list_progress') : null,
        },
        { id: 'graph_archify', label: hasArchifyDiagrams ? t('dialogue.view_check') : t('dialogue.view_generate'), status: hasArchifyDiagrams ? 'completed' : 'pending', symbol: railStatusSymbol(hasArchifyDiagrams ? 'completed' : 'pending') },
        { id: 'graph_version_lock', label: graphLockNode.label, status: graphLockStatus, symbol: railStatusSymbol(graphLockStatus), reason: graphLockNode.reason },
      ],
    },
    tests: {
      moduleId: 'tests',
      title: t('dialogue.check_test_blind_eval'),
      nodes: [
        { id: 'tests_suite_run', label: testsRunLabel, status: testsRunStatus, symbol: railStatusSymbol(testsRunStatus) },
        {
          id: 'blind_eval_calibrate',
          label: t('dialogue.rail_progress_blind_calibration', { calibrated: evalCases.filter(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block').length, total: evalCases.length }),
          status: blindCalStatus,
          symbol: railStatusSymbol(blindCalStatus),
        },
        { id: 'tests_blind_sandbox', label: t('dialogue.sample_blind_eval_verify'), status: blindSandboxStatus, symbol: railStatusSymbol(blindSandboxStatus) },
        { id: 'tests_dirty_zero', label: testsDirtyZeroLabel, status: testsRunStatus, symbol: railStatusSymbol(testsRunStatus) },
      ],
    },
    orchestration: {
      moduleId: 'orchestration',
      title: t('dialogue.check_develop_session'),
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
          { id: 'orch_spec_split', label: t('dialogue.change_spec_task'), status: hasOrchTasks ? 'completed' : 'pending', symbol: railStatusSymbol(hasOrchTasks ? 'completed' : 'pending') },
          {
            id: 'orch_session_bind',
            label: t('dialogue.row_session'),
            status: hasBoundSess ? 'completed' : 'pending',
            symbol: railStatusSymbol(hasBoundSess ? 'completed' : 'pending'),
          },
          { id: 'orch_orphan_recover', label: t('dialogue.complete_task'), status: 'pending', symbol: '○' },
        ];
      })(),
    },
    release: {
      moduleId: 'release',
      title: t('dialogue.check_trial_release'),
      nodes: [
        ...(hasLive
          ? [
              { id: 'release_live_verify', label: t('dialogue.online_stable'), status: 'completed', symbol: railStatusSymbol('completed') },
              { id: 'release_draft_track', label: t('dialogue.isolate_draft_ready'), status: 'completed', symbol: railStatusSymbol('completed') },
            ]
          : []),
        { id: 'release_pack_export', label: t('dialogue.release_check'), status: hasLive && !dirty ? 'completed' : (dirty ? 'rework' : 'pending'), symbol: railStatusSymbol(hasLive && !dirty ? 'completed' : (dirty ? 'rework' : 'pending')) },
      ],
    },
    lifecycle: {
      moduleId: 'lifecycle',
      title: t('dialogue.check_multi_repo_collab_baseline'),
      nodes: [
        { id: 'lifecycle_baseline_align', label: t('dialogue.multi_repo_baseline_alignment'), status: state.lifecycleSummary?.available ? 'completed' : 'pending', symbol: railStatusSymbol(state.lifecycleSummary?.available ? 'completed' : 'pending') },
        { id: 'lifecycle_risk_zero', label: t('dialogue.cross_repo'), status: dirty ? 'rework' : 'pending', symbol: railStatusSymbol(dirty ? 'rework' : 'pending') },
      ],
    },
    guide: {
      moduleId: 'guide',
      title: t('dialogue.user_manual'),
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
      C1: t('dialogue.project_scenario'),
      C2: t('dialogue.constraint'),
      C3: t('dialogue.delivery_scope'),
      C4: t('dialogue.acceptance_criteria'),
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
              reason: n.id === 'tests_suite_run' ? t('dialogue.approved_run_test_unlock_release') : null,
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
          reason: st.reason || t('dialogue.graph_grapherrorcount_item', { graph_error_count: graphErrorCount }),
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
                label: t('dialogue.isolatedcount_grapherrorcount_count_node', { isolated_count: isolatedCount || graphErrorCount }),
                status: 'rework',
                symbol: railStatusSymbol('rework'),
                reason: t('dialogue.node_go_stage_requirement_list_progress'),
              }
            : n
        )),
      };
    }
    return {
      ...backendLp,
      macroStages: normalizedMacro,
      liveReleaseBadge: backendLp.liveReleaseBadge || (hasFallbackLive ? { hasLiveRelease: true, label: t('dialogue.online_stable_run'), draftIsolated: false } : null),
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
    liveReleaseBadge: hasFallbackLive ? { hasLiveRelease: true, label: t('dialogue.online_stable_run'), draftIsolated: false } : { hasLiveRelease: false },
    activeTrack: 'release',
    macroStages: [
      { id: 'clarify', label: t('dialogue.concept_dialogue'), status: clarifySt, symbol: railStatusSymbol(clarifySt) },
      { id: 'design', label: t('dialogue.proposal_design_ui_0312'), status: designSt, symbol: railStatusSymbol(designSt), reason: graphErrorCount > 0 ? t('dialogue.graph_grapherrorcount_item', { graph_error_count: graphErrorCount }) : (lockDrifted ? t('dialogue.version_lock_stale') : null) },
      { id: 'build', label: t('dialogue.develop_task_ui_0314'), status: buildSt, symbol: railStatusSymbol(buildSt), reason: lockDrifted ? t('dialogue.version_lock_stale') : null },
      { id: 'verify', label: t('dialogue.test_blind_eval'), status: 'pending', symbol: '○' },
      { id: 'release', label: t('dialogue.trial_release_ui_0316'), status: releaseSt, symbol: railStatusSymbol(releaseSt) },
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
    return t('dialogue.undetected_engine_install_claude_code_codex_kimi_code_deepseek_harness');
  }
  return null;
}
