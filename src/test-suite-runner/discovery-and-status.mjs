// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 测试脚本发现、单脚本路径防逃逸校验与仓外运行收据实时状态推导。

import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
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
  resolveCommandExecutable,
  SKIP_FINGERPRINT_DIRS,
  TEST_FILE_EXT_RE,
} from './shared.mjs';
import { DEFAULT_SINGLE_PER_FILE_TIMEOUT_MS } from './watchdog-and-diagnostics.mjs';
import {
  inspectRepoGitHeadAndCleanState,
  readEvaluatedRemoteTestReceipt,
  REMOTE_RECOMMENDED_COMMAND,
} from './remote-receipts.mjs';
import { applyRemoteNonNodeBindings } from './remote-binding.mjs';

const EXTRA_SKIP_TEST_DIRS = new Set(['.venv', 'venv', '__pycache__', '.pytest_cache', 'dist', 'build', 'node_modules']);

function isPythonTestFileName(name) {
  const n = String(name || '');
  if (!n || n === '__init__.py' || n === 'conftest.py') return false;
  return /^test_.+\.py$/i.test(n) || /_test\.py$/i.test(n);
}

function deriveSuiteGroup(relPath) {
  const segs = String(relPath || '').split('/').filter(Boolean);
  if (segs.length >= 2 && ['scenes', 'packages', 'apps'].includes(segs[0])) {
    return `${segs[0]}/${segs[1]}`;
  }
  return segs[0] || 'tests';
}

/**
 * 统一递归扫描仓库测试脚本（Node + Python），排除符号链接与缓存目录，返回含 runtimeKind 与 suiteGroup 的明细数组。
 */
export async function discoverRepoTestFilesDetailed(repoReal) {
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const roots = ['test', 'tests', '__tests__'];
  for (const container of ['packages', 'scenes', 'apps']) {
    try {
      const containerDir = join(baseReal, container);
      const subs = await readdir(containerDir, { withFileTypes: true }).catch(() => []);
      for (const s of subs.sort((a, b) => a.name.localeCompare(b.name))) {
        if (s.isDirectory() && !s.name.startsWith('.') && !EXTRA_SKIP_TEST_DIRS.has(s.name)) {
          roots.push(`${container}/${s.name}/test`);
          roots.push(`${container}/${s.name}/tests`);
          if (container === 'packages') roots.push(`${container}/${s.name}/__tests__`);
        }
      }
    } catch {}
  }

  const discovered = new Map();
  const walk = async absDir => {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_FINGERPRINT_DIRS.has(ent.name) || EXTRA_SKIP_TEST_DIRS.has(ent.name)) continue;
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
      } else if (st.isFile()) {
        let runtimeKind = null;
        if (DISCOVERABLE_TEST_EXT_RE.test(ent.name)) runtimeKind = 'node';
        else if (isPythonTestFileName(ent.name)) runtimeKind = 'python';
        if (!runtimeKind) continue;
        const rel = relative(baseReal, full).split('\\').join('/');
        if (!discovered.has(rel)) {
          discovered.set(rel, {
            path: rel,
            name: ent.name,
            runtimeKind,
            suiteGroup: deriveSuiteGroup(rel),
          });
        }
      }
    }
  };

  for (const relRoot of roots) {
    const absRoot = join(baseReal, relRoot);
    try {
      const st = await lstat(absRoot);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const realSub = await realpath(absRoot);
        if (isInsideBase(baseReal, realSub)) {
          await walk(realSub);
        }
      }
    } catch {}
  }

  return [...discovered.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export async function discoverRepoTestFiles(repoReal, { runtimeKind = 'node' } = {}) {
  const detailed = await discoverRepoTestFilesDetailed(repoReal);
  const filtered = runtimeKind === 'all'
    ? detailed
    : detailed.filter(item => item.runtimeKind === runtimeKind);
  return filtered.map(item => item.path);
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
  const derivedRuntimeBase = opts.runtimeBaseDir || (
    !opts.homeDir && runtimeDir
      ? (basename(resolve(String(runtimeDir))) === computePathDigest(repoReal) ? dirname(resolve(String(runtimeDir))) : resolve(String(runtimeDir)))
      : null
  );
  if (track === 'draft' && !effectiveOverlayDir && sliceId) {
    const layout = await resolveStudioRuntimeLayout({
      workspaceRoot: repoReal,
      homeDir: opts.homeDir || null,
      runtimeBaseDir: derivedRuntimeBase,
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

  const [stored, discoveredTestFilesDetailed] = await Promise.all([
    readRepoTestRunState(repoReal, runtimeDir, { track, sliceId }),
    discoverRepoTestFilesDetailed(repoReal).catch(() => []),
  ]);
  const discoveredRuntimeKinds = [...new Set(discoveredTestFilesDetailed.map(d => d.runtimeKind))];
  const discoveredPythonFiles = discoveredTestFilesDetailed
    .filter(d => d.runtimeKind === 'python')
    .map(d => d.path);
  const [remoteReceipt, remoteGitState] = await Promise.all([
    readEvaluatedRemoteTestReceipt({
      repoReal,
      runtimeDir,
      discoveredPythonFiles,
    }).catch(() => null),
    discoveredRuntimeKinds.includes('python')
      ? inspectRepoGitHeadAndCleanState(repoReal).catch(() => null)
      : Promise.resolve(null),
  ]);
  await applyRemoteNonNodeBindings({
    repoReal,
    testFiles: discoveredTestFilesDetailed,
    explicitMappings: remoteReceipt?.fileBindings || {},
  }).catch(() => {});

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
      discoveredTestFilesDetailed,
      discoveredRuntimeKinds,
      remoteReceipt,
      remoteGitState,
      remoteRecommendedCommand: REMOTE_RECOMMENDED_COMMAND,
    };
  }

  const latestReceipt = stored.latestReceipt || null;
  const candidatePass = stored.lastPassedReceipt
    || (Boolean(latestReceipt?.passedSigned)
      && latestReceipt?.status === 'passed'
      && latestReceipt?.mode !== 'single'
      && !latestReceipt?.fingerprintDrifted
      && !latestReceipt?.terminationReason
      ? latestReceipt
      : null);
  const lastPassedReceipt = (
    candidatePass
    && Boolean(candidatePass.passedSigned)
    && candidatePass.status === 'passed'
    && candidatePass.mode !== 'single'
    && !candidatePass.fingerprintDrifted
    && !candidatePass.terminationReason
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
    discoveredTestFilesDetailed,
    discoveredRuntimeKinds,
    remoteReceipt,
    remoteGitState,
    remoteRecommendedCommand: REMOTE_RECOMMENDED_COMMAND,
  };
}

export async function resolveTargetPackageJson(execRoot) {
  try {
    const pkgPath = join(execRoot, 'package.json');
    const st = await lstat(pkgPath);
    if (!st.isSymbolicLink() && st.isFile()) {
      return JSON.parse(await readFile(pkgPath, 'utf8'));
    }
  } catch {}
  return null;
}

export async function resolveRunCommand({ execRoot, cleanMode, testFile, effectivePathEnv, pkg }) {
  if (cleanMode === 'single') {
    const checked = await validateSingleTestFile(execRoot, testFile);
    return {
      cmd: process.execPath,
      args: ['--test', `--test-timeout=${DEFAULT_SINGLE_PER_FILE_TIMEOUT_MS}`, checked.realPath],
      resolvedSingleRel: checked.relPath,
    };
  }
  const scriptName = cleanMode === 'smoke' ? 'test:smoke' : 'test';
  const hasScript = Boolean(pkg?.scripts && typeof pkg.scripts[scriptName] === 'string' && pkg.scripts[scriptName].trim());
  if (hasScript) {
    const pnpmBin = await resolveCommandExecutable('pnpm', effectivePathEnv);
    const npmBin = await resolveCommandExecutable('npm', effectivePathEnv);
    if (pnpmBin) {
      return { cmd: pnpmBin, args: cleanMode === 'smoke' ? ['run', 'test:smoke'] : ['test'], resolvedSingleRel: null };
    }
    if (npmBin) {
      return { cmd: npmBin, args: cleanMode === 'smoke' ? ['run', 'test:smoke'] : ['test'], resolvedSingleRel: null };
    }
    throw makeHttpError(500, '未找到可用的 pnpm 或 npm 命令执行 package.json 测试脚本。', 'PACKAGE_MANAGER_UNAVAILABLE');
  }
  const detailed = await discoverRepoTestFilesDetailed(execRoot);
  const discovered = detailed.filter(d => d.runtimeKind === 'node').map(d => d.path);
  const pythonFiles = detailed.filter(d => d.runtimeKind === 'python');
  if (discovered.length === 0 && pythonFiles.length > 0) {
    throw makeHttpError(
      409,
      `检测到 ${pythonFiles.length} 个 Python 测试脚本（仅支持远端工作站或隔离环境执行），本机 Studio 已拦截自动运行；请在远端执行「${REMOTE_RECOMMENDED_COMMAND}」后导入测试收据。`,
      'REMOTE_EXECUTION_ONLY',
    );
  }
  if (discovered.length === 0) {
    throw makeHttpError(400, '未在当前仓库发现可执行的 *.test.mjs 测试脚本。', 'NO_TESTS_FOUND');
  }
  const selected = cleanMode === 'smoke' ? discovered.slice(0, 8) : discovered;
  return {
    cmd: process.execPath,
    args: ['--test', ...selected.map(rel => join(execRoot, rel))],
    resolvedSingleRel: null,
  };
}
