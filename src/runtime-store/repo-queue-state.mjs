// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 队列状态短时互斥与 run-queue.json 原子持久化（不等待执行互斥）。

import { randomBytes } from 'node:crypto';
import { writeAtomicWithFsync } from './core.mjs';
import {
  DEFAULT_QUEUE_MUTEX_TIMEOUT_MS,
  QUEUE_STATE_SCHEMA_VERSION,
  atomicUnlinkIfMatches,
  createExclusiveLockFile,
  getCurrentProcessStartedAt,
  lockHolderAlive,
  readJsonFileRaw,
  resolveRepoRunLockPaths,
  sleep,
} from './repo-lock-primitives.mjs';

const inProcessQueueChains = new Map();

async function acquireQueueStateMutexFile(paths, { timeoutMs = DEFAULT_QUEUE_MUTEX_TIMEOUT_MS, pidAliveImpl = null } = {}) {
  const payload = {
    schemaVersion: QUEUE_STATE_SCHEMA_VERSION,
    pid: process.pid,
    processStartedAt: getCurrentProcessStartedAt(),
    acquiredAt: new Date().toISOString(),
    lockToken: randomBytes(8).toString('hex'),
  };
  const deadline = Date.now() + Math.max(50, Number(timeoutMs) || DEFAULT_QUEUE_MUTEX_TIMEOUT_MS);
  while (true) {
    if (await createExclusiveLockFile(paths.queueStateMutexFile, payload)) {
      return payload;
    }
    const current = await readJsonFileRaw(paths.queueStateMutexFile);
    if (!current.exists) continue;
    if (current.parsed && !lockHolderAlive(current.parsed, { pidAliveImpl })) {
      if (await createExclusiveLockFile(paths.queueStateMutexReclaimFile, { pid: process.pid })) {
        try {
          const latest = await readJsonFileRaw(paths.queueStateMutexFile);
          if (latest.exists && latest.parsed && !lockHolderAlive(latest.parsed, { pidAliveImpl })) {
            if (latest.parsed.lockToken === current.parsed.lockToken) {
              await unlink(paths.queueStateMutexFile).catch(() => {});
            }
          }
        } finally {
          await unlink(paths.queueStateMutexReclaimFile).catch(() => {});
        }
      }
      continue;
    }
    if (Date.now() >= deadline) {
      throw Object.assign(new Error('队列状态互斥获取超时'), { code: 'QUEUE_STATE_MUTEX_TIMEOUT', statusCode: 503 });
    }
    await sleep(10);
  }
}

async function releaseQueueStateMutexFile(paths, payload) {
  if (!payload?.lockToken) return false;
  const res = await atomicUnlinkIfMatches(
    paths.queueStateMutexFile,
    (holder) => holder.lockToken === payload.lockToken,
  );
  return Boolean(res.removed);
}

export async function withQueueStateMutex(runtimeDirOrPaths, fn, opts = {}) {
  const paths = runtimeDirOrPaths && runtimeDirOrPaths.queueStateMutexFile
    ? runtimeDirOrPaths
    : await resolveRepoRunLockPaths({ runtimeDir: runtimeDirOrPaths });
  const chainKey = paths.runtimeDir;
  const prev = inProcessQueueChains.get(chainKey) || Promise.resolve();
  let releaseChain;
  const gate = new Promise((r) => { releaseChain = r; });
  const nextChain = prev.then(() => gate, () => gate);
  inProcessQueueChains.set(chainKey, nextChain);
  await prev;
  let holder = null;
  try {
    holder = await acquireQueueStateMutexFile(paths, opts);
    return await fn(paths);
  } finally {
    if (holder) await releaseQueueStateMutexFile(paths, holder).catch(() => {});
    releaseChain();
    if (inProcessQueueChains.get(chainKey) === nextChain) inProcessQueueChains.delete(chainKey);
  }
}

export async function readQueueState(paths, { repoId = null, repoRealpath = null } = {}) {
  const current = await readJsonFileRaw(paths.queueStateFile);
  if (!current.exists) {
    return { schemaVersion: QUEUE_STATE_SCHEMA_VERSION, repoId, repoRealpath, queue: [], updatedAt: null };
  }
  if (!current.parsed || typeof current.parsed !== 'object' || !Array.isArray(current.parsed.queue)) {
    // 队列状态损坏：备份后以空队列继续，队列恢复以持久化 run-records 为兜底
    const backup = `${paths.queueStateFile}.corrupt.${Date.now()}.bak`;
    if (current.raw !== null) {
      await rename(paths.queueStateFile, backup).catch(() => {});
    }
    return { schemaVersion: QUEUE_STATE_SCHEMA_VERSION, repoId, repoRealpath, queue: [], updatedAt: null };
  }
  const queue = current.parsed.queue.filter((id) => typeof id === 'string' && id.trim().length > 0);
  return {
    schemaVersion: QUEUE_STATE_SCHEMA_VERSION,
    repoId: current.parsed.repoId || repoId,
    repoRealpath: current.parsed.repoRealpath || repoRealpath,
    queue,
    updatedAt: current.parsed.updatedAt || null,
  };
}

export async function writeQueueState(paths, state) {
  const payload = {
    schemaVersion: QUEUE_STATE_SCHEMA_VERSION,
    repoId: state.repoId || null,
    repoRealpath: state.repoRealpath || null,
    queue: Array.isArray(state.queue) ? state.queue : [],
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(paths.queueStateFile, `${JSON.stringify(payload, null, 2)}\n`, {
    baseDir: paths.runtimeDir,
    mode: 0o600,
  });
  return payload;
}

export async function readQueueStateForRepo(opts = {}) {
  const paths = await resolveRepoRunLockPaths(opts);
  return await readQueueState(paths, opts);
}

