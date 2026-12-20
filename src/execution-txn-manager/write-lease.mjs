// @requirement REQ-STUDIO-020
// @requirement REQ-STUDIO-023
// @design design-studio-orchestrator-architecture
// @spec SPEC-STUDIO-ORCHESTRATOR-PARADIGM-20261204
// @spec SPEC-STUDIO-MODULARIZATION-20261210

/**
 * 底层按仓排他短租约管理器与事务基础纯函数（零 runtime-store 依赖，用于彻底断开模块环路）。
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';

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
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
]);

/**
 * 快照与草稿工作树文件过滤：仅跳过 Python 字节码 .pyc/.pyo，
 * 严格保留 .py/.pyw/.pyd/.so 等源码与二进制文件。
 */
export function isSkippedSnapshotFileName(name) {
  return /\.py[co]$/i.test(String(name || ''));
}

export const DERIVED_PROTECTED_REL_PATHS = new Set([
  'artifacts/traceability-version-lock.json',
  'artifacts/portfolio-allocations.json',
  'artifacts/upstream-bindings.json',
]);

export function toPosixRelPath(relPath) {
  return String(relPath || '').split(sep).join('/').replace(/^\.\//, '');
}

export function sha256Hex(bufferOrText) {
  return createHash('sha256').update(bufferOrText).digest('hex');
}

export function computeRootDigest(absPath) {
  return createHash('sha256').update(String(absPath || ''), 'utf8').digest('hex').slice(0, 16);
}

export function makeTxnError(code, message, statusCode = 500, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

export function sanitizeIdSegment(raw, fallback = 'default') {
  const cleaned = String(raw || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned || fallback;
}

export function canonicalizeRootPath(rootReal) {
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
    const rootKey = explicitRootKey || computeRootDigest(normalizedRoot);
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
      const key = computeRootDigest(normalized);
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
    const rootKey = explicitRootKey || computeRootDigest(canonicalizeRootPath(rootReal));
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
