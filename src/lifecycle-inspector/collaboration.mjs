// @feature STU004
// @feature STU005
// @feature STU007
// 全周期协同集合发现、摘要加载与主探针编排入口

import { lstat, realpath } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { inspectPortfolioAllocations } from '../alignment-inspector.mjs';
import { checkRepoOwnsLifecycleMatrix, loadStudioWorkspaceConfig } from '../ecosystem.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { probeBootstrapRolloutMatrix } from '../rollout-matrix-inspector.mjs';
import { probeAuditReleaseCycle, probeHubActual } from './ecosystem-probes.mjs';
import {
  evaluateArchitecturalRisks,
  evaluateCapabilityCatalog,
  evaluateRoadmapMilestones,
} from './evaluators.mjs';
import {
  probeDocSite,
  probeFoundationTrack,
  probeGitStatusAndTags,
  probeLocksAndReceipt,
  probeSourceVersion,
} from './repo-probes.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';
import {
  DEFAULT_LIFECYCLE_MODEL_REL,
  DEFAULT_LIFECYCLE_REGISTRY_REL,
  RING_SHORT_META,
  buildLifecycleRingMap,
  existsContainedFile,
  readJsonContainedSafe,
} from './shared.mjs';

async function checkRepoOwnsLifecycleCollection(targetRepoReal) {
  return checkRepoOwnsLifecycleMatrix(targetRepoReal);
}

async function discoverLifecycleCollectionCore(workspaceRoot, catalog = null, requestedRepoId = null) {
  const candidateRecords = [];
  const seenPaths = new Set();
  const pushCandidate = async (realPath, repoId = null, repoName = null) => {
    if (!realPath || seenPaths.has(realPath)) return;
    seenPaths.add(realPath);
    candidateRecords.push({ realPath, repoId, repoName: repoName || basename(realPath) });
  };

  let targetRec = null;
  if (requestedRepoId && catalog?.byId?.has(requestedRepoId)) {
    targetRec = catalog.byId.get(requestedRepoId);
    await pushCandidate(targetRec.realPath, targetRec.id, targetRec.name);
  }

  let rootReal = null;
  try {
    rootReal = await realpath(resolve(workspaceRoot));
    const matchedInCat = catalog?.byId ? [...catalog.byId.values()].find(r => r.realPath === rootReal) : null;
    await pushCandidate(rootReal, matchedInCat?.id || null, matchedInCat?.name || basename(rootReal));
  } catch {}

  const ownedByCurrentRepo = await checkRepoOwnsLifecycleCollection(targetRec?.realPath || rootReal);

  if (catalog?.byId) {
    const allRecs = [...catalog.byId.values()];
    for (const r of allRecs.filter(x => x.isPrimary)) await pushCandidate(r.realPath, r.id, r.name);
    for (const r of allRecs.filter(x => x.repoRole === 'portfolio')) await pushCandidate(r.realPath, r.id, r.name);
    for (const r of allRecs) await pushCandidate(r.realPath, r.id, r.name);
  }

  for (const cand of candidateRecords) {
    const wsCfg = await loadStudioWorkspaceConfig(cand.realPath).catch(() => ({ collections: [] }));
    const col = (wsCfg.collections || []).find(c => c && c.kind === 'lifecycle-collaboration-model') || null;
    const registryRel = (typeof col?.registryJson === 'string' && col.registryJson.trim())
      ? col.registryJson.trim()
      : DEFAULT_LIFECYCLE_REGISTRY_REL;
    if (await existsContainedFile(cand.realPath, registryRel)) {
      const modelRel = (typeof col?.modelJson === 'string' && col.modelJson.trim())
        ? col.modelJson.trim()
        : DEFAULT_LIFECYCLE_MODEL_REL;
      const archDocRel = (typeof col?.architectureDoc === 'string' && col.architectureDoc.trim())
        ? col.architectureDoc.trim()
        : 'artifacts/design/lifecycle-collaboration-architecture.md';
      const roadmapSpecRel = (typeof col?.roadmapSpec === 'string' && col.roadmapSpec.trim())
        ? col.roadmapSpec.trim()
        : 'artifacts/specs/SPEC-LC-migration-roadmap.md';
      return {
        found: true,
        ownedByCurrentRepo,
        hostRepoReal: cand.realPath,
        hostRepoId: cand.repoId,
        hostRepoName: cand.repoName,
        sourceMode: col ? '.studio-workspace.json#collections[lifecycle-collaboration-model]' : 'fallback:lifecycle-ecosystem.registry.json',
        collectionId: col?.id || 'lifecycle-collaboration',
        registryRel,
        modelRel: (await existsContainedFile(cand.realPath, modelRel)) ? modelRel : null,
        architectureDocRel: (await existsContainedFile(cand.realPath, archDocRel)) ? archDocRel : null,
        roadmapSpecRel: (await existsContainedFile(cand.realPath, roadmapSpecRel)) ? roadmapSpecRel : null,
      };
    }
  }

  return { found: false, ownedByCurrentRepo: false };
}

async function loadLifecycleSummaryCore({ root = '.', catalog = null, repoId = null } = {}) {
  const disc = await discoverLifecycleCollection(root, catalog, repoId);
  if (!disc.found) {
    return { available: false, ownedByCurrentRepo: false, ringByRepoName: {} };
  }
  const registry = await readJsonContainedSafe(disc.hostRepoReal, disc.registryRel);
  if (!registry || !Array.isArray(registry.phases) || !Array.isArray(registry.repositories)) {
    return { available: false, ownedByCurrentRepo: false, ringByRepoName: {} };
  }
  const { ringByRepoName } = buildLifecycleRingMap(registry);
  return {
    available: true,
    ownedByCurrentRepo: Boolean(disc.ownedByCurrentRepo),
    hostRepoId: disc.hostRepoId,
    hostRepoName: disc.hostRepoName,
    sourceMode: disc.sourceMode,
    subject: registry.subject || null,
    terminologyPolicy: registry.terminologyPolicy || null,
    ringByRepoName,
  };
}

async function resolveRepoTarget(hostRepoReal, repoEntry, catalog) {
  const rawRef = repoEntry?.repoRef;
  if (rawRef === null || rawRef === undefined || String(rawRef).trim() === '') {
    return { existsOnDisk: false, realPath: null, studioRepoId: null, resolveSource: 'repoRef=null（非本地托管仓库）' };
  }
  const refStr = String(rawRef).trim();
  if (refStr.includes('\0')) {
    return { existsOnDisk: false, realPath: null, studioRepoId: null, resolveSource: '非法路径字符' };
  }
  const candidateAbs = resolve(hostRepoReal, refStr);
  let real;
  try {
    const st = await lstat(candidateAbs);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { existsOnDisk: false, realPath: null, studioRepoId: null, resolveSource: `未检出本地目录 (${refStr})` };
    }
    real = await realpath(candidateAbs);
  } catch {
    return { existsOnDisk: false, realPath: null, studioRepoId: null, resolveSource: `未检出本地目录 (${refStr})` };
  }

  let studioRepoId = null;
  if (catalog?.byId) {
    for (const rec of catalog.byId.values()) {
      if (rec.realPath === real || rec.name === repoEntry.name || rec.packageName === repoEntry.publicName) {
        studioRepoId = rec.id;
        if (rec.realPath === real) break;
      }
    }
  }
  return {
    existsOnDisk: true,
    realPath: real,
    studioRepoId,
    resolveSource: refStr === '.' ? '当前高阶工作区根目录' : `相对路径解析 (${sanitizePublicText(refStr)})`,
  };
}

async function inspectLifecycleCollaborationCore({ root = '.', catalog = null, repoId = null } = {}) {
  const disc = await discoverLifecycleCollection(root, catalog, repoId);
  if (!disc.found) {
    return {
      ok: true,
      available: false,
      ownedByCurrentRepo: false,
      reason: 'registry_not_found',
      ringByRepoName: {},
    };
  }

  const [registry, modelDoc, portfolioAlloc] = await Promise.all([
    readJsonContainedSafe(disc.hostRepoReal, disc.registryRel),
    disc.modelRel ? readJsonContainedSafe(disc.hostRepoReal, disc.modelRel) : Promise.resolve(null),
    inspectPortfolioAllocations(disc.hostRepoReal, catalog),
  ]);

  if (!registry || !Array.isArray(registry.phases) || !Array.isArray(registry.repositories)) {
    return {
      ok: true,
      available: false,
      ownedByCurrentRepo: false,
      reason: 'invalid_registry_payload',
      ringByRepoName: {},
    };
  }

  const { ringDefs, ringByRepoName } = buildLifecycleRingMap(registry);
  const rawRepos = registry.repositories;
  const resolvedTargets = await Promise.all(rawRepos.map(r => resolveRepoTarget(disc.hostRepoReal, r, catalog)));

  const hubIdx = rawRepos.findIndex(r => r.publicName === 'skill-family-hub');
  const auditIdx = rawRepos.findIndex(r => r.publicName === 'skill-family-audit');
  const hubRepoReal = hubIdx >= 0 ? resolvedTargets[hubIdx]?.realPath : null;
  const auditRepoReal = auditIdx >= 0 ? resolvedTargets[auditIdx]?.realPath : null;

  const [hubActual, auditCycle] = await Promise.all([
    probeHubActual(hubRepoReal, rawRepos),
    probeAuditReleaseCycle(auditRepoReal),
  ]);

  const probedRepos = await Promise.all(rawRepos.map(async (repoEntry, idx) => {
    const target = resolvedTargets[idx];
    const ringMeta = ringDefs[repoEntry.ring] || RING_SHORT_META.consumer;
    const hubMatches = [
      ...(hubActual.byPublicName[repoEntry.publicName] || []),
      ...(repoEntry.name !== repoEntry.publicName ? (hubActual.byPublicName[repoEntry.name] || []) : []),
    ];
    const uniqueHub = [...new Map(hubMatches.map(m => [m.capabilityId, m])).values()];

    if (!target.existsOnDisk || !target.realPath) {
      return {
        ...repoEntry,
        ringBadge: { ring: ringMeta.ring, label: ringMeta.label, tone: ringMeta.badgeTone, enterSwimlane: ringMeta.enterSwimlane },
        studioRepoId: null,
        live: {
          existsOnDisk: false,
          realPath: null,
          resolveSource: target.resolveSource,
          sourceVersion: { version: null, probeSource: target.resolveSource },
          git: { isGitRepo: false, latestGitTag: null, aheadCommits: null, worktreeClean: null, tagProbeSource: target.resolveSource, cleanProbeSource: target.resolveSource },
          foundation: { foundationTrackActual: 'not-applicable', foundationPinDetail: '非本地仓库', alignedWithExpected: true, hasLegacy022: false, probeSource: target.resolveSource },
          locksAndReceipt: { lockPresent: false, receiptPassed: false, badgeLabel: '⚪ 非在盘仓库', badgeTone: 'zinc', probeSource: target.resolveSource },
          docSite: { mode: 'not_applicable', isIndependentSite: false, pagesUrl: null, label: '不适用', probeSource: target.resolveSource },
          hubEntries: uniqueHub,
          hubProbeSource: hubActual.probeSource,
        },
      };
    }

    // 严格只针对 core + method 在盘仓跑子进程 git 探针以加速响应，consumer/retired 仓库若需要也安全支持只读探测
    const runFullProbes = repoEntry.ring === 'core' || repoEntry.ring === 'method' || repoEntry.ring === 'retired';
    const [sourceVersion, gitInfo, foundation, locksAndReceipt, docSite] = await Promise.all([
      probeSourceVersion(target.realPath, repoEntry.publicName),
      runFullProbes
        ? probeGitStatusAndTags(target.realPath)
        : Promise.resolve({ isGitRepo: true, latestGitTag: null, aheadCommits: null, worktreeClean: null, tagProbeSource: '下游消费样本豁免深扫', cleanProbeSource: '下游消费样本豁免深扫' }),
      probeFoundationTrack(target.realPath, repoEntry),
      runFullProbes
        ? probeLocksAndReceipt(target.realPath)
        : Promise.resolve({ lockPresent: false, receiptPassed: false, badgeLabel: '下游消费样本', badgeTone: 'zinc', probeSource: '不纳入元平台核心门禁' }),
      probeDocSite(target.realPath, repoEntry.expectedDocSiteMode),
    ]);

    return {
      ...repoEntry,
      ringBadge: { ring: ringMeta.ring, label: ringMeta.label, tone: ringMeta.badgeTone, enterSwimlane: ringMeta.enterSwimlane },
      studioRepoId: target.studioRepoId,
      live: {
        existsOnDisk: true,
        realPath: target.realPath,
        resolveSource: target.resolveSource,
        sourceVersion,
        git: gitInfo,
        foundation,
        locksAndReceipt,
        docSite,
        hubEntries: uniqueHub,
        hubProbeSource: hubActual.probeSource,
      },
    };
  }));

  const probedByKey = new Map();
  for (const r of probedRepos) {
    for (const k of [r.id, r.name, r.publicName, typeof r.repoRef === 'string' && r.repoRef !== '.' ? basename(r.repoRef) : null]) {
      if (k && !probedByKey.has(k)) probedByKey.set(k, r);
    }
  }

  const architecturalRisks = await evaluateArchitecturalRisks(
    registry.architecturalRisks,
    probedRepos,
    probedByKey,
    hubActual,
    auditCycle,
  );
  const capabilityCatalog = evaluateCapabilityCatalog(registry.capabilityCatalog, probedByKey);
  const roadmap = await evaluateRoadmapMilestones(registry.roadmap, {
    portfolioAlloc,
    probedRepos,
    probedByKey,
    hubActual,
    auditCycle,
  });

  const bootstrapRolloutMatrix = await probeBootstrapRolloutMatrix(probedRepos);

  // 严格三环泳道隔离：consumer / retired / external-tool 绝不进入泳道行！
  const coreRepos = probedRepos.filter(r => r.ring === 'core');
  const methodRepos = probedRepos.filter(r => r.ring === 'method');
  const consumerRepos = probedRepos.filter(r => r.ring === 'consumer');
  const retiredRepos = probedRepos.filter(r => r.ring === 'retired');
  const externalToolRepos = probedRepos.filter(r => r.ring === 'external-tool');

  const coreWithLock = coreRepos.filter(r => r.live?.locksAndReceipt?.lockPresent).length;
  const coreWithReceipt = coreRepos.filter(r => r.live?.locksAndReceipt?.receiptPassed || r.repoRef === '.' && (portfolioAlloc?.summary?.verifiedSatisfied ?? 0) >= 5).length;
  const activeRiskCount = architecturalRisks.filter(r => r.detected).length;
  const stage0 = roadmap.find(s => s.id === 'stage-0') || roadmap[0] || { passedCount: 0, totalCount: 0, completionPercent: 0, window: '' };

  const publicRepos = probedRepos.map(r => ({
    ...r,
    live: {
      ...r.live,
      realPath: undefined,
    },
  }));

  return {
    ok: true,
    available: true,
    ownedByCurrentRepo: Boolean(disc.ownedByCurrentRepo),
    probedAt: new Date().toISOString(),
    hostRepoId: disc.hostRepoId,
    hostRepoName: disc.hostRepoName,
    sourceMode: disc.sourceMode,
    documents: {
      registryPath: disc.registryRel,
      modelPath: disc.modelRel,
      architectureDocPath: disc.architectureDocRel,
      roadmapSpecPath: disc.roadmapSpecRel,
    },
    modelSummary: modelDoc ? {
      id: modelDoc.id || modelDoc.model_id || 'DM-002',
      title: modelDoc.name || modelDoc.title || '全周期协同领域模型',
      version: modelDoc.version || '1.0.0',
      objectsCount: Array.isArray(modelDoc.objects) ? modelDoc.objects.length : 0,
      transitionsCount: Array.isArray(modelDoc.state_transitions || modelDoc.transitions) ? (modelDoc.state_transitions || modelDoc.transitions).length : 0,
    } : null,
    schemaVersion: registry.schemaVersion,
    id: registry.id,
    updatedAt: registry.updatedAt,
    subject: registry.subject,
    terminologyPolicy: registry.terminologyPolicy,
    kpi: {
      subjectTitle: registry.subject?.title || '技能族全生命周期平台生态',
      subjectKind: registry.subject?.kind || 'ecosystem',
      reusableForSingleFamily: Boolean(registry.subject?.reusableForSingleFamily),
      phasesCount: registry.phases.length,
      planesCount: (registry.crossCuttingPlanes || []).length,
      feedbackLoopsCount: (registry.feedbackLoops || []).length,
      coreTotal: coreRepos.length,
      coreWithLock,
      coreWithReceipt,
      methodTotal: methodRepos.length,
      activeRiskCount,
      totalRiskCount: architecturalRisks.length,
      stage0Passed: stage0.passedCount,
      stage0Total: stage0.totalCount,
      stage0Percent: stage0.completionPercent,
      stage0Window: stage0.window || '',
      portfolioVerifiedSatisfied: portfolioAlloc?.summary?.verifiedSatisfied ?? 0,
      portfolioAllocatedTotal: (portfolioAlloc?.items || []).filter(i => i.disposition === 'allocated').length,
    },
    rings: Object.values(ringDefs),
    ringByRepoName,
    phases: [...registry.phases].sort((a, b) => (a.order || 0) - (b.order || 0)),
    crossCuttingPlanes: registry.crossCuttingPlanes || [],
    feedbackLoops: registry.feedbackLoops || [],
    swimlane: {
      coreRows: publicRepos.filter(r => r.ring === 'core'),
      methodRows: publicRepos.filter(r => r.ring === 'method'),
      excludedSummary: {
        consumerCount: consumerRepos.length,
        consumerNames: consumerRepos.map(r => r.publicName),
        retiredCount: retiredRepos.length,
        retiredNames: retiredRepos.map(r => r.publicName),
        externalToolCount: externalToolRepos.length,
        externalToolNames: externalToolRepos.map(r => r.publicName),
      },
    },
    repositories: publicRepos,
    ledgerRepos: publicRepos.filter(r => r.ring === 'core' || r.ring === 'method'),
    contractFlows: registry.contractFlows || [],
    divisionOfLabor: registry.divisionOfLabor || [],
    architecturalRisks,
    capabilityCatalog,
    roadmap,
    architectureDecisions: registry.architectureDecisions || [],
    hubProbeSummary: {
      present: hubActual.present,
      providersCount: hubActual.providers.length,
      driftsCount: hubActual.drifts.length,
      probeSource: hubActual.probeSource,
    },
    auditCycleProbe: auditCycle,
    bootstrapRolloutMatrix,
  };
}

export async function discoverLifecycleCollection(workspaceRoot, catalog = null, requestedRepoId = null, locale = null) {
  return projectA2Value(await discoverLifecycleCollectionCore(workspaceRoot, catalog, requestedRepoId), locale);
}

export async function loadLifecycleSummary(options = {}) {
  return projectA2Value(await loadLifecycleSummaryCore(options), options?.locale ?? null);
}

export async function inspectLifecycleCollaboration(options = {}) {
  return projectA2Value(await inspectLifecycleCollaborationCore(options), options?.locale ?? null);
}
