// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 治理采集服务共享常量、角色权限表与基础校验/脱敏辅助工具

import path from 'node:path';
import { redactCompliancePayload } from '../otel-siem-exporter.mjs';

export const HEX64_RE = /^[0-9a-f]{64}$/;
export const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const MAX_HITL_TTL_MS = 604_800_000;
export const MAX_RAW_EVIDENCE_FILES = 16;
export const MAX_RAW_EVIDENCE_BYTES = 65_536;
export const RESERVED_EVIDENCE_FILENAMES = new Set([
  'bundle.json',
  'report.json',
  'conclusion.json',
  'repro-candidate.json',
]);

export const GOVERNANCE_PROFILES = Object.freeze(['solo', 'team', 'regulated']);
export const APPROVAL_MODES = Object.freeze(['off', 'self', 'dual']);

export const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

export const ROLE_PERMISSIONS = Object.freeze({
  viewer: Object.freeze(['telemetry:read', 'hitl:read', 'incident:read']),
  operator: Object.freeze([
    'telemetry:read',
    'telemetry:ingest',
    'quota:evaluate',
    'hitl:read',
    'hitl:request',
    'incident:read',
  ]),
  approver: Object.freeze(['telemetry:read', 'hitl:read', 'hitl:decide']),
  auditor: Object.freeze(['telemetry:read', 'hitl:read', 'incident:read', 'compliance:export']),
  tenant_admin: Object.freeze([
    'telemetry:read',
    'telemetry:ingest',
    'quota:evaluate',
    'quota:manage',
    'hitl:read',
    'hitl:request',
    'incident:read',
    'incident:triage',
    'compliance:export',
  ]),
});

export const SUBPROCESS_ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
]);

export function collectorError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function assertNonNegativeSafeInt(value, fieldName) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw collectorError(
      'INVALID_QUOTA_DELTA',
      `${fieldName} 必须为非负安全整数（当前值：${String(value)}）。`,
      400,
    );
  }
  return value;
}

export function sanitizeRawEvidenceFiles(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw collectorError('INVALID_RAW_EVIDENCE_FILES', 'rawEvidenceFiles 必须为普通键值对象。', 400);
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_RAW_EVIDENCE_FILES) {
    throw collectorError(
      'RAW_EVIDENCE_LIMIT_EXCEEDED',
      `rawEvidenceFiles 文件数不得超过 ${MAX_RAW_EVIDENCE_FILES} 个。`,
      400,
    );
  }
  const clean = {};
  let totalBytes = 0;
  for (const [relPath, content] of entries) {
    if (
      typeof relPath !== 'string' ||
      !relPath.trim() ||
      relPath.includes('\0') ||
      relPath.includes('\\') ||
      path.posix.isAbsolute(relPath)
    ) {
      throw collectorError('UNSAFE_RAW_EVIDENCE_PATH', `不安全的附属证据相对路径：${String(relPath)}`, 400);
    }
    const normalized = path.posix.normalize(relPath).replace(/^\.\//, '');
    const segments = normalized.split('/');
    if (
      !normalized ||
      segments.some(seg => !seg || seg === '.' || seg === '..') ||
      RESERVED_EVIDENCE_FILENAMES.has(segments[segments.length - 1])
    ) {
      throw collectorError('UNSAFE_RAW_EVIDENCE_PATH', `禁止写入保留或越界路径：${String(relPath)}`, 400);
    }
    if (typeof content !== 'string') {
      throw collectorError('INVALID_RAW_EVIDENCE_FILES', `附属证据 ${normalized} 内容必须为字符串。`, 400);
    }
    const scrubbedText = String(redactCompliancePayload(content));
    totalBytes += Buffer.byteLength(scrubbedText, 'utf8');
    if (totalBytes > MAX_RAW_EVIDENCE_BYTES) {
      throw collectorError('RAW_EVIDENCE_LIMIT_EXCEEDED', 'rawEvidenceFiles 总字节数超过 64KiB 上限。', 400);
    }
    clean[normalized] = scrubbedText;
  }
  return clean;
}

export function buildMinimalEnv(overrides = {}) {
  const env = {};
  for (const key of SUBPROCESS_ENV_ALLOWLIST) {
    if (typeof process.env[key] === 'string' && process.env[key].length > 0) {
      env[key] = process.env[key];
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'string') env[k] = v;
  }
  return env;
}
