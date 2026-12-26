// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 目标仓库源码指纹与按仓、按轨道严格切片的复合验证指纹计算逻辑。

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  computePathDigest,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import {
  isInsideBase,
  readJsonSafeNoFollow,
  SKIP_FINGERPRINT_DIRS,
  SMALL_HASH_MAX_BYTES,
  SOURCE_ROOT_DIRS,
  SOURCE_ROOT_FILES,
  splitQualifiedTargetIdLocal,
} from './shared.mjs';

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
        for (const sub of ['src', 'test', 'tests', '__tests__', 'scenes', 'apps', 'skills', 'scripts', 'artifact-profiles']) {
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

  const resolvedRuntimeBase = runtimeBaseDir || (
    !homeDir && runtimeDir
      ? (basename(resolve(String(runtimeDir))) === targetRepoDigest ? dirname(resolve(String(runtimeDir))) : resolve(String(runtimeDir)))
      : null
  );
  const layout = await resolveStudioRuntimeLayout({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir: resolvedRuntimeBase,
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
