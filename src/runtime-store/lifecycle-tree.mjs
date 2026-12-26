// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { applyProfileExitGatesToLifecycle, deriveDeclaredE2eArtifactsFromGraph } from '../facets/exit-gate-evaluator.mjs';
import { normalizeSliceId } from './core.mjs';
import { CLARIFY_DIMENSIONS_META, STATE_SYMBOLS, validateAndNormalizeClarifyDraft } from './clarify-draft.mjs';
import { extractVersionLabel } from './releases.mjs';
import { buildLifecycleSubpathTrees } from './lifecycle-subpaths.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';

function makeTreeNode(id, label, status, reason = null, extra = {}) {
  const normStatus = (status === 'completed' || status === 'rework' || status === 'proposed' || status === 'inactive') ? status : 'pending';
  return {
    id,
    label,
    status: normStatus,
    symbol: STATE_SYMBOLS[normStatus],
    ...(reason ? { reason } : {}),
    ...extra,
  };
}

/**
 * 确定性全七模块三态进度树与三真值门禁推导纯函数：
 * 输出 { liveReleaseBadge, activeTrack, macroStages, subpathTreesByModule, activeSubpathTree, reworkReasons, threeTruthGate }。
 */
export function deriveLifecycleAndSubpathTree({
  repoInfo = null,
  activeModule = 'dialogue',
  uiState = null,
  clarifyDraft = null,
  testStatus = null,
  blindEvalReceipt = null,
  reviewSummary = null,
  requirementsCount = 0,
  currentRelease = null,
  activeDrafts = [],
  envReadiness = null,
  compositeFingerprint = null,
  slicesSummary = null,
  sftTestSummary = null,
  evalVaultCalibrated = false,
  pendingConfirmCount = 0,
  pendingConfirmItems = [],
  runtimeLlm = null, webUsabilityGate = null,
  profileContext = null, discoveredRuntimeKinds = [], remoteReceipt = null, alignmentHealthy = null, e2eReceipt = null,
  threeTrackSummary = null,
  locale = null,
} = {}) {
  const wizardBySlice = uiState?.wizardBySlice && typeof uiState.wizardBySlice === 'object'
    ? uiState.wizardBySlice
    : {};
  const activeSliceId = normalizeSliceId(
    uiState?.activeWizardSliceId
    || Object.keys(wizardBySlice)[0]
    || Object.keys(currentRelease?.slices || {})[0]
    || 'primary-slice',
  );
  const activeUiSlice = wizardBySlice[activeSliceId] || null;

  const hasActiveDraft = (Array.isArray(activeDrafts) && activeDrafts.length > 0)
    || Boolean(activeUiSlice?.iterationDraft);
  const activeTrack = hasActiveDraft ? 'draft' : 'release';

  const sliceReleasePtr = currentRelease?.slices?.[activeSliceId] || null;
  const liveReleaseId = sliceReleasePtr?.verifiedReleaseId
    || currentRelease?.workspaceReleaseId
    || activeUiSlice?.verifiedReleaseId
    || null;
  const liveVersionLabel = sliceReleasePtr?.versionLabel
    || activeUiSlice?.versionLabel
    || extractVersionLabel(liveReleaseId)
    || (liveReleaseId ? 'v1.0' : null);
  const hasLiveRelease = Boolean(liveReleaseId);

  const liveReleaseBadge = hasLiveRelease
    ? {
        hasLiveRelease: true,
        releaseId: liveReleaseId,
        versionLabel: liveVersionLabel || 'v1.0',
        status: 'completed',
        symbol: STATE_SYMBOLS.completed,
        label: `线上正式版 ${liveVersionLabel || 'v1'}：稳定运行 ${STATE_SYMBOLS.completed}`,
        draftIsolated: hasActiveDraft,
      }
    : {
        hasLiveRelease: false,
        releaseId: null,
        versionLabel: null,
        status: 'pending',
        symbol: STATE_SYMBOLS.pending,
        label: `尚无已发布正式版 ${STATE_SYMBOLS.pending}`,
        draftIsolated: false,
      };

  // 真值 1：零未决审阅驳回、零未闭环批注、零未关闭 #RET 退回单
  const changesRequestedCount = Number(
    reviewSummary?.changesRequestedCount
    ?? reviewSummary?.changesRequested
    ?? reviewSummary?.counts?.changes_requested
    ?? 0,
  );
  const unresolvedAnnotationsCount = Number(
    reviewSummary?.unresolvedAnnotationsCount
    ?? reviewSummary?.unresolvedCount
    ?? reviewSummary?.annotationsUnresolved
    ?? 0,
  );
  const uiOpenRet = Array.isArray(uiState?.returnSamples)
    ? uiState.returnSamples.filter(item => item && !item.resolved).length
    : (uiState?.returnedSampleTodo && !uiState.returnedSampleTodo.resolved ? 1 : 0);
  const openReturnedSampleCount = Number(
    reviewSummary?.openReturnedSampleCount !== undefined
      ? Math.max(Number(reviewSummary.openReturnedSampleCount) || 0, uiOpenRet)
      : uiOpenRet,
  );
  const effectivePendingConfirmCount = Math.max(
    Number(pendingConfirmCount) || 0,
    Array.isArray(pendingConfirmItems)
      ? pendingConfirmItems.filter(item => item && item.status === 'pending_confirm').length
      : 0,
  );
  const totalReviewCount = Number(reviewSummary?.total ?? 0);
  const approvedReviewCount = Number(reviewSummary?.approvedCount ?? reviewSummary?.approved ?? 0);
  const deferredReviewCount = Number(reviewSummary?.deferredCount ?? 0);
  // Carbon P0-2: 仍在工作区的 active 文档仅 approved 可放行（deferred 不消解阻断）
  const unreviewedDocsCount = Math.max(0, totalReviewCount - approvedReviewCount);
  const hasScopedReviewSummary = reviewSummary?.activeTotal !== undefined;
  const hasUnreviewedDocs = Boolean(
    repoInfo?.hasArtifactGraph
    && totalReviewCount > 0
    && (hasScopedReviewSummary ? unreviewedDocsCount > 0 : (approvedReviewCount === 0 && !hasLiveRelease)),
  );
  const truth1ReviewAndReturnsOk = (
    changesRequestedCount === 0
    && unresolvedAnnotationsCount === 0
    && openReturnedSampleCount === 0
    && effectivePendingConfirmCount === 0
    && !hasUnreviewedDocs
  );

  // 真值 2：最近完整测试收据合法且复合指纹严格一致（零收据新仓严禁判净）
  const effectiveCompositeFp = compositeFingerprint
    || testStatus?.currentCompositeFingerprint
    || testStatus?.currentFingerprint
    || null;
  const lastReceiptFp = testStatus?.lastReceiptFingerprint
    ?? testStatus?.lastPassedReceipt?.compositeFingerprint
    ?? testStatus?.lastPassedReceipt?.sourceFingerprint
    ?? null;
  const hasValidPassReceipt = Boolean(testStatus?.hasValidPassReceipt === true);
  const dirtySinceLastPass = testStatus?.dirtySinceLastPass !== undefined
    ? Boolean(testStatus.dirtySinceLastPass)
    : true;
  const testFpMatch = effectiveCompositeFp
    ? (lastReceiptFp === effectiveCompositeFp)
    : Boolean(lastReceiptFp);
  const truth2TestsOk = Boolean(hasValidPassReceipt && dirtySinceLastPass === false && testFpMatch);

  // 真值 3：纯文档豁免、纯脚本确定性工具（runtimeLlm === 'none'）豁免，或盲测收据全命中且复合指纹一致
  const isPureDocsExempt = Boolean(
    repoInfo?.isPureDocsExempt === true
    || blindEvalReceipt?.isPureDocsExempt === true,
  );
  const rawDeclaredRuntimeLlm = runtimeLlm
    ?? activeUiSlice?.runtimeLlm
    ?? uiState?.runtimeLlm
    ?? repoInfo?.runtimeLlm
    ?? null;
  const declaredRuntimeLlm = (rawDeclaredRuntimeLlm === 'none' || rawDeclaredRuntimeLlm === 'required')
    ? rawDeclaredRuntimeLlm
    : null;
  const isDeterministicScriptExempt = declaredRuntimeLlm === 'none';
  const isDeterministicExemptCovered = Boolean(isDeterministicScriptExempt && truth2TestsOk);
  const blindEvalFp = (typeof blindEvalReceipt?.compositeFingerprint === 'string' && blindEvalReceipt.compositeFingerprint.trim())
    ? blindEvalReceipt.compositeFingerprint.trim()
    : null;
  const blindEvalFpMatch = effectiveCompositeFp
    ? (blindEvalFp === effectiveCompositeFp)
    : Boolean(blindEvalFp && blindEvalReceipt?.passed === true);
  const truth3BlindEvalOk = Boolean(
    isPureDocsExempt
    || isDeterministicExemptCovered
    || (blindEvalReceipt?.passed === true && blindEvalFpMatch),
  );

  const webUsabilityEnabled = Boolean(webUsabilityGate?.enabled === true);
  const webUsabilityBlocking = Boolean(
    webUsabilityEnabled
    && webUsabilityGate?.blocked === true
    && (
      webUsabilityGate?.errorCode === 'CONFIG_ERROR'
      || (
        webUsabilityGate?.gateMode === 'required-p0'
        && (webUsabilityGate?.appliesToStage === true || (Array.isArray(webUsabilityGate?.stages) && webUsabilityGate.stages.includes('activate_or_publish')))
      )
    ),
  );
  const webUsabilityOk = !webUsabilityBlocking;

  const threeTruthPassed = Boolean(truth1ReviewAndReturnsOk && truth2TestsOk && truth3BlindEvalOk && webUsabilityOk);

  const reworkReasons = [];
  if (changesRequestedCount > 0) {
    reworkReasons.push(`有 ${changesRequestedCount} 项审阅结论标记为「需修改」`);
  }
  if (unresolvedAnnotationsCount > 0) {
    reworkReasons.push(`有 ${unresolvedAnnotationsCount} 条审阅批注尚未解决`);
  }
  if (openReturnedSampleCount > 0) {
    reworkReasons.push(`有 ${openReturnedSampleCount} 条本地返工单待处理（可在「本地返工清单」查看）`);
  }
  if (effectivePendingConfirmCount > 0) {
    reworkReasons.push(`有 ${effectivePendingConfirmCount} 项智能体修订处于待确认（pending_confirm），须先确认采纳或放弃修订后方可发布`);
  }
  if (hasUnreviewedDocs) {
    reworkReasons.push(`尚有 ${unreviewedDocsCount} 篇文档待审阅（未完成首次人工审阅）`);
  }
  if (!truth2TestsOk) {
    if (!hasValidPassReceipt) {
      reworkReasons.push('尚无有效的全套/冒烟测试通过收据（单文件试跑不可代替全套门禁）');
    } else if (dirtySinceLastPass || !testFpMatch) {
      reworkReasons.push('代码、规则或台账在最近一次测试通过后又有变动，需重跑冒烟/全套测试');
    }
  }
  if (!truth3BlindEvalOk && !isDeterministicScriptExempt) {
    if (blindEvalReceipt && blindEvalReceipt.passed === false) {
      reworkReasons.push('独立盲测尚未全部命中或得分退步');
    } else if (blindEvalReceipt && !blindEvalFpMatch) {
      reworkReasons.push('代码或题库变更后盲测收据已失效，需重新执行独立盲测');
    } else {
      reworkReasons.push('尚未完成独立盲测核验（非纯文档项目不可跳过）');
    }
  }
  if (webUsabilityBlocking) {
    const wuReasons = Array.isArray(webUsabilityGate?.reasons) && webUsabilityGate.reasons.length > 0
      ? webUsabilityGate.reasons
      : [`Web 体验盲测门禁未放行（${webUsabilityGate?.stageDecision || 'BLOCKED'}）`];
    for (const r of wuReasons) {
      reworkReasons.push(r);
    }
  }

  const everCompletedIds = new Set(
    activeTrack === 'draft'
      ? (Array.isArray(activeUiSlice?.iterationDraft?.everCompletedNodeIds)
          ? activeUiSlice.iterationDraft.everCompletedNodeIds
          : [])
      : (Array.isArray(activeUiSlice?.everCompletedNodeIds)
          ? activeUiSlice.everCompletedNodeIds
          : (Array.isArray(uiState?.everCompletedNodeIds) ? uiState.everCompletedNodeIds : [])),
  );

  const clarifyNormalized = clarifyDraft
    ? (clarifyDraft.dimensions && clarifyDraft.remainingQuestionsCount !== undefined
        ? clarifyDraft
        : validateAndNormalizeClarifyDraft(clarifyDraft, { repoRoot: repoInfo?.realPath || repoInfo?.path || null }))
    : null;
  if (clarifyNormalized?.reworkDimIds?.length > 0) {
    reworkReasons.unshift(`澄清维度 ${clarifyNormalized.reworkDimIds.join('、')} 因前序变更待重新确认`);
  }

  const openReturnListForStage = Array.isArray(uiState?.returnSamples)
    ? uiState.returnSamples.filter(s => s && !s.resolved && s.status !== 'resolved' && s.status !== 'cancelled')
    : (uiState?.returnedSampleTodo && !uiState.returnedSampleTodo.resolved && uiState.returnedSampleTodo.status !== 'resolved' && uiState.returnedSampleTodo.status !== 'cancelled' ? [uiState.returnedSampleTodo] : []);
  const classifyRetStage = cat => (!String(cat || '').trim() ? 'unspecified'
    : (/(?:①|构想|澄清|clarify)/i.test(cat) ? 'clarify'
      : (/(?:②|方案设计|设计|修订文档|design)/i.test(cat) ? 'design'
        : (/(?:③|开发|任务|修正实现|build)/i.test(cat) ? 'build'
          : (/(?:④|测试|验证|盲测|补齐用例|verify)/i.test(cat) ? 'verify' : 'unspecified')))));
  const hasUnspecifiedOpenReturn = openReturnedSampleCount > openReturnListForStage.length || openReturnListForStage.some(s => classifyRetStage(s?.targetCat) === 'unspecified');
  const hasClarifyTargetedReturn = openReturnListForStage.some(s => classifyRetStage(s?.targetCat) === 'clarify');
  const hasDesignTargetedReturn = hasUnspecifiedOpenReturn || openReturnListForStage.some(s => classifyRetStage(s?.targetCat) === 'design');
  const hasBuildTargetedReturn = hasUnspecifiedOpenReturn || openReturnListForStage.some(s => classifyRetStage(s?.targetCat) === 'build');

  const explicitNodeCount = Array.isArray(repoInfo?.nodes)
    ? repoInfo.nodes.length
    : (repoInfo?.nodesCount !== undefined && repoInfo?.nodesCount !== null && Number.isFinite(Number(repoInfo.nodesCount))
      ? Number(repoInfo.nodesCount)
      : (repoInfo?.nodeCount !== undefined && repoInfo?.nodeCount !== null && Number.isFinite(Number(repoInfo.nodeCount))
        ? Number(repoInfo.nodeCount)
        : null));
  const hasGraphArtifacts = explicitNodeCount !== null
    ? explicitNodeCount > 0
    : (requirementsCount > 0
      || Number(repoInfo?.storyCount || 0) > 0
      || Number(repoInfo?.specCount || 0) > 0
      || Number(repoInfo?.allocatedCount || 0) > 0
      || Number(repoInfo?.decomposedCount || 0) > 0);
  const hasPopulatedGraph = Boolean(repoInfo?.hasArtifactGraph && hasGraphArtifacts);
  const hasFormalBaseline = Boolean(requirementsCount > 0 || hasPopulatedGraph || hasLiveRelease);

  // 1. 阶段一：clarify（构想澄清；仅当尚未出现任何人工确认维度 confirmedCount === 0 时保留成熟仓 4/4 基线；用户已显式确认 1..3 维时如实展示真实进度；存在阶段①显式退回单仍如实标 rework）
  const clarifyConfirmedCount = clarifyNormalized
    ? CLARIFY_DIMENSIONS_META.filter(meta => {
        const dNode = clarifyNormalized.dimensions?.[meta.id]
          || clarifyNormalized.dimensions?.[meta.legacyId]
          || clarifyNormalized.canonicalDimensions?.[meta.id];
        return Boolean(dNode?.confirmed || dNode?.status === 'completed');
      }).length
    : 0;
  let clarifyStatus;
  if (hasClarifyTargetedReturn) {
    clarifyStatus = 'rework';
  } else if (clarifyNormalized) {
    if (clarifyNormalized.reworkDimIds.length > 0) clarifyStatus = 'rework';
    else if (clarifyNormalized.allConfirmed || (hasFormalBaseline && clarifyConfirmedCount === 0)) clarifyStatus = 'completed';
    else if (everCompletedIds.has('clarify')) clarifyStatus = 'rework';
    else clarifyStatus = 'pending';
  } else if (everCompletedIds.has('clarify') || hasFormalBaseline) {
    clarifyStatus = 'completed';
  } else {
    clarifyStatus = 'pending';
  }

  const lockDriftCount = Number(repoInfo?.lockDrift ?? repoInfo?.lockIssuesCount ?? 0);
  const hasLockDrift = lockDriftCount > 0;
  const isolatedNodesCount = Number(repoInfo?.isolatedNodesCount || 0);
  const graphErrorCount = Number(repoInfo?.graphErrorCount || 0);
  const hasTopologyGap = isolatedNodesCount > 0 || graphErrorCount > 0;
  const reviewedCount = Number(
    reviewSummary?.reviewed
    ?? (approvedReviewCount
      + Number(reviewSummary?.changesRequestedCount || 0)
      + Number(reviewSummary?.reviewingCount || 0)
      + Number(reviewSummary?.deferredCount || 0)),
  );
  const zeroReviewed = totalReviewCount > 0 && reviewedCount === 0;
  const pendingReviewCount = totalReviewCount > 0
    ? Math.max(Number(reviewSummary?.pendingCount ?? 0), Math.max(0, totalReviewCount - reviewedCount))
    : Number(reviewSummary?.pendingCount || 0);
  const baselineReviewCount = Number(reviewSummary?.baselineCount || 0);
  const referenceReviewCount = Number(reviewSummary?.referenceCount || 0);
  const reviewGateBlocked = Boolean(
    pendingReviewCount > 0
    || Number(reviewSummary?.reviewingCount || 0) > 0
    || changesRequestedCount > 0
    || deferredReviewCount > 0
    || unresolvedAnnotationsCount > 0,
  );
  const reviewGateBlockingCount = pendingReviewCount
    + Number(reviewSummary?.reviewingCount || 0)
    + changesRequestedCount
    + deferredReviewCount;

  // 2. 阶段二：design（制品与规则设计）
  let designStatus;
  if (changesRequestedCount > 0 || unresolvedAnnotationsCount > 0 || hasDesignTargetedReturn) {
    designStatus = (everCompletedIds.has('design') || requirementsCount > 0 || hasLiveRelease)
      ? 'rework'
      : 'pending';
  } else if (hasLockDrift || (graphErrorCount > 0 && hasPopulatedGraph)) {
    designStatus = (repoInfo?.hasVersionLock || everCompletedIds.has('design') || requirementsCount > 0 || hasPopulatedGraph)
      ? 'rework'
      : 'pending';
  } else if (requirementsCount > 0 || hasPopulatedGraph) {
    const pendingReviewOnly = Boolean(
      reviewSummary
      && !hasLiveRelease
      && ((totalReviewCount > 0 && pendingReviewCount > 0)
        || (Number(reviewSummary.approvedCount || 0) === 0 && (Number(reviewSummary.pendingCount || 0) > 0 || zeroReviewed))),
    );
    designStatus = pendingReviewOnly ? 'pending' : 'completed';
  } else if (everCompletedIds.has('design')) {
    designStatus = 'rework';
  } else {
    designStatus = 'pending';
  }

  // 3. 阶段三：build（开发与试做）
  const hasBuildArtifacts = Boolean(
    repoInfo?.hasSkillFiles
    || repoInfo?.hasSrcFiles
    || hasLiveRelease
    || hasActiveDraft
    || testStatus?.hasRun
    || testStatus?.hasValidPassReceipt,
  );
  let buildStatus;
  if (hasBuildTargetedReturn && (everCompletedIds.has('build') || hasBuildArtifacts)) {
    buildStatus = 'rework';
  } else if (changesRequestedCount > 0 && everCompletedIds.has('build')) {
    buildStatus = 'rework';
  } else if (hasLockDrift) {
    buildStatus = (repoInfo?.hasVersionLock || everCompletedIds.has('build') || hasBuildArtifacts)
      ? 'rework'
      : 'pending';
  } else if (hasBuildArtifacts) {
    buildStatus = 'completed';
  } else if (everCompletedIds.has('build')) {
    buildStatus = 'rework';
  } else {
    buildStatus = 'pending';
  }
  if (buildStatus === 'completed' && (designStatus === 'pending' || designStatus === 'rework') && !hasLiveRelease) {
    buildStatus = 'pending';
  }
  const explicitRealTasksCount = repoInfo?.realTasksCount !== undefined && repoInfo?.realTasksCount !== null
    ? Number(repoInfo.realTasksCount)
    : null;
  if (buildStatus === 'completed' && explicitRealTasksCount === 0 && !hasLiveRelease && !hasActiveDraft) {
    buildStatus = 'pending';
  }

  // 4. 阶段四：verify（测试与盲测核验）— 受三真值门禁严格约束
  let verifyStatus;
  const hadPriorVerification = Boolean(
    everCompletedIds.has('verify')
    || testStatus?.lastPassedReceipt
    || blindEvalReceipt
    || openReturnedSampleCount > 0,
  );
  if (threeTruthPassed) {
    verifyStatus = 'completed';
  } else if (hadPriorVerification || (changesRequestedCount > 0 && hasBuildArtifacts)) {
    verifyStatus = 'rework';
  } else {
    verifyStatus = 'pending';
  }

  // 5. 阶段五：release（发布与日常运行）
  let releaseStatus;
  if (activeTrack === 'draft') {
    releaseStatus = (everCompletedIds.has('release') || openReturnedSampleCount > 0 || !threeTruthPassed && hadPriorVerification)
      ? 'rework'
      : 'pending';
  } else if (hasLiveRelease) {
    releaseStatus = threeTruthPassed ? 'completed' : 'rework';
  } else if (everCompletedIds.has('release') || openReturnedSampleCount > 0) {
    releaseStatus = 'rework';
  } else {
    releaseStatus = 'pending';
  }

  const designReworkReason = (changesRequestedCount > 0 || hasDesignTargetedReturn)
    ? '存在未解决审阅驳回或退回'
    : (unresolvedAnnotationsCount > 0
        ? `有 ${unresolvedAnnotationsCount} 条审阅批注尚未解决`
        : (graphErrorCount > 0
            ? `图谱校验发现 ${graphErrorCount} 项拓扑问题`
            : (hasLockDrift ? '版本锁漂移，待刷新' : null)));
  const buildReworkReason = (hasBuildTargetedReturn || changesRequestedCount > 0)
    ? '存在退回重修单据或规则驳回'
    : (hasLockDrift ? '版本锁漂移，待刷新' : null);
  const verifyOwnReason = !truth2TestsOk
    ? (!hasValidPassReceipt
        ? '尚无有效的全套/冒烟测试通过收据'
        : '代码或台账变更后需重跑测试')
    : (!truth3BlindEvalOk
        ? (blindEvalReceipt && blindEvalReceipt.passed === false
            ? '独立盲测尚未全部命中或得分退步'
            : '尚未完成独立盲测核验')
        : (reworkReasons[0] || '需重跑测试与盲测'));

  const macroStages = [
    makeTreeNode('clarify', '① 构想与对话', clarifyStatus, clarifyStatus === 'rework' ? (hasClarifyTargetedReturn ? '有本地返工单待补齐需求' : '待重确认澄清维度') : null),
    makeTreeNode('design', '② 方案设计', designStatus, designStatus === 'rework' ? designReworkReason : null),
    makeTreeNode('build', '③ 开发与任务', buildStatus, buildStatus === 'rework' ? buildReworkReason : null),
    makeTreeNode('verify', '④ 测试与盲测', verifyStatus, verifyStatus === 'rework' ? verifyOwnReason : null),
    makeTreeNode('release', '⑤ 试用与发布', releaseStatus, releaseStatus === 'rework' ? reworkReasons[0] || '三项发布准出核验未满足' : null),
  ];

  // 各模块微观子路径树
  const envReadyStatus = envReadiness?.healthy === true
    ? 'completed'
    : (envReadiness?.degraded === true || envReadiness?.needsRecheck ? 'rework' : 'pending');

  const dimSubNodes = clarifyNormalized
    ? CLARIFY_DIMENSIONS_META.map(meta => {
        const dNode = clarifyNormalized.dimensions?.[meta.id]
          || clarifyNormalized.dimensions?.[meta.legacyId]
          || clarifyNormalized.canonicalDimensions?.[meta.id]
          || { id: meta.id, label: meta.title, status: 'pending', confirmed: false, conclusion: '' };
        const children = (clarifyNormalized.subQuestions || [])
          .filter(sq => sq.parentDimId === meta.id || sq.parentDimId === meta.legacyId || sq.parentCanonicalDimId === meta.id)
          .map(sq => makeTreeNode(sq.id, sq.question, sq.status, sq.reworkReason || null, { parentDimId: dNode.id }));
        const preserveBaselineCompleted = Boolean(
          hasFormalBaseline && !hasClarifyTargetedReturn && clarifyConfirmedCount === 0 && dNode.status !== 'rework',
        );
        const effStatus = preserveBaselineCompleted ? 'completed' : dNode.status;
        const effConfirmed = preserveBaselineCompleted ? true : Boolean(dNode.confirmed);
        return makeTreeNode(dNode.id, dNode.label, effStatus, dNode.reworkReason || null, {
          confirmed: effConfirmed,
          proposed: dNode.status === 'proposed',
          conclusion: dNode.conclusion,
          children,
        });
      })
    : CLARIFY_DIMENSIONS_META.map(meta => makeTreeNode(meta.id, meta.title, clarifyStatus === 'completed' ? 'completed' : 'pending'));

  const blindCalibStatus = truth3BlindEvalOk
    ? 'completed'
    : (blindEvalReceipt || openReturnedSampleCount > 0 || (testStatus?.dirtySinceLastPass && testStatus?.lastPassedReceipt)
        ? 'rework'
        : (evalVaultCalibrated ? 'completed' : 'pending'));

  const sftReceiptPassed = Boolean(
    sftTestSummary
    && Number(sftTestSummary.passedCount || 0) > 0
    && Number(sftTestSummary.failedCount || 0) === 0
    && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(String(sftTestSummary.overallStatus || '')),
  );
  const sftReceiptLiveClean = Boolean(
    sftReceiptPassed
    && !hasLockDrift
    && !dirtySinceLastPass,
  );

  const subpathTreesByModule = buildLifecycleSubpathTrees({
    locale,
    makeTreeNode,
    clarifyNormalized,
    clarifyStatus,
    envReadyStatus,
    dimSubNodes,
    requirementsCount,
    slicesSummary,
    repoInfo,
    hasLockDrift,
    changesRequestedCount,
    unresolvedAnnotationsCount,
    hasDesignTargetedReturn,
    hasUnreviewedDocs,
    unreviewedDocsCount,
    zeroReviewed,
    truth1ReviewAndReturnsOk,
    designStatus,
    isolatedNodesCount,
    hasPopulatedGraph,
    hasTopologyGap,
    graphErrorCount,
    truth2TestsOk,
    truth3BlindEvalOk,
    sftReceiptLiveClean,
    testStatus,
    hadPriorVerification,
    hasValidPassReceipt,
    isDeterministicScriptExempt,
    isPureDocsExempt,
    blindCalibStatus,
    activeUiSlice,
    hasLiveRelease,
    openReturnedSampleCount,
    effectivePendingConfirmCount,
    liveVersionLabel,
    activeTrack,
    threeTruthPassed,
    reworkReasons,
    hasActiveDraft,
  });

  const validActiveModule = Object.hasOwn(subpathTreesByModule, activeModule) ? activeModule : 'dialogue';

  const baseResult = {
    liveReleaseBadge,
    activeTrack,
    activeSliceId,
    currentCompositeFingerprint: effectiveCompositeFp,
    reviewGate: {
      blocked: reviewGateBlocked,
      activePendingCount: pendingReviewCount + Number(reviewSummary?.reviewingCount || 0),
      activeTotalCount: totalReviewCount,
      baselineCount: baselineReviewCount,
      referenceCount: referenceReviewCount,
      changesRequestedCount,
      unresolvedAnnotationsCount,
      blockingCount: reviewGateBlockingCount,
      reason: reviewGateBlocked
        ? `当前尚有 ${reviewGateBlockingCount || unresolvedAnnotationsCount} 项本轮内容未完成审阅签收，完成后方可进入下一步。`
        : (baselineReviewCount > 0 && totalReviewCount === 0
            ? `本轮无待审增量（存量历史基线 ${baselineReviewCount} 篇已定稿锁码）`
            : '当前本轮方案审阅已全部签收'),
    },
    macroStages,
    subpathTreesByModule,
    activeSubpathTree: subpathTreesByModule[validActiveModule],
    reworkReasons,
    threeTruthGate: {
      passed: threeTruthPassed,
      canRelease: threeTruthPassed,
      canRecoverFromRework: threeTruthPassed,
      truth1ReviewAndReturnsOk,
      truth2TestsOk,
      truth3BlindEvalOk,
      webUsabilityOk,
      ...(webUsabilityEnabled ? { webUsability: webUsabilityGate } : {}),
      pendingConfirmCount: effectivePendingConfirmCount,
      isPureDocsExempt,
      isDeterministicScriptExempt,
      declaredRuntimeLlm: declaredRuntimeLlm || (isPureDocsExempt ? 'none' : 'required'),
      truth3ExemptReason: isPureDocsExempt ? 'pure_docs' : (isDeterministicScriptExempt ? 'deterministic_script' : null),
      hasUnreviewedDocs,
      unreviewedDocsCount,
      details: {
        changesRequestedCount,
        unresolvedAnnotationsCount,
        openReturnedSampleCount,
        pendingConfirmCount: effectivePendingConfirmCount,
        totalReviewCount,
        approvedReviewCount,
        hasUnreviewedDocs,
        unreviewedDocsCount,
        reviewingCount: Number(reviewSummary?.reviewingCount || 0),
        hasValidPassReceipt,
        dirtySinceLastPass,
        lastReceiptFingerprint: lastReceiptFp,
        expectedCompositeFingerprint: effectiveCompositeFp,
        blindEvalPassed: Boolean(blindEvalReceipt?.passed === true),
        blindEvalFingerprint: blindEvalFp,
      },
    },
  };
  const graphNodesForE2e = Array.isArray(repoInfo?.nodes)
    ? repoInfo.nodes
    : (Array.isArray(repoInfo?.graphNodes)
      ? repoInfo.graphNodes
      : (Array.isArray(repoInfo?.graph?.nodes) ? repoInfo.graph.nodes : null));
  return projectA2Value(applyProfileExitGatesToLifecycle({
    baseResult, profileContext, validActiveModule, locale,
    evidence: {
      graphErrorCount, hasVersionLock: Boolean(repoInfo?.hasVersionLock), versionLockStatus: repoInfo?.versionLockStatus ?? null,
      hasLockDrift, lockIssuesCount: Number(repoInfo?.lockIssuesCount || 0), alignmentHealthy,
      latestTestFailed: Boolean(testStatus?.latestRun?.status === 'failed' || testStatus?.latestFailed),
      discoveredRuntimeKinds, remoteReceipt, e2eReceipt, threeTrackSummary,
      declaredE2eArtifacts: graphNodesForE2e ? deriveDeclaredE2eArtifactsFromGraph(graphNodesForE2e) : undefined,
    },
  }), locale);
}
