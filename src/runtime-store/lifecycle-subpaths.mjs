// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU022
// @scenario S-027
// 从 lifecycle-tree.mjs 拆出的子路径核对树构造纯函数（解耦切片待同步与追溯锁漂移）

import { deriveVersionLockRailNodeState } from '../human-semantic-summary.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';

function buildLifecycleSubpathTreesCore({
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
  locale = null,
}) {
  const sliceNeedsSync = Number(slicesSummary?.needsSyncCount || 0) > 0;
  const sliceIncomplete = Number(slicesSummary?.incompleteCount || 0) > 0;
  const hasSlicesSummary = Boolean(slicesSummary && Number(slicesSummary.total || 0) > 0);
  // 解耦：req_slice_split 仅反映真实切片待同步，不再混绑 hasLockDrift（锁漂移归口 graph_version_lock）
  const reqSliceStatus = sliceNeedsSync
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
    ? `${slicesSummary.needsSyncCount} 项需求交付进度待同步`
    : null;

  return {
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
        makeTreeNode('req_slice_split', '需求交付进度与变更影响', reqSliceStatus, reqSliceReason),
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
        (() => {
          const vl = deriveVersionLockRailNodeState({
            isConfigured: Boolean(repoInfo?.hasArtifactGraph),
            lockPresent: Boolean(repoInfo?.hasVersionLock),
            lockStatus: repoInfo?.versionLockStatus ?? null,
            lockDrifted: hasLockDrift,
            issueCount: Number(repoInfo?.lockIssuesCount ?? repoInfo?.lockDrift ?? 0),
            locale,
          });
          return makeTreeNode('graph_version_lock', vl.label, vl.status, vl.reason, {
            ...(vl.i18nKey ? { i18nKey: vl.i18nKey, i18nParams: vl.i18nParams || {} } : {}),
            ...(vl.i18nKey ? { labelI18nKey: vl.i18nKey, labelI18nParams: vl.i18nParams || {} } : {}),
            ...(vl.reasonI18nKey ? { reasonI18nKey: vl.reasonI18nKey, reasonI18nParams: vl.reasonI18nParams || {} } : {}),
          });
        })(),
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
          makeTreeNode('tests_suite_run', '全套脚本实测验证', suiteStatus, suiteReason),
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
            preReleaseNodes.push(makeTreeNode('release_pack_export', '确认批准启用正式版本', 'pending'));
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
}

export function buildLifecycleSubpathTrees(options = {}) {
  const locale = options?.locale ?? null;
  return projectA2Value(buildLifecycleSubpathTreesCore(options), locale);
}
