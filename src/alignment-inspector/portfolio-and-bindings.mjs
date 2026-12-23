// @feature STU005
// 高阶需求拆分承接（portfolio-allocations）、下游回指（upstream-bindings）及单仓综合体检汇总。

import { basename } from 'node:path';
import { cleanInlinePlain, sanitizePublicText } from '../markdown-render.mjs';
import {
  computeFoundationBaseline,
  evaluateRepoFoundationAlignment,
  readRepoTrackedDependencies,
  resolveRepoTier,
} from './foundation.mjs';
import {
  inspectDownstreamLockFreshness,
  inspectInternalCodeLocks,
} from './locks-and-receipts.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';
import {
  inferCodeFromUid,
  inferTypeLabelFromUid,
  readJsonContainedSafe,
  resolveEntityBriefContained,
  resolveRelativeRepo,
  sha256FilePrefixed,
} from './shared.mjs';

const SATISFACTION_META = Object.freeze({
  verified_satisfied: { code: 'verified_satisfied', label: '✅ 已验证满足', tone: 'emerald' },
  traceability_locked: { code: 'traceability_locked', label: '🔗 追溯双锁齐备', tone: 'indigo' },
  partially_allocated: { code: 'partially_allocated', label: '🔵 部分覆盖', tone: 'indigo' },
  allocated_in_progress: { code: 'allocated_in_progress', label: '⏳ 已派单推进中', tone: 'amber' },
  not_applicable: { code: 'not_applicable', label: '⚪ 按处置不计满足', tone: 'zinc' },
  unallocated: { code: 'unallocated', label: '🔴 漏拆未派单', tone: 'rose' },
});

const DISPOSITION_LABELS = Object.freeze({
  allocated: '已拆派推进',
  deferred: '已暂缓',
  merged: '已合并',
  abandoned: '已废弃',
});

const PORTFOLIO_RING_SHORT = Object.freeze({
  core: { ring: 'core', label: '内环核心', tone: 'indigo' },
  method: { ring: 'method', label: '可插拔方法', tone: 'emerald' },
  consumer: { ring: 'consumer', label: '下游消费样本', tone: 'zinc' },
  retired: { ring: 'retired', label: '已退役归并', tone: 'amber' },
  'external-tool': { ring: 'external-tool', label: '外部工具依赖', tone: 'purple' },
});

async function loadPortfolioRingByRepoName(repoReal) {
  const wsDoc = await readJsonContainedSafe(repoReal, '.studio-workspace.json');
  const col = Array.isArray(wsDoc?.collections)
    ? wsDoc.collections.find(c => c && c.kind === 'lifecycle-collaboration-model')
    : null;
  const regRel = typeof col?.registryJson === 'string' && col.registryJson.trim()
    ? col.registryJson.trim()
    : 'artifacts/requirements-data/lifecycle-ecosystem.registry.json';
  const reg = await readJsonContainedSafe(repoReal, regRel);
  if (!reg || !Array.isArray(reg.repositories)) return {};
  const map = {};
  for (const r of reg.repositories) {
    if (!r || typeof r !== 'object') continue;
    const badge = PORTFOLIO_RING_SHORT[r.ring] || null;
    if (!badge) continue;
    for (const k of [r.id, r.name, r.publicName, typeof r.repoRef === 'string' && r.repoRef !== '.' ? basename(r.repoRef) : null]) {
      if (k && !['__proto__', 'constructor', 'prototype'].includes(k)) map[k] = badge;
    }
  }
  return map;
}

async function inspectPortfolioAllocationsCore(repoReal, catalog) {
  const doc = await readJsonContainedSafe(repoReal, 'artifacts/portfolio-allocations.json');
  if (!doc) return { present: false, portfolioId: null, title: null, items: [], summary: null, ringByRepoName: {} };
  const ringByRepoName = await loadPortfolioRingByRepoName(repoReal);

  const rawItems = Array.isArray(doc.items) ? doc.items : [];
  const briefCache = new Map();
  const items = [];
  const summary = {
    total: rawItems.length,
    verifiedSatisfied: 0,
    traceabilityLocked: 0,
    partiallyAllocated: 0,
    allocatedInProgress: 0,
    notApplicable: 0,
    unallocated: 0,
    driftCount: 0,
    missingCount: 0,
  };

  for (const raw of rawItems) {
    const disposition = String(raw?.disposition || 'allocated');
    const remainingScope = Array.isArray(raw?.remainingScope) ? raw.remainingScope.map(String) : [];
    const allocsRaw = Array.isArray(raw?.allocations) ? raw.allocations : [];
    const srcBrief = await resolveEntityBriefContained(
      repoReal,
      raw?.sourcePath,
      { uid: raw?.sourceUid, fallbackTitle: raw?.title || raw?.sourceUid, defaultTypeLabel: '高阶规划项' },
      briefCache,
    );
    const currentSourceDigest = raw?.sourcePath ? await sha256FilePrefixed(repoReal, raw.sourcePath) : null;
    const itemIssues = [];

    if (!currentSourceDigest) {
      itemIssues.push({ code: 'SOURCE_ARTIFACT_MISSING', message: `高阶源文件缺失：${raw?.sourcePath || ''}` });
    } else if (raw?.sourceDigest && currentSourceDigest !== raw.sourceDigest) {
      itemIssues.push({ code: 'UPSTREAM_DESIGN_CHANGED', message: '高阶需求原文已修订，待同步下游详细设计' });
    }

    const allocations = [];
    for (const a of allocsRaw) {
      const targetMeta = await resolveRelativeRepo(repoReal, a?.targetRepo, catalog);
      const allocIssues = [];
      let currentTargetDigest = null;
      let reciprocalBinding = null;
      let lockCheck = { fresh: false, hasCodeLocks: false, mode: 'missing' };
      const targetBrief = targetMeta
        ? await resolveEntityBriefContained(
          targetMeta.realPath,
          a?.targetPath,
          { uid: a?.targetUid, fallbackTitle: a?.targetTitle || a?.targetUid, defaultTypeLabel: '详设制品' },
          briefCache,
        )
        : {
          title: sanitizePublicText(a?.targetTitle || inferCodeFromUid(a?.targetUid, a?.targetPath) || '未定位详设'),
          summary: `目标仓库尚未注册或无法解析（${a?.targetRepo || '未知路径'}）。`,
          code: inferCodeFromUid(a?.targetUid, a?.targetPath),
          typeLabel: inferTypeLabelFromUid(a?.targetUid, '详设制品'),
          path: a?.targetPath || '',
        };

      if (!targetMeta) {
        allocIssues.push({ code: 'TARGET_MISSING', message: `未找到下游承接仓库：${a?.targetRepo || ''}` });
      } else {
        currentTargetDigest = a?.targetPath ? await sha256FilePrefixed(targetMeta.realPath, a.targetPath) : null;
        if (!currentTargetDigest) {
          allocIssues.push({ code: 'TARGET_MISSING', message: `下游制品文件缺失：${a?.targetPath || ''}` });
        } else if (a?.targetDigest && currentTargetDigest !== a.targetDigest) {
          allocIssues.push({ code: 'DOWNSTREAM_DESIGN_EVOLVED', message: '下游详设已演进，待回写更新高阶规划清单' });
        }

        if (a?.readonlyTarget === true) {
          lockCheck = await inspectDownstreamLockFreshness(targetMeta.realPath, a?.verifiedReceiptPath || null);
        } else {
          const upDoc = await readJsonContainedSafe(targetMeta.realPath, 'artifacts/upstream-bindings.json');
          const bindings = Array.isArray(upDoc?.bindings) ? upDoc.bindings : [];
          reciprocalBinding = bindings.find(b =>
            (b?.localUid === a?.targetUid && b?.upstreamUid === raw?.sourceUid)
            || (b?.localPath === a?.targetPath && b?.upstreamPath === raw?.sourcePath),
          ) || null;
          if (!reciprocalBinding) {
            allocIssues.push({ code: 'UNRECIPROCATED_ALLOCATION', message: '下游仓库缺少对应 upstream-bindings.json 回指声明' });
          } else {
            if (currentSourceDigest && reciprocalBinding.upstreamDigest && currentSourceDigest !== reciprocalBinding.upstreamDigest) {
              allocIssues.push({ code: 'UPSTREAM_DESIGN_CHANGED', message: '高阶原文已变更，下游 upstream-bindings 尚未同步' });
            }
            if (currentTargetDigest && reciprocalBinding.localDigest && currentTargetDigest !== reciprocalBinding.localDigest) {
              allocIssues.push({ code: 'DOWNSTREAM_DESIGN_EVOLVED', message: '下游详设已变更，本地回指摘要尚未更新' });
            }
          }
          lockCheck = await inspectDownstreamLockFreshness(targetMeta.realPath, a?.verifiedReceiptPath || null);
        }
      }

      for (const iss of allocIssues) {
        if (!itemIssues.some(x => x.code === iss.code && x.message === iss.message)) itemIssues.push(iss);
      }

      const resolvedTargetName = targetMeta?.name || String(a?.targetRepo || '').split('/').pop();
      allocations.push({
        targetRepo: a?.targetRepo || '',
        targetRepoId: targetMeta?.repoId || null,
        targetRepoName: resolvedTargetName,
        ringBadge: ringByRepoName[resolvedTargetName] || null,
        targetUid: a?.targetUid || '',
        targetPath: a?.targetPath || '',
        targetTitle: targetBrief.title,
        targetSummary: targetBrief.summary,
        targetCode: targetBrief.code,
        targetTypeLabel: targetBrief.typeLabel,
        coverageRole: a?.coverageRole || 'primary',
        readonlyTarget: Boolean(a?.readonlyTarget),
        verifiedReceiptPath: a?.verifiedReceiptPath || null,
        targetExists: Boolean(currentTargetDigest),
        reciprocalFound: Boolean(reciprocalBinding) || Boolean(a?.readonlyTarget),
        codeLocksFresh: lockCheck.fresh && lockCheck.hasCodeLocks,
        executionVerified: Boolean(lockCheck.executionVerified || a?.upstreamStatus === 'verified_satisfied' || a?.satisfaction === 'verified_satisfied'),
        receiptPath: lockCheck.receiptPath || a?.verifiedReceiptPath || null,
        lockMode: lockCheck.mode,
        issues: allocIssues,
      });
    }

    let computedSatisfaction = 'allocated_in_progress';
    if (disposition !== 'allocated') {
      computedSatisfaction = 'not_applicable';
      summary.notApplicable += 1;
    } else if (allocations.length === 0) {
      computedSatisfaction = 'unallocated';
      summary.unallocated += 1;
      itemIssues.push({ code: 'UNALLOCATED_ACTIVE_DEMAND', message: '有效高阶需求尚未拆派给任何子项目' });
    } else if (remainingScope.length > 0) {
      computedSatisfaction = 'partially_allocated';
      summary.partiallyAllocated += 1;
    } else {
      const allTargetsLocked = allocations.every(al => al.targetExists && al.reciprocalFound && al.codeLocksFresh);
      const upstreamSaysVerified = raw?.upstreamStatus === 'verified_satisfied'
        || raw?.satisfaction === 'verified_satisfied'
        || raw?.upstreamEngineStatus === 'verified_satisfied';
      const allTargetsExecutionVerified = allTargetsLocked && (upstreamSaysVerified || allocations.every(al => al.executionVerified));
      const noBlockingDrift = !itemIssues.some(iss =>
        ['SOURCE_ARTIFACT_MISSING', 'TARGET_MISSING', 'UPSTREAM_DESIGN_CHANGED', 'DOWNSTREAM_DESIGN_EVOLVED', 'UNRECIPROCATED_ALLOCATION'].includes(iss.code),
      );
      if (allTargetsExecutionVerified && noBlockingDrift) {
        computedSatisfaction = 'verified_satisfied';
        summary.verifiedSatisfied += 1;
      } else if (allTargetsLocked && noBlockingDrift) {
        computedSatisfaction = 'traceability_locked';
        summary.traceabilityLocked += 1;
      } else {
        computedSatisfaction = 'allocated_in_progress';
        summary.allocatedInProgress += 1;
      }
    }

    const issueCodes = new Set(itemIssues.map(i => i.code));
    let health = { code: 'SYNCED', label: '🟢 双向一致', tone: 'emerald' };
    if (issueCodes.has('UNALLOCATED_ACTIVE_DEMAND') || issueCodes.has('SOURCE_ARTIFACT_MISSING') || issueCodes.has('TARGET_MISSING')) {
      health = { code: 'MISSING_OR_UNALLOCATED', label: '🔴 漏拆或目标缺失', tone: 'rose' };
      summary.missingCount += 1;
    } else if (issueCodes.has('UNRECIPROCATED_ALLOCATION')) {
      health = { code: 'UNRECIPROCATED_ALLOCATION', label: '🔴 单边未互认', tone: 'rose' };
      summary.driftCount += 1;
    } else if (issueCodes.has('UPSTREAM_DESIGN_CHANGED')) {
      health = { code: 'UPSTREAM_DESIGN_CHANGED', label: '🟠 高阶已变待同步详设', tone: 'amber' };
      summary.driftCount += 1;
    } else if (issueCodes.has('DOWNSTREAM_DESIGN_EVOLVED')) {
      health = { code: 'DOWNSTREAM_DESIGN_EVOLVED', label: '🟠 详设已演进待回写高阶', tone: 'amber' };
      summary.driftCount += 1;
    } else if (disposition !== 'allocated') {
      health = { code: 'DISPOSED', label: '⚪ 按处置结案', tone: 'zinc' };
    } else if (computedSatisfaction === 'traceability_locked') {
      health = { code: 'TRACEABILITY_LOCKED', label: '🔗 双锁齐备 — 待实测收据', tone: 'indigo' };
    } else if (computedSatisfaction !== 'verified_satisfied') {
      health = { code: 'IN_PROGRESS', label: '🔵 摘要对齐 — 实施验证中', tone: 'indigo' };
    }

    const itemDisplayTitle = raw?.title && raw.title !== raw?.sourceUid
      ? cleanInlinePlain(raw.title)
      : srcBrief.title;
    items.push({
      sourceUid: raw?.sourceUid || '',
      sourcePath: raw?.sourcePath || '',
      sourceCode: srcBrief.code,
      sourceTypeLabel: srcBrief.typeLabel,
      title: sanitizePublicText(itemDisplayTitle || srcBrief.title),
      sourceSummary: srcBrief.summary,
      disposition,
      dispositionLabel: DISPOSITION_LABELS[disposition] || disposition,
      dispositionNote: raw?.dispositionNote || '',
      mergedInto: raw?.mergedInto || null,
      remainingScope,
      allocations,
      computedSatisfaction,
      satisfactionMeta: SATISFACTION_META[computedSatisfaction] || SATISFACTION_META.allocated_in_progress,
      health,
      issues: itemIssues,
    });
  }

  return {
    present: true,
    portfolioId: doc.portfolioId || null,
    title: doc.title || '高阶需求拆分与承接总表',
    items,
    summary,
    ringByRepoName,
  };
}

async function inspectUpstreamBindingsCore(repoReal, catalog) {
  const doc = await readJsonContainedSafe(repoReal, 'artifacts/upstream-bindings.json');
  if (!doc) return { present: false, upstreamPortfolio: null, upstreamRepoId: null, upstreamRepoName: null, bindings: [], driftCount: 0 };

  const upstreamMeta = await resolveRelativeRepo(repoReal, doc.upstreamPortfolio, catalog);
  const upstreamPortfolioDoc = upstreamMeta
    ? await readJsonContainedSafe(upstreamMeta.realPath, 'artifacts/portfolio-allocations.json')
    : null;
  const upItems = Array.isArray(upstreamPortfolioDoc?.items) ? upstreamPortfolioDoc.items : [];

  const bindings = [];
  const briefCache = new Map();
  let driftCount = 0;

  for (const b of Array.isArray(doc.bindings) ? doc.bindings : []) {
    const localBrief = await resolveEntityBriefContained(
      repoReal,
      b?.localPath,
      { uid: b?.localUid, fallbackTitle: b?.localTitle || b?.localUid, defaultTypeLabel: '本仓详设' },
      briefCache,
    );
    const upBrief = upstreamMeta
      ? await resolveEntityBriefContained(
        upstreamMeta.realPath,
        b?.upstreamPath,
        { uid: b?.upstreamUid, fallbackTitle: b?.upstreamTitle || b?.upstreamUid, defaultTypeLabel: '上游高阶' },
        briefCache,
      )
      : {
        title: sanitizePublicText(b?.upstreamTitle || inferCodeFromUid(b?.upstreamUid, b?.upstreamPath) || '上游高阶条目'),
        summary: `来源自高阶规划仓 ${String(doc.upstreamPortfolio || '').split('/').pop() || ''} 的承接需求条目。`,
        code: inferCodeFromUid(b?.upstreamUid, b?.upstreamPath),
        typeLabel: inferTypeLabelFromUid(b?.upstreamUid, '上游高阶'),
        path: b?.upstreamPath || '',
      };
    const curLocalDigest = b?.localPath ? await sha256FilePrefixed(repoReal, b.localPath) : null;
    const curUpstreamDigest = (upstreamMeta && b?.upstreamPath)
      ? await sha256FilePrefixed(upstreamMeta.realPath, b.upstreamPath)
      : null;

    const matchedUpItem = upItems.find(it => it?.sourceUid === b?.upstreamUid || it?.sourcePath === b?.upstreamPath) || null;
    const matchedAlloc = matchedUpItem
      ? (matchedUpItem.allocations ?? []).find(al => al?.targetUid === b?.localUid || al?.targetPath === b?.localPath) || null
      : null;

    const issues = [];
    if (!curLocalDigest) issues.push({ code: 'TARGET_MISSING', message: `本地制品缺失：${b?.localPath || ''}` });
    if (!upstreamMeta || !curUpstreamDigest) issues.push({ code: 'TARGET_MISSING', message: `上游高阶文件缺失：${b?.upstreamPath || ''}` });
    if (upstreamPortfolioDoc && !matchedAlloc) {
      issues.push({ code: 'UNRECIPROCATED_ALLOCATION', message: '上游高阶清单未登记对本条目的承接分配' });
    }
    if (curUpstreamDigest && ((b?.upstreamDigest && curUpstreamDigest !== b.upstreamDigest)
      || (matchedUpItem?.sourceDigest && curUpstreamDigest !== matchedUpItem.sourceDigest))) {
      issues.push({ code: 'UPSTREAM_DESIGN_CHANGED', message: '上游高阶需求已修订，本详设需同步对齐' });
    }
    if (curLocalDigest && ((b?.localDigest && curLocalDigest !== b.localDigest)
      || (matchedAlloc?.targetDigest && curLocalDigest !== matchedAlloc.targetDigest))) {
      issues.push({ code: 'DOWNSTREAM_DESIGN_EVOLVED', message: '本详设已演进，需反向回写上游高阶清单' });
    }

    const codes = new Set(issues.map(i => i.code));
    let health = { code: 'SYNCED', label: '🟢 与高阶双向一致', tone: 'emerald' };
    if (codes.has('TARGET_MISSING') || codes.has('UNRECIPROCATED_ALLOCATION')) {
      health = { code: 'UNRECIPROCATED_ALLOCATION', label: '🔴 来源缺失或未互认', tone: 'rose' };
      driftCount += 1;
    } else if (codes.has('UPSTREAM_DESIGN_CHANGED')) {
      health = { code: 'UPSTREAM_DESIGN_CHANGED', label: '🟠 高阶已变待同步详设', tone: 'amber' };
      driftCount += 1;
    } else if (codes.has('DOWNSTREAM_DESIGN_EVOLVED')) {
      health = { code: 'DOWNSTREAM_DESIGN_EVOLVED', label: '🟠 详设已演进待回写高阶', tone: 'amber' };
      driftCount += 1;
    }

    bindings.push({
      localUid: b?.localUid || '',
      localPath: b?.localPath || '',
      localCode: localBrief.code,
      localTitle: localBrief.title,
      localSummary: localBrief.summary,
      localTypeLabel: localBrief.typeLabel,
      upstreamUid: b?.upstreamUid || '',
      upstreamPath: b?.upstreamPath || '',
      upstreamCode: upBrief.code,
      upstreamTitle: cleanInlinePlain(matchedUpItem?.title || upBrief.title || b?.upstreamUid || ''),
      upstreamSummary: upBrief.summary,
      upstreamTypeLabel: upBrief.typeLabel,
      upstreamRepoId: upstreamMeta?.repoId || null,
      upstreamRepoName: upstreamMeta?.name || String(doc.upstreamPortfolio || '').split('/').pop(),
      health,
      issues,
    });
  }

  return {
    present: true,
    upstreamPortfolio: doc.upstreamPortfolio || null,
    upstreamRepoId: upstreamMeta?.repoId || null,
    upstreamRepoName: upstreamMeta?.name || String(doc.upstreamPortfolio || '').split('/').pop(),
    bindings,
    driftCount,
  };
}

async function inspectRepoAlignmentCore(record, catalog) {
  const [portfolio, upstreamBindings, internalCodeLocks] = await Promise.all([
    inspectPortfolioAllocations(record.realPath, catalog),
    inspectUpstreamBindings(record.realPath, catalog),
    inspectInternalCodeLocks(record.realPath),
  ]);

  const role = portfolio.present ? 'portfolio' : (upstreamBindings.present ? 'subproject' : 'standalone');
  let foundationAlignment = record.foundationAlignment || null;
  if (!foundationAlignment) {
    const declaredDeps = await readRepoTrackedDependencies(record.realPath);
    const tierInfo = record.repoTier
      ? { repoTier: record.repoTier, repoTierLabel: record.repoTierLabel, source: record.repoTierSource || 'catalog' }
      : await resolveRepoTier(record.realPath, {
        repoId: record.id,
        repoName: record.name,
        packageName: record.packageName,
        group: record.group,
        repoRole: record.repoRole || role,
      });
    const baseline = catalog?.foundationBaseline || await computeFoundationBaseline([declaredDeps]);
    foundationAlignment = evaluateRepoFoundationAlignment({
      repoTier: tierInfo.repoTier,
      repoTierLabel: tierInfo.repoTierLabel,
      repoTierSource: tierInfo.source,
      declaredDeps,
      baseline,
    });
  }

  const totalAlerts = (portfolio.summary?.driftCount ?? 0)
    + (portfolio.summary?.missingCount ?? 0)
    + (portfolio.summary?.unallocated ?? 0)
    + (upstreamBindings.driftCount ?? 0)
    + (internalCodeLocks.unclaimedEntries?.length ?? 0)
    + (internalCodeLocks.drifts?.length ?? 0)
    + (internalCodeLocks.missingRequiredCodeLocks ? 1 : 0);

  return {
    ok: true,
    repoId: record.id,
    repoName: record.name,
    role,
    repoTier: foundationAlignment.repoTier,
    repoTierLabel: foundationAlignment.repoTierLabel,
    repoTierSource: foundationAlignment.repoTierSource,
    foundationAlignment,
    totalAlerts,
    portfolio,
    upstreamBindings,
    internalCodeLocks,
  };
}

function resolveA2Locale(localeOrOptions) {
  if (localeOrOptions && typeof localeOrOptions === 'object') return localeOrOptions.locale ?? null;
  return localeOrOptions ?? null;
}

export async function inspectPortfolioAllocations(repoReal, catalog, localeOrOptions = null) {
  return projectA2Value(await inspectPortfolioAllocationsCore(repoReal, catalog), resolveA2Locale(localeOrOptions));
}

export async function inspectUpstreamBindings(repoReal, catalog, localeOrOptions = null) {
  return projectA2Value(await inspectUpstreamBindingsCore(repoReal, catalog), resolveA2Locale(localeOrOptions));
}

export async function inspectRepoAlignment(record, catalog, localeOrOptions = null) {
  return projectA2Value(await inspectRepoAlignmentCore(record, catalog), resolveA2Locale(localeOrOptions));
}
