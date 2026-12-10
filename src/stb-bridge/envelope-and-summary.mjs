// @requirement REQ-STUDIO-019
// @feature STU003
// @feature STU008
// @feature STU022
// @scenario S-013
// @scenario S-027
// STB state-event-envelope 哈希链绑定与单条 STB 摘要校验模块。

import { mkdir } from 'node:fs/promises';
import { sealSessionTraceBundle, verifySessionTraceBundleSeal } from 'skill-family-contracts';
import { appendEvent, closeStateStore, openStateStore } from 'skill-family-harness-node';

/**
 * 将已密封 STB 的摘要写入 Foundation state-event-envelope 哈希链，并以 foundation_state_event 重封存绑定。
 */
export async function bindStbToStateEnvelope(stateDir, stbBundle) {
  await mkdir(stateDir, { recursive: true });
  const sealCheck = verifySessionTraceBundleSeal(stbBundle);
  if (!sealCheck.valid) {
    throw new Error(`STB 密封摘要校验未通过，拒绝绑定 state-event-envelope：${sealCheck.errorCode || 'INVALID_SEAL'}`);
  }
  const schemas = {
    'stb.sealed': {
      1: {
        type: 'object',
        properties: {
          bundleId: { type: 'string' },
          attemptId: { type: 'string' },
          bundleDigestSha256: { type: 'string' },
          sealedAt: { type: 'string' },
        },
        required: ['bundleId', 'attemptId', 'bundleDigestSha256', 'sealedAt'],
        additionalProperties: false,
      },
    },
  };
  const store = await openStateStore(stateDir, {
    owner: `studio-stb-binder-${process.pid}`,
    payloadSchemas: schemas,
  });
  try {
    const tag = `${stbBundle.bundleId}-${stbBundle.seal.bundleDigestSha256.slice(0, 12)}`;
    const envelope = await appendEvent(store, {
      eventId: `evt-stb-${tag}`,
      eventType: 'stb.sealed',
      payloadSchemaVersion: 1,
      producer: 'skill-family-studio.stb-bridge',
      idempotencyKey: `stb-seal-${tag}`,
      payload: {
        bundleId: stbBundle.bundleId,
        attemptId: stbBundle.attempt.attemptId,
        bundleDigestSha256: stbBundle.seal.bundleDigestSha256,
        sealedAt: stbBundle.seal.sealedAt,
      },
    });
    const recordDigest = envelope?.record?.recordDigest;
    if (typeof recordDigest !== 'string' || !/^[0-9a-f]{64}$/.test(recordDigest)) {
      throw new Error('Foundation state-store 未返回有效的 64 位 SHA-256 recordDigest');
    }
    const cloned = structuredClone(sealCheck.data);
    const prevSeal = cloned.seal;
    delete cloned.seal;
    return sealSessionTraceBundle(cloned, {
      attemptId: prevSeal.attemptId,
      sealedAt: prevSeal.sealedAt,
      quiescence: prevSeal.quiescence,
      externalBinding: {
        status: 'bound',
        kind: 'foundation_state_event',
        recordDigest,
      },
    });
  } finally {
    await closeStateStore(store);
  }
}

export function summarizeStbEntry(id, sourceLabel, bundle, report, conclusion) {
  const sealRes = verifySessionTraceBundleSeal(bundle);
  const sealValid = Boolean(sealRes.valid);
  const bundleDigest = bundle?.seal?.bundleDigestSha256 || null;
  const reportMatchesSeal =
    !report ||
    (typeof bundleDigest === 'string' && report.recomputedBundleDigestSha256 === bundleDigest);
  const pcMatchesSeal =
    !conclusion ||
    (typeof bundleDigest === 'string' && conclusion?.subject?.revision === `sha256:${bundleDigest}`);
  const integrityValid = Boolean(sealValid && reportMatchesSeal && pcMatchesSeal && (report || conclusion));

  const sessions = Array.isArray(bundle?.sessions) ? bundle.sessions : [];
  const contextAlerts = [];
  for (const sess of sessions) {
    const warnBp = sess?.appliedContextPolicy?.warnRatioBp ?? 4000;
    for (const turn of sess?.turns || []) {
      if (typeof turn?.windowRatioBp === 'number' && turn.windowRatioBp >= warnBp) {
        contextAlerts.push({
          sessionId: sess.sessionId,
          role: sess.role,
          turnIndex: turn.turnIndex,
          windowRatioBp: turn.windowRatioBp,
          warnRatioBp: warnBp,
        });
      }
    }
  }
  const suspectedFabrication = Boolean(
    report?.verdict === 'SUSPECTED_FABRICATION' || report?.suspectedFabrication === true,
  );
  const rawVerdict =
    report?.verdict ||
    (conclusion?.outcome?.code === 'FAILURE_DIAGNOSIS_CLEAR' ? 'PASS' : 'UNVERIFIED');
  const verdict = !integrityValid ? 'TAMPERED_OR_UNVERIFIED' : rawVerdict;

  return {
    id,
    sourceLabel,
    bundleId: bundle.bundleId,
    createdAt: bundle.createdAt,
    sealValid,
    integrityValid,
    bundleDigestSha256: bundleDigest,
    externalBinding: bundle?.seal?.externalBinding || { status: 'pending', kind: null, recordDigest: null },
    subject: bundle.subject,
    attempt: bundle.attempt,
    producer: bundle.producer,
    sessionCount: sessions.length,
    toolCallCount: Array.isArray(bundle?.toolCalls) ? bundle.toolCalls.length : 0,
    claimCount: Array.isArray(bundle?.claims) ? bundle.claims.length : 0,
    contextAlerts,
    suspectedFabrication,
    verdict,
    bundle,
    reconciliationReport: report || null,
    professionalConclusion: conclusion || null,
  };
}
