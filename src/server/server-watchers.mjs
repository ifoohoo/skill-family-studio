// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-022
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU011
// @feature STU012
// @feature STU013
// @feature STU014
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU024
// @scenario S-015
// @scenario S-016
// @scenario S-017
// @scenario S-019
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// @scenario S-029

/**
 * Studio 服务器实时 SSE 广播与多仓库/运行态文件监听控制器。
 */

import { existsSync, realpathSync, watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { computePathDigest } from '../setup-advisor.mjs';
import { isWatchBlacklistedPath, maskDeepStringsWithSecrets } from './http-security.mjs';

const RUNTIME_WATCH_IGNORED_SEGMENTS = new Set([
  'sessions',
  'txn',
  'txns',
  'staging',
  'review-traces',
  'draft-worktrees',
  'daemons',
  'locks',
  'logs',
  'run-records',
]);

const RUNTIME_WATCH_IGNORED_LEAVES = new Set([
  'studio.log',
  'model-provenance.json',
  'turn-dedup.json',
  'pending-confirm.json',
  'ui-state.json',
  'reviews.json',
  'review-runs.json',
  'cold-review-rounds.json',
]);

/**
 * 判定运行态根目录（rtBaseReal / rtDir）监听事件是否属于高频运行态噪声文件，
 * 根治 IDEA-0114 写日志/会话/事务/去重账本触发缓存全清与 fs-change 无限反馈风暴。
 */
export function isRuntimeWatcherIgnoredPath(rawFilename = '') {
  const norm = String(rawFilename ?? '').replace(/\\/g, '/').trim();
  if (!norm) return true;
  if (isWatchBlacklistedPath(norm)) return true;
  const segs = norm.split('/').filter(Boolean);
  if (segs.some(seg => RUNTIME_WATCH_IGNORED_SEGMENTS.has(seg))) return true;
  const leaf = segs[segs.length - 1] || '';
  if (RUNTIME_WATCH_IGNORED_LEAVES.has(leaf)) return true;
  if (/\.log(?:\.\d+)?$|\.tmp$|\.lock$/i.test(leaf)) return true;
  if (
    leaf.startsWith('studio.log.')
    || leaf.startsWith('model-provenance.json.')
    || leaf.startsWith('turn-dedup.json.')
    || leaf.startsWith('pending-confirm.json.')
    || leaf.startsWith('ui-state.json.')
    || leaf.startsWith('reviews.json.')
    || leaf.startsWith('review-runs.json.')
    || leaf.startsWith('cold-review-rounds.json.')
  ) {
    return true;
  }
  return false;
}

export function createStudioRealtimeController({
  getActiveRootReal,
  getActiveRootDigest,
  getActiveLayout,
  getCachedCatalog,
  getCachedSecretLiterals,
  repoCache,
  lifecycleCache,
}) {
  const sseClients = new Set();
  let globalSseSeq = 0;
  const MAX_GLOBAL_SSE_BUFFER = 200;
  const globalSseBuffer = [];

  const broadcast = (event, payload) => {
    const maskedPayload = maskDeepStringsWithSecrets(payload, getCachedSecretLiterals(), 'intranet_private');
    globalSseSeq += 1;
    const seq = globalSseSeq;
    const enriched = maskedPayload && typeof maskedPayload === 'object' && !Array.isArray(maskedPayload)
      ? { seq, ...maskedPayload }
      : maskedPayload;
    const frame = `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(enriched)}\n\n`;
    globalSseBuffer.push({ seq, frame });
    if (globalSseBuffer.length > MAX_GLOBAL_SSE_BUFFER) {
      globalSseBuffer.splice(0, globalSseBuffer.length - MAX_GLOBAL_SSE_BUFFER);
    }
    for (const c of sseClients) {
      try { c.write(frame); } catch { sseClients.delete(c); }
    }
  };

  const heartbeat = setInterval(() => {
    for (const c of sseClients) {
      try { c.write(': ping\n\n'); } catch { sseClients.delete(c); }
    }
  }, 20000);
  heartbeat.unref?.();

  let serverClosed = false;
  const runtimeWatchers = [];
  let activeWatchSignature = '';
  const runtimeDebounceTimers = new Map();

  const pendingFsInvalidations = new Map();

  const clearAllWatchDebounceTimers = () => {
    for (const timer of runtimeDebounceTimers.values()) {
      clearTimeout(timer);
    }
    runtimeDebounceTimers.clear();
    for (const entry of pendingFsInvalidations.values()) {
      if (entry?.timer) clearTimeout(entry.timer);
    }
    pendingFsInvalidations.clear();
  };

  const scheduleCoalescedFsChange = (matchedRepoId, eventType) => {
    if (serverClosed) return;
    const key = matchedRepoId || '__global__';
    const existing = pendingFsInvalidations.get(key);
    if (existing?.timer) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      pendingFsInvalidations.delete(key);
      if (serverClosed) return;
      if (matchedRepoId) repoCache.delete(matchedRepoId);
      else repoCache.clear();
      lifecycleCache.clear();
      triggerRuntimeBroadcast(matchedRepoId, {
        action: 'fs-change',
        eventType: String(eventType || 'change'),
      });
    }, 180);
    timer.unref?.();
    pendingFsInvalidations.set(key, { timer, eventType });
  };

  const triggerRuntimeBroadcast = (repoId = null, meta = {}) => {
    if (serverClosed) return;
    const key = repoId || '__global__';
    const prev = runtimeDebounceTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      runtimeDebounceTimers.delete(key);
      if (serverClosed) return;
      broadcast('runtime-change', {
        repoId: repoId || null,
        ...meta,
        at: new Date().toISOString(),
      });
    }, 180);
    timer.unref?.();
    runtimeDebounceTimers.set(key, timer);
  };

  const refreshRuntimeWatchers = (catalogOrNull = getCachedCatalog()) => {
    if (serverClosed) {
      while (runtimeWatchers.length > 0) {
        const prev = runtimeWatchers.pop();
        try { prev.close(); } catch {}
      }
      activeWatchSignature = '';
      return;
    }
    const activeRootReal = getActiveRootReal();
    const activeRootDigest = getActiveRootDigest();
    const activeLayout = getActiveLayout();
    const repoRecords = [...(catalogOrNull?.byId?.values() ?? [])]
      .filter(r => r && r.realPath)
      .sort((a, b) => String(b.realPath).length - String(a.realPath).length);
    const digestToRepoId = new Map();
    for (const rec of repoRecords) {
      digestToRepoId.set(computePathDigest(rec.realPath), rec.id);
      try {
        digestToRepoId.set(computePathDigest(realpathSync(rec.realPath)), rec.id);
      } catch {}
    }
    const defaultPrimaryRepoId = catalogOrNull?.primaryRepoId || repoRecords[0]?.id || null;
    if (!digestToRepoId.has(activeRootDigest) || defaultPrimaryRepoId) {
      digestToRepoId.set(activeRootDigest, defaultPrimaryRepoId || digestToRepoId.get(activeRootDigest) || null);
    }

    const resolveSpecificRepoId = (absBase, relFilename, defaultRepoId) => {
      if (!relFilename) return defaultRepoId;
      const absTarget = resolve(absBase, String(relFilename));
      for (const rec of repoRecords) {
        const rr = rec.realPath;
        if (absTarget === rr || absTarget.startsWith(`${rr}/`) || absTarget.startsWith(`${rr}\\`)) {
          return rec.id;
        }
      }
      return defaultRepoId;
    };

    const watchTargets = [];
    const seenWatchTargets = new Set();
    const queueRepoRoot = (absDir, defaultRepoId) => {
      if (!absDir || !existsSync(absDir)) return;
      let resolved;
      try {
        resolved = realpathSync(absDir);
      } catch {
        resolved = resolve(absDir);
      }
      if (seenWatchTargets.has(resolved)) return;
      seenWatchTargets.add(resolved);
      watchTargets.push({
        absDir: resolved,
        recursive: true,
        key: `${resolved}::${defaultRepoId || ''}`,
        resolver: rel => resolveSpecificRepoId(resolved, rel, defaultRepoId),
      });
    };

    for (const rec of repoRecords) {
      queueRepoRoot(rec.realPath, rec.id);
    }
    queueRepoRoot(activeRootReal, catalogOrNull?.primaryRepoId || null);

    if (activeLayout.runtimeBase && existsSync(activeLayout.runtimeBase)) {
      let rtBaseReal = activeLayout.runtimeBase;
      try { rtBaseReal = realpathSync(activeLayout.runtimeBase); } catch {}
      if (!seenWatchTargets.has(rtBaseReal)) {
        seenWatchTargets.add(rtBaseReal);
        watchTargets.push({
          absDir: rtBaseReal,
          recursive: true,
          isRuntimeWatch: true,
          key: `rtBase:${rtBaseReal}::${defaultPrimaryRepoId || ''}::${repoRecords.length}`,
          resolver: rel => {
            const segs = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
            for (const seg of segs) {
              if (digestToRepoId.has(seg)) return digestToRepoId.get(seg);
            }
            return defaultPrimaryRepoId;
          },
        });
      }
    } else if (activeLayout.runtimeDir && existsSync(activeLayout.runtimeDir)) {
      watchTargets.push({
        absDir: activeLayout.runtimeDir,
        recursive: true,
        isRuntimeWatch: true,
        key: `rtDir:${activeLayout.runtimeDir}`,
        resolver: () => catalogOrNull?.primaryRepoId ?? null,
      });
    }

    for (const legacyDir of [
      join(activeRootReal, '.artifacts/runtime-monitor'),
      join(activeRootReal, 'artifacts/runtime-monitor'),
    ]) {
      if (existsSync(legacyDir)) {
        watchTargets.push({
          absDir: legacyDir,
          recursive: true,
          key: `legacy:${legacyDir}`,
          resolver: () => catalogOrNull?.primaryRepoId ?? null,
        });
      }
    }

    const nextWatchSignature = watchTargets.map(w => w.key).sort().join('\n');
    if (nextWatchSignature === activeWatchSignature && runtimeWatchers.length > 0) {
      return;
    }

    while (runtimeWatchers.length > 0) {
      const prev = runtimeWatchers.pop();
      try { prev.close(); } catch {}
    }
    activeWatchSignature = nextWatchSignature;

    const addWatchDir = (absDir, { recursive = true, resolver = null, isRuntimeWatch = false } = {}) => {
      if (serverClosed || !absDir || !existsSync(absDir)) return;
      const onFsEvent = (eventType, filename) => {
        if (serverClosed) return;
        const relStr = filename ? String(filename) : '';
        if (isRuntimeWatch) {
          if (isRuntimeWatcherIgnoredPath(relStr)) return;
        } else if (isWatchBlacklistedPath(relStr)) {
          return;
        }
        const matchedRepoId = typeof resolver === 'function' ? resolver(relStr) : null;
        scheduleCoalescedFsChange(matchedRepoId, eventType);
      };
      try {
        const w = watch(absDir, { recursive }, onFsEvent);
        w.on?.('error', () => {});
        w.unref?.();
        if (serverClosed) {
          try { w.close(); } catch {}
          return;
        }
        runtimeWatchers.push(w);
      } catch {
        if (recursive && !serverClosed) {
          try {
            const w = watch(absDir, onFsEvent);
            w.on?.('error', () => {});
            w.unref?.();
            if (serverClosed) {
              try { w.close(); } catch {}
              return;
            }
            runtimeWatchers.push(w);
          } catch {}
        }
      }
    };

    for (const target of watchTargets) {
      addWatchDir(target.absDir, {
        recursive: target.recursive,
        resolver: target.resolver,
        isRuntimeWatch: Boolean(target.isRuntimeWatch),
      });
    }
  };

  const closeRealtime = () => {
    serverClosed = true;
    clearInterval(heartbeat);
    clearAllWatchDebounceTimers();
    while (runtimeWatchers.length > 0) {
      const w = runtimeWatchers.pop();
      try { w.close(); } catch {}
    }
    for (const c of sseClients) { try { c.end(); } catch {} }
    sseClients.clear();
  };

  return {
    sseClients,
    globalSseBuffer,
    broadcast,
    refreshRuntimeWatchers,
    closeRealtime,
    get globalSseSeq() { return globalSseSeq; },
    set globalSseSeq(v) { globalSseSeq = v; },
  };
}
