// @requirement REQ-STUDIO-043
// @spec SPEC-STUDIO-20261226
// pending_confirm 历史待确认人工逐批签收预览/执行、HEAD 摘要提取与独立哈希链审计事件落盘。
// 红线：严禁按 git status 清洁度一键批量大赦；仅允许自动过滤零路径废单，真实历史变更须展示聚合文件清单与 HEAD 摘要并经人工显式确认后写入独立审计事件。

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { appendGuardAuditEvent, readGuardAuditEvents } from '../guard/guard-audit-chain.mjs';
import {
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './core.mjs';
import { promotePendingEndSnapshotOnConfirm } from './causal-bookkeeping.mjs';

const execFileAsync = promisify(execFile);

export const PENDING_CONFIRM_AUDIT_FILENAME = 'pending-confirm-audit.jsonl';
export const NON_PENDING_TXN_STATUSES = new Set([
  'confirmed',
  'discarded',
  'rolled_back',
  'cancelled',
  'canceled',
  'no_changes',
  'superseded',
  'aborted',
]);

export function normalizePendingRelPath(rawPath) {
  return String(rawPath || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^(?:\.\/)+/, '').trim();
}

export function extractPendingItemPaths(item) {
  const raw = Array.isArray(item?.remainingPaths) && item.remainingPaths.length > 0
    ? item.remainingPaths
    : (Array.isArray(item?.paths) ? item.paths : []);
  return [...new Set(raw.map(normalizePendingRelPath).filter(Boolean))];
}

export function isZeroPathPendingItem(item) {
  return extractPendingItemPaths(item).length === 0;
}

export async function readTxnRuntimeRecordForPending(layout, txnId) {
  const safeTxnId = String(txnId || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!safeTxnId) return { exists: false, record: null, dir: null, safeTxnId: '', corrupt: false };
  const txnRoot = layout.txnDir || join(layout.runtimeDir, 'txn');
  let txnDir;
  try {
    txnDir = await assertSafePathWithinBase(txnRoot, join(txnRoot, safeTxnId));
  } catch {
    return { exists: false, record: null, dir: null, safeTxnId, corrupt: false };
  }
  const dirStat = await lstat(txnDir).catch(() => null);
  if (!dirStat) return { exists: false, record: null, dir: txnDir, safeTxnId, corrupt: false };
  if (dirStat.isSymbolicLink()) return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
  const txnFile = join(txnDir, 'txn.json');
  const fileStat = await lstat(txnFile).catch(() => null);
  if (!fileStat) return { exists: false, record: null, dir: txnDir, safeTxnId, corrupt: false };
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
  try {
    const parsed = JSON.parse(await readFile(txnFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
    }
    return { exists: true, record: parsed, dir: txnDir, safeTxnId, corrupt: false };
  } catch {
    return { exists: true, record: null, dir: txnDir, safeTxnId, corrupt: true };
  }
}

/**
 * 仅读取仓库当前 HEAD 提交摘要用于人工核对上下文展示；严禁读取或依据 git status 清洁度放行。
 */
export async function readRepoHeadSummary(repoReal) {
  const cwd = String(repoReal || '').trim();
  if (!cwd) {
    return { available: false, headSha: null, shortSha: null, subject: null, committedAt: null };
  }
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['log', '-1', '--format=%H%n%h%n%s%n%cI'],
      { cwd, timeout: 3000, maxBuffer: 64 * 1024 },
    );
    const lines = String(stdout || '').split(/\r?\n/);
    const headSha = (lines[0] || '').trim() || null;
    const shortSha = (lines[1] || '').trim() || (headSha ? headSha.slice(0, 7) : null);
    const subject = (lines[2] || '').trim() || null;
    const committedAt = (lines[3] || '').trim() || null;
    return { available: Boolean(headSha), headSha, shortSha, subject, committedAt };
  } catch {
    return { available: false, headSha: null, shortSha: null, subject: null, committedAt: null };
  }
}

export function computeBatchSignoffDigest({
  repoId = null,
  rootDigest = null,
  headSha = null,
  txnIds = [],
  paths = [],
} = {}) {
  const sortedTxnIds = [...new Set((Array.isArray(txnIds) ? txnIds : []).map(id => String(id || '').trim()).filter(Boolean))].sort();
  const sortedPaths = [...new Set((Array.isArray(paths) ? paths : []).map(normalizePendingRelPath).filter(Boolean))].sort();
  return createHash('sha256')
    .update(`signoff-v1:${String(repoId ?? '')}:${String(rootDigest ?? '')}:${String(headSha ?? '')}:${sortedTxnIds.join(',')}:${sortedPaths.join(',')}`, 'utf8')
    .digest('hex');
}

async function readPendingStoreRaw(layout) {
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, layout.pendingConfirmFile);
  let store = { schemaVersion: 1, rootDigest: String(layout.rootDigest || ''), updatedAt: null, items: [] };
  try {
    const st = await lstat(filePath);
    if (!st.isSymbolicLink() && st.isFile()) {
      const parsed = JSON.parse(await readFile(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        store = {
          schemaVersion: Number(parsed.schemaVersion || 1),
          rootDigest: String(parsed.rootDigest || layout.rootDigest),
          updatedAt: parsed.updatedAt || null,
          items: Array.isArray(parsed.items) ? parsed.items : [],
        };
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return { filePath, store };
}

async function classifyPendingItemsForBatchSignoff(items, layout, requestedTxnSet = null) {
  const zeroPathJunkItems = [];
  const realPendingItems = [];
  const pathToTxnIds = new Map();

  for (const item of items) {
    if (!item || item.status !== 'pending_confirm') continue;
    const txnId = String(item.txnId || '').trim();
    const itemPaths = extractPendingItemPaths(item);
    if (!txnId || itemPaths.length === 0) {
      zeroPathJunkItems.push({ txnId, reason: 'zero_path_empty_txn', paths: [] });
      continue;
    }
    const recInfo = await readTxnRuntimeRecordForPending(layout, txnId);
    const txnStatus = String(recInfo.record?.status || '').trim().toLowerCase();
    const txnChanges = Array.isArray(recInfo.record?.changes) ? recInfo.record.changes : null;
    if (
      recInfo.exists && recInfo.record
      && (NON_PENDING_TXN_STATUSES.has(txnStatus) || (txnChanges !== null && txnChanges.length === 0))
    ) {
      zeroPathJunkItems.push({ txnId, reason: txnChanges && txnChanges.length === 0 ? 'zero_path_empty_txn' : `terminal_status_${txnStatus}`, paths: [] });
      continue;
    }
    if (requestedTxnSet && !requestedTxnSet.has(txnId)) continue;
    realPendingItems.push({
      txnId,
      sessionId: item.sessionId || null,
      createdAt: item.createdAt || null,
      paths: itemPaths,
    });
    for (const relPath of itemPaths) {
      if (!pathToTxnIds.has(relPath)) pathToTxnIds.set(relPath, []);
      pathToTxnIds.get(relPath).push(txnId);
    }
  }

  const aggregatedPaths = [...pathToTxnIds.keys()].sort((a, b) => a.localeCompare(b));
  const aggregatedFileSummary = aggregatedPaths.map(relPath => ({
    path: relPath,
    txnIds: [...new Set(pathToTxnIds.get(relPath) || [])],
  }));
  return { zeroPathJunkItems, realPendingItems, aggregatedPaths, aggregatedFileSummary };
}

export async function previewManualBatchSignoff({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  repoReal = null,
  repoId = null,
  rootDigest = null,
  txnIds = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const { store } = await readPendingStoreRaw(layout);
  const requestedSet = Array.isArray(txnIds) && txnIds.length > 0
    ? new Set(txnIds.map(id => String(id || '').trim()).filter(Boolean))
    : null;
  const {
    zeroPathJunkItems,
    realPendingItems,
    aggregatedPaths,
    aggregatedFileSummary,
  } = await classifyPendingItemsForBatchSignoff(store.items, layout, requestedSet);
  const headSummary = await readRepoHeadSummary(repoReal || layout.rootReal);
  const effectiveRootDigest = rootDigest || layout.rootDigest;
  const realTxnIds = realPendingItems.map(i => i.txnId);
  const zeroPathJunkTxnIds = zeroPathJunkItems.map(i => i.txnId).filter(Boolean);
  const signoffDigest = computeBatchSignoffDigest({
    repoId,
    rootDigest: effectiveRootDigest,
    headSha: headSummary.headSha,
    txnIds: [...realTxnIds, ...zeroPathJunkTxnIds],
    paths: aggregatedPaths,
  });
  return {
    ok: true,
    dryRun: true,
    mode: 'preview',
    repoId: repoId ?? null,
    rootDigest: effectiveRootDigest,
    signoffDigest,
    headSummary,
    zeroPathJunkItems,
    zeroPathJunkTxnIds,
    zeroPathJunkCount: zeroPathJunkItems.length,
    realPendingItems,
    realPendingTxnIds: realTxnIds,
    realPendingCount: realPendingItems.length,
    aggregatedPaths,
    aggregatedFileSummary,
    pendingConfirmCount: realPendingItems.length,
  };
}

export async function applyManualBatchSignoff({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  repoReal = null,
  repoId = null,
  rootDigest = null,
  signoffDigest = null,
  txnIds = null,
  operator = 'local-author',
  reason = 'manual_batch_signoff',
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const requestedSet = Array.isArray(txnIds) && txnIds.length > 0
    ? new Set(txnIds.map(id => String(id || '').trim()).filter(Boolean))
    : null;

  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const { filePath, store } = await readPendingStoreRaw(layout);
    const nowIso = new Date().toISOString();
    const {
      zeroPathJunkItems,
      realPendingItems,
      aggregatedPaths,
      aggregatedFileSummary,
    } = await classifyPendingItemsForBatchSignoff(store.items, layout, requestedSet);
    const headSummary = await readRepoHeadSummary(repoReal || layout.rootReal);
    const effectiveRootDigest = rootDigest || layout.rootDigest;
    const realTxnIds = realPendingItems.map(i => i.txnId);
    const zeroPathJunkTxnIds = zeroPathJunkItems.map(i => i.txnId).filter(Boolean);
    const currentDigest = computeBatchSignoffDigest({
      repoId,
      rootDigest: effectiveRootDigest,
      headSha: headSummary.headSha,
      txnIds: [...realTxnIds, ...zeroPathJunkTxnIds],
      paths: aggregatedPaths,
    });
    const expectedDigest = typeof signoffDigest === 'string' ? signoffDigest.trim() : '';
    if (!expectedDigest) {
      return {
        ok: false,
        statusCode: 400,
        code: 'MISSING_SIGNOFF_DIGEST',
        error: '缺少核对摘要 signoffDigest，请先预览聚合文件清单与 HEAD 摘要后再人工签收。',
        signoffDigest: currentDigest,
        pendingConfirmCount: realPendingItems.length,
      };
    }
    if (expectedDigest !== currentDigest) {
      return {
        ok: false,
        statusCode: 409,
        code: 'SIGNOFF_DIGEST_MISMATCH',
        error: '待签收集合或仓库 HEAD 已变化，已拒绝签收，请重新核对预览后再确认。',
        signoffDigest: currentDigest,
        expectedSignoffDigest: expectedDigest,
        pendingConfirmCount: realPendingItems.length,
      };
    }

    const junkSet = new Set(zeroPathJunkTxnIds);
    const signoffSet = new Set(realTxnIds);
    const safeOperator = String(operator || 'local-author').trim().slice(0, 120) || 'local-author';
    const eventId = `pc-signoff-${Date.now()}-${randomUUID().slice(0, 8)}`;

    const nextItems = store.items.map(item => {
      if (!item || item.status !== 'pending_confirm') return item;
      const tid = String(item.txnId || '').trim();
      if (!tid || isZeroPathPendingItem(item) || junkSet.has(tid)) {
        return {
          ...item,
          remainingPaths: [],
          status: 'cleared',
          clearReason: 'zero_path_empty_txn',
          clearedAt: nowIso,
          updatedAt: nowIso,
        };
      }
      if (signoffSet.has(tid)) {
        return {
          ...item,
          remainingPaths: [],
          status: 'confirmed',
          confirmedAt: nowIso,
          confirmedBy: safeOperator,
          confirmMethod: 'manual_batch_signoff',
          signoffAuditEventId: eventId,
          updatedAt: nowIso,
        };
      }
      return item;
    });

    const nextStore = {
      schemaVersion: 1,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      items: nextItems,
    };
    await writeAtomicWithFsync(filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    for (const signedTxnId of realTxnIds) {
      const signedItem = nextItems.find(it => it && String(it.txnId || '') === signedTxnId);
      await promotePendingEndSnapshotOnConfirm({
        runtimeDir: layout.runtimeDir,
        txnId: signedTxnId,
        preferredRunId: signedItem?.causalRunId || signedItem?.turnId || null,
        confirmedAt: nowIso,
      }).catch(() => null);
    }

    const auditFile = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.runtimeDir, PENDING_CONFIRM_AUDIT_FILENAME),
    );
    const auditAppendRes = appendGuardAuditEvent(auditFile, {
      event: 'PENDING_CONFIRM_MANUAL_BATCH_SIGNOFF',
      eventType: 'pending_confirm_manual_batch_signoff',
      decision: 'allow',
      targets: aggregatedPaths,
      eventId,
      at: nowIso,
      repoId: repoId ?? null,
      rootDigest: effectiveRootDigest,
      operator: safeOperator,
      reason: String(reason || 'manual_batch_signoff').slice(0, 240),
      signedOffTxnIds: realTxnIds,
      signedOffCount: realTxnIds.length,
      cleanedZeroPathTxnIds: zeroPathJunkTxnIds,
      cleanedZeroPathCount: zeroPathJunkTxnIds.length,
      aggregatedPaths,
      headSummary,
      signoffDigest: currentDigest,
    });
    const auditEvent = auditAppendRes?.record || auditAppendRes;

    const remainingPending = nextItems.filter(
      i => i && i.status === 'pending_confirm' && !isZeroPathPendingItem(i),
    );
    return {
      ok: true,
      dryRun: false,
      mode: 'apply',
      repoId: repoId ?? null,
      rootDigest: effectiveRootDigest,
      signoffDigest: currentDigest,
      operator: safeOperator,
      signedOffTxnIds: realTxnIds,
      signedOffCount: realTxnIds.length,
      cleanedZeroPathTxnIds: zeroPathJunkTxnIds,
      cleanedZeroPathCount: zeroPathJunkTxnIds.length,
      aggregatedPaths,
      aggregatedFileSummary,
      headSummary,
      auditEvent,
      auditEventId: eventId,
      auditFile,
      pendingConfirmCount: remainingPending.length,
      pendingItems: remainingPending,
      at: nowIso,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:manual-batch-signoff' });
}

export async function readPendingConfirmAuditEvents({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const auditFile = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.runtimeDir, PENDING_CONFIRM_AUDIT_FILENAME),
  );
  return {
    ok: true,
    auditFile,
    events: readGuardAuditEvents(auditFile),
  };
}

function hashBytesLocal(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function inspectPendingConfirmSuperseded(item, layout, txnCache) {
  const txnId = String(item?.txnId || '').trim();
  if (!txnId) return { superseded: false, reason: 'missing_txn_id' };
  let txn = txnCache.get(txnId);
  if (txn === undefined) {
    const recInfo = await readTxnRuntimeRecordForPending(layout, txnId);
    txn = recInfo.exists && !recInfo.corrupt ? recInfo.record : null;
    txnCache.set(txnId, txn);
  }
  if (!txn) return { superseded: false, reason: 'txn_record_missing' };
  const changes = Array.isArray(txn.changes) ? txn.changes : [];
  const pathList = extractPendingItemPaths(item);
  if (pathList.length === 0) return { superseded: false, reason: 'no_paths' };
  const baseRoot = String(txn.execRoot || layout.rootReal || '');
  if (!baseRoot) return { superseded: false, reason: 'missing_root' };
  const pathStates = [];
  for (const relPath of pathList) {
    const change = changes.find(ch => ch && normalizePendingRelPath(ch.relPath) === relPath) || null;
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
        curSha256 = hashBytesLocal(await readFile(targetAbs));
      }
    } catch {
      curExists = false;
    }
    if (change.op === 'deleted') {
      pathStates.push({ relPath, superseded: curExists, reason: curExists ? 'recreated_after_delete' : 'still_deleted' });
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
  return { superseded, reason: superseded ? 'superseded' : 'active', paths: pathList, pathStates };
}

export async function analyzeSupersededPendingConfirms({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const { store } = await readPendingStoreRaw(layout);
  const pendingItems = store.items.filter(item => item && item.status === 'pending_confirm' && !isZeroPathPendingItem(item));
  const txnCache = new Map();
  const superseded = [];
  const activeTxnIds = [];
  const unverifiableTxnIds = [];
  for (const item of store.items) {
    if (!item) continue;
    if (item.status === 'superseded') {
      superseded.push({
        txnId: item.txnId,
        sessionId: item.sessionId || null,
        sessionTitle: item.sessionTitle || null,
        createdAt: item.createdAt || null,
        supersededByTxnId: item.supersededByTxnId || null,
        paths: Array.isArray(item.paths) ? item.paths : [],
        pathStates: [],
      });
      continue;
    }
    if (item.status !== 'pending_confirm' || isZeroPathPendingItem(item)) continue;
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
    } else if (inspected.reason === 'active') activeTxnIds.push(item.txnId);
    else unverifiableTxnIds.push(item.txnId);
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
    pendingConfirmCount: pendingItems.length,
  };
}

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
    const { filePath, store } = await readPendingStoreRaw(layout);
    const nowIso = new Date().toISOString();
    const txnCache = new Map();
    const prunedTxnIds = [];
    const skippedActiveTxnIds = [];
    const skippedUnverifiableTxnIds = [];
    const nextItems = [];
    for (const item of store.items) {
      if (!item || (item.status !== 'pending_confirm' && item.status !== 'superseded')) {
        nextItems.push(item);
        continue;
      }
      const txnId = String(item.txnId || '').trim();
      if (requested && !requested.has(txnId)) { nextItems.push(item); continue; }
      if (item.status === 'superseded') {
        prunedTxnIds.push(txnId);
        continue;
      }
      const inspected = await inspectPendingConfirmSuperseded(item, layout, txnCache);
      if (inspected.superseded) { prunedTxnIds.push(txnId); continue; }
      if (inspected.reason === 'active') skippedActiveTxnIds.push(txnId);
      else skippedUnverifiableTxnIds.push(txnId);
      nextItems.push(item);
    }
    if (prunedTxnIds.length > 0) {
      const nextStore = { schemaVersion: 1, rootDigest: layout.rootDigest, updatedAt: nowIso, items: nextItems };
      await writeAtomicWithFsync(filePath, `${JSON.stringify(nextStore, null, 2)}\n`, { baseDir: layout.safeBaseBoundary });
    }
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm' && !isZeroPathPendingItem(i));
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
