// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// 视觉签收证据的受控发布与完整性读取：最近失败不得被旧稳定收据掩盖。

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { publishFileOrReplace } from 'skill-family-harness-node';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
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
