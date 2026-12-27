// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// 运行态源码过期检测（基于包自身根目录 import.meta.url）与阶段 ④ 收据摘要防假绿受控同步

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from 'skill-family-harness-node';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { scanPngFilesDigest } from '../test-suite-runner/three-track-probe.mjs';
import { inspectVisualSignoffEvidence } from '../test-suite-runner/visual-signoff-evidence.mjs';

const STUDIO_PKG_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCAN_TARGETS = ['package.json', 'bin', 'src'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.runs', 'dist', 'coverage']);

function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function collectFileSigs(baseDir, relEntry, outMap, contentMap = null) {
  const abs = join(baseDir, relEntry);
  let st;
  try {
    st = await lstat(abs);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return;
  if (st.isFile()) {
    const rel = relEntry.split('\\').join('/');
    outMap.set(rel, `${st.size}:${st.mtimeMs}:${st.ctimeMs}`);
    if (contentMap) {
      try {
        const bytes = await readFile(abs);
        contentMap.set(rel, createHash('sha256').update(bytes).digest('hex'));
      } catch {
        contentMap.set(rel, null);
      }
    }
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
      await collectFileSigs(baseDir, join(relEntry, ent.name), outMap, contentMap);
    } else if (ent.isFile() && /\.(?:mjs|js|cjs|css|html|json)$/i.test(ent.name)) {
      await collectFileSigs(baseDir, join(relEntry, ent.name), outMap, contentMap);
    }
  }
}

function digestFromContentMap(contentMap) {
  const hash = createHash('sha256');
  for (const k of [...contentMap.keys()].sort()) {
    hash.update(`${k}|${contentMap.get(k) ?? ''}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}

async function readPackageVersion(pkgRoot) {
  try {
    const parsed = JSON.parse(await readFile(join(pkgRoot, 'package.json'), 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null;
  } catch {
    return null;
  }
}

export async function computeStudioPackageSourceSnapshot(pkgRoot = STUDIO_PKG_ROOT) {
  const sigs = new Map();
  const contentHashes = new Map();
  for (const target of SCAN_TARGETS) {
    await collectFileSigs(pkgRoot, target, sigs, contentHashes);
  }
  const sortedKeys = [...sigs.keys()].sort();
  const version = await readPackageVersion(pkgRoot);
  return {
    digest: digestFromContentMap(contentHashes),
    fileCount: sortedKeys.length,
    sigs,
    contentHashes,
    version,
  };
}

async function computeLightSnapshot(pkgRoot) {
  const sigs = new Map();
  for (const target of SCAN_TARGETS) {
    await collectFileSigs(pkgRoot, target, sigs, null);
  }
  return { sigs, version: await readPackageVersion(pkgRoot) };
}

export function createRuntimeFreshnessTracker({
  pkgRoot = STUDIO_PKG_ROOT,
  canRestart = false,
  ttlMs = 5000,
  onFreshnessChange = null,
  onChange = null,
  onStateChange = null,
} = {}) {
  const notifyFreshnessChange = typeof onFreshnessChange === 'function'
    ? onFreshnessChange
    : (typeof onChange === 'function' ? onChange : (typeof onStateChange === 'function' ? onStateChange : null));
  let bootSnap = null;
  const bootPromise = computeStudioPackageSourceSnapshot(pkgRoot).then(s => {
    bootSnap = s;
    return s;
  }).catch(() => ({ digest: 'unknown', fileCount: 0, sigs: new Map(), contentHashes: new Map(), version: null }));
  let lastCheckedAt = 0;
  let lastResult = null;
  let lastStateKey = null;
  const contentHashCache = new Map();
  const cachedContentHash = async (relPath, sig) => {
    const key = `${relPath}|${sig}`;
    if (contentHashCache.has(key)) return contentHashCache.get(key);
    let hash = null;
    try {
      hash = createHash('sha256').update(await readFile(join(pkgRoot, relPath))).digest('hex');
    } catch {
      hash = null;
    }
    contentHashCache.set(key, hash);
    if (contentHashCache.size > 2000) {
      const first = contentHashCache.keys().next().value;
      if (first) contentHashCache.delete(first);
    }
    return hash;
  };

  const inspectFreshness = async (force = false) => {
    const boot = bootSnap || await bootPromise;
    const now = Date.now();
    if (!force && lastResult && (now - lastCheckedAt) < ttlMs) {
      return lastResult;
    }
    const curLight = await computeLightSnapshot(pkgRoot).catch(() => ({ sigs: boot.sigs, version: boot.version }));
    const bootVersion = typeof boot.version === 'string' ? boot.version : null;
    const diskVersion = typeof curLight.version === 'string' ? curLight.version : null;
    const sigChangedFiles = [];
    for (const [k, v] of curLight.sigs.entries()) {
      if (boot.sigs.get(k) !== v) sigChangedFiles.push(k);
    }
    for (const k of boot.sigs.keys()) {
      if (!curLight.sigs.has(k)) sigChangedFiles.push(k);
    }
    sigChangedFiles.sort();
    const versionChanged = Boolean(boot.digest !== 'unknown' && bootVersion !== diskVersion);
    const contentHashes = new Map();
    let contentChangedCount = 0;
    const changedFiles = [];
    if (boot.digest === 'unknown') {
      for (const [k, v] of curLight.sigs.entries()) contentHashes.set(k, await cachedContentHash(k, v));
    } else if (versionChanged) {
      for (const [k, v] of curLight.sigs.entries()) {
        const bootHash = boot.contentHashes.get(k);
        const hash = boot.sigs.get(k) === v ? bootHash : await cachedContentHash(k, v);
        contentHashes.set(k, hash ?? null);
        if (hash !== bootHash) {
          contentChangedCount += 1;
          if (changedFiles.length < 8) changedFiles.push(k);
        }
      }
      for (const k of boot.sigs.keys()) {
        if (!curLight.sigs.has(k)) {
          contentHashes.set(k, null);
          contentChangedCount += 1;
          if (changedFiles.length < 8) changedFiles.push(k);
        }
      }
    } else {
      for (const [k, v] of boot.sigs.entries()) {
        const curSig = curLight.sigs.get(k);
        if (curSig === v) {
          contentHashes.set(k, boot.contentHashes.get(k) ?? null);
          continue;
        }
        if (curSig === undefined) {
          contentHashes.set(k, null);
          contentChangedCount += 1;
          if (changedFiles.length < 8) changedFiles.push(k);
          continue;
        }
        const hash = await cachedContentHash(k, curSig);
        const bootHash = boot.contentHashes.get(k) ?? null;
        contentHashes.set(k, hash);
        if (hash !== bootHash) {
          contentChangedCount += 1;
          if (changedFiles.length < 8) changedFiles.push(k);
        }
      }
      for (const [k, v] of curLight.sigs.entries()) {
        if (boot.sigs.has(k)) continue;
        contentHashes.set(k, await cachedContentHash(k, v));
        contentChangedCount += 1;
        if (changedFiles.length < 8) changedFiles.push(k);
      }
    }
    const curDigest = boot.digest === 'unknown' ? 'unknown' : digestFromContentMap(contentHashes);
    const stale = Boolean(boot.digest !== 'unknown' && (versionChanged || contentChangedCount > 0 || curDigest !== boot.digest));
    const stateKey = `${bootVersion ?? ''}|${diskVersion ?? ''}|${boot.digest}|${curDigest}`;
    lastCheckedAt = now;
    if (lastResult && lastStateKey === stateKey) {
      return lastResult;
    }
    lastStateKey = stateKey;
    lastResult = {
      stale,
      bootDigest: boot.digest,
      currentDigest: curDigest,
      diskDigest: curDigest,
      bootVersion,
      diskVersion,
      changedCount: contentChangedCount,
      changedFiles,
      canRestart: Boolean(canRestart),
      pid: process.pid,
      stateKey,
      updatedAt: new Date().toISOString(),
    };
    if (typeof notifyFreshnessChange === 'function') {
      try { await notifyFreshnessChange(lastResult); } catch {}
    }
    return lastResult;
  };

  return {
    pkgRoot,
    get bootDigest() { return bootSnap?.digest || null; },
    get bootVersion() { return bootSnap?.version ?? null; },
    get diskVersion() { return lastResult?.diskVersion ?? null; },
    get stateKey() { return lastStateKey; },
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
    return { ok: false, statusCode: 404, code: 'SFT_RUNS_NOT_FOUND', i18nKey: 'server.error.runtime_freshness_1', i18nParams: {  }, error: '当前仓库不存在 artifacts/tests/sft-runs.json。' };
  }
  let runsDoc;
  try {
    runsDoc = JSON.parse(await readFile(runsLoc.abs, 'utf8'));
  } catch {
    return { ok: false, statusCode: 400, code: 'INVALID_SFT_RUNS_JSON', i18nKey: 'server.error.runtime_freshness_2', i18nParams: {  }, error: 'artifacts/tests/sft-runs.json 解析失败。' };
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
      i18nKey: 'server.error.runtime_freshness_3', i18nParams: {  }, error: 'artifacts/tests/sft-runs.json 中未找到可同步的已声明 JSON 收据引用。',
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
        i18nKey: 'server.error.runtime_freshness_4', i18nParams: { p1: relPath }, error: `声明引用的收据文件缺失或越界：${relPath}`,
      };
    }
    const bytes = await readFile(recLoc.abs);
    let parsed;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      return { ok: false, statusCode: 409, code: 'RECEIPT_INVALID_JSON', i18nKey: 'server.error.runtime_freshness_5', i18nParams: { p1: relPath }, error: `收据文件 JSON 无效：${relPath}` };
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
        i18nKey: 'server.error.runtime_freshness_6', i18nParams: { p1: relPath }, error: `磁盘收据 ${relPath} 尚未全部通过，禁止同步摘要以掩盖真实失败。`,
      };
    }
    // 源码指纹防过期核验（Carbon P1-6）
    if (parsed?.actualUiSourceDigest && parsed?.expectedUiSourceDigest && parsed.actualUiSourceDigest !== parsed.expectedUiSourceDigest) {
      return {
        ok: false,
        statusCode: 409,
        code: 'STALE_RECEIPT_SOURCE_DIGEST',
        i18nKey: 'server.error.runtime_freshness_7', i18nParams: { p1: relPath }, error: `视觉签收收据 ${relPath} 的源码指纹不匹配，请先重跑视觉签收再同步摘要。`,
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
            i18nKey: 'server.error.runtime_freshness_8', i18nParams: { p1: relPath }, error: `检测到前端 UI 源码在 ${relPath} 生成之后又有改动，请先重跑视觉签收后再同步摘要。`,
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
        i18nKey: 'server.error.runtime_freshness_9', i18nParams: {  }, error: '规范视觉收据缺少预期 kind，已按失败关闭并禁止同步摘要。',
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
          i18nKey: 'server.error.runtime_freshness_10', i18nParams: { p1: integrity.failures.join(', ') }, error: `视觉诊断、最近尝试、不可变归档或当前帧未通过完整性核验（${integrity.failures.join(', ')}），禁止同步摘要。`,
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

async function sha256PrefixedForFile(absPath) {
  const bytes = await readFile(absPath);
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function resolveWorkspaceTargetFile(repoReal, targetRepo, targetPath, workspaceParentReal) {
  if (typeof targetRepo !== 'string' || !targetRepo.trim() || targetRepo.includes('\0')) return null;
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) return null;
  const repoAbs = resolve(repoReal, targetRepo);
  try {
    await assertSafePathWithinBase(workspaceParentReal, repoAbs);
    const repoSt = await lstat(repoAbs);
    if (repoSt.isSymbolicLink() || !repoSt.isDirectory()) return null;
    const targetAbs = resolve(repoAbs, targetPath);
    await assertSafePathWithinBase(workspaceParentReal, targetAbs);
    await assertSafePathWithinBase(repoAbs, targetAbs);
    const st = await lstat(targetAbs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const targetReal = await realpath(targetAbs);
    await assertSafePathWithinBase(workspaceParentReal, targetReal);
    await assertSafePathWithinBase(repoAbs, targetReal);
    return { abs: targetReal, stat: st };
  } catch {
    return null;
  }
}

/**
 * 受控同步 Studio 派生对齐文件摘要（artifacts/upstream-bindings.json 与
 * artifacts/portfolio-allocations.json），所有路径均经 contained 与 lstat 非符号链接校验。
 */
export async function syncAlignmentBindingDigests({ repoReal, enqueueWrite = null } = {}) {
  let baseReal;
  try {
    baseReal = await realpath(resolve(String(repoReal)));
  } catch {
    return { ok: true, updatedFiles: [], updatedCount: 0, updates: [] };
  }
  const workspaceParent = dirname(baseReal);
  const workspaceParentReal = await realpath(workspaceParent).catch(() => workspaceParent);
  const updatedFiles = [];
  const updates = [];
  const pendingWrites = [];
  let updatedCount = 0;

  const upstreamLoc = await resolveContainedRegularFile(baseReal, 'artifacts/upstream-bindings.json');
  if (upstreamLoc) {
    let upstreamDoc;
    try {
      upstreamDoc = JSON.parse(await readFile(upstreamLoc.abs, 'utf8'));
    } catch {
      return { ok: false, statusCode: 400, code: 'INVALID_ALIGNMENT_BINDINGS_JSON', error: 'artifacts/upstream-bindings.json 解析失败。' };
    }
    let fileChanged = 0;
    for (const binding of Array.isArray(upstreamDoc?.bindings) ? upstreamDoc.bindings : []) {
      if (!binding || typeof binding.localPath !== 'string') continue;
      const loc = await resolveContainedRegularFile(baseReal, binding.localPath);
      if (!loc) continue;
      const digest = await sha256PrefixedForFile(loc.abs);
      if (binding.localDigest !== digest) {
        const previous = binding.localDigest ?? null;
        binding.localDigest = digest;
        fileChanged += 1;
        updatedCount += 1;
        updates.push({
          file: upstreamLoc.rel,
          field: 'localDigest',
          uid: typeof binding.localUid === 'string' ? binding.localUid : null,
          path: binding.localPath,
          previous,
          digest,
        });
      }
    }
    if (fileChanged > 0) {
      updatedFiles.push(upstreamLoc.rel);
      pendingWrites.push({ abs: upstreamLoc.abs, doc: upstreamDoc });
    }
  }

  const portfolioLoc = await resolveContainedRegularFile(baseReal, 'artifacts/portfolio-allocations.json');
  if (portfolioLoc) {
    let portfolioDoc;
    try {
      portfolioDoc = JSON.parse(await readFile(portfolioLoc.abs, 'utf8'));
    } catch {
      return { ok: false, statusCode: 400, code: 'INVALID_PORTFOLIO_ALLOCATIONS_JSON', error: 'artifacts/portfolio-allocations.json 解析失败。' };
    }
    let fileChanged = 0;
    for (const item of Array.isArray(portfolioDoc?.items) ? portfolioDoc.items : []) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.sourcePath === 'string') {
        const sourceLoc = await resolveContainedRegularFile(baseReal, item.sourcePath);
        if (sourceLoc) {
          const digest = await sha256PrefixedForFile(sourceLoc.abs);
          if (item.sourceDigest !== digest) {
            const previous = item.sourceDigest ?? null;
            item.sourceDigest = digest;
            fileChanged += 1;
            updatedCount += 1;
            updates.push({
              file: portfolioLoc.rel,
              field: 'sourceDigest',
              uid: typeof item.sourceUid === 'string' ? item.sourceUid : null,
              path: item.sourcePath,
              previous,
              digest,
            });
          }
        }
      }
      for (const allocation of Array.isArray(item.allocations) ? item.allocations : []) {
        if (!allocation || typeof allocation !== 'object') continue;
        const targetLoc = await resolveWorkspaceTargetFile(
          baseReal,
          allocation.targetRepo,
          allocation.targetPath,
          workspaceParentReal,
        );
        if (!targetLoc) continue;
        const digest = await sha256PrefixedForFile(targetLoc.abs);
        if (allocation.targetDigest !== digest) {
          const previous = allocation.targetDigest ?? null;
          allocation.targetDigest = digest;
          fileChanged += 1;
          updatedCount += 1;
          updates.push({
            file: portfolioLoc.rel,
            field: 'targetDigest',
            uid: typeof allocation.targetUid === 'string' ? allocation.targetUid : null,
            path: allocation.targetPath,
            targetRepo: typeof allocation.targetRepo === 'string' ? allocation.targetRepo : null,
            previous,
            digest,
          });
        }
      }
    }
    if (fileChanged > 0) {
      updatedFiles.push(portfolioLoc.rel);
      pendingWrites.push({ abs: portfolioLoc.abs, doc: portfolioDoc });
    }
  }

  const writeUpdatedFiles = async () => {
    for (const pending of pendingWrites) {
      await writeFileAtomic(dirname(pending.abs), basename(pending.abs), `${JSON.stringify(pending.doc, null, 2)}\n`);
    }
    return { ok: true, updatedFiles, updatedCount, updates };
  };
  if (pendingWrites.length === 0) return { ok: true, updatedFiles: [], updatedCount: 0, updates: [] };
  if (typeof enqueueWrite === 'function') return enqueueWrite(writeUpdatedFiles);
  return writeUpdatedFiles();
}
