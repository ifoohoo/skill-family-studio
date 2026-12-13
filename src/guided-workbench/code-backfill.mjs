// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// 存量代码仓确定性只读模块盘点器与零侵入本地覆盖台账（严禁修改目标仓源码，严禁使用 U+00B7）

import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { loadRepoSchemaSafe } from '../ecosystem/workspace-config.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import { inferDirFromPaths } from '../requirements-manager/downstream-render.mjs';
import { SKIP_TECH_SCAN_DIRS } from './profiles-stack.mjs';
import { existsNonSymlink } from '../requirements-manager/shared.mjs';

const MAX_BACKFILL_SCAN_FILES = 4000;
const DRILLDOWN_CONTAINER_DIRS = new Set(['scenes', 'packages', 'services', 'apps', 'modules', 'src', 'plugins']);
const SOURCE_EXTS = new Set(['.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.rs', '.java', '.html', '.css', '.vue', '.svelte']);
const SENSITIVE_BASENAME_RE = /^(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*)$|\.(?:pem|key|p12|pfx|jks|keystore)$|(?:secret|credential|password|private[_-]?key|token)/i;
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|e2e)\/.*\.(?:py|mjs|js|ts|tsx|jsx)$|(?:^|\/)test_[^/]+\.py$|_test\.py$|\.(?:test|spec)\.(?:mjs|js|ts|tsx|jsx)$/i;
const SAFE_MODULE_ID_RE = /^[A-Za-z0-9._/-]{1,120}$/;

const LEDGER_FILENAME = 'backfill-ledger.json';
const BACKFILL_SCAN_CACHE = new Map();

export function invalidateCodeBackfillCache(repoReal = null) {
  if (!repoReal) {
    BACKFILL_SCAN_CACHE.clear();
    return;
  }
  BACKFILL_SCAN_CACHE.delete(String(repoReal));
}

export function sanitizeBackfillModuleIds(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const s = String(item ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!s || s.length > 120 || s.startsWith('/') || s.includes('..') || s.includes('\0')) continue;
    if (!SAFE_MODULE_ID_RE.test(s)) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= 20) break;
  }
  return out;
}

export function isSensitiveBackfillPath(relPath) {
  const segs = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  return segs.some(seg => SENSITIVE_BASENAME_RE.test(seg));
}

function deriveModuleIdFromRelPath(relPath) {
  const parts = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 1) return '(root)';
  if (DRILLDOWN_CONTAINER_DIRS.has(parts[0]) && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

async function resolveLedgerFileDir({ workspaceRoot, homeDir = null, runtimeBaseDir = null }) {
  const layout = await resolveStudioRuntimeLayout({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
  });
  return layout.runtimeDir;
}

export async function readBackfillLedger({ workspaceRoot, repoId = 'default', homeDir = null, runtimeBaseDir = null } = {}) {
  if (!workspaceRoot) return {};
  try {
    const runtimeDir = await resolveLedgerFileDir({ workspaceRoot, homeDir, runtimeBaseDir });
    if (!(await existsNonSymlink(join(runtimeDir, LEDGER_FILENAME)))) return {};
    const raw = await readFileContained(runtimeDir, LEDGER_FILENAME, { encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    const byRepo = parsed?.repos?.[repoId];
    return byRepo && typeof byRepo === 'object' ? byRepo : {};
  } catch {
    return {};
  }
}

export async function recordBackfillLedgerCoverage({
  workspaceRoot,
  repoId = 'default',
  moduleIds = [],
  artifactIds = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const cleanMods = sanitizeBackfillModuleIds(moduleIds);
  const cleanArts = [...new Set((Array.isArray(artifactIds) ? artifactIds : []).map(x => String(x || '').trim()).filter(Boolean))];
  if (!workspaceRoot || cleanMods.length === 0 || cleanArts.length === 0) {
    return { updated: false, modules: [] };
  }
  const runtimeDir = await resolveLedgerFileDir({ workspaceRoot, homeDir, runtimeBaseDir });
  await mkdir(runtimeDir, { recursive: true });
  let doc = { schemaVersion: 1, repos: {} };
  try {
    if (await existsNonSymlink(join(runtimeDir, LEDGER_FILENAME))) {
      const raw = await readFileContained(runtimeDir, LEDGER_FILENAME, { encoding: 'utf8' });
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.repos && typeof parsed.repos === 'object') {
        doc = parsed;
      }
    }
  } catch {}
  if (!doc.repos[repoId] || typeof doc.repos[repoId] !== 'object') {
    doc.repos[repoId] = {};
  }
  const nowIso = new Date().toISOString();
  for (const modId of cleanMods) {
    const prev = doc.repos[repoId][modId] || { artifactIds: [] };
    const mergedIds = [...new Set([...(Array.isArray(prev.artifactIds) ? prev.artifactIds : []), ...cleanArts])];
    doc.repos[repoId][modId] = { artifactIds: mergedIds, updatedAt: nowIso };
  }
  await mkdir(dirname(join(runtimeDir, LEDGER_FILENAME)), { recursive: true });
  await writeFileAtomic(runtimeDir, LEDGER_FILENAME, `${JSON.stringify(doc, null, 2)}\n`);
  return { updated: true, modules: cleanMods, artifactIds: cleanArts };
}

export async function scanRepoCodeBackfill({
  repoReal,
  repoId = 'default',
  workspaceRoot = null,
  homeDir = null,
  runtimeBaseDir = null,
  graphNodes = [],
  graphEdges = [],
  force = false,
} = {}) {
  if (!repoReal) {
    return {
      ok: false,
      error: '缺少目标仓库根目录，无法开展代码模块盘点。',
    };
  }
  const realRoot = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const cacheKey = `${realRoot}::${repoId}`;
  const cached = !force ? BACKFILL_SCAN_CACHE.get(cacheKey) : null;
  if (cached && (Date.now() - cached.atMs) < 15000 && cached.nodeCount === (graphNodes?.length || 0)) {
    return cached.payload;
  }

  const hasConfig = await existsNonSymlink(join(realRoot, 'artifact-graph.config.yaml'));
  let schema = null;
  if (hasConfig) {
    const loaded = await loadRepoSchemaSafe(realRoot).catch(() => null);
    schema = loaded?.schema || null;
  }

  const modulesMap = new Map();
  let scannedCount = 0;
  let truncated = false;
  let totalSourceFiles = 0;
  let totalTestFiles = 0;

  const ensureMod = modId => {
    if (!modulesMap.has(modId)) {
      modulesMap.set(modId, {
        moduleId: modId,
        sourceCount: 0,
        testCount: 0,
        sampleSourceFiles: [],
        sampleTestFiles: [],
        coveredArtifactIds: new Set(),
      });
    }
    return modulesMap.get(modId);
  };

  async function walk(curAbs, depth = 0) {
    if (depth > 8 || scannedCount >= MAX_BACKFILL_SCAN_FILES) {
      if (scannedCount >= MAX_BACKFILL_SCAN_FILES) truncated = true;
      return;
    }
    let entries;
    try {
      entries = await readdir(curAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (scannedCount >= MAX_BACKFILL_SCAN_FILES) {
        truncated = true;
        return;
      }
      if (ent.isSymbolicLink()) continue;
      const name = ent.name;
      if (ent.isDirectory()) {
        if (SKIP_TECH_SCAN_DIRS.has(name) || name === 'artifacts' || name.startsWith('.')) continue;
        await walk(join(curAbs, name), depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const rel = relative(realRoot, join(curAbs, name)).split('\\').join('/');
      if (isSensitiveBackfillPath(rel)) continue;
      const ext = extname(name).toLowerCase();
      if (!SOURCE_EXTS.has(ext)) continue;
      scannedCount += 1;
      const modId = deriveModuleIdFromRelPath(rel);
      const bucket = ensureMod(modId);
      if (TEST_FILE_RE.test(rel)) {
        bucket.testCount += 1;
        totalTestFiles += 1;
        if (bucket.sampleTestFiles.length < 4) bucket.sampleTestFiles.push(rel);
      } else {
        bucket.sourceCount += 1;
        totalSourceFiles += 1;
        if (bucket.sampleSourceFiles.length < 6) bucket.sampleSourceFiles.push(rel);
      }
    }
  }

  await walk(realRoot, 0);

  // 现有图谱节点索引（过滤仅保留当前仍存活的非代码文档制品）
  const liveDocIds = new Set();
  const docNodes = [];
  for (const nd of Array.isArray(graphNodes) ? graphNodes : []) {
    if (!nd || nd.type === 'implementation' || nd.type === 'test') continue;
    const id = String(nd.code || nd.id || '').trim();
    if (id) {
      liveDocIds.add(id);
      docNodes.push(nd);
    }
  }

  // 合并零侵入本地覆盖台账（E1）
  const ledgerByMod = await readBackfillLedger({
    workspaceRoot: workspaceRoot || realRoot,
    repoId,
    homeDir,
    runtimeBaseDir,
  });
  for (const [modId, rec] of Object.entries(ledgerByMod)) {
    const bucket = modulesMap.get(modId);
    if (!bucket || !Array.isArray(rec?.artifactIds)) continue;
    for (const artId of rec.artifactIds) {
      if (liveDocIds.size === 0 || liveDocIds.has(artId)) {
        bucket.coveredArtifactIds.add(artId);
      }
    }
  }

  // 同时识别图谱里已经带源码注解 / 路径指向 / 边关系的覆盖关系
  const nodeByUid = new Map();
  for (const nd of Array.isArray(graphNodes) ? graphNodes : []) {
    if (nd?.uid) nodeByUid.set(nd.uid, nd);
  }
  for (const nd of Array.isArray(graphNodes) ? graphNodes : []) {
    if (!nd || (nd.type !== 'implementation' && nd.type !== 'test') || !nd.path) continue;
    const rel = String(nd.path).replace(/\\/g, '/');
    const modId = deriveModuleIdFromRelPath(rel);
    const bucket = modulesMap.get(modId);
    if (!bucket) continue;
    const refs = Array.isArray(nd.references) ? nd.references : [];
    for (const r of refs) {
      const targetId = String(r?.targetCode || r?.target || r || '').trim();
      if (targetId && liveDocIds.has(targetId)) {
        bucket.coveredArtifactIds.add(targetId);
      }
    }
  }
  for (const edge of Array.isArray(graphEdges) ? graphEdges : []) {
    const src = nodeByUid.get(edge?.from);
    const dst = nodeByUid.get(edge?.to);
    const codeNd = (src && (src.type === 'implementation' || src.type === 'test')) ? src
      : ((dst && (dst.type === 'implementation' || dst.type === 'test')) ? dst : null);
    const docNd = codeNd === src ? dst : src;
    if (!codeNd?.path || !docNd) continue;
    const docId = String(docNd.code || docNd.id || '').trim();
    if (!docId || !liveDocIds.has(docId)) continue;
    const bucket = modulesMap.get(deriveModuleIdFromRelPath(String(codeNd.path).replace(/\\/g, '/')));
    if (bucket) bucket.coveredArtifactIds.add(docId);
  }

  const modules = [...modulesMap.values()]
    .map(m => {
      const coveredIds = [...m.coveredArtifactIds].sort();
      return {
        moduleId: m.moduleId,
        sourceCount: m.sourceCount,
        testCount: m.testCount,
        sampleFiles: [...m.sampleSourceFiles, ...m.sampleTestFiles].slice(0, 8),
        coveredArtifactIds: coveredIds,
        coverageStatus: coveredIds.length > 0 ? 'covered' : 'uncovered',
      };
    })
    .sort((a, b) => (a.coverageStatus === b.coverageStatus ? (b.sourceCount + b.testCount) - (a.sourceCount + a.testCount) : (a.coverageStatus === 'uncovered' ? -1 : 1)));

  // B5：仅保留写盘目录位于 artifacts/ 下的 Markdown 制品类型（自动排除 skills/ 下的 agent_skill）
  const creatableTypes = [];
  const defaultSelected = new Set(['requirement', 'decision', 'spec', 'scenario']);
  if (schema?.types) {
    for (const [typeKey, cfg] of Object.entries(schema.types)) {
      if (typeKey === 'implementation' || typeKey === 'test') continue;
      const paths = Array.isArray(cfg?.paths) ? cfg.paths : [];
      if (!paths.some(p => /\.md$/i.test(String(p)))) continue;
      const dir = inferDirFromPaths(typeKey, paths);
      if (!dir.startsWith('artifacts/')) continue;
      creatableTypes.push({
        type: typeKey,
        displayName: cfg.displayName || typeKey,
        dir,
        defaultSelected: defaultSelected.has(typeKey),
      });
    }
  }

  const uncoveredModules = modules.filter(m => m.coverageStatus === 'uncovered').length;
  const coveredModules = modules.length - uncoveredModules;
  const allowedEdgesSummary = Array.isArray(schema?.allowedEdges)
    ? schema.allowedEdges
        .filter(e => e?.from && e?.to && e.from !== 'implementation' && e.from !== 'test')
        .slice(0, 24)
        .map(e => `${e.from} -> ${e.to}`)
    : [];

  const payload = {
    ok: true,
    configured: Boolean(hasConfig && schema),
    summary: {
      totalModules: modules.length,
      uncoveredModules,
      coveredModules,
      totalSourceFiles,
      totalTestFiles,
      existingArtifactCount: docNodes.length,
      truncated,
    },
    modules,
    creatableTypes,
    allowedEdgesSummary,
  };
  BACKFILL_SCAN_CACHE.set(cacheKey, { atMs: Date.now(), nodeCount: graphNodes?.length || 0, payload });
  return payload;
}
