// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 治理采集服务 HTTP 响应、有界 JSON 读取、STB 校验/脱敏封装与自定义审计存储包装器

import { sealSessionTraceBundle } from 'skill-family-contracts';
import { redactCompliancePayload } from '../otel-siem-exporter.mjs';
import { collectorError } from './shared.mjs';

export function sendJsonResponse(res, statusCode, payload, extraHeaders = {}) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(bytes);
}

export function sendTextResponse(res, statusCode, contentType, text) {
  const bytes = Buffer.from(String(text), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(bytes);
}

export async function readBoundedJson(req, { maxBytes = 524_288, requireJsonContentType = false } = {}) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw collectorError('PAYLOAD_TOO_LARGE', '请求体超过 512KiB 上限。', 413);
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  if (requireJsonContentType) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.startsWith('application/json')) {
      throw collectorError('UNSUPPORTED_MEDIA_TYPE', '免鉴权回环接口仅接受 application/json 请求体。', 415);
    }
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw collectorError('INVALID_JSON_BODY', '请求体必须为合法 JSON 对象。', 400);
  }
}

export function countBundleTokens(stbBundle) {
  let total = 0;
  for (const sess of stbBundle?.sessions || []) {
    for (const turn of sess.turns || []) {
      total +=
        Math.max(0, Math.trunc(Number(turn.inputTokens || 0))) +
        Math.max(0, Math.trunc(Number(turn.cacheReadTokens || 0))) +
        Math.max(0, Math.trunc(Number(turn.outputTokens || 0)));
    }
  }
  return total;
}

export function detectBundleFailureReason(stbBundle) {
  if (Array.isArray(stbBundle?.sandboxEvents) && stbBundle.sandboxEvents.length > 0) {
    return 'SANDBOX_BOUNDARY_VIOLATION';
  }
  const failedCall = (stbBundle?.toolCalls || []).find(
    tc => tc.status === 'failed' || (typeof tc.exitCode === 'number' && tc.exitCode !== 0),
  );
  if (failedCall) {
    const claimedPass = (stbBundle?.claims || []).some(
      c =>
        (c.assertedOutcome === 'passed' || c.assertedOutcome === 'completed') &&
        Array.isArray(c.agentCitedCallIds) &&
        c.agentCitedCallIds.includes(failedCall.callId),
    );
    return claimedPass ? 'SUSPECTED_FABRICATION' : 'TOOL_CALL_FAILURE';
  }
  const abnormalSession = (stbBundle?.sessions || []).find(
    s => s.termination?.reason && s.termination.reason !== 'completed',
  );
  if (abnormalSession) return `SESSION_${String(abnormalSession.termination.reason).toUpperCase()}`;
  return null;
}

export function buildScrubbedSealedStb(stbBundle) {
  const scrubbedUnsigned = redactCompliancePayload(stbBundle);
  return sealSessionTraceBundle(scrubbedUnsigned, {
    attemptId: String(stbBundle.seal?.attemptId || stbBundle.attempt?.attemptId || 'att-online'),
    sealedAt: String(stbBundle.seal?.sealedAt || stbBundle.createdAt),
    quiescence: redactCompliancePayload(stbBundle.seal.quiescence),
    externalBinding: redactCompliancePayload(stbBundle.seal.externalBinding),
  });
}

export function wrapCustomAuditStoreProvider(rawStore, fallbackRetentionDays, fallbackEnforceFloor) {
  return {
    get retentionDays() {
      return rawStore.retentionDays ?? fallbackRetentionDays;
    },
    get enforceRetentionFloor() {
      return rawStore.enforceRetentionFloor ?? fallbackEnforceFloor;
    },
    async appendAuditRecord(entry = {}) {
      const scrubbedEntry = {
        ...entry,
        tenantId: String(redactCompliancePayload(String(entry.tenantId || 'default'))),
        actorId: String(redactCompliancePayload(String(entry.actorId || 'anonymous'))),
        action: String(redactCompliancePayload(String(entry.action || 'unknown'))),
        target: String(redactCompliancePayload(String(entry.target || '*'))),
        decision: String(redactCompliancePayload(String(entry.decision || 'UNKNOWN'))),
        category: String(redactCompliancePayload(String(entry.category || 'governance'))),
        occurredAt: String(entry.occurredAt || new Date().toISOString()),
        details: redactCompliancePayload(entry.details ?? {}),
      };
      return await rawStore.appendAuditRecord(scrubbedEntry);
    },
    async readRawEnvelopes(opts) {
      return await rawStore.readRawEnvelopes(opts);
    },
    async verifyRetentionIntegrity(opts) {
      return await rawStore.verifyRetentionIntegrity(opts);
    },
    async assertPurgePermitted(opts) {
      if (typeof rawStore.assertPurgePermitted === 'function') {
        return await rawStore.assertPurgePermitted(opts);
      }
      return { purgePermitted: !fallbackEnforceFloor, checkedCount: 0 };
    },
  };
}
