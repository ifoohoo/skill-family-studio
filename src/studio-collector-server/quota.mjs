// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 多租户 Token 与成本配额熔断器（含单次上限、幂等重放与 Foundation UsageGuard 持久化）

import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  HARNESS_ERROR_KINDS,
  appendUsageEvent,
  closeUsageGuard,
  openUsageGuard,
  readUsage,
} from 'skill-family-harness-node';
import { SAFE_ID_RE, assertNonNegativeSafeInt, collectorError } from './shared.mjs';

const USAGE_SCHEMAS = Object.freeze({
  'quota.usage': {
    1: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        delta: { type: 'integer' },
      },
      required: ['runId', 'delta'],
      additionalProperties: false,
    },
  },
});

export class QuotaCircuitBreaker {
  #storageRoot;
  #enforced;
  #policies = new Map();
  #recordedRuns = new Map();
  #queue = Promise.resolve();

  constructor({ storageRoot, tenantQuotas = {}, enforced = true } = {}) {
    if (typeof storageRoot !== 'string' || !storageRoot.trim()) {
      throw collectorError('INVALID_QUOTA_ROOT', 'QuotaCircuitBreaker 需要非空 storageRoot。', 500);
    }
    this.#storageRoot = storageRoot;
    this.#enforced = Boolean(enforced);
    for (const [tenantId, policy] of Object.entries(tenantQuotas || {})) {
      this.setTenantQuota(tenantId, policy);
    }
  }

  get enforced() {
    return this.#enforced;
  }

  setTenantQuota(tenantId, policy = {}) {
    if (!SAFE_ID_RE.test(String(tenantId || ''))) {
      throw collectorError('INVALID_TENANT_ID', `非法租户标识：${String(tenantId)}`, 400);
    }
    const maxTotalTokens = Number(policy.maxTotalTokens ?? 5_000_000);
    const maxCostMicrosUsd = Number(policy.maxCostMicrosUsd ?? 50_000_000);
    const maxSingleRunTokens = Number(policy.maxSingleRunTokens ?? 500_000);
    if (
      !Number.isSafeInteger(maxTotalTokens) ||
      maxTotalTokens < 0 ||
      !Number.isSafeInteger(maxCostMicrosUsd) ||
      maxCostMicrosUsd < 0 ||
      !Number.isSafeInteger(maxSingleRunTokens) ||
      maxSingleRunTokens < 0
    ) {
      throw collectorError('INVALID_QUOTA_POLICY', '配额上限必须为非负安全整数。', 400);
    }
    this.#policies.set(tenantId, { maxTotalTokens, maxCostMicrosUsd, maxSingleRunTokens });
  }

  get summary() {
    return {
      enabled: true,
      enforced: this.#enforced,
      configuredTenants: [...this.#policies.keys()].sort(),
    };
  }

  #getPolicy(tenantId) {
    return (
      this.#policies.get(tenantId) || {
        maxTotalTokens: 5_000_000,
        maxCostMicrosUsd: 50_000_000,
        maxSingleRunTokens: 500_000,
      }
    );
  }

  #enqueue(fn) {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => {});
    return next;
  }

  async evaluateAndRecord({
    tenantId,
    runId = `run-${randomUUID()}`,
    tokensDelta = 0,
    costMicrosUsdDelta = 0,
    dryRun = false,
  } = {}) {
    if (!SAFE_ID_RE.test(String(tenantId || '')) || !SAFE_ID_RE.test(String(runId || ''))) {
      throw collectorError('INVALID_QUOTA_IDENTITY', 'tenantId 与 runId 必须为合法安全标识符。', 400);
    }
    const safeTokens = assertNonNegativeSafeInt(tokensDelta, 'tokensDelta');
    const safeCost = assertNonNegativeSafeInt(costMicrosUsdDelta, 'costMicrosUsdDelta');
    const policy = this.#getPolicy(tenantId);

    if (this.#enforced && safeTokens > policy.maxSingleRunTokens) {
      return {
        allowed: false,
        code: 'QUOTA_CIRCUIT_OPEN',
        dimension: 'single_run_tokens',
        limit: policy.maxSingleRunTokens,
        projected: safeTokens,
        tenantId,
      };
    }

    return this.#enqueue(async () => {
      const runKey = `${tenantId}:${runId}`;
      const priorRun = this.#recordedRuns.get(runKey);
      if (!dryRun && priorRun) {
        if (priorRun.tokensDelta !== safeTokens || priorRun.costMicrosUsdDelta !== safeCost) {
          throw collectorError(
            'QUOTA_RUN_ID_CONFLICT',
            `同一租户下 runId ${runId} 已记录过不同的用量增量。`,
            409,
          );
        }
        return { ...priorRun.result, idempotentReplay: true };
      }

      const tenantDir = path.join(this.#storageRoot, `tenant-${tenantId}`);
      const lockRoot = path.join(tenantDir, 'locks');
      await mkdir(lockRoot, { recursive: true });

      const tokGuard = await openUsageGuard({
        stateRoot: path.join(tenantDir, 'tokens-store'),
        lockRoot,
        lockPath: 'tokens.lock',
        owner: `quota-tok-${process.pid}`,
        payloadSchemas: USAGE_SCHEMAS,
        initial: 0,
        upperBound: this.#enforced ? policy.maxTotalTokens : Number.MAX_SAFE_INTEGER,
        reducer: (acc, rec) => acc + Number(rec.payload?.delta || 0),
      });
      let costGuard = null;
      try {
        costGuard = await openUsageGuard({
          stateRoot: path.join(tenantDir, 'cost-store'),
          lockRoot,
          lockPath: 'cost.lock',
          owner: `quota-cost-${process.pid}`,
          payloadSchemas: USAGE_SCHEMAS,
          initial: 0,
          upperBound: this.#enforced ? policy.maxCostMicrosUsd : Number.MAX_SAFE_INTEGER,
          reducer: (acc, rec) => acc + Number(rec.payload?.delta || 0),
        });

        const currentTokens = await readUsage(tokGuard);
        const currentCost = await readUsage(costGuard);

        if (this.#enforced && currentTokens + safeTokens > policy.maxTotalTokens) {
          return {
            allowed: false,
            code: 'QUOTA_CIRCUIT_OPEN',
            dimension: 'tenant_total_tokens',
            limit: policy.maxTotalTokens,
            current: currentTokens,
            projected: currentTokens + safeTokens,
            tenantId,
          };
        }
        if (this.#enforced && currentCost + safeCost > policy.maxCostMicrosUsd) {
          return {
            allowed: false,
            code: 'QUOTA_CIRCUIT_OPEN',
            dimension: 'tenant_cost_micros_usd',
            limit: policy.maxCostMicrosUsd,
            current: currentCost,
            projected: currentCost + safeCost,
            tenantId,
          };
        }

        if (!dryRun && (safeTokens > 0 || safeCost > 0)) {
          await appendUsageEvent(tokGuard, {
            eventId: `tok-${runId}`,
            idempotencyKey: `tok-${runId}`,
            eventType: 'quota.usage',
            payloadSchemaVersion: 1,
            producer: 'skill-family-studio.quota-breaker',
            payload: { runId: String(runId), delta: safeTokens },
          });
          await appendUsageEvent(costGuard, {
            eventId: `cost-${runId}`,
            idempotencyKey: `cost-${runId}`,
            eventType: 'quota.usage',
            payloadSchemaVersion: 1,
            producer: 'skill-family-studio.quota-breaker',
            payload: { runId: String(runId), delta: safeCost },
          });
        }

        const totalTokensUsed = dryRun ? currentTokens : await readUsage(tokGuard);
        const totalCostMicrosUsdUsed = dryRun ? currentCost : await readUsage(costGuard);
        const projectedTokens = dryRun ? currentTokens + safeTokens : totalTokensUsed;
        const projectedCost = dryRun ? currentCost + safeCost : totalCostMicrosUsdUsed;
        const advisoryExceeded =
          !this.#enforced &&
          (safeTokens > policy.maxSingleRunTokens ||
            projectedTokens > policy.maxTotalTokens ||
            projectedCost > policy.maxCostMicrosUsd);
        const outcome = {
          allowed: true,
          code: advisoryExceeded ? 'QUOTA_ADVISORY_EXCEEDED' : 'QUOTA_OK',
          enforced: this.#enforced,
          advisoryExceeded,
          tenantId,
          totalTokensUsed,
          totalCostMicrosUsdUsed,
          limits: policy,
        };
        if (!dryRun) {
          this.#recordedRuns.set(runKey, {
            tokensDelta: safeTokens,
            costMicrosUsdDelta: safeCost,
            result: outcome,
          });
        }
        return outcome;
      } catch (err) {
        if (err?.details?.kind === HARNESS_ERROR_KINDS.UPPER_BOUND_EXCEEDED) {
          return {
            allowed: false,
            code: 'QUOTA_CIRCUIT_OPEN',
            dimension: 'foundation_usage_guard',
            limit: err.details.upperBound,
            projected: err.details.projected,
            tenantId,
          };
        }
        if (err?.code === 'SFC2004') {
          throw collectorError('QUOTA_RUN_ID_CONFLICT', `同一租户下 runId ${runId} 已记录过不同的用量增量。`, 409);
        }
        throw err;
      } finally {
        if (costGuard) await closeUsageGuard(costGuard).catch(() => {});
        await closeUsageGuard(tokGuard).catch(() => {});
      }
    });
  }
}
