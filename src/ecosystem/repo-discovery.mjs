// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 生态工作区仓库发现、快速元数据读取与层别对齐评估

import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import {
  computeFoundationBaseline,
  evaluateRepoFoundationAlignment,
  readRepoTrackedDependencies,
  resolveRepoTier,
} from '../alignment-inspector.mjs';
import { extractArtifactBrief, sanitizePublicText } from '../markdown-render.mjs';
import {
  CODE_EXT_RE,
  SKIP_CLONE_DIR_RE,
  exists,
  extractLockEndpointKey,
  portableRepoRef,
  readJsonSafeContained,
  resolveGroupLabel,
  shouldSkipDir,
  validateSafeLocalRepoPath,
} from './shared.mjs';
import {
  countConfiguredArtifactFiles,
  countRequirementMarkdownFiles,
  loadStudioWorkspaceConfig,
  resolveEffectiveCollections,
  resolveStudioScanRootsWithMeta,
} from './workspace-config.mjs';
import { loadWorkspaceProjectOverrides } from './workspace-projects.mjs';
import { listInteractiveRequirements } from '../requirements-manager/query.mjs';

async function countRepoRequirementLedgerItems(repoReal) {
  try {
    const listed = await listInteractiveRequirements({
      repoRecord: { id: basename(repoReal), name: basename(repoReal), realPath: repoReal },
      includeArtifactMeta: false,
      countOnly: true,
    });
    if (Array.isArray(listed?.items)) return listed.items.length;
  } catch {}
  return countRequirementMarkdownFiles(repoReal);
}

export async function checkRepoOwnsLifecycleMatrix(targetRepoReal) {
  if (!targetRepoReal) return false;
  try {
    const abs = await resolveContained(targetRepoReal, 'artifacts/requirements-data/lifecycle-ecosystem.registry.json');
    const st = await lstat(abs);
    if (!st.isSymbolicLink() && st.isFile()) return true;
  } catch {}
  const explicitWsJson = await readJsonSafeContained(targetRepoReal, '.studio-workspace.json');
  const explicitCols = Array.isArray(explicitWsJson?.collections) ? explicitWsJson.collections : [];
  return explicitCols.some(c => c && c.kind === 'lifecycle-collaboration-model');
}

export async function readQuickRepoMeta(repoReal, { skipRequirementCount = false } = {}) {
  let pkgName = basename(repoReal);
  let description = '';
  let version = '';
  const metaSources = [];
  let pkgDescPresent = false;
  let readmeDesc = '';
  let manifestDisplayName = '';

  const [
    pkgResult,
    pluginResult,
    codexPluginResult,
    rootSkillMdResult,
    readmeResult,
    hasGraphConfig,
    studioCfg,
    declaredDeps,
    hasPortfolio,
    hasUpstream,
    reqMdCount,
    ownsLifecycleMatrix,
  ] = await Promise.all([
    readFileContained(repoReal, 'package.json', { encoding: 'utf8' }).then(raw => JSON.parse(raw)).catch(() => null),
    readFileContained(repoReal, 'plugin.json', { encoding: 'utf8' }).then(raw => JSON.parse(raw)).catch(() => null),
    readFileContained(repoReal, '.codex-plugin/plugin.json', { encoding: 'utf8' }).then(raw => JSON.parse(raw)).catch(() => null),
    readFileContained(repoReal, 'SKILL.md', { encoding: 'utf8' }).catch(() => null),
    readFileContained(repoReal, 'README.md', { encoding: 'utf8' }).catch(() => null),
    exists(join(repoReal, 'artifact-graph.config.yaml')),
    loadStudioWorkspaceConfig(repoReal),
    readRepoTrackedDependencies(repoReal),
    exists(join(repoReal, 'artifacts/portfolio-allocations.json')),
    exists(join(repoReal, 'artifacts/upstream-bindings.json')),
    skipRequirementCount ? 0 : countRepoRequirementLedgerItems(repoReal),
    checkRepoOwnsLifecycleMatrix(repoReal),
  ]);

  if (pkgResult && typeof pkgResult === 'object') {
    if (typeof pkgResult.name === 'string' && pkgResult.name) pkgName = pkgResult.name;
    if (typeof pkgResult.displayName === 'string' && pkgResult.displayName.trim()) {
      manifestDisplayName = sanitizePublicText(pkgResult.displayName.trim());
    }
    if (typeof pkgResult.description === 'string' && pkgResult.description.trim()) {
      description = sanitizePublicText(pkgResult.description.trim());
      pkgDescPresent = true;
      metaSources.push({ field: '项目说明', sourceFile: 'package.json#description', active: true });
    }
    if (typeof pkgResult.version === 'string') version = pkgResult.version;
  }

  if (!manifestDisplayName && pluginResult && typeof pluginResult === 'object') {
    if (typeof pluginResult.displayName === 'string' && pluginResult.displayName.trim()) {
      manifestDisplayName = sanitizePublicText(pluginResult.displayName.trim());
      metaSources.push({ field: '项目显示名', sourceFile: 'plugin.json#displayName', active: true });
    }
    if (!description && typeof pluginResult.description === 'string' && pluginResult.description.trim()) {
      description = sanitizePublicText(pluginResult.description.trim());
    }
    if (!version && typeof pluginResult.version === 'string') version = pluginResult.version;
  }

  if (!manifestDisplayName && codexPluginResult && typeof codexPluginResult === 'object') {
    const codexDisp = codexPluginResult?.interface?.displayName || codexPluginResult?.displayName;
    if (typeof codexDisp === 'string' && codexDisp.trim()) {
      manifestDisplayName = sanitizePublicText(codexDisp.trim());
    }
  }

  if (!manifestDisplayName && typeof rootSkillMdResult === 'string' && rootSkillMdResult) {
    const skillBrief = extractArtifactBrief({ rawText: rootSkillMdResult, fallbackTitle: '', path: 'SKILL.md' });
    if (skillBrief.title && /[\u4e00-\u9fff]/.test(skillBrief.title) && !skillBrief.title.endsWith('技能指令说明')) {
      manifestDisplayName = sanitizePublicText(skillBrief.title);
    }
  }

  if (typeof readmeResult === 'string' && readmeResult) {
    const brief = extractArtifactBrief({ rawText: readmeResult, fallbackTitle: pkgName, path: 'README.md' });
    if (brief.summary && !brief.summary.startsWith('查看')) {
      readmeDesc = brief.summary;
      metaSources.push({ field: '项目说明候选', sourceFile: 'README.md 首段', active: !pkgDescPresent });
      if (!description) description = readmeDesc;
    }
  }

  if (studioCfg.title) metaSources.push({ field: '工作区标题', sourceFile: '.studio-workspace.json / studio.title', active: true });
  const repoRole = !hasGraphConfig
    ? 'uninitialized'
    : ((hasPortfolio || studioCfg.role === 'portfolio')
      ? 'portfolio'
      : (hasUpstream ? 'subproject' : 'standalone'));
  const repoRoleLabel = !hasGraphConfig
    ? '待初始化空仓'
    : (repoRole === 'portfolio' ? '高阶规划仓' : (repoRole === 'subproject' ? '子技能项目' : '单项目仓'));
  if (!hasGraphConfig && !description) {
    description = '当前根目录尚未初始化制品图谱；请在「引导向导」选择项目画像或先逆推草稿完成建仓。';
  }

  let lockPresent = false;
  let lockedCount = 0;
  let estimatedNodes = 0;
  let estimatedDesignNodes = 0;
  const reqUidSet = new Set();
  const isCodeEndpoint = ep => {
    if (!ep || typeof ep !== 'object') return false;
    if (ep.type === 'code' || ep.type === 'test' || ep.type === 'implementation') return true;
    return typeof ep.path === 'string' && CODE_EXT_RE.test(ep.path);
  };
  const isReqEndpoint = (rawEp, key) => rawEp?.type === 'requirement' || key.startsWith('requirement:');
  try {
    const lk = JSON.parse(await readFileContained(repoReal, VERSION_LOCK_PATH, { encoding: 'utf8' }));
    lockPresent = true;
    const locksArr = Array.isArray(lk.locks) ? lk.locks : [];
    const relArr = Array.isArray(lk.artifactRelations) ? lk.artifactRelations : [];
    lockedCount = locksArr.length + relArr.length;
    const uidSet = new Set();
    const designUidSet = new Set();
    for (const item of locksArr) {
      for (const rawEp of [item?.source, item?.target, item?.from, item?.to, item?.artifact]) {
        const key = extractLockEndpointKey(rawEp);
        if (key) {
          uidSet.add(key);
          if (!isCodeEndpoint(rawEp)) designUidSet.add(key);
          if (isReqEndpoint(rawEp, key)) reqUidSet.add(key);
        }
      }
    }
    for (const item of relArr) {
      for (const rawEp of [item?.source, item?.target, item?.from, item?.to, item?.artifact]) {
        const key = extractLockEndpointKey(rawEp);
        if (key) {
          uidSet.add(key);
          if (!isCodeEndpoint(rawEp)) designUidSet.add(key);
          if (isReqEndpoint(rawEp, key)) reqUidSet.add(key);
        }
      }
    }
    estimatedNodes = uidSet.size;
    estimatedDesignNodes = designUidSet.size;
  } catch {}

  const configuredArtifactFiles = estimatedNodes === 0 || estimatedDesignNodes === 0
    ? await countConfiguredArtifactFiles(repoReal)
    : 0;
  if (estimatedNodes === 0) {
    estimatedNodes = configuredArtifactFiles;
  }

  let richItemBonus = 0;
  const collections = await resolveEffectiveCollections(repoReal, studioCfg);
  for (const col of collections) {
    if (col.kind === 'lifecycle-story-pack') {
      if (col.storiesJson) {
        const stRaw = await readJsonSafeContained(repoReal, col.storiesJson);
        if (Array.isArray(stRaw?.stories)) richItemBonus += stRaw.stories.length;
      }
      if (col.explanationsDir) {
        try {
          const expAbs = await resolveContained(repoReal, col.explanationsDir);
          const expFiles = (await readdir(expAbs)).filter(n => /^\d+\.md$/i.test(n));
          richItemBonus += expFiles.length;
        } catch {}
      }
    } else if (col.kind === 'archify-model-scenes' && col.manifestJson) {
      const msRaw = await readJsonSafeContained(repoReal, col.manifestJson);
      for (const doc of msRaw?.documents ?? []) {
        if (typeof doc?.markdown === 'string' && doc.markdown) richItemBonus += 1;
      }
    }
  }

  let runtimeActive = false;
  let runtimeLabel = '无运行任务';
  for (const rel of ['.skill-family-studio/runtime-registry.json', '.artifacts/runtime-monitor/registry.json', 'artifacts/runtime-monitor/registry.json', '.runs']) {
    if (await exists(join(repoReal, rel))) {
      runtimeActive = true;
      runtimeLabel = '含运行记录';
      break;
    }
  }

  const reviewableBase = estimatedDesignNodes > 0
    ? estimatedDesignNodes
    : (configuredArtifactFiles > 0 ? configuredArtifactFiles : estimatedNodes);

  const requirementCount = skipRequirementCount ? 0 : (reqMdCount > 0 ? reqMdCount : reqUidSet.size);

  return {
    pkgName,
    manifestDisplayName,
    description,
    readmeDesc,
    metaSources,
    version,
    declaredDeps,
    studioCfg,
    repoRole,
    repoRoleLabel,
    lockPresent,
    lockedCount,
    versionLockLabel: !hasGraphConfig ? '待初始化' : (lockPresent ? `已锁 (${lockedCount})` : '未建锁'),
    estimatedNodeCount: estimatedNodes + richItemBonus,
    estimatedReviewableCount: reviewableBase + richItemBonus,
    requirementCount,
    runtimeActive,
    runtimeLabel,
    ownsLifecycleMatrix: Boolean(ownsLifecycleMatrix),
  };
}

export async function discoverStudioRepos(workspaceRoot, { scanRoots, env, homeDir = null, runtimeBaseDir = null } = {}) {
  const { roots, viaParentFallback } = await resolveStudioScanRootsWithMeta(workspaceRoot, scanRoots, env);
  const overrides = await loadWorkspaceProjectOverrides(workspaceRoot, { homeDir, runtimeBaseDir });
  let primaryReal = null;
  try {
    const r = await realpath(resolve(workspaceRoot));
    const st = await lstat(r);
    if (st.isDirectory()) primaryReal = r;
  } catch {}
  if (!roots.length && !primaryReal && !overrides.extraRepos.length) {
    return { available: false, count: 0, primaryRepoId: null, repos: [], byId: new Map(), groupLabels: {} };
  }

  const excludedAbsSet = new Set();
  for (const ex of overrides.excludedRepos) {
    try {
      const absEx = isAbsolute(ex) ? resolve(ex) : resolve(overrides.rootReal, ex);
      excludedAbsSet.add(await realpath(absEx).catch(() => absEx));
    } catch {}
  }
  const excludedIdSet = new Set(overrides.excludedRepos);

  const found = [];
  const seen = new Set();
  const extraSet = new Set();
  const tryAdd = async (dir, { isExtra = false, allowUnconfigured = false } = {}) => {
    if (!allowUnconfigured && !(await exists(join(dir, 'artifact-graph.config.yaml')))) return false;
    let real;
    try { real = await realpath(dir); } catch { return false; }
    if (!isExtra && excludedAbsSet.has(real)) return false;
    if (isExtra) extraSet.add(real);
    if (seen.has(real)) return true;
    seen.add(real);
    found.push(real);
    return true;
  };
  if (primaryReal) await tryAdd(primaryReal, { allowUnconfigured: true });
  for (const ex of overrides.extraRepos) {
    try {
      const safeExReal = await validateSafeLocalRepoPath(ex, overrides.rootReal);
      await tryAdd(safeExReal, { isExtra: true, allowUnconfigured: true });
    } catch {}
  }

  const scanRootCandidates = await Promise.all(roots.map(async sr => {
    let srReal;
    try { srReal = await realpath(resolve(sr)); } catch { return []; }
    if (!SKIP_CLONE_DIR_RE.test(basename(srReal)) && await exists(join(srReal, 'artifact-graph.config.yaml'))) {
      return [srReal];
    }
    let l1 = [];
    try { l1 = await readdir(srReal, { withFileTypes: true }); } catch { return []; }
    const l1Sorted = l1.filter(e1 => e1.isDirectory() && !shouldSkipDir(e1.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    const l1Groups = await Promise.all(l1Sorted.map(async e1 => {
      const d1 = join(srReal, e1.name);
      if (await exists(join(d1, 'artifact-graph.config.yaml'))) return [d1];
      let l2 = [];
      try { l2 = await readdir(d1, { withFileTypes: true }); } catch { return []; }
      const l2Sorted = l2.filter(e2 => e2.isDirectory() && !shouldSkipDir(e2.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      const l2Matched = await Promise.all(l2Sorted.map(async e2 => {
        const d2 = join(d1, e2.name);
        return (await exists(join(d2, 'artifact-graph.config.yaml'))) ? d2 : null;
      }));
      return l2Matched.filter(Boolean);
    }));
    return l1Groups.flat();
  }));
  for (const dir of scanRootCandidates.flat()) {
    await tryAdd(dir);
  }

  const [rootCfg, metas] = await Promise.all([
    loadStudioWorkspaceConfig(resolve(workspaceRoot)).catch(() => ({ groupLabels: {} })),
    Promise.all(found.map(realPath => readQuickRepoMeta(realPath))),
  ]);
  const foundationBaseline = await computeFoundationBaseline(metas.map(m => m.declaredDeps));

  // 合并工作区及发现的高阶仓提供的自然分组标签（启动仓声明优先）
  const mergedGroupLabels = {};
  for (const m of metas) {
    Object.assign(mergedGroupLabels, m.studioCfg?.groupLabels ?? {});
  }
  Object.assign(mergedGroupLabels, rootCfg.groupLabels ?? {});

  const usedIds = new Set();
  const staged = [];
  for (let i = 0; i < found.length; i += 1) {
    const realPath = found[i];
    const meta = metas[i];
    const name = basename(realPath);
    const group = basename(dirname(realPath)) || 'workspace';
    let id = `${group}/${name}`;
    if (usedIds.has(id)) {
      let n = 2;
      while (usedIds.has(`${id}-${n}`)) n += 1;
      id = `${id}-${n}`;
    }
    usedIds.add(id);
    if (!extraSet.has(realPath) && excludedIdSet.has(id)) continue;
    staged.push({ realPath, meta, name, group, id });
  }

  const tierInfos = await Promise.all(staged.map(s => resolveRepoTier(s.realPath, {
    repoId: s.id,
    repoName: s.name,
    packageName: s.meta.pkgName,
    group: s.group,
    repoRole: s.meta.repoRole,
    studioCfg: s.meta.studioCfg,
    rootWorkspaceCfg: rootCfg,
  })));

  const records = staged.map((s, idx) => {
    const { realPath, meta, name, group, id } = s;
    const tierInfo = tierInfos[idx];
    const pRef = portableRepoRef(overrides.rootReal, realPath);
    const metaOverride = (Object.hasOwn(overrides.repoMeta, pRef) ? overrides.repoMeta[pRef] : null)
      || (Object.hasOwn(overrides.repoMeta, id) ? overrides.repoMeta[id] : null)
      || (Object.hasOwn(overrides.repoMeta, realPath) ? overrides.repoMeta[realPath] : null)
      || {};
    const naturalGroupLabel = resolveGroupLabel(group, mergedGroupLabels);
    const originalTitle = meta.studioCfg?.title || meta.manifestDisplayName || name;
    const displayName = metaOverride.title ? sanitizePublicText(metaOverride.title) : originalTitle;
    const description = metaOverride.description
      ? sanitizePublicText(metaOverride.description)
      : (meta.description || `${meta.repoRoleLabel}，含 ${meta.estimatedNodeCount} 个受管制品`);
    const groupLabel = metaOverride.groupLabel ? sanitizePublicText(metaOverride.groupLabel) : naturalGroupLabel;
    const sources = [...meta.metaSources];
    if (metaOverride.title || metaOverride.description || metaOverride.groupLabel) {
      sources.unshift({ field: '自定义覆写说明', sourceFile: overrides.storagePath, active: true });
    }
    const foundationAlignment = evaluateRepoFoundationAlignment({
      repoTier: tierInfo.repoTier,
      repoTierLabel: tierInfo.repoTierLabel,
      repoTierSource: tierInfo.source,
      declaredDeps: meta.declaredDeps,
      baseline: foundationBaseline,
    });

    return {
      id,
      name,
      displayName,
      originalName: originalTitle,
      packageName: meta.pkgName,
      group,
      groupLabel,
      originalGroupLabel: naturalGroupLabel,
      version: meta.version,
      description,
      originalDescription: meta.description,
      metaSources: sources,
      hasCustomMeta: Boolean(metaOverride.title || metaOverride.description || metaOverride.groupLabel),
      isExtraRepo: extraSet.has(realPath),
      overrideStoragePath: overrides.storagePath,
      repoRole: meta.repoRole,
      repoRoleLabel: meta.repoRoleLabel,
      configStatus: meta.repoRole === 'uninitialized' ? 'unconfigured' : 'ok',
      repoTier: tierInfo.repoTier,
      repoTierLabel: tierInfo.repoTierLabel,
      repoTierSource: tierInfo.source,
      foundationAlignment,
      hasStudioConfig: Boolean(meta.studioCfg?.hasConfig),
      isPrimary: primaryReal !== null && realPath === primaryReal,
      isLaunchPrimary: primaryReal !== null && realPath === primaryReal,
      discoveredViaParentFallback: Boolean(viaParentFallback && realPath !== primaryReal && !extraSet.has(realPath)),
      pathDigest: createHash('sha256').update(realPath, 'utf8').digest('hex').slice(0, 16),
      lockPresent: meta.lockPresent,
      lockedCount: meta.lockedCount,
      versionLockLabel: meta.versionLockLabel,
      nodeCount: meta.estimatedNodeCount,
      requirementCount: meta.requirementCount ?? 0,
      reviewableCount: meta.estimatedReviewableCount ?? meta.estimatedNodeCount,
      runtimeActive: meta.runtimeActive,
      runtimeLabel: meta.runtimeLabel,
      ownsLifecycleMatrix: Boolean(meta.ownsLifecycleMatrix),
      realPath,
    };
  });

  records.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return `${a.group}/${a.name}`.localeCompare(`${b.group}/${b.name}`);
  });

  const publicRepos = records.map(({ realPath: _omit, ...pub }) => pub);
  return {
    available: publicRepos.length > 0,
    count: publicRepos.length,
    primaryRepoId: publicRepos[0]?.id ?? null,
    repos: publicRepos,
    byId: new Map(records.map(r => [r.id, r])),
    groupLabels: mergedGroupLabels,
    foundationBaseline,
  };
}
