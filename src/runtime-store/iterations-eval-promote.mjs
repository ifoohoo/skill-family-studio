// @requirement REQ-STUDIO-008
// @feature STU011
// @scenario S-016

// 迭代草稿服务端规则/盲测门禁评估与原子晋升发布

import { createHash } from 'node:crypto';
import {
  lstat,
  readFile,
  rm,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  RUNTIME_STORE_ERROR_CODES,
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  makeStoreError,
  normalizeSliceId,
  readJsonSafeNoSymlink,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './core.mjs';
import {
  _publishReleaseSnapshotInternal,
  bumpIterationVersionLabel,
  readCurrentReleasePointer,
  sanitizeReleaseId,
  validatePipelineAssembly,
} from './releases.mjs';
import { readUiState } from './ui-state.mjs';
import {
  _startNextIterationDraftUnlocked,
  mutateUiStateSliceDraftMeta,
} from './iterations-drafts.mjs';

async function collectSliceRegressionCases(layout, normSliceId, { workspaceRoot = null, homeDir = null, runtimeBaseDir = null } = {}) {
  const { listEvalVaultCases } = await import('../blind-eval-runner.mjs');
  const vaultRes = await listEvalVaultCases({
    workspaceRoot: workspaceRoot || layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
  });
  return (vaultRes.cases || []).map(rec => ({
    ...rec,
    expectedVerdict: rec.humanExpectedVerdict ?? rec.expectedVerdict ?? null,
    source: 'eval_vault',
  }));
}

/**
 * 在途迭代草稿或当前待发资产切片的服务端真实规则/红线/回归样本校验，并将结果原子落盘。
 */
export async function evaluateIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  repoRoot = null,
  repoId = null,
  reviewsPath = null,
  runtimeDir = null,
  sliceId = 'primary-slice',
  ensureDraft = false,
  baseReleaseId = null,
  baseVersionLabel = null,
  nextVersionLabel = null,
  compositeFingerprint = null,
  evalRunner = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const evalResult = await enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    const draftMetaFile = join(draftDir, 'draft.json');
    let draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, draftMetaFile).catch(err => {
      if (err?.code === 'ENOENT') return null;
      throw err;
    });

    if (!draft && ensureDraft) {
      const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
      if (pointer?.slices?.[normSliceId]?.verifiedReleaseId || pointer?.workspaceReleaseId) {
        const created = await _startNextIterationDraftUnlocked({
          layout,
          workspaceRoot,
          homeDir,
          runtimeBaseDir,
          normSliceId,
          baseReleaseId,
          baseVersionLabel,
          nextVersionLabel,
        });
        draft = created.draft;
      }
    }

    if (draft) {
      const filesDir = await assertSafePathWithinBase(draftDir, join(draftDir, 'files'));
      const filesDirSt = await lstat(filesDir).catch(() => null);
      if (!filesDirSt || !filesDirSt.isDirectory() || filesDirSt.isSymbolicLink()) {
        throw makeStoreError(
          'ITERATION_DRAFT_CORRUPTED',
          `迭代草稿 ${draft.draftId} 缺少有效的文件快照目录。`,
          422,
        );
      }
      const digestEntries = Object.entries(draft.fileDigests || {});
      for (const [relPath, expectedDigest] of digestEntries) {
        const absFile = await assertSafePathWithinBase(filesDir, join(filesDir, relPath));
        const st = await lstat(absFile).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink()) {
          throw makeStoreError(
            'ITERATION_DRAFT_CORRUPTED',
            `迭代草稿文件缺失或为非法符号链接：${relPath}`,
            422,
          );
        }
        const rawBuf = await readFile(absFile);
        const actualDigest = `sha256:${createHash('sha256').update(rawBuf).digest('hex')}`;
        if (expectedDigest && actualDigest !== expectedDigest) {
          throw makeStoreError(
            'ITERATION_DRAFT_CORRUPTED',
            `迭代草稿文件摘要与登记不一致：${relPath}`,
            422,
          );
        }
      }
    }

    const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
    const uiState = uiRead.state;
    if (uiState?.pipelineNodeToggles) {
      const assembly = validatePipelineAssembly(uiState.pipelineNodeToggles);
      if (!assembly.valid) {
        throw makeStoreError(
          RUNTIME_STORE_ERROR_CODES.PIPELINE_ASSEMBLY_INVALID,
          assembly.message,
          400,
        );
      }
    }

    const regressionCases = await collectSliceRegressionCases(layout, normSliceId, {
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
    });
    for (const item of regressionCases) {
      if (item.expectedVerdict !== 'allow' && item.expectedVerdict !== 'block') {
        throw makeStoreError(
          'BLIND_EVAL_ORACLE_INCOMPLETE',
          `回归样本 ${item.caseId} 缺少合法人工预期结论（allow/block）。`,
          400,
        );
      }
    }

    let runnerFailedMsg = null;
    let runnerFailedCode = RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_EVAL_REQUIRED;
    let runnerFailedStatus = 409;
    let runnerReceiptDigest = null;

    if (typeof evalRunner === 'function') {
      const customRes = await evalRunner({
        sliceId: normSliceId,
        draft,
        cases: regressionCases,
      });
      if (customRes?.ok === false) {
        runnerFailedMsg = customRes.message || '服务端规则回归校验未通过。';
        if (customRes.code) runnerFailedCode = customRes.code;
        if (customRes.statusCode) runnerFailedStatus = customRes.statusCode;
      } else if (Array.isArray(customRes?.verdicts)) {
        const verdictMap = new Map(customRes.verdicts.map(v => [String(v.caseId), v.actual]));
        const mismatch = regressionCases.find(c => {
          const actual = verdictMap.get(String(c.caseId));
          return actual !== undefined && actual !== c.expectedVerdict;
        });
        if (mismatch) {
          runnerFailedMsg = `回归用例 ${mismatch.caseId} 实测结论与预期 ${mismatch.expectedVerdict} 不一致。`;
        }
      }
    } else if (regressionCases.length > 0) {
      const [{ executeBlindEvalSuite }, { computeRepoCompositeFingerprint }] = await Promise.all([
        import('../blind-eval-runner.mjs'),
        import('../test-suite-runner.mjs'),
      ]);
      const overlayDir = draft ? join(draftDir, 'files') : null;
      const effectiveRepoRoot = repoRoot || layout.rootReal;
      const effectiveFp = (typeof compositeFingerprint === 'string' && compositeFingerprint.trim())
        ? compositeFingerprint.trim()
        : await computeRepoCompositeFingerprint({
            repoRoot: effectiveRepoRoot,
            repoId,
            homeDir,
            runtimeBaseDir,
            runtimeDir,
            reviewsPath,
            track: draft ? 'draft' : 'release',
            sliceId: draft ? normSliceId : null,
            draftFilesOverlayDir: overlayDir,
          });
      const suiteRes = await executeBlindEvalSuite({
        workspaceRoot,
        homeDir,
        runtimeBaseDir,
        repoRoot: effectiveRepoRoot,
        repoId,
        reviewsPath,
        runtimeDir,
        track: draft ? 'draft' : 'release',
        sliceId: normSliceId,
        draftFilesOverlayDir: overlayDir,
        compositeFingerprint: effectiveFp,
      });
      if (!suiteRes.ok) {
        runnerFailedMsg = suiteRes.message || suiteRes.error || '标准子进程盲测校验未通过。';
        runnerFailedCode = suiteRes.code || RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_EVAL_REQUIRED;
        runnerFailedStatus = suiteRes.statusCode || 409;
      } else {
        runnerReceiptDigest = suiteRes.receiptDigest || null;
      }
    }

    if (runnerFailedMsg) {
      if (draft) {
        const failedDraft = {
          ...draft,
          evalPassed: false,
          blindTested: false,
          evaluatedAt: null,
          evalReceiptDigest: null,
          updatedAt: new Date().toISOString(),
        };
        await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(failedDraft, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        });
      }
      throw makeStoreError(runnerFailedCode, runnerFailedMsg, runnerFailedStatus);
    }

    const evaluatedAt = new Date().toISOString();
    const evaluatedCaseCount = regressionCases.length;
    const evalReceiptDigest = runnerReceiptDigest || `sha256:${createHash('sha256').update(JSON.stringify({
      sliceId: normSliceId,
      draftId: draft?.draftId || null,
      fileDigests: draft?.fileDigests || {},
      caseIds: regressionCases.map(c => c.caseId).sort(),
      evaluatedAt,
    })).digest('hex')}`;

    let updatedDraft = null;
    if (draft) {
      updatedDraft = {
        ...draft,
        evalPassed: true,
        blindTested: true,
        evaluatedAt,
        evaluatedCaseCount,
        evalReceiptDigest,
        updatedAt: evaluatedAt,
      };
      await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(updatedDraft, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    }

    return {
      ok: true,
      evalPassed: true,
      blindTested: true,
      sliceId: normSliceId,
      draftId: updatedDraft?.draftId || null,
      evaluatedAt,
      evaluatedCaseCount,
      evalReceiptDigest,
      draft: updatedDraft,
      regressionCases,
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
        updatedAt: evalResult.evaluatedAt,
      };
      if (evalResult.draft || prevSlice.iterationDraft) {
        nextSlice.iterationDraft = {
          ...(prevSlice.iterationDraft || {}),
          ...(evalResult.draft
            ? {
                draftId: evalResult.draft.draftId,
                baseReleaseId: evalResult.draft.baseReleaseId,
                baseVersionLabel: evalResult.draft.baseVersionLabel,
                nextVersionLabel: evalResult.draft.nextVersionLabel,
                status: 'draft',
              }
            : {}),
          evalPassed: true,
          blindTested: true,
          evaluatedAt: evalResult.evaluatedAt,
          evaluatedCaseCount: evalResult.evaluatedCaseCount,
          evalReceiptDigest: evalResult.evalReceiptDigest,
          latestScore: {
            passed: evalResult.evaluatedCaseCount,
            total: evalResult.evaluatedCaseCount,
          },
          updatedAt: evalResult.evaluatedAt,
        };
      } else {
        nextSlice.evalPassed = true;
        nextSlice.evaluatedAt = evalResult.evaluatedAt;
        nextSlice.evaluatedCaseCount = evalResult.evaluatedCaseCount;
        nextSlice.evalReceiptDigest = evalResult.evalReceiptDigest;
        nextSlice.blindTested = true;
        nextSlice.latestScore = {
          passed: evalResult.evaluatedCaseCount,
          total: evalResult.evaluatedCaseCount,
        };
      }
      return nextSlice;
    },
  }).catch(() => {});

  return evalResult;
}

/**
 * 校验门禁通过后将隔离草稿原子晋升为不可变新版正式快照并更新 current-release.json，清理草稿目录。
 */
export async function promoteIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  releaseId = null,
  nextVersionLabel = null,
  contractVersion = null,
  files = null,
  metadata = {},
  _renameImpl = null,
  _fsyncImpl = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const promoted = await enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    let draft;
    try {
      draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, join(draftDir, 'draft.json'));
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw makeStoreError(
          RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_NOT_FOUND,
          `切片 ${normSliceId} 不存在待晋升的迭代草稿。`,
          404,
        );
      }
      throw err;
    }

    const { listEvalVaultCases, readBlindEvalReceipt } = await import('../blind-eval-runner.mjs');
    const vaultCheck = await listEvalVaultCases({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      sliceId: normSliceId,
    });
    const vaultCases = vaultCheck.cases || [];
    let vaultReceiptOk = true;
    if (vaultCases.length > 0) {
      const hasUncalibrated = vaultCases.some(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block');
      const receipt = await readBlindEvalReceipt({
        workspaceRoot,
        homeDir,
        runtimeBaseDir,
        track: 'draft',
        sliceId: normSliceId,
      });
      const receiptPassed = Boolean(
        receipt?.passed === true
        && (!draft.pendingSamplePinnedAt || (typeof receipt.evaluatedAt === 'string' && receipt.evaluatedAt >= draft.pendingSamplePinnedAt)),
      );
      const customEvalPassed = draft.evalPassed === true
        && Number(draft.evaluatedCaseCount || 0) >= vaultCases.length
        && (!draft.pendingSamplePinnedAt || (typeof draft.evaluatedAt === 'string' && draft.evaluatedAt >= draft.pendingSamplePinnedAt));
      vaultReceiptOk = !hasUncalibrated && (receiptPassed || customEvalPassed);
    }

    const evalTimestampOk = !draft.pendingSamplePinnedAt
      || (typeof draft.evaluatedAt === 'string' && draft.evaluatedAt >= draft.pendingSamplePinnedAt);
    if (draft.evalPassed !== true || !vaultReceiptOk || !evalTimestampOk) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_EVAL_REQUIRED,
        `迭代草稿 ${draft.nextVersionLabel || ''} 尚未通过服务端验证门禁（存在待测回归用例或未完成重验），禁止发布。`,
        409,
      );
    }

    const resolvedNextVer = (
      typeof nextVersionLabel === 'string' && nextVersionLabel.trim()
        ? nextVersionLabel.trim()
        : (draft.nextVersionLabel || bumpIterationVersionLabel(draft.baseVersionLabel || 'v1.0'))
    );
    let targetRelId = sanitizeReleaseId(
      releaseId || `rel-${normSliceId}-${resolvedNextVer.replace(/[^A-Za-z0-9._-]+/g, '-')}`,
    );
    if (!releaseId) {
      const targetExists = await lstat(join(layout.releasesDir, targetRelId)).then(() => true).catch(() => false);
      if (targetExists) {
        targetRelId = sanitizeReleaseId(`${targetRelId}-${Date.now().toString(36)}`);
      }
    }

    const filesDir = join(draftDir, 'files');
    const sourceExists = await lstat(filesDir).then(st => st.isDirectory() && !st.isSymbolicLink()).catch(() => false);
    const published = await _publishReleaseSnapshotInternal({
      layout,
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      safeReleaseId: targetRelId,
      normSliceId,
      sourceDir: sourceExists ? filesDir : null,
      files,
      contractVersion: Number(contractVersion) || Number(draft.nextContractVersion) || ((Number(draft.baseContractVersion) || 1) + 1),
      requiredUpstreamContracts: draft.requiredUpstreamContracts || {},
      dependsOnSliceIds: draft.dependsOnSliceIds || [],
      appSchemaVersion: Number(draft.appSchemaVersion) || 1,
      versionLabel: resolvedNextVer,
      metadata: {
        ...(draft.metadata && typeof draft.metadata === 'object' ? draft.metadata : {}),
        ...(metadata && typeof metadata === 'object' ? metadata : {}),
        versionLabel: resolvedNextVer,
        promotedFromReleaseId: draft.baseReleaseId,
        promotedFromDraftId: draft.draftId,
      },
      _renameImpl,
      _fsyncImpl,
    });

    await rm(draftDir, { recursive: true, force: true });

    return {
      ok: true,
      promoted: true,
      sliceId: normSliceId,
      previousReleaseId: draft.baseReleaseId,
      previousVersionLabel: draft.baseVersionLabel,
      versionLabel: resolvedNextVer,
      releaseId: published.releaseId,
      releaseDir: published.releaseDir,
      manifest: published.manifest,
      pointer: published.pointer,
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
        verifiedReleaseId: promoted.releaseId,
        contractVersion: promoted.manifest.contractVersion,
        versionLabel: promoted.versionLabel,
        evalPassed: true,
        blindTested: true,
        draftDirty: false,
        updatedAt: new Date().toISOString(),
      };
      delete nextSlice.iterationDraft;
      return nextSlice;
    },
  }).catch(() => {});

  return promoted;
}
