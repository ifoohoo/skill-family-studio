// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// 运行态源码过期检测（基于包自身根目录 import.meta.url）与阶段 ④ 收据摘要防假绿受控同步

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from 'skill-family-harness-node';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { scanPngFilesDigest } from '../test-suite-runner/three-track-probe.mjs';
import { inspectVisualSignoffEvidence } from '../test-suite-runner/visual-signoff-evidence.mjs';

const STUDIO_PKG_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCAN_TARGETS = ['package.json', 'bin', 'src'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.runs', 'dist', 'coverage']);

async function collectFileSigs(baseDir, relEntry, outMap) {
  const abs = join(baseDir, relEntry);
  let st;
  try {
    st = await lstat(abs);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return;
  if (st.isFile()) {
    outMap.set(relEntry.split('\\').join('/'), `${st.size}:${Math.floor(st.mtimeMs)}`);
    return;
  }
  if (!st.isDirectory()) return;
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      await collectFileSigs(baseDir, join(relEntry, ent.name), outMap);
    } else if (ent.isFile() && /\.(?:mjs|js|cjs|css|html|json)$/i.test(ent.name)) {
      await collectFileSigs(baseDir, join(relEntry, ent.name), outMap);
    }
  }
}

export async function computeStudioPackageSourceSnapshot(pkgRoot = STUDIO_PKG_ROOT) {
  const sigs = new Map();
  for (const target of SCAN_TARGETS) {
    await collectFileSigs(pkgRoot, target, sigs);
  }
  const sortedKeys = [...sigs.keys()].sort();
  const hash = createHash('sha256');
  for (const k of sortedKeys) {
    hash.update(`${k}|${sigs.get(k)}\n`);
  }
  return {
    digest: hash.digest('hex').slice(0, 16),
    fileCount: sortedKeys.length,
    sigs,
  };
}

export function createRuntimeFreshnessTracker({
  pkgRoot = STUDIO_PKG_ROOT,
  canRestart = false,
  ttlMs = 5000,
} = {}) {
  let bootSnap = null;
  let bootPromise = computeStudioPackageSourceSnapshot(pkgRoot).then(s => {
    bootSnap = s;
    return s;
  }).catch(() => ({ digest: 'unknown', fileCount: 0, sigs: new Map() }));
  let lastCheckedAt = 0;
  let lastResult = null;

  const inspectFreshness = async (force = false) => {
    const boot = bootSnap || await bootPromise;
    const now = Date.now();
    if (!force && lastResult && (now - lastCheckedAt) < ttlMs) {
      return lastResult;
    }
    const cur = await computeStudioPackageSourceSnapshot(pkgRoot).catch(() => boot);
    let changedCount = 0;
    const changedFiles = [];
    for (const [k, v] of cur.sigs.entries()) {
      if (boot.sigs.get(k) !== v) {
        changedCount += 1;
        if (changedFiles.length < 8) changedFiles.push(k);
      }
    }
    for (const k of boot.sigs.keys()) {
      if (!cur.sigs.has(k)) {
        changedCount += 1;
        if (changedFiles.length < 8) changedFiles.push(k);
      }
    }
    const stale = Boolean(boot.digest !== 'unknown' && cur.digest !== boot.digest);
    lastCheckedAt = now;
    lastResult = {
      stale,
      bootDigest: boot.digest,
      currentDigest: cur.digest,
      changedCount,
      changedFiles,
      canRestart: Boolean(canRestart),
      pid: process.pid,
    };
    return lastResult;
  };

  return {
    pkgRoot,
    get bootDigest() { return bootSnap?.digest || null; },
    inspectFreshness,
  };
}

async function resolveContainedRegularFile(repoReal, relPath) {
  const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\0')) return null;
  const abs = resolve(repoReal, cleanRel);
  const rel = relative(repoReal, abs).split('\\').join('/');
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return null;
  let st;
  try {
    await assertSafePathWithinBase(repoReal, abs);
    st = await lstat(abs);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  return { abs, rel, stat: st };
}

async function hasNewerFileUnderDir(dirAbs, thresholdMs) {
  let entries;
  try {
    entries = await readdir(dirAbs, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = join(dirAbs, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      if (await hasNewerFileUnderDir(full, thresholdMs)) return true;
    } else if (ent.isFile() && /\.(?:mjs|js|css|html)$/i.test(ent.name)) {
      try {
        const st = await lstat(full);
        if (!st.isSymbolicLink() && st.mtimeMs > thresholdMs) return true;
      } catch {}
    }
  }
  return false;
}

/**
 * 阶段 ④ 受控同步测试收据摘要（严防过期收据与失败收据洗绿）：
 * 仅允许同步 artifacts/tests/sft-runs.json 中已声明引用的仓内非符号链接收据文件。
 */
export async function syncVerifiedReceiptDigest({
  repoReal,
  receiptRelPath = null,
  enqueueWrite = null,
  refreshLockFn = null,
} = {}) {
  const runsLoc = await resolveContainedRegularFile(repoReal, 'artifacts/tests/sft-runs.json');
  if (!runsLoc) {
    return { ok: false, statusCode: 404, code: 'SFT_RUNS_NOT_FOUND', error: '当前仓库不存在 artifacts/tests/sft-runs.json。' };
  }
  let runsDoc;
  try {
    runsDoc = JSON.parse(await readFile(runsLoc.abs, 'utf8'));
  } catch {
    return { ok: false, statusCode: 400, code: 'INVALID_SFT_RUNS_JSON', error: 'artifacts/tests/sft-runs.json 解析失败。' };
  }

  // 收集 sft-runs.json 中已声明引用的收据节点
  const refNodes = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const candPath = typeof node.path === 'string'
      ? node.path
      : (typeof node.receiptPath === 'string' ? node.receiptPath : (typeof node.file === 'string' ? node.file : ''));
    if (candPath && candPath.endsWith('.json') && ('sha256' in node || 'digest' in node)) {
      if (!receiptRelPath || candPath === receiptRelPath) {
        refNodes.push({ node, relPath: candPath });
      }
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(runsDoc);

  if (refNodes.length === 0) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NO_DECLARED_RECEIPT_REF',
      error: 'artifacts/tests/sft-runs.json 中未找到可同步的已声明 JSON 收据引用。',
    };
  }

  const verifiedMap = new Map();
  for (const { relPath } of refNodes) {
    if (verifiedMap.has(relPath)) continue;
    const recLoc = await resolveContainedRegularFile(repoReal, relPath);
    if (!recLoc) {
      return {
        ok: false,
        statusCode: 409,
        code: 'RECEIPT_FILE_MISSING_OR_UNSAFE',
        error: `声明引用的收据文件缺失或越界：${relPath}`,
      };
    }
    const bytes = await readFile(recLoc.abs);
    let parsed;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      return { ok: false, statusCode: 409, code: 'RECEIPT_INVALID_JSON', error: `收据文件 JSON 无效：${relPath}` };
    }
    const failedByOk = parsed?.ok === false;
    const failedByFindings = Number(parsed?.findingCount ?? (Array.isArray(parsed?.findings) ? parsed.findings.length : 0)) > 0;
    const failedByViolations = Number(parsed?.violationsCount ?? (Array.isArray(parsed?.violations) ? parsed.violations.length : 0)) > 0;
    const failedByStatus = ['failed', 'fail', 'error'].includes(String(parsed?.status || parsed?.overallStatus || '').toLowerCase());
    if (failedByOk || failedByFindings || failedByViolations || failedByStatus) {
      return {
        ok: false,
        statusCode: 409,
        code: 'RECEIPT_NOT_PASSED',
        error: `磁盘收据 ${relPath} 尚未全部通过，禁止同步摘要以掩盖真实失败。`,
      };
    }
    // 源码指纹防过期核验（Carbon P1-6）
    if (parsed?.actualUiSourceDigest && parsed?.expectedUiSourceDigest && parsed.actualUiSourceDigest !== parsed.expectedUiSourceDigest) {
      return {
        ok: false,
        statusCode: 409,
        code: 'STALE_RECEIPT_SOURCE_DIGEST',
        error: `视觉签收收据 ${relPath} 的源码指纹不匹配，请先重跑视觉签收再同步摘要。`,
      };
    }
    if (parsed?.actualUiSourceDigest || parsed?.uiSourceDigest || relPath.includes('visual-signoff-receipt.json')) {
      const uiCandidates = [
        join(repoReal, 'packages/skill-family-studio/src/ui'),
        join(repoReal, 'src/ui'),
      ];
      for (const uiDir of uiCandidates) {
        if (await hasNewerFileUnderDir(uiDir, recLoc.stat.mtimeMs + 1500)) {
          return {
            ok: false,
            statusCode: 409,
            code: 'STALE_RECEIPT_SOURCE_DIGEST',
            error: `检测到前端 UI 源码在 ${relPath} 生成之后又有改动，请先重跑视觉签收后再同步摘要。`,
          };
        }
      }
    }
    const canonicalVisualRel = '.runs/release-testing/visual-signoff-receipt.json';
    const canonicalVisualLoc = await resolveContainedRegularFile(repoReal, canonicalVisualRel);
    const isCanonicalVisualReceipt = recLoc.rel === canonicalVisualRel || Boolean(
      canonicalVisualLoc
      && recLoc.stat.dev === canonicalVisualLoc.stat.dev
      && recLoc.stat.ino === canonicalVisualLoc.stat.ino,
    );
    const isVisualReceipt = parsed?.kind === 'skill-family-test.visual-signoff-receipt' || isCanonicalVisualReceipt;
    if (isCanonicalVisualReceipt && parsed?.kind !== 'skill-family-test.visual-signoff-receipt') {
      return {
        ok: false,
        statusCode: 409,
        code: 'VISUAL_DIAGNOSTICS_NOT_PASSED',
        error: '规范视觉收据缺少预期 kind，已按失败关闭并禁止同步摘要。',
      };
    }
    if (isVisualReceipt) {
      const current = await scanPngFilesDigest(repoReal, '.runs/release-testing/visual-signoff-frames');
      const integrity = await inspectVisualSignoffEvidence({
        repoReal,
        visualReceipt: parsed,
        visualReceiptBytes: bytes,
        currentFrames: current.frames,
      });
      if (!integrity.ok) {
        return {
          ok: false,
          statusCode: 409,
          code: 'VISUAL_DIAGNOSTICS_NOT_PASSED',
          error: `视觉诊断、最近尝试、不可变归档或当前帧未通过完整性核验（${integrity.failures.join(', ')}），禁止同步摘要。`,
        };
      }
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    verifiedMap.set(relPath, { sha256, digest: `sha256:${sha256}` });
  }

  const doWrite = async () => {
    let updatedCount = 0;
    for (const { node, relPath } of refNodes) {
      const info = verifiedMap.get(relPath);
      if (!info) continue;
      if ('sha256' in node && node.sha256 !== info.sha256) {
        node.sha256 = info.sha256;
        updatedCount += 1;
      }
      if ('digest' in node && node.digest !== info.digest) {
        node.digest = info.digest;
        updatedCount += 1;
      }
    }
    if (updatedCount > 0) {
      await writeFileAtomic(dirname(runsLoc.abs), 'sft-runs.json', `${JSON.stringify(runsDoc, null, 2)}\n`);
    }
    let lockRefreshed = false;
    if (updatedCount > 0 && typeof refreshLockFn === 'function') {
      await refreshLockFn().catch(() => {});
      lockRefreshed = true;
    }
    return {
      ok: true,
      updatedCount,
      lockRefreshed,
      syncedReceipts: [...verifiedMap.entries()].map(([path, info]) => ({ path, sha256: info.sha256 })),
    };
  };

  if (typeof enqueueWrite === 'function') {
    return enqueueWrite(doWrite);
  }
  return doWrite();
}
