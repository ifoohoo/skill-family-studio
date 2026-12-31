// @requirement REQ-STUDIO-037
// @spec SPEC-STUDIO-WORKFLOW-AND-PERF-20261224

/**
 * 只读展示接口短缓存：仅可服务 /api/studio/state、/api/studio/repo、/api/studio/requirements 等只读展示路由。
 * 写门禁、审阅门禁、发布门禁与全部 POST 路由严禁直接或间接引用本模块。
 */

import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';

export const READ_ONLY_SHORT_CACHE_MAX_TTL_MS = 5000;
export const READ_ONLY_SHORT_CACHE_DEFAULT_TTL_MS = 5000;
export const READ_ONLY_SHORT_CACHE_TTL_MS = READ_ONLY_SHORT_CACHE_DEFAULT_TTL_MS;

/**
 * 创建一台 Studio 服务器实例独立的只读短缓存（各自持有 cache 与 generation），
 * 防止同进程多实例（如只读实例与可写实例）之间互相命中旧缓存或泄漏 writable 状态。
 */
export function createReadOnlyShortCache() {
  let generation = 0;
  const cache = new Map();

  const pruneExpiredEntries = () => {
    const now = Date.now();
    for (const [key, entry] of cache.entries()) {
      if (!entry || now - entry.at > READ_ONLY_SHORT_CACHE_MAX_TTL_MS * 2) cache.delete(key);
    }
    if (cache.size > 128) {
      const keys = [...cache.keys()];
      for (const key of keys.slice(0, keys.length - 128)) cache.delete(key);
    }
  };

  const withCache = async (options = {}, loader = null) => {
    const {
      route = '',
      repoId = '',
      module = '',
      track = '',
      sliceId = '',
      repoReal = '',
      homeDir = null,
      runtimeBaseDir = null,
      reviewsPath = null,
      writable = false,
      refresh = false,
      ttlMs = READ_ONLY_SHORT_CACHE_DEFAULT_TTL_MS,
      onCacheStatus = null,
    } = options || {};
    const notify = status => {
      try {
        if (typeof onCacheStatus === 'function') onCacheStatus(status);
      } catch {}
    };
    if (typeof loader !== 'function') throw new Error('withReadOnlyShortCache requires a loader function');
    const startGen = generation;
    if (!repoReal) {
      notify(refresh ? 'refresh' : 'bypass');
      return await loader(startGen);
    }
    const ttl = resolveReadOnlyCacheTtlMs(ttlMs);
    const stamp = await collectReadOnlyCacheStamp({ repoReal, homeDir, runtimeBaseDir, reviewsPath });
    const key = buildReadOnlyCacheKey({ route, repoId, module, track, sliceId, writable, stamp });
    const now = Date.now();
    if (!refresh) {
      const hit = cache.get(key);
      if (hit && hit.generation === generation && (now - hit.at) < ttl) {
        notify('hit');
        return hit.payload;
      }
    }
    const payload = await loader(startGen);
    if (generation === startGen) {
      cache.set(key, { at: Date.now(), generation, payload });
      pruneExpiredEntries();
      notify(refresh ? 'refresh' : 'miss');
    } else {
      notify('discard');
    }
    return payload;
  };

  return {
    getGeneration: () => generation,
    bumpGeneration: () => {
      generation += 1;
      cache.clear();
      return generation;
    },
    invalidate: () => {
      cache.clear();
    },
    resetForTests: () => {
      cache.clear();
      generation = 0;
    },
    withCache,
  };
}

const defaultReadOnlyShortCache = createReadOnlyShortCache();

export function getReadOnlyCacheGeneration() {
  return defaultReadOnlyShortCache.getGeneration();
}

export function bumpReadOnlyCacheGeneration() {
  return defaultReadOnlyShortCache.bumpGeneration();
}

export function invalidateReadOnlyShortCache() {
  defaultReadOnlyShortCache.invalidate();
}

export function resetReadOnlyShortCacheForTests() {
  defaultReadOnlyShortCache.resetForTests();
}

export function getReadOnlyShortCacheForContext(ctx) {
  if (!ctx) return defaultReadOnlyShortCache;
  if (!ctx.readOnlyShortCache || typeof ctx.readOnlyShortCache.withCache !== 'function') {
    ctx.readOnlyShortCache = createReadOnlyShortCache();
  }
  return ctx.readOnlyShortCache;
}

export function resolveReadOnlyCacheTtlMs(rawTtlMs) {
  const num = Number(rawTtlMs);
  if (!Number.isFinite(num) || num <= 0) return READ_ONLY_SHORT_CACHE_DEFAULT_TTL_MS;
  return Math.min(Math.floor(num), READ_ONLY_SHORT_CACHE_MAX_TTL_MS);
}

async function resolveGitDir(repoReal) {
  if (!repoReal) return null;
  const dotGit = join(repoReal, '.git');
  const st = await lstat(dotGit).catch(() => null);
  if (!st) return null;
  if (st.isSymbolicLink()) return null;
  if (st.isDirectory()) return dotGit;
  if (st.isFile()) {
    try {
      const text = await readFile(dotGit, 'utf8');
      const match = /^gitdir:\s*(.+)$/m.exec(text);
      if (!match) return null;
      const raw = match[1].trim();
      return raw ? (raw.startsWith('/') ? raw : resolve(dirname(dotGit), raw)) : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function resolveHeadShaFromGitDir(gitDir) {
  if (!gitDir) return null;
  const headPath = join(gitDir, 'HEAD');
  const headText = await readFile(headPath, 'utf8').catch(() => null);
  if (!headText) return null;
  const trimmed = String(headText).trim();
  if (!trimmed) return null;
  if (/^[0-9a-f]{40,64}$/i.test(trimmed)) return trimmed.toLowerCase();
  const refMatch = /^ref:\s*(\S+)$/.exec(trimmed);
  if (!refMatch) return null;
  const refName = refMatch[1];
  const refPath = join(gitDir, ...refName.split('/'));
  const loose = await readFile(refPath, 'utf8').catch(() => null);
  if (loose && loose.trim()) {
    const sha = loose.trim().split(/\s+/)[0] || '';
    if (sha) return sha.toLowerCase();
  }
  const packed = await readFile(join(gitDir, 'packed-refs'), 'utf8').catch(() => null);
  if (packed) {
    for (const line of packed.split('\n')) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 2 && parts[1] === refName) return parts[0].toLowerCase();
    }
  }
  return `ref:${refName}`;
}

export async function resolveRepoHeadSha(repoReal) {
  try {
    const gitDir = await resolveGitDir(repoReal);
    return await resolveHeadShaFromGitDir(gitDir);
  } catch {
    return null;
  }
}

export async function collectArtifactsTreeStamp(dirAbs) {
  let dirMax = 0, fileMax = 0, count = 0, bytes = 0;
  const rootSt = await lstat(dirAbs).catch(() => null);
  if (!rootSt || rootSt.isSymbolicLink()) return { maxFileMtime: 0, treeStamp: '0:0:0:0' };
  if (rootSt.isFile()) {
    const mt = Number(rootSt.mtimeMs) || 0;
    return { maxFileMtime: mt, treeStamp: `0:${Math.trunc(mt)}:1:${Number(rootSt.size) || 0}` };
  }
  if (!rootSt.isDirectory()) return { maxFileMtime: 0, treeStamp: '0:0:0:0' };
  dirMax = Math.trunc(Number(rootSt.mtimeMs) || 0);
  const walk = async curDir => {
    const entries = await readdir(curDir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = join(curDir, ent.name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      const mt = Number(st.mtimeMs) || 0;
      const mtTrunc = Math.trunc(mt);
      if (st.isDirectory()) {
        if (mtTrunc > dirMax) dirMax = mtTrunc;
        await walk(full);
      } else if (st.isFile()) {
        count += 1;
        bytes += Number(st.size) || 0;
        if (mt > fileMax) fileMax = mt;
      }
    }
  };
  await walk(dirAbs);
  return {
    maxFileMtime: fileMax,
    treeStamp: `${dirMax}:${Math.trunc(fileMax)}:${count}:${bytes}`,
  };
}

async function maxTreeMtime(dirAbs) {
  let max = 0;
  const rootSt = await lstat(dirAbs).catch(() => null);
  if (!rootSt || rootSt.isSymbolicLink()) return max;
  max = Number(rootSt.mtimeMs) || 0;
  if (!rootSt.isDirectory()) return max;
  const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = join(dirAbs, ent.name);
    const st = await lstat(full).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      const childMax = await maxTreeMtime(full);
      if (childMax > max) max = childMax;
    } else if (st.isFile()) {
      const mt = Number(st.mtimeMs) || 0;
      if (mt > max) max = mt;
    }
  }
  return max;
}

async function fileMtimeMs(filePath) {
  if (!filePath) return 0;
  const st = await lstat(filePath).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isFile()) return 0;
  return Number(st.mtimeMs) || 0;
}

export async function collectReadOnlyCacheStamp({
  repoReal = '',
  homeDir = null,
  runtimeBaseDir = null,
  reviewsPath = null,
} = {}) {
  const repoAbs = repoReal ? resolve(String(repoReal)) : '';
  const headSha = repoAbs ? await resolveRepoHeadSha(repoAbs) : null;
  const artInfo = repoAbs
    ? await collectArtifactsTreeStamp(join(repoAbs, 'artifacts'))
    : { maxFileMtime: 0, treeStamp: '0:0:0:0' };
  const cfgSt = repoAbs ? await lstat(join(repoAbs, 'artifact-graph.config.yaml')).catch(() => null) : null;
  const configStamp = cfgSt && !cfgSt.isSymbolicLink() && cfgSt.isFile()
    ? `${Math.trunc(Number(cfgSt.mtimeMs) || 0)}:${Number(cfgSt.size) || 0}`
    : 'none';
  const artifactsMaxMtime = artInfo.maxFileMtime;
  const artifactsTreeStamp = artInfo.treeStamp;
  const layout = repoAbs
    ? await resolveStudioRuntimeLayout({ workspaceRoot: repoAbs, homeDir, runtimeBaseDir }).catch(() => null)
    : null;
  const reviewsFileAbs = reviewsPath ? resolve(String(reviewsPath)) : (layout?.reviewsFile || null);
  const reviewsUpdatedAt = await fileMtimeMs(reviewsFileAbs);
  const pendingConfirmUpdatedAt = await fileMtimeMs(layout?.pendingConfirmFile || null);
  const txnsMaxMtime = layout?.txnDir ? await maxTreeMtime(layout.txnDir) : 0;
  const reviewsAndTxnsMaxMtime = Math.max(reviewsUpdatedAt, pendingConfirmUpdatedAt, txnsMaxMtime);
  return {
    headSha,
    configStamp,
    artifactsMaxMtime,
    artifactsTreeStamp,
    reviewsUpdatedAt,
    pendingConfirmUpdatedAt,
    txnsMaxMtime,
    reviewsAndTxnsMaxMtime,
  };
}

export function buildReadOnlyCacheKey({
  route = '',
  repoId = '',
  module = '',
  track = '',
  sliceId = '',
  writable = false,
  stamp = {},
} = {}) {
  return JSON.stringify({
    route: String(route || ''),
    repoId: String(repoId || ''),
    module: String(module || ''),
    track: String(track || ''),
    sliceId: String(sliceId || ''),
    writable: Boolean(writable),
    headSha: stamp.headSha ?? null,
    configStamp: stamp.configStamp ?? 'none',
    artifactsMaxMtime: Number(stamp.artifactsMaxMtime) || 0,
    artifactsTreeStamp: stamp.artifactsTreeStamp ?? null,
    reviewsUpdatedAt: Number(stamp.reviewsUpdatedAt) || 0,
    pendingConfirmUpdatedAt: Number(stamp.pendingConfirmUpdatedAt) || 0,
    txnsMaxMtime: Number(stamp.txnsMaxMtime) || 0,
  });
}

export async function withReadOnlyShortCache(options = {}, loader = null) {
  const instance = options?.cacheInstance || defaultReadOnlyShortCache;
  return instance.withCache(options, loader);
}
