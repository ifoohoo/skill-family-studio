// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 服务端时钟、租户隔离、防自审与计划摘要绑定的 HITL 审批队列

import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import {
  appendEvent,
  closeStateStore,
  openStateStore,
  readEvents,
} from 'skill-family-harness-node';
import { redactCompliancePayload } from '../otel-siem-exporter.mjs';
import {
  APPROVAL_MODES,
  HEX64_RE,
  MAX_HITL_TTL_MS,
  SAFE_ID_RE,
  collectorError,
} from './shared.mjs';

const HITL_SCHEMAS = Object.freeze({
  'hitl.requested': {
    1: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        tenantId: { type: 'string' },
        requesterPrincipalId: { type: 'string' },
        planDigest: { type: 'string' },
        actionType: { type: 'string' },
        summary: { type: 'string' },
        createdAt: { type: 'string' },
        expiresAt: { type: 'string' },
      },
      required: [
        'requestId',
        'tenantId',
        'requesterPrincipalId',
        'planDigest',
        'actionType',
        'summary',
        'createdAt',
        'expiresAt',
      ],
      additionalProperties: false,
    },
  },
  'hitl.decided': {
    1: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        tenantId: { type: 'string' },
        approverPrincipalId: { type: 'string' },
        decision: { type: 'string' },
        reason: { type: 'string' },
        decidedAt: { type: 'string' },
      },
      required: ['requestId', 'tenantId', 'approverPrincipalId', 'decision', 'reason', 'decidedAt'],
      additionalProperties: false,
    },
  },
});

export class HitlApprovalQueue {
  #stateRoot;
  #approvalMode;
  #queue = Promise.resolve();

  constructor({ stateRoot, approvalMode = 'dual' } = {}) {
    if (typeof stateRoot !== 'string' || !stateRoot.trim()) {
      throw collectorError('INVALID_HITL_ROOT', 'HitlApprovalQueue 需要非空 stateRoot。', 500);
    }
    if (!APPROVAL_MODES.includes(approvalMode)) {
      throw collectorError(
        'INVALID_APPROVAL_MODE',
        `approvalMode 必须为 ${APPROVAL_MODES.join(' | ')} 之一（当前值：${String(approvalMode)}）。`,
        500,
      );
    }
    this.#stateRoot = stateRoot;
    this.#approvalMode = approvalMode;
  }

  get approvalMode() {
    return this.#approvalMode;
  }

  get summary() {
    return {
      approvalMode: this.#approvalMode,
      antiSelfApprovalEnforced: this.#approvalMode === 'dual',
      planDigestBound: true,
    };
  }

  #enqueue(fn) {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => {});
    return next;
  }

  #scopedKey(tenantId, requestId) {
    return `${String(tenantId)}::${String(requestId)}`;
  }

  #foldRequests(events, nowIso = new Date().toISOString()) {
    const nowMs = Date.parse(String(nowIso));
    const map = new Map();
    for (const rec of events) {
      const p = rec.payload || {};
      const key = this.#scopedKey(p.tenantId, p.requestId);
      if (rec.eventType === 'hitl.requested') {
        map.set(key, {
          requestId: p.requestId,
          tenantId: p.tenantId,
          requesterPrincipalId: p.requesterPrincipalId,
          planDigest: p.planDigest,
          actionType: p.actionType,
          summary: p.summary,
          createdAt: p.createdAt,
          expiresAt: p.expiresAt,
          status: 'PENDING',
          approverPrincipalId: null,
          decisionReason: null,
          decidedAt: null,
          requestRecordDigest: rec.recordDigest,
          decisionRecordDigest: null,
        });
      } else if (rec.eventType === 'hitl.decided') {
        const item = map.get(key);
        if (item) {
          item.status = p.decision;
          item.approverPrincipalId = p.approverPrincipalId;
          item.decisionReason = p.reason;
          item.decidedAt = p.decidedAt;
          item.decisionRecordDigest = rec.recordDigest;
        }
      }
    }
    for (const item of map.values()) {
      const expMs = Date.parse(item.expiresAt);
      if (item.status === 'PENDING' && Number.isFinite(nowMs) && Number.isFinite(expMs) && nowMs > expMs) {
        item.status = 'EXPIRED';
      }
    }
    return map;
  }

  async submitRequest({
    requestId = `hitl-${randomUUID()}`,
    tenantId,
    requesterPrincipalId,
    planDigest,
    actionType = 'external_side_effect',
    summary = '',
    ttlMs = 3_600_000,
    nowIso = new Date().toISOString(),
  } = {}) {
    if (!HEX64_RE.test(String(planDigest || ''))) {
      throw collectorError('INVALID_PLAN_DIGEST', 'HITL 审批请求必须绑定 64 位小写十六进制 planDigest。', 400);
    }
    if (!SAFE_ID_RE.test(String(requestId)) || !SAFE_ID_RE.test(String(tenantId || ''))) {
      throw collectorError('INVALID_HITL_IDENTITY', 'requestId 与 tenantId 必须为安全标识符。', 400);
    }
    const effectiveTtlMs = ttlMs === undefined ? 3_600_000 : ttlMs;
    if (!Number.isSafeInteger(effectiveTtlMs) || effectiveTtlMs < 1000 || effectiveTtlMs > MAX_HITL_TTL_MS) {
      throw collectorError(
        'INVALID_HITL_TTL',
        `ttlMs 必须为 1000 至 ${MAX_HITL_TTL_MS} 之间的安全整数。`,
        400,
      );
    }
    const createdMs = Date.parse(String(nowIso));
    if (!Number.isFinite(createdMs)) {
      throw collectorError('INVALID_TIMESTAMP', '审批请求时间戳格式非法。', 400);
    }
    const expiresAt = new Date(createdMs + effectiveTtlMs).toISOString();
    const sanitizedActionType = String(redactCompliancePayload(String(actionType || 'external_side_effect')));
    const sanitizedSummary = String(redactCompliancePayload(String(summary || '')));
    const scopedKey = this.#scopedKey(tenantId, requestId);
    const eventSuffix = createHash('sha256').update(scopedKey, 'utf8').digest('hex').slice(0, 24);

    return this.#enqueue(async () => {
      await mkdir(this.#stateRoot, { recursive: true });
      const store = await openStateStore(this.#stateRoot, {
        owner: `hitl-queue-${process.pid}`,
        payloadSchemas: HITL_SCHEMAS,
      });
      try {
        const priorEvents = await readEvents(store);
        const existing = this.#foldRequests(priorEvents, nowIso).get(scopedKey);
        if (existing) {
          if (
            existing.requesterPrincipalId === String(requesterPrincipalId) &&
            existing.planDigest === String(planDigest) &&
            existing.actionType === sanitizedActionType &&
            existing.summary === sanitizedSummary
          ) {
            return { ...existing, idempotentReplay: true };
          }
          throw collectorError(
            'HITL_REQUEST_ID_CONFLICT',
            `同一租户下审批单 ${requestId} 已存在且绑定内容不一致。`,
            409,
          );
        }

        await appendEvent(store, {
          eventId: `req-${eventSuffix}`,
          idempotencyKey: `req-${eventSuffix}`,
          eventType: 'hitl.requested',
          payloadSchemaVersion: 1,
          producer: 'skill-family-studio.hitl-queue',
          payload: {
            requestId: String(requestId),
            tenantId: String(tenantId),
            requesterPrincipalId: String(requesterPrincipalId),
            planDigest: String(planDigest),
            actionType: sanitizedActionType,
            summary: sanitizedSummary,
            createdAt: new Date(createdMs).toISOString(),
            expiresAt,
          },
        });
        if (this.#approvalMode === 'off') {
          await appendEvent(store, {
            eventId: `dec-${eventSuffix}`,
            idempotencyKey: `dec-${eventSuffix}`,
            eventType: 'hitl.decided',
            payloadSchemaVersion: 1,
            producer: 'skill-family-studio.hitl-queue',
            payload: {
              requestId: String(requestId),
              tenantId: String(tenantId),
              approverPrincipalId: String(requesterPrincipalId),
              decision: 'APPROVED',
              reason: 'auto-approved (approvalMode=off)',
              decidedAt: new Date(createdMs).toISOString(),
            },
          });
        }
        const all = await readEvents(store);
        return this.#foldRequests(all, nowIso).get(scopedKey);
      } finally {
        await closeStateStore(store);
      }
    });
  }

  async decideRequest({
    requestId,
    tenantId,
    approverPrincipalId,
    decision,
    reason = '',
    nowIso = new Date().toISOString(),
  } = {}) {
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      throw collectorError('INVALID_HITL_DECISION', 'HITL 裁决只能为 APPROVED 或 REJECTED。', 400);
    }
    const decidedMs = Date.parse(String(nowIso));
    if (!Number.isFinite(decidedMs)) {
      throw collectorError('INVALID_TIMESTAMP', '审批裁决时间戳格式非法。', 400);
    }
    const scopedKey = this.#scopedKey(tenantId, requestId);
    const eventSuffix = createHash('sha256').update(scopedKey, 'utf8').digest('hex').slice(0, 24);

    return this.#enqueue(async () => {
      await mkdir(this.#stateRoot, { recursive: true });
      const store = await openStateStore(this.#stateRoot, {
        owner: `hitl-queue-${process.pid}`,
        payloadSchemas: HITL_SCHEMAS,
      });
      try {
        const existingEvents = await readEvents(store);
        const current = this.#foldRequests(existingEvents, nowIso).get(scopedKey);
        if (!current || current.tenantId !== tenantId) {
          throw collectorError('HITL_REQUEST_NOT_FOUND', `未找到审批单：${String(requestId)}`, 404);
        }
        if (this.#approvalMode === 'dual' && current.requesterPrincipalId === approverPrincipalId) {
          throw collectorError(
            'HITL_SELF_APPROVAL_FORBIDDEN',
            `当前为强监管双人审批模式（approvalMode=dual），申请人 ${approverPrincipalId} 不得自行审批其提交的计划。`,
            403,
          );
        }
        if (current.status === 'EXPIRED') {
          throw collectorError('HITL_REQUEST_EXPIRED', `审批单 ${requestId} 已超过有效期 ${current.expiresAt}。`, 409);
        }
        if (current.status !== 'PENDING') {
          throw collectorError('HITL_ALREADY_DECIDED', `审批单 ${requestId} 已处于终态 ${current.status}。`, 409);
        }

        await appendEvent(store, {
          eventId: `dec-${eventSuffix}`,
          idempotencyKey: `dec-${eventSuffix}`,
          eventType: 'hitl.decided',
          payloadSchemaVersion: 1,
          producer: 'skill-family-studio.hitl-queue',
          payload: {
            requestId: String(requestId),
            tenantId: String(tenantId),
            approverPrincipalId: String(approverPrincipalId),
            decision,
            reason: String(redactCompliancePayload(String(reason || ''))),
            decidedAt: new Date(decidedMs).toISOString(),
          },
        });
        const updated = await readEvents(store);
        return this.#foldRequests(updated, nowIso).get(scopedKey);
      } finally {
        await closeStateStore(store);
      }
    });
  }

  async listRequests({ tenantId = null, nowIso = new Date().toISOString() } = {}) {
    return this.#enqueue(async () => {
      await mkdir(this.#stateRoot, { recursive: true });
      const store = await openStateStore(this.#stateRoot, {
        owner: `hitl-queue-${process.pid}`,
        payloadSchemas: HITL_SCHEMAS,
      });
      try {
        const events = await readEvents(store);
        const all = [...this.#foldRequests(events, nowIso).values()];
        return tenantId ? all.filter(r => r.tenantId === tenantId) : all;
      } finally {
        await closeStateStore(store);
      }
    });
  }

  async verifyExecutionApproval({
    requestId,
    tenantId,
    planDigest,
    nowIso = new Date().toISOString(),
  } = {}) {
    if (!HEX64_RE.test(String(planDigest || ''))) {
      return { approved: false, code: 'INVALID_PLAN_DIGEST' };
    }
    if (this.#approvalMode === 'off') {
      return {
        approved: true,
        code: 'HITL_AUTO_BYPASSED_OFF_MODE',
        approvalMode: 'off',
        requestId: requestId || null,
        planDigest,
      };
    }
    const items = await this.listRequests({ tenantId, nowIso });
    const hit = items.find(r => r.requestId === requestId);
    if (!hit) return { approved: false, code: 'HITL_REQUEST_NOT_FOUND' };
    const expMs = Date.parse(hit.expiresAt);
    const nowMs = Date.parse(String(nowIso));
    if (Number.isFinite(expMs) && Number.isFinite(nowMs) && nowMs > expMs) {
      return { approved: false, code: 'HITL_REQUEST_EXPIRED' };
    }
    if (hit.status !== 'APPROVED') {
      return { approved: false, code: `HITL_STATUS_${hit.status}` };
    }
    if (hit.planDigest !== planDigest) {
      return { approved: false, code: 'HITL_PLAN_DIGEST_MISMATCH' };
    }
    return {
      approved: true,
      code: 'HITL_APPROVED',
      requestId: hit.requestId,
      planDigest: hit.planDigest,
      approverPrincipalId: hit.approverPrincipalId,
      decisionRecordDigest: hit.decisionRecordDigest,
    };
  }
}
