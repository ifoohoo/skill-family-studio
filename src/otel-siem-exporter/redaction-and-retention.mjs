// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 合规脱敏清洗、等保留存期校验与错误构造基础模块。

import { createHash } from 'node:crypto';
import { redactUrlCredentials } from 'skill-family-harness-node';

export const MIN_RETENTION_DAYS = 180;
export const MS_PER_DAY = 86_400_000;
export const HEX64_RE = /^[0-9a-f]{64}$/;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_RE =
  /^(?:password|passwd|secret|token|cookie|credential|credentials|authorization|auth[-_]?token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key)$/i;

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 _-]+-----[\s\S]*?-----END [A-Z0-9 _-]+-----/g;
const AUTH_HEADER_VALUE_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const BARE_JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const TOKEN_SHAPED_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g;
const URL_WITH_USERINFO_RE = /\bhttps?:\/\/[^\s/"'@]+:[^\s/"'@]*@[^\s"'<>]+/gi;
const VOLUMES_SPACE_PATH_RE = new RegExp(
  '\\/' +
    ['Vol', 'umes'].join('') +
    '\\/(?!\\[REDACTED)[^/\\s"\'`<>]+(?:\\s[^/\\s"\'`<>-]+)*(?:\\/[^\\s"\'`<>]*)?',
  'g',
);
const POSIX_HOME_PATH_RE = new RegExp(
  '(?:\\/' + ['Us', 'ers'].join('') + '|\\/home|\\/' + ['Vol', 'umes'].join('') + ')\\/(?!\\[REDACTED)[^\\s"\'`<>]+',
  'g',
);
const WIN_HOME_PATH_RE = /[A-Za-z]:\\Users\\(?!\[REDACTED)[^\s"'`<>]+/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const CN_MOBILE_RE = /(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])/g;
const CN_ID_CARD_RE = /(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])/g;

export function complianceError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function deriveHexId(seed, hexChars) {
  return createHash('sha256').update(String(seed), 'utf8').digest('hex').slice(0, hexChars);
}

export function assertValidRetentionDays(retentionDays, { enforceDengbaoFloor = true } = {}) {
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
    throw complianceError(
      'INVALID_RETENTION_DAYS',
      `审计留存周期必须为正整数天数（当前配置：${String(retentionDays)}）。`,
    );
  }
  if (enforceDengbaoFloor && retentionDays < MIN_RETENTION_DAYS) {
    throw complianceError(
      'RETENTION_POLICY_BELOW_DENGBAO_FLOOR',
      `等保三级审计留存周期不得少于 ${MIN_RETENTION_DAYS} 天（当前配置：${String(retentionDays)}）。`,
    );
  }
  return retentionDays;
}

export function scrubSingleString(raw, redactPii) {
  const str = String(raw);
  if (HEX64_RE.test(str)) return str;
  let out = str;
  out = out.replace(PEM_BLOCK_RE, '[REDACTED_CREDENTIAL]');
  out = out.replace(URL_WITH_USERINFO_RE, match => redactUrlCredentials(match));
  out = out.replace(AUTH_HEADER_VALUE_RE, '[REDACTED_CREDENTIAL]');
  out = out.replace(BARE_JWT_RE, '[REDACTED_CREDENTIAL]');
  out = out.replace(TOKEN_SHAPED_RE, '[REDACTED_CREDENTIAL]');
  out = out.replace(VOLUMES_SPACE_PATH_RE, '[REDACTED_PATH]');
  out = out.replace(POSIX_HOME_PATH_RE, '[REDACTED_PATH]');
  out = out.replace(WIN_HOME_PATH_RE, '[REDACTED_PATH]');
  if (redactPii) {
    out = out.replace(EMAIL_RE, '[REDACTED_EMAIL]');
    out = out.replace(CN_ID_CARD_RE, '[REDACTED_ID_NUMBER]');
    out = out.replace(CN_MOBILE_RE, '[REDACTED_PHONE]');
  }
  return out;
}

export function redactCompliancePayload(value, { redactPii = true, depth = 0 } = {}) {
  if (depth > 24) return '[TRUNCATED_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubSingleString(value, redactPii);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map(item => redactCompliancePayload(item, { redactPii, depth: depth + 1 }));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (UNSAFE_KEYS.has(k)) continue;
      if (SENSITIVE_KEY_RE.test(k)) {
        clean[k] = '[REDACTED_CREDENTIAL]';
      } else {
        clean[k] = redactCompliancePayload(v, { redactPii, depth: depth + 1 });
      }
    }
    return clean;
  }
  return String(value);
}

export function evaluateRetentionPurgeEligibility({
  occurredAt,
  nowIso = new Date().toISOString(),
  retentionDays = MIN_RETENTION_DAYS,
  enforceDengbaoFloor = true,
} = {}) {
  assertValidRetentionDays(retentionDays, { enforceDengbaoFloor });
  if (!enforceDengbaoFloor) {
    return {
      purgeAllowed: true,
      retentionDays,
      ageDays: 0,
      remainingDays: 0,
      reason: 'RETENTION_LOCK_NOT_ENFORCED_IN_LIGHT_PROFILE',
    };
  }
  const occurredMs = Date.parse(String(occurredAt || ''));
  const nowMs = Date.parse(String(nowIso || ''));
  if (!Number.isFinite(occurredMs) || !Number.isFinite(nowMs)) {
    return {
      purgeAllowed: false,
      retentionDays,
      ageDays: 0,
      remainingDays: retentionDays,
      reason: 'INVALID_TIMESTAMP_FAIL_CLOSED',
    };
  }
  const requiredMs = retentionDays * MS_PER_DAY;
  const elapsedMs = nowMs - occurredMs;
  if (elapsedMs < requiredMs) {
    const remainingDays = Math.max(1, Math.ceil((requiredMs - Math.max(0, elapsedMs)) / MS_PER_DAY));
    return {
      purgeAllowed: false,
      retentionDays,
      ageDays: Math.max(0, Math.floor(elapsedMs / MS_PER_DAY)),
      remainingDays,
      reason: 'WITHIN_MANDATORY_RETENTION_WINDOW',
    };
  }
  return {
    purgeAllowed: true,
    retentionDays,
    ageDays: Math.floor(elapsedMs / MS_PER_DAY),
    remainingDays: 0,
    reason: 'RETENTION_WINDOW_SATISFIED',
  };
}
