// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// @design design-studio-security-runtime-and-orchestration-v8
// 受控 exec 两阶段因果快照（t0/t1/t2/t2'）、确定性写因果记账与 guard-audit.jsonl 哈希链写入辅助模块。

import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { appendGuardAuditEvent } from '../guard/guard-audit-chain.mjs';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import {
  RUNTIME_STORE_ERROR_CODES,
  assertSafePathWithinBase,
  resolveStudioRuntimeLayout,
} from './core.mjs';
import {
  assertSafeRunId,
  generateRunId,
  listRunRecords,
  readRunRecordSafe,
  writeRunRecord,
} from './run-records.mjs';
import { captureRepoSnapshot } from './run-snapshot.mjs';

function normalizeRelPath(raw) {
  return String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function normalizeRealPath(raw) {
  if (!raw) return '';
  return resolve(String(raw)).replace(/\\/g, '/').replace(/\/+$/, '');
}

function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function parseTimeMs(raw) {
  if (!raw) return null;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

export function resolveSafeCausalRunId(preferredId, fallbackPrefix = 'exec') {
  if (typeof preferredId === 'string' && preferredId.trim()) {
    try {
      return assertSafeRunId(preferredId.trim());
    } catch {
      // 回落生成安全 runId
    }
  }
  return generateRunId(fallbackPrefix);
}

export function resolveEffectiveRepoId(repoId, repoReal) {
  if (typeof repoId === 'string' && repoId.trim()) return repoId.trim();
  const base = basename(resolve(String(repoReal || '.')));
  return base || 'default';
}

function entrySignature(entry) {
  return [
    entry?.status || '',
    entry?.sourcePath || '',
    entry?.kind || '',
    entry?.digest ?? entry?.contentSha256 ?? entry?.sha256 ?? '',
  ].join('|');
}

export function diffDirtySnapshotPaths(beforeSnap, afterSnap) {
  const beforeList = Array.isArray(beforeSnap?.dirtyEntries) ? beforeSnap.dirtyEntries : [];
  const afterList = Array.isArray(afterSnap?.dirtyEntries) ? afterSnap.dirtyEntries : [];
  const beforeMap = new Map();
  for (const item of beforeList) {
    const p = normalizeRelPath(item?.path);
    if (p) beforeMap.set(p, item);
  }
  const afterMap = new Map();
  for (const item of afterList) {
    const p = normalizeRelPath(item?.path);
    if (p) afterMap.set(p, item);
  }
  const changed = new Set();
  for (const [p, entry] of afterMap.entries()) {
    const prev = beforeMap.get(p);
    if (!prev || entrySignature(prev) !== entrySignature(entry)) changed.add(p);
  }
  for (const p of beforeMap.keys()) {
    if (!afterMap.has(p)) changed.add(p);
  }
  return [...changed]
    .filter(p => p && p !== '.skill-family-studio' && !p.startsWith('.skill-family-studio/') && !p.startsWith('.runs/'))
    .sort((a, b) => a.localeCompare(b));
}

async function computeMonotonicStartIso(runtimeDir, candidateIso = null) {
  const baseMs = parseTimeMs(candidateIso) ?? Date.now();
  const all = await listRunRecords({ runtimeDir }).catch(() => []);
  let maxMs = -Infinity;
  for (const rec of all) {
    const s = parseTimeMs(rec?.startedAt);
    const e = parseTimeMs(rec?.endedAt ?? rec?.finishedAt);
    if (s !== null && s > maxMs) maxMs = s;
    if (e !== null && e > maxMs) maxMs = e;
  }
  const effectiveMs = maxMs >= baseMs ? maxMs + 1 : baseMs;
  return new Date(effectiveMs).toISOString();
}

export async function findLatestCompletedMainRunRecord({ runtimeDir, repoReal, repoId = null } = {}) {
  if (!runtimeDir || !repoReal) return null;
  const normRepo = normalizeRealPath(repoReal);
  const all = await listRunRecords({ runtimeDir }).catch(() => []);
  const matched = all.filter(rec => {
    if (!rec || typeof rec !== 'object' || rec.draftTrack === true) return false;
    if (!rec.endSnapshot || typeof rec.endSnapshot !== 'object') return false;
    if (normalizeRealPath(rec.repoRealpath) !== normRepo) return false;
    if (repoId && rec.repoId && String(rec.repoId) !== String(repoId)) return false;
    return true;
  });
  if (matched.length === 0) return null;
  matched.sort((a, b) => {
    const sa = parseTimeMs(a?.startedAt) ?? -Infinity;
    const sb = parseTimeMs(b?.startedAt) ?? -Infinity;
    if (sa !== sb) return sb - sa;
    const ea = parseTimeMs(a?.endedAt ?? a?.finishedAt) ?? -Infinity;
    const eb = parseTimeMs(b?.endedAt ?? b?.finishedAt) ?? -Infinity;
    if (ea !== eb) return eb - ea;
    return String(a?.runId || '').localeCompare(String(b?.runId || ''));
  });
  return matched[0] || null;
}

export async function findRunRecordByTxnId({ runtimeDir, txnId, preferredRunId = null } = {}) {
  const cleanTxnId = String(txnId || '').trim();
  if (!runtimeDir || !cleanTxnId) return null;
  if (preferredRunId) {
    const direct = await readRunRecordSafe({ runtimeDir, runId: preferredRunId });
    if (direct && String(direct.txnId || '') === cleanTxnId) return direct;
  }
  const all = await listRunRecords({ runtimeDir }).catch(() => []);
  const hits = all.filter(rec => rec && String(rec.txnId || '') === cleanTxnId);
  if (hits.length === 0) return null;
  hits.sort((a, b) => (parseTimeMs(b?.startedAt) ?? -Infinity) - (parseTimeMs(a?.startedAt) ?? -Infinity));
  return hits[0] || null;
}

function normalizeOutOfScopeTargets(restoredOutOfScopeFiles, restoredReadOnlySourceFiles, absExecRoot, absRoot) {
  const targets = new Set();
  for (const p of Array.isArray(restoredOutOfScopeFiles) ? restoredOutOfScopeFiles : []) {
    const norm = normalizeRelPath(p);
    if (norm) targets.add(norm);
  }
  for (const raw of Array.isArray(restoredReadOnlySourceFiles) ? restoredReadOnlySourceFiles : []) {
    const s = String(raw || '').trim();
    if (!s) continue;
    let rel = normalizeRelPath(relative(absExecRoot || absRoot, s));
    if (!rel || rel.startsWith('..')) {
      rel = normalizeRelPath(relative(absRoot, s));
    }
    if (!rel || rel.startsWith('..')) {
      rel = basename(s);
    }
    if (rel) targets.add(rel);
  }
  return [...targets].sort((a, b) => a.localeCompare(b));
}

/**
 * t0：获取写租约后、execFn 执行前采集受控起点快照并持久化 run-record（endSnapshot 置 null）。
 * 草稿轨（worktree/overlay）显式打标 draftTrack: true，且绝不伪造主仓通过快照。
 */
export async function beginControlledExecCausalRecord({
  runtimeDir,
  repoReal,
  repoId = null,
  runId = null,
  txnId = null,
  sessionId = null,
  owner = 'agent',
  kind = 'agent_exec',
  draftTrack = false,
  draftSliceId = null,
  execRoot = null,
  draftOverlayDir = null,
  startedAt = null,
} = {}) {
  const effectiveRunId = resolveSafeCausalRunId(runId, kind === 'deterministic_write' ? 'det' : 'exec');
  const effectiveRepoId = resolveEffectiveRepoId(repoId, repoReal);
  const monotonicStartIso = await computeMonotonicStartIso(runtimeDir, startedAt);

  if (draftTrack) {
    const draftRepoPath = (execRoot && normalizeRealPath(execRoot) !== normalizeRealPath(repoReal))
      ? execRoot
      : (draftOverlayDir || '');
    const record = await writeRunRecord({
      runtimeDir,
      record: {
        runId: effectiveRunId,
        repoId: effectiveRepoId,
        repoRealpath: draftRepoPath,
        mainRepoRealpath: repoReal,
        draftTrack: true,
        ...(draftSliceId ? { draftSliceId: String(draftSliceId) } : {}),
        kind,
        status: 'running',
        txnId: txnId ? String(txnId) : null,
        sessionId: sessionId ? String(sessionId) : null,
        queuedAt: monotonicStartIso,
        startedAt: monotonicStartIso,
        finishedAt: null,
        endedAt: null,
        startSnapshot: null,
        pendingEndSnapshot: null,
        endSnapshot: null,
        awaitingConfirm: false,
        params: {
          kind,
          repoId: effectiveRepoId,
          ...(sessionId ? { sessionId: String(sessionId) } : {}),
          track: 'draft',
        },
      },
    });
    return {
      runId: effectiveRunId,
      repoId: effectiveRepoId,
      draftTrack: true,
      startSnapshot: null,
      t0LiveSnapshot: null,
      record,
    };
  }

  const t0LiveSnapshot = captureRepoSnapshot(repoReal, { runId: effectiveRunId });
  let anchorStartSnapshot = t0LiveSnapshot;
  if (kind === 'deterministic_write') {
    const prior = await findLatestCompletedMainRunRecord({
      runtimeDir,
      repoReal,
      repoId: effectiveRepoId,
    });
    if (prior?.endSnapshot && prior.endSnapshot.dirtyHash && t0LiveSnapshot.dirtyHash
      && prior.endSnapshot.dirtyHash !== t0LiveSnapshot.dirtyHash) {
      anchorStartSnapshot = prior.endSnapshot;
    }
  }

  const record = await writeRunRecord({
    runtimeDir,
    record: {
      runId: effectiveRunId,
      repoId: effectiveRepoId,
      repoRealpath: repoReal,
      draftTrack: false,
      kind,
      status: 'running',
      txnId: txnId ? String(txnId) : null,
      sessionId: sessionId ? String(sessionId) : null,
      queuedAt: monotonicStartIso,
      startedAt: monotonicStartIso,
      finishedAt: null,
      endedAt: null,
      startSnapshot: anchorStartSnapshot,
      pendingEndSnapshot: null,
      endSnapshot: null,
      awaitingConfirm: false,
      params: {
        kind,
        repoId: effectiveRepoId,
        ...(sessionId ? { sessionId: String(sessionId) } : {}),
        action: String(owner || kind),
        track: 'main',
      },
    },
  });

  return {
    runId: effectiveRunId,
    repoId: effectiveRepoId,
    draftTrack: false,
    startSnapshot: anchorStartSnapshot,
    t0LiveSnapshot,
    record,
  };
}

/**
 * t1：execFn 结束并完成 L2 越界/派生还原后、释放写租约前：
 * - 越界写企图（restoredOutOfScopeFiles / restoredReadOnlySourceFiles）必写 OBSERVED_OUT_OF_SCOPE_WRITE 审计事件；
 * - 真实持久化改动写入 CONTROLLED_WRITE_ALLOWED 哈希链事件；
 * - 若需人工确认且有改动，保留正式 endSnapshot=null 并将租约内快照暂存 pendingEndSnapshot；
 * - 若 0 改动或为确定性写，直接落盘正式 endSnapshot 与终态。
 */
export async function finishControlledExecCausalRecord({
  runtimeDir,
  repoReal,
  execRoot = null,
  repoId = null,
  runId,
  txnId = null,
  kind = 'agent_exec',
  requiresManualConfirm = true,
  draftTrack = false,
  t0LiveSnapshot = null,
  persistedChanges = [],
  restoredOutOfScopeFiles = [],
  restoredReadOnlySourceFiles = [],
  execError = null,
  aborted = false,
  completedAt = new Date().toISOString(),
} = {}) {
  const effectiveRepoId = resolveEffectiveRepoId(repoId, repoReal);
  const auditFile = join(runtimeDir, 'guard-audit.jsonl');

  const outOfScopeTargets = normalizeOutOfScopeTargets(
    restoredOutOfScopeFiles,
    restoredReadOnlySourceFiles,
    execRoot || repoReal,
    repoReal,
  );
  if (outOfScopeTargets.length > 0) {
    appendGuardAuditEvent(auditFile, {
      repoId: effectiveRepoId,
      event: 'OBSERVED_OUT_OF_SCOPE_WRITE',
      mode: 'enforce',
      decision: 'deny',
      targets: outOfScopeTargets,
      activeRunId: runId,
      runId,
      txnId: txnId ? String(txnId) : null,
      restored: true,
      ...(draftTrack ? { draftTrack: true } : {}),
    });
  }

  const existing = await readRunRecordSafe({ runtimeDir, runId });
  const terminalStatus = execError ? 'failed' : (aborted ? 'canceled' : 'succeeded');

  if (draftTrack) {
    const nextRec = existing
      ? await writeRunRecord({
          runtimeDir,
          record: {
            ...existing,
            draftTrack: true,
            status: terminalStatus,
            startSnapshot: null,
            pendingEndSnapshot: null,
            endSnapshot: null,
            awaitingConfirm: false,
            finishedAt: completedAt,
            endedAt: completedAt,
            ...(execError ? { error: String(execError.message || execError) } : {}),
          },
        })
      : null;
    return {
      draftTrack: true,
      awaitingConfirm: false,
      endSnapshot: null,
      pendingEndSnapshot: null,
      outOfScopeRecorded: outOfScopeTargets.length > 0,
      record: nextRec,
    };
  }

  const leaseEndSnapshot = captureRepoSnapshot(repoReal, { runId });
  const persistedPaths = (Array.isArray(persistedChanges) ? persistedChanges : [])
    .map(ch => normalizeRelPath(ch?.relPath || ch?.path || ''))
    .filter(Boolean);
  const allowedTargets = kind === 'deterministic_write' && t0LiveSnapshot
    ? [...new Set([...persistedPaths, ...diffDirtySnapshotPaths(t0LiveSnapshot, leaseEndSnapshot)])].sort((a, b) => a.localeCompare(b))
    : [...new Set(persistedPaths)].sort((a, b) => a.localeCompare(b));

  if (allowedTargets.length > 0) {
    appendGuardAuditEvent(auditFile, {
      repoId: effectiveRepoId,
      event: 'CONTROLLED_WRITE_ALLOWED',
      action: kind === 'deterministic_write' ? 'apply_draft' : 'controlled_exec',
      actor: kind === 'deterministic_write' ? 'studio-deterministic-write' : 'studio-controlled-exec',
      mode: 'enforce',
      decision: 'allow',
      targets: allowedTargets,
      activeRunId: runId,
      runId,
      txnId: txnId ? String(txnId) : null,
    });
  }

  const needsConfirmWait = Boolean(requiresManualConfirm && persistedPaths.length > 0);
  const baseRec = existing || {
    runId,
    repoId: effectiveRepoId,
    repoRealpath: repoReal,
    kind,
    startedAt: completedAt,
    startSnapshot: t0LiveSnapshot,
  };

  const updated = await writeRunRecord({
    runtimeDir,
    record: needsConfirmWait
      ? {
          ...baseRec,
          txnId: txnId ? String(txnId) : (baseRec.txnId ?? null),
          status: 'running',
          endSnapshot: null,
          pendingEndSnapshot: leaseEndSnapshot,
          awaitingConfirm: true,
          finishedAt: null,
          endedAt: null,
          ...(execError ? { error: String(execError.message || execError) } : {}),
        }
      : {
          ...baseRec,
          txnId: txnId ? String(txnId) : (baseRec.txnId ?? null),
          status: terminalStatus,
          endSnapshot: leaseEndSnapshot,
          pendingEndSnapshot: null,
          awaitingConfirm: false,
          finishedAt: completedAt,
          endedAt: completedAt,
          ...(execError ? { error: String(execError.message || execError) } : {}),
        },
  });

  return {
    draftTrack: false,
    awaitingConfirm: needsConfirmWait,
    endSnapshot: updated.endSnapshot,
    pendingEndSnapshot: updated.pendingEndSnapshot ?? null,
    outOfScopeRecorded: outOfScopeTargets.length > 0,
    allowedTargets,
    record: updated,
  };
}

/**
 * t2：人工调用 txn/confirm 采纳时，直接将 t1 冻结的 pendingEndSnapshot 晋升为正式 endSnapshot。
 * 绝对禁止在 t2 对磁盘重新调用 captureRepoSnapshot。
 */
export async function promotePendingEndSnapshotOnConfirm({
  runtimeDir,
  txnId,
  preferredRunId = null,
  confirmedAt = new Date().toISOString(),
} = {}) {
  const rec = await findRunRecordByTxnId({ runtimeDir, txnId, preferredRunId });
  if (!rec || rec.draftTrack === true || !rec.pendingEndSnapshot || rec.endSnapshot != null) {
    return { promoted: false, runId: rec?.runId || null, record: rec || null };
  }
  const updated = await writeRunRecord({
    runtimeDir,
    record: {
      ...rec,
      status: 'succeeded',
      endSnapshot: rec.pendingEndSnapshot,
      pendingEndSnapshot: null,
      awaitingConfirm: false,
      confirmedAt,
      finishedAt: confirmedAt,
      endedAt: confirmedAt,
    },
  });
  return { promoted: true, runId: updated.runId, record: updated };
}

async function verifyRemainingPathsMatchPostHashes(targetRoot, txn, remainingPaths) {
  const changeByPath = new Map();
  for (const ch of Array.isArray(txn?.changes) ? txn.changes : []) {
    const p = normalizeRelPath(ch?.relPath || ch?.path || '');
    if (p) changeByPath.set(p, ch);
  }
  for (const rawPath of remainingPaths) {
    const relPath = normalizeRelPath(rawPath);
    if (!relPath) continue;
    const ch = changeByPath.get(relPath) || null;
    const expectedPost = txn?.postHashes?.[relPath] ?? ch?.postSha256 ?? null;
    const targetAbs = await assertSafePathWithinBase(targetRoot, join(targetRoot, relPath));
    let exists = false;
    let curSha = null;
    try {
      const st = await lstat(targetAbs);
      if (st.isFile() && !st.isSymbolicLink()) {
        exists = true;
        curSha = sha256Bytes(await readFile(targetAbs));
      } else if (st.isSymbolicLink()) {
        return false;
      }
    } catch {
      exists = false;
    }
    if (ch?.op === 'deleted') {
      if (exists) return false;
    } else if (!exists || !expectedPost || curSha !== expectedPost) {
      return false;
    }
  }
  return true;
}

/**
 * t2'：人工调用 txn/discard CAS 撤销后（仍在写租约内），同步更新 run-record 与哈希链审计记录。
 */
export async function reconcileRunRecordOnDiscard({
  runtimeDir,
  repoReal,
  repoId = null,
  txn,
  targetRoot = null,
  revertedPaths = [],
  remainingPaths = [],
  discardedAt = new Date().toISOString(),
} = {}) {
  const isDraftTrack = Boolean(
    txn?.draftSliceId
    || txn?.draftOverlayDir
    || (txn?.execRoot && normalizeRealPath(txn.execRoot) !== normalizeRealPath(repoReal)),
  );
  const rec = await findRunRecordByTxnId({
    runtimeDir,
    txnId: txn?.txnId,
    preferredRunId: txn?.causalRunId || txn?.turnId || null,
  });
  const isFullDiscard = remainingPaths.length === 0;

  if (isDraftTrack) {
    if (rec && isFullDiscard) {
      await writeRunRecord({
        runtimeDir,
        record: {
          ...rec,
          draftTrack: true,
          status: 'canceled',
          canceledAt: discardedAt,
          finishedAt: discardedAt,
          endedAt: discardedAt,
          endSnapshot: null,
          pendingEndSnapshot: null,
          awaitingConfirm: false,
        },
      });
    }
    return { updated: Boolean(rec), draftTrack: true, isFullDiscard };
  }

  const effectiveRepoId = resolveEffectiveRepoId(repoId || rec?.repoId, repoReal);
  const effectiveRunId = rec?.runId || txn?.causalRunId || resolveSafeCausalRunId(txn?.turnId || txn?.txnId, 'discard');
  const cleanReverted = [...new Set((revertedPaths || []).map(normalizeRelPath).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  let remainingMatchedPostHashes = true;
  if (!isFullDiscard) {
    remainingMatchedPostHashes = await verifyRemainingPathsMatchPostHashes(
      targetRoot || repoReal,
      txn,
      remainingPaths,
    ).catch(() => false);
  }

  const auditFile = join(runtimeDir, 'guard-audit.jsonl');
  appendGuardAuditEvent(auditFile, {
    repoId: effectiveRepoId,
    event: 'CONTROLLED_WRITE_ALLOWED',
    action: isFullDiscard ? 'txn_discard' : 'txn_discard_partial',
    actor: 'studio-txn-discard',
    mode: 'enforce',
    decision: 'allow',
    targets: cleanReverted,
    activeRunId: effectiveRunId,
    runId: effectiveRunId,
    txnId: txn?.txnId ? String(txn.txnId) : null,
    discardScope: isFullDiscard ? 'full' : 'partial',
    remainingMatchedPostHashes,
  });

  if (!rec) {
    return { updated: false, draftTrack: false, isFullDiscard, remainingMatchedPostHashes };
  }

  if (isFullDiscard) {
    const discardEndSnapshot = captureRepoSnapshot(repoReal, { runId: rec.runId });
    const updated = await writeRunRecord({
      runtimeDir,
      record: {
        ...rec,
        status: 'canceled',
        canceledAt: discardedAt,
        finishedAt: discardedAt,
        endedAt: discardedAt,
        endSnapshot: discardEndSnapshot,
        pendingEndSnapshot: null,
        awaitingConfirm: false,
      },
    });
    return { updated: true, draftTrack: false, isFullDiscard: true, remainingMatchedPostHashes: true, record: updated };
  }

  if (!remainingMatchedPostHashes) {
    return { updated: false, draftTrack: false, isFullDiscard: false, remainingMatchedPostHashes: false, record: rec };
  }

  const partialSnapshot = captureRepoSnapshot(repoReal, { runId: rec.runId });
  const updated = await writeRunRecord({
    runtimeDir,
    record: rec.endSnapshot == null
      ? {
          ...rec,
          pendingEndSnapshot: partialSnapshot,
          awaitingConfirm: true,
        }
      : {
          ...rec,
          endSnapshot: partialSnapshot,
        },
  });
  return { updated: true, draftTrack: false, isFullDiscard: false, remainingMatchedPostHashes: true, record: updated };
}

/**
 * 受控确定性写（archive-receipt / version-lock refresh 等）在写租约内同步采集起止快照、
 * 写入确定性 run-record 与 CONTROLLED_WRITE_ALLOWED 哈希链事件。
 */
export async function runDeterministicCausalWrite(
  {
    repoReal,
    repoId = null,
    homeDir = null,
    runtimeBaseDir = null,
    action = 'deterministic_write',
    owner = 'studio:deterministic-write',
    onlyIfChanged = false,
    skipCausalBookkeeping = false,
    leaseManager = defaultWriteLeaseManager,
    recordExtras = null,
    auditEvent = null,
    onRecordWritten = null,
  } = {},
  writeFn,
) {
  if (typeof writeFn !== 'function') {
    throw new TypeError('runDeterministicCausalWrite requires a writeFn');
  }
  const absRepo = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  let layout = null;
  if (!skipCausalBookkeeping) {
    try {
      layout = await resolveStudioRuntimeLayout({
        workspaceRoot: absRepo,
        homeDir,
        runtimeBaseDir,
      });
    } catch (err) {
      if (err?.code !== RUNTIME_STORE_ERROR_CODES.STUDIO_TEST_RUNTIME_ISOLATION_REQUIRED) {
        throw err;
      }
      layout = null;
    }
  }

  return await leaseManager.withWriteLease(
    {
      rootReal: absRepo,
      ...(layout?.rootDigest ? { rootKey: layout.rootDigest } : {}),
      owner,
      kind: 'deterministic',
    },
    async () => {
      if (!layout) {
        return await writeFn();
      }
      const runId = generateRunId('det');
      let effectiveRepoId = resolveEffectiveRepoId(repoId, absRepo);
      if (!(typeof repoId === 'string' && repoId.trim())) {
        const inferredPrior = await findLatestCompletedMainRunRecord({
          runtimeDir: layout.runtimeDir,
          repoReal: absRepo,
        }).catch(() => null);
        if (inferredPrior && typeof inferredPrior.repoId === 'string' && inferredPrior.repoId.trim()) {
          effectiveRepoId = inferredPrior.repoId.trim();
        }
      }
      const startedAt = await computeMonotonicStartIso(layout.runtimeDir);
      const t0LiveSnap = captureRepoSnapshot(absRepo, { runId });
      const prior = await findLatestCompletedMainRunRecord({
        runtimeDir: layout.runtimeDir,
        repoReal: absRepo,
        repoId: effectiveRepoId,
      });
      const anchorStartSnap = (
        prior?.endSnapshot
        && prior.endSnapshot.dirtyHash
        && t0LiveSnap.dirtyHash
        && prior.endSnapshot.dirtyHash !== t0LiveSnap.dirtyHash
      )
        ? prior.endSnapshot
        : t0LiveSnap;

      const result = await writeFn();

      const completedAt = new Date().toISOString();
      const t1Snap = captureRepoSnapshot(absRepo, { runId });
      const changedTargets = diffDirtySnapshotPaths(t0LiveSnap, t1Snap);
      const hasActualChange = Boolean(
        changedTargets.length > 0
        || t0LiveSnap.dirtyHash !== t1Snap.dirtyHash
        || t0LiveSnap.head !== t1Snap.head
        || t0LiveSnap.runsHash !== t1Snap.runsHash,
      );

      const extraAudit = (auditEvent && typeof auditEvent === 'object' && !Array.isArray(auditEvent))
        ? { ...auditEvent }
        : null;
      const auditTargets = Array.isArray(extraAudit?.targets)
        ? [...new Set([...changedTargets, ...extraAudit.targets.map(normalizeRelPath).filter(Boolean)])].sort((a, b) => a.localeCompare(b))
        : changedTargets;
      if (changedTargets.length > 0 || extraAudit) {
        appendGuardAuditEvent(join(layout.runtimeDir, 'guard-audit.jsonl'), {
          repoId: effectiveRepoId,
          event: 'CONTROLLED_WRITE_ALLOWED',
          action: String(action || 'deterministic_write'),
          actor: 'studio-deterministic-write',
          mode: 'enforce',
          decision: 'allow',
          targets: auditTargets,
          activeRunId: runId,
          runId,
          ...(extraAudit || {}),
          targets: auditTargets,
        });
      }

      if (hasActualChange || !onlyIfChanged) {
        const writeCtx = {
          runId,
          repoId: effectiveRepoId,
          startedAt,
          completedAt,
          startSnapshot: anchorStartSnap,
          endSnapshot: t1Snap,
          result,
        };
        const resolvedExtras = typeof recordExtras === 'function'
          ? (await recordExtras(writeCtx)) || {}
          : (recordExtras && typeof recordExtras === 'object' && !Array.isArray(recordExtras) ? recordExtras : {});
        const written = await writeRunRecord({
          runtimeDir: layout.runtimeDir,
          record: {
            runId,
            repoId: effectiveRepoId,
            repoRealpath: absRepo,
            draftTrack: false,
            kind: 'deterministic_write',
            status: 'succeeded',
            queuedAt: startedAt,
            startedAt,
            finishedAt: completedAt,
            endedAt: completedAt,
            startSnapshot: anchorStartSnap,
            pendingEndSnapshot: null,
            endSnapshot: t1Snap,
            awaitingConfirm: false,
            params: {
              kind: 'deterministic_write',
              action: String(action || 'deterministic_write'),
              repoId: effectiveRepoId,
            },
            ...resolvedExtras,
          },
        });
        if (typeof onRecordWritten === 'function') await onRecordWritten(written);
      }

      return result;
    },
  );
}
