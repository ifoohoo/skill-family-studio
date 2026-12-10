// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 测试脚本发现、单脚本路径防逃逸校验与仓外运行收据实时状态推导。

import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import {
  computePathDigest,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import {
  computeRepoCompositeFingerprint,
  computeSourceFingerprint,
} from './fingerprint.mjs';
import {
  DISCOVERABLE_TEST_EXT_RE,
  isInsideBase,
  makeHttpError,
  readJsonSafeNoFollow,
  SKIP_FINGERPRINT_DIRS,
  TEST_FILE_EXT_RE,
} from './shared.mjs';

export async function discoverRepoTestFiles(repoReal) {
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

export async function validateSingleTestFile(repoReal, rawTestFile) {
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
