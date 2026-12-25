// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 崩溃恢复矩阵：合法孤儿锁回收、损坏记录执行互斥内备份清理与 runId/lockToken CAS 校验。

import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomicWithFsync } from './core.mjs';
import { readRunRecordSafe, writeRunRecord } from './run-records.mjs';
import {
  acquireExecutionMutex,
  atomicUnlinkIfMatches,
  inspectActiveRunRecord,
  isActiveRunHolderAlive,
  releaseExecutionMutex,
  resolveRepoRunLockPaths,
} from './repo-lock-primitives.mjs';

function parseExtractableActiveFields(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { runId: null, lockToken: null };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { runId: null, lockToken: null };
    return {
      runId: typeof parsed.runId === 'string' && parsed.runId ? parsed.runId : null,
      lockToken: typeof parsed.lockToken === 'string' && parsed.lockToken ? parsed.lockToken : null,
    };
  } catch {
    return { runId: null, lockToken: null };
  }
}

async function backupCorruptActiveRun(paths, raw) {
  const ts = Date.now();
  const backupPath = join(paths.runtimeDir, `active-run.corrupt.${ts}.bak`);
  await writeAtomicWithFsync(backupPath, raw ?? '', { baseDir: paths.runtimeDir, mode: 0o600 });
  return backupPath;
}

async function recordOrphanFailure({ paths, orphanRecord, nowMs, reason }) {
  if (!orphanRecord?.runId) return null;
  const nowIso = new Date(nowMs).toISOString();
  try {
    const existing = await readRunRecordSafe({ runtimeDir: paths.runtimeDir, runId: orphanRecord.runId });
    if (!existing) return null;
    const next = await writeRunRecord({
      runtimeDir: paths.runtimeDir,
      record: {
        ...existing,
        status: 'failed',
        finishedAt: nowIso,
        endedAt: nowIso,
        // 孤儿崩溃回收必须保持 endSnapshot: null
        endSnapshot: null,
        crashRecoveryReason: reason,
        recoveredFromActiveRun: true,
        terminalResult: existing.terminalResult ?? { ok: false, code: reason },
        error: existing.error ?? { code: reason, message: '受控运行持有者进程已死亡，已回收孤儿锁并收敛为 failed。' },
      },
    });
    return next;
  } catch {
    return null;
  }
}

/**
 * 按 §2.1 崩溃恢复矩阵回收/清理 active-run.json。
 * 合法记录仅在核验持有者死亡后回收；损坏记录仅在取得执行互斥后备份并清理；全程 CAS 校验 runId/lockToken。
 */
export async function recoverActiveRun({
  workspaceRoot = '.',
  repoRealpath = null,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  expectedRunId = null,
  expectedLockToken = null,
  pidAliveImpl = null,
  processStartedAtImpl = null,
  nowMs = Date.now(),
  _reentry = 0,
} = {}) {
  const paths = await resolveRepoRunLockPaths({
    workspaceRoot,
    repoRealpath,
    repoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  const observed = await inspectActiveRunRecord(paths, { repoId, repoRealpath });
  if (!observed.exists) {
    return { ok: true, status: 'none', recovered: false, activeRun: null, paths };
  }
  if (expectedRunId !== null && expectedRunId !== undefined) {
    const extracted = observed.valid ? observed.record : parseExtractableActiveFields(observed.raw);
    if (extracted?.runId && extracted.runId !== expectedRunId) {
      return { ok: false, status: 'mismatch', recovered: false, code: 'RUN_ID_MISMATCH', paths };
    }
  }
  if (expectedLockToken !== null && expectedLockToken !== undefined) {
    const extracted = observed.valid ? observed.record : parseExtractableActiveFields(observed.raw);
    if (extracted?.lockToken && extracted.lockToken !== expectedLockToken) {
      return { ok: false, status: 'mismatch', recovered: false, code: 'LOCK_TOKEN_MISMATCH', paths };
    }
  }

  if (observed.status === 'valid') {
    const record = observed.record;
    const alive = await isActiveRunHolderAlive(record, { pidAliveImpl, processStartedAtImpl });
    if (alive) {
      return { ok: true, status: 'alive', recovered: false, activeRun: record, holderAlive: true, paths };
    }
    const mutex = await acquireExecutionMutex({
      runtimeDir: paths.runtimeDir,
      runId: record.runId,
      lockToken: record.lockToken,
      pidAliveImpl,
      processStartedAtImpl,
      timeoutMs: 0,
    });
    if (!mutex.acquired) {
      return { ok: false, status: 'busy', recovered: false, code: 'EXECUTION_MUTEX_BUSY', holder: mutex.holder || null, paths };
    }
    try {
      const latest = await inspectActiveRunRecord(paths, { repoId, repoRealpath });
      if (!latest.exists) return { ok: true, status: 'none', recovered: false, activeRun: null, paths };
      if (!latest.valid) {
        await releaseExecutionMutex({ runtimeDir: paths.runtimeDir, runId: record.runId, lockToken: record.lockToken });
        if (_reentry >= 2) return { ok: false, status: 'busy', recovered: false, code: 'ACTIVE_RUN_CHANGED_DURING_RECOVERY', paths };
        return await recoverActiveRun({
          workspaceRoot, repoRealpath, repoId, homeDir, runtimeBaseDir, runtimeDir,
          expectedRunId, expectedLockToken, pidAliveImpl, processStartedAtImpl, nowMs, _reentry: _reentry + 1,
        });
      }
      const latestRec = latest.record;
      // CAS：当前记录必须仍是先前观察到的同一 runId 与 lockToken
      if (latestRec.runId !== record.runId || latestRec.lockToken !== record.lockToken) {
        return { ok: false, status: 'mismatch', recovered: false, code: 'ACTIVE_RUN_CHANGED_DURING_RECOVERY', paths };
      }
      if (await isActiveRunHolderAlive(latestRec, { pidAliveImpl, processStartedAtImpl })) {
        return { ok: true, status: 'alive', recovered: false, activeRun: latestRec, holderAlive: true, paths };
      }
      const orphanRecord = await recordOrphanFailure({
        paths,
        orphanRecord: latestRec,
        nowMs,
        reason: 'CRASH_RECOVERED_DEAD_HOLDER',
      });
      const removeRes = await atomicUnlinkIfMatches(
        paths.activeRunFile,
        (cur) => cur.runId === record.runId && cur.lockToken === record.lockToken,
      );
      if (!removeRes.removed && removeRes.reason !== 'NOT_FOUND') {
        return { ok: false, status: 'mismatch', recovered: false, code: 'ACTIVE_RUN_CHANGED_DURING_RECOVERY', paths };
      }
      return {
        ok: true,
        status: 'recovered',
        recovered: true,
        activeRun: latestRec,
        orphanRunId: latestRec.runId,
        runRecord: orphanRecord,
        endSnapshotPreservedNull: reportEndSnapshotNull(orphanRecord),
        paths,
      };
    } finally {
      await releaseExecutionMutex({
        runtimeDir: paths.runtimeDir,
        runId: record.runId,
        lockToken: record.lockToken,
      }).catch(() => {});
    }
  }

  // 损坏/校验失败：先取得执行互斥排除存活持有者，取不到即禁止清理
  const extractionBefore = parseExtractableActiveFields(observed.raw);
  if (expectedRunId && extractionBefore.runId && extractionBefore.runId !== expectedRunId) {
    return { ok: false, status: 'mismatch', recovered: false, code: 'RUN_ID_MISMATCH', paths };
  }
  if (expectedLockToken && extractionBefore.lockToken && extractionBefore.lockToken !== expectedLockToken) {
    return { ok: false, status: 'mismatch', recovered: false, code: 'LOCK_TOKEN_MISMATCH', paths };
  }
  const probeToken = `recover-${randomUUID().slice(0, 8)}`;
  const probeRunId = extractionBefore.runId || `corrupt-${randomUUID().slice(0, 8)}`;
  const mutex = await acquireExecutionMutex({
    runtimeDir: paths.runtimeDir,
    runId: probeRunId,
    lockToken: probeToken,
    pidAliveImpl,
    processStartedAtImpl,
    timeoutMs: 0,
  });
  if (!mutex.acquired) {
    return {
      ok: false,
      status: 'busy',
      recovered: false,
      code: 'EXECUTION_MUTEX_BUSY',
      holder: mutex.holder || null,
      paths,
    };
  }
  try {
    const latest = await inspectActiveRunRecord(paths, { repoId, repoRealpath });
    if (!latest.exists) return { ok: true, status: 'none', recovered: false, activeRun: null, paths };
    if (latest.valid) {
      return { ok: true, status: 'became_valid', recovered: false, activeRun: latest.record, paths };
    }
    const extractionLatest = parseExtractableActiveFields(latest.raw);
    if (
      (extractionBefore.runId && extractionLatest.runId && extractionBefore.runId !== extractionLatest.runId)
      || (extractionBefore.lockToken && extractionLatest.lockToken && extractionBefore.lockToken !== extractionLatest.lockToken)
    ) {
      return { ok: false, status: 'mismatch', recovered: false, code: 'ACTIVE_RUN_CHANGED_DURING_RECOVERY', paths };
    }
    if (expectedRunId && extractionLatest.runId && extractionLatest.runId !== expectedRunId) {
      return { ok: false, status: 'mismatch', recovered: false, code: 'RUN_ID_MISMATCH', paths };
    }
    if (expectedLockToken && extractionLatest.lockToken && extractionLatest.lockToken !== expectedLockToken) {
      return { ok: false, status: 'mismatch', recovered: false, code: 'LOCK_TOKEN_MISMATCH', paths };
    }
    if (latest.raw !== observed.raw) {
      // 内容变化但无可比对 runId/lockToken 时中止清理，交由下一次恢复重新判定
      if (!extractionBefore.runId && !extractionBefore.lockToken) {
        return { ok: false, status: 'mismatch', recovered: false, code: 'ACTIVE_RUN_CHANGED_DURING_RECOVERY', paths };
      }
    }
    const backupFile = await backupCorruptActiveRun(paths, latest.raw);
    const recheck = await inspectActiveRunRecord(paths, { repoId, repoRealpath });
    const recheckFields = parseExtractableActiveFields(recheck.raw);
    if (
      (extractionLatest.runId && recheckFields.runId && extractionLatest.runId !== recheckFields.runId)
      || (extractionLatest.lockToken && recheckFields.lockToken && extractionLatest.lockToken !== recheckFields.lockToken)
    ) {
      return { ok: false, status: 'mismatch', recovered: false, code: 'ACTIVE_RUN_CHANGED_DURING_RECOVERY', backupFile, paths };
    }
    await unlink(paths.activeRunFile).catch((err) => {
      if (err?.code !== 'ENOENT') throw err;
    });
    return {
      ok: true,
      status: 'corrupt_cleaned',
      recovered: true,
      backupFile,
      parsedRunId: extractionLatest.runId,
      parsedLockToken: extractionLatest.lockToken,
      paths,
    };
  } finally {
    await releaseExecutionMutex({
      runtimeDir: paths.runtimeDir,
      runId: probeRunId,
      lockToken: probeToken,
    }).catch(() => {});
  }
}

function reportEndSnapshotNull(record) {
  if (!record) return true;
  return record.endSnapshot === null || record.endSnapshot === undefined;
}

export const recoverStaleActiveRun = recoverActiveRun;
export const cleanupCorruptActiveRun = recoverActiveRun;

/**
 * 仅允许持有同一 runId 与 lockToken 的进程删除/替换 active-run.json；不匹配一律拒绝。
 */
export async function releaseActiveRun({
  runtimeDir = null,
  repoRealpath = null,
  homeDir = null,
  runtimeBaseDir = null,
  runId,
  lockToken,
} = {}) {
  const paths = await resolveRepoRunLockPaths({ runtimeDir, repoRealpath, homeDir, runtimeBaseDir });
  const current = await inspectActiveRunRecord(paths);
  if (!current.exists) return { ok: true, released: false, reason: 'ACTIVE_RUN_ABSENT' };
  if (!current.valid) {
    return { ok: false, released: false, code: 'CORRUPT_ACTIVE_RUN_REQUIRES_RECOVERY', reason: 'CORRUPT' };
  }
  if (current.record.runId !== runId) {
    return { ok: false, released: false, code: 'RUN_ID_MISMATCH', reason: 'RUN_ID_MISMATCH' };
  }
  if (current.record.lockToken !== lockToken) {
    return { ok: false, released: false, code: 'LOCK_TOKEN_MISMATCH', reason: 'LOCK_TOKEN_MISMATCH' };
  }
  const res = await atomicUnlinkIfMatches(
    paths.activeRunFile,
    (cur) => cur.runId === runId && cur.lockToken === lockToken,
  );
  if (res.removed) return { ok: true, released: true };
  if (res.reason === 'NOT_FOUND') return { ok: true, released: false, reason: 'ACTIVE_RUN_ABSENT' };
  return { ok: false, released: false, code: 'ACTIVE_RUN_CHANGED_DURING_RELEASE', reason: res.reason };
}

export const removeActiveRun = releaseActiveRun;

export const recoverRepoActiveRun = recoverActiveRun;
export const releaseRepoActiveRun = releaseActiveRun;
