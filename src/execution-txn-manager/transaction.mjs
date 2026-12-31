// @requirement REQ-STUDIO-020
// @design design-studio-orchestrator-architecture
// @spec SPEC-STUDIO-ORCHESTRATOR-PARADIGM-20261204

/**
 * 受控写入事务执行、CAS 原子放弃修订与事务历史读取。
 */

import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
} from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  writeAtomicWithFsync,
} from '../runtime-store/core.mjs';
import {
  beginControlledExecCausalRecord,
  finishControlledExecCausalRecord,
  reconcileRunRecordOnDiscard,
} from '../runtime-store/causal-bookkeeping.mjs';
import {
  DERIVED_PROTECTED_REL_PATHS,
  TXN_SCHEMA_VERSION,
  defaultWriteLeaseManager,
  makeTxnError,
  normalizeTouchedRelPath,
  sanitizeIdSegment,
  sha256Hex,
  toPosixRelPath,
} from './write-lease.mjs';
import { captureUnlimitedTreeSnapshot, diffTreeSnapshots } from './snapshot.mjs';
import {
  loadDriverModelInferrers,
  normalizeProvenanceToken,
  normalizeValidAuthorModelId,
  recordTxnModelProvenance,
} from './model-provenance.mjs';
import {
  removeTargetPath,
  resolveTxnDirs,
  restoreBytesToTarget,
  syncDraftWorktreeToOverlay,
} from './draft-worktree.mjs';

const DOC_EDIT_FORBIDDEN_CODE_EXT_RE = /\.(?:m?js|cjs|tsx?|jsx|py|rb|go|rs|java|kt|swift|c|cpp|h|hpp|sh|bash|zsh|ps1|bat)$/i;

/**
 * 判断相对路径是否属于 doc_edit 档位允许写入的文档/制品/配置白名单（Carbon P0-3）。
 * 严禁越权写入 src/、bin/、skills/、webapp/、test/、scripts/、package.json 或任意可执行代码扩展名。
 */
export function isDocEditAllowedPath(relPath) {
  const norm = toPosixRelPath(relPath);
  if (!norm || norm.startsWith('..') || norm.includes('/../')) return false;
  if (DOC_EDIT_FORBIDDEN_CODE_EXT_RE.test(norm)) return false;
  if (norm === 'artifact-graph.config.yaml' || norm === 'agent-methods.yaml') return true;
  if (norm.startsWith('artifact-profiles/')) return true;
  if (norm.startsWith('artifacts/')) return true;
  if (norm.startsWith('docs/')) return true;
  if (!norm.includes('/') && /\.md$/i.test(norm)) return true;
  return false;
}

/**
 * 在单仓全写者短租约下执行受控写入事务：
 * - 写前全量快照 + 派生文件/类型 C 原制度文件/doc_edit 写集保护基线
 * - 中止或错误轮次同样入账 Diff
 * - 落盘前像到 runtime/<rootDigest>/txn/<txnId>/ 以支持崩溃恢复与 CAS 放弃修订
 * - 退出即释放写租约
 */
export async function executeWriteTransaction(
  {
    rootReal,
    worktreeRoot = null,
    draftSliceId = null,
    draftOverlayDir = null,
    runtimeBaseDir = null,
    homeDir = null,
    repoId = null,
    runId = null,
    sessionId = null,
    turnId = null,
    owner = 'agent',
    kind = 'agent',
    requiresManualConfirm = undefined,
    authorHostId = null,
    authorModelId = null,
    authorModelFamily = null,
    authorModelLineage = null,
    rejectIfBusy = false,
    leaseManager = defaultWriteLeaseManager,
    derivedProtectedPaths = DERIVED_PROTECTED_REL_PATHS,
    allowedWritePathPredicate = null,
    readOnlySourceFiles = [],
    maxCaptureBytesPerFile = 16 * 1024 * 1024,
    onTransactionCommitted = null,
  } = {},
  execFn,
) {
  if (typeof execFn !== 'function') {
    throw new TypeError('executeWriteTransaction requires an execFn');
  }
  const absRoot = await realpath(resolve(String(rootReal)));
  const absExecRoot = worktreeRoot ? await realpath(resolve(String(worktreeRoot))) : absRoot;
  const absDraftOverlay = draftOverlayDir ? resolve(String(draftOverlayDir)) : null;
  const normalizeTouchedForTxn = (rawPath) => {
    const fromExec = normalizeTouchedRelPath(rawPath, absExecRoot);
    if (fromExec) return fromExec;
    return absExecRoot !== absRoot ? normalizeTouchedRelPath(rawPath, absRoot) : '';
  };
  const { layout, txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });

  return await leaseManager.withWriteLease(
    {
      rootReal: absRoot,
      rootKey: layout.rootDigest,
      owner,
      kind,
      sessionId,
      rejectIfBusy,
    },
    async (leaseInfo) => {
      const txnId = `txn-${Date.now()}-${randomUUID().slice(0, 8)}`;
      const createdAt = new Date().toISOString();
      const isDraftTrack = Boolean(absExecRoot !== absRoot || absDraftOverlay || draftSliceId);
      const shouldTrackCausal = kind === 'agent' || kind === 'artifact_draft_apply' || kind === 'deterministic_write';
      const causalKind = kind === 'agent' ? 'agent_exec' : 'deterministic_write';
      const effectiveRequiresManualConfirm = typeof requiresManualConfirm === 'boolean'
        ? requiresManualConfirm
        : (kind === 'agent');
      const causalCtx = shouldTrackCausal
        ? await beginControlledExecCausalRecord({
            runtimeDir: layout.runtimeDir,
            repoReal: absRoot,
            repoId,
            runId: runId || turnId || txnId,
            txnId,
            sessionId,
            owner,
            kind: causalKind,
            draftTrack: isDraftTrack,
            draftSliceId,
            execRoot: absExecRoot,
            draftOverlayDir: absDraftOverlay,
            startedAt: createdAt,
          })
        : null;

      // 1. 采集全量前像（保留字节供落盘与自动还原使用；v2 下扫描固定路径合成工作树）
      const preSnapshot = await captureUnlimitedTreeSnapshot(absExecRoot, {
        captureBytes: true,
        maxCaptureBytesPerFile,
      });

      // 2. 额外采集类型 C 只读原制度文件基线（支持仓内与显式登记路径）
      const sourceBaselines = [];
      for (const rawSource of readOnlySourceFiles || []) {
        const srcAbs = await realpath(resolve(String(rawSource)));
        const st = await lstat(srcAbs);
        if (!st.isFile()) continue;
        const bytes = await readFile(srcAbs);
        sourceBaselines.push({
          absPath: srcAbs,
          relPath: toPosixRelPath(relative(absExecRoot, srcAbs)),
          sha256: sha256Hex(bytes),
          bytes,
        });
      }

      const { inferModelFamily, inferModelLineage } = await loadDriverModelInferrers();
      const initialAuthorHostId = typeof authorHostId === 'string' && authorHostId.trim() && authorHostId.trim().toLowerCase() !== 'auto'
        ? authorHostId.trim()
        : null;
      const initialAuthorModelId = normalizeValidAuthorModelId(authorModelId);
      let detectedAuthorModelId = null;
      let detectedAuthorHostId = null;

      const setDetectedAuthorModel = (info = {}) => {
        if (typeof info === 'string') {
          const valid = normalizeValidAuthorModelId(info);
          if (valid && (!detectedAuthorModelId || inferModelFamily(null, valid) || !inferModelFamily(null, detectedAuthorModelId))) {
            detectedAuthorModelId = valid;
          }
          return;
        }
        if (!info || typeof info !== 'object') return;
        const validModel = normalizeValidAuthorModelId(info.modelId ?? info.detectedModelId ?? info.resolvedModelId);
        if (validModel && (!detectedAuthorModelId || inferModelFamily(null, validModel) || !inferModelFamily(null, detectedAuthorModelId))) {
          detectedAuthorModelId = validModel;
        }
        if (typeof info.hostId === 'string' && info.hostId.trim() && info.hostId.trim().toLowerCase() !== 'auto') {
          detectedAuthorHostId = info.hostId.trim();
        }
      };

      let execResult = null;
      let execError = null;
      let aborted = false;
      let timedOut = false;
      let timeoutKind = null;
      const agentTouchedPaths = new Set();

      try {
        execResult = await execFn({
          txnId,
          rootReal: absRoot,
          worktreeRoot: absExecRoot,
          lease: leaseInfo,
          setDetectedAuthorModel,
          markTouched: (p) => {
            const norm = normalizeTouchedForTxn(p);
            if (norm) agentTouchedPaths.add(norm);
          },
        });
        aborted = Boolean(execResult?.aborted);
        timedOut = Boolean(execResult?.timedOut);
        timeoutKind = execResult?.timeoutKind || null;
        if (execResult?.detectedModelId || execResult?.resolvedModelId) {
          setDetectedAuthorModel({
            modelId: execResult.detectedModelId ?? execResult.resolvedModelId,
            hostId: execResult.hostId ?? null,
          });
        }
        if (Array.isArray(execResult?.agentTouchedPaths)) {
          for (const p of execResult.agentTouchedPaths) {
            const norm = normalizeTouchedForTxn(p);
            if (norm) agentTouchedPaths.add(norm);
          }
        }
      } catch (err) {
        execError = err;
        aborted = Boolean(err?.aborted);
        timedOut = Boolean(err?.timedOut);
        timeoutKind = err?.timeoutKind || null;
        if (err?.detectedModelId || err?.resolvedModelId) {
          setDetectedAuthorModel({
            modelId: err.detectedModelId ?? err.resolvedModelId,
            hostId: err.hostId ?? null,
          });
        }
        if (Array.isArray(err?.agentTouchedPaths)) {
          for (const p of err.agentTouchedPaths) {
            const norm = normalizeTouchedForTxn(p);
            if (norm) agentTouchedPaths.add(norm);
          }
        }
      }

      const effectiveAuthorHostId = initialAuthorHostId || detectedAuthorHostId || null;
      let effectiveAuthorModelId = initialAuthorModelId;
      let effectiveAuthorModelFamily = normalizeProvenanceToken(authorModelFamily);
      if (effectiveAuthorModelFamily) effectiveAuthorModelFamily = effectiveAuthorModelFamily.split(':')[0];
      let effectiveAuthorModelLineage = normalizeProvenanceToken(authorModelLineage);

      if (!initialAuthorModelId && detectedAuthorModelId) {
        effectiveAuthorModelId = detectedAuthorModelId;
        effectiveAuthorModelFamily = normalizeProvenanceToken(inferModelFamily(effectiveAuthorHostId, detectedAuthorModelId));
        effectiveAuthorModelLineage = normalizeProvenanceToken(inferModelLineage(effectiveAuthorHostId, detectedAuthorModelId));
      } else if (initialAuthorModelId || effectiveAuthorHostId) {
        if (!effectiveAuthorModelFamily) {
          effectiveAuthorModelFamily = normalizeProvenanceToken(inferModelFamily(effectiveAuthorHostId, initialAuthorModelId));
        }
        if (!effectiveAuthorModelLineage) {
          effectiveAuthorModelLineage = normalizeProvenanceToken(inferModelLineage(effectiveAuthorHostId, initialAuthorModelId));
        }
      }

      // 3. 无论正常结束、用户中止还是配额报错，一律采集后快照并归因
      let postSnapshot = await captureUnlimitedTreeSnapshot(absExecRoot, {
        previousSnapshot: preSnapshot,
        captureBytes: false,
      });
      let rawChanges = diffTreeSnapshots(preSnapshot, postSnapshot, agentTouchedPaths);

      // 4. 智能体写集禁改派生文件守卫：被误碰即刻自动还原
      const restoredDerivedFiles = [];
      if (kind === 'agent' && derivedProtectedPaths && derivedProtectedPaths.size > 0) {
        for (const ch of rawChanges) {
          if (!derivedProtectedPaths.has(ch.relPath)) continue;
          const beforeEntry = preSnapshot.entries.get(ch.relPath);
          if (beforeEntry && beforeEntry.bytes !== null) {
            await restoreBytesToTarget(absExecRoot, ch.relPath, beforeEntry.bytes);
          } else if (!beforeEntry) {
            await removeTargetPath(absExecRoot, ch.relPath);
          }
          restoredDerivedFiles.push(ch.relPath);
        }
      }

      // 4.5 doc_edit 等受限档位 L2 写集路径白名单守卫：越权写入代码/测试/依赖目录即刻自动还原（Carbon P0-3）
      const restoredOutOfScopeFiles = [];
      if (kind === 'agent' && typeof allowedWritePathPredicate === 'function') {
        const restoredSet = new Set(restoredDerivedFiles);
        for (const ch of rawChanges) {
          if (restoredSet.has(ch.relPath)) continue;
          if (allowedWritePathPredicate(ch.relPath)) continue;
          const beforeEntry = preSnapshot.entries.get(ch.relPath);
          if (beforeEntry && beforeEntry.bytes !== null) {
            await restoreBytesToTarget(absExecRoot, ch.relPath, beforeEntry.bytes);
          } else if (!beforeEntry) {
            await removeTargetPath(absExecRoot, ch.relPath);
          }
          restoredOutOfScopeFiles.push(ch.relPath);
        }
      }

      // 5. 类型 C 原制度文件 SHA-256 零改动守卫：被误改即刻自动还原并标记告警
      const restoredReadOnlySourceFiles = [];
      for (const baseline of sourceBaselines) {
        let changed = false;
        try {
          const curBytes = await readFile(baseline.absPath);
          if (sha256Hex(curBytes) !== baseline.sha256) {
            changed = true;
          }
        } catch {
          changed = true;
        }
        if (changed) {
          await mkdir(dirname(baseline.absPath), { recursive: true });
          await writeAtomicWithFsync(baseline.absPath, baseline.bytes);
          restoredReadOnlySourceFiles.push(baseline.absPath);
        }
      }

      if (
        restoredDerivedFiles.length > 0
        || restoredOutOfScopeFiles.length > 0
        || restoredReadOnlySourceFiles.length > 0
      ) {
        postSnapshot = await captureUnlimitedTreeSnapshot(absExecRoot, {
          previousSnapshot: preSnapshot,
          captureBytes: false,
        });
        rawChanges = diffTreeSnapshots(preSnapshot, postSnapshot, agentTouchedPaths);
      }

      // 6. 持久化事务日志与被改/删除文件前像到仓外 runtime/<rootDigest>/txn/<txnId>/
      const txnDir = await assertSafePathWithinBase(txnRootDir, join(txnRootDir, txnId));
      const blobsDir = join(txnDir, 'blobs');
      await mkdir(blobsDir, { recursive: true });

      const preHashes = {};
      const postHashes = {};
      const persistedChanges = [];

      for (let i = 0; i < rawChanges.length; i += 1) {
        const ch = rawChanges[i];
        const beforeEntry = preSnapshot.entries.get(ch.relPath) || null;
        let blobFile = null;
        let preimageOmittedReason = null;
        if (beforeEntry && beforeEntry.bytes !== null) {
          blobFile = `blobs/${String(i).padStart(4, '0')}.bin`;
          await writeAtomicWithFsync(join(txnDir, blobFile), beforeEntry.bytes);
        } else if (beforeEntry && beforeEntry.preimageOmittedReason) {
          preimageOmittedReason = beforeEntry.preimageOmittedReason;
        }
        if (ch.preSha256) preHashes[ch.relPath] = ch.preSha256;
        if (ch.postSha256) postHashes[ch.relPath] = ch.postSha256;
        persistedChanges.push({
          ...ch,
          blobFile,
          ...(preimageOmittedReason ? { preimageOmittedReason } : {}),
        });
      }

      const status = timedOut
        ? 'timed_out'
        : (execError
          ? (aborted ? 'aborted' : 'blocked')
          : (aborted ? 'aborted' : 'committed'));

      const completedAt = new Date().toISOString();
      const txnRecord = {
        schemaVersion: TXN_SCHEMA_VERSION,
        txnId,
        ...(causalCtx ? { causalRunId: causalCtx.runId, draftTrack: causalCtx.draftTrack } : {}),
        rootDigest: layout.rootDigest,
        rootReal: absRoot,
        execRoot: absExecRoot,
        ...(draftSliceId ? { draftSliceId: String(draftSliceId) } : {}),
        ...(absDraftOverlay ? { draftOverlayDir: absDraftOverlay } : {}),
        sessionId: sessionId ? String(sessionId) : null,
        turnId: turnId ? String(turnId) : null,
        owner: String(owner || 'agent'),
        kind: String(kind || 'agent'),
        ...(effectiveAuthorHostId ? { authorHostId: String(effectiveAuthorHostId) } : {}),
        ...(effectiveAuthorModelId ? { authorModelId: String(effectiveAuthorModelId) } : {}),
        ...(effectiveAuthorModelFamily ? { authorModelFamily: String(effectiveAuthorModelFamily) } : {}),
        ...(effectiveAuthorModelLineage ? { authorModelLineage: String(effectiveAuthorModelLineage) } : {}),
        status,
        aborted,
        ...(timedOut ? { timedOut: true } : {}),
        ...(timeoutKind ? { timeoutKind: String(timeoutKind) } : {}),
        errorMessage: execError ? String(execError.message || execError) : null,
        createdAt,
        completedAt,
        preHashes,
        postHashes,
        changes: persistedChanges,
        discardedPaths: [],
        restoredDerivedFiles,
        restoredOutOfScopeFiles,
        outOfScopeWriteAlert: restoredOutOfScopeFiles.length > 0,
        restoredReadOnlySourceFiles,
        sourceMutationAlert: restoredReadOnlySourceFiles.length > 0,
      };

      await writeAtomicWithFsync(
        join(txnDir, 'txn.json'),
        `${JSON.stringify(txnRecord, null, 2)}\n`,
      );
      if (causalCtx) {
        await finishControlledExecCausalRecord({
          runtimeDir: layout.runtimeDir,
          repoReal: absRoot,
          execRoot: absExecRoot,
          repoId: causalCtx.repoId,
          runId: causalCtx.runId,
          txnId,
          kind: causalKind,
          requiresManualConfirm: effectiveRequiresManualConfirm,
          draftTrack: causalCtx.draftTrack,
          t0LiveSnapshot: causalCtx.t0LiveSnapshot,
          persistedChanges,
          restoredOutOfScopeFiles,
          restoredReadOnlySourceFiles,
          execError,
          aborted,
          completedAt,
        });
      }
      if (
        persistedChanges.length > 0
        && (effectiveAuthorHostId || effectiveAuthorModelId || effectiveAuthorModelFamily || effectiveAuthorModelLineage)
      ) {
        await recordTxnModelProvenance({
          layout,
          txnId,
          changes: persistedChanges,
          authorHostId: effectiveAuthorHostId,
          authorModelId: effectiveAuthorModelId,
          authorModelFamily: effectiveAuthorModelFamily,
          authorModelLineage: effectiveAuthorModelLineage,
        }).catch(() => null);
      }

      if (typeof onTransactionCommitted === 'function') {
        await onTransactionCommitted(txnRecord);
      }

      if (execError) {
        execError.txn = txnRecord;
        throw execError;
      }

      return {
        txn: txnRecord,
        result: execResult,
      };
    },
  );
}

/**
 * CAS 原子放弃修订：
 * - 持短写租约校验每个目标文件的当前磁盘哈希 === 本事务 postSha256
 * - 若任意文件已被后续修订覆盖，拒绝执行并返回 409 ROLLBACK_SUPERSEDED（零字节写入）
 * - 默认不自动撤销 attribution === 'unattributed' 的文件，除非显式传 includeUnattributed: true
 */
export async function discardTransaction({
  rootReal,
  repoId = null,
  runtimeBaseDir = null,
  homeDir = null,
  txnId,
  paths = null,
  includeUnattributed = false,
  leaseManager = defaultWriteLeaseManager,
} = {}) {
  if (!txnId) {
    throw makeTxnError('INVALID_TXN_ID', '缺少事务编号 txnId', 400);
  }
  const absRoot = await realpath(resolve(String(rootReal)));
  const { layout, txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });
  const safeTxnId = sanitizeIdSegment(txnId, 'invalid');
  const txnDir = await assertSafePathWithinBase(txnRootDir, join(txnRootDir, safeTxnId));
  const txnFile = join(txnDir, 'txn.json');

  return await leaseManager.withWriteLease(
    {
      rootReal: absRoot,
      rootKey: layout.rootDigest,
      owner: `discard:${safeTxnId}`,
      kind: 'deterministic',
    },
    async () => {
      let txn;
      try {
        txn = JSON.parse(await readFile(txnFile, 'utf8'));
      } catch {
        throw makeTxnError('TXN_NOT_FOUND', `未找到事务记录：${safeTxnId}`, 404);
      }

      const pathFilter = Array.isArray(paths) && paths.length > 0
        ? new Set(paths.map(toPosixRelPath))
        : null;
      const alreadyDiscarded = new Set(txn.discardedPaths || []);

      const targetChanges = (txn.changes || []).filter((ch) => {
        if (alreadyDiscarded.has(ch.relPath)) return false;
        if (pathFilter && !pathFilter.has(ch.relPath)) return false;
        if (!includeUnattributed && !pathFilter && ch.attribution === 'unattributed') {
          return false;
        }
        return true;
      });

      const skippedUnattributed = (txn.changes || [])
        .filter((ch) => !alreadyDiscarded.has(ch.relPath) && !pathFilter && !includeUnattributed && ch.attribution === 'unattributed')
        .map((ch) => ch.relPath);

      // 阶段 1：严格全量 CAS 前置核验（失败零写入；v2 事务定位至其固定工作树）
      const targetRoot = txn.execRoot
        ? await realpath(resolve(String(txn.execRoot))).catch(() => absRoot)
        : absRoot;
      const conflicts = [];
      for (const ch of targetChanges) {
        const targetAbs = await assertSafePathWithinBase(targetRoot, join(targetRoot, ch.relPath));
        let curExists = false;
        let curSha256 = null;
        try {
          const st = await lstat(targetAbs);
          if (st.isFile()) {
            curExists = true;
            curSha256 = sha256Hex(await readFile(targetAbs));
          }
        } catch {
          curExists = false;
        }

        if (ch.op === 'deleted') {
          if (curExists) {
            conflicts.push({
              relPath: ch.relPath,
              reason: '文件已被后续操作重新创建，无法安全还原旧删除记录',
              expectedSha256: null,
              actualSha256: curSha256,
            });
          }
        } else if (!curExists || curSha256 !== ch.postSha256) {
          conflicts.push({
            relPath: ch.relPath,
            reason: '文件已被后续修订覆盖，请先处理后续事务',
            expectedSha256: ch.postSha256,
            actualSha256: curSha256,
          });
        }
      }

      if (conflicts.length > 0) {
        return {
          ok: false,
          statusCode: 409,
          code: 'ROLLBACK_SUPERSEDED',
          message: `有 ${conflicts.length} 个文件已被后续修订覆盖，已阻断放弃修订以防止误覆盖`,
          conflicts,
          txn,
        };
      }

      // 阶段 2：全量 CAS 通过后执行原子还原
      const restoredPaths = [];
      const removedPaths = [];
      const reverseOverlayChanges = [];
      for (const ch of targetChanges) {
        if (ch.op === 'added') {
          await removeTargetPath(targetRoot, ch.relPath);
          removedPaths.push(ch.relPath);
          reverseOverlayChanges.push({ relPath: ch.relPath, op: 'deleted' });
        } else {
          if (!ch.blobFile) {
            throw makeTxnError(
              'TXN_PREIMAGE_MISSING',
              `事务 ${safeTxnId} 缺少文件 ${ch.relPath} 的落盘前像`,
              500,
            );
          }
          const blobAbs = await assertSafePathWithinBase(txnDir, join(txnDir, ch.blobFile));
          const preBytes = await readFile(blobAbs);
          await restoreBytesToTarget(targetRoot, ch.relPath, preBytes);
          restoredPaths.push(ch.relPath);
          reverseOverlayChanges.push({ relPath: ch.relPath, op: 'modified' });
        }
        alreadyDiscarded.add(ch.relPath);
      }

      if (txn.draftOverlayDir && targetRoot !== absRoot && reverseOverlayChanges.length > 0) {
        await syncDraftWorktreeToOverlay({
          worktreeDir: targetRoot,
          overlayReal: txn.draftOverlayDir,
          changes: reverseOverlayChanges,
        });
      }

      txn.discardedPaths = [...alreadyDiscarded].sort((a, b) => a.localeCompare(b));
      const allRelPaths = (txn.changes || []).map((c) => c.relPath);
      const remaining = allRelPaths.filter((p) => !alreadyDiscarded.has(p));
      txn.status = remaining.length === 0 ? 'discarded' : 'partially_discarded';
      if (remaining.length === 0) {
        txn.versionLockRefreshWarning = null;
        txn.versionLockValidationErrors = [];
        txn.versionLockErrorCount = 0;
      }
      txn.discardedAt = new Date().toISOString();

      await writeAtomicWithFsync(txnFile, `${JSON.stringify(txn, null, 2)}\n`);
      const causalDiscard = await reconcileRunRecordOnDiscard({
        runtimeDir: layout.runtimeDir,
        repoReal: absRoot,
        repoId,
        txn,
        targetRoot,
        revertedPaths: [...restoredPaths, ...removedPaths],
        remainingPaths: remaining,
        discardedAt: txn.discardedAt,
      });

      return {
        ok: true,
        statusCode: 200,
        restoredPaths,
        removedPaths,
        skippedUnattributed,
        causalDiscard,
        txn,
      };
    },
  );
}

const uniqueStringList = (value) => [...new Set((Array.isArray(value) ? value : []).map((item) => String(item)).filter(Boolean))];

/** 确认事务时原子补写人工确认元数据与版本锁刷新诊断，非 committed 状态保持原样。 */
export async function updateTransactionConfirmMetadata({
  rootReal, runtimeBaseDir = null, homeDir = null, txnId,
  confirmedAt = new Date().toISOString(), reviewTargets = [], confirmApprovedTargets = [],
  versionLockRefreshed = false, versionLockRefreshWarning = null,
  versionLockValidationErrors = [], versionLockErrorCount = 0,
  leaseManager = defaultWriteLeaseManager,
} = {}) {
  const absRoot = await realpath(resolve(String(rootReal)));
  const { layout, txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });
  const safeTxnId = sanitizeIdSegment(txnId, '');
  if (!safeTxnId) return null;
  return await leaseManager.withWriteLease(
    { rootReal: absRoot, rootKey: layout.rootDigest, owner: `confirm-meta:${safeTxnId}`, kind: 'deterministic' },
    async () => {
      const txnDir = await assertSafePathWithinBase(txnRootDir, join(txnRootDir, safeTxnId));
      const txnFile = join(txnDir, 'txn.json');
      let txn; try { txn = JSON.parse(await readFile(txnFile, 'utf8')); } catch { return null; }
      if (txn.status === 'committed') txn.status = 'confirmed';
      txn.confirmedAt = String(confirmedAt || new Date().toISOString());
      txn.reviewTargets = uniqueStringList(reviewTargets);
      txn.confirmApprovedTargets = uniqueStringList(confirmApprovedTargets);
      txn.versionLockRefreshed = Boolean(versionLockRefreshed);
      txn.versionLockRefreshWarning = versionLockRefreshWarning ? String(versionLockRefreshWarning) : null;
      txn.versionLockValidationErrors = Array.isArray(versionLockValidationErrors) ? versionLockValidationErrors : [];
      txn.versionLockErrorCount = Number(versionLockErrorCount) || 0;
      await writeAtomicWithFsync(txnFile, `${JSON.stringify(txn, null, 2)}\n`);
      return txn;
    },
  );
}

/** 版本锁恢复干净后清理此前事务遗留的锁刷新告警诊断。 */
export async function clearResolvedVersionLockWarningsForRoot({
  rootReal, runtimeBaseDir = null, homeDir = null, leaseManager = defaultWriteLeaseManager,
} = {}) {
  const absRoot = await realpath(resolve(String(rootReal)));
  const { layout, txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });
  return await leaseManager.withWriteLease(
    { rootReal: absRoot, rootKey: layout.rootDigest, owner: `clear-lock-warn:${layout.rootDigest.slice(0, 12)}`, kind: 'deterministic' },
    async () => {
      let entries = [];
      try { entries = await readdir(txnRootDir, { withFileTypes: true }); } catch { return 0; }
      let cleared = 0;
      for (const dirent of entries) {
        if (!dirent.isDirectory()) continue;
        const txnFile = join(txnRootDir, dirent.name, 'txn.json');
        try {
          const txn = JSON.parse(await readFile(txnFile, 'utf8'));
          if (!txn?.versionLockRefreshWarning) continue;
          txn.versionLockRefreshWarning = null;
          txn.versionLockValidationErrors = [];
          txn.versionLockErrorCount = 0;
          await writeAtomicWithFsync(txnFile, `${JSON.stringify(txn, null, 2)}\n`);
          cleared += 1;
        } catch { /* 忽略损坏事务记录 */ }
      }
      return cleared;
    },
  );
}

/**
 * 读取仓外持久化事务日志（支持崩溃重启恢复与 UI Diff 卡片展示）。
 */
export async function listTransactions({
  rootReal,
  runtimeBaseDir = null,
  homeDir = null,
  status = null,
  limit = 50,
} = {}) {
  const absRoot = await realpath(resolve(String(rootReal)));
  const { txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });
  let entries;
  try {
    entries = await readdir(txnRootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    try {
      const raw = await readFile(join(txnRootDir, dirent.name, 'txn.json'), 'utf8');
      const parsed = JSON.parse(raw);
      if (status && parsed.status !== status) continue;
      items.push(parsed);
    } catch {
      // 忽略损坏或尚未落盘完成的临时目录
    }
  }
  items.sort((a, b) => String(b.completedAt || b.createdAt || '').localeCompare(String(a.completedAt || a.createdAt || '')));
  return items.slice(0, Math.max(1, Number(limit) || 50));
}

export async function readTransactionRecord({
  rootReal,
  runtimeBaseDir = null,
  homeDir = null,
  txnId,
} = {}) {
  if (!txnId) return null;
  const absRoot = await realpath(resolve(String(rootReal)));
  const { txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });
  const safeTxnId = sanitizeIdSegment(txnId, '');
  if (!safeTxnId) return null;
  const txnDir = await assertSafePathWithinBase(txnRootDir, join(txnRootDir, safeTxnId));
  try {
    return JSON.parse(await readFile(join(txnDir, 'txn.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 将无文件改动的事务自动收口为 no_changes（仅更新仓外 txn.json，不改动任何工作区文件）。
 */
export async function markTransactionNoChanges({
  rootReal,
  runtimeBaseDir = null,
  homeDir = null,
  txnId,
} = {}) {
  if (!txnId) return null;
  const absRoot = await realpath(resolve(String(rootReal)));
  const { txnRootDir } = await resolveTxnDirs(absRoot, { runtimeBaseDir, homeDir });
  const safeTxnId = sanitizeIdSegment(txnId, '');
  if (!safeTxnId) return null;
  const txnDir = await assertSafePathWithinBase(txnRootDir, join(txnRootDir, safeTxnId));
  const txnFile = join(txnDir, 'txn.json');
  let txn;
  try {
    txn = JSON.parse(await readFile(txnFile, 'utf8'));
  } catch {
    return null;
  }
  if (Array.isArray(txn.changes) && txn.changes.length > 0) return txn;
  const updated = { ...txn, status: 'no_changes', closedAt: new Date().toISOString() };
  await writeAtomicWithFsync(txnFile, `${JSON.stringify(updated, null, 2)}\n`);
  return updated;
}
