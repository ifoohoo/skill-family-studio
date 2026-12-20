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
// 发布状态初始化、三真门禁计算与发布/草稿操作控制器

import { describeBlindEvalMissingReason } from './release-runtime-llm-helpers.mjs';
import { computeActiveReviewGateState } from './shared-dom.mjs';
import { getReleaseSkillpackState } from './state-tree-core.mjs';
import { resolveActiveTestStatusQuery } from './tests-module.mjs';
import { ensureWebUsabilityStatusLoaded } from './web-usability-panel.mjs';

export function initReleaseRepoState(relState, { curRepoId, repo, state, opts }) {
  const relSlug = (
    String(repo?.name || curRepoId || 'studio-skillpack')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'studio-skillpack'
  ).slice(0, 40);
  const defaultRepoVersion = String(repo?.version || state?.snap?.version || '1.0.0').replace(/^v/i, '') || '1.0.0';

  getReleaseSkillpackState(relState, curRepoId, {
    defaultPackId: relSlug,
    defaultVersion: defaultRepoVersion,
  });
  relState.runtimeLlmByRepo ??= {};
  relState.rawBlindEvalByRepo ??= {};
  const lpInitial = state?.snap?.lifecycleProgress || state?.lifecycleProgress || opts.lifecycleProgress || null;
  if (lpInitial?.threeTruthGate?.details && relState.rawBlindEvalByRepo[curRepoId] === undefined) {
    const det = lpInitial.threeTruthGate.details;
    relState.rawBlindEvalByRepo[curRepoId] = Boolean(
      det.blindEvalPassed === true && (
        !det.expectedCompositeFingerprint
        || det.blindEvalFingerprint === det.expectedCompositeFingerprint
      ),
    );
  }
  const backendDeclaredRuntimeLlm = lpInitial?.threeTruthGate?.declaredRuntimeLlm;
  const hasBackendDeclaredLlm = backendDeclaredRuntimeLlm === 'none' || backendDeclaredRuntimeLlm === 'required';
  const resolvedInitialLlm = hasBackendDeclaredLlm
    ? backendDeclaredRuntimeLlm
    : (relState.runtimeLlmByRepo[curRepoId] || (relState.runtimeLlm === 'required' ? 'required' : 'none'));
  const selectedRuntimeLlm = resolvedInitialLlm === 'required' ? 'required' : 'none';
  relState.runtimeLlm = selectedRuntimeLlm;
  if (hasBackendDeclaredLlm) {
    relState.runtimeLlmByRepo[curRepoId] = selectedRuntimeLlm;
  }

  const ptr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const ptrSlices = ptr?.slices || state.currentRelease?.slices || {};
  const hasRealRelease = Boolean(
    ptr?.releaseId
    || ptr?.verifiedReleaseId
    || Object.values(ptrSlices).some(s => Boolean(s?.verifiedReleaseId)),
  );

  const lp = state?.snap?.lifecycleProgress || state?.lifecycleProgress || opts.lifecycleProgress || null;
  const activeQuery = resolveActiveTestStatusQuery(state, curRepoId, lp, { useReleaseSelectedTrack: true });

  return {
    relSlug,
    selectedRuntimeLlm,
    ptr,
    ptrSlices,
    hasRealRelease,
    lp,
    activeQuery,
  };
}

export function computeReleaseGateContext({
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
  apiJson,
  remountReleaseIfActive,
}) {
  const testStatus = testsState.statusByKey[statusCacheKey] || testsState.statusByRepo[curRepoId] || null;
  const hasLocalPass = Boolean(testStatus?.hasValidPassReceipt || testStatus?.lastPassedReceipt);
  const dirtySinceLastPass = Boolean(testStatus?.dirtySinceLastPass);
  const isReallyDirtyAfterPass = dirtySinceLastPass && hasLocalPass;
  const lastRunFailed = (testStatus?.latestReceipt?.status || testStatus?.lastRun?.status) === 'failed' || testsState.runStatus === 'failed';
  const testStatusPending = !isReadOnlyConsumer && !testStatus && typeof apiJson === 'function';
  const needsInitialLocalRun = dirtySinceLastPass && !hasLocalPass && !lastRunFailed;
  const needsFirstRunNotice = needsInitialLocalRun || ((testStatusPending || Boolean(testStatus)) && !hasLocalPass && !lastRunFailed);
  const promoteBlockedByTest = testStatusPending || dirtySinceLastPass || lastRunFailed || (Boolean(testStatus) && !hasLocalPass);
  const lpForGate = lp || state?.lifecycleProgress || snap?.lifecycleProgress || null;
  const ttGate = lpForGate?.threeTruthGate || null;
  const liveReviewGate = computeActiveReviewGateState(state, snap, curRepoId);
  const hasSnapReviewItems = Array.isArray(snap?.reviewItems) && snap.reviewItems.length > 0;
  const reviewLiveHydrated = Boolean(state?._reviewStateHydrated);
  const gateTotalReviewCount = hasSnapReviewItems
    ? liveReviewGate.activeTotal
    : Number(ttGate?.details?.totalReviewCount ?? 0);
  const gateApprovedCount = (reviewLiveHydrated && hasSnapReviewItems)
    ? liveReviewGate.activeApproved
    : Math.max(Number(ttGate?.details?.approvedReviewCount || 0), liveReviewGate.activeApproved);
  const gateUnresolvedAnns = reviewLiveHydrated
    ? liveReviewGate.unresolvedAnnotations
    : Math.max(Number(ttGate?.details?.unresolvedAnnotationsCount || 0), liveReviewGate.unresolvedAnnotations);
  const gateChangesReq = reviewLiveHydrated
    ? liveReviewGate.changesCount
    : Math.max(Number(ttGate?.details?.changesRequestedCount || 0), liveReviewGate.changesCount);
  const gateOpenReturns = Number(ttGate?.details?.openReturnedSampleCount || 0);
  const gatePendingConfirm = Number(ttGate?.pendingConfirmCount ?? ttGate?.details?.pendingConfirmCount ?? 0);
  const gateUnreviewedCount = (reviewLiveHydrated && hasSnapReviewItems)
    ? liveReviewGate.blockingCount
    : (hasSnapReviewItems
      ? Math.max(Number(ttGate?.details?.unreviewedDocsCount ?? 0), liveReviewGate.blockingCount)
      : Number(ttGate?.details?.unreviewedDocsCount ?? Math.max(0, gateTotalReviewCount - gateApprovedCount)));
  const gateHasUnreviewedDocs = (reviewLiveHydrated && hasSnapReviewItems)
    ? Boolean(snap?.configStatus !== 'unconfigured' && liveReviewGate.blockingCount > 0)
    : Boolean(
      (snap?.configStatus !== 'unconfigured' && liveReviewGate.blockingCount > 0)
      || (ttGate?.details?.hasUnreviewedDocs !== undefined
        ? ttGate.details.hasUnreviewedDocs
        : (snap?.configStatus !== 'unconfigured'
          && gateTotalReviewCount > 0
          && gateApprovedCount < gateTotalReviewCount)),
    );
  const gateTruth1Ok = Boolean(
    (reviewLiveHydrated ? true : (ttGate ? ttGate.truth1ReviewAndReturnsOk !== false : true))
    && gateUnresolvedAnns === 0
    && gateChangesReq === 0
    && gateOpenReturns === 0
    && gatePendingConfirm === 0
    && !gateHasUnreviewedDocs,
  );
  const testRunPhrase = '全量自动化测试';
  const gatePureDocsExempt = Boolean(ttGate?.isPureDocsExempt === true);
  const gateDeterministicExempt = Boolean(ttGate?.isDeterministicScriptExempt === true);
  const gatePrivacyOk = Boolean(relState.preflight?.ok !== false && relState.preflight?.privacyOk !== false);
  const gateTruth2Ok = Boolean(!promoteBlockedByTest && (ttGate ? ttGate.truth2TestsOk !== false : true));
  const gateTruth3Ok = Boolean(
    ttGate
      ? (ttGate.truth3BlindEvalOk === true || gatePureDocsExempt || (gateDeterministicExempt && gateTruth2Ok))
      : false,
  );
  const gateMissingReasons = [];
  if (gateUnresolvedAnns > 0) gateMissingReasons.push(`存在 ${gateUnresolvedAnns} 条未解决审阅批注`);
  if (gateChangesReq > 0) gateMissingReasons.push(`存在 ${gateChangesReq} 项「需修改」审阅结论`);
  if (gateOpenReturns > 0) gateMissingReasons.push(`存在 ${gateOpenReturns} 张未闭环同事退回单`);
  if (gatePendingConfirm > 0) gateMissingReasons.push(`存在 ${gatePendingConfirm} 项待确认修订`);
  if (gateHasUnreviewedDocs && gateUnresolvedAnns === 0 && gateChangesReq === 0 && gateOpenReturns === 0 && gatePendingConfirm === 0) {
    gateMissingReasons.push(`尚有 ${gateUnreviewedCount} 篇文档待审阅（未完成首次人工审阅）`);
  }
  if (!gateTruth2Ok) {
    gateMissingReasons.push(
      isReallyDirtyAfterPass
        ? `最近一次测试通过后源码发生变更，需重新运行${testRunPhrase}`
        : (needsFirstRunNotice
          ? `尚未完成首次全量自动化测试（需跑通整套${testRunPhrase}）`
          : '最近一次测试存在失败项'),
    );
  }
  if (!gatePrivacyOk) {
    gateMissingReasons.push('隐私防泄漏与白名单脱敏预检未通过');
  }
  if (!gateTruth3Ok && !gateDeterministicExempt) {
    gateMissingReasons.push(describeBlindEvalMissingReason(selectedRuntimeLlm));
  }
  const wuReleaseStatus = ensureWebUsabilityStatusLoaded(
    state,
    curRepoId,
    'activate_or_publish',
    isReadOnlyConsumer ? null : apiJson,
    remountReleaseIfActive,
  );
  const wuReleaseEnabled = Boolean(wuReleaseStatus?.enabled === true || ttGate?.webUsability?.enabled === true);
  const wuReleaseBlocked = Boolean(
    (wuReleaseStatus?.enabled === true && wuReleaseStatus?.blocked === true)
    || (ttGate?.webUsability?.enabled === true && ttGate?.webUsability?.blocked === true),
  );
  if (wuReleaseBlocked) {
    const wuReasons = Array.isArray(wuReleaseStatus?.reasons) && wuReleaseStatus.reasons.length > 0
      ? wuReleaseStatus.reasons
      : (Array.isArray(ttGate?.webUsability?.reasons) && ttGate.webUsability.reasons.length > 0
        ? ttGate.webUsability.reasons
        : ['Web 体验盲测门禁尚未放行']);
    for (const r of wuReasons) {
      if (!gateMissingReasons.includes(r)) gateMissingReasons.push(r);
    }
  }
  const threeTrack = testStatus?.threeTrackSummary || null;
  if (threeTrack?.eligible === true) {
    const trackLabels = { track2: '新手视角体验走查', track3: '界面视觉与无障碍评审' };
    for (const key of ['track2', 'track3']) {
      const st = threeTrack[key]?.status;
      if (st && st !== 'passed') {
        const human = st === 'needs_fix' ? '发现待修' : (st === 'stale' ? '已过期，需重跑' : (st === 'pending' ? '待派发' : st));
        gateMissingReasons.push(`三轨复核「${trackLabels[key]}」：${human}`);
      }
    }
  }
  const aiReceiptDrift = Number(state?.snap?.independentReviewSummary?.driftedTargets || 0);
  if (aiReceiptDrift > 0) gateMissingReasons.push(`独立 AI 审阅收据仍有 ${aiReceiptDrift} 项漂移，需人工复核后再发布`);

  const promoteBlockedByThreeTruth = Boolean(
    !gateTruth1Ok
    || !gateTruth2Ok
    || !gatePrivacyOk
    || !gateTruth3Ok
    || wuReleaseBlocked
    || (ttGate && ttGate.passed === false)
    || gateMissingReasons.length > 0,
  );
  const promoteBlockedAny = promoteBlockedByTest || promoteBlockedByThreeTruth;

  return {
    reviewGate: liveReviewGate,
    isReallyDirtyAfterPass,
    needsFirstRunNotice,
    promoteBlockedByTest,
    ttGate,
    gateTotalReviewCount,
    gateApprovedCount,
    gateUnresolvedAnns,
    gateChangesReq,
    gateOpenReturns,
    gatePendingConfirm,
    gateHasUnreviewedDocs,
    gateUnreviewedCount,
    gateTruth1Ok,
    testRunPhrase,
    gatePureDocsExempt,
    gateDeterministicExempt,
    gatePrivacyOk,
    gateTruth2Ok,
    gateTruth3Ok,
    gateMissingReasons,
    wuReleaseStatus,
    wuReleaseEnabled,
    wuReleaseBlocked,
    promoteBlockedAny,
  };
}

export function createReleaseActions({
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
}) {
  const handlePromoteLive = async () => {
    if (promoteBlockedAny || typeof apiPost !== 'function' || !writable) return;
    try {
      const nextRelId = `rel-${relSlug}-${Date.now().toString(36)}`;
      const promoteRes = await apiPost('/api/studio/releases/promote', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        releaseId: nextRelId,
        runtimeLlm: selectedRuntimeLlm,
      });
      state.currentRelease = promoteRes?.pointer || promoteRes?.currentRelease || promoteRes || {
        releaseId: nextRelId,
        verifiedReleaseId: nextRelId,
        slices: { [defaultSliceId]: { sliceId: defaultSliceId, verifiedReleaseId: nextRelId } },
      };
      remountReleaseIfActive();
      onToast?.('已批准并记录当前正式发布指针', { tone: 'emerald' });
      await opts.onRefreshRelease?.();
    } catch (err) {
      onToast?.(err?.message || '发布批准未通过门禁', { tone: 'warn' });
    }
  };

  const handleStartDraft = async () => {
    if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
    const ptrInner = ptrSlices[defaultSliceId]?.verifiedReleaseId || ptr?.releaseId || ptr?.verifiedReleaseId || null;
    relState.draftBusy = true;
    relState.draftError = null;
    remountReleaseIfActive();
    try {
      const res = await apiPost('/api/studio/releases/start-draft', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        ...(ptrInner ? { baseReleaseId: ptrInner } : {}),
      });
      relState.draftStartedSliceByRepo[curRepoId] = res?.sliceId || defaultSliceId;
      relState.selectedTrackByRepo[curRepoId] = 'draft';
      testsState.needsStatusRefresh = true;
      await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
      onToast?.('已创建隔离迭代草稿（线上正式版不受影响）', { tone: 'emerald' });
    } catch (err) {
      relState.draftError = err?.message || '开启迭代草稿失败';
      onToast?.(relState.draftError, { tone: 'warn' });
    } finally {
      relState.draftBusy = false;
      remountReleaseIfActive();
    }
  };

  const handlePromoteDraft = async () => {
    if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
    relState.draftBusy = true;
    relState.draftError = null;
    remountReleaseIfActive();
    try {
      await apiPost('/api/studio/releases/promote-draft', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        releaseId: `rel-${relSlug}-${Date.now().toString(36)}`,
        runtimeLlm: selectedRuntimeLlm,
      });
      delete relState.draftStartedSliceByRepo[curRepoId];
      delete relState.draftEvalByRepo[curRepoId];
      relState.selectedTrackByRepo[curRepoId] = 'release';
      testsState.needsStatusRefresh = true;
      await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
      onToast?.('迭代草稿已正式晋升为线上稳定版本', { tone: 'emerald' });
    } catch (err) {
      relState.draftError = err?.message || '晋升草稿未通过服务端门禁';
      onToast?.(relState.draftError, { tone: 'warn' });
    } finally {
      relState.draftBusy = false;
      remountReleaseIfActive();
    }
  };

  return { handlePromoteLive, handleStartDraft, handlePromoteDraft };
}
