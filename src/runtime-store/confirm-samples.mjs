// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027

import { lstat, readFile } from 'node:fs/promises';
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

export const PENDING_CONFIRM_SCHEMA_VERSION = 1;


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

// ─── L4 多条 #RET 退回样本队列（兼容派生 returnedSampleTodo） ───

export async function listReturnSamples({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  includeResolved = false,
} = {}) {
  const uiCur = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const allSamples = Array.isArray(uiCur.state?.returnSamples)
    ? uiCur.state.returnSamples
    : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
  const openItems = allSamples.filter(item => item && !item.resolved);
  const resolvedItems = allSamples.filter(item => item && item.resolved);
  return {
    ok: true,
    returnSamples: (includeResolved ? allSamples : openItems).map(item => ({ ...item })),
    allItems: allSamples.map(item => ({ ...item })),
    openItems: openItems.map(item => ({ ...item })),
    resolvedItems: resolvedItems.map(item => ({ ...item })),
    openCount: openItems.length,
    totalCount: allSamples.length,
    returnedSampleTodo: openItems[0] ? { ...openItems[0] } : null,
  };
}

export async function enqueueReturnSample({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sample = {},
  extraSecrets = [],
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
    const incoming = normalizeReturnSampleItem({
      ...sample,
      returnId: mask(sample?.returnId || sample?.receiptId || defaultRetId).trim() || defaultRetId,
      sampleId: mask(sample?.sampleId || sample?.ticketId || sample?.rowId || `SAMPLE-${String(existing.length + 1).padStart(2, '0')}`).trim(),
      summary: mask(sample?.summary || sample?.reason || sample?.note || '同事标记为错判退回待重审').trim(),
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
    const openItems = savedQueue.filter(item => item && !item.resolved);
    return {
      ok: true,
      item: incoming,
      returnSamples: savedQueue,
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
    const openItems = savedQueue.filter(item => item && !item.resolved);
    return {
      ok: true,
      action,
      resolvedIds,
      returnSamples: savedQueue,
      openItems,
      openCount: openItems.length,
      returnedSampleTodo: openItems[0] || null,
    };
  }, { rootReal: layout.rootReal, owner: 'return-samples:resolve' });
}
