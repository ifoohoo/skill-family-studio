// @requirement REQ-STUDIO-020
// @design design-studio-orchestrator-architecture
// @spec SPEC-STUDIO-ORCHESTRATOR-PARADIGM-20261204

/**
 * 固定路径 v2 合成工作树与叠加层同步、受控事务目录与文件恢复辅助。
 */

import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store/core.mjs';
import {
  DEFAULT_SKIP_DIRS,
  isSkippedReleaseSkillPath,
  isSkippedSnapshotFileName,
  sanitizeIdSegment,
  toPosixRelPath,
} from './write-lease.mjs';

export async function resolveTxnDirs(workspaceRoot, { runtimeBaseDir = null, homeDir = null } = {}) {
  const layout = await resolveStudioRuntimeLayout({
    workspaceRoot,
    runtimeBaseDir,
    homeDir,
  });
  const txnRootDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    layout.txnDir || join(layout.runtimeDir, 'txn'),
  );
  const draftWorktreesDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    layout.draftWorktreesDir || join(layout.runtimeDir, 'draft-worktrees'),
  );
  return { layout, txnRootDir, draftWorktreesDir };
}

export async function restoreBytesToTarget(rootReal, relPath, bytes) {
  const targetAbs = await assertSafePathWithinBase(rootReal, join(rootReal, relPath));
  await mkdir(dirname(targetAbs), { recursive: true });
  await writeAtomicWithFsync(targetAbs, bytes);
}

export async function removeTargetPath(rootReal, relPath) {
  const targetAbs = await assertSafePathWithinBase(rootReal, join(rootReal, relPath));
  await rm(targetAbs, { force: true });
}

async function copyTreeSkippingIgnored(srcRoot, dstRoot, skipDirs = DEFAULT_SKIP_DIRS, relPrefix = '') {
  await mkdir(dstRoot, { recursive: true });
  let entries;
  try {
    entries = await readdir(srcRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const dirent of entries) {
    if (dirent.isSymbolicLink()) continue;
    const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
    if (dirent.isDirectory()) {
      if (skipDirs.has(dirent.name)) continue;
      if (isSkippedReleaseSkillPath(relPath, true)) continue;
    }
    if (isSkippedSnapshotFileName(dirent.name)) continue;
    if (!dirent.isDirectory() && isSkippedReleaseSkillPath(relPath, false)) continue;
    const srcAbs = join(srcRoot, dirent.name);
    const dstAbs = join(dstRoot, dirent.name);
    if (dirent.isDirectory()) {
      await copyTreeSkippingIgnored(srcAbs, dstAbs, skipDirs, relPath);
    } else if (dirent.isFile()) {
      await mkdir(dirname(dstAbs), { recursive: true });
      await copyFile(srcAbs, dstAbs);
    }
  }
}

/**
 * 固定路径 v2 合成工作树管理器（替代随机 mkdtemp，确保 v2 下智能体 cwd 全生命周期恒定）：
 * - 固定落盘于 runtime/<rootDigest>/draft-worktrees/<safeSliceId>/
 * - 每次进入轮次前按「主仓基线 + iteration-drafts/<sliceId>/files + tombstones.json」确定性刷新工作树内容，但绝不更换目录路径
 */
export async function ensureFixedDraftWorktree({
  repoReal,
  overlayReal,
  sliceId = 'v2-draft',
  runtimeBaseDir = null,
  homeDir = null,
} = {}) {
  const absRepo = await realpath(resolve(String(repoReal)));
  const absOverlay = overlayReal ? resolve(String(overlayReal)) : null;
  const { draftWorktreesDir } = await resolveTxnDirs(absRepo, { runtimeBaseDir, homeDir });
  const safeSlice = sanitizeIdSegment(sliceId, 'v2-draft');
  const worktreeDir = await assertSafePathWithinBase(
    draftWorktreesDir,
    join(draftWorktreesDir, safeSlice),
  );
  await mkdir(worktreeDir, { recursive: true });

  // 清空旧内容（保留目录本身以维持稳定 inode/路径）
  const existing = await readdir(worktreeDir, { withFileTypes: true });
  for (const item of existing) {
    await rm(join(worktreeDir, item.name), { recursive: true, force: true });
  }

  // 1. 拷贝主仓基线（跳过 .git 与 node_modules）
  await copyTreeSkippingIgnored(absRepo, worktreeDir, DEFAULT_SKIP_DIRS);

  // 2. 若主仓有 node_modules，以只读符号链接挂载以便跑单测且零重复拷贝
  const repoNodeModules = join(absRepo, 'node_modules');
  try {
    const nmStat = await lstat(repoNodeModules);
    if (nmStat.isDirectory() || nmStat.isSymbolicLink()) {
      await symlink(repoNodeModules, join(worktreeDir, 'node_modules'), 'dir');
    }
  } catch {
    // 无 node_modules 时静默跳过
  }

  // 3. 叠加 iteration-drafts/<sliceId>/files
  if (absOverlay) {
    await copyTreeSkippingIgnored(absOverlay, worktreeDir, DEFAULT_SKIP_DIRS);
    // 4. 应用已删除墓碑列表
    const tombstoneFile = join(dirname(absOverlay), 'tombstones.json');
    try {
      const parsed = JSON.parse(await readFile(tombstoneFile, 'utf8'));
      for (const relPath of parsed?.deletedPaths || []) {
        const norm = toPosixRelPath(relPath);
        if (!norm) continue;
        const target = await assertSafePathWithinBase(worktreeDir, join(worktreeDir, norm));
        await rm(target, { force: true });
      }
    } catch {
      // 无墓碑文件时忽略
    }
  }

  return {
    worktreeDir: await realpath(worktreeDir),
    sliceId: safeSlice,
  };
}

/**
 * 将固定路径 v2 合成工作树内本次事务的增量变更同步回 iteration-drafts/<sliceId>/files，
 * 并维护 deletedPaths[] 墓碑文件，确保 v1 正式主仓零字节污染。
 */
export async function syncDraftWorktreeToOverlay({
  worktreeDir,
  overlayReal,
  changes = [],
} = {}) {
  const absWorktree = await realpath(resolve(String(worktreeDir)));
  const absOverlay = resolve(String(overlayReal));
  await mkdir(absOverlay, { recursive: true });
  const tombstoneFile = join(dirname(absOverlay), 'tombstones.json');

  let tombstones = new Set();
  try {
    const parsed = JSON.parse(await readFile(tombstoneFile, 'utf8'));
    tombstones = new Set((parsed?.deletedPaths || []).map(toPosixRelPath).filter(Boolean));
  } catch {
    tombstones = new Set();
  }

  const syncedPaths = [];
  const deletedPaths = [];

  for (const ch of changes || []) {
    const relPath = toPosixRelPath(ch.relPath);
    if (!relPath) continue;
    const overlayTarget = await assertSafePathWithinBase(absOverlay, join(absOverlay, relPath));
    if (ch.op === 'deleted') {
      await rm(overlayTarget, { force: true });
      tombstones.add(relPath);
      deletedPaths.push(relPath);
    } else {
      const srcAbs = await assertSafePathWithinBase(absWorktree, join(absWorktree, relPath));
      await mkdir(dirname(overlayTarget), { recursive: true });
      await copyFile(srcAbs, overlayTarget);
      tombstones.delete(relPath);
      syncedPaths.push(relPath);
    }
  }

  const deletedList = [...tombstones].sort((a, b) => a.localeCompare(b));
  await writeAtomicWithFsync(
    tombstoneFile,
    `${JSON.stringify({ schemaVersion: 1, deletedPaths: deletedList, updatedAt: new Date().toISOString() }, null, 2)}\n`,
  );

  return {
    syncedPaths,
    deletedPaths,
    tombstoneCount: deletedList.length,
  };
}
