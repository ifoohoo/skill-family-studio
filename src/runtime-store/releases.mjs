// @requirement REQ-STUDIO-008
// @feature STU011
// @scenario S-016

import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { ALL_COMPLETENESS_DIMENSIONS } from 'artifact-graph';
import { projectA2Value } from '../i18n/a2-projection.mjs';
import {
  DEFAULT_PIPELINE_NODES,
  DIMENSION_LABELS_ZH,
  EXCLUDED_STAGING_SEGMENTS,
  NON_REMOVABLE_PIPELINE_NODES,
  RUNTIME_STORE_ERROR_CODES,
  STUDIO_RELEASE_POINTER_SCHEMA,
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  makeStoreError,
  normalizePosixSlashes,
  normalizeSliceId,
  readJsonSafeNoSymlink,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './core.mjs';

export function sanitizeReleaseId(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..') || clean.includes('\0')) {
    throw makeStoreError('INVALID_RELEASE_ID', `非法的发布版本标识：${clean}`, 400);
  }
  return clean;
}

export async function readCurrentReleasePointer({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await assertSafePathWithinBase(layout.safeBaseBoundary, layout.currentReleaseFile);
  try {
    const st = await lstat(layout.currentReleaseFile);
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `current-release.json 严禁为符号链接：${layout.currentReleaseFile}`,
        400,
      );
    }
    const parsed = JSON.parse(await readFile(layout.currentReleaseFile, 'utf8'));
    return {
      schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
      workspaceReleaseId: parsed?.workspaceReleaseId ?? null,
      slices: parsed?.slices && typeof parsed.slices === 'object' ? parsed.slices : {},
      updatedAt: parsed?.updatedAt ?? null,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
        workspaceReleaseId: null,
        slices: {},
        updatedAt: null,
      };
    }
    throw err;
  }
}

export async function copyTreeNoSymlinkWithDigests(srcRoot, destRoot, baseBoundary, relPrefix = '', excludeNames = null) {
  const digests = {};
  const entries = await readdir(srcRoot, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  await assertSafePathWithinBase(baseBoundary, destRoot);
  await mkdir(destRoot, { recursive: true });

  for (const ent of entries) {
    if (!relPrefix && excludeNames && excludeNames.has(ent.name)) continue;
    const srcPath = join(srcRoot, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `不可变版本快照拒绝符号链接：${srcPath}`,
        400,
      );
    }
    const relPath = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    const destPath = join(destRoot, ent.name);
    if (st.isDirectory()) {
      const sub = await copyTreeNoSymlinkWithDigests(srcPath, destPath, baseBoundary, relPath, excludeNames);
      Object.assign(digests, sub);
    } else if (st.isFile()) {
      await assertSafePathWithinBase(baseBoundary, destPath);
      await copyFile(srcPath, destPath);
      const buf = await readFile(destPath);
      digests[relPath] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
    }
  }
  return digests;
}

export function extractVersionLabel(rawReleaseId) {
  const match = /(v\d+(?:\.\d+)+|\d+(?:\.\d+)+)/i.exec(String(rawReleaseId ?? ''));
  if (!match) return null;
  const val = match[1];
  return val.toLowerCase().startsWith('v') ? `v${val.slice(1)}` : `v${val}`;
}

export function bumpIterationVersionLabel(rawLabel) {
  const clean = String(rawLabel ?? '').trim();
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/i.exec(clean);
  if (!match) return 'v1.1';
  const major = Number.parseInt(match[1], 10) || 1;
  const minor = Number.parseInt(match[2], 10) || 0;
  if (match[3] !== undefined) {
    const patch = Number.parseInt(match[3], 10) || 0;
    return `v${major}.${minor}.${patch + 1}`;
  }
  return `v${major}.${minor + 1}`;
}

export async function _publishReleaseSnapshotInternal({
  layout,
  workspaceRoot,
  homeDir,
  runtimeBaseDir,
  safeReleaseId,
  normSliceId,
  sourceDir = null,
  excludeSourceNames = null,
  files = null,
  contractVersion = 1,
  requiredUpstreamContracts = {},
  dependsOnSliceIds = [],
  appSchemaVersion = 1,
  versionLabel = null,
  metadata = {},
  _renameImpl = null,
  _fsyncImpl = null,
}) {
  const releaseDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.releasesDir, safeReleaseId),
  );
  const exists = await lstat(releaseDir).then(() => true).catch(() => false);
  if (exists) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.RELEASE_IMMUTABLE_EXISTS,
      `发布快照目录已存在且不可原地覆盖：${safeReleaseId}`,
      409,
    );
  }

  const stageDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.releasesDir, `.stage-${safeReleaseId}-${randomUUID().slice(0, 6)}`),
  );
  await mkdir(stageDir, { recursive: true });

  try {
    const fileDigests = {};
    if (sourceDir) {
      const srcReal = resolve(sourceDir);
      const copied = await copyTreeNoSymlinkWithDigests(
        srcReal,
        stageDir,
        layout.safeBaseBoundary,
        '',
        excludeSourceNames,
      );
      Object.assign(fileDigests, copied);
    }
    if (files && typeof files === 'object' && !Array.isArray(files)) {
      for (const [relRaw, content] of Object.entries(files)) {
        const relClean = normalizePosixSlashes(relRaw).replace(/^\/+/, '');
        if (!relClean || relClean.split('/').includes('..') || relClean.includes('\0')) {
          throw makeStoreError(
            RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN,
            `快照文件相对路径非法：${relRaw}`,
            400,
          );
        }
        const destFile = await assertSafePathWithinBase(stageDir, join(stageDir, relClean));
        await mkdir(dirname(destFile), { recursive: true });
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
        await writeAtomicWithFsync(destFile, buf, { baseDir: stageDir });
        fileDigests[relClean] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
      }
    }

    const resolvedVersionLabel = (typeof versionLabel === 'string' && versionLabel.trim())
      ? versionLabel.trim()
      : (typeof metadata?.versionLabel === 'string' && metadata.versionLabel.trim()
          ? metadata.versionLabel.trim()
          : extractVersionLabel(safeReleaseId));

    const manifest = {
      schemaVersion: 1,
      releaseId: safeReleaseId,
      sliceId: normSliceId,
      ...(resolvedVersionLabel ? { versionLabel: resolvedVersionLabel } : {}),
      contractVersion: Number(contractVersion) || 1,
      requiredUpstreamContracts: { ...(requiredUpstreamContracts || {}) },
      dependsOnSliceIds: Array.isArray(dependsOnSliceIds)
        ? [...new Set(dependsOnSliceIds.map(normalizeSliceId))]
        : [],
      appSchemaVersion: Number(appSchemaVersion) || 1,
      fileDigests,
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      createdAt: new Date().toISOString(),
    };
    await writeAtomicWithFsync(
      join(stageDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { baseDir: stageDir },
    );

    await rename(stageDir, releaseDir);

    const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
    const nextPointer = {
      schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
      workspaceReleaseId: safeReleaseId,
      slices: {
        ...(pointer.slices || {}),
        [normSliceId]: {
          verifiedReleaseId: safeReleaseId,
          ...(resolvedVersionLabel ? { versionLabel: resolvedVersionLabel } : {}),
          contractVersion: manifest.contractVersion,
          requiredUpstreamContracts: manifest.requiredUpstreamContracts,
          activatedAt: manifest.createdAt,
        },
      },
      updatedAt: new Date().toISOString(),
    };

    await writeAtomicWithFsync(
      layout.currentReleaseFile,
      `${JSON.stringify(nextPointer, null, 2)}\n`,
      {
        baseDir: layout.safeBaseBoundary,
        _renameImpl,
        _fsyncImpl,
      },
    );

    return {
      releaseId: safeReleaseId,
      sliceId: normSliceId,
      releaseDir,
      manifest,
      pointer: nextPointer,
    };
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 写入不可变版本快照（硬拷贝拒绝软链）并通过 writeAtomicWithFsync 原子更新 current-release.json。
 */
export async function publishReleaseSnapshot({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  releaseId,
  sliceId = 'primary-slice',
  sourceDir = null,
  files = null,
  contractVersion = 1,
  requiredUpstreamContracts = {},
  dependsOnSliceIds = [],
  appSchemaVersion = 1,
  versionLabel = null,
  metadata = {},
  _renameImpl = null,
  _fsyncImpl = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const safeReleaseId = sanitizeReleaseId(
    releaseId || `rel-${Date.now()}-${randomUUID().slice(0, 6)}`,
  );
  const normSliceId = normalizeSliceId(sliceId);

  return enqueueForRoot(`release:${layout.rootDigest}`, () => _publishReleaseSnapshotInternal({
    layout,
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    safeReleaseId,
    normSliceId,
    sourceDir,
    files,
    contractVersion,
    requiredUpstreamContracts,
    dependsOnSliceIds,
    appSchemaVersion,
    versionLabel,
    metadata,
    _renameImpl,
    _fsyncImpl,
  }));
}


export async function readReleaseManifest({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  releaseId,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeId = sanitizeReleaseId(releaseId);
  const manifestPath = join(layout.releasesDir, safeId, 'manifest.json');
  try {
    return await readJsonSafeNoSymlink(layout.safeBaseBoundary, manifestPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.RELEASE_NOT_FOUND,
        `未找到发布快照清单：${safeId}`,
        404,
      );
    }
    throw err;
  }
}

/**
 * 原子切换 current-release.json 指向已存在的不可变发布快照（零软链）。
 */
export async function switchCurrentReleasePointer({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  targetReleaseId,
  setWorkspaceRelease = true,
  _renameImpl = null,
  _fsyncImpl = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);
  const safeTargetId = sanitizeReleaseId(targetReleaseId);

  return enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const manifest = await readReleaseManifest({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      releaseId: safeTargetId,
    });
    const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const nextPointer = {
      schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
      workspaceReleaseId: setWorkspaceRelease ? safeTargetId : (pointer.workspaceReleaseId ?? safeTargetId),
      slices: {
        ...(pointer.slices || {}),
        [normSliceId]: {
          verifiedReleaseId: safeTargetId,
          contractVersion: Number(manifest.contractVersion) || 1,
          requiredUpstreamContracts: { ...(manifest.requiredUpstreamContracts || {}) },
          activatedAt: nowIso,
        },
      },
      updatedAt: nowIso,
    };

    await writeAtomicWithFsync(
      layout.currentReleaseFile,
      `${JSON.stringify(nextPointer, null, 2)}\n`,
      {
        baseDir: layout.safeBaseBoundary,
        _renameImpl,
        _fsyncImpl,
      },
    );

    return {
      pointer: nextPointer,
      manifest,
      releaseDir: join(layout.releasesDir, safeTargetId),
    };
  });
}

/**
 * 启动日常批量作业时从 current-release.json 读取并钉死 pinnedReleaseId 到 jobs/<jobId>.json。
 */
export async function createPinnedBatchJob({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  jobId = null,
  payload = {},
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);
  const safeJobId = sanitizeReleaseId(jobId || `job-${Date.now()}-${randomUUID().slice(0, 6)}`);

  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const pinnedReleaseId = pointer?.slices?.[normSliceId]?.verifiedReleaseId || null;
  if (!pinnedReleaseId) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.NO_VERIFIED_RELEASE,
      `切片 ${normSliceId} 尚无已启用的正式版本，无法钉死批处理快照。`,
      409,
    );
  }

  const jobDoc = {
    schemaVersion: 1,
    jobId: safeJobId,
    sliceId: normSliceId,
    pinnedReleaseId,
    workspaceReleaseId: pointer.workspaceReleaseId || pinnedReleaseId,
    status: 'running',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...(payload && typeof payload === 'object' ? payload : {}),
  };

  const jobFile = join(layout.jobsDir, `${safeJobId}.json`);
  await writeAtomicWithFsync(jobFile, `${JSON.stringify(jobDoc, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return jobDoc;
}

export async function readPinnedBatchJob({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  jobId,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeJobId = sanitizeReleaseId(jobId);
  return readJsonSafeNoSymlink(layout.safeBaseBoundary, join(layout.jobsDir, `${safeJobId}.json`));
}

export async function updatePinnedBatchJob({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  jobId,
  patch = {},
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeJobId = sanitizeReleaseId(jobId);
  const jobFile = join(layout.jobsDir, `${safeJobId}.json`);
  const current = await readJsonSafeNoSymlink(layout.safeBaseBoundary, jobFile);
  const updated = {
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    jobId: current.jobId,
    pinnedReleaseId: current.pinnedReleaseId, // 在途作业永不更改开跑锁定的版本
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(jobFile, `${JSON.stringify(updated, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return updated;
}

/**
 * 读取在途批处理全生命周期所钉死的不可变版本快照（绝不因线上 current-release.json 升级而串版）。
 */
export async function resolvePinnedReleaseSnapshot({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  jobId,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const job = await readPinnedBatchJob({ workspaceRoot, homeDir, runtimeBaseDir, jobId });
  const manifest = await readReleaseManifest({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    releaseId: job.pinnedReleaseId,
  });
  return {
    job,
    pinnedReleaseId: job.pinnedReleaseId,
    releaseDir: join(layout.releasesDir, job.pinnedReleaseId),
    manifest,
  };
}

/**
 * 列出可安全回收的历史版本（绝不回收当前 workspaceReleaseId、任意 slice.verifiedReleaseId 或活跃 job.pinnedReleaseId）。
 */
export async function listSafeReclaimableReleases({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  keepRecent = 3,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const protectedIds = new Set();
  if (pointer.workspaceReleaseId) protectedIds.add(pointer.workspaceReleaseId);
  for (const s of Object.values(pointer.slices || {})) {
    if (s?.verifiedReleaseId) protectedIds.add(s.verifiedReleaseId);
  }

  const jobFiles = await readdir(layout.jobsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of jobFiles) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    try {
      const job = await readJsonSafeNoSymlink(layout.safeBaseBoundary, join(layout.jobsDir, ent.name));
      if (job?.pinnedReleaseId && (job.status === 'running' || job.status === 'reworking')) {
        protectedIds.add(job.pinnedReleaseId);
      }
    } catch {}
  }

  const relEntries = await readdir(layout.releasesDir, { withFileTypes: true }).catch(() => []);
  const releaseIds = [];
  for (const ent of relEntries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    releaseIds.push(ent.name);
  }
  releaseIds.sort();
  const recentProtected = new Set(releaseIds.slice(-Math.max(0, keepRecent)));
  const reclaimable = releaseIds.filter(id => !protectedIds.has(id) && !recentProtected.has(id));
  return { protectedIds: [...protectedIds], reclaimable };
}

/**
 * 将受管业务源码以无软链普通文件硬拷贝至仓外干净 staging/，以便安全调用 observeFilesystemTree。
 */
export async function prepareCleanStagingTree({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  stagingName = null,
  allowPaths = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const name = sanitizeReleaseId(stagingName || `stage-${Date.now()}-${randomUUID().slice(0, 6)}`);
  const targetStaging = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.stagingDir, name),
  );
  await rm(targetStaging, { recursive: true, force: true });
  await mkdir(targetStaging, { recursive: true });

  const allowSet = Array.isArray(allowPaths)
    ? new Set(allowPaths.map(p => normalizePosixSlashes(p).replace(/^\/+/, '')))
    : null;

  async function walkCopy(srcDir, destDir, relPrefix = '') {
    const ents = await readdir(srcDir, { withFileTypes: true });
    for (const ent of ents) {
      if (EXCLUDED_STAGING_SEGMENTS.has(ent.name)) continue;
      const srcPath = join(srcDir, ent.name);
      const st = await lstat(srcPath);
      if (st.isSymbolicLink()) continue; // 类型 B staging 隔离跳过构建软链
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const destPath = join(destDir, ent.name);
      if (st.isDirectory()) {
        await walkCopy(srcPath, destPath, rel);
      } else if (st.isFile()) {
        if (allowSet && !allowSet.has(rel)) continue;
        await mkdir(dirname(destPath), { recursive: true });
        await copyFile(srcPath, destPath);
      }
    }
  }

  await walkCopy(layout.rootReal, targetStaging);
  return { stagingDir: targetStaging, layout };
}

// ─── 前后端共享纯函数：依赖闭包、回退安全评估、四维完备度硬锁 ───

/**
 * 正向影响传递闭包（BFS）：计算源切片发生实质口径变更后，所有直接（depth=1）与间接（depth>=2）下游切片。
 */
export function computeForwardImpactClosure(slicesById, changedSliceIds) {
  const reverseAdj = new Map();
  for (const [sliceId, slice] of Object.entries(slicesById || {})) {
    for (const upstreamId of slice?.dependsOnSliceIds || []) {
      if (!reverseAdj.has(upstreamId)) reverseAdj.set(upstreamId, new Set());
      reverseAdj.get(upstreamId).add(sliceId);
    }
  }

  const seeds = new Set(Array.isArray(changedSliceIds) ? changedSliceIds : [changedSliceIds]);
  const visited = new Set(seeds);
  const queue = [...seeds].map(id => ({ sliceId: id, depth: 0 }));
  const impacted = [];

  while (queue.length > 0) {
    const { sliceId, depth } = queue.shift();
    for (const downstreamId of reverseAdj.get(sliceId) || []) {
      if (visited.has(downstreamId)) continue;
      visited.add(downstreamId);
      impacted.push({ sliceId: downstreamId, depth: depth + 1, viaSliceId: sliceId });
      queue.push({ sliceId: downstreamId, depth: depth + 1 });
    }
  }
  return impacted;
}

/**
 * 逆向先决传递闭包（BFS）：计算目标切片完整执行所必需的全部直接与间接上游依赖。
 */
export function computeUpstreamClosure(slicesById, targetSliceId) {
  const visited = new Set([targetSliceId]);
  const queue = [targetSliceId];
  const upstreams = [];
  while (queue.length > 0) {
    const curId = queue.shift();
    for (const depId of slicesById?.[curId]?.dependsOnSliceIds || []) {
      if (visited.has(depId)) continue;
      visited.add(depId);
      upstreams.push(depId);
      queue.push(depId);
    }
  }
  return upstreams;
}

/**
 * 单模块回退兼容守卫（基于 contractVersion、requiredUpstreamContracts 与增量业务数据水位）。
 */
export function evaluateRollbackSafety({
  slicesById = {},
  currentReleaseSlices = {},
  targetSliceId,
  targetContractVersion,
  targetRequiredUpstreamContracts = {},
  incrementalRecordCount = 0,
}) {
  const allDownstreams = computeForwardImpactClosure(slicesById, [targetSliceId]);
  const incompatibleDownstreams = [];
  const impactedDownstreams = [];
  const draftDownstreams = [];

  for (const item of allDownstreams) {
    const activeSlice = currentReleaseSlices?.[item.sliceId];
    const draftSlice = slicesById?.[item.sliceId];
    const verifiedId = activeSlice?.verifiedReleaseId ?? draftSlice?.verifiedReleaseId ?? null;
    if (verifiedId) {
      impactedDownstreams.push(item);
      const reqMap = (draftSlice?.requiredUpstreamContracts && Object.keys(draftSlice.requiredUpstreamContracts).length > 0)
        ? draftSlice.requiredUpstreamContracts
        : (activeSlice?.requiredUpstreamContracts ?? draftSlice?.requiredUpstreamContracts);
      const requiredVer = reqMap?.[targetSliceId];
      if (typeof requiredVer === 'number' && targetContractVersion < requiredVer) {
        incompatibleDownstreams.push({
          ...item,
          requiredContractVersion: requiredVer,
          targetContractVersion,
        });
      } else if (requiredVer === undefined && item.depth === 1) {
        const activeUpstreamVer = currentReleaseSlices?.[targetSliceId]?.contractVersion
          ?? slicesById?.[targetSliceId]?.contractVersion
          ?? 1;
        if (targetContractVersion < activeUpstreamVer) {
          incompatibleDownstreams.push({
            ...item,
            requiredContractVersion: activeUpstreamVer,
            targetContractVersion,
          });
        }
      }
    } else if (draftSlice?.draftDirty) {
      draftDownstreams.push(item);
    }
  }

  const incompatibleUpstreams = [];
  for (const [depId, minContractVersion] of Object.entries(targetRequiredUpstreamContracts || {})) {
    const activeUp = currentReleaseSlices?.[depId] ?? slicesById?.[depId];
    const currentUpVer = activeUp?.contractVersion ?? 0;
    if (!activeUp?.verifiedReleaseId || currentUpVer < minContractVersion) {
      incompatibleUpstreams.push({
        sliceId: depId,
        requiredContractVersion: minContractVersion,
        currentContractVersion: activeUp?.verifiedReleaseId ? currentUpVer : null,
      });
    }
  }

  const requiresIncrementalExport = incrementalRecordCount > 0;
  return {
    canRollbackDirectly:
      incompatibleDownstreams.length === 0
      && incompatibleUpstreams.length === 0
      && !requiresIncrementalExport,
    blockedByDownstream: incompatibleDownstreams.length > 0,
    incompatibleDownstreams,
    impactedDownstreams,
    draftDownstreams,
    incompatibleUpstreams,
    requiresIncrementalExport,
    incrementalRecordCount,
  };
}

/**
 * 自定义增减环节的四维完备度硬锁校验（ALL_COMPLETENESS_DIMENSIONS + 四项不可移除底线）。
 */
export function validatePipelineAssembly(selectedNodesOrToggles, locale = null) {
  let enabledNodes = [];

  if (Array.isArray(selectedNodesOrToggles)) {
    if (selectedNodesOrToggles.every(item => typeof item === 'string')) {
      const idSet = new Set(selectedNodesOrToggles);
      enabledNodes = DEFAULT_PIPELINE_NODES.filter(n => idSet.has(n.id));
      for (const customId of idSet) {
        if (!DEFAULT_PIPELINE_NODES.some(n => n.id === customId)) {
          enabledNodes.push({ id: customId, label: customId, removable: true, dimensions: [] });
        }
      }
    } else {
      enabledNodes = selectedNodesOrToggles.filter(n => n && typeof n === 'object' && n.enabled !== false);
    }
  } else if (selectedNodesOrToggles && typeof selectedNodesOrToggles === 'object') {
    for (const node of DEFAULT_PIPELINE_NODES) {
      const flag = selectedNodesOrToggles[node.id];
      const isEnabled = flag === undefined
        ? (node.enabled !== undefined ? Boolean(node.enabled) : !node.removable)
        : Boolean(flag);
      if (isEnabled) enabledNodes.push(node);
    }
  } else {
    enabledNodes = [...NON_REMOVABLE_PIPELINE_NODES];
  }

  const enabledIds = new Set(enabledNodes.map(n => n.id));
  const disabledRequiredNodes = NON_REMOVABLE_PIPELINE_NODES
    .filter(req => !enabledIds.has(req.id))
    .map(req => ({ id: req.id, label: req.label }));

  const covered = new Set();
  for (const node of enabledNodes) {
    for (const dim of node.dimensions || []) {
      if (ALL_COMPLETENESS_DIMENSIONS.includes(dim)) {
        covered.add(dim);
      }
    }
  }

  const missingDimensions = ALL_COMPLETENESS_DIMENSIONS.filter(dim => !covered.has(dim));
  const missingDimensionLabels = missingDimensions.map(dim => DIMENSION_LABELS_ZH[dim] || dim);

  const ok = disabledRequiredNodes.length === 0 && missingDimensions.length === 0;
  let message = '环节配置完整，四维覆盖与底线门禁校验通过。';
  if (!ok) {
    const parts = [];
    if (disabledRequiredNodes.length > 0) {
      parts.push(`不可关闭底线环节：${disabledRequiredNodes.map(n => `${n.label} (${n.id})`).join('、')}`);
    }
    if (missingDimensionLabels.length > 0) {
      parts.push(`缺失必要完备维度：${missingDimensionLabels.join('、')}`);
    }
    message = `无法保存自定义环节配置（${parts.join('；')}）。`;
  }

  return projectA2Value({
    ok,
    valid: ok,
    statusCode: ok ? 200 : 400,
    errorCode: ok ? null : RUNTIME_STORE_ERROR_CODES.PIPELINE_ASSEMBLY_INVALID,
    disabledRequiredNodes,
    coveredDimensions: [...covered],
    missingDimensions,
    missingDimensionLabels,
    message,
  }, locale);
}

// ─── 四维澄清树校验、反套话、前序摘要级联回滚与全七模块三态进度引擎 ───
