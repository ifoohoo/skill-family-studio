// @requirement REQ-STUDIO-020
// @design design-studio-orchestrator-architecture
// @spec SPEC-STUDIO-ORCHESTRATOR-PARADIGM-20261204

/**
 * 工作树全量前像/后像快照采集与双向 Diff 归因。
 */

import {
  lstat,
  readdir,
  readFile,
  realpath,
} from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import {
  DEFAULT_SKIP_DIRS,
  isSkippedReleaseSkillPath,
  isSkippedSnapshotFileName,
  sha256Hex,
  toPosixRelPath,
} from './write-lease.mjs';

/**
 * 无 300 文件上限的受控工作树快照扫描（基于 mtimeMs + size 缓存与按需 SHA-256），
 * 不以 .git 存在为前提，兼容非 Git 业务目录与被忽略文件。
 */
export async function captureUnlimitedTreeSnapshot(
  rootReal,
  {
    skipDirs = DEFAULT_SKIP_DIRS,
    previousSnapshot = null,
    captureBytes = false,
    maxCaptureBytesPerFile = 16 * 1024 * 1024,
  } = {},
) {
  const absRoot = await realpath(resolve(String(rootReal)));
  const entries = new Map();
  const prevEntries = previousSnapshot?.entries instanceof Map ? previousSnapshot.entries : null;

  async function walk(dirAbs) {
    let dirList;
    try {
      dirList = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    dirList.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of dirList) {
      if (dirent.isSymbolicLink()) continue;
      const fullPath = join(dirAbs, dirent.name);
      const relPath = toPosixRelPath(relative(absRoot, fullPath));
      if (dirent.isDirectory()) {
        if (skipDirs.has(dirent.name)) continue;
        if (isSkippedReleaseSkillPath(relPath, true)) continue;
        await walk(fullPath);
        continue;
      }
      if (!dirent.isFile()) continue;
      if (isSkippedSnapshotFileName(dirent.name)) continue;
      if (isSkippedReleaseSkillPath(relPath, false)) continue;
      let st;
      try {
        st = await lstat(fullPath);
      } catch {
        continue;
      }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const prev = prevEntries?.get(relPath);
      let sha256;
      let bytes = null;
      let preimageOmittedReason = null;
      if (
        prev
        && prev.size === st.size
        && prev.mtimeMs === st.mtimeMs
        && (!captureBytes || prev.bytes !== null || prev.preimageOmittedReason === 'file_exceeds_preimage_limit')
      ) {
        sha256 = prev.sha256;
        bytes = captureBytes ? prev.bytes : null;
        preimageOmittedReason = captureBytes ? (prev.preimageOmittedReason || null) : null;
      } else {
        const raw = await readFile(fullPath);
        sha256 = sha256Hex(raw);
        if (captureBytes) {
          if (raw.byteLength <= maxCaptureBytesPerFile) {
            bytes = raw;
          } else {
            preimageOmittedReason = 'file_exceeds_preimage_limit';
          }
        }
      }
      entries.set(relPath, {
        relPath,
        size: st.size,
        mtimeMs: st.mtimeMs,
        sha256,
        bytes,
        preimageOmittedReason,
      });
    }
  }

  await walk(absRoot);
  return {
    rootReal: absRoot,
    capturedAt: new Date().toISOString(),
    fileCount: entries.size,
    entries,
  };
}

export function diffTreeSnapshots(preSnapshot, postSnapshot, agentTouchedPaths = null) {
  const touchedSet = new Set();
  for (const p of agentTouchedPaths || []) {
    const norm = toPosixRelPath(p);
    if (norm) touchedSet.add(norm);
  }
  const touchedDirPrefixes = [...touchedSet].filter(p => p.endsWith('/'));
  const changes = [];
  const allPaths = new Set([
    ...(preSnapshot?.entries?.keys() || []),
    ...(postSnapshot?.entries?.keys() || []),
  ]);
  const sorted = [...allPaths].sort((a, b) => a.localeCompare(b));
  for (const relPath of sorted) {
    const before = preSnapshot?.entries?.get(relPath) || null;
    const after = postSnapshot?.entries?.get(relPath) || null;
    let op = null;
    if (!before && after) {
      op = 'added';
    } else if (before && !after) {
      op = 'deleted';
    } else if (before && after && before.sha256 !== after.sha256) {
      op = 'modified';
    }
    if (!op) continue;
    const isControlledInboxPath = relPath === '.artifact-inbox' || relPath.startsWith('.artifact-inbox/');
    const attribution = (touchedSet.has(relPath) || touchedDirPrefixes.some(prefix => relPath.startsWith(prefix)) || isControlledInboxPath)
      ? 'agent'
      : 'unattributed';
    changes.push({
      relPath,
      op,
      attribution,
      preSha256: before ? before.sha256 : null,
      postSha256: after ? after.sha256 : null,
      preSize: before ? before.size : 0,
      postSize: after ? after.size : 0,
    });
  }
  return changes;
}
