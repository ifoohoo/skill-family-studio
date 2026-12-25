// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 按 runId 持久化的受控运行记录（run-records/<runId>.json）与终态保留策略。

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { canonicalJson, canonicalSha256Hex, sha256Hex } from './canonical-json.mjs';
import { assertSafePathWithinBase, writeAtomicWithFsync } from './core.mjs';

export const RUN_RECORD_SCHEMA_VERSION = 1;
export const DEFAULT_TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const TERMINAL_RUN_STATUSES = Object.freeze(['succeeded', 'failed', 'canceled']);
export const RUN_STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'canceled']);
export const ALLOWED_RUN_PARAM_KEYS = Object.freeze([
  'stage',
  'mode',
  'promptRef',
  'kind',
  'hostId',
  'toolProfile',
  'modelId',
  'sessionId',
  'action',
  'title',
  'reason',
  'target',
  'paths',
  'sliceId',
  'repoId',
  'track',
]);

const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export function assertSafeRunId(runId) {
  const value = typeof runId === 'string' ? runId.trim() : '';
  if (!value || !SAFE_RUN_ID_RE.test(value) || value.includes('..')) {
    const err = new Error(`非法的 runId：${String(runId ?? '')}`);
    err.code = 'INVALID_RUN_ID';
    err.statusCode = 400;
    throw err;
  }
  return value;
}

export function generateRunId(prefix = 'run') {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

export function sanitizeRunParams(params) {
  const out = {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) return out;
  for (const key of ALLOWED_RUN_PARAM_KEYS) {
    if (!Object.hasOwn(params, key)) continue;
    const value = params[key];
    if (value === undefined) continue;
    if (
      value === null
      || typeof value === 'string'
      || typeof value === 'number'
      || typeof value === 'boolean'
      || (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number'))
    ) {
      out[key] = value;
    }
  }
  return out;
}

export function computeParamsDigest(params) {
  return canonicalSha256Hex(sanitizeRunParams(params));
}

export function getRunRecordsDir(runtimeDir) {
  return join(resolve(String(runtimeDir)), 'run-records');
}

export function getRunRecordPath(runtimeDir, runId) {
  const safeId = assertSafeRunId(runId);
  return join(getRunRecordsDir(runtimeDir), `${safeId}.json`);
}

function normalizeOptions(arg1, arg2) {
  if (arg1 && typeof arg1 === 'object' && !Array.isArray(arg1)) return arg1;
  return { runtimeDir: arg1, runId: arg2 };
}

async function ensureRuntimeDir(runtimeDir) {
  const dir = resolve(String(runtimeDir));
  const st = await lstat(dir).catch(() => null);
  if (st?.isSymbolicLink()) {
    const err = new Error(`运行态目录不得为符号链接：${dir}`);
    err.code = 'SYMLINK_FORBIDDEN';
    throw err;
  }
  if (!st) await mkdir(dir, { recursive: true });
  else if (!st.isDirectory()) throw new Error(`运行态路径不是目录：${dir}`);
  const recordsDir = join(dir, 'run-records');
  const rSt = await lstat(recordsDir).catch(() => null);
  if (rSt?.isSymbolicLink()) {
    const err = new Error(`运行记录目录不得为符号链接：${recordsDir}`);
    err.code = 'SYMLINK_FORBIDDEN';
    throw err;
  }
  if (!rSt) await mkdir(recordsDir, { recursive: true });
  else if (!rSt.isDirectory()) throw new Error(`运行记录路径不是目录：${recordsDir}`);
  return { runtimeDir: dir, recordsDir };
}

export function isTerminalRunStatus(status) {
  return TERMINAL_RUN_STATUSES.includes(status);
}

export function computeRetentionUntil(record, nowMs = Date.now()) {
  if (!isTerminalRunStatus(record?.status)) return null;
  const retentionMs = Number.isFinite(record?.terminalRetentionMs) && record.terminalRetentionMs > 0
    ? record.terminalRetentionMs
    : DEFAULT_TERMINAL_RETENTION_MS;
  const finishedMs = Date.parse(String(record?.finishedAt || record?.endedAt || ''));
  const baseMs = Number.isFinite(finishedMs) ? finishedMs : nowMs;
  return new Date(baseMs + retentionMs).toISOString();
}

export async function readRunRecord(arg1, arg2) {
  const opts = normalizeOptions(arg1, arg2);
  const { runtimeDir } = await ensureRuntimeDir(opts.runtimeDir);
  const runId = assertSafeRunId(opts.runId);
  const filePath = getRunRecordPath(runtimeDir, runId);
  await assertSafePathWithinBase(runtimeDir, filePath);
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error(`运行记录不是对象：${runId}`), { code: 'INVALID_RUN_RECORD' });
  }
  return parsed;
}

export async function readRunRecordSafe(arg1, arg2) {
  try {
    return await readRunRecord(arg1, arg2);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    return null;
  }
}

export async function writeRunRecord(arg1, arg2) {
  const opts = normalizeOptions(arg1, arg2);
  const record = opts.record || arg2?.record || opts;
  const { runtimeDir } = await ensureRuntimeDir(opts.runtimeDir);
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('writeRunRecord requires a record object');
  }
  const runId = assertSafeRunId(record.runId);
  const nowIso = new Date().toISOString();
  const status = typeof record.status === 'string' ? record.status : 'queued';
  const normalized = {
    ...record,
    schemaVersion: RUN_RECORD_SCHEMA_VERSION,
    runId,
    status,
    idempotencyKey: typeof record.idempotencyKey === 'string' && record.idempotencyKey.trim()
      ? record.idempotencyKey.trim()
      : null,
    paramsDigest: typeof record.paramsDigest === 'string' && record.paramsDigest.trim()
      ? record.paramsDigest
      : computeParamsDigest(record.params || {}),
    params: sanitizeRunParams(record.params || {}),
    queuedAt: record.queuedAt ?? nowIso,
    startedAt: record.startedAt ?? null,
    finishedAt: record.finishedAt ?? null,
    endedAt: record.endedAt ?? record.finishedAt ?? null,
    canceledAt: record.canceledAt ?? null,
    startSnapshot: record.startSnapshot ?? null,
    endSnapshot: record.endSnapshot ?? null,
    terminalResult: record.terminalResult ?? null,
    error: record.error ?? null,
    crashRecoveryReason: record.crashRecoveryReason ?? null,
    recoveredFromActiveRun: record.recoveredFromActiveRun === true,
    terminalRetentionMs: Number.isFinite(record.terminalRetentionMs) && record.terminalRetentionMs > 0
      ? record.terminalRetentionMs
      : DEFAULT_TERMINAL_RETENTION_MS,
    retentionUntil: record.retentionUntil ?? null,
    updatedAt: nowIso,
  };
  if (isTerminalRunStatus(normalized.status)) {
    normalized.endedAt = normalized.finishedAt || normalized.endedAt || nowIso;
    normalized.finishedAt = normalized.finishedAt || normalized.endedAt;
    normalized.retentionUntil = computeRetentionUntil(normalized, Date.now());
  }
  const filePath = getRunRecordPath(runtimeDir, runId);
  await assertSafePathWithinBase(runtimeDir, filePath);
  await writeAtomicWithFsync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, {
    baseDir: runtimeDir,
    mode: 0o600,
  });
  return normalized;
}

export async function createQueuedRunRecord({
  runtimeDir,
  repoId,
  repoRealpath,
  runId = null,
  idempotencyKey = null,
  params = {},
  kind = 'cli_write',
  queuedAt = new Date().toISOString(),
  terminalRetentionMs = DEFAULT_TERMINAL_RETENTION_MS,
  lockToken = null,
} = {}) {
  const finalRunId = runId ? assertSafeRunId(runId) : generateRunId();
  const record = {
    schemaVersion: RUN_RECORD_SCHEMA_VERSION,
    runId: finalRunId,
    repoId: String(repoId || ''),
    repoRealpath: String(repoRealpath || ''),
    kind: String(kind || 'cli_write'),
    idempotencyKey: typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : null,
    paramsDigest: computeParamsDigest(params),
    params: sanitizeRunParams(params),
    status: 'queued',
    queuedAt,
    startedAt: null,
    finishedAt: null,
    endedAt: null,
    canceledAt: null,
    startSnapshot: null,
    endSnapshot: null,
    terminalResult: null,
    error: null,
    crashRecoveryReason: null,
    recoveredFromActiveRun: false,
    terminalRetentionMs: Number.isFinite(terminalRetentionMs) && terminalRetentionMs > 0
      ? terminalRetentionMs
      : DEFAULT_TERMINAL_RETENTION_MS,
    retentionUntil: null,
    lockToken,
  };
  return await writeRunRecord({ runtimeDir, record });
}

export async function updateRunRecord(arg1, arg2) {
  const opts = normalizeOptions(arg1, arg2);
  const patch = arg2?.patch ?? opts.patch ?? {};
  const current = await readRunRecord(opts);
  const next = {
    ...current,
    ...patch,
    schemaVersion: RUN_RECORD_SCHEMA_VERSION,
    runId: current.runId,
    repoId: patch.repoId ?? current.repoId,
    repoRealpath: patch.repoRealpath ?? current.repoRealpath,
  };
  return await writeRunRecord({ runtimeDir: opts.runtimeDir, record: next });
}

export async function listRunRecords({ runtimeDir } = {}) {
  const { runtimeDir: dir, recordsDir } = await ensureRuntimeDir(runtimeDir);
  const ents = await readdir(recordsDir, { withFileTypes: true }).catch(() => []);
  const records = [];
  for (const ent of ents) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const runId = ent.name.slice(0, -5);
    try {
      const record = await readRunRecord({ runtimeDir: dir, runId });
      if (record && typeof record === 'object') records.push(record);
    } catch {
      // 忽略无法解析的单条运行记录，不阻塞状态查询与恢复
    }
  }
  records.sort((a, b) => String(a.runId).localeCompare(String(b.runId)));
  return records;
}

export function isRecordRetained(record, nowMs = Date.now()) {
  if (!record || !isTerminalRunStatus(record.status)) return true;
  const retentionMs = Number.isFinite(record.terminalRetentionMs) && record.terminalRetentionMs > 0
    ? record.terminalRetentionMs
    : DEFAULT_TERMINAL_RETENTION_MS;
  const finishedMs = Date.parse(String(record.finishedAt || record.endedAt || ''));
  if (!Number.isFinite(finishedMs)) return true;
  const untilMs = Date.parse(String(record.retentionUntil || ''));
  if (Number.isFinite(untilMs)) return nowMs <= untilMs;
  return nowMs <= finishedMs + retentionMs;
}

export async function findRunRecordByIdempotencyKey({
  runtimeDir,
  idempotencyKey,
  nowMs = Date.now(),
} = {}) {
  const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  if (!key) return null;
  const records = await listRunRecords({ runtimeDir });
  const matches = records.filter(
    (rec) => rec && rec.idempotencyKey === key && isRecordRetained(rec, nowMs),
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const aMs = Date.parse(String(a.queuedAt || '')) || 0;
    const bMs = Date.parse(String(b.queuedAt || '')) || 0;
    if (aMs !== bMs) return bMs - aMs;
    return String(b.runId).localeCompare(String(a.runId));
  });
  return matches[0];
}

export async function pruneExpiredRunRecords({
  runtimeDir,
  nowMs = Date.now(),
  retentionMs = null,
} = {}) {
  const { runtimeDir: dir } = await ensureRuntimeDir(runtimeDir);
  const records = await listRunRecords({ runtimeDir: dir });
  const removedRunIds = [];
  for (const record of records) {
    if (!isTerminalRunStatus(record.status)) continue;
    const effectiveRetention = Number.isFinite(retentionMs) && retentionMs > 0
      ? retentionMs
      : (Number.isFinite(record.terminalRetentionMs) && record.terminalRetentionMs > 0
        ? record.terminalRetentionMs
        : DEFAULT_TERMINAL_RETENTION_MS);
    const finishedMs = Date.parse(String(record.finishedAt || record.endedAt || ''));
    if (!Number.isFinite(finishedMs)) continue;
    if (nowMs <= finishedMs + effectiveRetention) continue;
    try {
      await unlink(getRunRecordPath(dir, record.runId));
      removedRunIds.push(record.runId);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  return { removedRunIds, removedCount: removedRunIds.length };
}

export function runRecordFileName(runId) {
  return `${assertSafeRunId(runId)}.json`;
}

export function digestRunRecord(record) {
  return sha256Hex(Buffer.from(canonicalJson(record), 'utf8'));
}

export const readRunRecords = listRunRecords;
export const pruneRunRecords = pruneExpiredRunRecords;
