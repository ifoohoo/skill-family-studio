// @requirement REQ-STUDIO-020
// @design design-studio-orchestrator-architecture
// @spec SPEC-STUDIO-ORCHESTRATOR-PARADIGM-20261204

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  assertSafePathWithinBase,
  computePathDigest,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './runtime-store.mjs';

export const TXN_SCHEMA_VERSION = 1;

export const DEFAULT_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.cache',
  'dist',
  '.runs',
  '.evidence',
  '.skill-family-studio',
  '.artifact-graph',
  '.artifacts',
  '.release-skill',
]);

export const DERIVED_PROTECTED_REL_PATHS = new Set([
  'artifacts/traceability-version-lock.json',
  'artifacts/portfolio-allocations.json',
  'artifacts/upstream-bindings.json',
]);

function toPosixRelPath(relPath) {
  return String(relPath || '').split(sep).join('/').replace(/^\.\//, '');
}

function sha256Hex(bufferOrText) {
  return createHash('sha256').update(bufferOrText).digest('hex');
}

function makeTxnError(code, message, statusCode = 500, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

function sanitizeIdSegment(raw, fallback = 'default') {
  const cleaned = String(raw || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned || fallback;
}

function canonicalizeRootPath(rootReal) {
  const resolved = rootReal ? resolve(String(rootReal)) : process.cwd();
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * 按仓（rootDigest）排他短租约管理器：
 * 1. 同一仓库同一时刻最多 1 个写者持锁（涵盖智能体执行与确定性写）；
 * 2. 不同仓库天然并发互不阻塞；
 * 3. 租约仅覆盖活跃写入执行期，进程或确定性写退出即刻释放，绝不跨越人工确认期。
 */
export function createWriteLeaseManager() {
  const roots = new Map();
  const activeLeaseStore = new AsyncLocalStorage();

  function getBucket(rootKey) {
    let bucket = roots.get(rootKey);
    if (!bucket) {
      bucket = { active: null, queue: [] };
      roots.set(rootKey, bucket);
    }
    return bucket;
  }

  function pump(rootKey) {
    const bucket = roots.get(rootKey);
    if (!bucket || bucket.active || bucket.queue.length === 0) {
      if (bucket && !bucket.active && bucket.queue.length === 0) {
        roots.delete(rootKey);
      }
      return;
    }
    const next = bucket.queue.shift();
    bucket.active = next.holder;
    next.resolve();
  }

  async function withWriteLease(
    {
      rootReal,
      rootKey: explicitRootKey = null,
      owner = 'unknown',
      kind = 'deterministic',
      sessionId = null,
      rejectIfBusy = false,
    } = {},
    fn,
  ) {
    if (typeof fn !== 'function') {
      throw new TypeError('withWriteLease requires an async callback function');
    }
    const normalizedRoot = canonicalizeRootPath(rootReal);
    const rootKey = explicitRootKey || computePathDigest(normalizedRoot);
    const bucket = getBucket(rootKey);

    if (rejectIfBusy && bucket.active) {
      throw makeTxnError(
        'WRITE_LEASE_BUSY',
        `当前仓库已有写入事务正在执行（持有者：${bucket.active.owner}）`,
        409,
        {
          rootKey,
          holder: { ...bucket.active },
          queuedCount: bucket.queue.length,
        },
      );
    }

    // 同一异步调用链内若已持有该仓活跃租约，则安全重入避免自死锁（并发外部调用者仍严格排队）
    const heldLeases = activeLeaseStore.getStore();
    if (!rejectIfBusy && heldLeases instanceof Map) {
      const heldLeaseId = heldLeases.get(rootKey);
      if (heldLeaseId && bucket.active && bucket.active.leaseId === heldLeaseId) {
        return await fn({ ...bucket.active, reentrant: true });
      }
    }

    const holder = {
      leaseId: `lease-${randomUUID().slice(0, 12)}`,
      rootKey,
      owner: String(owner || 'unknown'),
      kind: String(kind || 'deterministic'),
      sessionId: sessionId ? String(sessionId) : null,
      acquiredAt: null,
      enqueuedAt: new Date().toISOString(),
    };

    if (bucket.active || bucket.queue.length > 0) {
      await new Promise((resolveWait) => {
        bucket.queue.push({ holder, resolve: resolveWait });
      });
    } else {
      bucket.active = holder;
    }

    holder.acquiredAt = new Date().toISOString();
    const nextHeld = new Map(heldLeases instanceof Map ? heldLeases : []);
    nextHeld.set(rootKey, holder.leaseId);
    try {
      return await activeLeaseStore.run(nextHeld, () => fn({ ...holder }));
    } finally {
      if (bucket.active && bucket.active.leaseId === holder.leaseId) {
        bucket.active = null;
      }
      pump(rootKey);
    }
  }

  async function withOrderedWriteLeases(rootReals = [], meta = {}, fn) {
    const unique = [];
    const seen = new Set();
    for (const raw of rootReals || []) {
      const normalized = canonicalizeRootPath(raw);
      const key = computePathDigest(normalized);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push({ rootReal: normalized, rootKey: key });
      }
    }
    unique.sort((a, b) => a.rootKey.localeCompare(b.rootKey));
    if (unique.length === 0) {
      return await fn([]);
    }
    const acquired = [];
    const runAt = async (idx) => {
      if (idx >= unique.length) {
        return await fn(acquired);
      }
      const item = unique[idx];
      return await withWriteLease(
        { ...meta, rootReal: item.rootReal, rootKey: item.rootKey },
        async (leaseInfo) => {
          acquired.push(leaseInfo);
          return await runAt(idx + 1);
        },
      );
    };
    return await runAt(0);
  }

  function getLeaseStatus(rootReal, explicitRootKey = null) {
    const rootKey = explicitRootKey || computePathDigest(canonicalizeRootPath(rootReal));
    const bucket = roots.get(rootKey);
    if (!bucket) {
      return { rootKey, busy: false, holder: null, queuedCount: 0, queue: [] };
    }
    return {
      rootKey,
      busy: Boolean(bucket.active),
      holder: bucket.active ? { ...bucket.active } : null,
      queuedCount: bucket.queue.length,
      queue: bucket.queue.map((item) => ({
        leaseId: item.holder.leaseId,
        owner: item.holder.owner,
        kind: item.holder.kind,
        sessionId: item.holder.sessionId,
        enqueuedAt: item.holder.enqueuedAt,
      })),
    };
  }

  return {
    withWriteLease,
    withOrderedWriteLeases,
    getLeaseStatus,
  };
}

export const defaultWriteLeaseManager = createWriteLeaseManager();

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
      if (dirent.isDirectory()) {
        if (skipDirs.has(dirent.name)) continue;
        await walk(fullPath);
        continue;
      }
      if (!dirent.isFile()) continue;
      let st;
      try {
        st = await lstat(fullPath);
      } catch {
        continue;
      }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const relPath = toPosixRelPath(relative(absRoot, fullPath));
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
    const attribution = touchedSet.has(relPath) ? 'agent' : 'unattributed';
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

async function resolveTxnDirs(workspaceRoot, { runtimeBaseDir = null, homeDir = null } = {}) {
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

async function restoreBytesToTarget(rootReal, relPath, bytes) {
  const targetAbs = await assertSafePathWithinBase(rootReal, join(rootReal, relPath));
  await mkdir(dirname(targetAbs), { recursive: true });
  await writeAtomicWithFsync(targetAbs, bytes);
}

async function removeTargetPath(rootReal, relPath) {
  const targetAbs = await assertSafePathWithinBase(rootReal, join(rootReal, relPath));
  await rm(targetAbs, { force: true });
}

/**
 * 在单仓全写者短租约下执行受控写入事务：
 * - 写前全量快照 + 派生文件/类型 C 原制度文件保护基线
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
    sessionId = null,
    turnId = null,
    owner = 'agent',
    kind = 'agent',
    rejectIfBusy = false,
    leaseManager = defaultWriteLeaseManager,
    derivedProtectedPaths = DERIVED_PROTECTED_REL_PATHS,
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

      let execResult = null;
      let execError = null;
      let aborted = false;
      const agentTouchedPaths = new Set();

      try {
        execResult = await execFn({
          txnId,
          rootReal: absRoot,
          worktreeRoot: absExecRoot,
          lease: leaseInfo,
          markTouched: (p) => {
            const norm = toPosixRelPath(p);
            if (norm) agentTouchedPaths.add(norm);
          },
        });
        aborted = Boolean(execResult?.aborted);
        if (Array.isArray(execResult?.agentTouchedPaths)) {
          for (const p of execResult.agentTouchedPaths) {
            const norm = toPosixRelPath(p);
            if (norm) agentTouchedPaths.add(norm);
          }
        }
      } catch (err) {
        execError = err;
        aborted = Boolean(err?.aborted);
        if (Array.isArray(err?.agentTouchedPaths)) {
          for (const p of err.agentTouchedPaths) {
            const norm = toPosixRelPath(p);
            if (norm) agentTouchedPaths.add(norm);
          }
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

      if (restoredDerivedFiles.length > 0 || restoredReadOnlySourceFiles.length > 0) {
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

      const status = execError
        ? (aborted ? 'aborted' : 'blocked')
        : (aborted ? 'aborted' : 'committed');

      const txnRecord = {
        schemaVersion: TXN_SCHEMA_VERSION,
        txnId,
        rootDigest: layout.rootDigest,
        rootReal: absRoot,
        execRoot: absExecRoot,
        ...(draftSliceId ? { draftSliceId: String(draftSliceId) } : {}),
        ...(absDraftOverlay ? { draftOverlayDir: absDraftOverlay } : {}),
        sessionId: sessionId ? String(sessionId) : null,
        turnId: turnId ? String(turnId) : null,
        owner: String(owner || 'agent'),
        kind: String(kind || 'agent'),
        status,
        aborted,
        errorMessage: execError ? String(execError.message || execError) : null,
        createdAt,
        completedAt: new Date().toISOString(),
        preHashes,
        postHashes,
        changes: persistedChanges,
        discardedPaths: [],
        restoredDerivedFiles,
        restoredReadOnlySourceFiles,
        sourceMutationAlert: restoredReadOnlySourceFiles.length > 0,
      };

      await writeAtomicWithFsync(
        join(txnDir, 'txn.json'),
        `${JSON.stringify(txnRecord, null, 2)}\n`,
      );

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
      txn.discardedAt = new Date().toISOString();

      await writeAtomicWithFsync(txnFile, `${JSON.stringify(txn, null, 2)}\n`);

      return {
        ok: true,
        statusCode: 200,
        restoredPaths,
        removedPaths,
        skippedUnattributed,
        txn,
      };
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

async function copyTreeSkippingIgnored(srcRoot, dstRoot, skipDirs = DEFAULT_SKIP_DIRS) {
  await mkdir(dstRoot, { recursive: true });
  let entries;
  try {
    entries = await readdir(srcRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const dirent of entries) {
    if (dirent.isSymbolicLink()) continue;
    if (dirent.isDirectory() && skipDirs.has(dirent.name)) continue;
    const srcAbs = join(srcRoot, dirent.name);
    const dstAbs = join(dstRoot, dirent.name);
    if (dirent.isDirectory()) {
      await copyTreeSkippingIgnored(srcAbs, dstAbs, skipDirs);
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
