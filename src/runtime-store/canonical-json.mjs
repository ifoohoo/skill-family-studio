// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 规范化 JSON（递归按键字典序排序 + 紧凑序列化）与 SHA-256 hex 工具。

import { createHash } from 'node:crypto';

export function canonicalizeValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = canonicalizeValue(item);
      return normalized === undefined ? null : normalized;
    });
  }
  if (typeof value === 'object') {
    if (typeof value.toJSON === 'function') {
      return canonicalizeValue(value.toJSON());
    }
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const normalized = canonicalizeValue(value[key]);
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  }
  return undefined;
}

export function canonicalJson(value) {
  const normalized = canonicalizeValue(value);
  return JSON.stringify(normalized === undefined ? null : normalized);
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function canonicalSha256Hex(value) {
  return sha256Hex(Buffer.from(canonicalJson(value), 'utf8'));
}
