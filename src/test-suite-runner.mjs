// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  computePathDigest,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './runtime-store.mjs';

const TEST_FILE_EXT_RE = /\.test\.(?:mjs|cjs|js|ts)$/i;
const DISCOVERABLE_TEST_EXT_RE = /\.test\.mjs$/i;
const SKIP_FINGERPRINT_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.artifact-graph',
  '.artifacts',
  '.runs',
  '.evidence',
  '.release-skill',
  '.cache',
  '.skill-family-studio',
  '.worktrees',
  '.tmp',
  'eval-vault',
  'private-samples',
  'runtime',
  'appdata',
  'build-env',
  'target',
]);

const SMALL_HASH_MAX_BYTES = 512 * 1024;
const SOURCE_ROOT_DIRS = ['src', 'test', 'artifacts', 'skills', 'scripts', 'artifact-profiles'];
const SOURCE_ROOT_FILES = ['artifact-graph.config.yaml', 'package.json', 'agent-methods.yaml'];

function makeHttpError(statusCode, message, code = null) {
  return Object.assign(new Error(message), {
    statusCode,
    ...(code ? { code } : {}),
  });
}

function isInsideBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

function splitQualifiedTargetIdLocal(qualifiedTarget) {
  const s = String(qualifiedTarget ?? '');
  const m = /^repo:([^:]+):(.+)$/.exec(s);
  if (m) return { repoId: m[1], rawTarget: m[2] };
  const eco = /^eco:([^:]+):(.+)$/.exec(s);
  if (eco) return { repoId: eco[1], rawTarget: eco[2] };
  return { repoId: null, rawTarget: s };
}

async function resolveCommandExecutable(binName, envPath) {
  const dirs = String(envPath || '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, binName);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try next PATH entry
    }
  }
  return null;
}

async function buildFileFingerprintRow(baseReal, fullPath, st) {
  const rel = relative(baseReal, fullPath).split('\\').join('/');
  if (Number(st.size) <= SMALL_HASH_MAX_BYTES) {
    try {
      const buf = await readFile(fullPath);
      const sha = createHash('sha256').update(buf).digest('hex');
      return { rel, line: `${rel}\0${st.size}\0${sha}` };
    } catch {}
  }
  return { rel, line: `${rel}\0${st.size}\0${st.mtimeNs}\0${st.ctimeNs}` };
}

async function collectFilesIntoMap(baseReal, rootRelDir, rowMap) {
  const startAbs = join(baseReal, rootRelDir);
  let startSt;
  try {
    startSt = await lstat(startAbs);
  } catch {
    return;
  }
  if (startSt.isSymbolicLink() || !startSt.isDirectory()) return;
  let startReal;
  try {
    startReal = await realpath(startAbs);
  } catch {
    return;
  }
  if (!isInsideBase(baseReal, startReal)) return;

  const walk = async absDir => {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_FINGERPRINT_DIRS.has(ent.name)) continue;
      if (ent.isSymbolicLink()) continue;
      const full = join(absDir, ent.name);
      let st;
      try {
        st = await lstat(full, { bigint: true });
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile()) {
        const entry = await buildFileFingerprintRow(baseReal, full, st);
        rowMap.set(entry.rel, entry.line);
      }
    }
  };
  await walk(startReal);
}

async function collectExactFileIntoMap(baseReal, relFile, rowMap) {
  const full = join(baseReal, relFile);
  let st;
  try {
    st = await lstat(full, { bigint: true });
  } catch {
    return;
  }
  if (st.isSymbolicLink() || !st.isFile()) return;
  let fileReal;
  try {
    fileReal = await realpath(full);
  } catch {
    return;
  }
  if (!isInsideBase(baseReal, fileReal)) return;
  const entry = await buildFileFingerprintRow(baseReal, fileReal, st);
  rowMap.set(entry.rel, entry.line);
}

async function collectRootTreeDigests(rootReal, rowMap) {
  for (const relRoot of SOURCE_ROOT_DIRS) {
    await collectFilesIntoMap(rootReal, relRoot, rowMap);
  }
  for (const relFile of SOURCE_ROOT_FILES) {
    await collectExactFileIntoMap(rootReal, relFile, rowMap);
  }

  try {
    const pkgDir = join(rootReal, 'packages');
    const pkgSt = await lstat(pkgDir);
    if (!pkgSt.isSymbolicLink() && pkgSt.isDirectory()) {
      const ents = await readdir(pkgDir, { withFileTypes: true });
      for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        for (const sub of ['src', 'test', 'skills', 'scripts', 'artifact-profiles']) {
          await collectFilesIntoMap(rootReal, `packages/${ent.name}/${sub}`, rowMap);
        }
        await collectExactFileIntoMap(rootReal, `packages/${ent.name}/package.json`, rowMap);
      }
    }
  } catch {}
}

/**
 * 计算目标仓库源码、技能、脚本、配置与可选 v2 草稿叠加层的确定性轻量指纹。
 */
export async function computeSourceFingerprint(repoPath, { draftFilesOverlayDir = null } = {}) {
  const repoReal = await realpath(resolve(String(repoPath || '.'))).catch(() => resolve(String(repoPath || '.')));
  const rowMap = new Map();
  await collectRootTreeDigests(repoReal, rowMap);

  if (draftFilesOverlayDir) {
    const overlayReal = await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null);
    if (overlayReal) {
      await collectRootTreeDigests(overlayReal, rowMap);
    }
  }

  const lines = [...rowMap.values()].sort();
  const hash = createHash('sha256');
  for (const line of lines) {
    hash.update(line, 'utf8');
    hash.update('\n', 'utf8');
  }
  return `sha256:${hash.digest('hex')}`;
}

async function readJsonSafeNoFollow(baseDir, filePath) {
  try {
    if (baseDir) {
      await assertSafePathWithinBase(baseDir, filePath);
    }
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function collectDraftOverlayDigest(overlayDir) {
  if (!overlayDir) return null;
  const resolved = resolve(String(overlayDir));
  const st = await lstat(resolved).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  const rowMap = new Map();
  const walkAll = async absDir => {
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_FINGERPRINT_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
      const full = join(absDir, ent.name);
      const fst = await lstat(full, { bigint: true }).catch(() => null);
      if (!fst || fst.isSymbolicLink()) continue;
      if (fst.isDirectory()) await walkAll(full);
      else if (fst.isFile()) {
        const entry = await buildFileFingerprintRow(resolved, full, fst);
        rowMap.set(entry.rel, entry.line);
      }
    }
  };
  await walkAll(resolved);
  const hash = createHash('sha256');
  for (const line of [...rowMap.values()].sort()) {
    hash.update(line, 'utf8');
    hash.update('\n', 'utf8');
  }
  return `sha256:${hash.digest('hex')}`;
}

function buildSlicedReviewsPayload(reviewsDoc, matchRepoIds, strictQualified = false) {
  if (!reviewsDoc || typeof reviewsDoc !== 'object') {
    return { decisions: {}, annotations: [] };
  }
  const decisions = {};
  const rawDecs = reviewsDoc.decisions && typeof reviewsDoc.decisions === 'object' ? reviewsDoc.decisions : {};
  for (const k of Object.keys(rawDecs).sort()) {
    const { repoId: keyRepoId } = splitQualifiedTargetIdLocal(k);
    if (keyRepoId !== null) {
      if (!matchRepoIds.has(keyRepoId)) continue;
    } else if (strictQualified) {
      // 在带显式 repoId 的多仓共享台账中，未限定前缀条目不串入子仓
      continue;
    }
    const val = rawDecs[k];
    decisions[k] = val && typeof val === 'object'
      ? {
          status: val.status ?? 'pending',
          dispositionIntent: val.dispositionIntent ?? '',
          note: val.note ?? '',
        }
      : val;
  }

  const annotations = [];
  for (const ann of Array.isArray(reviewsDoc.annotations) ? reviewsDoc.annotations : []) {
    if (!ann || typeof ann !== 'object') continue;
    const { repoId: annRepoId } = splitQualifiedTargetIdLocal(ann.target);
    if (annRepoId !== null) {
      if (!matchRepoIds.has(annRepoId)) continue;
    } else if (strictQualified) {
      continue;
    }
    annotations.push({
      id: ann.id ?? null,
      target: ann.target ?? '',
      anchor: ann.anchor ?? null,
      body: ann.body ?? '',
      resolved: Boolean(ann.resolved),
    });
  }
  annotations.sort((a, b) => String(a.id || a.target).localeCompare(String(b.id || b.target)));
  return { decisions, annotations };
}

function buildSlicedRequirementsPayload(ledgerDoc, targetRepoDigest) {
  const bucket = ledgerDoc?.repos?.[targetRepoDigest];
  if (!bucket || typeof bucket !== 'object') {
    return { items: [], overrides: {} };
  }
  const items = (Array.isArray(bucket.items) ? bucket.items : [])
    .map(item => ({
      id: item?.id ?? '',
      title: item?.title ?? '',
      status: item?.status ?? '',
      disposition: item?.disposition ?? '',
      mergedInto: item?.mergedInto ?? null,
      openQuestions: Array.isArray(item?.openQuestions) ? item.openQuestions : [],
    }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const overrides = {};
  if (bucket.overrides && typeof bucket.overrides === 'object') {
    for (const k of Object.keys(bucket.overrides).sort()) {
      const ov = bucket.overrides[k];
      overrides[k] = ov && typeof ov === 'object'
        ? {
            disposition: ov.disposition ?? '',
            dispositionNote: ov.dispositionNote ?? '',
            mergedInto: ov.mergedInto ?? null,
          }
        : ov;
    }
  }
  return { items, overrides };
}

/**
 * 计算按仓、按轨道严格切片的复合验证指纹及各组成摘要详情（确保修改 B 仓绝不影响 A 仓指纹）。
 */
export async function computeRepoCompositeFingerprintDetails({
  repoRoot = '.',
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  reviewsPath = null,
  track = 'release',
  sliceId = null,
  draftFilesOverlayDir = null,
} = {}) {
  const repoReal = await realpath(resolve(String(repoRoot || '.'))).catch(() => resolve(String(repoRoot || '.')));
  const targetRepoDigest = computePathDigest(repoReal);
  const resolvedRepoId = repoId ? String(repoId).trim() : null;
  const cleanTrack = track === 'draft' ? 'draft' : 'release';
  const normSliceId = sliceId ? normalizeSliceId(sliceId) : null;

  const layout = await resolveStudioRuntimeLayout({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
  });

  let effectiveOverlayDir = draftFilesOverlayDir ? resolve(String(draftFilesOverlayDir)) : null;
  if (cleanTrack === 'draft' && !effectiveOverlayDir && normSliceId) {
    const candidateFiles = join(layout.iterationDraftsDir, normSliceId, 'files');
    const st = await lstat(candidateFiles).catch(() => null);
    if (st && st.isDirectory() && !st.isSymbolicLink()) {
      effectiveOverlayDir = candidateFiles;
    }
  }

  const sourceFingerprint = await computeSourceFingerprint(repoReal, {
    draftFilesOverlayDir: cleanTrack === 'draft' ? effectiveOverlayDir : null,
  });

  // 1. 审阅台账：优先读取目标子仓自身 layout.reviewsFile，不再优先被父工作区 runtimeDir 覆盖
  const matchRepoIds = new Set([resolvedRepoId, targetRepoDigest, basename(repoReal)].filter(Boolean));
  let reviewsDoc = null;
  if (reviewsPath) {
    const absRev = isAbsolute(String(reviewsPath))
      ? resolve(String(reviewsPath))
      : resolve(repoReal, String(reviewsPath));
    reviewsDoc = await readJsonSafeNoFollow(null, absRev);
  }
  if (!reviewsDoc) {
    reviewsDoc = await readJsonSafeNoFollow(layout.safeBaseBoundary, layout.reviewsFile);
  }
  if (!reviewsDoc && runtimeDir) {
    const rtAbs = resolve(String(runtimeDir));
    reviewsDoc = await readJsonSafeNoFollow(rtAbs, join(rtAbs, 'reviews.json'));
  }
  const slicedReviews = buildSlicedReviewsPayload(reviewsDoc, matchRepoIds, Boolean(resolvedRepoId));

  // 2. 需求台账：优先读取子仓自身 layout.runtimeDir 下的台账；回退外部传入 runtimeDir 时严格按 repos[targetRepoDigest] 切片
  let ledgerDoc = await readJsonSafeNoFollow(layout.safeBaseBoundary, join(layout.runtimeDir, 'requirements-ledger.json'));
  if ((!ledgerDoc || !ledgerDoc?.repos?.[targetRepoDigest]) && runtimeDir) {
    const rtAbs = resolve(String(runtimeDir));
    const fallbackLedger = await readJsonSafeNoFollow(rtAbs, join(rtAbs, 'requirements-ledger.json'));
    if (fallbackLedger) ledgerDoc = fallbackLedger;
  }
  const slicedRequirements = buildSlicedRequirementsPayload(ledgerDoc, targetRepoDigest);

  // 3. 本仓未解决 #RET 退回单摘要：优先读取子仓自身 layout.uiStateFile，仅当 rootDigest 归属本仓时才参考外部 runtimeDir
  let uiDoc = await readJsonSafeNoFollow(layout.safeBaseBoundary, layout.uiStateFile);
  if (!uiDoc && runtimeDir) {
    const rtAbs = resolve(String(runtimeDir));
    const candUi = await readJsonSafeNoFollow(rtAbs, join(rtAbs, 'ui-state.json'));
    if (candUi && (!candUi.rootDigest || candUi.rootDigest === targetRepoDigest || rtAbs === layout.runtimeDir)) {
      uiDoc = candUi;
    }
  }
  const rawReturnSamples = Array.isArray(uiDoc?.returnSamples)
    ? uiDoc.returnSamples
    : (uiDoc?.returnedSampleTodo && typeof uiDoc.returnedSampleTodo === 'object' ? [uiDoc.returnedSampleTodo] : []);
  const returnSamplesSummary = rawReturnSamples
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      returnId: item.returnId || null,
      sampleId: item.sampleId || null,
      resolved: Boolean(item.resolved),
    }))
    .sort((a, b) => `${a.returnId || ''}:${a.sampleId || ''}`.localeCompare(`${b.returnId || ''}:${b.sampleId || ''}`));
  const firstOpenRet = returnSamplesSummary.find(item => !item.resolved) || null;
  const retTodo = firstOpenRet
    ? {
        returnId: firstOpenRet.returnId,
        sampleId: firstOpenRet.sampleId,
        resolved: false,
      }
    : null;

  // 4. 本仓 eval-vault/cases/*.json 摘要：严格优先使用目标子仓自身 layout.evalVaultCasesDir，严禁父仓用例污染子仓指纹
  let casesDir = layout.evalVaultCasesDir;
  if (!existsSync(casesDir) && runtimeDir) {
    const rtAbs = resolve(String(runtimeDir));
    const rtCasesDir = join(rtAbs, 'eval-vault', 'cases');
    if (rtAbs === layout.runtimeDir || (!existsSync(layout.runtimeDir) && existsSync(rtCasesDir))) {
      casesDir = rtCasesDir;
    }
  }
  const caseFiles = await readdir(casesDir, { withFileTypes: true }).catch(() => []);
  const evalCasesSummary = [];
  for (const ent of caseFiles) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const rec = await readJsonSafeNoFollow(null, join(casesDir, ent.name));
    if (!rec) continue;
    if (normSliceId && rec.sliceId && normalizeSliceId(rec.sliceId) !== normSliceId) continue;
    evalCasesSummary.push({
      caseId: rec.caseId || basename(ent.name, '.json'),
      sliceId: rec.sliceId || null,
      expectedVerdict: rec.humanExpectedVerdict ?? rec.expectedVerdict ?? null,
      sampleInput: rec.sampleInput ?? rec.redactedExcerpt ?? '',
      hasSyntheticNumericInput: Boolean(rec.hasSyntheticNumericInput),
      ruleThreshold: rec.ruleThreshold ?? null,
      comparator: rec.comparator ?? null,
    });
  }
  evalCasesSummary.sort((a, b) => String(a.caseId).localeCompare(String(b.caseId)));

  // 5. v2 草稿叠加文件摘要
  const draftOverlayDigest = cleanTrack === 'draft'
    ? await collectDraftOverlayDigest(effectiveOverlayDir)
    : null;

  const compositePayload = {
    schemaVersion: 1,
    targetRepoDigest,
    track: cleanTrack,
    sliceId: cleanTrack === 'draft' ? normSliceId : null,
    sourceFingerprint,
    slicedReviews,
    slicedRequirements,
    returnedSampleTodo: retTodo,
    returnSamples: returnSamplesSummary,
    evalCasesSummary,
    draftOverlayDigest,
  };

  const compositeFingerprint = `sha256:${createHash('sha256').update(JSON.stringify(compositePayload), 'utf8').digest('hex')}`;
  return {
    compositeFingerprint,
    sourceFingerprint,
    targetRepoDigest,
    repoId: resolvedRepoId,
    track: cleanTrack,
    sliceId: normSliceId,
    draftOverlayDigest,
    slicedReviews,
    slicedRequirements,
    evalCasesSummary,
  };
}

/**
 * 计算单仓按项目切片的复合验证指纹字符串（sha256:...）。
 */
export async function computeRepoCompositeFingerprint(options = {}) {
  const res = await computeRepoCompositeFingerprintDetails(options);
  return res.compositeFingerprint;
}

async function discoverRepoTestFiles(repoReal) {
  const roots = ['test'];
  try {
    const pkgsDir = join(repoReal, 'packages');
    const pkgs = await readdir(pkgsDir, { withFileTypes: true }).catch(() => []);
    for (const p of pkgs.sort((a, b) => a.name.localeCompare(b.name))) {
      if (p.isDirectory() && !p.name.startsWith('.')) {
        roots.push(`packages/${p.name}/test`);
      }
    }
  } catch {}

  const discovered = new Set();
  const walk = async absDir => {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_FINGERPRINT_DIRS.has(ent.name)) continue;
      if (ent.isSymbolicLink()) continue;
      const full = join(absDir, ent.name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile() && DISCOVERABLE_TEST_EXT_RE.test(ent.name)) {
        const rel = relative(repoReal, full).split('\\').join('/');
        discovered.add(rel);
      }
    }
  };

  for (const relRoot of roots) {
    const absRoot = join(repoReal, relRoot);
    try {
      const st = await lstat(absRoot);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const realSub = await realpath(absRoot);
        if (isInsideBase(repoReal, realSub)) {
          await walk(realSub);
        }
      }
    } catch {}
  }

  return [...discovered].sort((a, b) => a.localeCompare(b));
}

async function validateSingleTestFile(repoReal, rawTestFile) {
  const trimmed = String(rawTestFile ?? '').trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw makeHttpError(400, '单脚本模式必须提供有效的 testFile 相对路径。', 'INVALID_TEST_FILE');
  }
  const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  if (isAbsolute(trimmed) || normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw makeHttpError(403, '安全守卫拒绝执行越界或绝对路径测试脚本。', 'TEST_PATH_ESCAPE_FORBIDDEN');
  }
  if (!TEST_FILE_EXT_RE.test(normalized)) {
    throw makeHttpError(400, '仅允许执行以 .test.mjs/.cjs/.js/.ts 结尾的测试脚本。', 'INVALID_TEST_EXTENSION');
  }
  const candidateAbs = resolve(repoReal, normalized);
  if (!isInsideBase(repoReal, candidateAbs) || candidateAbs === repoReal) {
    throw makeHttpError(403, '安全守卫拒绝执行仓库边界外的测试脚本。', 'TEST_PATH_ESCAPE_FORBIDDEN');
  }

  // 检查路径每一级均无向仓外逃逸的符号链接
  const segments = normalized.split('/').filter(Boolean);
  let cursor = repoReal;
  for (const seg of segments) {
    cursor = join(cursor, seg);
    let st;
    try {
      st = await lstat(cursor);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw makeHttpError(404, `未找到指定的测试脚本：${normalized}`, 'TEST_FILE_NOT_FOUND');
      }
      throw makeHttpError(403, `无法安全读取测试脚本：${normalized}`, 'TEST_PATH_FORBIDDEN');
    }
    if (st.isSymbolicLink()) {
      const linkReal = await realpath(cursor).catch(() => null);
      if (!linkReal || !isInsideBase(repoReal, linkReal)) {
        throw makeHttpError(403, '测试脚本路径包含指向仓库外的符号链接，已拦截执行。', 'TEST_PATH_ESCAPE_FORBIDDEN');
      }
    }
  }

  const targetReal = await realpath(candidateAbs).catch(() => null);
  if (!targetReal || !isInsideBase(repoReal, targetReal)) {
    throw makeHttpError(403, '测试脚本真实路径越出仓库边界，已拦截执行。', 'TEST_PATH_ESCAPE_FORBIDDEN');
  }
  const finalSt = await lstat(targetReal).catch(() => null);
  if (!finalSt || !finalSt.isFile()) {
    throw makeHttpError(400, `目标测试路径不是普通文件：${normalized}`, 'INVALID_TEST_FILE');
  }
  return {
    relPath: relative(repoReal, targetReal).split('\\').join('/'),
    realPath: targetReal,
  };
}

async function readRepoTestRunState(repoReal, runtimeDir, { track = 'release', sliceId = null } = {}) {
  if (!runtimeDir) return null;
  const rtBase = resolve(String(runtimeDir));
  const testRunsDir = join(rtBase, 'test-runs');
  const repoDigest = computePathDigest(repoReal);

  if (track === 'draft') {
    const normSlice = normalizeSliceId(sliceId || 'primary-slice');
    const draftFile = join(testRunsDir, 'drafts', `${repoDigest}-${normSlice}.json`);
    return readJsonSafeNoFollow(rtBase, draftFile);
  }

  const perRepoFile = join(testRunsDir, 'repos', `${repoDigest}.json`);
  const perRepo = await readJsonSafeNoFollow(rtBase, perRepoFile);
  if (perRepo) return perRepo;

  const latestFile = join(testRunsDir, 'latest.json');
  const latestDoc = await readJsonSafeNoFollow(rtBase, latestFile);
  if (!latestDoc) return null;

  if (latestDoc.byRepo && typeof latestDoc.byRepo === 'object' && Object.hasOwn(latestDoc.byRepo, repoDigest)) {
    return latestDoc.byRepo[repoDigest];
  }
  if (!latestDoc.repoPathDigest || latestDoc.repoPathDigest === repoDigest) {
    return latestDoc;
  }
  return null;
}

/**
 * 读取仓外测试运行收据并计算写后置脏状态（AP-007 + 零收据新仓严禁判净 + 仅 smoke/full 签收合格）。
 */
export async function getRepoLiveTestStatus(repoRec, runtimeDir, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const track = opts.track === 'draft' ? 'draft' : 'release';
  const sliceId = opts.sliceId ? normalizeSliceId(opts.sliceId) : null;
  const rawPath = typeof repoRec === 'string' ? repoRec : (repoRec?.realPath || repoRec?.path || '.');
  const repoReal = await realpath(resolve(String(rawPath))).catch(() => resolve(String(rawPath)));
  const repoId = typeof repoRec === 'object' ? (repoRec?.id || null) : (opts.repoId || null);

  let effectiveOverlayDir = opts.draftFilesOverlayDir ? resolve(String(opts.draftFilesOverlayDir)) : null;
  if (track === 'draft' && !effectiveOverlayDir && sliceId) {
    const layout = await resolveStudioRuntimeLayout({
      workspaceRoot: repoReal,
      homeDir: opts.homeDir || null,
      runtimeBaseDir: opts.runtimeBaseDir || null,
    });
    const candidate = join(layout.iterationDraftsDir, sliceId, 'files');
    const st = await lstat(candidate).catch(() => null);
    if (st && st.isDirectory() && !st.isSymbolicLink()) {
      effectiveOverlayDir = candidate;
    }
  }

  const currentFingerprint = await computeSourceFingerprint(repoReal, {
    draftFilesOverlayDir: track === 'draft' ? effectiveOverlayDir : null,
  });
  const currentCompositeFingerprint = opts.compositeFingerprint
    || await computeRepoCompositeFingerprint({
      repoRoot: repoReal,
      repoId,
      homeDir: opts.homeDir || null,
      runtimeBaseDir: opts.runtimeBaseDir || null,
      runtimeDir,
      reviewsPath: opts.reviewsPath || null,
      track,
      sliceId,
      draftFilesOverlayDir: effectiveOverlayDir,
    });

  const stored = await readRepoTestRunState(repoReal, runtimeDir, { track, sliceId });

  if (!stored) {
    return {
      ok: true,
      hasRun: false,
      hasValidPassReceipt: false,
      lastReceiptFingerprint: null,
      track,
      sliceId,
      repoId,
      repoName: typeof repoRec === 'object' ? (repoRec?.name || basename(repoReal)) : basename(repoReal),
      currentFingerprint,
      currentCompositeFingerprint,
      dirtySinceLastPass: true,
      latestReceipt: null,
      lastPassedReceipt: null,
      scriptStatuses: {},
    };
  }

  const latestReceipt = stored.latestReceipt || null;
  const candidatePass = stored.lastPassedReceipt
    || (latestReceipt?.status === 'passed' && latestReceipt?.mode !== 'single' && !latestReceipt?.fingerprintDrifted
      ? latestReceipt
      : null);
  const lastPassedReceipt = (
    candidatePass
    && candidatePass.status === 'passed'
    && candidatePass.mode !== 'single'
    && !candidatePass.fingerprintDrifted
  ) ? candidatePass : null;
  const scriptStatuses = stored.scriptStatuses && typeof stored.scriptStatuses === 'object'
    ? stored.scriptStatuses
    : {};

  const hasValidPassReceipt = Boolean(lastPassedReceipt);
  const lastReceiptFingerprint = hasValidPassReceipt
    ? (lastPassedReceipt.compositeFingerprint || lastPassedReceipt.sourceFingerprint || null)
    : null;

  let dirtySinceLastPass = true;
  if (hasValidPassReceipt) {
    if (lastPassedReceipt.compositeFingerprint) {
      dirtySinceLastPass = currentCompositeFingerprint !== lastPassedReceipt.compositeFingerprint
        || (lastPassedReceipt.sourceFingerprint && currentFingerprint !== lastPassedReceipt.sourceFingerprint);
    } else if (lastPassedReceipt.sourceFingerprint) {
      dirtySinceLastPass = currentFingerprint !== lastPassedReceipt.sourceFingerprint;
    }
  }

  return {
    ok: true,
    hasRun: Boolean(latestReceipt || Object.keys(scriptStatuses).length > 0),
    hasValidPassReceipt,
    lastReceiptFingerprint,
    track,
    sliceId,
    repoId: repoId || latestReceipt?.repoId || null,
    repoName: typeof repoRec === 'object' ? (repoRec?.name || basename(repoReal)) : basename(repoReal),
    currentFingerprint,
    currentCompositeFingerprint,
    dirtySinceLastPass: Boolean(dirtySinceLastPass),
    latestReceipt,
    lastPassedReceipt,
    scriptStatuses,
  };
}

async function copyTreeRejectingSymlinks(srcDir, destDir) {
  const entries = await readdir(srcDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (SKIP_FINGERPRINT_DIRS.has(ent.name) || ent.name === '.DS_Store') continue;
    const srcPath = join(srcDir, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw makeHttpError(400, `草稿沙箱拒绝源文件符号链接：${srcPath}`, 'SYMLINK_FORBIDDEN');
    }
    const destPath = join(destDir, ent.name);
    if (st.isDirectory()) {
      await mkdir(destPath, { recursive: true });
      await copyTreeRejectingSymlinks(srcPath, destPath);
    } else if (st.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

async function linkSandboxNodeModules(sandboxWorkDir, repoReal) {
  const mounted = [];
  const tryMount = async (nmSrc, nmDest, boundaryBase) => {
    if (!existsSync(nmSrc) || existsSync(nmDest)) return;
    const nmReal = await realpath(nmSrc).catch(() => null);
    const boundaryReal = await realpath(boundaryBase).catch(() => resolve(boundaryBase));
    if (!nmReal || !isInsideBase(boundaryReal, nmReal)) return;
    await symlink(nmReal, nmDest, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
    mounted.push({ src: nmReal, dest: nmDest });
  };

  await tryMount(join(repoReal, 'node_modules'), join(sandboxWorkDir, 'node_modules'), repoReal);
  const parentDir = dirname(repoReal);
  await tryMount(join(parentDir, 'node_modules'), join(dirname(sandboxWorkDir), 'node_modules'), parentDir);
  if (!existsSync(join(dirname(sandboxWorkDir), 'node_modules'))) {
    const grandParent = dirname(parentDir);
    await tryMount(join(grandParent, 'node_modules'), join(dirname(sandboxWorkDir), 'node_modules'), grandParent);
  }
  return mounted;
}

async function prepareDraftTestSandbox(repoReal, draftFilesOverlayDir) {
  const sandboxContainer = await realpath(await mkdtemp(join(tmpdir(), 'sfs-draft-test-')));
  const sandboxWorkDir = join(sandboxContainer, basename(repoReal) || 'repo');
  try {
    await mkdir(sandboxWorkDir, { recursive: true });
    await copyTreeRejectingSymlinks(repoReal, sandboxWorkDir);
    if (draftFilesOverlayDir) {
      const overlaySt = await lstat(draftFilesOverlayDir).catch(() => null);
      if (overlaySt?.isSymbolicLink()) {
        throw makeHttpError(400, `草稿叠加目录为符号链接，已拒绝：${draftFilesOverlayDir}`, 'SYMLINK_FORBIDDEN');
      }
      if (overlaySt?.isDirectory()) {
        await copyTreeRejectingSymlinks(draftFilesOverlayDir, sandboxWorkDir);
      }
    }
    const mountedNodeModules = await linkSandboxNodeModules(sandboxWorkDir, repoReal);
    return {
      sandboxContainer,
      sandboxWorkDir,
      mountedNodeModules,
      cleanup: () => rm(sandboxContainer, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(sandboxContainer, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 受控测试套件运行器：支持 smoke / full / single、双轨收据隔离、v2 沙箱只读联结与跑毕二次指纹复核。
 */
export class StudioTestSuiteRunner {
  #jobs = new Map();
  #persistQueues = new Map();
  #maxLogsPerJob;
  #defaultSingleTimeoutMs;
  #defaultSuiteTimeoutMs;

  constructor({
    maxLogsPerJob = 5000,
    defaultSingleTimeoutMs = 60_000,
    defaultSuiteTimeoutMs = 180_000,
  } = {}) {
    this.#maxLogsPerJob = maxLogsPerJob;
    this.#defaultSingleTimeoutMs = defaultSingleTimeoutMs;
    this.#defaultSuiteTimeoutMs = defaultSuiteTimeoutMs;
  }

  #enqueuePersist(runtimeDir, taskFn) {
    const key = resolve(String(runtimeDir));
    const prev = this.#persistQueues.get(key) || Promise.resolve();
    const next = prev.then(taskFn, taskFn);
    const tail = next.then(() => undefined, () => undefined);
    this.#persistQueues.set(key, tail);
    return next;
  }

  async #persistReceipt({ repoReal, runtimeDir, receipt, track = 'release', sliceId = null }) {
    if (!runtimeDir) return;
    const rtBase = resolve(String(runtimeDir));
    await this.#enqueuePersist(rtBase, async () => {
      const testRunsDir = join(rtBase, 'test-runs');
      const repoDigest = receipt.repoPathDigest;

      if (track === 'draft') {
        const draftsDir = join(testRunsDir, 'drafts');
        await assertSafePathWithinBase(rtBase, testRunsDir);
        await mkdir(draftsDir, { recursive: true });
        const normSlice = normalizeSliceId(sliceId || 'primary-slice');
        const draftFile = join(draftsDir, `${repoDigest}-${normSlice}.json`);
        const prevDraftState = (await readJsonSafeNoFollow(rtBase, draftFile)) || {};

        const scriptStatuses = {
          ...(prevDraftState.scriptStatuses && typeof prevDraftState.scriptStatuses === 'object'
            ? prevDraftState.scriptStatuses
            : {}),
        };
        if (receipt.mode === 'single' && receipt.testFile) {
          scriptStatuses[receipt.testFile] = {
            status: receipt.status,
            exitCode: receipt.exitCode,
            durationMs: receipt.durationMs,
            updatedAt: receipt.finishedAt,
            sourceFingerprint: receipt.sourceFingerprint,
          };
        }

        const canSignFullPass = receipt.status === 'passed'
          && (receipt.mode === 'smoke' || receipt.mode === 'full')
          && !receipt.fingerprintDrifted;
        const lastPassedReceipt = canSignFullPass
          ? receipt
          : (prevDraftState.lastPassedReceipt || null);

        const draftState = {
          schemaVersion: 1,
          track: 'draft',
          sliceId: normSlice,
          repoId: receipt.repoId,
          repoName: receipt.repoName,
          repoPathDigest: repoDigest,
          updatedAt: receipt.finishedAt,
          latestReceipt: receipt,
          lastPassedReceipt,
          scriptStatuses,
        };
        await writeAtomicWithFsync(draftFile, `${JSON.stringify(draftState, null, 2)}\n`, { baseDir: rtBase });
        return;
      }

      const reposDir = join(testRunsDir, 'repos');
      await assertSafePathWithinBase(rtBase, testRunsDir);
      await mkdir(reposDir, { recursive: true });

      const perRepoFile = join(reposDir, `${repoDigest}.json`);
      const latestFile = join(testRunsDir, 'latest.json');

      const prevRepoState = (await readJsonSafeNoFollow(rtBase, perRepoFile)) || {};
      const prevLatestDoc = (await readJsonSafeNoFollow(rtBase, latestFile)) || {};

      const scriptStatuses = {
        ...(prevRepoState.scriptStatuses && typeof prevRepoState.scriptStatuses === 'object'
          ? prevRepoState.scriptStatuses
          : {}),
      };
      if (receipt.mode === 'single' && receipt.testFile) {
        scriptStatuses[receipt.testFile] = {
          status: receipt.status,
          exitCode: receipt.exitCode,
          durationMs: receipt.durationMs,
          updatedAt: receipt.finishedAt,
          sourceFingerprint: receipt.sourceFingerprint,
        };
      }

      const canSignFullPass = receipt.status === 'passed'
        && (receipt.mode === 'smoke' || receipt.mode === 'full')
        && !receipt.fingerprintDrifted;
      const lastPassedReceipt = canSignFullPass
        ? receipt
        : (prevRepoState.lastPassedReceipt || null);

      const repoState = {
        schemaVersion: 1,
        track: 'release',
        repoId: receipt.repoId,
        repoName: receipt.repoName,
        repoPathDigest: repoDigest,
        updatedAt: receipt.finishedAt,
        latestReceipt: receipt,
        lastPassedReceipt,
        scriptStatuses,
      };

      const prevByRepo = prevLatestDoc.byRepo && typeof prevLatestDoc.byRepo === 'object'
        ? prevLatestDoc.byRepo
        : {};
      const latestPayload = {
        schemaVersion: 1,
        repoId: receipt.repoId,
        repoName: receipt.repoName,
        repoPathDigest: repoDigest,
        updatedAt: receipt.finishedAt,
        latestReceipt: receipt,
        lastPassedReceipt,
        scriptStatuses,
        byRepo: {
          ...prevByRepo,
          [repoDigest]: repoState,
        },
      };

      await writeAtomicWithFsync(perRepoFile, `${JSON.stringify(repoState, null, 2)}\n`, { baseDir: rtBase });
      await writeAtomicWithFsync(latestFile, `${JSON.stringify(latestPayload, null, 2)}\n`, { baseDir: rtBase });
    });
  }

  #pushLog(job, stream, text) {
    const entry = {
      jobId: job.jobId,
      stream,
      text: String(text ?? ''),
      ts: new Date().toISOString(),
    };
    if (job.logs.length < this.#maxLogsPerJob) {
      job.logs.push(entry);
    }
    const frame = `event: log\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const sub of job.subscribers) {
      try {
        sub.write(frame);
      } catch {
        job.subscribers.delete(sub);
      }
    }
  }

  #finishJob(job, donePayload) {
    const frame = `event: done\ndata: ${JSON.stringify(donePayload)}\n\n`;
    for (const sub of job.subscribers) {
      try {
        sub.write(frame);
        sub.end();
      } catch {
        // ignore closed connection
      }
    }
    job.subscribers.clear();
  }

  #terminateChild(job) {
    const child = job.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (job.detached && child.pid) {
        process.kill(-child.pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (job.detached && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          try { child.kill('SIGKILL'); } catch {}
        }
      }
    }, 1500);
    killTimer.unref?.();
    job.killTimer = killTimer;
  }

  async startRun({
    repoRecord,
    runtimeDir = null,
    mode = 'smoke',
    testFile = null,
    timeoutMs = null,
    track = 'release',
    sliceId = null,
    draftFilesOverlayDir = null,
    homeDir = null,
    runtimeBaseDir = null,
    reviewsPath = null,
    onComplete = null,
  } = {}) {
    const cleanMode = String(mode ?? 'smoke').trim().toLowerCase();
    if (!['smoke', 'full', 'single'].includes(cleanMode)) {
      throw makeHttpError(400, `不支持的测试运行模式 "${mode}"；仅支持 smoke、full 或 single。`, 'INVALID_TEST_MODE');
    }
    if (!repoRecord?.realPath) {
      throw makeHttpError(400, '缺少目标仓库路径。', 'INVALID_REPO');
    }

    const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => null);
    if (!repoReal) {
      throw makeHttpError(404, '目标仓库目录不存在。', 'REPO_NOT_FOUND');
    }

    const cleanTrack = track === 'draft' ? 'draft' : 'release';
    const normSliceId = sliceId ? normalizeSliceId(sliceId) : null;
    let effectiveOverlayDir = draftFilesOverlayDir ? resolve(String(draftFilesOverlayDir)) : null;
    if (cleanTrack === 'draft' && !effectiveOverlayDir && normSliceId) {
      const layout = await resolveStudioRuntimeLayout({
        workspaceRoot: repoReal,
        homeDir,
        runtimeBaseDir,
      });
      const candidate = join(layout.iterationDraftsDir, normSliceId, 'files');
      const st = await lstat(candidate).catch(() => null);
      if (st && st.isDirectory() && !st.isSymbolicLink()) {
        effectiveOverlayDir = candidate;
      }
    }

    let sandbox = null;
    let execRoot = repoReal;
    if (cleanTrack === 'draft' && effectiveOverlayDir) {
      sandbox = await prepareDraftTestSandbox(repoReal, effectiveOverlayDir);
      execRoot = sandbox.sandboxWorkDir;
    }

    const effectivePathEnv = `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}`;
    const childEnv = {
      ...process.env,
      PATH: effectivePathEnv,
      CI: '1',
    };
    delete childEnv.NODE_TEST_CONTEXT;

    let cmd;
    let args;
    let resolvedSingleRel = null;

    try {
      if (cleanMode === 'single') {
        const checked = await validateSingleTestFile(execRoot, testFile);
        resolvedSingleRel = checked.relPath;
        cmd = process.execPath;
        args = ['--test', checked.realPath];
      } else {
        let pkg = null;
        try {
          const pkgPath = join(execRoot, 'package.json');
          const st = await lstat(pkgPath);
          if (!st.isSymbolicLink() && st.isFile()) {
            pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
          }
        } catch {}

        const scriptName = cleanMode === 'smoke' ? 'test:smoke' : 'test';
        const hasScript = Boolean(pkg?.scripts && typeof pkg.scripts[scriptName] === 'string' && pkg.scripts[scriptName].trim());
        if (hasScript) {
          const pnpmBin = await resolveCommandExecutable('pnpm', effectivePathEnv);
          const npmBin = await resolveCommandExecutable('npm', effectivePathEnv);
          if (pnpmBin) {
            cmd = pnpmBin;
            args = cleanMode === 'smoke' ? ['run', 'test:smoke'] : ['test'];
          } else if (npmBin) {
            cmd = npmBin;
            args = cleanMode === 'smoke' ? ['run', 'test:smoke'] : ['test'];
          } else {
            throw makeHttpError(500, '未找到可用的 pnpm 或 npm 命令执行 package.json 测试脚本。', 'PACKAGE_MANAGER_UNAVAILABLE');
          }
        } else {
          const discovered = await discoverRepoTestFiles(execRoot);
          if (discovered.length === 0) {
            throw makeHttpError(400, '未在当前仓库发现可执行的 *.test.mjs 测试脚本。', 'NO_TESTS_FOUND');
          }
          const selected = cleanMode === 'smoke' ? discovered.slice(0, 8) : discovered;
          cmd = process.execPath;
          args = ['--test', ...selected.map(rel => join(execRoot, rel))];
        }
      }
    } catch (err) {
      if (sandbox) await sandbox.cleanup();
      throw err;
    }

    const sourceFingerprint = await computeSourceFingerprint(repoReal, {
      draftFilesOverlayDir: cleanTrack === 'draft' ? effectiveOverlayDir : null,
    });
    const compositeFingerprint = await computeRepoCompositeFingerprint({
      repoRoot: repoReal,
      repoId: repoRecord.id || null,
      homeDir,
      runtimeBaseDir,
      runtimeDir,
      reviewsPath,
      track: cleanTrack,
      sliceId: normSliceId,
      draftFilesOverlayDir: effectiveOverlayDir,
    });

    const repoPathDigest = computePathDigest(repoReal);
    const jobId = `test-${randomUUID().slice(0, 12)}`;
    const startedAtMs = Date.now();
    const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.max(50, Math.round(Number(timeoutMs)))
      : (cleanMode === 'single' ? this.#defaultSingleTimeoutMs : this.#defaultSuiteTimeoutMs);

    const job = {
      jobId,
      repoId: repoRecord.id || null,
      repoName: repoRecord.name || basename(repoReal),
      repoReal,
      execRoot,
      track: cleanTrack,
      sliceId: normSliceId,
      draftFilesOverlayDir: effectiveOverlayDir,
      homeDir,
      runtimeBaseDir,
      reviewsPath,
      repoPathDigest,
      runtimeDir: runtimeDir ? resolve(String(runtimeDir)) : null,
      mode: cleanMode,
      testFile: resolvedSingleRel,
      status: 'running',
      exitCode: null,
      durationMs: 0,
      startedAt: new Date(startedAtMs).toISOString(),
      sourceFingerprint,
      compositeFingerprint,
      aborted: false,
      timedOut: false,
      logs: [],
      subscribers: new Set(),
      receipt: null,
      child: null,
      detached: process.platform !== 'win32',
      timeoutTimer: null,
      killTimer: null,
    };
    this.#jobs.set(jobId, job);

    if (this.#jobs.size > 100) {
      for (const [oldId, oldJob] of this.#jobs) {
        if (oldJob.status !== 'running' && this.#jobs.size > 60) {
          this.#jobs.delete(oldId);
        }
      }
    }

    const child = spawn(cmd, args, {
      cwd: execRoot,
      shell: false,
      detached: job.detached,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    job.child = child;

    const lineCarry = { stdout: '', stderr: '' };
    const consumeChunk = (streamName, chunk) => {
      const combined = lineCarry[streamName] + chunk.toString('utf8');
      const parts = combined.split(/\r?\n/);
      lineCarry[streamName] = parts.pop() ?? '';
      for (const line of parts) {
        this.#pushLog(job, streamName, line);
      }
    };
    child.stdout?.on('data', chunk => consumeChunk('stdout', chunk));
    child.stderr?.on('data', chunk => consumeChunk('stderr', chunk));

    job.timeoutTimer = setTimeout(() => {
      if (job.status !== 'running') return;
      job.timedOut = true;
      this.#pushLog(job, 'stderr', `[studio-test-runner] 测试任务超时（${effectiveTimeoutMs}ms），正在终止进程。`);
      this.#terminateChild(job);
    }, effectiveTimeoutMs);
    job.timeoutTimer.unref?.();

    let finalized = false;
    const finalize = async (code, spawnErr = null) => {
      if (finalized) return;
      finalized = true;
      if (job.timeoutTimer) {
        clearTimeout(job.timeoutTimer);
        job.timeoutTimer = null;
      }
      if (job.killTimer) {
        clearTimeout(job.killTimer);
        job.killTimer = null;
      }
      for (const streamName of ['stdout', 'stderr']) {
        if (lineCarry[streamName]) {
          this.#pushLog(job, streamName, lineCarry[streamName]);
          lineCarry[streamName] = '';
        }
      }
      if (spawnErr) {
        this.#pushLog(job, 'stderr', `[studio-test-runner] 进程启动失败：${spawnErr.message}`);
      }

      const durationMs = Math.max(0, Date.now() - startedAtMs);
      let finalStatus = 'failed';
      if (job.aborted) finalStatus = 'aborted';
      else if (!job.timedOut && !spawnErr && code === 0) finalStatus = 'passed';

      const exitCode = Number.isInteger(code)
        ? code
        : (job.timedOut ? 124 : (job.aborted ? 130 : 1));

      // 跑毕二次重算指纹，拦截测试途中改文件造成的脏收据签发
      const postSourceFingerprint = await computeSourceFingerprint(job.repoReal, {
        draftFilesOverlayDir: job.track === 'draft' ? job.draftFilesOverlayDir : null,
      }).catch(() => job.sourceFingerprint);
      const postCompositeFingerprint = await computeRepoCompositeFingerprint({
        repoRoot: job.repoReal,
        repoId: job.repoId,
        homeDir: job.homeDir,
        runtimeBaseDir: job.runtimeBaseDir,
        runtimeDir: job.runtimeDir,
        reviewsPath: job.reviewsPath,
        track: job.track,
        sliceId: job.sliceId,
        draftFilesOverlayDir: job.draftFilesOverlayDir,
      }).catch(() => job.compositeFingerprint);

      const fingerprintDrifted = Boolean(
        postSourceFingerprint !== job.sourceFingerprint
        || postCompositeFingerprint !== job.compositeFingerprint,
      );
      if (fingerprintDrifted && finalStatus === 'passed') {
        this.#pushLog(job, 'stderr', '[studio-test-runner] 检测到测试运行期间工作区或台账发生变更，拒绝签发合格收据（dirtySinceLastPass=true）。');
      }

      const receipt = {
        schemaVersion: 1,
        jobId,
        repoId: job.repoId,
        repoName: job.repoName,
        repoPathDigest: job.repoPathDigest,
        track: job.track,
        sliceId: job.sliceId,
        mode: job.mode,
        testFile: job.testFile,
        status: finalStatus,
        exitCode,
        timedOut: job.timedOut,
        aborted: job.aborted,
        startedAt: job.startedAt,
        finishedAt: new Date().toISOString(),
        durationMs,
        sourceFingerprint: job.sourceFingerprint,
        compositeFingerprint: job.compositeFingerprint,
        postSourceFingerprint,
        postCompositeFingerprint,
        fingerprintDrifted,
        passedSigned: finalStatus === 'passed' && job.mode !== 'single' && !fingerprintDrifted,
        logLineCount: job.logs.length,
      };

      try {
        await this.#persistReceipt({
          repoReal: job.repoReal,
          runtimeDir: job.runtimeDir,
          receipt,
          track: job.track,
          sliceId: job.sliceId,
        });
      } catch (persistErr) {
        this.#pushLog(job, 'stderr', `[studio-test-runner] 仓外收据落盘警告：${persistErr.message}`);
      } finally {
        if (sandbox) await sandbox.cleanup();
      }

      job.status = finalStatus;
      job.exitCode = exitCode;
      job.durationMs = durationMs;
      job.receipt = receipt;

      if (typeof onComplete === 'function') {
        try {
          await onComplete(receipt);
        } catch {}
      }

      this.#finishJob(job, {
        jobId,
        status: finalStatus,
        exitCode,
        durationMs,
        receipt,
      });
    };

    child.once('error', err => {
      void finalize(1, err);
    });
    child.once('close', code => {
      void finalize(code);
    });

    return {
      ok: true,
      jobId,
      repoId: job.repoId,
      repoName: job.repoName,
      track: job.track,
      sliceId: job.sliceId,
      mode: job.mode,
      testFile: job.testFile,
      status: 'running',
      streamUrl: `/api/studio/tests/stream?jobId=${encodeURIComponent(jobId)}`,
    };
  }

  subscribeStream(jobId, res) {
    const job = this.#jobs.get(String(jobId || '').trim());
    if (!job) {
      return { ok: false, statusCode: 404, error: `未找到指定的测试运行任务：${jobId || ''}` };
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    for (const entry of job.logs) {
      res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
    }

    if (job.status !== 'running') {
      res.write(`event: done\ndata: ${JSON.stringify({
        jobId: job.jobId,
        status: job.status,
        exitCode: job.exitCode,
        durationMs: job.durationMs,
        receipt: job.receipt,
      })}\n\n`);
      res.end();
      return { ok: true };
    }

    job.subscribers.add(res);
    const cleanup = () => job.subscribers.delete(res);
    res.once('close', cleanup);
    res.once('error', cleanup);
    return { ok: true };
  }

  abortRun(jobId) {
    const cleanId = String(jobId || '').trim();
    const job = this.#jobs.get(cleanId);
    if (!job) {
      return { ok: false, statusCode: 404, error: `未找到指定的测试运行任务：${cleanId}` };
    }
    if (job.status !== 'running') {
      return { ok: true, jobId: cleanId, status: job.status, alreadyFinished: true };
    }
    job.aborted = true;
    this.#pushLog(job, 'stderr', '[studio-test-runner] 收到人工中止指令，正在终止测试进程。');
    this.#terminateChild(job);
    return { ok: true, jobId: cleanId, status: 'aborting' };
  }

  getJob(jobId) {
    const job = this.#jobs.get(String(jobId || '').trim());
    if (!job) return null;
    return {
      jobId: job.jobId,
      repoId: job.repoId,
      repoName: job.repoName,
      track: job.track,
      sliceId: job.sliceId,
      mode: job.mode,
      testFile: job.testFile,
      status: job.status,
      exitCode: job.exitCode,
      durationMs: job.durationMs,
      startedAt: job.startedAt,
      receipt: job.receipt,
    };
  }

  listActiveJobs(repoId = null) {
    const out = [];
    for (const job of this.#jobs.values()) {
      if (job.status !== 'running') continue;
      if (repoId && job.repoId !== repoId) continue;
      out.push({
        jobId: job.jobId,
        repoId: job.repoId,
        track: job.track,
        sliceId: job.sliceId,
        mode: job.mode,
        testFile: job.testFile,
        status: job.status,
        startedAt: job.startedAt,
      });
    }
    return out;
  }

  closeAll() {
    for (const job of this.#jobs.values()) {
      if (job.status === 'running') {
        job.aborted = true;
        this.#terminateChild(job);
      }
      for (const sub of job.subscribers) {
        try { sub.end(); } catch {}
      }
      job.subscribers.clear();
    }
  }
}
