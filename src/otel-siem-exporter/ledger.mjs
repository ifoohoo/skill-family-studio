// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 防篡改合规审计账本（哈希链、快照锚点、留存锁核验与幂等入账）模块。

import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { canonicalJson } from 'skill-family-contracts';
import {
  STATE_GENESIS_DIGEST,
  appendEvent,
  closeStateStore,
  openStateStore,
  readEvents,
  verifyStateStore,
  writeSnapshot,
} from 'skill-family-harness-node';
import {
  HEX64_RE,
  MIN_RETENTION_DAYS,
  assertValidRetentionDays,
  complianceError,
  deriveHexId,
  evaluateRetentionPurgeEligibility,
  redactCompliancePayload,
  scrubSingleString,
} from './redaction-and-retention.mjs';

const AUDIT_SNAPSHOT_INITIAL = Object.freeze({
  count: 0,
  headDigest: STATE_GENESIS_DIGEST,
});

function reduceAuditSnapshot(acc, rec) {
  return {
    count: Number(acc?.count || 0) + 1,
    headDigest: rec.recordDigest,
  };
}

const AUDIT_EVENT_SCHEMAS = Object.freeze({
  'compliance.audit': {
    1: {
      type: 'object',
      properties: {
        occurredAt: { type: 'string' },
        tenantId: { type: 'string' },
        actorId: { type: 'string' },
        action: { type: 'string' },
        target: { type: 'string' },
        decision: { type: 'string' },
        category: { type: 'string' },
        detailsJson: { type: 'string' },
      },
      required: [
        'occurredAt',
        'tenantId',
        'actorId',
        'action',
        'target',
        'decision',
        'category',
        'detailsJson',
      ],
      additionalProperties: false,
    },
  },
});

export class ComplianceAuditLedger {
  #stateRoot;
  #retentionDays;
  #enforceRetentionFloor;
  #owner;
  #highWaterCount = 0;
  #queue = Promise.resolve();

  constructor({
    stateRoot,
    retentionDays = MIN_RETENTION_DAYS,
    enforceRetentionFloor = true,
    owner = `studio-compliance-ledger-${process.pid}`,
  } = {}) {
    if (typeof stateRoot !== 'string' || !stateRoot.trim()) {
      throw complianceError('INVALID_LEDGER_ROOT', 'ComplianceAuditLedger 需要非空的 stateRoot 目录路径。');
    }
    this.#stateRoot = stateRoot;
    this.#enforceRetentionFloor = Boolean(enforceRetentionFloor);
    this.#retentionDays = assertValidRetentionDays(retentionDays, {
      enforceDengbaoFloor: this.#enforceRetentionFloor,
    });
    this.#owner = owner;
  }

  get retentionDays() {
    return this.#retentionDays;
  }

  get enforceRetentionFloor() {
    return this.#enforceRetentionFloor;
  }

  get stateRoot() {
    return this.#stateRoot;
  }

  #enqueue(fn) {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => {});
    return next;
  }

  async appendAuditRecord({
    eventId = null,
    idempotencyKey = null,
    tenantId = 'default',
    actorId = 'anonymous',
    action,
    target = '*',
    decision,
    category = 'governance',
    occurredAt = new Date().toISOString(),
    details = {},
  } = {}) {
    if (typeof action !== 'string' || !action.trim()) {
      throw complianceError('INVALID_AUDIT_ACTION', '审计记录必须包含非空 action。');
    }
    if (typeof decision !== 'string' || !decision.trim()) {
      throw complianceError('INVALID_AUDIT_DECISION', '审计记录必须包含非空 decision。');
    }
    const sanitizedDetails = redactCompliancePayload(details ?? {});
    const safePayload = {
      occurredAt: String(occurredAt),
      tenantId: scrubSingleString(String(tenantId || 'default'), true),
      actorId: scrubSingleString(String(actorId || 'anonymous'), true),
      action: scrubSingleString(action.trim(), true),
      target: scrubSingleString(String(target || '*'), true),
      decision: scrubSingleString(decision.trim(), true),
      category: scrubSingleString(String(category || 'governance'), true),
      detailsJson: canonicalJson(sanitizedDetails),
    };
    const effectiveEventId = eventId
      ? String(eventId)
      : idempotencyKey
        ? `aud-${deriveHexId(idempotencyKey, 24)}`
        : `aud-${randomUUID()}`;
    const effectiveIdempotencyKey = String(idempotencyKey || effectiveEventId);

    return this.#enqueue(async () => {
      await mkdir(this.#stateRoot, { recursive: true });
      const store = await openStateStore(this.#stateRoot, {
        owner: this.#owner,
        payloadSchemas: AUDIT_EVENT_SCHEMAS,
      });
      try {
        if (idempotencyKey) {
          const prior = await readEvents(store, { afterSequence: 0 });
          this.#highWaterCount = Math.max(this.#highWaterCount, prior.length);
          const matched = prior.find(r => r.idempotencyKey === effectiveIdempotencyKey);
          if (matched) {
            let parsedPriorDetails = sanitizedDetails;
            try {
              parsedPriorDetails = JSON.parse(matched.payload?.detailsJson || '{}');
            } catch {}
            return {
              appended: false,
              sequence: matched.sequence,
              eventId: matched.eventId,
              prevDigest: matched.prevDigest,
              recordDigest: matched.recordDigest,
              occurredAt: matched.payload?.occurredAt || safePayload.occurredAt,
              tenantId: matched.payload?.tenantId || safePayload.tenantId,
              actorId: matched.payload?.actorId || safePayload.actorId,
              action: matched.payload?.action || safePayload.action,
              target: matched.payload?.target || safePayload.target,
              decision: matched.payload?.decision || safePayload.decision,
              category: matched.payload?.category || safePayload.category,
              details: parsedPriorDetails,
            };
          }
        }

        const res = await appendEvent(store, {
          eventId: effectiveEventId,
          idempotencyKey: effectiveIdempotencyKey,
          eventType: 'compliance.audit',
          payloadSchemaVersion: 1,
          producer: 'skill-family-studio.compliance-ledger',
          payload: safePayload,
        });
        const allEvents = await readEvents(store, { afterSequence: 0 });
        const snapState = allEvents.reduce(reduceAuditSnapshot, AUDIT_SNAPSHOT_INITIAL);
        await writeSnapshot(store, snapState, {
          reducer: reduceAuditSnapshot,
          initial: AUDIT_SNAPSHOT_INITIAL,
        });
        this.#highWaterCount = Math.max(this.#highWaterCount, allEvents.length);

        return {
          appended: Boolean(res.appended),
          sequence: res.record.sequence,
          eventId: res.record.eventId,
          prevDigest: res.record.prevDigest,
          recordDigest: res.record.recordDigest,
          occurredAt: safePayload.occurredAt,
          tenantId: safePayload.tenantId,
          actorId: safePayload.actorId,
          action: safePayload.action,
          target: safePayload.target,
          decision: safePayload.decision,
          category: safePayload.category,
          details: sanitizedDetails,
        };
      } finally {
        await closeStateStore(store);
      }
    });
  }

  async readRawEnvelopes({ afterSequence = 0 } = {}) {
    return this.#enqueue(async () => {
      await mkdir(this.#stateRoot, { recursive: true });
      const store = await openStateStore(this.#stateRoot, {
        owner: this.#owner,
        payloadSchemas: AUDIT_EVENT_SCHEMAS,
      });
      try {
        return await readEvents(store, { afterSequence });
      } finally {
        await closeStateStore(store);
      }
    });
  }

  async verifyRetentionIntegrity({ nowIso = new Date().toISOString() } = {}) {
    return this.#enqueue(async () => {
      try {
        await mkdir(this.#stateRoot, { recursive: true });
        const store = await openStateStore(this.#stateRoot, {
          owner: this.#owner,
          payloadSchemas: AUDIT_EVENT_SCHEMAS,
        });
        try {
          const storeCheck = await verifyStateStore(store, {
            reducer: reduceAuditSnapshot,
            initial: AUDIT_SNAPSHOT_INITIAL,
          });
          if (!storeCheck.valid) {
            return {
              valid: false,
              errorCode: 'AUDIT_HASH_CHAIN_BROKEN',
              snapshotStatus: storeCheck.snapshotStatus,
              retentionDays: this.#retentionDays,
              recordCount: storeCheck.eventCount ?? 0,
            };
          }

          const records = await readEvents(store, { afterSequence: 0 });
          if (records.length < this.#highWaterCount) {
            return {
              valid: false,
              errorCode: 'AUDIT_TAIL_TRUNCATED',
              retentionDays: this.#retentionDays,
              recordCount: records.length,
              expectedMinCount: this.#highWaterCount,
            };
          }
          if (records.length > 0 && storeCheck.snapshotStatus !== 'verified') {
            return {
              valid: false,
              errorCode: 'AUDIT_SNAPSHOT_ANCHOR_MISSING',
              snapshotStatus: storeCheck.snapshotStatus,
              retentionDays: this.#retentionDays,
              recordCount: records.length,
            };
          }
          this.#highWaterCount = Math.max(this.#highWaterCount, records.length);

          let expectedPrev = STATE_GENESIS_DIGEST;
          let expectedSeq = 1;
          let purgeProtectedCount = 0;
          let earliestOccurredAt = null;
          let latestOccurredAt = null;

          for (const rec of records) {
            if (
              rec.sequence !== expectedSeq ||
              rec.prevDigest !== expectedPrev ||
              typeof rec.recordDigest !== 'string' ||
              !HEX64_RE.test(rec.recordDigest)
            ) {
              return {
                valid: false,
                errorCode: 'AUDIT_HASH_CHAIN_BROKEN',
                retentionDays: this.#retentionDays,
                recordCount: records.length,
                brokenAtSequence: rec.sequence ?? expectedSeq,
              };
            }
            const occurredAt = rec.payload?.occurredAt || null;
            if (occurredAt) {
              if (!earliestOccurredAt || occurredAt < earliestOccurredAt) earliestOccurredAt = occurredAt;
              if (!latestOccurredAt || occurredAt > latestOccurredAt) latestOccurredAt = occurredAt;
            }
            const elig = evaluateRetentionPurgeEligibility({
              occurredAt,
              nowIso,
              retentionDays: this.#retentionDays,
              enforceDengbaoFloor: this.#enforceRetentionFloor,
            });
            if (!elig.purgeAllowed) purgeProtectedCount += 1;
            expectedPrev = rec.recordDigest;
            expectedSeq += 1;
          }

          return {
            valid: true,
            errorCode: null,
            snapshotStatus: storeCheck.snapshotStatus,
            retentionDays: this.#retentionDays,
            genesisDigest: STATE_GENESIS_DIGEST,
            recordCount: records.length,
            headDigest: expectedPrev,
            earliestOccurredAt,
            latestOccurredAt,
            purgeProtectedCount,
          };
        } finally {
          await closeStateStore(store);
        }
      } catch (err) {
        return {
          valid: false,
          errorCode: 'AUDIT_LEDGER_TAMPERED_OR_UNREADABLE',
          retentionDays: this.#retentionDays,
          detail: redactCompliancePayload(err?.message || String(err)),
        };
      }
    });
  }

  async assertPurgePermitted({ nowIso = new Date().toISOString() } = {}) {
    const integrity = await this.verifyRetentionIntegrity({ nowIso });
    if (!integrity.valid) {
      throw complianceError(
        integrity.errorCode || 'AUDIT_LEDGER_TAMPERED',
        `审计账本完整性核验未通过（${integrity.errorCode || 'INVALID'}），禁止执行清理。`,
      );
    }
    const records = await this.readRawEnvelopes({ afterSequence: 0 });
    if (!this.#enforceRetentionFloor) {
      return { purgePermitted: true, checkedCount: records.length, retentionLockEnforced: false };
    }
    for (const rec of records) {
      const elig = evaluateRetentionPurgeEligibility({
        occurredAt: rec.payload?.occurredAt,
        nowIso,
        retentionDays: this.#retentionDays,
        enforceDengbaoFloor: true,
      });
      if (!elig.purgeAllowed) {
        throw complianceError(
          'RETENTION_LOCK_ACTIVE',
          `审计记录 #${rec.sequence}（${rec.eventId}）仍在 ${this.#retentionDays} 天强制留存期内（剩余 ${elig.remainingDays} 天），禁止清理。`,
        );
      }
    }
    return { purgePermitted: true, checkedCount: records.length };
  }
}
