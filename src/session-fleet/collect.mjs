// @feature STU006
// @feature STU003
// 外部 IDE 只读编队聚合入口：缓存、跨宿主保底配额裁剪与脱敏后处理

import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { buildSandboxFleetSample } from './sandbox.mjs';
import {
  createRepoMatcher,
  scanAntigravityFamilies,
  scanClaudeFamilies,
  scanCodexFamilies,
  scanKimiFamilies,
  scanLocalFleetSnapshots,
} from './scanners.mjs';
import {
  FLEET_DATA_SOURCE_ROLE,
  HOST_ZH,
  cleanFleetTitleText,
  enrichSummaryText,
  extractDistinctFollowup,
  sanitizeFleetText,
} from './shared.mjs';

let fleetCache = { key: '', at: 0, result: null };

function selectQuotaFamilies(families, strictCurrentRepoOnly) {
  // 多智能体协作编队优先，跨宿主保底配额防止单宿主挤出其他宿主（Claude / Codex / Kimi）编队
  const scopedFamilies = strictCurrentRepoOnly
    ? families.filter(f => f && (f.host === 'sandbox' || f.host === 'local' || f._matchedCurrentRoot))
    : families;
  const isMultiAgent = f => (f.agents?.length || 0) > 1 || (f.delegations?.length || 0) > 0;
  const compareFamily = (a, b) => {
    if (a.host === 'sandbox' && b.host !== 'sandbox') return -1;
    if (b.host === 'sandbox' && a.host !== 'sandbox') return 1;
    const am = isMultiAgent(a), bm = isMultiAgent(b);
    if (am !== bm) return am ? -1 : 1;
    if (Boolean(a.repoMatched) !== Boolean(b.repoMatched)) return a.repoMatched ? -1 : 1;
    if (Boolean(a._matchedCurrentRoot) !== Boolean(b._matchedCurrentRoot)) return a._matchedCurrentRoot ? -1 : 1;
    return Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0);
  };
  scopedFamilies.sort(compareFamily);

  const MAX_RETURNED = 32;
  const PER_HOST_RESERVE = 4;
  const selected = [];
  const pickedIds = new Set();
  const pushFam = fam => {
    if (!fam || pickedIds.has(fam.id) || selected.length >= MAX_RETURNED) return;
    pickedIds.add(fam.id);
    selected.push(fam);
  };

  for (const fam of scopedFamilies) {
    if (fam.host === 'sandbox') pushFam(fam);
  }
  const hostCounts = new Map();
  for (const hostName of ['claude', 'codex', 'kimi-code', 'antigravity', 'local']) {
    for (const fam of scopedFamilies) {
      if (fam.host !== hostName) continue;
      const cur = hostCounts.get(hostName) || 0;
      if (cur >= PER_HOST_RESERVE) break;
      pushFam(fam);
      hostCounts.set(hostName, cur + 1);
    }
  }
  for (const fam of scopedFamilies) {
    if (selected.length >= MAX_RETURNED) break;
    pushFam(fam);
  }
  selected.sort(compareFamily);
  return selected;
}

function enrichCollectedFamilies(selected, rootReal, knownRepos) {
  const relativizeOrSanitizeWritePath = rawPath => {
    const norm = String(rawPath ?? '').replace(/\\+/g, '/').trim();
    if (!norm) return '';
    if (norm === rootReal) return '';
    if (norm.startsWith(`${rootReal}/`)) {
      return norm.slice(rootReal.length + 1);
    }
    for (const kr of knownRepos) {
      if (norm.startsWith(`${kr.realPath}/`)) {
        return `${kr.name}/${norm.slice(kr.realPath.length + 1)}`;
      }
    }
    return isAbsolute(norm) ? sanitizeFleetText(norm) : norm;
  };

  for (const fam of selected) {
    delete fam._rawCwd;
    delete fam._matchedCurrentRoot;
    delete fam._matchedCwd;
    delete fam._matchedWorkspaceRoot;
    const coord = (fam.agents || []).find(a => !a.parentId) || fam.agents?.[0];
    const cleanTitle = cleanFleetTitleText(fam.title) || enrichSummaryText(fam.title, `${HOST_ZH[fam.host] || fam.host} 会话编队`);
    fam.title = cleanTitle.length > 56 ? `${cleanTitle.slice(0, 52).replace(/\*{1,2}$/, '').trim()}…` : cleanTitle;
    const totalTok = fam.summary?.totalTokens || 0;
    const delCnt = fam.summary?.totalDelegations ?? (fam.delegations?.length || 0);
    const fallbackBrief = `${HOST_ZH[fam.host] || fam.host} 协作编队 | 共 ${fam.agents?.length || 0} 个会话、${delCnt} 次任务委派${totalTok > 0 ? `，累计 ${totalTok.toLocaleString()} Tokens` : ''}。`;
    fam.briefSummary = extractDistinctFollowup(coord?.prompt || '', fam.title, fallbackBrief);
    for (const a of fam.agents || []) {
      a.name = cleanFleetTitleText(a.name) || a.id;
      a.duty = cleanFleetTitleText(a.duty) || a.name;
      const aFallback = `${a.executionMode || '会话节点'} | ${a.steps || 0} 步`;
      a.briefSummary = extractDistinctFollowup(a.prompt || '', a.name, aFallback);
      if (Array.isArray(a.writePaths)) {
        a.writePaths = [...new Set(a.writePaths.map(relativizeOrSanitizeWritePath).filter(Boolean))];
      }
    }
    for (const d of fam.delegations || []) {
      d.label = cleanFleetTitleText(d.label) || '子任务委派';
    }
    for (const ev of fam.events || []) {
      ev.summary = cleanFleetTitleText(ev.summary);
      ev.duty = cleanFleetTitleText(ev.duty);
    }
  }
}

export async function collectSessionFleet({
  root = '.',
  catalog = null,
  sandboxActive = false,
  maxAntigravityDirs = 60,
  hostHomeDir = null,
  env = process.env,
  strictCurrentRepoOnly = false,
} = {}) {
  const hostHome = hostHomeDir || env?.STUDIO_HOST_HOME_DIR || env?.HOME || homedir();
  const rootReal = await realpath(root).catch(() => resolve(String(root || '.')));
  const rootName = basename(rootReal);
  const brainDir = env?.STUDIO_ANTIGRAVITY_BRAIN_DIR || join(hostHome, '.gemini', 'antigravity', 'brain');
  const claudeDir = env?.STUDIO_CLAUDE_PROJECTS_DIR || join(hostHome, '.claude', 'projects');
  const codexDir = env?.STUDIO_CODEX_SESSIONS_DIR || join(hostHome, '.codex', 'sessions');
  const hasExplicitCustomDirsWithoutHome = !hostHomeDir
    && !env?.STUDIO_HOST_HOME_DIR
    && !env?.HOME
    && Boolean(env?.STUDIO_ANTIGRAVITY_BRAIN_DIR || env?.STUDIO_CLAUDE_PROJECTS_DIR || env?.STUDIO_CODEX_SESSIONS_DIR);
  const kimiDirs = env?.STUDIO_KIMI_SESSIONS_DIR
    ? [env.STUDIO_KIMI_SESSIONS_DIR]
    : (hasExplicitCustomDirsWithoutHome ? [] : [join(hostHome, '.kimi-code', 'sessions'), join(hostHome, '.kimi', 'sessions')]);

  const localFleetDir = join(rootReal, '.skill-family-studio', 'fleet');
  const cacheKey = `${rootReal}|${hostHome}|${sandboxActive ? '1' : '0'}|${strictCurrentRepoOnly ? '1' : '0'}|${maxAntigravityDirs}|${brainDir}|${claudeDir}|${codexDir}|${kimiDirs.join(',')}`;
  if (!sandboxActive && fleetCache.key === cacheKey && Date.now() - fleetCache.at < 5000 && fleetCache.result) {
    return fleetCache.result;
  }

  const knownRepos = [
    { name: rootName, realPath: rootReal, isCurrentRoot: true },
    ...(catalog?.repos || [])
      .filter(r => r && (r.realPath || r.path))
      .map(r => ({
        name: r.name || basename(String(r.realPath || r.path)),
        realPath: resolve(String(r.realPath || r.path)),
        isCurrentRoot: resolve(String(r.realPath || r.path)) === rootReal,
      })),
  ].sort((a, b) => b.realPath.length - a.realPath.length);
  const repoNames = new Set([basename(root), rootName, ...(catalog?.repos || []).map(r => r.name)].filter(Boolean));
  const evaluateRepoMatch = createRepoMatcher({ root, rootReal, rootName, knownRepos, repoNames });

  const families = [];
  const sourcesScanned = { antigravity: 0, claude: 0, codex: 0, kimi: 0, local: 0 };

  if (sandboxActive) {
    families.push(buildSandboxFleetSample());
  }

  await scanAntigravityFamilies({ brainDir, maxAntigravityDirs, evaluateRepoMatch, families, sourcesScanned });
  await scanClaudeFamilies({ claudeDir, root, rootName, repoNames, evaluateRepoMatch, families, sourcesScanned });
  await scanCodexFamilies({ codexDir, evaluateRepoMatch, families, sourcesScanned });
  await scanKimiFamilies({ kimiDirs, evaluateRepoMatch, families, sourcesScanned });
  await scanLocalFleetSnapshots({ localFleetDir, rootName, evaluateRepoMatch, families, sourcesScanned });

  const selected = selectQuotaFamilies(families, strictCurrentRepoOnly);
  enrichCollectedFamilies(selected, rootReal, knownRepos);

  const result = {
    schemaVersion: 1,
    ok: true,
    dataSourceRole: FLEET_DATA_SOURCE_ROLE,
    readOnlyExternalFleet: true,
    generatedAt: new Date().toISOString(),
    sourcesScanned,
    totalDiscoveredFamilies: families.length,
    familiesCount: selected.length,
    families: selected,
  };
  if (!sandboxActive) fleetCache = { key: cacheKey, at: Date.now(), result };
  return result;
}
