// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

/**
 * 会话注册中心底层存储、锁链、LRU 宿主连接池管理与无损分叉逻辑。
 */

import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { assertSafePathWithinBase } from '../app-installer.mjs';
import {
  ensureStudioRuntimeDirs,
  migrateLegacySessionClarifyDraftOnce,
  readPendingConfirmStore,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { registerAnchorSession, resolveAnchorSessionIndex } from '../task-session-binding/anchor-index.mjs';
import { getHostCapability, sanitizeSegment } from './environment.mjs';
import { maskStructuredDeep, resolveSecurityContext } from './sandbox.mjs';
import {
  VALID_SESSION_ROLES,
  buildExploreCheckpointPrefix,
  normalizeExploreHostId,
  normalizeExploreSessionRecord,
  normalizeSessionAnchor,
  scrubStreamSecretAndPaths,
} from './session-helpers.mjs';

export function normalizeColdReviewMetaForStore(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const snaps = Array.isArray(raw.targetSnapshots) ? raw.targetSnapshots : [];
  const normalizedSnaps = snaps.map(s => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
    const relPath = typeof s.relPath === 'string'
      ? s.relPath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
      : '';
    const sha256 = typeof s.sha256 === 'string' ? s.sha256.trim().toLowerCase() : '';
    if (!relPath || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    const numBytes = Number(s.bytes);
    return { relPath, sha256, bytes: Number.isInteger(numBytes) && numBytes >= 0 ? numBytes : 0 };
  }).filter(Boolean);
  if (normalizedSnaps.length === 0) return null;
  const reviewMode = raw.reviewMode === 'verify_only' ? 'verify_only' : 'full_cold_read';
  return {
    targetSnapshots: normalizedSnaps,
    reviewMode,
    ...(typeof raw.frozenAt === 'string' && raw.frozenAt.trim() ? { frozenAt: raw.frozenAt.trim() } : {}),
  };
}

export function withSessionLock(chainMap, sessionKey, fn) {
  const key = String(sessionKey || 'default');
  const prev = chainMap.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.finally(() => {
    if (chainMap.get(key) === tail) {
      chainMap.delete(key);
    }
  });
  chainMap.set(key, tail);
  return next;
}

export function getSessionFilePath(layout, safeSessionId) {
  return join(layout.sessionsDir, `${safeSessionId}.json`);
}

export function scrubTextWithWorktree(text, layoutRootReal, run) {
  let out = scrubStreamSecretAndPaths(text, layoutRootReal, run.extraSecrets, run.endpointTier);
  if (run.effectiveWorktreeRoot && run.effectiveWorktreeRoot !== layoutRootReal) {
    out = scrubStreamSecretAndPaths(out, run.effectiveWorktreeRoot, run.extraSecrets, run.endpointTier);
  }
  return out;
}

export async function loadSessionFromDisk(
  layout,
  safeSessionId,
  defaultHostId = 'claude-code',
  { homeDir = null, runtimeBaseDir = null } = {},
) {
  const filePath = getSessionFilePath(layout, safeSessionId);
  await assertSafePathWithinBase(layout.safeBaseBoundary, filePath);
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink()) {
      throw Object.assign(
        new Error(`会话文件为符号链接，已拒绝读取：${safeSessionId}`),
        { statusCode: 400, code: 'SYMLINK_FORBIDDEN' },
      );
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    const rawLegacyClarify = (
      parsed?.clarifyTreeDraft
      && typeof parsed.clarifyTreeDraft === 'object'
      && !Array.isArray(parsed.clarifyTreeDraft)
    )
      ? parsed.clarifyTreeDraft
      : null;
    const normalized = normalizeExploreSessionRecord(parsed, {
      safeSessionId,
      rootDigest: layout.rootDigest,
      defaultHostId,
      storageRoot: layout.rootReal,
      stripClarifyDraft: true,
    });
    const preservedColdReviewMeta = normalizeColdReviewMetaForStore(parsed?.coldReviewMeta);
    if (preservedColdReviewMeta) {
      normalized.coldReviewMeta = preservedColdReviewMeta;
    }
    if (rawLegacyClarify) {
      await migrateLegacySessionClarifyDraftOnce({
        workspaceRoot: layout.rootReal,
        homeDir,
        runtimeBaseDir,
        sessionId: safeSessionId,
        legacyDraft: rawLegacyClarify,
      }).catch(() => {});
      await writeAtomicWithFsync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      }).catch(() => {});
    }
    return {
      exists: true,
      migratedClarify: Boolean(rawLegacyClarify),
      session: normalized,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        exists: false,
        migratedClarify: false,
        session: normalizeExploreSessionRecord(null, {
          safeSessionId,
          rootDigest: layout.rootDigest,
          defaultHostId,
          storageRoot: layout.rootReal,
        }),
      };
    }
    throw err;
  }
}

export async function saveSessionToDisk(layout, sessionDoc) {
  const filePath = getSessionFilePath(layout, sessionDoc.sessionId);
  await ensureStudioRuntimeDirs(layout);
  const updatedDoc = {
    ...sessionDoc,
    schemaVersion: 2,
    clarifyTreeDraft: null,
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(filePath, `${JSON.stringify(updatedDoc, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return updatedDoc;
}

export async function evictHostPoolEntry(hostPool, poolKey) {
  const entry = hostPool.get(poolKey);
  if (!entry) return;
  hostPool.delete(poolKey);
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  if (entry.hostSession && typeof entry.hostSession.close === 'function') {
    await entry.hostSession.close().catch(() => {});
  }
}

export function touchHostPoolEntry(hostPool, poolKey, entry, idleTimeoutMs) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.lastUsedAt = Date.now();
  entry.idleTimer = setTimeout(() => {
    evictHostPoolEntry(hostPool, poolKey).catch(() => {});
  }, idleTimeoutMs);
  entry.idleTimer.unref?.();
  hostPool.delete(poolKey);
  hostPool.set(poolKey, entry);
}

export async function enforcePoolLimitForRoot(hostPool, rootDigest, maxActivePerRoot) {
  const matchingKeys = [];
  for (const [key, entry] of hostPool.entries()) {
    if (entry.rootDigest === rootDigest) matchingKeys.push(key);
  }
  while (matchingKeys.length >= maxActivePerRoot) {
    const oldestKey = matchingKeys.shift();
    if (oldestKey) await evictHostPoolEntry(hostPool, oldestKey);
  }
}

export function pruneOldRuns(runs, maxRunsRetained) {
  if (runs.size < maxRunsRetained) return;
  for (const [rid, run] of runs.entries()) {
    if (run.status !== 'running' && run.subscribers.size === 0) {
      runs.delete(rid);
      if (runs.size < maxRunsRetained) break;
    }
  }
}

export async function getSessionRecord({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null, sessionId }) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeSessionId = sanitizeSegment(sessionId, '');
  if (!safeSessionId) {
    throw Object.assign(new Error('无效的 sessionId。'), { statusCode: 400 });
  }
  const loaded = await loadSessionFromDisk(layout, safeSessionId, 'claude-code', { homeDir, runtimeBaseDir });
  if (!loaded.exists) {
    throw Object.assign(new Error(`未找到指定会话：${safeSessionId}`), {
      statusCode: 404,
      code: 'SESSION_NOT_FOUND',
    });
  }
  return loaded.session;
}

const SESSION_SUMMARY_FIELD_WHITELIST = Object.freeze([
  'schemaVersion',
  'sessionId',
  'repoId',
  'title',
  'status',
  'turnCount',
  'hasCompletedAssistantTurn',
  'createdAt',
  'updatedAt',
  'anchor',
  'role',
  'dispatchTier',
  'hostId',
  'hostBound',
  'modelId',
  'modelFamily',
  'sliceTrack',
  'pendingTxnCount',
  'hasColdReviewMeta',
]);

const sessionSummaryFileCache = new Map();

export function clearSessionSummaryCacheForTests() {
  sessionSummaryFileCache.clear();
}

function countDerivedTurnsFromMessages(messages) {
  let count = 0;
  let lastWasOpenUser = false;
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'assistant') {
      if (lastWasOpenUser) {
        lastWasOpenUser = false;
      } else {
        count += 1;
      }
    } else {
      count += 1;
      lastWasOpenUser = true;
    }
  }
  return count;
}

function deriveSessionSummaryFromRaw(raw, { safeSid, stat, pendingCountBySessionId }) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const turns = Array.isArray(src.turns) ? src.turns : [];
  const messages = Array.isArray(src.messages) ? src.messages : [];
  const rawRole = typeof src.role === 'string' ? src.role.trim().toLowerCase() : 'explore';
  const role = VALID_SESSION_ROLES.has(rawRole) ? rawRole : 'explore';
  const sliceTrack = typeof src.sliceTrack === 'string' && src.sliceTrack.trim()
    ? src.sliceTrack.trim().slice(0, 64)
    : null;
  const anchor = normalizeSessionAnchor(src.anchor);
  let hostId = typeof src.hostId === 'string' && src.hostId.trim() ? src.hostId.trim() : 'claude-code';
  try {
    hostId = normalizeExploreHostId(hostId, { allowAuto: false, allowDeepseekHarness: true });
  } catch {
    hostId = 'claude-code';
  }
  const hostSessionId = typeof src.hostSessionId === 'string' && src.hostSessionId.trim()
    ? src.hostSessionId.trim()
    : null;
  const hostBound = Boolean(src.hostBound === true || hostSessionId || turns.length > 0 || messages.length > 0);
  const fallbackIso = new Date(Number(stat?.mtimeMs) || Date.now()).toISOString();
  const createdAt = typeof src.createdAt === 'string' && src.createdAt.trim() ? src.createdAt : fallbackIso;
  const updatedAt = typeof src.updatedAt === 'string' && src.updatedAt.trim() ? src.updatedAt : fallbackIso;
  const turnCount = turns.length > 0 ? turns.length : countDerivedTurnsFromMessages(messages);
  const hasCompletedAssistantTurn = Boolean(
    turns.some(t => t && (
      (t.role === 'assistant' && !t.isStreaming)
      || (typeof t.assistantText === 'string' && t.assistantText.trim() && t.stopReason !== 'running' && !t.isStreaming)
    ))
    || messages.some(m => m && m.role === 'assistant' && !m.isStreaming),
  );
  const running = Boolean(
    (typeof src.status === 'string' && ['running', 'queued'].includes(src.status.trim().toLowerCase()))
    || turns.some(t => t && (t.isStreaming || t.stopReason === 'running' || t.status === 'running')),
  );
  const rawPending = typeof src.pendingTxnCount === 'number'
    ? src.pendingTxnCount
    : (typeof src.pendingTxnCount === 'string' && src.pendingTxnCount.trim() ? Number(src.pendingTxnCount) : NaN);
  const pendingTxnCount = Number.isFinite(rawPending) && rawPending >= 0
    ? Math.floor(rawPending)
    : Number(pendingCountBySessionId?.get?.(safeSid) || 0);
  const rawStatus = typeof src.status === 'string' && src.status.trim() ? src.status.trim() : null;
  const status = rawStatus
    || (running
      ? 'running'
      : (hasCompletedAssistantTurn ? 'completed' : (pendingTxnCount > 0 ? 'pending_confirm' : 'idle')));
  const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const rawDispatchTier = typeof src.dispatchTier === 'string' && src.dispatchTier.trim()
    ? src.dispatchTier.trim().toLowerCase()
    : (typeof lastTurn?.dispatchTier === 'string' && lastTurn.dispatchTier.trim() ? lastTurn.dispatchTier.trim().toLowerCase() : null);
  return {
    schemaVersion: 2,
    sessionId: safeSid,
    repoId: typeof src.repoId === 'string' && src.repoId.trim() ? src.repoId.trim().slice(0, 160) : null,
    title: typeof src.title === 'string' ? src.title.slice(0, 120) : '',
    status,
    turnCount,
    hasCompletedAssistantTurn,
    createdAt,
    updatedAt,
    anchor,
    role,
    dispatchTier: rawDispatchTier,
    hostId,
    hostBound,
    modelId: typeof src.modelId === 'string' && src.modelId.trim() ? src.modelId.trim().slice(0, 120) : null,
    modelFamily: typeof src.modelFamily === 'string' && src.modelFamily.trim() ? src.modelFamily.trim().slice(0, 64) : null,
    sliceTrack,
    pendingTxnCount,
    hasColdReviewMeta: Boolean(src.coldReviewMeta && typeof src.coldReviewMeta === 'object' && !Array.isArray(src.coldReviewMeta)),
  };
}

/**
 * 列出当前工作区的 Studio 可续聊 Session（供左栏主列表与条目详情双视图同源查询，支持按 anchorUid / role / sliceTrack 过滤）。
 * summary=true 时返回轻量摘要并剥离 turns/messages/fileDiffs/thoughtText 等重型正文，同时按文件 mtimeMs+size 缓存单条摘要。
 */
export async function listSessionRecords({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  anchorUid = null,
  role = null,
  sliceTrack = null,
  summary = false,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const anchorIndexRes = await resolveAnchorSessionIndex({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    anchorUid,
  }).catch(() => ({ anchorPrimaryIndex: {}, canonicalAnchorUid: anchorUid || null, entry: null }));

  const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
  const indexedSessionIds = anchorUid && anchorIndexRes?.entry?.sessionIds
    ? new Set(anchorIndexRes.entry.sessionIds)
    : null;
  const canonicalUid = anchorIndexRes?.canonicalAnchorUid || anchorUid || null;
  const normRole = typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : null;
  const normTrack = typeof sliceTrack === 'string' && sliceTrack.trim() ? sliceTrack.trim() : null;
  let pendingCountBySessionId = null;
  if (summary) {
    pendingCountBySessionId = new Map();
    const pendingRes = await readPendingConfirmStore({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
    }).catch(() => ({ pendingItems: [] }));
    for (const item of pendingRes?.pendingItems || []) {
      if (!item || item.status !== 'pending_confirm') continue;
      const sid = String(item.sessionId || '').trim();
      if (!sid) continue;
      pendingCountBySessionId.set(sid, (pendingCountBySessionId.get(sid) || 0) + 1);
    }
  }

  const sessions = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const safeSid = sanitizeSegment(basename(ent.name, '.json'), '');
    if (!safeSid) continue;
    try {
      if (summary) {
        const filePath = join(layout.sessionsDir, ent.name);
        const st = await lstat(filePath).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        let summaryDoc = null;
        const cached = sessionSummaryFileCache.get(filePath);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          summaryDoc = cached.summary;
        } else {
          const parsed = JSON.parse(await readFile(filePath, 'utf8'));
          summaryDoc = deriveSessionSummaryFromRaw(parsed, { safeSid, stat: st, pendingCountBySessionId });
          sessionSummaryFileCache.set(filePath, {
            mtimeMs: st.mtimeMs,
            size: st.size,
            summary: summaryDoc,
          });
        }
        if (normRole && summaryDoc.role !== normRole) continue;
        if (normTrack && summaryDoc.sliceTrack !== normTrack) continue;
        if (anchorUid) {
          const docUid = summaryDoc.anchor?.uid || null;
          const matchesUid = Boolean(
            docUid === anchorUid
            || (canonicalUid && docUid === canonicalUid)
            || (indexedSessionIds && indexedSessionIds.has(summaryDoc.sessionId)),
          );
          if (!matchesUid) continue;
        }
        // 保持字段白名单与轻量缓存对象不被浅层合并污染
        const cleanSummary = {};
        for (const key of SESSION_SUMMARY_FIELD_WHITELIST) cleanSummary[key] = summaryDoc[key] ?? null;
        sessions.push(cleanSummary);
        continue;
      }
      const loaded = await loadSessionFromDisk(layout, safeSid, 'claude-code', { homeDir, runtimeBaseDir });
      if (!loaded.exists) continue;
      const doc = loaded.session;
      if (normRole && doc.role !== normRole) continue;
      if (normTrack && doc.sliceTrack !== normTrack) continue;
      if (anchorUid) {
        const docUid = doc.anchor?.uid || null;
        const matchesUid = Boolean(
          docUid === anchorUid
          || (canonicalUid && docUid === canonicalUid)
          || (indexedSessionIds && indexedSessionIds.has(doc.sessionId)),
        );
        if (!matchesUid) continue;
      }
      sessions.push(doc);
    } catch {}
  }

  sessions.sort((a, b) => {
    const ta = Date.parse(a.updatedAt || '') || 0;
    const tb = Date.parse(b.updatedAt || '') || 0;
    return tb - ta || b.sessionId.localeCompare(a.sessionId);
  });

  return {
    ok: true,
    sessions,
    total: sessions.length,
    anchorPrimaryIndex: anchorIndexRes.anchorPrimaryIndex || {},
    canonicalAnchorUid: canonicalUid,
  };
}

export async function listSessionSummaries({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  anchorUid = null,
  role = null,
  sliceTrack = null,
} = {}) {
  return listSessionRecords({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    anchorUid,
    role,
    sliceTrack,
    summary: true,
  });
}

/**
 * 从任意已落地历史轮次原地无损分叉新会话（父历史 100% 不可变）。
 */
export async function forkSessionRecord({
  runs,
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId,
  fromTurnIndex,
  newTitle = null,
  hostId = null,
  modelId = null,
  modelFamily = null,
  role = null,
  anchor = null,
  sliceTrack = null,
  extraSecrets = [],
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const securityCtx = await resolveSecurityContext({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const safeSessionId = sanitizeSegment(sessionId, '');
  if (!safeSessionId) {
    throw Object.assign(new Error('缺少有效的 source sessionId。'), { statusCode: 400 });
  }
  for (const activeRun of runs.values()) {
    if (activeRun.sessionId === safeSessionId && activeRun.completionPromise && activeRun.status === 'running') {
      await Promise.race([
        activeRun.completionPromise,
        new Promise(r => setTimeout(r, 1000)),
      ]).catch(() => {});
    }
  }
  const loaded = await loadSessionFromDisk(layout, safeSessionId, 'claude-code', { homeDir, runtimeBaseDir });
  if (!loaded.exists) {
    throw Object.assign(new Error(`未找到源会话：${safeSessionId}`), {
      statusCode: 404,
      code: 'SESSION_NOT_FOUND',
    });
  }

  const parent = loaded.session;
  const turnIdx = fromTurnIndex === undefined || fromTurnIndex === null
    ? Math.max(0, parent.turns.length - 1)
    : Number(fromTurnIndex);
  if (!Number.isInteger(turnIdx) || turnIdx < 0 || turnIdx >= parent.turns.length) {
    throw Object.assign(
      new Error(`分叉轮次索引越界：${String(fromTurnIndex)}（有效范围：0..${Math.max(0, parent.turns.length - 1)}）。`),
      { statusCode: 400, code: 'SESSION_FORK_TURN_OUT_OF_RANGE' },
    );
  }

  const resolvedHost = hostId
    ? normalizeExploreHostId(hostId, { allowAuto: false, allowDeepseekHarness: true })
    : parent.hostId;
  const isSameHost = resolvedHost === parent.hostId;
  const isTipTurn = turnIdx === parent.turns.length - 1;
  const hostCap = getHostCapability(resolvedHost);
  const useNativeFork = Boolean(
    isSameHost
    && isTipTurn
    && hostCap?.nativeFork === 'tip_only'
    && parent.hostSessionId,
  );
  const forkStrategy = useNativeFork ? 'native_tip_fork' : 'summary_fork';

  const slicedTurns = maskStructuredDeep(structuredClone(parent.turns.slice(0, turnIdx + 1)), maskOpts);
  const newSessionId = sanitizeSegment(
    `${safeSessionId}-fork-${turnIdx}-${randomBytes(3).toString('hex')}`,
    `fork-${Date.now().toString(36)}`,
  );
  const rawTitle = typeof newTitle === 'string' && newTitle.trim()
    ? newTitle.trim().slice(0, 120)
    : (parent.title ? `${parent.title} (分支)` : '');
  const effectiveRole = typeof role === 'string' && VALID_SESSION_ROLES.has(role.trim().toLowerCase())
    ? role.trim().toLowerCase()
    : parent.role;
  const effectiveAnchor = normalizeSessionAnchor(anchor) || parent.anchor || null;
  const effectiveSliceTrack = typeof sliceTrack === 'string' && sliceTrack.trim()
    ? sliceTrack.trim().slice(0, 64)
    : (parent.sliceTrack || null);

  const forkDoc = normalizeExploreSessionRecord({
    schemaVersion: 2,
    sessionId: newSessionId,
    repoId: parent.repoId || null,
    rootDigest: layout.rootDigest,
    storageRoot: layout.rootReal,
    hostId: resolvedHost,
    hostBound: true,
    hostSessionId: null,
    ...(typeof modelId === 'string' && modelId.trim() ? { modelId: modelId.trim().slice(0, 120) } : {}),
    ...(typeof modelFamily === 'string' && modelFamily.trim() ? { modelFamily: modelFamily.trim().slice(0, 64) } : {}),
    role: effectiveRole,
    sliceTrack: effectiveSliceTrack,
    anchor: effectiveAnchor,
    parentSessionId: safeSessionId,
    forkedFromSessionId: safeSessionId,
    forkedAtTurnIndex: turnIdx,
    pendingForkFromHostSessionId: useNativeFork ? parent.hostSessionId : null,
    checkpointPrefix: useNativeFork ? '' : buildExploreCheckpointPrefix(slicedTurns, securityCtx.secretLiterals, securityCtx.endpointTier),
    title: maskSensitiveLiterals(rawTitle, maskOpts),
    turns: slicedTurns,
    clarifyTreeDraft: null,
  }, {
    safeSessionId: newSessionId,
    rootDigest: layout.rootDigest,
    defaultHostId: resolvedHost,
    storageRoot: layout.rootReal,
  });
  await saveSessionToDisk(layout, forkDoc);

  if (effectiveAnchor?.uid) {
    await registerAnchorSession({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      anchorUid: effectiveAnchor.uid,
      sessionId: newSessionId,
      setPrimary: false,
    }).catch(() => {});
  }

  return {
    ok: true,
    parentSessionId: safeSessionId,
    newSessionId,
    forkedAtTurnIndex: turnIdx,
    turnsCount: slicedTurns.length,
    hostId: resolvedHost,
    role: effectiveRole,
    anchor: effectiveAnchor,
    sliceTrack: effectiveSliceTrack,
    forkStrategy,
    isTipTurn,
    hostSwitched: !isSameHost,
  };
}
