// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-20261225-2
// CHG-V020-02 持久化轮次幂等与失败重派去重账本（仓外运行目录 turn-dedup.json，原子写入、24h TTL、跨重启有效）。

import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertSafePathWithinBase,
  enqueueForRoot,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';

export const TURN_DEDUP_FILENAME = 'turn-dedup.json';
export const TURN_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
export const RETRYABLE_TERMINAL_STATES = new Set(['failed', 'interrupted', 'timeout', 'aborted']);

function canonicalizeValue(val) {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  if (typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      const v = val[k];
      if (v !== undefined) out[k] = canonicalizeValue(v);
    }
    return out;
  }
  return val;
}

export function computeTurnPayloadHash(payload = {}) {
  const canonical = canonicalizeValue({
    sessionId: payload.sessionId || null,
    repoId: payload.repoId || null,
    hostId: payload.hostId || 'auto',
    modelId: payload.modelId || null,
    role: payload.role || null,
    dispatchTier: payload.dispatchTier || null,
    toolProfile: payload.toolProfile || null,
    message: String(payload.message ?? ''),
    sampleText: String(payload.sampleText ?? ''),
    mentions: Array.isArray(payload.mentions) ? payload.mentions : [],
    attachmentRefs: Array.isArray(payload.attachmentRefs) ? payload.attachmentRefs : [],
  });
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function makeEmptyLedger(rootDigest) {
  return {
    schemaVersion: 1,
    rootDigest,
    updatedAt: new Date().toISOString(),
    entries: {},
    retryIndex: {},
  };
}

function pruneAndHealLedger(raw, rootDigest, { currentBootId = null, nowMs = Date.now(), ttlMs = TURN_DEDUP_TTL_MS } = {}) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : makeEmptyLedger(rootDigest);
  const rawEntries = base.entries && typeof base.entries === 'object' && !Array.isArray(base.entries)
    ? base.entries
    : {};
  const rawRetryIndex = base.retryIndex && typeof base.retryIndex === 'object' && !Array.isArray(base.retryIndex)
    ? base.retryIndex
    : {};
  const entries = {};
  let mutated = false;

  for (const [tid, entry] of Object.entries(rawEntries)) {
    if (!entry || typeof entry !== 'object') {
      mutated = true;
      continue;
    }
    const createdAtMs = Number(entry.createdAtMs) || 0;
    if (nowMs - createdAtMs > ttlMs) {
      mutated = true;
      continue;
    }
    let nextEntry = entry;
    if (
      currentBootId
      && entry.status === 'running'
      && entry.bootId
      && entry.bootId !== currentBootId
    ) {
      nextEntry = {
        ...entry,
        status: 'interrupted',
        updatedAtMs: nowMs,
      };
      mutated = true;
    }
    entries[tid] = nextEntry;
  }

  const retryIndex = {};
  for (const [origTid, retryTid] of Object.entries(rawRetryIndex)) {
    if (typeof retryTid === 'string' && entries[retryTid]) {
      retryIndex[origTid] = retryTid;
    } else {
      mutated = true;
    }
  }

  return {
    mutated,
    ledger: {
      schemaVersion: 1,
      rootDigest: rootDigest || base.rootDigest || '',
      updatedAt: new Date(nowMs).toISOString(),
      entries,
      retryIndex,
    },
  };
}

async function readLedgerRaw(layout, { currentBootId = null, nowMs = Date.now(), ttlMs = TURN_DEDUP_TTL_MS } = {}) {
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.runtimeDir, TURN_DEDUP_FILENAME));
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error('去重账本 turn-dedup.json 禁止为符号链接。'), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    if (!st.isFile()) return { filePath, ledger: makeEmptyLedger(layout.rootDigest), mutated: false };
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    const { ledger, mutated } = pruneAndHealLedger(parsed, layout.rootDigest, { currentBootId, nowMs, ttlMs });
    return { filePath, ledger, mutated };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { filePath, ledger: makeEmptyLedger(layout.rootDigest), mutated: false };
    }
    if (err?.statusCode) throw err;
    return { filePath, ledger: makeEmptyLedger(layout.rootDigest), mutated: false };
  }
}

async function writeLedgerAtomic(layout, filePath, ledger) {
  await mkdir(layout.runtimeDir, { recursive: true });
  await writeAtomicWithFsync(filePath, `${JSON.stringify(ledger, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
}

export async function readTurnDedupLedger({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  currentBootId = null,
  nowMs = Date.now(),
  ttlMs = TURN_DEDUP_TTL_MS,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const { ledger } = await readLedgerRaw(layout, { currentBootId, nowMs, ttlMs });
  return ledger;
}

/**
 * 在同仓原子互斥下执行 turnId / retryOf 幂等判定与单次派发登记。
 */
export async function dispatchWithTurnDedup({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  turnId = null,
  retryOf = null,
  payloadHash,
  bootId = null,
  nowMs = Date.now(),
  ttlMs = TURN_DEDUP_TTL_MS,
  dispatchFn,
} = {}) {
  const cleanTurnId = typeof turnId === 'string' ? turnId.trim().slice(0, 160) : '';
  const cleanRetryOf = typeof retryOf === 'string' ? retryOf.trim().slice(0, 160) : '';

  if (!cleanTurnId) {
    if (cleanRetryOf) {
      throw Object.assign(new Error('携带 retryOf 重派时必须提供新的 turnId。'), {
        statusCode: 400,
        code: 'TURN_ID_REQUIRED_FOR_RETRY',
      });
    }
    const dispatched = await dispatchFn();
    return { deduplicated: false, result: dispatched };
  }
  if (cleanRetryOf && cleanRetryOf === cleanTurnId) {
    throw Object.assign(new Error('retryOf 重派必须生成新的 turnId，禁止复用原失败 turnId。'), {
      statusCode: 409,
      code: 'RETRY_MUST_USE_NEW_TURN_ID',
    });
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(`turn-dedup:${layout.rootDigest}`, async () => {
    const { filePath, ledger, mutated } = await readLedgerRaw(layout, { currentBootId: bootId, nowMs, ttlMs });

    const existing = ledger.entries[cleanTurnId] || null;
    if (existing) {
      if (mutated) await writeLedgerAtomic(layout, filePath, ledger);
      if (existing.payloadHash !== payloadHash) {
        throw Object.assign(
          new Error(`同一 turnId（${cleanTurnId}）对应不同请求载荷，已拒绝重复派发。`),
          {
            statusCode: 409,
            code: 'TURN_ID_PAYLOAD_MISMATCH',
            turnId: cleanTurnId,
          },
        );
      }
      return {
        deduplicated: true,
        turnId: cleanTurnId,
        retryOf: existing.retryOf || null,
        existingStatus: existing.status,
        result: {
          ...(existing.result || {}),
          turnId: cleanTurnId,
          ...(existing.retryOf ? { retryOf: existing.retryOf } : {}),
          deduplicated: true,
          dedupStatus: existing.status,
        },
      };
    }

    if (cleanRetryOf) {
      const existingRetryTid = ledger.retryIndex[cleanRetryOf];
      if (existingRetryTid && ledger.entries[existingRetryTid]) {
        if (mutated) await writeLedgerAtomic(layout, filePath, ledger);
        const retryEntry = ledger.entries[existingRetryTid];
        return {
          deduplicated: true,
          turnId: existingRetryTid,
          retryOf: cleanRetryOf,
          existingStatus: retryEntry.status,
          result: {
            ...(retryEntry.result || {}),
            turnId: existingRetryTid,
            retryOf: cleanRetryOf,
            deduplicated: true,
            dedupStatus: retryEntry.status,
          },
        };
      }
      const orig = ledger.entries[cleanRetryOf] || null;
      if (!orig) {
        throw Object.assign(
          new Error(`未在 24 小时去重账本中找到 retryOf 指向的原轮次：${cleanRetryOf}。`),
          {
            statusCode: 404,
            code: 'RETRY_OF_NOT_FOUND',
            retryOf: cleanRetryOf,
          },
        );
      }
      if (!RETRYABLE_TERMINAL_STATES.has(orig.status)) {
        throw Object.assign(
          new Error(`原轮次 ${cleanRetryOf} 当前状态为 ${orig.status}（非失败/中断终态），禁止通过 retryOf 重派。`),
          {
            statusCode: 409,
            code: 'RETRY_OF_NOT_TERMINAL_FAILURE',
            retryOf: cleanRetryOf,
            origStatus: orig.status,
          },
        );
      }
    }

    const dispatched = await dispatchFn();
    const recordResult = {
      ...(dispatched && typeof dispatched === 'object' ? dispatched : {}),
      turnId: cleanTurnId,
      ...(cleanRetryOf ? { retryOf: cleanRetryOf } : {}),
    };
    ledger.entries[cleanTurnId] = {
      turnId: cleanTurnId,
      retryOf: cleanRetryOf || null,
      payloadHash,
      bootId: bootId || null,
      status: 'running',
      result: recordResult,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    if (cleanRetryOf) {
      ledger.retryIndex[cleanRetryOf] = cleanTurnId;
    }
    ledger.updatedAt = new Date(nowMs).toISOString();
    await writeLedgerAtomic(layout, filePath, ledger);

    return {
      deduplicated: false,
      turnId: cleanTurnId,
      retryOf: cleanRetryOf || null,
      result: recordResult,
    };
  });
}

export async function updateTurnDedupStatus({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  turnId = null,
  status = 'completed',
  nowMs = Date.now(),
  ttlMs = TURN_DEDUP_TTL_MS,
} = {}) {
  const cleanTurnId = typeof turnId === 'string' ? turnId.trim() : '';
  if (!cleanTurnId) return null;
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(`turn-dedup:${layout.rootDigest}`, async () => {
    const { filePath, ledger } = await readLedgerRaw(layout, { nowMs, ttlMs });
    const entry = ledger.entries[cleanTurnId];
    if (!entry) return null;
    entry.status = String(status || 'completed');
    entry.updatedAtMs = nowMs;
    ledger.updatedAt = new Date(nowMs).toISOString();
    await writeLedgerAtomic(layout, filePath, ledger);
    return entry;
  });
}
