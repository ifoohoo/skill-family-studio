// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// v2 草稿临时测试沙箱装配（拒绝源软链、只读联结 node_modules）与仓外双轨收据原子落盘。

import { existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  normalizeSliceId,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import {
  isInsideBase,
  makeHttpError,
  readJsonSafeNoFollow,
  SKIP_FINGERPRINT_DIRS,
} from './shared.mjs';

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

export async function prepareDraftTestSandbox(repoReal, draftFilesOverlayDir) {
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

export async function writeTestRunReceiptToDisk({
  rtBase,
  receipt,
  track = 'release',
  sliceId = null,
}) {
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
}
