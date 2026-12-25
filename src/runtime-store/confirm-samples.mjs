// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027

import { createHash } from 'node:crypto';
import { lstat, readFile, rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { maskSensitiveLiterals } from '../sheet-guard/redaction.mjs';
import {
  RUNTIME_STORE_ERROR_CODES,
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  makeStoreError,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './core.mjs';
import { normalizeReturnSampleItem, readUiState, writeUiState } from './ui-state.mjs';
import { hydrateA2Metadata } from '../i18n/a2-projection.mjs';

export const PENDING_CONFIRM_SCHEMA_VERSION = 1;

const RETURN_SAMPLE_I18N_KEYS = Object.freeze({
  default_summary: 'server.a2.default_return_sample_summary',
});


function createEmptyPendingConfirmStore(rootDigest = '') {
  return {
    schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
    rootDigest: String(rootDigest || ''),
    updatedAt: null,
    items: [],
  };
}

export async function readPendingConfirmStore({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, layout.pendingConfirmFile);
  let store = createEmptyPendingConfirmStore(layout.rootDigest);
  let exists = false;
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink()) {
      throw makeStoreError(RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN, 'pending-confirm.json 严禁为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      store = {
        schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
        rootDigest: String(parsed.rootDigest || layout.rootDigest),
        updatedAt: parsed.updatedAt || null,
        items: Array.isArray(parsed.items) ? parsed.items : [],
      };
      exists = true;
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const pendingItems = store.items.filter(item => item && item.status === 'pending_confirm');
  return {
    ok: true,
    exists,
    filePath,
    layout,
    store,
    items: store.items,
    pendingItems,
    pendingConfirmCount: pendingItems.length,
  };
}

export async function recordPendingConfirmForTxn({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txn = null,
  anchorUid = null,
  reviewTargets = [],
  parentTxnId = null,
} = {}) {
  if (!txn || !txn.txnId) {
    return { ok: false, recorded: false, reason: 'missing_txn' };
  }
  const changedPaths = Array.isArray(txn.changes)
    ? [...new Set(txn.changes.map(c => c?.relPath).filter(Boolean))]
    : [];
  if (changedPaths.length === 0 || txn.status === 'discarded') {
    const cur = await readPendingConfirmStore({ workspaceRoot, homeDir, runtimeBaseDir });
    return { ok: true, recorded: false, reason: 'no_changes', pendingConfirmCount: cur.pendingConfirmCount };
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const entry = {
      txnId: String(txn.txnId),
      sessionId: txn.sessionId ? String(txn.sessionId) : null,
      turnId: txn.turnId ? String(txn.turnId) : null,
      parentTxnId: parentTxnId ? String(parentTxnId) : null,
      owner: String(txn.owner || 'agent'),
      anchorUid: anchorUid ? String(anchorUid) : null,
      reviewTargets: Array.isArray(reviewTargets) ? [...new Set(reviewTargets.map(String).filter(Boolean))] : [],
      paths: changedPaths,
      remainingPaths: [...changedPaths],
      status: 'pending_confirm',
      createdAt: txn.completedAt || nowIso,
      updatedAt: nowIso,
      confirmedAt: null,
      clearedAt: null,
    };
    const nextItems = cur.store.items.filter(item => item && item.txnId !== entry.txnId);
    nextItems.push(entry);
    const nextStore = {
      schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      items: nextItems,
    };
    await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    const pendingItems = nextItems.filter(i => i.status === 'pending_confirm');
    return {
      ok: true,
      recorded: true,
      item: entry,
      pendingItems,
      pendingConfirmCount: pendingItems.length,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:record' });
}

export async function confirmPendingTransaction({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txnId,
  paths = null,
} = {}) {
  const cleanTxnId = String(txnId ?? '').trim();
  if (!cleanTxnId) {
    throw makeStoreError('INVALID_TXN_ID', '缺少待确认事务编号 txnId。', 400);
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const pathSet = Array.isArray(paths) && paths.length > 0 ? new Set(paths.map(String)) : null;
    let found = false;
    let matchedItem = null;
    const nextItems = cur.store.items.map(item => {
      if (!item || item.txnId !== cleanTxnId) return item;
      found = true;
      if (pathSet && Array.isArray(item.remainingPaths)) {
        const left = item.remainingPaths.filter(p => !pathSet.has(p));
        if (left.length > 0) {
          matchedItem = { ...item, remainingPaths: left, updatedAt: nowIso };
          return matchedItem;
        }
      }
      matchedItem = {
        ...item,
        remainingPaths: [],
        status: 'confirmed',
        confirmedAt: nowIso,
        updatedAt: nowIso,
      };
      return matchedItem;
    });
    const nextStore = {
      schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      items: nextItems,
    };
    await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm');
    return {
      ok: true,
      found,
      txnId: cleanTxnId,
      item: matchedItem,
      pendingItems,
      pendingConfirmCount: pendingItems.length,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:confirm' });
}

export async function clearPendingConfirmForTxn({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txnId,
  paths = null,
  reason = 'discarded',
} = {}) {
  const cleanTxnId = String(txnId ?? '').trim();
  if (!cleanTxnId) {
    return { ok: true, found: false, txnId: null, pendingConfirmCount: 0 };
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const pathSet = Array.isArray(paths) && paths.length > 0 ? new Set(paths.map(String)) : null;
    let found = false;
    let matchedItem = null;
    const nextItems = cur.store.items.map(item => {
      if (!item || item.txnId !== cleanTxnId) return item;
      found = true;
      if (pathSet && Array.isArray(item.remainingPaths)) {
        const left = item.remainingPaths.filter(p => !pathSet.has(p));
        if (left.length > 0) {
          matchedItem = { ...item, remainingPaths: left, updatedAt: nowIso };
          return matchedItem;
        }
      }
      matchedItem = {
        ...item,
        remainingPaths: [],
        status: 'cleared',
        clearReason: String(reason || 'discarded'),
        clearedAt: nowIso,
        updatedAt: nowIso,
      };
      return matchedItem;
    });
    if (found) {
      const nextStore = {
        schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
        rootDigest: layout.rootDigest,
        updatedAt: nowIso,
        items: nextItems,
      };
      await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    }
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm');
    return {
      ok: true,
      found,
      txnId: cleanTxnId,
      item: matchedItem,
      pendingItems,
      pendingConfirmCount: pendingItems.length,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:clear' });
}

function normalizePruneRelPath(rawPath) {
  return String(rawPath || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^(?:\.\/)+/, '');
}

function hashBytesForPrune(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function computePrunePreviewDigest({ repoId = null, rootDigest = null, staleTxnIds = [] } = {}) {
  const sortedIds = (Array.isArray(staleTxnIds) ? staleTxnIds : []).map(id => String(id ?? '').trim()).filter(Boolean).sort();
  return createHash('sha256').update(`v1:${String(repoId ?? '')}:${String(rootDigest ?? '')}:${sortedIds.join(',')}`, 'utf8').digest('hex');
}

async function readTxnRecordForPendingLayout(layout, txnId) {
  const safeTxnId = String(txnId || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!safeTxnId) return null;
  const txnRoot = layout.txnDir || join(layout.runtimeDir, 'txn');
  try {
    const txnDir = await assertSafePathWithinBase(txnRoot, join(txnRoot, safeTxnId));
    const txnFile = join(txnDir, 'txn.json');
    const st = await lstat(txnFile);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return JSON.parse(await readFile(txnFile, 'utf8'));
  } catch {
    return null;
  }
}

async function inspectPendingConfirmSuperseded(item, layout, txnCache) {
  const txnId = String(item?.txnId || '').trim();
  if (!txnId) return { superseded: false, reason: 'missing_txn_id' };
  let txn = txnCache.get(txnId);
  if (txn === undefined) {
    txn = await readTxnRecordForPendingLayout(layout, txnId);
    txnCache.set(txnId, txn);
  }
  if (!txn) return { superseded: false, reason: 'txn_record_missing' };
  const changes = Array.isArray(txn.changes) ? txn.changes : [];
  const pathList = (Array.isArray(item.remainingPaths) && item.remainingPaths.length > 0
    ? item.remainingPaths
    : (Array.isArray(item.paths) ? item.paths : []))
    .map(normalizePruneRelPath)
    .filter(Boolean);
  if (pathList.length === 0) return { superseded: false, reason: 'no_paths' };
  const baseRoot = String(txn.execRoot || layout.rootReal || '');
  if (!baseRoot) return { superseded: false, reason: 'missing_root' };
  const pathStates = [];
  for (const relPath of pathList) {
    const change = changes.find(ch => ch && normalizePruneRelPath(ch.relPath) === relPath) || null;
    if (!change) {
      pathStates.push({ relPath, superseded: false, reason: 'change_missing' });
      continue;
    }
    let curExists = false;
    let curSha256 = null;
    try {
      const targetAbs = await assertSafePathWithinBase(baseRoot, join(baseRoot, relPath));
      const st = await lstat(targetAbs);
      if (st.isFile() && !st.isSymbolicLink()) {
        curExists = true;
        curSha256 = hashBytesForPrune(await readFile(targetAbs));
      }
    } catch {
      curExists = false;
    }
    if (change.op === 'deleted') {
      pathStates.push({
        relPath,
        superseded: curExists,
        reason: curExists ? 'recreated_after_delete' : 'still_deleted',
      });
    } else {
      const stillMatchesPost = curExists && curSha256 === change.postSha256;
      pathStates.push({
        relPath,
        superseded: !stillMatchesPost,
        reason: stillMatchesPost ? 'matches_post_sha256' : (curExists ? 'disk_hash_changed' : 'file_missing'),
      });
    }
  }
  const superseded = pathStates.length > 0 && pathStates.every(ps => ps.superseded);
  return {
    superseded,
    reason: superseded ? 'superseded' : 'active',
    paths: pathList,
    pathStates,
  };
}

/**
 * DF-013 受控清理预览：仅对仓外 pending-confirm 台账逐路径实时核验磁盘 SHA-256，
 * 全部路径均已失效（不再等于事务 postSha256）的历史条目才归为可清理 superseded。
 */
export async function analyzeSupersededPendingConfirms({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
  const txnCache = new Map();
  const superseded = [];
  const activeTxnIds = [];
  const unverifiableTxnIds = [];
  for (const item of cur.pendingItems) {
    const inspected = await inspectPendingConfirmSuperseded(item, layout, txnCache);
    if (inspected.superseded) {
      superseded.push({
        txnId: item.txnId,
        sessionId: item.sessionId || null,
        sessionTitle: item.sessionTitle || null,
        createdAt: item.createdAt || null,
        paths: inspected.paths,
        pathStates: inspected.pathStates,
      });
    } else if (inspected.reason === 'active') {
      activeTxnIds.push(item.txnId);
    } else {
      unverifiableTxnIds.push(item.txnId);
    }
  }
  return {
    ok: true,
    mode: 'preview',
    superseded,
    supersededCount: superseded.length,
    affectedCount: superseded.length,
    activeCount: activeTxnIds.length,
    unverifiableCount: unverifiableTxnIds.length,
    activeTxnIds,
    unverifiableTxnIds,
    pendingConfirmCount: cur.pendingConfirmCount,
  };
}

/**
 * DF-013 受控清理执行：仅从仓外 pending-confirm.json 移除实时核验仍为 superseded 的条目；
 * 对工作区磁盘零写入、对 reviews.json 零自动审批；仍匹配 postSha256 的活跃条目一律拒绝清理。
 */
export async function pruneSupersededPendingConfirms({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txnIds = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const requested = Array.isArray(txnIds) && txnIds.length > 0
    ? new Set(txnIds.map(id => String(id || '').trim()).filter(Boolean))
    : null;
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const txnCache = new Map();
    const prunedTxnIds = [];
    const skippedActiveTxnIds = [];
    const skippedUnverifiableTxnIds = [];
    const nextItems = [];
    for (const item of cur.store.items) {
      if (!item || item.status !== 'pending_confirm') {
        nextItems.push(item);
        continue;
      }
      const txnId = String(item.txnId || '').trim();
      if (requested && !requested.has(txnId)) {
        nextItems.push(item);
        continue;
      }
      const inspected = await inspectPendingConfirmSuperseded(item, layout, txnCache);
      if (inspected.superseded) {
        prunedTxnIds.push(txnId);
        continue;
      }
      if (inspected.reason === 'active') skippedActiveTxnIds.push(txnId);
      else skippedUnverifiableTxnIds.push(txnId);
      nextItems.push(item);
    }
    if (prunedTxnIds.length > 0) {
      const nextStore = {
        schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
        rootDigest: layout.rootDigest,
        updatedAt: nowIso,
        items: nextItems,
      };
      await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    }
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm');
    return {
      ok: true,
      mode: 'apply',
      prunedTxnIds,
      prunedCount: prunedTxnIds.length,
      affectedCount: prunedTxnIds.length,
      skippedActiveTxnIds,
      rejectedActiveTxnIds: skippedActiveTxnIds,
      skippedUnverifiableTxnIds,
      pendingConfirmCount: pendingItems.length,
      pendingItems,
      at: nowIso,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:prune-superseded' });
}

const TERMINAL_TXN_STATUSES = new Set(['confirmed', 'discarded', 'rolled_back', 'aborted']);

async function readTxnRuntimeRecordForPrune(layout, txnId) {
  const safeTxnId = String(txnId || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!safeTxnId) return { exists: false, record: null, dir: null, safeTxnId: '', corrupt: false };
  const txnRoot = layout.txnDir || join(layout.runtimeDir, 'txn');
  let txnDir;
  try { txnDir = await assertSafePathWithinBase(txnRoot, join(txnRoot, safeTxnId)); }
  catch { return { exists: false, record: null, dir: null, safeTxnId, corrupt: false }; }
  const dirStat = await lstat(txnDir).catch(() => null);
  if (!dirStat) return { exists: false, record: null, dir: txnDir, safeTxnId, corrupt: false };
  if (dirStat.isSymbolicLink()) return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
  const txnFile = join(txnDir, 'txn.json');
  const fileStat = await lstat(txnFile).catch(() => null);
  if (!fileStat) return { exists: false, record: null, dir: txnDir, safeTxnId, corrupt: false };
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
  try {
    const parsed = JSON.parse(await readFile(txnFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
    return { exists: true, record: parsed, dir: txnDir, safeTxnId, corrupt: false };
  } catch {
    return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
  }
}

async function evaluateStalePendingItem(item, layout, txnCache) {
  const txnId = String(item?.txnId || '').trim();
  const itemPaths = (Array.isArray(item?.remainingPaths) && item.remainingPaths.length > 0
    ? item.remainingPaths
    : (Array.isArray(item?.paths) ? item.paths : []))
    .map(normalizePruneRelPath).filter(Boolean);
  const baseResult = { txnId, sessionId: item?.sessionId || null, createdAt: item?.createdAt || null, paths: itemPaths, txnStatus: null, pathStates: [] };
  if (!txnId) return { ...baseResult, stale: false, active: false, unverifiable: true, reason: 'missing_txn_id' };
  let recInfo = txnCache.get(txnId);
  if (!recInfo) { recInfo = await readTxnRuntimeRecordForPrune(layout, txnId); txnCache.set(txnId, recInfo); }
  if (!recInfo.exists) return { ...baseResult, stale: true, active: false, unverifiable: false, reason: 'txn_record_missing' };
  if (recInfo.corrupt || !recInfo.record) return { ...baseResult, stale: false, active: false, unverifiable: true, reason: 'txn_record_unreadable' };
  const txn = recInfo.record;
  const status = String(txn.status || '').trim().toLowerCase();
  baseResult.txnStatus = status || null;
  if (TERMINAL_TXN_STATUSES.has(status)) return { ...baseResult, stale: true, active: false, unverifiable: false, reason: `terminal_status_${status}` };
  const changes = Array.isArray(txn.changes) ? txn.changes.filter(c => c && typeof c === 'object' && !Array.isArray(c)) : [];
  if (changes.length === 0) return { ...baseResult, stale: false, active: false, unverifiable: true, reason: 'no_changes' };
  const baseRoot = String(txn.execRoot || layout.rootReal || '');
  if (!baseRoot) return { ...baseResult, stale: false, active: false, unverifiable: true, reason: 'missing_root' };
  const pathStates = [];
  let active = false;
  for (const ch of changes) {
    const relPath = normalizePruneRelPath(ch.relPath || ch.path || ch.file || '');
    if (!relPath) { pathStates.push({ relPath: '', stale: false, active: false, reason: 'invalid_path' }); continue; }
    const op = String(ch.op || ch.kind || '').trim().toLowerCase();
    const isDeleted = op === 'deleted' || op === 'delete';
    let exists = false;
    let curSha = null;
    try {
      const targetAbs = await assertSafePathWithinBase(baseRoot, join(baseRoot, relPath));
      const st = await lstat(targetAbs);
      if (st.isSymbolicLink()) exists = true;
      else if (st.isFile()) { exists = true; curSha = hashBytesForPrune(await readFile(targetAbs)); }
      else exists = true;
    } catch { exists = false; }
    if (isDeleted) {
      const stillDeleted = !exists;
      if (stillDeleted) active = true;
      pathStates.push({ relPath, stale: !stillDeleted, active: stillDeleted, reason: stillDeleted ? 'still_deleted' : 'recreated_after_delete' });
    } else {
      const stillMatches = Boolean(exists && curSha && ch.postSha256 && curSha === ch.postSha256);
      const unknownPostShaWithFile = Boolean(exists && !ch.postSha256);
      if (stillMatches || unknownPostShaWithFile) active = true;
      pathStates.push({
        relPath,
        stale: !(stillMatches || unknownPostShaWithFile),
        active: Boolean(stillMatches || unknownPostShaWithFile),
        reason: stillMatches ? 'matches_post_sha256' : (unknownPostShaWithFile ? 'missing_post_sha256' : (exists ? 'disk_hash_changed' : 'file_missing')),
      });
    }
  }
  const allPaths = [...new Set([...itemPaths, ...pathStates.map(ps => ps.relPath).filter(Boolean)])];
  return { ...baseResult, paths: allPaths, pathStates, stale: !active, active, unverifiable: false, reason: active ? 'active' : 'all_changes_superseded' };
}

/**
 * 受控清理预览：仅依赖仓外 runtimeDir 运行期记录与实时磁盘判定，绝不动受审仓工作区文件。
 * 任一变更文件仍匹配 postSha256 或任一删除文件仍未恢复存在即视为活跃未确认事务，严禁清理。
 */
export async function analyzeStalePendingTransactions({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null, repoId = null, rootDigest = null } = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
  const txnCache = new Map();
  const stale = [];
  const active = [];
  const unverifiable = [];
  for (const item of cur.pendingItems) {
    const ev = await evaluateStalePendingItem(item, layout, txnCache);
    if (ev.stale) stale.push(ev);
    else if (ev.active) active.push(ev);
    else unverifiable.push(ev);
  }
  const staleTxnIds = stale.map(e => e.txnId);
  const activeTxnIds = active.map(e => e.txnId);
  const unverifiableTxnIds = unverifiable.map(e => e.txnId);
  const effectiveRootDigest = rootDigest || layout.rootDigest;
  const previewDigest = computePrunePreviewDigest({ repoId, rootDigest: effectiveRootDigest, staleTxnIds });
  return {
    ok: true, dryRun: true, mode: 'preview', previewDigest, repoId: repoId ?? null, rootDigest: effectiveRootDigest,
    stale, staleTxnIds, staleCount: stale.length, active, activeTxnIds, activeCount: active.length,
    unverifiable, unverifiableTxnIds, unverifiableCount: unverifiable.length,
    pendingConfirmCount: cur.pendingConfirmCount, superseded: stale, supersededCount: stale.length,
    affectedCount: stale.length, wouldPruneCount: stale.length,
  };
}

/**
 * 受控清理执行：服务端在写锁内实时重算陈旧集合与 previewDigest，忽略客户端事务 ID 列表，仅清理仓外 runtimeDir 运行期记录。
 */
export async function pruneStalePendingTransactions({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null, repoReal = null, repoId = null, rootDigest = null, previewDigest = null } = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const txnCache = new Map();
    const nowIso = new Date().toISOString();
    const prunedTxnIds = [];
    const skippedActiveTxnIds = [];
    const skippedUnverifiableTxnIds = [];
    const staleDirs = [];
    const nextItems = [];
    for (const item of cur.store.items) {
      if (!item || item.status !== 'pending_confirm') { nextItems.push(item); continue; }
      const ev = await evaluateStalePendingItem(item, layout, txnCache);
      if (!ev.stale) {
        if (ev.active) skippedActiveTxnIds.push(ev.txnId); else skippedUnverifiableTxnIds.push(ev.txnId);
        nextItems.push(item);
        continue;
      }
      prunedTxnIds.push(ev.txnId);
      const recInfo = txnCache.get(ev.txnId);
      if (recInfo?.dir) staleDirs.push(recInfo.dir);
    }
    const effectiveRootDigest = rootDigest || layout.rootDigest;
    const currentPreviewDigest = computePrunePreviewDigest({ repoId, rootDigest: effectiveRootDigest, staleTxnIds: prunedTxnIds });
    const expectedPreviewDigest = typeof previewDigest === 'string' ? previewDigest.trim() : '';
    const rejectInLock = (statusCode, code, error, extra = {}) => ({
      ok: false, statusCode, code, dryRun: false, mode: 'apply', previewDigest: currentPreviewDigest, ...extra,
      error, prunedTxnIds: [], prunedCount: 0, deletedTxnDirs: [],
      skippedActiveTxnIds, rejectedActiveTxnIds: skippedActiveTxnIds, skippedUnverifiableTxnIds,
      pendingConfirmCount: cur.pendingConfirmCount, at: nowIso,
    });
    if (!expectedPreviewDigest) {
      return rejectInLock(400, 'MISSING_PREVIEW_DIGEST', '缺少预览摘要 previewDigest，已拒绝清理历史待办事务。');
    }
    if (currentPreviewDigest !== expectedPreviewDigest) {
      return rejectInLock(409, 'PREVIEW_DIGEST_MISMATCH', '预览摘要与当前可清理陈旧事务集合不一致，已拒绝清理，请重新预览后再确认。', { currentPreviewDigest, expectedPreviewDigest });
    }
    const deletedTxnDirs = [];
    if (prunedTxnIds.length > 0) {
      const nextStore = { schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION, rootDigest: layout.rootDigest, updatedAt: nowIso, items: nextItems };
      await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, { baseDir: layout.safeBaseBoundary });
      const txnRoot = layout.txnDir || join(layout.runtimeDir, 'txn');
      const repoRealNorm = repoReal ? String(repoReal) : '';
      for (const dir of [...new Set(staleDirs)]) {
        try {
          const safeDir = await assertSafePathWithinBase(txnRoot, dir);
          if (repoRealNorm) {
            const relToRepo = relative(repoRealNorm, safeDir);
            if (relToRepo === '' || (!relToRepo.startsWith('..') && !isAbsolute(relToRepo))) continue;
          }
          const st = await lstat(safeDir);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) { await rm(safeDir, { recursive: true, force: true }); deletedTxnDirs.push(safeDir); }
        } catch {}
      }
    }
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm');
    return {
      ok: true, dryRun: false, mode: 'apply', previewDigest: currentPreviewDigest,
      prunedTxnIds, prunedCount: prunedTxnIds.length, affectedCount: prunedTxnIds.length, deletedTxnDirs,
      skippedActiveTxnIds, rejectedActiveTxnIds: skippedActiveTxnIds, skippedUnverifiableTxnIds,
      pendingConfirmCount: pendingItems.length, pendingItems, at: nowIso,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:prune-stale' });
}
// ─── L4 多条 #RET 退回样本队列（兼容派生 returnedSampleTodo） ───

export async function listReturnSamples({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  includeResolved = false,
  locale = null,
} = {}) {
  const uiCur = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir, locale });
  const allSamples = Array.isArray(uiCur.state?.returnSamples)
    ? uiCur.state.returnSamples
    : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
  const openItems = allSamples.filter(item => item && !item.resolved);
  const resolvedItems = allSamples.filter(item => item && item.resolved);
  const projectItem = item => (item ? hydrateA2Metadata({ ...item }, locale) : item);
  const projectedOpen = openItems.map(projectItem);
  return {
    ok: true,
    returnSamples: (includeResolved ? allSamples : openItems).map(projectItem),
    allItems: allSamples.map(projectItem),
    openItems: projectedOpen,
    resolvedItems: resolvedItems.map(projectItem),
    openCount: openItems.length,
    totalCount: allSamples.length,
    returnedSampleTodo: projectedOpen[0] ? projectItem(openItems[0]) : null,
  };
}

export async function enqueueReturnSample({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sample = {},
  extraSecrets = [],
  locale = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const uiCur = await readUiState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const existing = Array.isArray(uiCur.state?.returnSamples)
      ? [...uiCur.state.returnSamples]
      : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const defaultRetId = `#RET-${ym}-${String(existing.length + 1).padStart(2, '0')}`;
    const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
    const explicitSummaryRaw = sample?.summary || sample?.reason || sample?.note || '';
    const hasExplicitSummary = Boolean(String(explicitSummaryRaw).trim());
    const incoming = normalizeReturnSampleItem({
      ...sample,
      returnId: mask(sample?.returnId || sample?.receiptId || defaultRetId).trim() || defaultRetId,
      sampleId: mask(sample?.sampleId || sample?.ticketId || sample?.rowId || `SAMPLE-${String(existing.length + 1).padStart(2, '0')}`).trim(),
      summary: hasExplicitSummary ? mask(explicitSummaryRaw).trim() : 'DEFAULT_RETURN_SAMPLE_SUMMARY',
      ...(hasExplicitSummary ? {} : { summaryI18nKey: RETURN_SAMPLE_I18N_KEYS.default_summary, summaryI18nParams: {} }),
      oldCat: sample?.oldCat !== undefined ? mask(sample.oldCat).trim() : undefined,
      targetCat: sample?.targetCat !== undefined ? mask(sample.targetCat).trim() : undefined,
      targetStage: ['clarify', 'design', 'build', 'verify'].includes(sample?.targetStage) ? sample.targetStage : undefined,
      colleagueNote: mask(sample?.colleagueNote || sample?.note || sample?.reason || '').trim(),
      sourceSliceId: sample?.sourceSliceId || sample?.sliceId || 'primary-slice',
      source: sample?.source === 'feedback_pack' ? 'feedback_pack' : 'local',
      resolved: false,
      returnedAt: sample?.returnedAt || new Date().toISOString(),
    });
    const idx = existing.findIndex(item => item && item.returnId && item.returnId === incoming.returnId);
    if (idx >= 0) existing[idx] = incoming;
    else existing.push(incoming);
    uiCur.state.returnSamples = existing;
    uiCur.state.returnedSampleTodo = existing.find(item => item && !item.resolved) || null;
    const saved = await writeUiState(
      { workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir },
      uiCur.state,
      { extraSecrets },
    );
    const savedQueue = Array.isArray(saved.returnSamples) ? saved.returnSamples : existing;
    const projectedQueue = savedQueue.map(item => (item ? hydrateA2Metadata({ ...item }, locale) : item));
    const openItems = projectedQueue.filter(item => item && !item.resolved);
    return {
      ok: true,
      item: hydrateA2Metadata({ ...incoming }, locale),
      returnSamples: projectedQueue,
      openItems,
      openCount: openItems.length,
      returnedSampleTodo: openItems[0] || null,
    };
  }, { rootReal: layout.rootReal, owner: 'return-samples:enqueue' });
}

export async function resolveReturnSample({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  returnId = null,
  action = 'resolve',
  resolveAll = false,
  extraSecrets = [],
  locale = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const uiCur = await readUiState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const existing = Array.isArray(uiCur.state?.returnSamples)
      ? [...uiCur.state.returnSamples]
      : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
    const cleanId = returnId ? String(returnId).trim() : null;
    const isWithdraw = action === 'cancel' || action === 'withdraw';
    const nowIso = new Date().toISOString();
    const resolvedIds = [];
    let nextQueue = [];
    for (const item of existing) {
      if (!item) continue;
      const matches = cleanId
        ? (item.returnId === cleanId || item.sampleId === cleanId)
        : (resolveAll || !item.resolved);
      if (matches) {
        if (item.returnId) resolvedIds.push(item.returnId);
        if (!isWithdraw) {
          nextQueue.push({ ...item, resolved: true, resolvedAt: nowIso });
        }
      } else {
        nextQueue.push(item);
      }
    }
    uiCur.state.returnSamples = nextQueue;
    uiCur.state.returnedSampleTodo = nextQueue.find(item => item && !item.resolved) || null;
    const saved = await writeUiState(
      { workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir },
      uiCur.state,
      { extraSecrets },
    );
    const savedQueue = Array.isArray(saved.returnSamples) ? saved.returnSamples : nextQueue;
    const projectedQueue = savedQueue.map(item => (item ? hydrateA2Metadata({ ...item }, locale) : item));
    const openItems = projectedQueue.filter(item => item && !item.resolved);
    return {
      ok: true,
      action,
      resolvedIds,
      returnSamples: projectedQueue,
      openItems,
      openCount: openItems.length,
      returnedSampleTodo: openItems[0] || null,
    };
  }, { rootReal: layout.rootReal, owner: 'return-samples:resolve' });
}
