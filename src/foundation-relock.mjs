// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// Foundation 文件登记（.foundation/file-registry.json）覆盖判定与增量 relock 共享模块。

import { lstat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { MANAGED_LOCK_PATH, runRelock } from 'skill-family-engineering-kit';

const FOUNDATION_FILE_REGISTRY_PATH = '.foundation/file-registry.json';

async function existsNonSymlink(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink();
  } catch {
    return false;
  }
}

async function readJsonSafeContained(repoReal, relPath) {
  try {
    const abs = await resolveContained(repoReal, relPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFileContained(repoReal, relPath, { encoding: 'utf8' }));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}


function normalizeRelPath(rawPath) {
  const normalized = String(rawPath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || normalized.includes('..')) return '';
  return normalized;
}

function extractEntryString(item) {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    return String(item.path ?? item.pattern ?? '');
  }
  return '';
}

function collectRegistryMatchers(regDoc) {
  const exactPaths = new Set();
  const globPatterns = [];
  if (!regDoc || typeof regDoc !== 'object') {
    return { exactPaths, globPatterns };
  }

  const classes = regDoc.classes && typeof regDoc.classes === 'object' ? regDoc.classes : {};
  const entryBuckets = [
    classes.projenManaged?.files,
    classes.kitManaged?.files,
    classes.handwritten?.entries,
    classes.trackedToolLocks?.entries,
    // 兼容旧顶层兜底结构
    Array.isArray(regDoc.managed) ? regDoc.managed : null,
    Array.isArray(regDoc.projenManaged) ? regDoc.projenManaged : regDoc.projenManaged?.files,
    Array.isArray(regDoc.kitManaged) ? regDoc.kitManaged : regDoc.kitManaged?.files,
    Array.isArray(regDoc.handwritten) ? regDoc.handwritten : regDoc.handwritten?.entries,
    Array.isArray(regDoc.trackedToolLocks) ? regDoc.trackedToolLocks : regDoc.trackedToolLocks?.entries,
  ];

  for (const bucket of entryBuckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      const norm = normalizeRelPath(extractEntryString(item));
      if (!norm) continue;
      if (norm.includes('*')) {
        globPatterns.push(norm);
      } else {
        exactPaths.add(norm);
      }
    }
  }

  const patternBuckets = [
    classes.artifacts?.patterns,
    Array.isArray(regDoc.artifacts) ? regDoc.artifacts : regDoc.artifacts?.patterns,
  ];

  for (const bucket of patternBuckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      const norm = normalizeRelPath(extractEntryString(item));
      if (!norm) continue;
      globPatterns.push(norm);
    }
  }

  return { exactPaths, globPatterns };
}

export function isPathCoveredByFileRegistry(relPath, regDoc) {
  const normRel = normalizeRelPath(relPath);
  if (!normRel || !regDoc || typeof regDoc !== 'object') return false;
  const { exactPaths, globPatterns } = collectRegistryMatchers(regDoc);
  if (exactPaths.has(normRel)) return true;
  for (const pattern of globPatterns) {
    try {
      if (posix.matchesGlob(normRel, pattern)) return true;
    } catch {}
  }
  return false;
}

export async function syncFoundationRelockForExplicitFiles(
  writeTargetRoot,
  writtenRelPaths = [],
  { runRelockFn = null } = {},
) {
  const cleanFiles = [...new Set(
    (Array.isArray(writtenRelPaths) ? writtenRelPaths : [])
      .map(normalizeRelPath)
      .filter(Boolean),
  )];
  if (!writeTargetRoot || cleanFiles.length === 0) {
    return { relocked: false, registeredFiles: [], failedFiles: [], warning: null };
  }

  const hasManagedLock = await existsNonSymlink(join(writeTargetRoot, MANAGED_LOCK_PATH));
  const hasRegistry = await existsNonSymlink(join(writeTargetRoot, FOUNDATION_FILE_REGISTRY_PATH));
  if (!hasManagedLock || !hasRegistry) {
    return { relocked: false, registeredFiles: [], failedFiles: [], warning: null };
  }

  const regDoc = await readJsonSafeContained(writeTargetRoot, FOUNDATION_FILE_REGISTRY_PATH);
  if (!regDoc || typeof regDoc !== 'object') {
    return {
      relocked: false,
      registeredFiles: [],
      failedFiles: [...cleanFiles],
      warning: `无法解析 ${FOUNDATION_FILE_REGISTRY_PATH}，Foundation 文件登记自动同步未执行（受影响文件：${cleanFiles.join('、')}），请检查文件格式后手动运行 relock。`,
    };
  }

  const pendingFiles = cleanFiles.filter(file => !isPathCoveredByFileRegistry(file, regDoc));
  if (pendingFiles.length === 0) {
    return { relocked: false, registeredFiles: [], failedFiles: [], warning: null };
  }

  const relock = typeof runRelockFn === 'function' ? runRelockFn : runRelock;
  try {
    await relock({ root: writeTargetRoot, files: pendingFiles });
    return {
      relocked: true,
      registeredFiles: [...pendingFiles],
      failedFiles: [],
      warning: null,
    };
  } catch (batchErr) {
    if (pendingFiles.length === 1) {
      const file = pendingFiles[0];
      const reason = batchErr?.message || '请手动运行 relock';
      return {
        relocked: false,
        registeredFiles: [],
        failedFiles: [file],
        warning: `Foundation 文件登记自动同步失败（共 1 项）：${file}（${reason}）。请手动运行 relock 完成登记。`,
      };
    }

    const registeredFiles = [];
    const failedItems = [];
    for (const file of pendingFiles) {
      try {
        await relock({ root: writeTargetRoot, files: [file] });
        registeredFiles.push(file);
      } catch (itemErr) {
        failedItems.push({
          file,
          reason: itemErr?.message || batchErr?.message || '未知错误',
        });
      }
    }

    if (failedItems.length === 0) {
      return {
        relocked: registeredFiles.length > 0,
        registeredFiles,
        failedFiles: [],
        warning: null,
      };
    }

    const failedFiles = failedItems.map(item => item.file);
    const detailText = failedItems.map(item => `${item.file}（${item.reason}）`).join('；');
    const prefix = registeredFiles.length > 0
      ? `Foundation 文件登记已部分同步（成功 ${registeredFiles.length} 项），仍有 ${failedFiles.length} 项失败`
      : `Foundation 文件登记自动同步失败（共 ${failedFiles.length} 项）`;
    return {
      relocked: registeredFiles.length > 0,
      registeredFiles,
      failedFiles,
      warning: `${prefix}：${detailText}。请手动运行 relock 完成登记。`,
    };
  }
}
