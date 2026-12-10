// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// L3 锚点与会话主索引管理（持久化于 task-bindings.json 的 anchorPrimaryIndex）。

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertSafePathWithinBase,
  enqueueForRoot,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { makeBindingError } from './constants-and-metrics.mjs';
import { readTaskBindingsStore, writeTaskBindingsStore } from './store-and-scoring.mjs';

function normalizeAnchorUid(rawUid) {
  const s = String(rawUid ?? '').trim();
  if (!s || s.includes('\0')) return '';
  return s.slice(0, 260);
}

function normalizeAnchorIndexEntry(uid, raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sessionIds = [...new Set((Array.isArray(src.sessionIds) ? src.sessionIds : []).map(x => String(x || '').trim()).filter(Boolean))];
  const primarySessionId = typeof src.primarySessionId === 'string' && src.primarySessionId.trim()
    ? src.primarySessionId.trim()
    : (sessionIds[0] || null);
  if (primarySessionId && !sessionIds.includes(primarySessionId)) {
    sessionIds.unshift(primarySessionId);
  }
  const aliases = [...new Set((Array.isArray(src.aliases) ? src.aliases : []).map(x => String(x || '').trim()).filter(x => x && x !== uid))];
  const mergeLineage = Array.isArray(src.mergeLineage) ? src.mergeLineage.slice(-40) : [];
  return {
    anchorUid: uid,
    primarySessionId,
    sessionIds,
    aliases,
    ...(mergeLineage.length > 0 ? { mergeLineage } : {}),
    updatedAt: src.updatedAt || null,
  };
}

/**
 * 解析工作区锚点会话索引（支持按合并前的旧 UID 别名反查规范条目）。
 */
export async function resolveAnchorSessionIndex({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  anchorUid = null,
} = {}) {
  const { layout, storePath, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
  const rawMap = store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' && !Array.isArray(store.anchorPrimaryIndex)
    ? store.anchorPrimaryIndex
    : {};
  const normalizedIndex = {};
  for (const [uid, entry] of Object.entries(rawMap)) {
    const cleanUid = normalizeAnchorUid(uid);
    if (!cleanUid) continue;
    normalizedIndex[cleanUid] = normalizeAnchorIndexEntry(cleanUid, entry);
  }

  const queryUid = normalizeAnchorUid(anchorUid);
  let matchedEntry = null;
  let canonicalAnchorUid = queryUid || null;
  if (queryUid) {
    if (normalizedIndex[queryUid]) {
      matchedEntry = normalizedIndex[queryUid];
      canonicalAnchorUid = queryUid;
    } else {
      for (const [uid, entry] of Object.entries(normalizedIndex)) {
        if (Array.isArray(entry.aliases) && entry.aliases.includes(queryUid)) {
          matchedEntry = entry;
          canonicalAnchorUid = uid;
          break;
        }
      }
    }
  }

  return {
    ok: true,
    layout,
    storePath,
    index: normalizedIndex,
    anchorPrimaryIndex: normalizedIndex,
    canonicalAnchorUid,
    entry: matchedEntry,
  };
}

/**
 * 将 Studio Session 登记到锚点索引（首个会话自动成为 primarySessionId，后续追加至 sessionIds[]）。
 */
export async function registerAnchorSession({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  anchorUid,
  sessionId,
  setPrimary = false,
} = {}) {
  const cleanUid = normalizeAnchorUid(anchorUid);
  const cleanSid = String(sessionId ?? '').trim();
  if (!cleanUid || !cleanSid) {
    throw makeBindingError('INVALID_ANCHOR_SESSION', 'registerAnchorSession 需要有效的 anchorUid 与 sessionId。', 400);
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const resolved = await resolveAnchorSessionIndex({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir, anchorUid: cleanUid });
    const targetUid = resolved.canonicalAnchorUid || cleanUid;
    const { storePath, store } = await readTaskBindingsStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const prevMap = store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' && !Array.isArray(store.anchorPrimaryIndex)
      ? { ...store.anchorPrimaryIndex }
      : {};
    const cur = normalizeAnchorIndexEntry(targetUid, prevMap[targetUid]);
    if (!cur.sessionIds.includes(cleanSid)) {
      cur.sessionIds.push(cleanSid);
    }
    if (!cur.primarySessionId || setPrimary) {
      cur.primarySessionId = cleanSid;
    }
    cur.updatedAt = new Date().toISOString();
    prevMap[targetUid] = cur;
    store.anchorPrimaryIndex = prevMap;
    await writeTaskBindingsStore({ layout, storePath, store });
    return {
      ok: true,
      anchorUid: targetUid,
      entry: cur,
      anchorPrimaryIndex: prevMap,
    };
  }, { rootReal: layout.rootReal, owner: 'anchor-index:register' });
}

/**
 * 需求晋升或合并（mergedInto）时，将 fromUid 下的会话索引重锚到 toUid 并完整保留别名与谱系，
 * 同时同步更新已持久化会话文件中的 anchor.uid 与 anchorHistory。
 */
export async function reanchorOnMerge({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  fromUid,
  toUid,
  updateSessions = true,
} = {}) {
  const cleanFrom = normalizeAnchorUid(fromUid);
  const cleanTo = normalizeAnchorUid(toUid);
  if (!cleanFrom || !cleanTo || cleanFrom === cleanTo) {
    throw makeBindingError('INVALID_REANCHOR_ARGS', 'reanchorOnMerge 需要不同的有效 fromUid 与 toUid。', 400);
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const { storePath, store } = await readTaskBindingsStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const map = store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' && !Array.isArray(store.anchorPrimaryIndex)
      ? { ...store.anchorPrimaryIndex }
      : {};
    const fromEntry = map[cleanFrom] ? normalizeAnchorIndexEntry(cleanFrom, map[cleanFrom]) : null;
    const toEntry = map[cleanTo]
      ? normalizeAnchorIndexEntry(cleanTo, map[cleanTo])
      : normalizeAnchorIndexEntry(cleanTo, null);

    const mergedSessionIds = [...new Set([
      ...toEntry.sessionIds,
      ...(fromEntry?.sessionIds || []),
    ])];
    const mergedAliases = [...new Set([
      ...toEntry.aliases,
      cleanFrom,
      ...(fromEntry?.aliases || []),
    ])].filter(a => a && a !== cleanTo);
    const nowIso = new Date().toISOString();
    const mergedLineage = [
      ...(Array.isArray(toEntry.mergeLineage) ? toEntry.mergeLineage : []),
      ...(Array.isArray(fromEntry?.mergeLineage) ? fromEntry.mergeLineage : []),
      { fromUid: cleanFrom, toUid: cleanTo, mergedAt: nowIso },
    ];
    const nextTo = {
      anchorUid: cleanTo,
      primarySessionId: toEntry.primarySessionId || fromEntry?.primarySessionId || mergedSessionIds[0] || null,
      sessionIds: mergedSessionIds,
      aliases: mergedAliases,
      mergeLineage: mergedLineage.slice(-40),
      updatedAt: nowIso,
    };
    map[cleanTo] = nextTo;
    delete map[cleanFrom];
    store.anchorPrimaryIndex = map;
    await writeTaskBindingsStore({ layout, storePath, store });

    const updatedSessionIds = [];
    if (updateSessions && mergedSessionIds.length > 0) {
      for (const sid of mergedSessionIds) {
        try {
          const sessFile = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.sessionsDir, `${sid}.json`));
          const st = await lstat(sessFile).catch(() => null);
          if (!st || !st.isFile() || st.isSymbolicLink()) continue;
          const doc = JSON.parse(await readFile(sessFile, 'utf8'));
          if (doc && typeof doc === 'object' && doc.anchor && doc.anchor.uid === cleanFrom) {
            const history = Array.isArray(doc.anchorHistory) ? [...doc.anchorHistory] : [];
            history.push({ fromUid: cleanFrom, toUid: cleanTo, mergedAt: nowIso });
            doc.anchor = { ...doc.anchor, uid: cleanTo };
            doc.anchorHistory = history;
            doc.updatedAt = nowIso;
            await writeAtomicWithFsync(sessFile, `${JSON.stringify(doc, null, 2)}\n`, {
              baseDir: layout.safeBaseBoundary,
            });
            updatedSessionIds.push(sid);
          }
        } catch {}
      }
    }

    return {
      ok: true,
      fromUid: cleanFrom,
      toUid: cleanTo,
      movedSessionIds: fromEntry?.sessionIds || [],
      updatedSessionIds,
      entry: nextTo,
      anchorPrimaryIndex: map,
    };
  }, { rootReal: layout.rootReal, owner: 'anchor-index:reanchor' });
}
