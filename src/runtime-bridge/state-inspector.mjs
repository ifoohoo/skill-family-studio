// @feature STU003
// 只读巡检 state-store 哈希链、排他锁文件雷达与子进程监督信封

import { readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { digestDocument } from 'skill-family-contracts';
import {
  PROCESS_STATUSES,
  STATE_GENESIS_DIGEST,
  inspectFilesystemLock,
  inspectStateStoreLock,
} from 'skill-family-harness-node';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  DEFAULT_LOCK_WARN_MS,
  safeJson,
  safeLstat,
  shortDisplayPath,
  walkBounded,
} from './shared.mjs';

export async function inspectStateStoreReadOnly(stateDir, { lockWarnMs = DEFAULT_LOCK_WARN_MS, nowMs = Date.now() } = {}) {
  if (!stateDir) return null;
  const st = await safeLstat(stateDir);
  if (!st?.isDirectory()) {
    return {
      path: stateDir,
      displayPath: shortDisplayPath(stateDir),
      exists: false,
      isStateStore: false,
      integrity: 'MISSING',
      integrityError: null,
      lastSequence: 0,
      headDigest: STATE_GENESIS_DIGEST,
      fencing: 0,
      writerLock: null,
      hasActiveMutation: false,
      hasActiveRecovery: false,
      snapshotsCount: 0,
      events: [],
    };
  }
  const dir = await realpath(stateDir).catch(() => stateDir);
  const headJson = await safeJson(join(dir, 'chain-head.json'));
  const fencingJson = await safeJson(join(dir, 'fencing.json'));
  const evDir = await safeLstat(join(dir, 'events'));
  const snapshotsDir = await safeLstat(join(dir, 'snapshots'));
  const mutationLockStat = await safeLstat(join(dir, 'writer-mutation.lock'));
  const recoveryLockStat = await safeLstat(join(dir, 'writer-recovery.lock'));

  if (!headJson.ok && !evDir?.isDirectory()) {
    return {
      path: dir,
      displayPath: shortDisplayPath(dir),
      exists: true,
      isStateStore: false,
      integrity: 'NOT_STORE',
      integrityError: null,
      lastSequence: 0,
      headDigest: STATE_GENESIS_DIGEST,
      fencing: 0,
      writerLock: null,
      hasActiveMutation: false,
      hasActiveRecovery: false,
      snapshotsCount: 0,
      events: [],
    };
  }

  let writerLock = null;
  try {
    const lk = await inspectStateStoreLock(dir);
    if (lk?.locked) {
      const ageMs = Math.max(0, nowMs - Date.parse(lk.acquiredAt));
      writerLock = { ...lk, ageMs, isStaleWarning: ageMs >= lockWarnMs };
    }
  } catch {}

  const events = [];
  let integrity = 'EMPTY';
  let integrityError = null;
  let prevDigest = STATE_GENESIS_DIGEST;
  if (evDir?.isDirectory()) {
    const names = (await readdir(join(dir, 'events'))).filter(n => /^\d{6}\.json$/.test(n)).sort();
    for (let i = 0; i < names.length; i += 1) {
      const evFull = join(dir, 'events', names[i]);
      const parsed = await safeJson(evFull);
      const evStat = await safeLstat(evFull);
      if (!parsed.ok || Number(names[i].slice(0, 6)) !== i + 1) {
        integrity = 'CHAIN_BROKEN';
        integrityError = `事件序号或 JSON 损坏：${names[i]}`;
        break;
      }
      const rec = parsed.value;
      const { recordDigest: _omit, ...unsigned } = rec;
      const calc = (() => { try { return digestDocument(unsigned); } catch { return null; } })();
      const ok = rec.sequence === i + 1 && rec.prevDigest === prevDigest && calc === rec.recordDigest;
      if (!ok && integrity !== 'CHAIN_BROKEN') {
        integrity = 'CHAIN_BROKEN';
        integrityError = `事件 #${i + 1} 哈希链校验失败`;
      }
      prevDigest = rec.recordDigest ?? prevDigest;
      events.push({
        sequence: rec.sequence,
        eventId: rec.eventId,
        eventType: rec.eventType,
        producer: rec.producer,
        writerFencing: rec.writerFencing ?? null,
        prevDigest: rec.prevDigest ?? null,
        recordDigest: rec.recordDigest ?? null,
        digestVerified: ok,
        recordedAt: rec.payload?.timestamp ?? rec.payload?.at ?? (evStat ? new Date(evStat.mtimeMs).toISOString() : null),
      });
    }
    if (integrity !== 'CHAIN_BROKEN') {
      integrity = events.length === 0
        ? 'EMPTY'
        : (headJson.ok && (headJson.value?.lastSequence !== events.length || headJson.value?.headDigest !== prevDigest) ? 'STALE_HEAD' : 'VALID');
      if (integrity === 'STALE_HEAD') integrityError = 'chain-head.json 与最新事件序号或摘要不一致';
    }
  }

  let snapshotsCount = 0;
  if (snapshotsDir?.isDirectory()) {
    try {
      snapshotsCount = (await readdir(join(dir, 'snapshots'))).filter(n => /^\d{6}\.json$/.test(n)).length;
    } catch {}
  }

  return {
    path: dir,
    displayPath: shortDisplayPath(dir),
    exists: true,
    isStateStore: true,
    integrity,
    integrityError,
    lastSequence: events.length > 0 ? events[events.length - 1].sequence : (headJson.value?.lastSequence ?? 0),
    headDigest: events.length > 0 ? prevDigest : (headJson.value?.headDigest ?? STATE_GENESIS_DIGEST),
    fencing: fencingJson.value?.lastFencing ?? writerLock?.fencing ?? 0,
    writerLock,
    hasActiveMutation: Boolean(mutationLockStat?.isFile()),
    hasActiveRecovery: Boolean(recoveryLockStat?.isFile()),
    snapshotsCount,
    events,
  };
}

async function inspectSingleLockFile(fullPath, { lockWarnMs = DEFAULT_LOCK_WARN_MS, nowMs = Date.now(), targetId } = {}) {
  const fileStat = await safeLstat(fullPath);
  if (!fileStat || !fileStat.isFile()) return null;
  const name = basename(fullPath);

  if (name === 'traceability-version-lock.json') {
    return null;
  }

  if (name === 'writer.lock' || name === 'writer-mutation.lock' || name === 'writer-recovery.lock') {
    const parsed = await safeJson(fullPath);
    const val = parsed.ok ? parsed.value : {};
    const acquiredAt = val?.acquiredAt ?? new Date(fileStat.mtimeMs).toISOString();
    const ageMs = Math.max(0, nowMs - Date.parse(acquiredAt));
    const isStaleWarning = Number.isFinite(ageMs) && ageMs >= lockWarnMs;
    return {
      id: `sslock:${fullPath}`,
      targetId,
      name,
      path: fullPath,
      displayPath: shortDisplayPath(fullPath),
      lockKind: name === 'writer.lock' ? 'state-store-writer' : 'state-store-control',
      owner: val?.owner ?? (name === 'writer-recovery.lock' ? 'recovery-coordinator' : 'unknown'),
      acquiredAt,
      ageMs: Number.isFinite(ageMs) ? ageMs : 0,
      isActive: true,
      isStaleWarning,
      status: name === 'writer-recovery.lock' ? 'RECOVERING' : (isStaleWarning ? 'WARN_HELD_LONG' : 'ACTIVE'),
      summary: name === 'writer.lock'
        ? `State-Store 写入锁 (fencing #${val?.fencing ?? 0})`
        : (name === 'writer-mutation.lock' ? `原子变更守卫 (${val?.operation ?? 'mutation'})` : '显式锁恢复守卫'),
    };
  }

  if (name.endsWith('.lock')) {
    try {
      const parentReal = await realpath(dirname(fullPath));
      const inspected = await inspectFilesystemLock(parentReal, name);
      if (inspected?.locked) {
        const ageMs = Math.max(0, nowMs - Date.parse(inspected.acquiredAt));
        const isStaleWarning = ageMs >= lockWarnMs;
        return {
          id: `tlock:${fullPath}`,
          targetId,
          name,
          path: fullPath,
          displayPath: shortDisplayPath(fullPath),
          lockKind: 'token-lock',
          owner: inspected.owner,
          tokenDigest: inspected.tokenDigest ? `${String(inspected.tokenDigest).slice(0, 12)}…` : null,
          acquiredAt: inspected.acquiredAt,
          ageMs,
          isActive: true,
          isStaleWarning,
          status: isStaleWarning ? 'WARN_HELD_LONG' : 'ACTIVE',
          summary: `Foundation 令牌排他锁 (${String(inspected.tokenDigest || '').slice(0, 12)}…)`,
        };
      }
    } catch (error) {
      const fallback = await safeJson(fullPath);
      const ageMs = Math.max(0, nowMs - fileStat.mtimeMs);
      const isStaleWarning = ageMs >= lockWarnMs;
      return {
        id: `flock:${fullPath}`,
        targetId,
        name,
        path: fullPath,
        displayPath: shortDisplayPath(fullPath),
        lockKind: 'file-lock',
        owner: fallback.value?.owner ?? 'active-holder',
        acquiredAt: fallback.value?.acquiredAt ?? new Date(fileStat.mtimeMs).toISOString(),
        ageMs,
        isActive: true,
        isStaleWarning,
        status: fallback.ok ? (isStaleWarning ? 'WARN_HELD_LONG' : 'ACTIVE') : 'CORRUPT',
        summary: fallback.ok ? '自定义 JSON 文件锁' : `锁记录校验异常 (${error?.message ?? 'corrupt'})`,
      };
    }
  }
  return null;
}

export async function scanLocksReadOnly(resolvedTarget, { lockWarnMs = DEFAULT_LOCK_WARN_MS, nowMs = Date.now() } = {}) {
  const candidates = new Set();
  for (const d of [resolvedTarget.stateDir, resolvedTarget.runsDir].filter(Boolean)) {
    for (const f of await walkBounded(d, 3, n => n.endsWith('.lock'))) candidates.add(f);
  }
  for (const p of resolvedTarget.lockPaths ?? []) {
    if (basename(p) === 'traceability-version-lock.json') continue;
    const st = await safeLstat(p);
    if (st?.isFile()) candidates.add(p);
    else if (st?.isDirectory()) {
      for (const f of await walkBounded(p, 2, n => n.endsWith('.lock'))) candidates.add(f);
    }
  }
  const locks = [];
  for (const full of candidates) {
    const item = await inspectSingleLockFile(full, { lockWarnMs, nowMs, targetId: resolvedTarget.id });
    if (item) locks.push(item);
  }
  locks.sort((a, b) => Number(b.isActive) - Number(a.isActive) || Number(b.isStaleWarning) - Number(a.isStaleWarning) || a.name.localeCompare(b.name));
  return locks;
}

export async function scanProcessesReadOnly(resolvedTarget) {
  const files = new Set();
  for (const d of [resolvedTarget.runsDir, resolvedTarget.stateDir].filter(Boolean)) {
    for (const f of await walkBounded(d, 3, n => n === 'invocation.json' || n.endsWith('.watchdog.json') || n.endsWith('.envelope.json'))) {
      files.add(f);
    }
  }
  const processes = [];
  for (const full of files) {
    const parsed = await safeJson(full);
    if (!parsed.ok || !parsed.value) continue;
    const doc = parsed.value;
    const ev = doc.evidence && typeof doc.evidence === 'object' ? doc.evidence : {};
    const rawSt = String(doc.processStatus ?? doc.status ?? '').toUpperCase();
    const processStatus = PROCESS_STATUSES.includes(rawSt)
      ? rawSt
      : (rawSt === 'ACTIVE' || rawSt === 'SUPERVISING' ? 'RUNNING' : 'EXITED');
    const exitCode = typeof doc.exitCode === 'number'
      ? doc.exitCode
      : (typeof doc.exitStatus === 'number'
        ? doc.exitStatus
        : (typeof ev.childExitCode === 'number'
          ? ev.childExitCode
          : (typeof doc.exit_code === 'number' ? doc.exit_code : null)));
    const pid = typeof doc.pid === 'number' ? doc.pid : (typeof ev.pid === 'number' ? ev.pid : null);
    const startedAt = doc.startedAt ?? ev.startedAt ?? doc.createdAt ?? null;
    const endedAt = doc.endedAt ?? doc.finishedAt ?? ev.finishedAt ?? null;
    const durationMs = typeof doc.durationMs === 'number'
      ? doc.durationMs
      : (typeof ev.durationMs === 'number'
        ? ev.durationMs
        : (startedAt && endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) : null));
    const timedOut = processStatus === 'TIMED_OUT' || Boolean(doc.timedOut);
    const cmdSrc = typeof doc.command === 'string' ? doc.command : (typeof ev.command === 'string' ? ev.command : null);
    const cmdArgs = Array.isArray(doc.args) ? doc.args : (Array.isArray(ev.args) ? ev.args : null);
    const command = Array.isArray(doc.argv)
      ? doc.argv.map(s => basename(String(s)) || String(s)).slice(0, 4).join(' ')
      : (cmdSrc
        ? `${basename(cmdSrc)} ${cmdArgs ? cmdArgs.slice(0, 3).join(' ') : ''}`.trim()
        : basename(full));
    const sigSeq = Array.isArray(ev.signalSequence) && ev.signalSequence.length
      ? ev.signalSequence.map(s => (typeof s === 'string' ? s : s?.signal)).filter(Boolean).join('→')
      : null;

    processes.push({
      id: `proc:${full}`,
      targetId: resolvedTarget.id,
      filePath: full,
      displayPath: shortDisplayPath(full),
      label: basename(full),
      pid,
      command: sanitizePublicText(command),
      processStatus,
      exitCode,
      durationMs,
      timedOut,
      killSignal: doc.killSignal ?? doc.signal ?? ev.childSignal ?? sigSeq ?? (timedOut ? 'SIGTERM/SIGKILL' : null),
      startedAt,
      endedAt,
      ok: typeof doc.ok === 'boolean' ? doc.ok : (exitCode === 0),
    });
  }
  return processes;
}
