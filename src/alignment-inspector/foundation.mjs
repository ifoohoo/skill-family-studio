// @feature STU005
// Foundation 与 artifact-graph 底座版本基线解析、仓层级判定及对齐评估。

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readJsonContainedSafe } from './shared.mjs';

export const TRACKED_FOUNDATION_PACKAGES = Object.freeze([
  'artifact-graph',
  'skill-family-contracts',
  'skill-family-harness-node',
  'skill-family-engineering-kit',
]);

const SUPPORT_PUBLIC_NAMES = Object.freeze([
  'skill-family-foundation',
  'skill-family-studio',
  'skill-family-test',
  'skill-family-hub',
  'skill-family-doc-render',
  'skill-failure-auditor',
  'skill-family-audit',
  'release-skill',
  'artifact-graph',
  'agent-method-registry',
]);

const WORKSPACE_REPO_SUFFIX = '-workspace';

export const DEFAULT_SUPPORT_REPO_NAMES = Object.freeze(new Set(
  SUPPORT_PUBLIC_NAMES.flatMap(publicName => [publicName, `${publicName}${WORKSPACE_REPO_SUFFIX}`]),
));

const STUDIO_PKG_JSON_URL = new URL('../../package.json', import.meta.url);
let cachedStudioFloorPromise = null;

export function parseSemverTuple(rawSpec) {
  const s = String(rawSpec ?? '').trim();
  if (!s || /^(?:workspace|link|npm):/i.test(s) && !/\d+\.\d+\.\d+/.test(s)) return null;
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(s);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemverTuple(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function formatSemverTuple(t) {
  return Array.isArray(t) && t.length === 3 ? `${t[0]}.${t[1]}.${t[2]}` : null;
}

async function getStudioDefaultFloor() {
  if (!cachedStudioFloorPromise) {
    cachedStudioFloorPromise = (async () => {
      const floor = {};
      try {
        const pkg = JSON.parse(await readFile(STUDIO_PKG_JSON_URL, 'utf8'));
        const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        for (const name of TRACKED_FOUNDATION_PACKAGES) {
          const parsed = parseSemverTuple(deps[name]);
          if (parsed) floor[name] = formatSemverTuple(parsed);
        }
      } catch {}
      return floor;
    })();
  }
  return cachedStudioFloorPromise;
}

export async function readRepoTrackedDependencies(repoReal) {
  const pkg = await readJsonContainedSafe(repoReal, 'package.json');
  if (!pkg) return {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const localOverrides = await readJsonContainedSafe(repoReal, '.skill-family-local-overrides.json');
  const overrideMap = {
    ...(pkg?.pnpm?.overrides && typeof pkg.pnpm.overrides === 'object' ? pkg.pnpm.overrides : {}),
    ...(localOverrides?.overrides && typeof localOverrides.overrides === 'object' ? localOverrides.overrides : {}),
  };
  const out = {};
  for (const name of TRACKED_FOUNDATION_PACKAGES) {
    if (typeof deps[name] === 'string' && deps[name].trim()) {
      let rawSpec = deps[name].trim();
      let parsed = parseSemverTuple(rawSpec);
      const ov = typeof overrideMap[name] === 'string' ? overrideMap[name].trim() : '';
      if (/^(?:link|file):/i.test(ov)) {
        try {
          const relTarget = ov.replace(/^(?:link|file):/i, '');
          const linkedPkgJson = resolve(repoReal, relTarget, 'package.json');
          const linkedPkg = JSON.parse(await readFile(linkedPkgJson, 'utf8'));
          const linkedTuple = parseSemverTuple(linkedPkg?.version);
          if (linkedTuple) {
            parsed = linkedTuple;
            rawSpec = `${ov} (${formatSemverTuple(linkedTuple)})`;
          }
        } catch {}
      }
      out[name] = {
        rawSpec,
        version: formatSemverTuple(parsed),
        tuple: parsed,
      };
    }
  }
  return out;
}

export async function resolveRepoTier(repoReal, {
  repoId = '',
  repoName = '',
  packageName = '',
  group = '',
  repoRole = 'standalone',
  studioCfg = null,
  rootWorkspaceCfg = null,
} = {}) {
  const normalizeTier = raw => {
    const clean = String(raw ?? '').trim().toLowerCase();
    if (clean === 'support' || clean === 'business' || clean === 'portfolio') return clean;
    return null;
  };
  const labelForTier = tier => (tier === 'support' ? '支撑仓 (support)' : (tier === 'portfolio' ? '高阶规划仓' : '业务仓 (business)'));

  const manifest = await readJsonContainedSafe(repoReal, 'skill-family.project-manifest.json');
  const manifestTier = normalizeTier(manifest?.repoTier ?? manifest?.project?.repoTier);
  if (manifestTier) {
    return { repoTier: manifestTier, repoTierLabel: labelForTier(manifestTier), source: 'skill-family.project-manifest.json' };
  }

  const rootMapTier = normalizeTier(
    (repoId && rootWorkspaceCfg?.repoTiers?.[repoId])
    ?? (repoName && rootWorkspaceCfg?.repoTiers?.[repoName])
    ?? (group && rootWorkspaceCfg?.groupTiers?.[group]),
  );
  if (rootMapTier) {
    return { repoTier: rootMapTier, repoTierLabel: labelForTier(rootMapTier), source: '.studio-workspace.json#repoTiers' };
  }

  const localTier = normalizeTier(studioCfg?.repoTier);
  if (localTier) {
    return {
      repoTier: localTier,
      repoTierLabel: labelForTier(localTier),
      source: studioCfg?.repoTierSource || '.studio-workspace.json / artifact-graph.config.yaml#studio',
    };
  }

  if (repoRole === 'portfolio') {
    return { repoTier: 'portfolio', repoTierLabel: '高阶规划仓', source: 'portfolio-role' };
  }

  if (
    DEFAULT_SUPPORT_REPO_NAMES.has(repoName)
    || DEFAULT_SUPPORT_REPO_NAMES.has(packageName)
  ) {
    return { repoTier: 'support', repoTierLabel: '支撑仓 (support)', source: 'default-support-catalog' };
  }

  return { repoTier: 'business', repoTierLabel: '业务仓 (business)', source: 'default-business' };
}

export async function computeFoundationBaseline(repoDepsList = []) {
  const floor = await getStudioDefaultFloor();
  const bestTuples = {};
  for (const [name, ver] of Object.entries(floor)) {
    const parsed = parseSemverTuple(ver);
    if (parsed) bestTuples[name] = parsed;
  }
  for (const declared of repoDepsList) {
    if (!declared || typeof declared !== 'object') continue;
    for (const name of TRACKED_FOUNDATION_PACKAGES) {
      const tuple = declared[name]?.tuple || parseSemverTuple(declared[name]?.rawSpec || declared[name]);
      if (tuple && (!bestTuples[name] || compareSemverTuple(tuple, bestTuples[name]) > 0)) {
        bestTuples[name] = tuple;
      }
    }
  }
  const baseline = {};
  for (const [name, tuple] of Object.entries(bestTuples)) {
    baseline[name] = formatSemverTuple(tuple);
  }
  return baseline;
}

export function evaluateRepoFoundationAlignment({
  repoTier = 'business',
  repoRole = '',
  repoTierLabel = null,
  repoTierSource = 'default-business',
  declaredDeps = {},
  baseline = {},
} = {}) {
  const effectiveTier = repoTier === 'support' ? 'support' : ((repoTier === 'portfolio' || repoRole === 'portfolio') ? 'portfolio' : 'business');
  const effectiveTierLabel = repoTierLabel || (
    effectiveTier === 'support'
      ? '支撑仓 (support)'
      : (effectiveTier === 'portfolio' ? '高阶规划仓' : '业务仓 (business)')
  );
  const declared = {};
  const laggingPackages = [];

  for (const name of TRACKED_FOUNDATION_PACKAGES) {
    const entry = declaredDeps[name];
    if (!entry) continue;
    const curTuple = entry.tuple || parseSemverTuple(entry.version || entry.rawSpec || entry);
    const curVersion = formatSemverTuple(curTuple);
    const targetVersion = baseline[name] || null;
    const targetTuple = parseSemverTuple(targetVersion);
    const lagging = Boolean(curTuple && targetTuple && compareSemverTuple(curTuple, targetTuple) < 0);
    declared[name] = {
      rawSpec: entry.rawSpec || curVersion || String(entry),
      version: curVersion,
      baselineVersion: targetVersion,
      lagging,
    };
    if (lagging) {
      laggingPackages.push({
        name,
        current: curVersion,
        target: targetVersion,
        rawSpec: entry.rawSpec || curVersion,
      });
    }
  }

  const trackedCount = Object.keys(declared).length;
  if (trackedCount === 0) {
    return {
      repoTier: effectiveTier,
      repoTierLabel: effectiveTierLabel,
      repoTierSource,
      status: 'not_applicable',
      badgeLabel: '⚪ 未锁定底座包',
      badgeTone: 'zinc',
      headline: effectiveTier === 'portfolio'
        ? '当前高阶规划仓未直接声明底座运行时依赖包。'
        : '当前仓库未声明 Foundation 或 artifact-graph 依赖包。',
      baseline,
      declared,
      laggingPackages,
    };
  }

  if (laggingPackages.length > 0) {
    const summaryList = laggingPackages.map(p => `${p.name} ${p.current} → ${p.target}`).join('；');
    if (effectiveTier === 'support') {
      return {
        repoTier: effectiveTier,
        repoTierLabel: effectiveTierLabel,
        repoTierSource,
        status: 'support_lagging',
        badgeLabel: '🟠 支撑仓底座待同批拉齐',
        badgeTone: 'amber',
        headline: `支撑仓底座跨代落后，需在本批协同拉齐：${summaryList}`,
        baseline,
        declared,
        laggingPackages,
      };
    }
    const roleSubject = effectiveTier === 'portfolio' ? '高阶规划仓' : '业务仓';
    return {
      repoTier: effectiveTier,
      repoTierLabel: effectiveTierLabel,
      repoTierSource,
      status: 'business_optional_upgrade',
      badgeLabel: 'ℹ️ 可选底座新版本',
      badgeTone: 'indigo',
      headline: `${roleSubject}存在可选新版底座：${summaryList}（非阻断，可按节奏升级）`,
      baseline,
      declared,
      laggingPackages,
    };
  }

  return {
    repoTier: effectiveTier,
    repoTierLabel: effectiveTierLabel,
    repoTierSource,
    status: 'aligned',
    badgeLabel: effectiveTier === 'support'
      ? '🟢 支撑仓底座已对齐'
      : (effectiveTier === 'portfolio' ? '🟢 高阶规划仓底座已对齐' : '🟢 底座版本已对齐'),
    badgeTone: 'emerald',
    headline: 'Foundation 与 artifact-graph 锁定版本已与工作区最新基线一致。',
    baseline,
    declared,
    laggingPackages,
  };
}
