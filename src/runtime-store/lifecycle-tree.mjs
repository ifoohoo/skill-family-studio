// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { normalizeSliceId } from './core.mjs';
import { CLARIFY_DIMENSIONS_META, STATE_SYMBOLS, validateAndNormalizeClarifyDraft } from './clarify-draft.mjs';
import { extractVersionLabel } from './releases.mjs';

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
  runtimeLlm = null,
  webUsabilityGate = null,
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
  const unreviewedDocsCount = Math.max(0, totalReviewCount - approvedReviewCount);
  const hasUnreviewedDocs = Boolean(
    repoInfo?.hasArtifactGraph
    && totalReviewCount > 0
    && approvedReviewCount === 0
    && !hasLiveRelease,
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

  // 1. 阶段一：clarify（构想澄清）
  let clarifyStatus;
  if (hasClarifyTargetedReturn) {
    clarifyStatus = 'rework';
  } else if (clarifyNormalized) {
    if (clarifyNormalized.reworkDimIds.length > 0) clarifyStatus = 'rework';
    else if (clarifyNormalized.allConfirmed) clarifyStatus = 'completed';
    else if (everCompletedIds.has('clarify')) clarifyStatus = 'rework';
    else clarifyStatus = 'pending';
  } else if (everCompletedIds.has('clarify') || hasLiveRelease || requirementsCount > 0) {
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
        return makeTreeNode(dNode.id, dNode.label, dNode.status, dNode.reworkReason || null, {
          confirmed: dNode.confirmed,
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

  const sliceNeedsSync = Number(slicesSummary?.needsSyncCount || 0) > 0;
  const sliceIncomplete = Number(slicesSummary?.incompleteCount || 0) > 0;
  const hasSlicesSummary = Boolean(slicesSummary && Number(slicesSummary.total || 0) > 0);
  const reqSliceStatus = (sliceNeedsSync || hasLockDrift)
    ? 'rework'
    : (hasSlicesSummary
      ? (sliceIncomplete ? 'pending' : 'completed')
      : (requirementsCount > 0 && (
          Number(repoInfo?.decomposedCount || 0) > 0
          || Number(repoInfo?.allocatedCount || 0) > 0
          || Number(repoInfo?.storyCount || 0) > 0
          || Number(repoInfo?.specCount || 0) > 0
        )
          ? 'completed'
          : 'pending'));
  const reqSliceReason = sliceNeedsSync
    ? `${slicesSummary.needsSyncCount} 个需求切片待同步`
    : (hasLockDrift ? '版本锁漂移，待刷新' : null);

  const subpathTreesByModule = {
    dialogue: {
      moduleId: 'dialogue',
      title: '本页核对：构想与边界',
      remainingQuestionsCount: clarifyNormalized ? clarifyNormalized.remainingQuestionsCount : (clarifyStatus === 'completed' ? 0 : 4),
      nodes: [
        makeTreeNode('env_readiness', '执行引擎与凭据连通', envReadyStatus, envReadyStatus === 'rework' ? '模型鉴权或连通性待重检' : null),
        ...dimSubNodes,
      ],
    },
    requirements: {
      moduleId: 'requirements',
      title: '本页核对：需求与审阅',
      nodes: [
        makeTreeNode('req_intake_dedup', '需求清单与查重', requirementsCount > 0 ? 'completed' : 'pending'),
        makeTreeNode(
          'req_slice_split',
          '拆分进度与变更影响',
          reqSliceStatus,
          reqSliceReason,
        ),
        makeTreeNode(
          'req_review_mark',
          '逐篇阅读与批注审阅',
          changesRequestedCount > 0 || unresolvedAnnotationsCount > 0 || hasDesignTargetedReturn
            ? 'rework'
            : (!zeroReviewed && requirementsCount > 0 && truth1ReviewAndReturnsOk && designStatus === 'completed' ? 'completed' : 'pending'),
          (changesRequestedCount > 0 || unresolvedAnnotationsCount > 0 || hasDesignTargetedReturn || hasUnreviewedDocs) ? '存在未解决批注或需修改项' : null,
        ),
      ],
    },
    graph: {
      moduleId: 'graph',
      title: '本页核对：图谱与对齐',
      nodes: [
        makeTreeNode(
          'graph_topology',
          isolatedNodesCount > 0
            ? `依赖拓扑连通检查（${isolatedNodesCount} 项孤立）`
            : '依赖拓扑连通检查',
          hasPopulatedGraph
            ? ((changesRequestedCount > 0 || hasTopologyGap) ? 'rework' : 'completed')
            : 'pending',
          graphErrorCount > 0
            ? `图谱校验发现 ${graphErrorCount} 项拓扑结构问题`
            : (isolatedNodesCount > 0 ? `有 ${isolatedNodesCount} 个孤立需求/制品尚无上下游连线，待拆解补链` : null),
        ),
        makeTreeNode('graph_archify', '结构视图核对', hasPopulatedGraph && truth1ReviewAndReturnsOk ? 'completed' : (changesRequestedCount > 0 && hasPopulatedGraph ? 'rework' : 'pending')),
        makeTreeNode(
          'graph_version_lock',
          '跨仓版本锁对齐核对',
          repoInfo?.hasVersionLock
            ? ((hasLockDrift || (dirtySinceLastPass && testStatus?.lastPassedReceipt)) ? 'rework' : 'completed')
            : (hasLockDrift ? 'rework' : 'pending'),
          hasLockDrift
            ? '版本锁漂移，待刷新'
            : (dirtySinceLastPass && repoInfo?.hasVersionLock ? '工作区改动后待重新刷新校验' : null),
        ),
      ],
    },
    tests: {
      moduleId: 'tests',
      title: '本页核对：测试与盲测',
      nodes: (() => {
        const singlePassedOnly = Boolean(
          !(truth2TestsOk || sftReceiptLiveClean)
          && testStatus?.latestReceipt?.mode === 'single'
          && testStatus?.latestReceipt?.status === 'passed',
        );
        const latestFailed = Boolean(testStatus?.latestReceipt?.status === 'failed');
        const hasStaleFullPass = Boolean(!(truth2TestsOk || sftReceiptLiveClean) && testStatus?.lastPassedReceipt && !latestFailed);
        const suiteStatus = (truth2TestsOk || sftReceiptLiveClean)
          ? 'completed'
          : ((latestFailed || hasStaleFullPass) ? 'rework' : 'pending');
        const suiteReason = suiteStatus === 'completed'
          ? null
          : (singlePassedOnly
            ? '单脚本抽测已通过，尚需运行全量测试以解锁发布'
            : (latestFailed
              ? '最近一次实测存在失败项，请复跑核验'
              : (hasStaleFullPass ? '源码变更后全量测试收据已过期，请重跑验证' : null)));
        const dirtyZeroStatus = (truth2TestsOk && truth3BlindEvalOk) || (sftReceiptLiveClean && blindCalibStatus !== 'rework')
          ? 'completed'
          : ((hadPriorVerification && !singlePassedOnly) || latestFailed
            ? 'rework'
            : (!truth2TestsOk && !hadPriorVerification && !singlePassedOnly ? 'inactive' : 'pending'));
        const dirtyZeroReason = dirtyZeroStatus === 'rework'
          ? (testStatus?.dirtySinceLastPass && testStatus?.lastPassedReceipt
            ? '源码变更后测试收据已过期，需重跑验证'
            : (!truth2TestsOk ? '尚未完成全量测试核验' : '存在未闭环返工单或待补测项'))
          : null;
        const detWaitingTests = Boolean(isDeterministicScriptExempt && !truth2TestsOk);
        return [
          makeTreeNode(
            'tests_suite_run',
            '全套脚本实测验证',
            suiteStatus,
            suiteReason,
          ),
          makeTreeNode(
            'blind_eval_calibrate',
            isDeterministicScriptExempt ? '纯脚本工具免模型盲测' : (isPureDocsExempt ? '纯文档项目免模型盲测' : '人工盲测定标核验'),
            detWaitingTests ? 'inactive' : blindCalibStatus,
            detWaitingTests
              ? '待全量测试通过后自动满足'
              : (isDeterministicScriptExempt ? '确定性测试覆盖' : (blindCalibStatus === 'rework' ? '规则改动或盲测失败需重测' : null)),
            detWaitingTests ? { isInformational: true } : {},
          ),
          makeTreeNode(
            'tests_blind_sandbox',
            isDeterministicScriptExempt ? '确定性脚本测试边界' : '沙箱样例与盲测核验',
            detWaitingTests ? 'inactive' : (truth3BlindEvalOk ? 'completed' : (blindCalibStatus === 'rework' ? 'rework' : 'pending')),
            detWaitingTests ? '随全量测试自动覆盖' : (!isDeterministicScriptExempt && blindCalibStatus === 'rework' ? '盲测未通过或指纹已漂移' : null),
            detWaitingTests ? { isInformational: true } : {},
          ),
          makeTreeNode(
            'tests_dirty_zero',
            (dirtyZeroStatus === 'completed' || dirtyZeroStatus === 'inactive')
              ? '无待重跑改动项'
              : (dirtyZeroStatus === 'rework' ? '存在代码变动待重跑验证' : (singlePassedOnly ? '源码未改动（待跑全量）' : '待完成本机全量实测')),
            dirtyZeroStatus,
            dirtyZeroStatus === 'inactive' ? '首次实测通过后生效' : dirtyZeroReason,
            dirtyZeroStatus === 'inactive' ? { isInformational: true } : {},
          ),
        ];
      })(),
    },
    orchestration: {
      moduleId: 'orchestration',
      title: '本页核对：开发与会话',
      nodes: [
        makeTreeNode('orch_spec_split', '执行任务拆分定位', (repoInfo?.hasSpecs || requirementsCount > 0) ? 'completed' : 'pending'),
        makeTreeNode('orch_session_bind', '会话与执行节点绑定', activeUiSlice?.sessionId ? 'completed' : 'pending'),
        makeTreeNode(
          'orch_orphan_recover',
          '未完成的任务',
          activeUiSlice?.runStatus === 'interrupted' || activeUiSlice?.runStatus === 'error'
            ? 'rework'
            : (activeUiSlice?.runStatus === 'completed' || truth2TestsOk ? 'completed' : 'pending'),
        ),
      ],
    },
    release: {
      moduleId: 'release',
      title: '本页核对：试用与发布',
      nodes: (() => {
        const releaseReviewOk = Boolean(truth1ReviewAndReturnsOk);
        if (!hasLiveRelease) {
          const preReleaseNodes = [
            makeTreeNode('release_live_verify', '首次发版', 'inactive', '发布后生效', { isInformational: true }),
            makeTreeNode('release_draft_track', '新版草稿预检', 'inactive', '可选', { isInformational: true }),
            makeTreeNode(
              'release_gate_review',
              releaseReviewOk
                ? '审阅签收与退回单清零'
                : (hasUnreviewedDocs && changesRequestedCount === 0 && unresolvedAnnotationsCount === 0 && openReturnedSampleCount === 0 && effectivePendingConfirmCount === 0
                  ? `尚有 ${unreviewedDocsCount} 篇待审阅`
                  : '审阅驳回与退回单清零'),
              releaseReviewOk
                ? 'completed'
                : (hasUnreviewedDocs && changesRequestedCount === 0 && unresolvedAnnotationsCount === 0 && openReturnedSampleCount === 0 && effectivePendingConfirmCount === 0
                  ? 'pending'
                  : 'rework'),
              !releaseReviewOk
                ? (hasUnreviewedDocs && changesRequestedCount === 0 && unresolvedAnnotationsCount === 0 && openReturnedSampleCount === 0 && effectivePendingConfirmCount === 0
                  ? '尚未完成首次人工审阅'
                  : '存在未解决审阅驳回、批注或同事退回单')
                : null,
            ),
            makeTreeNode(
              'release_gate_tests',
              '全量自动化测试通过',
              truth2TestsOk ? 'completed' : ((hadPriorVerification && !truth2TestsOk) ? 'rework' : 'pending'),
              !truth2TestsOk
                ? (!hasValidPassReceipt ? '尚未在本机跑通全量测试' : '代码变动后需重跑全量测试')
                : null,
            ),
            makeTreeNode(
              'release_gate_blind_eval',
              isDeterministicScriptExempt
                ? (truth2TestsOk
                  ? '纯脚本工具免模型盲测，已由确定性测试覆盖'
                  : '纯脚本工具免模型盲测，待上方本机全量测试通过后自动满足')
                : (isPureDocsExempt ? '纯文档项目免模型盲测' : '独立盲测通过核验'),
              isDeterministicScriptExempt && !truth2TestsOk
                ? 'inactive'
                : (truth3BlindEvalOk ? 'completed' : (blindCalibStatus === 'rework' ? 'rework' : 'pending')),
              isDeterministicScriptExempt && !truth2TestsOk
                ? null
                : (!truth3BlindEvalOk ? '依赖大模型项目需先完成独立盲测核验' : null),
              isDeterministicScriptExempt && !truth2TestsOk ? { isInformational: true } : {},
            ),
          ];
          if (releaseReviewOk && truth2TestsOk && truth3BlindEvalOk) {
            preReleaseNodes.push(
              makeTreeNode('release_pack_export', '确认批准启用正式版本', 'pending'),
            );
          }
          return preReleaseNodes;
        }
        return [
          makeTreeNode(
            'release_live_verify',
            `线上正式版 ${liveVersionLabel || 'v1'} 核验`,
            activeTrack === 'draft' || threeTruthPassed ? 'completed' : 'rework',
            activeTrack === 'release' && !threeTruthPassed ? reworkReasons[0] || '线上版存在退回或脏改' : null,
          ),
          makeTreeNode(
            'release_draft_track',
            hasActiveDraft ? `草稿演进 (${activeUiSlice?.iterationDraft?.nextVersionLabel || 'v2'})` : '隔离草稿双轨预检',
            hasActiveDraft
              ? (threeTruthPassed ? 'completed' : (hadPriorVerification ? 'rework' : 'pending'))
              : 'completed',
          ),
          makeTreeNode(
            'release_pack_export',
            '发布准出检查全过',
            threeTruthPassed ? 'completed' : 'rework',
            !threeTruthPassed ? '发布准出核验尚未全部满足' : null,
          ),
        ];
      })(),
    },
    lifecycle: {
      moduleId: 'lifecycle',
      title: '本页核对：多仓协同与基线',
      nodes: [
        makeTreeNode(
          'lifecycle_baseline_align',
          '多仓基线依赖对齐',
          Boolean(repoInfo?.ownsLifecycleMatrix) && hasPopulatedGraph && truth1ReviewAndReturnsOk
            ? 'completed'
            : (changesRequestedCount > 0 ? 'rework' : 'pending'),
        ),
        makeTreeNode(
          'lifecycle_risk_zero',
          '跨仓风险与退回清零',
          Boolean(repoInfo?.ownsLifecycleMatrix) && threeTruthPassed
            ? 'completed'
            : (Boolean(repoInfo?.ownsLifecycleMatrix) && (hadPriorVerification || openReturnedSampleCount > 0 || changesRequestedCount > 0) ? 'rework' : 'pending'),
        ),
      ],
    },
  };

  const validActiveModule = Object.hasOwn(subpathTreesByModule, activeModule) ? activeModule : 'dialogue';

  return {
    liveReleaseBadge,
    activeTrack,
    activeSliceId,
    currentCompositeFingerprint: effectiveCompositeFp,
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
}

// ─── L4 独立澄清态（clarify-state.json）、grill-me 尾块解析、pending-confirm.json 与多条 #RET 队列 ───
