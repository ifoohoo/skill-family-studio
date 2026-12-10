// @requirement REQ-STUDIO-008
// @feature STU011
// @scenario S-016

// 迭代草稿生命周期管理（读取、创建/克隆、校验失效与安全放弃）

import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  RUNTIME_STORE_ERROR_CODES,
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
import { loadBoundCredentialSecrets } from './credentials.mjs';
import {
  bumpIterationVersionLabel,
  copyTreeNoSymlinkWithDigests,
  extractVersionLabel,
  readCurrentReleasePointer,
  readReleaseManifest,
  sanitizeReleaseId,
} from './releases.mjs';
import { createDefaultSliceState, readUiState, sanitizeUiStateForDisk } from './ui-state.mjs';

export async function mutateUiStateSliceDraftMeta({
  workspaceRoot,
  homeDir,
  runtimeBaseDir,
  sliceId,
  updaterFn,
}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  return enqueueForRoot(`ui:${layout.rootDigest}`, async () => {
    const readRes = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
    const nextState = structuredClone(readRes.state);
    if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
      nextState.wizardBySlice = {};
    }
    const normSliceId = normalizeSliceId(sliceId);
    const prevSlice = nextState.wizardBySlice[normSliceId] || createDefaultSliceState(normSliceId, {});
    const updatedSlice = updaterFn(prevSlice, nextState);
    if (updatedSlice) {
      nextState.wizardBySlice[normSliceId] = updatedSlice;
    }
    const clean = sanitizeUiStateForDisk(nextState, {
      rootDigest: layout.rootDigest,
      extraSecrets: bound.secretLiterals,
    });
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(clean, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return clean;
  });
}

/**
 * 读取切片当前隔离演进草稿元数据。
 */
export async function readIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const normSliceId = normalizeSliceId(sliceId);
  const draftDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.iterationDraftsDir, normSliceId),
  );
  const draftMetaPath = join(draftDir, 'draft.json');
  try {
    const draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, draftMetaPath);
    return {
      exists: true,
      sliceId: normSliceId,
      draftDir,
      filesDir: join(draftDir, 'files'),
      draft,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        exists: false,
        sliceId: normSliceId,
        draftDir,
        filesDir: join(draftDir, 'files'),
        draft: null,
      };
    }
    throw err;
  }
}

export async function _startNextIterationDraftUnlocked({
  layout,
  workspaceRoot,
  homeDir,
  runtimeBaseDir,
  normSliceId,
  baseReleaseId = null,
  baseVersionLabel = null,
  nextVersionLabel = null,
  draftId = null,
  files = null,
  metadata = {},
  reset = false,
}) {
  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const pointerSlice = pointer?.slices?.[normSliceId] || null;
  const effectiveBaseReleaseId = baseReleaseId
    ? sanitizeReleaseId(baseReleaseId)
    : (pointerSlice?.verifiedReleaseId || pointer.workspaceReleaseId || null);

  if (!effectiveBaseReleaseId) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.NO_VERIFIED_RELEASE,
      `切片 ${normSliceId} 尚无已发布稳定版本，请先发布首版后再开启下一版迭代草稿。`,
      409,
    );
  }

  const baseManifest = await readReleaseManifest({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    releaseId: effectiveBaseReleaseId,
  });
  const baseReleaseDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.releasesDir, effectiveBaseReleaseId),
  );
  const draftDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.iterationDraftsDir, normSliceId),
  );
  const draftMetaFile = join(draftDir, 'draft.json');

  const existing = await lstat(draftMetaFile).then(async st => {
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `草稿元数据为符号链接，已拒绝访问：${draftMetaFile}`,
        400,
      );
    }
    return JSON.parse(await readFile(draftMetaFile, 'utf8'));
  }).catch(err => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });

  if (
    existing
    && reset !== true
    && !files
    && existing.baseReleaseId === effectiveBaseReleaseId
    && existing.status === 'draft'
  ) {
    return {
      ok: true,
      reused: true,
      sliceId: normSliceId,
      draftDir,
      filesDir: join(draftDir, 'files'),
      draft: existing,
      currentPointer: pointer,
    };
  }

  const resolvedBaseVer = (
    typeof baseVersionLabel === 'string' && baseVersionLabel.trim()
      ? baseVersionLabel.trim()
      : (baseManifest.versionLabel
        || pointerSlice?.versionLabel
        || baseManifest.metadata?.versionLabel
        || extractVersionLabel(effectiveBaseReleaseId)
        || 'v1.0')
  );
  const resolvedNextVer = (
    typeof nextVersionLabel === 'string' && nextVersionLabel.trim()
      ? nextVersionLabel.trim()
      : bumpIterationVersionLabel(resolvedBaseVer)
  );
  const baseContractVer = Number(baseManifest.contractVersion) || 1;
  const resolvedDraftId = sanitizeReleaseId(
    draftId || `draft-${normSliceId}-${resolvedNextVer.replace(/[^A-Za-z0-9._-]+/g, '-')}`,
  );

  const stageDraftDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.iterationDraftsDir, `.stage-${normSliceId}-${randomUUID().slice(0, 6)}`),
  );
  const stageFilesDir = join(stageDraftDir, 'files');
  await mkdir(stageFilesDir, { recursive: true });

  try {
    const fileDigests = await copyTreeNoSymlinkWithDigests(
      baseReleaseDir,
      stageFilesDir,
      layout.safeBaseBoundary,
      '',
      new Set(['manifest.json']),
    );

    if (files && typeof files === 'object' && !Array.isArray(files)) {
      for (const [relRaw, content] of Object.entries(files)) {
        const relClean = normalizePosixSlashes(relRaw).replace(/^\/+/, '');
        if (!relClean || relClean.split('/').includes('..') || relClean.includes('\0')) {
          throw makeStoreError(
            RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN,
            `草稿文件相对路径非法：${relRaw}`,
            400,
          );
        }
        const destFile = await assertSafePathWithinBase(stageFilesDir, join(stageFilesDir, relClean));
        await mkdir(dirname(destFile), { recursive: true });
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
        await writeAtomicWithFsync(destFile, buf, { baseDir: stageDraftDir });
        fileDigests[relClean] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
      }
    }

    const nowIso = new Date().toISOString();
    const draftDoc = {
      schemaVersion: 1,
      draftId: resolvedDraftId,
      sliceId: normSliceId,
      status: 'draft',
      baseReleaseId: effectiveBaseReleaseId,
      baseVersionLabel: resolvedBaseVer,
      nextVersionLabel: resolvedNextVer,
      baseContractVersion: baseContractVer,
      nextContractVersion: baseContractVer + 1,
      requiredUpstreamContracts: { ...(baseManifest.requiredUpstreamContracts || {}) },
      dependsOnSliceIds: Array.isArray(baseManifest.dependsOnSliceIds) ? [...baseManifest.dependsOnSliceIds] : [],
      appSchemaVersion: Number(baseManifest.appSchemaVersion) || 1,
      evalPassed: false,
      evaluatedAt: null,
      evaluatedCaseCount: 0,
      evalReceiptDigest: null,
      fileDigests,
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(
      join(stageDraftDir, 'draft.json'),
      `${JSON.stringify(draftDoc, null, 2)}\n`,
      { baseDir: stageDraftDir },
    );

    await rm(draftDir, { recursive: true, force: true });
    await rename(stageDraftDir, draftDir);

    return {
      ok: true,
      reused: false,
      sliceId: normSliceId,
      draftDir,
      filesDir: join(draftDir, 'files'),
      draft: draftDoc,
      currentPointer: pointer,
    };
  } catch (err) {
    await rm(stageDraftDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 基于已发布稳定版本克隆隔离迭代草稿（例如 v2.1 -> v2.2），绝不改动 current-release.json。
 */
export async function startNextIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  baseReleaseId = null,
  baseVersionLabel = null,
  nextVersionLabel = null,
  draftId = null,
  files = null,
  metadata = {},
  reset = false,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const out = await enqueueForRoot(`release:${layout.rootDigest}`, () => _startNextIterationDraftUnlocked({
    layout,
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    normSliceId,
    baseReleaseId,
    baseVersionLabel,
    nextVersionLabel,
    draftId,
    files,
    metadata,
    reset,
  }));

  await mutateUiStateSliceDraftMeta({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    updaterFn: prevSlice => ({
      ...prevSlice,
      verifiedReleaseId: prevSlice.verifiedReleaseId || out.draft.baseReleaseId,
      versionLabel: prevSlice.versionLabel || out.draft.baseVersionLabel,
      draftDirty: true,
      iterationDraft: {
        draftId: out.draft.draftId,
        baseReleaseId: out.draft.baseReleaseId,
        baseVersionLabel: out.draft.baseVersionLabel,
        nextVersionLabel: out.draft.nextVersionLabel,
        status: 'draft',
        evalPassed: Boolean(out.draft.evalPassed),
        blindTested: Boolean(out.draft.blindTested),
        everCompletedNodeIds: Array.isArray(out.draft.everCompletedNodeIds) ? out.draft.everCompletedNodeIds : [],
        evaluatedAt: out.draft.evaluatedAt ?? null,
        createdAt: out.draft.createdAt,
        updatedAt: out.draft.updatedAt,
      },
      updatedAt: new Date().toISOString(),
    }),
  }).catch(() => {});

  return out;
}

/**
 * 在新增或撤回回归样本后重置在途草稿的验证状态，强制必须重新运行服务端验证门禁。
 */
export async function invalidateIterationDraftEvaluation({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  nowIso = new Date().toISOString(),
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  return enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    const draftMetaFile = join(draftDir, 'draft.json');
    let draft;
    try {
      draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, draftMetaFile);
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: true, existed: false, sliceId: normSliceId };
      throw err;
    }
    const nextDraft = {
      ...draft,
      evalPassed: false,
      blindTested: false,
      evaluatedAt: null,
      evalReceiptDigest: null,
      pendingSamplePinnedAt: nowIso,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(nextDraft, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return { ok: true, existed: true, sliceId: normSliceId, draft: nextDraft };
  });
}

/**
 * 安全放弃未发布的隔离迭代草稿并保留纯净线上稳定版本（current-release.json 与 v1 状态零污染）。
 */
export async function discardIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const out = await enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    const st = await lstat(draftDir).catch(err => {
      if (err?.code === 'ENOENT') return null;
      throw err;
    });
    if (st?.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `草稿目录为符号链接，已拒绝清理：${draftDir}`,
        400,
      );
    }
    const existed = Boolean(st);
    await rm(draftDir, { recursive: true, force: true });
    return {
      ok: true,
      discarded: existed,
      sliceId: normSliceId,
      currentPointer: pointer,
    };
  });

  await mutateUiStateSliceDraftMeta({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    updaterFn: prevSlice => {
      const nextSlice = {
        ...prevSlice,
        draftDirty: false,
        updatedAt: new Date().toISOString(),
      };
      delete nextSlice.iterationDraft;
      return nextSlice;
    },
  }).catch(() => {});

  return out;
}
