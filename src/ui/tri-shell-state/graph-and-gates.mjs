// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-017
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// 切片依赖传递闭包、回退安全门禁、四维完备度校验、盲测统计、发布门禁与 API 回退封装。

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import {
  ALL_COMPLETENESS_DIMENSIONS,
  COMPLETENESS_DIMENSION_LABELS,
  NON_REMOVABLE_PIPELINE_NODES,
} from './schema-and-fidelity.mjs';

/**
 * 正向影响传递闭包（BFS）：计算源切片口径实质变化后全部直接与间接下游模块。
 */
export function computeForwardImpactClosure(slicesById, changedSliceIds) {
  const reverseAdj = new Map();
  for (const [sliceId, slice] of Object.entries(slicesById || {})) {
    for (const upstreamId of slice?.dependsOnSliceIds || []) {
      if (!reverseAdj.has(upstreamId)) reverseAdj.set(upstreamId, new Set());
      reverseAdj.get(upstreamId).add(sliceId);
    }
  }

  const seeds = new Set(Array.isArray(changedSliceIds) ? changedSliceIds : [changedSliceIds]);
  const visited = new Set(seeds);
  const queue = [...seeds].map(id => ({ sliceId: id, depth: 0 }));
  const impacted = [];

  while (queue.length > 0) {
    const { sliceId, depth } = queue.shift();
    for (const downstreamId of reverseAdj.get(sliceId) || []) {
      if (visited.has(downstreamId)) continue;
      visited.add(downstreamId);
      impacted.push({ sliceId: downstreamId, depth: depth + 1, viaSliceId: sliceId });
      queue.push({ sliceId: downstreamId, depth: depth + 1 });
    }
  }
  return impacted;
}

/**
 * 逆向先决传递闭包（BFS）：计算目标切片所需的全部直接与间接上游依赖。
 */
export function computeUpstreamClosure(slicesById, targetSliceId) {
  const visited = new Set([targetSliceId]);
  const queue = [targetSliceId];
  const upstreams = [];
  while (queue.length > 0) {
    const curId = queue.shift();
    for (const depId of slicesById?.[curId]?.dependsOnSliceIds || []) {
      if (visited.has(depId)) continue;
      visited.add(depId);
      upstreams.push(depId);
      queue.push(depId);
    }
  }
  return upstreams;
}

/**
 * 单模块回退兼容与增量导出守卫。
 */
export function evaluateRollbackSafety({
  slicesById,
  currentReleaseSlices = {},
  targetSliceId,
  targetContractVersion,
  targetRequiredUpstreamContracts = {},
  incrementalRecordCount = 0,
}) {
  const allDownstreams = computeForwardImpactClosure(slicesById, [targetSliceId]);
  const incompatibleDownstreams = [];
  const impactedDownstreams = [];
  const draftDownstreams = [];

  for (const item of allDownstreams) {
    const activeSlice = currentReleaseSlices?.[item.sliceId];
    const draftSlice = slicesById?.[item.sliceId];
    const verifiedId = activeSlice?.verifiedReleaseId ?? draftSlice?.verifiedReleaseId ?? null;
    if (verifiedId) {
      impactedDownstreams.push(item);
      const reqMap = (draftSlice?.requiredUpstreamContracts && Object.keys(draftSlice.requiredUpstreamContracts).length > 0)
        ? draftSlice.requiredUpstreamContracts
        : (activeSlice?.requiredUpstreamContracts ?? draftSlice?.requiredUpstreamContracts);
      const requiredVer = reqMap?.[targetSliceId];
      if (typeof requiredVer === 'number' && targetContractVersion < requiredVer) {
        incompatibleDownstreams.push({
          ...item,
          requiredContractVersion: requiredVer,
          targetContractVersion,
        });
      } else if (requiredVer && typeof requiredVer === 'object') {
        const minVerNum = typeof requiredVer.minContractVersion === 'number'
          ? requiredVer.minContractVersion
          : (requiredVer.compatibleWithV10 === false ? 2 : 1);
        if (targetContractVersion < minVerNum) {
          incompatibleDownstreams.push({
            ...item,
            requiredContractVersion: minVerNum,
            requiredFields: requiredVer.requiredFields || [],
            targetContractVersion,
          });
        }
      } else if (requiredVer === undefined && item.depth === 1) {
        const activeUpstreamVer = currentReleaseSlices?.[targetSliceId]?.contractVersion
          ?? slicesById?.[targetSliceId]?.contractVersion
          ?? 1;
        if (targetContractVersion < activeUpstreamVer) {
          incompatibleDownstreams.push({
            ...item,
            requiredContractVersion: activeUpstreamVer,
            targetContractVersion,
          });
        }
      }
    } else if (draftSlice?.draftDirty) {
      draftDownstreams.push(item);
    }
  }

  const incompatibleUpstreams = [];
  for (const [depId, minContractVersion] of Object.entries(targetRequiredUpstreamContracts || {})) {
    const activeUp = currentReleaseSlices?.[depId] ?? slicesById?.[depId];
    const currentUpVer = activeUp?.contractVersion ?? 0;
    const minNum = typeof minContractVersion === 'number' ? minContractVersion : 1;
    if (!activeUp?.verifiedReleaseId || currentUpVer < minNum) {
      incompatibleUpstreams.push({
        sliceId: depId,
        requiredContractVersion: minNum,
        currentContractVersion: activeUp?.verifiedReleaseId ? currentUpVer : null,
      });
    }
  }

  const requiresIncrementalExport = incrementalRecordCount > 0;
  return {
    canRollbackDirectly:
      incompatibleDownstreams.length === 0
      && incompatibleUpstreams.length === 0
      && !requiresIncrementalExport,
    blockedByDownstream: incompatibleDownstreams.length > 0,
    incompatibleDownstreams,
    impactedDownstreams,
    draftDownstreams,
    incompatibleUpstreams,
    requiresIncrementalExport,
    incrementalRecordCount,
  };
}

/**
 * 四维完备度硬锁与不可移除底线环节校验（缺失维度时必按实际命名列出）。
 */
export function validatePipelineAssembly(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  const enabledNodes = list.filter(n => n && n.enabled !== false);
  const disabledNonRemovable = list.filter(
    n => n && (n.removable === false || NON_REMOVABLE_PIPELINE_NODES.includes(n.id)) && n.enabled === false,
  );

  const coveredDimensions = new Set();
  for (const n of enabledNodes) {
    if (typeof n.dim === 'string' && n.dim) coveredDimensions.add(n.dim);
    if (Array.isArray(n.dimensions)) {
      for (const d of n.dimensions) coveredDimensions.add(d);
    }
  }

  const missingDimensions = ALL_COMPLETENESS_DIMENSIONS.filter(d => !coveredDimensions.has(d));
  const missingDimensionLabels = missingDimensions.map(d => COMPLETENESS_DIMENSION_LABELS[d] || d);

  const valid = disabledNonRemovable.length === 0 && missingDimensions.length === 0;
  let message = '';
  if (!valid) {
    const parts = [];
    if (disabledNonRemovable.length > 0) {
      parts.push(t('release.graph_locked_required_slices', { names: formatList(disabledNonRemovable.map(n => n.name || n.id)) }));
    }
    if (missingDimensionLabels.length > 0) {
      parts.push(t('release.graph_missing_dimensions', { dimensions: formatList(missingDimensionLabels) }));
    }
    message = t('common.lock_intercept_parts_join_forbid_save', { join: parts.join('；') });
  }

  return {
    valid,
    coveredDimensions: [...coveredDimensions],
    missingDimensions,
    missingDimensionLabels,
    disabledNonRemovable,
    message,
  };
}

/**
 * 动态分母计算人工定标盲测进度与版本防退步统计。
 */
export function getBlindEvalStats(blindEvalItems = [], baselineScore = null) {
  const items = Array.isArray(blindEvalItems) ? blindEvalItems : [];
  const total = items.length;
  const judgedCount = items.filter(i => i.humanExpectedVerdict === 'allow' || i.humanExpectedVerdict === 'block').length;
  const unjudgedCount = Math.max(0, total - judgedCount);
  const matchedCount = items.filter(
    i => (i.humanExpectedVerdict === 'allow' || i.humanExpectedVerdict === 'block')
      && i.lastActualVerdict === i.humanExpectedVerdict,
  ).length;
  const baselinePassed = baselineScore && Number.isFinite(baselineScore.passed)
    ? baselineScore.passed
    : items.filter(i => i.baselinePassed).length;
  const baselineTotal = baselineScore && Number.isFinite(baselineScore.total) && baselineScore.total > 0
    ? baselineScore.total
    : total;

  return {
    total,
    judgedCount,
    unjudgedCount,
    matchedCount,
    allJudged: total > 0 && unjudgedCount === 0,
    baselinePassed,
    baselineTotal,
  };
}

/**
 * 判定切片是否允许正式启用（存在下游未复测项或锁定消费态均阻断）。
 */
export function canPromoteSliceRelease(navState) {
  if (navState?.consumerLockMode === 'locked_consumer') {
    return { allowed: false, reason: t('common.department_readonly_lock_forbid_rerun_enable_new_version_rule') };
  }
  const pendingReverify = Object.values(navState?.wizardBySlice || {}).filter(s => s?.needsReverify);
  if (pendingReverify.length > 0) {
    return {
      allowed: false,
      reason: t('release.graph_pending_reverify_block', { count: pendingReverify.length, names: formatList(pendingReverify.map(s => s.displayName)) }),
      pendingSlices: pendingReverify.map(s => s.sliceId),
    };
  }
  return { allowed: true, reason: null, pendingSlices: [] };
}

/**
 * 安全调用 Studio v1.0.0 后端 API；仅在路由未挂载(404/405/501)或离线不可达时回退本地处理，
 * 遇到真实业务校验/越权拦截(400/403/409)时严格透传失败。
 */
export async function callV1ApiWithFallback(fetchFn, url, options = {}, fallbackFn = null) {
  try {
    const res = await fetchFn(url, options);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if ((res.status === 404 || res.status === 405 || res.status === 501) && typeof fallbackFn === 'function') {
      return { fromFallback: true, data: await fallbackFn() };
    }
    if (!res.ok || data?.ok === false) {
      const fallbackPayload = { ...(data && typeof data === 'object' ? data : {}), params: { ...((data && typeof data === 'object' && (data.i18nParams || data.params)) || {}), status: res.status } };
      const err = new Error(resolveServerMessage(fallbackPayload, 'common.request_failed_res_status'));
      err.statusCode = res.status;
      err.code = data?.code || data?.errorCode || null;
      err.payload = data;
      throw err;
    }
    return { fromFallback: false, data };
  } catch (err) {
    if (err && typeof err.statusCode === 'number') throw err;
    if (typeof fallbackFn === 'function') {
      return { fromFallback: true, data: await fallbackFn(err) };
    }
    throw err;
  }
}
