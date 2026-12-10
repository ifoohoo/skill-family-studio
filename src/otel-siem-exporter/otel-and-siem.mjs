// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// STB 至 OpenTelemetry OTLP Span 转换与审计事件至 SIEM NDJSON 导出模块。

import { verifySessionTraceBundleSeal } from 'skill-family-contracts';
import {
  complianceError,
  deriveHexId,
  redactCompliancePayload,
  scrubSingleString,
} from './redaction-and-retention.mjs';

function isoToUnixNanoString(isoValue, fallbackIso) {
  const ms = Date.parse(String(isoValue || fallbackIso || ''));
  const safeMs = Number.isFinite(ms) ? Math.max(0, Math.trunc(ms)) : 0;
  return (BigInt(safeMs) * 1_000_000n).toString();
}

function toOtelAttributes(attrMap) {
  const attrs = [];
  for (const [key, rawVal] of Object.entries(attrMap)) {
    if (rawVal === undefined || rawVal === null) continue;
    if (typeof rawVal === 'boolean') {
      attrs.push({ key, value: { boolValue: rawVal } });
    } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      if (Number.isSafeInteger(rawVal)) {
        attrs.push({ key, value: { intValue: String(rawVal) } });
      } else {
        attrs.push({ key, value: { doubleValue: rawVal } });
      }
    } else {
      attrs.push({ key, value: { stringValue: scrubSingleString(String(rawVal), true) } });
    }
  }
  return attrs;
}

export function exportStbToOtelSpans(
  stbBundle,
  { serviceName = 'skill-family-studio-collector', tenantId = 'default' } = {},
) {
  const sealCheck = verifySessionTraceBundleSeal(stbBundle);
  if (!sealCheck.valid) {
    throw complianceError(
      'STB_SEAL_INVALID',
      `SessionTraceBundle 封存校验未通过，拒绝导出 OTel 遥测：${sealCheck.errorCode || 'INVALID_SEAL'}`,
    );
  }
  const bundleDigest = sealCheck.bundleDigestSha256 || stbBundle?.seal?.bundleDigestSha256;
  const traceId = bundleDigest.slice(0, 32);
  const rootSpanId = deriveHexId(`${bundleDigest}:root`, 16);
  const createdIso = stbBundle.createdAt || stbBundle?.seal?.sealedAt || '1970-01-01T00:00:00.000Z';
  const sealedIso = stbBundle?.seal?.sealedAt || createdIso;

  const spans = [];
  const sessions = Array.isArray(stbBundle.sessions) ? stbBundle.sessions : [];
  const toolCalls = Array.isArray(stbBundle.toolCalls) ? stbBundle.toolCalls : [];
  const sandboxEvents = Array.isArray(stbBundle.sandboxEvents) ? stbBundle.sandboxEvents : [];

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  for (const s of sessions) {
    for (const t of s.turns || []) {
      totalInputTokens += Number(t.inputTokens || 0) + Number(t.cacheReadTokens || 0);
      totalOutputTokens += Number(t.outputTokens || 0);
    }
  }

  const hasFailure =
    sandboxEvents.length > 0 ||
    toolCalls.some(tc => tc.status === 'failed' || (typeof tc.exitCode === 'number' && tc.exitCode !== 0)) ||
    sessions.some(s => s.termination?.reason && s.termination.reason !== 'completed');

  const rootSpanEvents = sandboxEvents.map((ev, idx) => ({
    name: 'stb.sandbox_event',
    timeUnixNano: isoToUnixNanoString(ev?.timestamp || sealedIso, createdIso),
    attributes: toOtelAttributes({
      'skill_family.sandbox_event_index': idx,
      'skill_family.mechanism': ev?.mechanism || 'unknown',
      'skill_family.action': ev?.action || 'unknown',
      'skill_family.outcome': ev?.outcome || 'blocked',
      'skill_family.target': redactCompliancePayload(ev?.sanitizedTarget || ev?.target || ''),
    }),
  }));

  spans.push({
    traceId,
    spanId: rootSpanId,
    parentSpanId: '',
    name: `stb.bundle:${scrubSingleString(stbBundle.subject?.id || stbBundle.bundleId, true)}`,
    kind: 1,
    startTimeUnixNano: isoToUnixNanoString(createdIso, createdIso),
    endTimeUnixNano: isoToUnixNanoString(sealedIso, createdIso),
    attributes: toOtelAttributes({
      'skill_family.tenant_id': tenantId,
      'skill_family.bundle_id': stbBundle.bundleId,
      'skill_family.bundle_digest_sha256': bundleDigest,
      'skill_family.subject_id': stbBundle.subject?.id || 'unknown',
      'skill_family.subject_version': stbBundle.subject?.version || '0.0.0',
      'skill_family.session_count': sessions.length,
      'skill_family.tool_call_count': toolCalls.length,
      'skill_family.sandbox_event_count': sandboxEvents.length,
      'gen_ai.usage.input_tokens': totalInputTokens,
      'gen_ai.usage.output_tokens': totalOutputTokens,
    }),
    events: rootSpanEvents,
    status: { code: hasFailure ? 2 : 1 },
  });

  const sessionSpanMap = new Map();
  for (const sess of sessions) {
    if (sess?.sessionId) {
      sessionSpanMap.set(sess.sessionId, deriveHexId(`${bundleDigest}:session:${sess.sessionId}`, 16));
    }
  }

  for (const sess of sessions) {
    const sessSpanId =
      sessionSpanMap.get(sess.sessionId) || deriveHexId(`${bundleDigest}:session:${sess.sessionId}`, 16);
    const parentSpanId =
      sess.parentSessionId && sessionSpanMap.has(sess.parentSessionId)
        ? sessionSpanMap.get(sess.parentSessionId)
        : rootSpanId;
    const sessStart = sess.osProcess?.startedAt || sess.turns?.[0]?.timestamp || createdIso;
    const sessEnd = sess.osProcess?.finishedAt || sealedIso;
    spans.push({
      traceId,
      spanId: sessSpanId,
      parentSpanId,
      name: `stb.session:${scrubSingleString(sess.role || 'agent', true)}`,
      kind: 1,
      startTimeUnixNano: isoToUnixNanoString(sessStart, createdIso),
      endTimeUnixNano: isoToUnixNanoString(sessEnd, sessStart),
      attributes: toOtelAttributes({
        'skill_family.session_id': sess.sessionId,
        'skill_family.role': sess.role || 'worker',
        'skill_family.host_id': sess.host?.id || 'unknown',
        'skill_family.host_boundary': sess.host?.boundary || 'unknown',
        'gen_ai.system': sess.model?.provider || 'unknown',
        'gen_ai.request.model': sess.model?.id || 'unknown',
        'skill_family.termination_reason': sess.termination?.reason || 'unknown',
      }),
      status: { code: sess.termination?.reason === 'completed' ? 1 : 2 },
    });

    for (const turn of sess.turns || []) {
      const turnSpanId = deriveHexId(`${bundleDigest}:turn:${sess.sessionId}:${turn.turnIndex}`, 16);
      const turnTs = turn.timestamp || sessStart;
      spans.push({
        traceId,
        spanId: turnSpanId,
        parentSpanId: sessSpanId,
        name: `stb.turn:${turn.turnIndex}`,
        kind: 1,
        startTimeUnixNano: isoToUnixNanoString(turnTs, sessStart),
        endTimeUnixNano: isoToUnixNanoString(turnTs, sessStart),
        attributes: toOtelAttributes({
          'skill_family.turn_index': turn.turnIndex,
          'gen_ai.usage.input_tokens': Number(turn.inputTokens || 0),
          'gen_ai.usage.cache_read_tokens': Number(turn.cacheReadTokens || 0),
          'gen_ai.usage.output_tokens': Number(turn.outputTokens || 0),
          'skill_family.window_ratio_bp': Number(turn.windowRatioBp || 0),
        }),
        status: { code: 1 },
      });
    }
  }

  for (const tc of toolCalls) {
    const tcSpanId = deriveHexId(`${bundleDigest}:tool:${tc.callId}`, 16);
    const parentSpanId = sessionSpanMap.get(tc.sessionId) || rootSpanId;
    const tcStart = tc.startedAt || createdIso;
    const tcEnd = tc.finishedAt || tcStart;
    const failed = tc.status === 'failed' || (typeof tc.exitCode === 'number' && tc.exitCode !== 0);
    spans.push({
      traceId,
      spanId: tcSpanId,
      parentSpanId,
      name: `stb.tool_call:${scrubSingleString(tc.toolName || 'tool', true)}`,
      kind: 3,
      startTimeUnixNano: isoToUnixNanoString(tcStart, createdIso),
      endTimeUnixNano: isoToUnixNanoString(tcEnd, tcStart),
      attributes: toOtelAttributes({
        'skill_family.call_id': tc.callId,
        'skill_family.tool_category': tc.category || 'unknown',
        'skill_family.target': redactCompliancePayload(tc.sanitizedCommandOrTarget || ''),
        'skill_family.exit_code': typeof tc.exitCode === 'number' ? tc.exitCode : -1,
        'skill_family.args_sha256': tc.argsSha256 || '',
      }),
      status: { code: failed ? 2 : 1 },
    });
  }

  return {
    schemaUrl: 'https://opentelemetry.io/schemas/1.24.0',
    traceId,
    bundleDigestSha256: bundleDigest,
    spanCount: spans.length,
    resourceSpans: [
      {
        resource: {
          attributes: toOtelAttributes({
            'service.name': serviceName,
            'skill_family.tenant_id': tenantId,
            'telemetry.sdk.language': 'nodejs',
          }),
        },
        scopeSpans: [
          {
            scope: {
              name: 'skill-family-studio.otel-compliance',
              version: '0.3.0',
            },
            spans,
          },
        ],
      },
    ],
  };
}

export function exportAuditEventsToSiemNdjson(
  records,
  { tenantId = null, serviceName = 'skill-family-studio-collector' } = {},
) {
  if (!Array.isArray(records) || records.length === 0) return '';
  const lines = [];
  for (const rec of records) {
    const payload = rec?.payload || {};
    if (tenantId && payload.tenantId !== tenantId) continue;
    let parsedDetails = {};
    if (typeof payload.detailsJson === 'string' && payload.detailsJson.trim()) {
      try {
        parsedDetails = JSON.parse(payload.detailsJson);
      } catch {
        parsedDetails = { raw: payload.detailsJson };
      }
    } else if (rec?.details && typeof rec.details === 'object') {
      parsedDetails = rec.details;
    }
    const siemEvent = {
      schemaVersion: 1,
      kind: 'skill-family.siem-audit-event',
      service: scrubSingleString(serviceName, true),
      timestamp: payload.occurredAt || rec.occurredAt || '1970-01-01T00:00:00.000Z',
      sequence: rec.sequence,
      eventId: rec.eventId,
      eventType: rec.eventType,
      tenantId: payload.tenantId || rec.tenantId || 'default',
      actorId: redactCompliancePayload(payload.actorId || rec.actorId || 'anonymous'),
      action: redactCompliancePayload(payload.action || rec.action || 'unknown'),
      target: redactCompliancePayload(payload.target || rec.target || 'unknown'),
      decision: payload.decision || rec.decision || 'UNKNOWN',
      category: payload.category || rec.category || 'governance',
      prevDigest: rec.prevDigest,
      recordDigest: rec.recordDigest,
      details: redactCompliancePayload(parsedDetails),
    };
    lines.push(JSON.stringify(siemEvent));
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}
