// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// 视觉签收证据的受控发布与完整性读取：最近失败不得被旧稳定收据掩盖。

import { createHash } from 'node:crypto';
import { constants, lstatSync, readFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY,
  selectCritiqueFrames,
} from 'skill-family-usability';
import { publishFileOrReplace } from 'skill-family-harness-node';
import { assertSafePathWithinBase, isInsideBase } from './shared.mjs';
import { inspectVisualSignoffDiagnostics } from './visual-signoff-diagnostics.mjs';

export const VISUAL_SIGNOFF_STABLE_RECEIPT_REL = '.runs/release-testing/visual-signoff-receipt.json';
export const VISUAL_SIGNOFF_STABLE_DIAGNOSTICS_REL = '.runs/release-testing/visual-signoff-diagnostics.json';
export const VISUAL_SIGNOFF_LATEST_ATTEMPT_REL = '.runs/release-testing/visual-signoff-latest-attempt.json';
const DIGEST_RE = /^[a-f0-9]{64}$/;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function normalizeVisualEvidenceRelPath(relPath) {
  const raw = String(relPath || '');
  if (!raw || raw.includes('\0') || raw.includes('\\') || raw.startsWith('/')) return null;
  const normalized = path.posix.normalize(raw);
  if (normalized !== raw || normalized === '.' || normalized.startsWith('../') || normalized.includes('/../')) return null;
  return normalized;
}

export async function ensureVisualEvidenceDirectory(root, relDir) {
  const rootReal = await realpath(root);
  const normalized = relDir === '.' ? '' : normalizeVisualEvidenceRelPath(relDir);
  if (normalized === null) throw new Error(`非法视觉证据目录：${relDir}`);
  let current = rootReal;
  await assertSafePathWithinBase(rootReal, current);
  for (const segment of normalized.split('/').filter(Boolean)) {
    current = path.join(current, segment);
    await assertSafePathWithinBase(rootReal, current);
    try {
      await mkdir(current);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`视觉证据目录不是安全实体目录：${current}`);
    const currentReal = await realpath(current);
    if (currentReal !== current) throw new Error(`视觉证据目录发生软链或路径漂移：${current}`);
  }
  return current;
}

export async function publishVisualEvidenceFile(root, relPath, bytes) {
  const normalized = normalizeVisualEvidenceRelPath(relPath);
  if (!normalized) throw new Error(`非法视觉证据文件路径：${relPath}`);
  await ensureVisualEvidenceDirectory(root, path.posix.dirname(normalized));
  return publishFileOrReplace(root, normalized, bytes);
}

export async function readVisualEvidenceJson(root, relPath) {
  const normalized = normalizeVisualEvidenceRelPath(relPath);
  if (!normalized) return null;
  const absolute = path.resolve(root, ...normalized.split('/'));
  let handle = null;
  try {
    await assertSafePathWithinBase(root, absolute);
    handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const bytes = await handle.readFile();
    const json = JSON.parse(bytes.toString('utf8'));
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    return { json, bytes, sha256: sha256(bytes), relPath: normalized };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

export async function publishVisualSignoffStart({
  root,
  outRel = VISUAL_SIGNOFF_STABLE_RECEIPT_REL,
  shotsDir = null,
} = {}) {
  const stableReceiptRel = normalizeVisualEvidenceRelPath(outRel);
  if (!stableReceiptRel) throw new Error(`非法稳定收据路径：${outRel}`);
  const latestAttemptRel = `${path.posix.dirname(stableReceiptRel)}/visual-signoff-latest-attempt.json`;
  const started = {
    schemaVersion: 1,
    kind: 'studio.visual-signoff-diagnostics',
    ok: false,
    attemptStatus: 'running',
    sftExitStatus: null,
    startedAt: new Date().toISOString(),
    shotsDir,
  };
  await publishVisualEvidenceFile(root, latestAttemptRel, `${JSON.stringify(started, null, 2)}\n`);
  return { latestAttemptRel, started };
}

export async function publishVisualSignoffAttempt({
  root,
  outRel = VISUAL_SIGNOFF_STABLE_RECEIPT_REL,
  candidateBytes,
  diagnostics,
  sftExitStatus,
}) {
  const stableReceiptRel = normalizeVisualEvidenceRelPath(outRel);
  if (!stableReceiptRel) throw new Error(`非法稳定收据路径：${outRel}`);
  const receiptBytes = Buffer.isBuffer(candidateBytes) ? candidateBytes : Buffer.from(candidateBytes);
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  const receiptSha256 = sha256(receiptBytes);
  const outDir = path.posix.dirname(stableReceiptRel);
  const immutableReceiptPath = `${outDir}/visual-signoff-receipt-archive/${receiptSha256}.json`;
  const stableDiagnosticsRel = `${outDir}/visual-signoff-diagnostics.json`;
  const latestAttemptRel = `${outDir}/visual-signoff-latest-attempt.json`;
  if (diagnostics?.receiptSha256 !== receiptSha256 || diagnostics?.immutableReceiptPath !== immutableReceiptPath) {
    throw new Error('候选收据与诊断的内容寻址信息不一致');
  }
  const passed = sftExitStatus === 0 && diagnostics?.ok === true;
  const attemptDiagnostics = {
    ...diagnostics,
    sftExitStatus,
    attemptStatus: passed ? 'passed' : 'failed',
    ok: passed,
  };
  const diagnosticsBytes = Buffer.from(`${JSON.stringify(attemptDiagnostics, null, 2)}\n`, 'utf8');
  await publishVisualEvidenceFile(root, immutableReceiptPath, receiptBytes);
  await publishVisualEvidenceFile(root, latestAttemptRel, diagnosticsBytes);
  let updatedLatest = false;
  if (attemptDiagnostics.ok) {
    await publishVisualEvidenceFile(root, stableReceiptRel, receiptBytes);
    await publishVisualEvidenceFile(root, stableDiagnosticsRel, diagnosticsBytes);
    updatedLatest = true;
  }
  return {
    receipt,
    receiptBytes,
    receiptSha256,
    immutableReceiptPath,
    stableDiagnosticsRel,
    latestAttemptRel,
    attemptDiagnostics,
    diagnosticsBytes,
    updatedLatest,
  };
}

export async function inspectVisualSignoffEvidence({
  repoReal,
  visualReceipt = null,
  visualReceiptBytes = null,
  currentFrames = null,
  currentUiSourceDigest = null,
} = {}) {
  const stable = await readVisualEvidenceJson(repoReal, VISUAL_SIGNOFF_STABLE_RECEIPT_REL);
  const stableDiagnostics = await readVisualEvidenceJson(repoReal, VISUAL_SIGNOFF_STABLE_DIAGNOSTICS_REL);
  const latestAttempt = await readVisualEvidenceJson(repoReal, VISUAL_SIGNOFF_LATEST_ATTEMPT_REL);
  const receipt = stable?.json || null;
  const diagnostics = stableDiagnostics?.json || null;
  const failures = [];
  if (!stable) failures.push('stable_receipt_missing');
  if (!stableDiagnostics) failures.push('stable_diagnostics_missing');
  if (diagnostics?.sftExitStatus !== 0 || diagnostics?.attemptStatus !== 'passed') failures.push('stable_diagnostics_sft_failed');
  if (visualReceiptBytes && stable && !Buffer.from(visualReceiptBytes).equals(stable.bytes)) failures.push('stable_receipt_bytes_mismatch');
  if (visualReceipt && stable && visualReceipt !== stable.json && JSON.stringify(visualReceipt) !== JSON.stringify(stable.json)) failures.push('stable_receipt_json_mismatch');

  const base = inspectVisualSignoffDiagnostics({
    visualReceipt: receipt,
    diagnostics,
    currentFrames,
    currentUiSourceDigest,
  });
  failures.push(...base.failures);
  const receiptSha256 = stable?.sha256 || null;
  if (!receiptSha256 || !DIGEST_RE.test(String(diagnostics?.receiptSha256 || '')) || diagnostics?.receiptSha256 !== receiptSha256) {
    failures.push('receipt_sha256_mismatch');
  }
  const expectedArchive = receiptSha256
    ? `.runs/release-testing/visual-signoff-receipt-archive/${receiptSha256}.json`
    : null;
  const archiveRel = normalizeVisualEvidenceRelPath(diagnostics?.immutableReceiptPath);
  if (!expectedArchive || archiveRel !== expectedArchive) failures.push('immutable_receipt_path_invalid');
  const archive = archiveRel ? await readVisualEvidenceJson(repoReal, archiveRel) : null;
  if (!archive) failures.push('immutable_receipt_missing');
  else if (archive.sha256 !== receiptSha256 || !archive.bytes.equals(stable.bytes)) failures.push('immutable_receipt_hash_mismatch');

  if (!latestAttempt) failures.push('latest_attempt_missing');
  if (latestAttempt?.json?.sftExitStatus !== 0) failures.push('latest_attempt_sft_failed');
  if (latestAttempt?.json?.receiptSha256 !== receiptSha256) failures.push('latest_attempt_receipt_mismatch');
  if (latestAttempt?.json?.receiptDigest !== receipt?.receiptDigest) failures.push('latest_attempt_receipt_digest_mismatch');
  if (latestAttempt?.json?.immutableReceiptPath !== expectedArchive) failures.push('latest_attempt_archive_mismatch');
  if (latestAttempt?.json?.frameManifestDigest !== diagnostics?.frameManifestDigest) failures.push('latest_attempt_manifest_mismatch');
  const latest = inspectVisualSignoffDiagnostics({
    visualReceipt: receipt,
    diagnostics: latestAttempt?.json,
    currentFrames,
    currentUiSourceDigest,
  });
  failures.push(...latest.failures.map(failure => `latest_attempt_${failure}`));
  return {
    ok: failures.length === 0,
    failures: [...new Set(failures)],
    violationsCount: base.violationsCount,
    visualRegression: base.visualRegression,
    visualReceipt: receipt,
    stableDiagnostics: diagnostics,
    latestAttempt: latestAttempt?.json || null,
    immutableReceiptPath: expectedArchive,
    receiptSha256,
  };
}

const HEX64_RE = /^[a-f0-9]{64}$/i;
const isHex64 = value => typeof value === 'string' && HEX64_RE.test(value.trim());
const UI_SOURCE_EXT_RE = /\.(?:mjs|js|ts|jsx|tsx|css|html)$/i;
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', '.runs', 'dist', 'build', 'coverage']);
const STUDIO_EXTRA_UI_SOURCE_PATHS = Object.freeze([
  'src/i18n.mjs',
  'src/i18n',
  'src/locales',
  'src/human-semantic-summary.mjs',
  'src/human-semantic-summary',
]);

export function readBaselineFrameHashesSync(repoRoot) {
  const absPath = path.resolve(String(repoRoot), 'artifacts/baselines/studio-ui-verify-baseline.json');
  try {
    const st = lstatSync(absPath);
    if (st.isSymbolicLink() || !st.isFile()) return {};
    const parsed = JSON.parse(readFileSync(absPath, 'utf8'));
    const hashes = parsed?.stableFramePixelHashes;
    if (!hashes || typeof hashes !== 'object' || Array.isArray(hashes)) return {};
    const out = {};
    for (const [stateId, value] of Object.entries(hashes)) {
      if (typeof stateId === 'string' && stateId && isHex64(value)) out[stateId] = value.trim().toLowerCase();
    }
    return out;
  } catch {
    return {};
  }
}

export function toCritiqueSelectionFrames(frames = []) {
  return (Array.isArray(frames) ? frames : []).map(frame => {
    const stateId = String(frame?.stateId ?? '');
    const viewportMatch = /-(\d+)x(\d+)-/.exec(stateId);
    const width = viewportMatch ? Number(viewportMatch[1]) : null;
    const rawTheme = String(frame?.theme ?? '').toLowerCase();
    const theme = rawTheme === 'dark' || rawTheme === 'light'
      ? rawTheme
      : (/^dark(?:-|$)/.test(stateId) ? 'dark' : 'light');
    const viewportTier = width === null ? 'desktop' : (width <= 768 ? 'narrow' : (width <= 1024 ? 'tablet' : 'desktop'));
    return {
      frameId: stateId,
      file: String(frame?.relativePath ?? frame?.file ?? ''),
      frameHash: String(frame?.screenshotSha256 ?? frame?.frameHash ?? ''),
      theme,
      viewportTier,
      state: 'normal',
    };
  }).filter(frame => frame.frameId && frame.file && frame.frameHash);
}

export function computeVisualCritiqueSelection({
  frames = [],
  baselineHashes = {},
  capacityContract = null,
  exemptions = [],
  currentUiSourceDigest = '',
} = {}) {
  const digests = {
    uiSourceDigest: typeof currentUiSourceDigest === 'string' ? currentUiSourceDigest : '',
  };
  return selectCritiqueFrames({
    frames: toCritiqueSelectionFrames(frames),
    baselineHashes: baselineHashes ?? {},
    capacityContract: capacityContract ?? null,
    exemptions: Array.isArray(exemptions) ? exemptions : [],
    digests,
    selectionPolicy: DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY,
  });
}

async function isRegularContainedFile(baseReal, absPath) {
  try {
    const st = await lstat(absPath);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    const realTarget = await realpath(absPath);
    return isInsideBase(baseReal, realTarget);
  } catch {
    return false;
  }
}

async function readContainedPackageScripts(baseReal, pkgAbsPath) {
  if (!await isRegularContainedFile(baseReal, pkgAbsPath)) return null;
  try {
    const parsed = JSON.parse(await readFile(pkgAbsPath, 'utf8'));
    return parsed?.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : null;
  } catch {
    return null;
  }
}

export async function isStudioSelfUiRepo(baseReal) {
  const pkgAbsPath = path.join(baseReal, 'package.json');
  if (!await isRegularContainedFile(baseReal, pkgAbsPath)) return false;
  try {
    const parsed = JSON.parse(await readFile(pkgAbsPath, 'utf8'));
    return typeof parsed?.name === 'string' && parsed.name.endsWith('studio-workspace');
  } catch {
    return false;
  }
}

export async function hasExplicitWebVerifyContract(repoReal) {
  const baseReal = await realpath(path.resolve(String(repoReal))).catch(() => path.resolve(String(repoReal)));
  if (await isRegularContainedFile(baseReal, path.join(baseReal, 'web-usability.json'))) {
    return { hasContract: true, hasWebUsability: true, hasVisualSignoffScript: false, hasVisualReceipt: false };
  }
  let hasVisualSignoffScript = false;
  const rootScripts = await readContainedPackageScripts(baseReal, path.join(baseReal, 'package.json'));
  if (typeof rootScripts?.['test:visual-signoff'] === 'string' && rootScripts['test:visual-signoff'].trim()) {
    hasVisualSignoffScript = true;
  }
  if (!hasVisualSignoffScript) {
    try {
      const pkgsDir = path.join(baseReal, 'packages');
      const st = await lstat(pkgsDir);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const subs = await readdir(pkgsDir, { withFileTypes: true });
        for (const sub of subs) {
          if (!sub.isDirectory() || sub.isSymbolicLink() || sub.name.startsWith('.')) continue;
          const subScripts = await readContainedPackageScripts(baseReal, path.join(pkgsDir, sub.name, 'package.json'));
          if (typeof subScripts?.['test:visual-signoff'] === 'string' && subScripts['test:visual-signoff'].trim()) {
            hasVisualSignoffScript = true;
            break;
          }
        }
      }
    } catch {}
  }
  const hasVisualReceipt = await isRegularContainedFile(baseReal, path.join(baseReal, '.runs/release-testing/visual-signoff-receipt.json'));
  const hasWebUsability = await isRegularContainedFile(baseReal, path.join(baseReal, 'web-usability.json'));
  return {
    hasContract: Boolean(hasWebUsability || hasVisualSignoffScript || hasVisualReceipt),
    hasWebUsability,
    hasVisualSignoffScript,
    hasVisualReceipt,
  };
}

async function resolveUiSourceDirs(baseReal, explicitRelPaths = null) {
  const candidates = [];
  if (Array.isArray(explicitRelPaths) && explicitRelPaths.length > 0) {
    for (const rel of explicitRelPaths) {
      const cleaned = String(rel || '').trim().replace(/^\/+/, '');
      if (cleaned && !cleaned.split('/').includes('..')) candidates.push(cleaned);
    }
  } else {
    candidates.push('src/ui');
    for (const extra of STUDIO_EXTRA_UI_SOURCE_PATHS) candidates.push(extra);
    try {
      const pkgsDir = path.join(baseReal, 'packages');
      const st = await lstat(pkgsDir);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const subs = await readdir(pkgsDir, { withFileTypes: true });
        for (const sub of subs.sort((a, b) => a.name.localeCompare(b.name))) {
          if (sub.isDirectory() && !sub.isSymbolicLink() && !sub.name.startsWith('.')) {
            candidates.push(`packages/${sub.name}/src/ui`);
            for (const extra of STUDIO_EXTRA_UI_SOURCE_PATHS) {
              candidates.push(`packages/${sub.name}/${extra}`);
            }
          }
        }
      }
    } catch {}
  }
  const existing = [];
  for (const rel of [...new Set(candidates)]) {
    const abs = path.join(baseReal, rel);
    try {
      const st = await lstat(abs);
      if (st.isSymbolicLink()) continue;
      const realSub = await realpath(abs);
      if (isInsideBase(baseReal, realSub)) {
        existing.push({ abs: realSub, isDir: st.isDirectory(), isFile: st.isFile() });
      }
    } catch {}
  }
  return existing;
}

export async function computeUiSourceContentDigest(repoReal, uiSourcePaths = null) {
  const baseReal = await realpath(path.resolve(String(repoReal))).catch(() => path.resolve(String(repoReal)));
  const roots = await resolveUiSourceDirs(baseReal, uiSourcePaths);
  const fileSet = new Set();

  const walk = async dirAbs => {
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_SCAN_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
      const full = path.join(dirAbs, ent.name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile() && UI_SOURCE_EXT_RE.test(ent.name)) {
        const realFile = await realpath(full).catch(() => null);
        if (realFile && isInsideBase(baseReal, realFile)) fileSet.add(realFile);
      }
    }
  };

  for (const r of roots) {
    if (r.isDir) await walk(r.abs);
    else if (r.isFile && UI_SOURCE_EXT_RE.test(r.abs)) fileSet.add(r.abs);
  }
  if (fileSet.size === 0) return null;

  const rows = [];
  for (const absFile of fileSet) {
    try {
      const bytes = await readFile(absFile);
      const rel = path.relative(baseReal, absFile).split('\\').join('/');
      const sha = createHash('sha256').update(bytes).digest('hex');
      rows.push(`${rel}:${sha}`);
    } catch {}
  }
  if (rows.length === 0) return null;
  rows.sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

export async function scanPngFilesDigest(baseReal, relDir) {
  const absDir = path.join(baseReal, relDir);
  let realDir;
  const empty = { frameCount: 0, digest: null, frames: [] };
  try {
    const st = await lstat(absDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return empty;
    realDir = await realpath(absDir);
    if (!isInsideBase(baseReal, realDir)) return empty;
  } catch {
    return empty;
  }

  const rows = [];
  const frames = [];
  const walkPng = async curDir => {
    const entries = await readdir(curDir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink() || ['diffs', 'video', 'traces'].includes(ent.name)) continue;
      const full = path.join(curDir, ent.name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) await walkPng(full);
      else if (st.isFile() && /\.png$/i.test(ent.name)) {
        const realFile = await realpath(full).catch(() => null);
        if (!realFile || !isInsideBase(baseReal, realFile)) continue;
        const bytes = await readFile(realFile).catch(() => null);
        if (!bytes) continue;
        const rel = path.relative(realDir, realFile).split('\\').join('/');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        rows.push(`${rel}:${sha256}`);
        frames.push({ stateId: rel.replace(/\.png$/i, ''), screenshotPath: realFile, relativePath: `${relDir}/${rel}`, screenshotSha256: sha256 });
      }
    }
  };
  await walkPng(realDir);
  if (rows.length === 0) return empty;
  rows.sort();
  frames.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return { frameCount: rows.length, digest: createHash('sha256').update(rows.join('\n')).digest('hex'), frames };
}

export { isHex64 };
