// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 工作区配置读取、扫描根解析与制品 Schema 安全加载

import { homedir, tmpdir } from 'node:os';
import { lstat, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { loadConfig, matchesConfiguredArtifactPath } from 'artifact-graph';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { SKIP_DIRS, exists, readJsonSafeContained } from './shared.mjs';

export async function loadStudioWorkspaceConfig(repoReal) {
  const wsJson = await readJsonSafeContained(repoReal, '.studio-workspace.json');
  let yamlStudio = null;
  try {
    const rawCfg = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
    const parsed = parseYaml(rawCfg);
    if (parsed?.studio && typeof parsed.studio === 'object' && !Array.isArray(parsed.studio)) {
      yamlStudio = parsed.studio;
    }
  } catch {}

  const mergedLabels = {};
  for (const src of [yamlStudio?.groupLabels, wsJson?.groupLabels]) {
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      for (const [k, v] of Object.entries(src)) {
        if (!['__proto__', 'constructor', 'prototype'].includes(k) && typeof v === 'string' && v.trim()) {
          mergedLabels[k] = v.trim();
        }
      }
    }
  }

  const rawScanRoots = Array.isArray(wsJson?.scanRoots)
    ? wsJson.scanRoots
    : (Array.isArray(yamlStudio?.scanRoots) ? yamlStudio.scanRoots : null);
  const scanRoots = rawScanRoots
    ? [...new Set(rawScanRoots.map(s => String(s ?? '').trim()).filter(Boolean).map(s => resolve(repoReal, s)))]
    : null;

  const collections = Array.isArray(wsJson?.collections)
    ? wsJson.collections
    : (Array.isArray(yamlStudio?.collections) ? yamlStudio.collections : []);

  const repoTier = wsJson?.repoTier || yamlStudio?.repoTier || null;
  const repoTierSource = wsJson?.repoTier
    ? '.studio-workspace.json'
    : (yamlStudio?.repoTier ? 'artifact-graph.config.yaml#studio' : null);
  const repoTiers = (wsJson?.repoTiers && typeof wsJson.repoTiers === 'object' && !Array.isArray(wsJson.repoTiers))
    ? wsJson.repoTiers
    : ((yamlStudio?.repoTiers && typeof yamlStudio.repoTiers === 'object' && !Array.isArray(yamlStudio.repoTiers)) ? yamlStudio.repoTiers : {});
  const groupTiers = (wsJson?.groupTiers && typeof wsJson.groupTiers === 'object' && !Array.isArray(wsJson.groupTiers))
    ? wsJson.groupTiers
    : ((yamlStudio?.groupTiers && typeof yamlStudio.groupTiers === 'object' && !Array.isArray(yamlStudio.groupTiers)) ? yamlStudio.groupTiers : {});

  return {
    hasConfig: Boolean(wsJson || yamlStudio),
    role: wsJson?.role || yamlStudio?.role || null,
    title: wsJson?.title || yamlStudio?.title || null,
    repoTier,
    repoTierSource,
    repoTiers,
    groupTiers,
    scanRoots,
    groupLabels: mergedLabels,
    collections: collections.filter(c => c && typeof c === 'object' && typeof c.kind === 'string'),
  };
}

export async function resolveStudioScanRootsWithMeta(workspaceRoot, explicitScanRoots, env = process.env) {
  if (explicitScanRoots !== undefined && explicitScanRoots !== null) {
    const raw = Array.isArray(explicitScanRoots) ? explicitScanRoots : String(explicitScanRoots).split(',');
    return {
      roots: raw.map(s => String(s).trim()).filter(s => s && s !== 'none'),
      viaParentFallback: false,
    };
  }
  const fromEnv = env?.STUDIO_SCAN_ROOTS || env?.WORKBENCH_SCAN_ROOTS;
  if (typeof fromEnv === 'string' && fromEnv.trim()) {
    if (fromEnv.trim() === 'none') return { roots: [], viaParentFallback: false };
    return {
      roots: fromEnv.split(',').map(s => s.trim()).filter(Boolean),
      viaParentFallback: false,
    };
  }
  let rootReal;
  try { rootReal = await realpath(resolve(workspaceRoot)); } catch { return { roots: [], viaParentFallback: false }; }

  const cfg = await loadStudioWorkspaceConfig(rootReal);
  if (Array.isArray(cfg.scanRoots) && cfg.scanRoots.length > 0) {
    const checked = await Promise.all(cfg.scanRoots.map(async r => ((await exists(r)) ? r : null)));
    const existing = checked.filter(Boolean);
    if (existing.length > 0) return { roots: existing, viaParentFallback: false };
  }

  let tmpReal = tmpdir();
  try { tmpReal = await realpath(tmpReal); } catch {}
  let homeReal = homedir();
  try { homeReal = await realpath(homeReal); } catch {}
  const rootHasArtifactGraph = await exists(join(rootReal, 'artifact-graph.config.yaml'));
  if (!cfg.hasConfig && !rootHasArtifactGraph) {
    // 未初始化/无图谱配置的普通业务目录，绝不越界扫描父目录
    return { roots: [rootReal], viaParentFallback: false };
  }
  const immediateParent = resolve(rootReal, '..');
  const unsafeParents = new Set(['/', '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', tmpReal, dirname(tmpReal), homeReal].filter(Boolean));
  if (rootReal === '/' || unsafeParents.has(immediateParent)) {
    return { roots: [rootReal], viaParentFallback: false };
  }
  return (await exists(immediateParent))
    ? { roots: [immediateParent], viaParentFallback: true }
    : { roots: [rootReal], viaParentFallback: false };
}

export async function resolveStudioScanRoots(workspaceRoot, explicitScanRoots, env = process.env) {
  const { roots } = await resolveStudioScanRootsWithMeta(workspaceRoot, explicitScanRoots, env);
  return roots;
}

export async function countRequirementMarkdownFiles(repoReal) {
  let reqRoot;
  try {
    reqRoot = await resolveContained(repoReal, 'artifacts/requirements');
    const st = await lstat(reqRoot);
    if (st.isSymbolicLink() || !st.isDirectory()) return 0;
  } catch {
    return 0;
  }
  let total = 0;
  const walkReq = async absDir => {
    let entries;
    try { entries = await readdir(absDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
      const full = join(absDir, ent.name);
      let st;
      try { st = await lstat(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        const subReal = await realpath(full).catch(() => null);
        if (subReal && (subReal === reqRoot || subReal.startsWith(`${reqRoot}/`) || subReal.startsWith(`${reqRoot}\\`))) {
          await walkReq(subReal);
        }
      } else if (st.isFile() && ent.name.toLowerCase().endsWith('.md')) {
        total += 1;
      }
    }
  };
  await walkReq(reqRoot);
  return total;
}

export async function resolveEffectiveCollections(repoReal, studioCfg = null) {
  const cfg = studioCfg ?? await loadStudioWorkspaceConfig(repoReal);
  const configured = Array.isArray(cfg.collections) ? [...cfg.collections] : [];
  const hasStories = configured.some(c => c.kind === 'lifecycle-story-pack');
  const hasArchify = configured.some(c => c.kind === 'archify-model-scenes');

  if (!hasStories) {
    const candidate = {
      id: 'standard-stories-pack',
      kind: 'lifecycle-story-pack',
      storiesJson: 'artifacts/stories/stories.json',
      explanationsDir: 'artifacts/stories/explanations',
      comparisonMarkdown: 'artifacts/stories/replacement-comparison.md',
    };
    if (await exists(join(repoReal, candidate.storiesJson)) || await exists(join(repoReal, candidate.explanationsDir))) {
      configured.push(candidate);
    }
  }
  if (!hasArchify) {
    for (const manifestJson of [
      'artifact-reading/business/inputs/model-and-scenes.json',
      'artifacts/diagrams/model-and-scenes.json',
    ]) {
      if (await exists(join(repoReal, manifestJson))) {
        configured.push({ id: 'archify-scenes', kind: 'archify-model-scenes', manifestJson });
        break;
      }
    }
  }
  return configured;
}

export async function loadRepoSchemaSafe(repoReal) {
  try {
    return { schema: await loadConfig(repoReal), configStatus: 'ok', configMessage: null };
  } catch (error) {
    if (String(error?.message ?? '').includes('allowedEdges')) {
      const raw = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
      const tmp = await mkdtemp(join(tmpdir(), 'sfs-cfg-'));
      try {
        await writeFile(join(tmp, 'artifact-graph.config.yaml'), `${raw}\nallowedEdges: null\n`);
        return {
          schema: await loadConfig(tmp),
          configStatus: 'legacy_diagnostic',
          configMessage: '该仓库尚未在配置中显式声明 allowedEdges，当前按默认边规则只读展示。',
        };
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }
    throw error;
  }
}

export async function countConfiguredArtifactFiles(repoReal) {
  try {
    const { schema } = await loadRepoSchemaSafe(repoReal);
    const prefixes = new Set();
    let rootWalk = false;
    for (const def of Object.values(schema.types ?? {})) {
      for (const p of def.paths ?? []) {
        const seg = String(p).replace(/^\.\//, '').split('/')[0];
        if (!seg || /[*?[\]{}]/.test(seg)) rootWalk = true;
        else prefixes.add(seg);
      }
    }
    const matched = new Set();
    const walkCount = async absDir => {
      let entries;
      try { entries = await readdir(absDir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (SKIP_DIRS.has(e.name) && !prefixes.has(e.name)) continue;
        if (e.isSymbolicLink()) continue;
        const full = join(absDir, e.name);
        if (e.isDirectory()) {
          await walkCount(full);
        } else if (e.isFile()) {
          const rel = relative(repoReal, full).split('\\').join('/');
          if (matchesConfiguredArtifactPath(rel, schema)) matched.add(rel);
        }
      }
    };
    if (rootWalk) {
      await walkCount(repoReal);
    } else {
      for (const pre of prefixes) {
        const target = join(repoReal, pre);
        try {
          const st = await lstat(target);
          if (!st.isSymbolicLink() && st.isDirectory()) await walkCount(target);
          else if (!st.isSymbolicLink() && st.isFile() && matchesConfiguredArtifactPath(pre, schema)) {
            matched.add(pre);
          }
        } catch {}
      }
    }
    return matched.size;
  } catch {
    return 0;
  }
}
