// @feature STU005

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { cleanInlinePlain, extractArtifactBrief, sanitizePublicText } from './markdown-render.mjs';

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

const STUDIO_PKG_JSON_URL = new URL('../package.json', import.meta.url);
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

const UID_TYPE_LABELS = Object.freeze({
  story: '用户故事',
  lifecycle_story: '需求故事',
  lifecycle: '生命周期讲解',
  requirement: '需求总纲',
  feature: '详细设计',
  scenario: '验收场景',
  domain_model: '领域模型',
  design_doc: '架构设计',
  adr: '架构决策',
  implementation: '源码实现',
  test: '测试验证',
});

function inferCodeFromUid(uid, relPath) {
  const s = String(uid ?? '').trim();
  if (s.includes(':')) {
    const tail = s.split(':').slice(1).join(':').trim();
    if (tail && !tail.includes('/')) return tail;
  }
  const stem = relPath ? basename(String(relPath), extname(String(relPath))) : '';
  return stem || s || '';
}

function inferTypeLabelFromUid(uid, fallback = '受管制品') {
  const prefix = String(uid ?? '').split(':')[0];
  return UID_TYPE_LABELS[prefix] || fallback;
}

async function resolveEntityBriefContained(repoReal, relPath, { uid = '', fallbackTitle = '', defaultTypeLabel = '' } = {}, cache = new Map()) {
  const cleanRel = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const code = inferCodeFromUid(uid, cleanRel);
  const typeLabel = inferTypeLabelFromUid(uid, defaultTypeLabel || '受管制品');
  const cacheKey = `${repoReal || ''}::${cleanRel}::${uid || ''}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  let rawText = '';
  if (repoReal && cleanRel && !cleanRel.startsWith('/') && !cleanRel.split('/').includes('..')) {
    try {
      rawText = await readFileContained(repoReal, cleanRel, { encoding: 'utf8' });
    } catch {}
  }
  const brief = extractArtifactBrief({
    rawText,
    fallbackTitle: fallbackTitle || code || (cleanRel ? basename(cleanRel) : ''),
    code,
    typeLabel,
    path: cleanRel,
  });
  const res = {
    title: sanitizePublicText(brief.title || fallbackTitle || code || '未命名制品'),
    summary: brief.summary,
    code,
    typeLabel,
    path: cleanRel,
  };
  cache.set(cacheKey, res);
  return res;
}

const SKIP_SCAN_DIRS = new Set([
  '.git', 'node_modules', 'dist', '.artifact-graph', '.artifacts', '.runs',
  '.release-skill', '.cache', '.skill-family-studio', '.worktrees', '.tmp', 'target', 'site',
]);

async function existsFile(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

async function readJsonContainedSafe(repoReal, relPath) {
  try {
    const abs = await resolveContained(repoReal, relPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = await readFileContained(repoReal, relPath, { encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function sha256FilePrefixed(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return null;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const bytes = await readFileContained(repoReal, clean);
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  } catch {
    return null;
  }
}

export function globToRegExp(pattern) {
  const clean = String(pattern ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        if (clean[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      out += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const end = clean.indexOf('}', i + 1);
      if (end > i) {
        const parts = clean.slice(i + 1, end).split(',').map(p => p.replace(/[.+^${}()|[\]\\]/g, '\\$&'));
        out += `(?:${parts.join('|')})`;
        i = end + 1;
      } else {
        out += '\\{';
        i += 1;
      }
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  out += '$';
  return new RegExp(out);
}

async function listRepoFiles(repoReal) {
  const files = [];
  async function walk(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (SKIP_SCAN_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile()) files.push(relative(repoReal, full).split('\\').join('/'));
    }
  }
  await walk(repoReal);
  return files.sort();
}

async function resolveRelativeRepo(baseRepoReal, relRepoPath, catalog) {
  const raw = String(relRepoPath ?? '').trim();
  if (!raw || raw.includes('\0')) return null;
  const candidate = resolve(baseRepoReal, raw);
  let targetReal;
  try {
    targetReal = await realpath(candidate);
  } catch {
    return null;
  }
  if (catalog?.byId) {
    for (const rec of catalog.byId.values()) {
      if (rec.realPath === targetReal) {
        return { repoId: rec.id, name: rec.name, realPath: rec.realPath, inCatalog: true };
      }
    }
  }
  if (await existsFile(join(targetReal, 'artifact-graph.config.yaml'))) {
    return { repoId: null, name: targetReal.split('/').pop(), realPath: targetReal, inCatalog: false };
  }
  return null;
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isValidReceiptPayload(recJson) {
  if (!isPlainObject(recJson)) return false;
  if (recJson.ok === false || recJson.valid === false || recJson.passed === false) return false;
  if (recJson.status === 'failed' || recJson.overallStatus === 'failed' || recJson.overallStatus === 'blocked' || recJson.decision === 'FAIL') return false;
  if (recJson.verdict === 'FAIL' || recJson.verdict === 'failed') return false;
  if (recJson.summary && typeof recJson.summary === 'object' && Number(recJson.summary.failed || 0) > 0) return false;
  if (Array.isArray(recJson.failedIds) && recJson.failedIds.length > 0) return false;
  if (Array.isArray(recJson.notExecutedIds) && recJson.notExecutedIds.length > 0) return false;
  if (Array.isArray(recJson.openIds) && recJson.openIds.length > 0) return false;
  return true;
}

const PASSING_EXECUTION_DISPOSITIONS = new Set(['executed', 'reused', 'not-applicable']);
const ALLOWED_SFT_OVERALL_STATUSES = new Set(['all_required_passed', 'passed', 'passed_with_explicit_skips']);
const LEGACY_EXECUTION_RECEIPT_CANDIDATES = Object.freeze([
  '.runs/testing/results.json',
  'artifacts/tests/sft-test-receipt.json',
]);

async function inspectContainedFile(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return { status: 'unsafe', relPath: clean };
  }
  let abs;
  try {
    abs = await resolveContained(repoReal, clean);
  } catch {
    return { status: 'unsafe', relPath: clean };
  }
  let st;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing', relPath: clean };
    return { status: 'unsafe', relPath: clean };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { status: 'unsafe', relPath: clean };
  }
  try {
    const bytes = await readFileContained(repoReal, clean);
    return { status: 'ok', relPath: clean, bytes };
  } catch {
    return { status: 'unsafe', relPath: clean };
  }
}

async function verifyDigestRefContained(repoReal, ref) {
  if (!isPlainObject(ref) || typeof ref.path !== 'string' || typeof ref.sha256 !== 'string') {
    return false;
  }
  const expectedHex = ref.sha256.trim();
  if (!/^[a-f0-9]{64}$/.test(expectedHex)) return false;
  const actualPrefixed = await sha256FilePrefixed(repoReal, ref.path);
  return actualPrefixed === `sha256:${expectedHex}`;
}

async function evaluateSingleExecutionReceipt(targetRepoReal, rawDoc, requirementsInfo) {
  let doc = rawDoc;
  if (Array.isArray(doc) && doc.length > 0) {
    doc = doc[doc.length - 1];
  } else if (isPlainObject(doc) && Array.isArray(doc.runs) && doc.runs.length > 0) {
    doc = doc.runs[doc.runs.length - 1];
  }
  if (!isValidReceiptPayload(doc)) {
    return { ok: false, reason: 'receipt_failed' };
  }
  if (typeof doc.requirementsSha256 === 'string') {
    if (!requirementsInfo || doc.requirementsSha256.toLowerCase() !== requirementsInfo.rawSha256) {
      return { ok: false, reason: 'requirements_digest_mismatch' };
    }
  }

  // Format A: release-skill test-intake results ({ results: [...] })
  if (Array.isArray(doc.results)) {
    if (doc.results.length === 0) return { ok: false, reason: 'results_incomplete_or_failed' };
    const passedReqIds = new Set();
    let passedCount = 0;
    for (const entry of doc.results) {
      if (!isPlainObject(entry)) return { ok: false, reason: 'results_incomplete_or_failed' };
      const reqId = typeof entry.requirementId === 'string' ? entry.requirementId : '';
      const isOptional = entry.optional === true || (reqId !== '' && Boolean(requirementsInfo?.optionalIds.has(reqId)));
      const disposition = typeof entry.disposition === 'string' ? entry.disposition : '';
      const isPassed = PASSING_EXECUTION_DISPOSITIONS.has(disposition)
        && (entry.verdict === 'passed' || entry.passed === true);
      if (!isOptional && !isPassed) {
        return { ok: false, reason: 'results_incomplete_or_failed' };
      }
      if (isPassed) {
        passedCount += 1;
        if (reqId) passedReqIds.add(reqId);
      }
    }
    if (passedCount === 0) return { ok: false, reason: 'results_incomplete_or_failed' };
    if (requirementsInfo && !requirementsInfo.requiredIds.every(id => passedReqIds.has(id))) {
      return { ok: false, reason: 'results_incomplete_or_failed' };
    }
    return { ok: true, reason: 'requirements_results_passed' };
  }

  // Format B: skill-family-test run receipt ({ items: [...] })
  if (Array.isArray(doc.items)) {
    if (doc.items.length === 0) return { ok: false, reason: 'items_not_all_passed' };
    if (typeof doc.overallStatus === 'string' && !ALLOWED_SFT_OVERALL_STATUSES.has(doc.overallStatus)) {
      return { ok: false, reason: 'disallowed_overall_status' };
    }
    if (doc.overallStatus === undefined && doc.ok !== true) {
      return { ok: false, reason: 'missing_overall_status' };
    }
    if (doc.summary && (Number(doc.summary.notExecuted || 0) > 0 || Number(doc.summary.incompleteOrUncovered || 0) > 0)) {
      return { ok: false, reason: 'incomplete_execution' };
    }
    const coveredIds = new Set();
    let passedCount = 0;
    for (const item of doc.items) {
      if (!isPlainObject(item)) return { ok: false, reason: 'items_not_all_passed' };
      if (item.evidence !== undefined) {
        if (!Array.isArray(item.evidence)) return { ok: false, reason: 'invalid_evidence_list' };
        for (const ev of item.evidence) {
          if (!(await verifyDigestRefContained(targetRepoReal, ev))) {
            return { ok: false, reason: 'evidence_digest_mismatch' };
          }
        }
      }
      const reqId = typeof item.requirementId === 'string' ? item.requirementId : '';
      const itemId = typeof item.id === 'string' ? item.id : '';
      const isOptional = item.optional === true || (reqId !== '' && Boolean(requirementsInfo?.optionalIds.has(reqId)));
      const disposition = typeof item.disposition === 'string' ? item.disposition : '';
      const isPassed = PASSING_EXECUTION_DISPOSITIONS.has(disposition)
        && (item.verdict === 'passed' || item.passed === true);
      if (!isOptional && !isPassed) {
        return { ok: false, reason: 'items_not_all_passed' };
      }
      if (isPassed) {
        passedCount += 1;
        if (reqId) coveredIds.add(reqId);
        if (itemId) coveredIds.add(itemId);
      }
    }
    if (passedCount === 0) return { ok: false, reason: 'items_not_all_passed' };
    if (requirementsInfo && !requirementsInfo.requiredIds.every(id => coveredIds.has(id))) {
      return { ok: false, reason: 'missing_required_coverage' };
    }
    return { ok: true, reason: 'sft_run_receipt_passed' };
  }

  if (
    (!requirementsInfo || requirementsInfo.requiredIds.length === 0)
    && (doc.ok === true || doc.valid === true || doc.status === 'passed' || doc.overallStatus === 'passed' || doc.decision === 'PASS')
  ) {
    return { ok: true, reason: 'direct_receipt_passed' };
  }

  return { ok: false, reason: 'unrecognized_receipt_format' };
}

export async function inspectDownstreamExecutionReceipt(targetRepoReal) {
  let reqRelPath = '.release-skill/testing/requirements.json';
  let resultRelPath = '.runs/release-testing/results.json';

  const releaseCfg = await inspectContainedFile(targetRepoReal, '.release-skill/project.yaml');
  if (releaseCfg.status === 'unsafe') {
    return { passed: false, receiptPath: '.release-skill/project.yaml', reason: 'unsafe_project_yaml' };
  }
  if (releaseCfg.status === 'ok') {
    try {
      const loadedYaml = parseYaml(releaseCfg.bytes.toString('utf8'));
      if (isPlainObject(loadedYaml) && isPlainObject(loadedYaml.testIntake)) {
        if (typeof loadedYaml.testIntake.requirementsFile === 'string' && loadedYaml.testIntake.requirementsFile.trim()) {
          reqRelPath = loadedYaml.testIntake.requirementsFile.trim();
        }
        if (typeof loadedYaml.testIntake.resultFile === 'string' && loadedYaml.testIntake.resultFile.trim()) {
          resultRelPath = loadedYaml.testIntake.resultFile.trim();
        }
      }
    } catch {
      return { passed: false, receiptPath: '.release-skill/project.yaml', reason: 'invalid_project_yaml' };
    }
  }

  let requirementsInfo = null;
  const reqFile = await inspectContainedFile(targetRepoReal, reqRelPath);
  if (reqFile.status === 'unsafe') {
    return { passed: false, receiptPath: reqRelPath, reason: 'unsafe_requirements_file' };
  }
  if (reqFile.status === 'ok') {
    let reqParsed;
    try {
      reqParsed = JSON.parse(reqFile.bytes.toString('utf8'));
    } catch {
      return { passed: false, receiptPath: reqRelPath, reason: 'invalid_requirements_manifest' };
    }
    if (!isPlainObject(reqParsed) || !Array.isArray(reqParsed.requirements) || reqParsed.requirements.length === 0) {
      return { passed: false, receiptPath: reqRelPath, reason: 'invalid_requirements_manifest' };
    }
    const requiredIds = [];
    const optionalIds = new Set();
    for (const entry of reqParsed.requirements) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
        return { passed: false, receiptPath: reqRelPath, reason: 'invalid_requirements_manifest' };
      }
      for (const field of ['source', 'criterion']) {
        if (entry[field] !== undefined && !(await verifyDigestRefContained(targetRepoReal, entry[field]))) {
          return { passed: false, receiptPath: reqRelPath, reason: 'requirements_ref_digest_mismatch' };
        }
      }
      const id = entry.id.trim();
      if (entry.optional === true) optionalIds.add(id);
      else requiredIds.push(id);
    }
    requirementsInfo = {
      rawSha256: createHash('sha256').update(reqFile.bytes).digest('hex'),
      requiredIds,
      optionalIds,
    };
  }

  const primaryCandidates = Array.from(new Set([resultRelPath, 'artifacts/tests/sft-runs.json']));
  const foundReceipts = [];
  for (const rel of primaryCandidates) {
    const candidate = await inspectContainedFile(targetRepoReal, rel);
    if (candidate.status === 'unsafe') {
      return { passed: false, receiptPath: rel, reason: 'unsafe_receipt_file' };
    }
    if (candidate.status === 'ok') {
      try {
        foundReceipts.push({ relPath: candidate.relPath, json: JSON.parse(candidate.bytes.toString('utf8')) });
      } catch {
        return { passed: false, receiptPath: rel, reason: 'invalid_receipt_json' };
      }
    }
  }

  if (foundReceipts.length === 0) {
    for (const rel of LEGACY_EXECUTION_RECEIPT_CANDIDATES) {
      const candidate = await inspectContainedFile(targetRepoReal, rel);
      if (candidate.status === 'unsafe') {
        return { passed: false, receiptPath: rel, reason: 'unsafe_receipt_file' };
      }
      if (candidate.status === 'ok') {
        try {
          foundReceipts.push({ relPath: candidate.relPath, json: JSON.parse(candidate.bytes.toString('utf8')) });
        } catch {
          return { passed: false, receiptPath: rel, reason: 'invalid_receipt_json' };
        }
      }
    }
  }

  if (foundReceipts.length === 0) {
    return { passed: false, receiptPath: null, reason: 'no_execution_receipt' };
  }

  let lastReason = 'sft_run_receipt_passed';
  for (const item of foundReceipts) {
    const evalRes = await evaluateSingleExecutionReceipt(targetRepoReal, item.json, requirementsInfo);
    if (!evalRes.ok) {
      return { passed: false, receiptPath: item.relPath, reason: evalRes.reason };
    }
    lastReason = evalRes.reason;
  }

  const preferred = foundReceipts.find(r => r.relPath === 'artifacts/tests/sft-runs.json') || foundReceipts[0];
  return { passed: true, receiptPath: preferred.relPath, reason: lastReason };
}

export async function inspectDownstreamLockFreshness(targetRepoReal, verifiedReceiptPath = null) {
  if (verifiedReceiptPath) {
    const recJson = await readJsonContainedSafe(targetRepoReal, verifiedReceiptPath);
    if (isValidReceiptPayload(recJson)) {
      return {
        fresh: true,
        hasCodeLocks: true,
        hasFreshImplements: true,
        hasFreshVerifies: true,
        executionVerified: true,
        receiptPath: verifiedReceiptPath,
        lockTier: 'verified_satisfied',
        mode: 'receipt',
        issueCount: 0,
      };
    }
    return {
      fresh: false,
      hasCodeLocks: false,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      executionVerified: false,
      receiptPath: verifiedReceiptPath,
      lockTier: 'in_progress',
      mode: 'receipt_invalid',
      issueCount: 1,
    };
  }
  const lockJson = await readJsonContainedSafe(targetRepoReal, VERSION_LOCK_PATH);
  if (!lockJson) {
    return {
      fresh: false,
      hasCodeLocks: false,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      executionVerified: false,
      receiptPath: null,
      lockTier: 'in_progress',
      mode: 'missing_lock_file',
      issueCount: 1,
    };
  }
  const locks = Array.isArray(lockJson.locks) ? lockJson.locks : [];
  if (locks.length === 0) {
    return {
      fresh: false,
      hasCodeLocks: false,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      executionVerified: false,
      receiptPath: null,
      lockTier: 'in_progress',
      mode: 'empty_code_locks',
      issueCount: 1,
    };
  }
  const hasValidHashRef = ref => Boolean(
    ref && typeof ref === 'object'
    && typeof ref.path === 'string' && ref.path.trim()
    && typeof ref.contentHash === 'string' && ref.contentHash.trim(),
  );
  const verifyHashRef = async ref => {
    if (!hasValidHashRef(ref)) return false;
    const h = await sha256FilePrefixed(targetRepoReal, ref.path);
    return h === ref.contentHash;
  };
  let staleCount = 0;
  let hasFreshImplements = false;
  let hasFreshVerifies = false;
  for (const lk of locks) {
    if (!lk || typeof lk !== 'object') {
      staleCount += 1;
      continue;
    }
    if (!(await verifyHashRef(lk.artifact)) || !(await verifyHashRef(lk.source))) {
      staleCount += 1;
      continue;
    }
    if (lk.verifiedBy !== undefined && !Array.isArray(lk.verifiedBy)) {
      staleCount += 1;
      continue;
    }
    const verifiedBy = Array.isArray(lk.verifiedBy) ? lk.verifiedBy : [];
    let verifiedByAllFresh = true;
    for (const vb of verifiedBy) {
      if (!(await verifyHashRef(vb))) {
        verifiedByAllFresh = false;
        break;
      }
    }
    if (!verifiedByAllFresh) {
      staleCount += 1;
      continue;
    }
    if (lk.kind === 'implements') {
      hasFreshImplements = true;
      if (verifiedBy.length > 0) hasFreshVerifies = true;
    } else if (lk.kind === 'verifies') {
      hasFreshVerifies = true;
    } else {
      staleCount += 1;
    }
  }
  const hasCodeLocks = hasFreshImplements && hasFreshVerifies;
  const fresh = staleCount === 0 && hasCodeLocks;
  const missingKinds = (hasFreshImplements ? 0 : 1) + (hasFreshVerifies ? 0 : 1);
  const execReceipt = fresh ? await inspectDownstreamExecutionReceipt(targetRepoReal) : { passed: false, receiptPath: null };
  const executionVerified = Boolean(fresh && execReceipt.passed);
  const lockTier = !fresh ? 'in_progress' : (executionVerified ? 'verified_satisfied' : 'traceability_locked');
  return {
    fresh,
    hasCodeLocks,
    hasFreshImplements,
    hasFreshVerifies,
    executionVerified,
    receiptPath: execReceipt.receiptPath,
    lockTier,
    mode: !hasCodeLocks ? 'incomplete_code_locks' : (executionVerified ? 'code_locks_and_receipt' : 'code_locks'),
    issueCount: staleCount + missingKinds,
  };
}

export async function inspectInternalCodeLocks(repoReal) {
  let implSurface = { entryGlobs: [], excludeGlobs: ['**/*.test.*', '**/dist/**'], requireCodeLocks: false };
  try {
    const rawYaml = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
    const parsed = parseYaml(rawYaml);
    if (parsed?.implementationSurface && typeof parsed.implementationSurface === 'object') {
      const cfg = parsed.implementationSurface;
      implSurface = {
        entryGlobs: Array.isArray(cfg.entryGlobs) ? cfg.entryGlobs.map(String) : [],
        excludeGlobs: Array.isArray(cfg.excludeGlobs) ? cfg.excludeGlobs.map(String) : ['**/*.test.*', '**/dist/**'],
        requireCodeLocks: Boolean(cfg.requireCodeLocks),
      };
    }
  } catch {}

  const lockJson = await readJsonContainedSafe(repoReal, VERSION_LOCK_PATH);
  const locks = Array.isArray(lockJson?.locks) ? lockJson.locks : [];
  const relLocks = Array.isArray(lockJson?.artifactRelations) ? lockJson.artifactRelations : [];

  const claimedSources = new Set();
  const implementsLocks = [];
  const verifiesLocks = [];
  const drifts = [];

  for (const lk of locks) {
    if (lk?.source?.path) claimedSources.add(lk.source.path);
    for (const vb of lk?.verifiedBy ?? []) {
      if (vb?.path) claimedSources.add(vb.path);
    }
    if (lk?.kind === 'verifies') verifiesLocks.push(lk);
    else implementsLocks.push(lk);

    if (lk?.artifact?.path && lk?.artifact?.contentHash) {
      const cur = await sha256FilePrefixed(repoReal, lk.artifact.path);
      if (cur !== lk.artifact.contentHash) {
        drifts.push({ code: 'artifact_changed', path: lk.artifact.path, edgeId: lk.edgeId });
      }
    }
    if (lk?.source?.path && lk?.source?.contentHash) {
      const cur = await sha256FilePrefixed(repoReal, lk.source.path);
      if (cur !== lk.source.contentHash) {
        drifts.push({ code: 'source_changed', path: lk.source.path, edgeId: lk.edgeId });
      }
    }
  }

  let matchedEntries = [];
  let unclaimedEntries = [];
  if (implSurface.entryGlobs.length > 0) {
    const incRes = implSurface.entryGlobs.map(globToRegExp);
    const excRes = implSurface.excludeGlobs.map(globToRegExp);
    const allFiles = await listRepoFiles(repoReal);
    matchedEntries = allFiles.filter(f => incRes.some(r => r.test(f)) && !excRes.some(r => r.test(f)));
    unclaimedEntries = matchedEntries.filter(f => !claimedSources.has(f));
  }

  const briefCache = new Map();
  const unclaimedEntryDetails = [];
  for (const rel of unclaimedEntries) {
    const brief = await resolveEntityBriefContained(repoReal, rel, { defaultTypeLabel: '源码入口' }, briefCache);
    unclaimedEntryDetails.push({
      path: rel,
      code: '',
      rawCode: basename(rel),
      title: sanitizePublicText(brief.title || basename(rel)),
      summary: brief.summary.startsWith('查看')
        ? '属于实现边界清单内的受管源码入口，当前尚未建立版本锁绑定。'
        : brief.summary,
      typeLabel: '待绑定源码入口',
    });
  }
  const driftDetails = [];
  for (const d of drifts) {
    const brief = await resolveEntityBriefContained(repoReal, d.path, { defaultTypeLabel: d.code === 'artifact_changed' ? '受管制品' : '源码实现' }, briefCache);
    driftDetails.push({
      ...d,
      code: '',
      driftKind: d.code,
      title: sanitizePublicText(brief.title || basename(String(d.path || ''))),
      summary: brief.summary,
      typeLabel: d.code === 'artifact_changed' ? '文档内容已更新' : '实现代码已更新',
    });
  }

  const missingRequiredCodeLocks = implSurface.requireCodeLocks && locks.length === 0;
  const healthy = !missingRequiredCodeLocks && unclaimedEntries.length === 0 && drifts.length === 0;

  return {
    lockPresent: Boolean(lockJson),
    requireCodeLocks: implSurface.requireCodeLocks,
    entryGlobsCount: implSurface.entryGlobs.length,
    matchedEntriesCount: matchedEntries.length,
    totalCodeLocks: locks.length,
    implementsCount: implementsLocks.length,
    verifiesCount: verifiesLocks.length,
    relationLocksCount: relLocks.length,
    unclaimedEntries,
    unclaimedEntryDetails,
    drifts,
    driftDetails,
    missingRequiredCodeLocks,
    healthy,
  };
}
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

export async function inspectPortfolioAllocations(repoReal, catalog) {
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

export async function inspectUpstreamBindings(repoReal, catalog) {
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

export async function inspectRepoAlignment(record, catalog) {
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
