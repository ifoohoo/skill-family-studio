// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 护栏哈希链审计：canonicalJson + SHA-256 hex 链接、首条 prevHash 为 64 个 0、链完整性校验与显式告警。

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const GENESIS_PREV_HASH = '0000000000000000000000000000000000000000000000000000000000000000';
export const GUARD_AUDIT_SCHEMA_VERSION = 1;
export const STUDIO_GUARD_ACTOR = 'studio-local-server';
export const AGENTS_MANAGED_BLOCK_UPDATE_ACTION = 'update-agents-managed-block';
export const AUDIT_CHAIN_INTEGRITY_EVENT = 'AUDIT_CHAIN_INTEGRITY_FAILED';

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = canonicalize(item);
      return normalized === undefined ? null : normalized;
    });
  }
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const normalized = canonicalize(value[key]);
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  }
  return undefined;
}

export function canonicalJson(value) {
  const normalized = canonicalize(value);
  return JSON.stringify(normalized === undefined ? null : normalized);
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * 计算审计事件 hash：排除自身 hash 字段，其余字段递归按键字典序排序成紧凑 JSON 后取 SHA-256 hex。
 */
export function computeAuditEventHash(event) {
  const withoutHash = {};
  for (const [key, value] of Object.entries(event || {})) {
    if (key === 'hash') continue;
    withoutHash[key] = value;
  }
  return sha256Hex(Buffer.from(canonicalJson(withoutHash), 'utf8'));
}

export const computeGuardAuditHash = computeAuditEventHash;

export function readGuardAuditEvents(auditFile) {
  if (!auditFile || typeof auditFile !== 'string') return [];
  if (!existsSync(auditFile)) return [];
  const raw = readFileSync(auditFile, 'utf8');
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      events.push({ __parseError: true, __rawLine: line });
    }
  }
  return events;
}

export function verifyAuditEvents(events) {
  const list = Array.isArray(events) ? events : [];
  let expectedPrevHash = GENESIS_PREV_HASH;
  for (let i = 0; i < list.length; i += 1) {
    const event = list[i];
    if (!event || typeof event !== 'object' || event.__parseError) {
      return {
        ok: false, valid: false, length: list.length, eventCount: list.length,
        brokenIndex: i, brokenAt: i, reason: 'INVALID_JSON_LINE', lastHash: null,
      };
    }
    if (typeof event.hash !== 'string' || !/^[0-9a-f]{64}$/.test(event.hash)) {
      return {
        ok: false, valid: false, length: list.length, eventCount: list.length,
        brokenIndex: i, brokenAt: i, reason: 'INVALID_HASH_FORMAT', lastHash: event.hash || null,
      };
    }
    if (event.prevHash !== expectedPrevHash) {
      return {
        ok: false, valid: false, length: list.length, eventCount: list.length,
        brokenIndex: i, brokenAt: i, reason: 'PREV_HASH_MISMATCH', lastHash: event.hash || null,
      };
    }
    const computed = computeAuditEventHash(event);
    if (computed !== event.hash) {
      return {
        ok: false, valid: false, length: list.length, eventCount: list.length,
        brokenIndex: i, brokenAt: i, reason: 'HASH_MISMATCH', lastHash: event.hash || null,
      };
    }
    expectedPrevHash = event.hash;
  }
  return {
    ok: true,
    valid: true,
    length: list.length,
    eventCount: list.length,
    brokenIndex: null,
    brokenAt: null,
    reason: null,
    lastHash: list.length > 0 ? expectedPrevHash : GENESIS_PREV_HASH,
  };
}

export function verifyGuardAuditChain(input) {
  if (typeof input === 'string') {
    const events = readGuardAuditEvents(input);
    const verified = verifyAuditEvents(events);
    return { ...verified, events, auditFile: input };
  }
  if (Array.isArray(input)) {
    const verified = verifyAuditEvents(input);
    return { ...verified, events: input };
  }
  if (input && typeof input === 'object' && typeof input.auditFile === 'string') {
    return verifyGuardAuditChain(input.auditFile);
  }
  return verifyAuditEvents([]);
}

export const verifyAuditChain = verifyGuardAuditChain;

function normalizeEvent(event, { prevHash, chainBroken, chainError }) {
  const base = {
    schemaVersion: GUARD_AUDIT_SCHEMA_VERSION,
    ts: event.ts || new Date().toISOString(),
    repoId: typeof event.repoId === 'string' ? event.repoId : '',
    event: typeof event.event === 'string' ? event.event : 'UNKNOWN_EVENT',
    mode: typeof event.mode === 'string' ? event.mode : 'observe',
    decision: typeof event.decision === 'string' ? event.decision : 'allow',
    targets: Array.isArray(event.targets) ? event.targets.map((t) => String(t)) : [],
    prevHash,
  };
  for (const [key, value] of Object.entries(event)) {
    if (key === 'hash' || key === 'prevHash' || key === 'ts' || key === 'repoId'
      || key === 'event' || key === 'mode' || key === 'decision' || key === 'targets') continue;
    if (value !== undefined) base[key] = value;
  }
  if (chainBroken) {
    base.chainBroken = true;
    if (chainError) base.chainError = chainError;
  }
  return base;
}

export function appendGuardAuditEvent(auditFile, event = {}) {
  if (!auditFile || typeof auditFile !== 'string') {
    throw new Error('appendGuardAuditEvent requires an audit file path');
  }
  mkdirSync(dirname(auditFile), { recursive: true });
  const existing = existsSync(auditFile) ? readGuardAuditEvents(auditFile) : [];
  const existingVerification = verifyAuditEvents(existing);
  let prevHash = existingVerification.valid ? existingVerification.lastHash : GENESIS_PREV_HASH;
  let chainBroken = false;
  let chainError = null;
  if (!existingVerification.valid && existing.length > 0) {
    chainBroken = true;
    chainError = `${existingVerification.reason}@${existingVerification.brokenIndex}`;
    const warning = normalizeEvent(
      {
        ...event,
        event: AUDIT_CHAIN_INTEGRITY_EVENT,
        decision: 'warn',
        reason: chainError,
      },
      { prevHash, chainBroken: true, chainError },
    );
    warning.hash = computeAuditEventHash(warning);
    appendFileSync(auditFile, `${JSON.stringify(warning)}\n`, 'utf8');
    prevHash = warning.hash;
  }
  const record = normalizeEvent(event, { prevHash, chainBroken, chainError });
  record.hash = computeAuditEventHash(record);
  appendFileSync(auditFile, `${JSON.stringify(record)}\n`, 'utf8');
  return {
    ok: true,
    record,
    hash: record.hash,
    prevHash: record.prevHash,
    chainBroken,
    chainError,
    chainVerification: chainBroken ? existingVerification : null,
  };
}

export function appendGuardAuditEvents(auditFile, events) {
  return (Array.isArray(events) ? events : []).map((evt) => appendGuardAuditEvent(auditFile, evt));
}

export function describeGuardAuditChain(auditFile) {
  const result = verifyGuardAuditChain(auditFile);
  return {
    status: result.ok ? 'pass' : (result.eventCount > 0 ? 'unknown' : 'unknown'),
    ok: result.ok,
    eventCount: result.eventCount,
    brokenAt: result.brokenAt,
    reason: result.reason,
    lastHash: result.lastHash,
    chainBroken: !result.ok,
  };
}

export function createGuardAuditEvent(input = {}) {
  const record = normalizeEvent(input, { prevHash: GENESIS_PREV_HASH, chainBroken: false, chainError: null });
  record.hash = computeAuditEventHash(record);
  return record;
}

export const appendAuditEvent = appendGuardAuditEvent;
export const verifyHashChain = verifyGuardAuditChain;
export const hashAuditEvent = computeAuditEventHash;
