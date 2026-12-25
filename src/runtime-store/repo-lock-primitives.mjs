// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 仓库级锁底层原语：进程存活核验、按仓库隔离运行态路径、active-run 原子记录与执行互斥。

import { execFileSync } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeAtomicWithFsync } from './core.mjs';
import { resolveStudioRuntimeLayout } from './core.mjs';

export const ACTIVE_RUN_SCHEMA_VERSION = 1;
export const SUPPORTED_ACTIVE_RUN_SCHEMA_VERSIONS = Object.freeze([1, '1', '1.0']);
export const QUEUE_STATE_SCHEMA_VERSION = 1;
export const EXECUTION_LOCK_SCHEMA_VERSION = 1;
export const DEFAULT_QUEUE_MUTEX_TIMEOUT_MS = 5000;
export const DEFAULT_ACTIVE_RUN_KIND = 'cli_write';
export const DEFAULT_SESSION_MARKER = 'SKILL_FAMILY_STUDIO_SESSION=1';

const ACTIVE_RUN_REQUIRED_STRING_FIELDS = [
  'repoId', 'repoRealpath', 'runId', 'processStartedAt',
  'startedAt', 'state', 'kind', 'sessionMarker', 'lockToken',
];

const inProcessQueueChains = new Map();
const inProcessPumpPromises = new Map();

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * 读取操作系统记录的进程启动时间标识（Linux /proc/<pid>/stat 或 POSIX ps lstart）。
 * 仅用于与 processStartedAt 比对，绝不用于凭 mtime 抢占活跃锁。
 */
export function getProcessStartedAt(pid, { platform = process.platform } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const closeIdx = stat.lastIndexOf(')');
      if (closeIdx < 0) return null;
      const rest = stat.slice(closeIdx + 2).trim().split(/\s+/);
      const startTime = rest[19];
      return startTime ? `linux:${startTime}` : null;
    }
    if (platform === 'darwin' || platform === 'freebsd' || platform === 'openbsd') {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 2000,
      }).trim();
      return out ? `ps:${out.replace(/\s+/g, ' ')}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function getCurrentProcessStartedAt() {
  return getProcessStartedAt(process.pid) || `token:${process.pid}:${Date.now()}`;
}

function normalizePathForCompare(value) {
  const resolved = resolve(String(value || '.'));
  return resolved.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

export async function resolveRepoRunLockPaths({
  workspaceRoot = '.',
  repoRealpath = null,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
} = {}) {
  let resolvedRuntimeDir;
  if (runtimeDir) {
    resolvedRuntimeDir = resolve(String(runtimeDir));
  } else {
    const layout = await resolveStudioRuntimeLayout({
      workspaceRoot: repoRealpath || workspaceRoot,
      homeDir,
      runtimeBaseDir,
    });
    resolvedRuntimeDir = layout.runtimeDir;
  }
  const st = await lstat(resolvedRuntimeDir).catch(() => null);
  if (st?.isSymbolicLink()) {
    throw Object.assign(new Error(`运行态目录不得为符号链接：${resolvedRuntimeDir}`), { code: 'SYMLINK_FORBIDDEN' });
  }
  if (!st) await mkdir(resolvedRuntimeDir, { recursive: true });
  else if (!st.isDirectory()) throw new Error(`运行态路径不是目录：${resolvedRuntimeDir}`);
  const runRecordsDir = join(resolvedRuntimeDir, 'run-records');
  const rSt = await lstat(runRecordsDir).catch(() => null);
  if (!rSt) await mkdir(runRecordsDir, { recursive: true });
  return {
    runtimeDir: resolvedRuntimeDir,
    repoId: repoId || null,
    activeRunFile: join(resolvedRuntimeDir, 'active-run.json'),
    activeRunBackupPrefix: 'active-run.corrupt.',
    executionMutexFile: join(resolvedRuntimeDir, 'execution.lock'),
    executionReclaimFile: join(resolvedRuntimeDir, 'execution.lock.reclaim'),
    queueStateFile: join(resolvedRuntimeDir, 'run-queue.json'),
    queueStateMutexFile: join(resolvedRuntimeDir, 'queue-state.lock'),
    queueStateMutexReclaimFile: join(resolvedRuntimeDir, 'queue-state.lock.reclaim'),
    runRecordsDir,
    guardAuditFile: join(resolvedRuntimeDir, 'guard-audit.jsonl'),
    agentsMdLockFile: join(resolvedRuntimeDir, 'agents-md.lock'),
    rescueWindowFile: join(resolvedRuntimeDir, 'rescue-window.json'),
    guardStateFile: join(resolvedRuntimeDir, 'guard-state.json'),
  };
}

export function validateActiveRunRecord(record, { repoId = null, repoRealpath = null } = {}) {
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { valid: false, errors: ['NOT_OBJECT'] };
  }
  if (!SUPPORTED_ACTIVE_RUN_SCHEMA_VERSIONS.includes(record.schemaVersion)) {
    errors.push('UNSUPPORTED_SCHEMA_VERSION');
  }
  for (const field of ACTIVE_RUN_REQUIRED_STRING_FIELDS) {
    if (typeof record[field] !== 'string' || record[field].trim().length === 0) {
      errors.push(`INVALID_${field.toUpperCase()}`);
    }
  }
  if (!Number.isInteger(record.pid) || record.pid <= 0) errors.push('INVALID_PID');
  if (typeof record.lockToken === 'string' && record.lockToken.length < 1) errors.push('INVALID_LOCK_TOKEN');
  if (repoId && record.repoId !== repoId) errors.push('REPO_ID_MISMATCH');
  if (
    repoRealpath
    && (typeof record.repoRealpath !== 'string'
      || normalizePathForCompare(record.repoRealpath) !== normalizePathForCompare(repoRealpath))
  ) {
    errors.push('REPO_REALPATH_MISMATCH');
  }
  return { valid: errors.length === 0, errors };
}

export async function inspectActiveRunRecord(paths, { repoId = null, repoRealpath = null } = {}) {
  let raw;
  try {
    raw = await readFile(paths.activeRunFile, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, valid: false, raw: null, record: null, errors: ['NOT_FOUND'], status: 'none' };
    }
    return { exists: true, valid: false, raw: null, record: null, errors: ['READ_FAILED'], status: 'corrupt' };
  }
  let parsed = null;
  let parseError = null;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    parseError = err?.message || 'JSON_PARSE_ERROR';
  }
  if (parseError) {
    return { exists: true, valid: false, raw, record: null, errors: ['INVALID_JSON'], parseError, status: 'corrupt' };
  }
  const check = validateActiveRunRecord(parsed, { repoId, repoRealpath });
  if (!check.valid) {
    const hasMismatchOnly = check.errors.every((code) => code === 'REPO_ID_MISMATCH' || code === 'REPO_REALPATH_MISMATCH');
    return {
      exists: true,
      valid: false,
      raw,
      record: parsed,
      errors: check.errors,
      status: hasMismatchOnly ? 'mismatch' : 'corrupt',
    };
  }
  return { exists: true, valid: true, raw, record: parsed, errors: [], status: 'valid' };
}

export async function readActiveRun({ runtimeDir } = {}) {
  const paths = runtimeDir && runtimeDir.activeRunFile ? runtimeDir : await resolveRepoRunLockPaths({ runtimeDir });
  const info = await inspectActiveRunRecord(paths);
  return info.valid ? info.record : null;
}

export async function writeActiveRun({ runtimeDir, record }) {
  const paths = runtimeDir && runtimeDir.activeRunFile ? runtimeDir : await resolveRepoRunLockPaths({ runtimeDir });
  const check = validateActiveRunRecord(record);
  if (!check.valid) {
    throw Object.assign(new Error(`非法的 active-run 记录：${check.errors.join(', ')}`), {
      code: 'INVALID_ACTIVE_RUN_RECORD',
      errors: check.errors,
    });
  }
  await writeAtomicWithFsync(paths.activeRunFile, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: paths.runtimeDir,
    mode: 0o600,
  });
  return record;
}

export async function isActiveRunHolderAlive(record, {
  pidAliveImpl = null,
  processStartedAtImpl = null,
} = {}) {
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) return false;
  const alive = typeof pidAliveImpl === 'function'
    ? Boolean(pidAliveImpl(record.pid))
    : isPidAlive(record.pid);
  if (!alive) return false;
  if (typeof processStartedAtImpl === 'function') {
    const observed = processStartedAtImpl(record.pid);
    if (observed) {
      const recorded = String(record.processStartedAt || '');
      return recorded === String(observed);
    }
    return true;
  }
  const recorded = String(record.processStartedAt || '');
  // 仅当记录使用本模块操作系统启动时间格式时才做 PID 复用比对；其他格式保守视为存活，绝不误抢占。
  if (/^(?:linux:|ps:)/.test(recorded)) {
    const osStart = getProcessStartedAt(record.pid);
    if (osStart && osStart !== recorded) return false;
  }
  return true;
}

export async function readJsonFileRaw(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    try {
      return { exists: true, raw, parsed: JSON.parse(raw), parseError: null };
    } catch (err) {
      return { exists: true, raw, parsed: null, parseError: err?.message || 'INVALID_JSON' };
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, raw: null, parsed: null, parseError: null };
    return { exists: true, raw: null, parsed: null, parseError: err?.message || 'READ_FAILED' };
  }
}

export async function createExclusiveLockFile(lockFile, payload) {
  await mkdir(resolve(lockFile, '..'), { recursive: true });
  let fh = null;
  try {
    fh = await open(lockFile, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    await fh.writeFile(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await fh.sync();
    await fh.close();
    fh = null;
    return true;
  } catch (err) {
    if (fh) await fh.close().catch(() => {});
    if (err?.code === 'EEXIST') return false;
    throw err;
  }
}

export async function atomicUnlinkIfMatches(filePath, matcher) {
  const current = await readJsonFileRaw(filePath);
  if (!current.exists) return { removed: false, reason: 'NOT_FOUND' };
  if (!current.parsed || typeof current.parsed !== 'object') {
    return { removed: false, reason: 'CORRUPT' };
  }
  if (!matcher(current.parsed)) return { removed: false, reason: 'MISMATCH', current: current.parsed };
  try {
    await unlink(filePath);
    return { removed: true };
  } catch (err) {
    if (err?.code === 'ENOENT') return { removed: false, reason: 'NOT_FOUND' };
    throw err;
  }
}

function lockHolderPayload({ runId, lockToken, pid = process.pid, processStartedAt, acquiredAt = new Date().toISOString() }) {
  return {
    schemaVersion: EXECUTION_LOCK_SCHEMA_VERSION,
    runId,
    lockToken,
    pid,
    processStartedAt: processStartedAt || getCurrentProcessStartedAt(),
    acquiredAt,
  };
}

export function lockHolderAlive(payload, opts = {}) {
  if (!payload || typeof payload !== 'object') return false;
  const pidAliveImpl = opts.pidAliveImpl || null;
  const processStartedAtImpl = opts.processStartedAtImpl || null;
  const alive = typeof pidAliveImpl === 'function'
    ? Boolean(pidAliveImpl(payload.pid))
    : isPidAlive(payload.pid);
  if (!alive) return false;
  if (typeof processStartedAtImpl === 'function') {
    const observed = processStartedAtImpl(payload.pid);
    if (observed) return String(payload.processStartedAt || '') === String(observed);
    return true;
  }
  const recorded = String(payload.processStartedAt || '');
  if (/^(?:linux:|ps:)/.test(recorded)) {
    const osStart = getProcessStartedAt(payload.pid);
    if (osStart && osStart !== recorded) return false;
  }
  return true;
}

/**
 * 取得仓库执行互斥（长周期，由当前执行者持续持有至释放或清理完成）。
 * 优先通过原子独占文件与持有者进程身份校验实现；存活持有者即使 mtime 陈旧也绝不抢占。
 */
export async function acquireExecutionMutex({
  runtimeDir,
  runId,
  lockToken,
  pid = process.pid,
  processStartedAt = null,
  acquiredAt = new Date().toISOString(),
  timeoutMs = 0,
  pollIntervalMs = 25,
  pidAliveImpl = null,
  processStartedAtImpl = null,
} = {}) {
  const paths = runtimeDir && runtimeDir.executionMutexFile ? runtimeDir : await resolveRepoRunLockPaths({ runtimeDir });
  const payload = lockHolderPayload({ runId, lockToken, pid, processStartedAt, acquiredAt });
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  while (true) {
    if (await createExclusiveLockFile(paths.executionMutexFile, payload)) {
      return {
        acquired: true,
        holder: payload,
        paths,
        release: () => releaseExecutionMutex({
          runtimeDir: paths.runtimeDir,
          runId,
          lockToken,
        }),
      };
    }
    const current = await readJsonFileRaw(paths.executionMutexFile);
    if (!current.exists) continue;
    const holder = current.parsed;
    const alive = current.parseError ? true : lockHolderAlive(holder, { pidAliveImpl, processStartedAtImpl });
    if (alive) {
      if (Date.now() < deadline) {
        await sleep(pollIntervalMs);
        continue;
      }
      return { acquired: false, busy: true, holder: holder || null, paths };
    }
    // 持有者已确认死亡：通过 reclaim 独占文件串行化清理，并 CAS 校验当前锁仍为同一持有者
    if (await createExclusiveLockFile(paths.executionReclaimFile, { pid: process.pid, acquiredAt: new Date().toISOString() })) {
      try {
        const latest = await readJsonFileRaw(paths.executionMutexFile);
        if (latest.exists && latest.parsed && !lockHolderAlive(latest.parsed, { pidAliveImpl, processStartedAtImpl })) {
          if (
            latest.parsed.runId === holder?.runId
            && latest.parsed.lockToken === holder?.lockToken
          ) {
            await unlink(paths.executionMutexFile).catch((err) => {
              if (err?.code !== 'ENOENT') throw err;
            });
          }
        }
      } finally {
        await unlink(paths.executionReclaimFile).catch(() => {});
      }
    }
    if (Date.now() > deadline + 2000) {
      return { acquired: false, busy: true, holder: holder || null, paths };
    }
    await sleep(10);
  }
}

export async function releaseExecutionMutex({ runtimeDir, runId, lockToken } = {}) {
  const paths = runtimeDir && runtimeDir.executionMutexFile ? runtimeDir : await resolveRepoRunLockPaths({ runtimeDir });
  const res = await atomicUnlinkIfMatches(
    paths.executionMutexFile,
    (holder) => holder.runId === runId && holder.lockToken === lockToken,
  );
  if (res.removed) return { ok: true, released: true };
  if (res.reason === 'NOT_FOUND') return { ok: true, released: false, reason: 'NOT_FOUND' };
  if (res.reason === 'MISMATCH') {
    return { ok: false, released: false, code: 'LOCK_TOKEN_MISMATCH', reason: 'MISMATCH' };
  }
  return { ok: false, released: false, code: 'CORRUPT_LOCK_HOLDER', reason: res.reason };
}

