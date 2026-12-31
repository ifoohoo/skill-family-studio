// @requirement REQ-STUDIO-039
// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261224-2
// @spec SPEC-STUDIO-20261227-3
// 阶段②冷读收据轮次键对齐、跨刷新已归档收据防复活匹配与多会话冻结快照水合辅助。

import { computeSha256HexSync } from '../blueprint-canvas/validation.mjs';
import { ensureSessionBucket } from './dialogue-mod-composer-keys.mjs';
import { evaluatePartialArchiveEligibility } from './review-partial-archive-rules.mjs';
import { hydrateSessionTurnsFromPayload } from './state-tree-session-packs.mjs';

export const MAX_STAGE2_HYDRATED_COLD_SESSIONS = 128;

function normRelPath(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export function extractReceiptBlockFromText(text) {
  const raw = String(text || '');
  const m = /```studio-review-receipt\s*\r?\n([\s\S]*?)\r?\n```/i.exec(raw);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1].trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function resolveTurnKeysForArchive(turn, fallbackTurnId = '') {
  const rawId = String(turn?.id || '').trim();
  const rawRunId = String(turn?.runId || '').trim();
  const rawTurnId = String(turn?.turnId || '').trim();
  const rawFallback = String(fallbackTurnId || '').trim();
  const domTurnId = rawId || rawRunId || rawTurnId || rawFallback;
  const boundTurnId = rawRunId || rawTurnId || rawId || rawFallback;
  const aliasKeys = [...new Set([rawId, rawRunId, rawTurnId, domTurnId, boundTurnId, rawFallback].filter(Boolean))];
  return { domTurnId, boundTurnId, aliasKeys };
}

export function resolveArchivedReviewReceipt(dlg, { sessionId = '', turnId = '', turn = null } = {}) {
  if (!dlg || typeof dlg !== 'object') return null;
  const sid = String(sessionId || '').trim();
  const { aliasKeys } = resolveTurnKeysForArchive(turn, turnId);
  if (sid) {
    const bySess = dlg.archivedReviewReceiptBySessionId?.[sid];
    if (bySess) {
      for (const k of aliasKeys) {
        if (Object.hasOwn(bySess, k)) return bySess[k] || null;
      }
    }
    const directSess = dlg.archivedReviewReceipt?.[sid];
    if (directSess && typeof directSess === 'object') {
      if (aliasKeys.length === 0 || !directSess.turnId || aliasKeys.includes(String(directSess.turnId))) {
        return directSess;
      }
    }
    for (const k of aliasKeys) {
      const legacy = dlg.archivedReceiptByTurnId?.[k];
      if (legacy && legacy.sessionId === sid) return legacy;
    }
    return null;
  }
  for (const k of aliasKeys) {
    const localByTurn = dlg.archivedReceiptByTurnId?.[k];
    if (localByTurn && !localByTurn.sessionId) return localByTurn;
  }
  return null;
}

export function recordArchivedReviewReceipt(dlg, { sessionId = '', turnId = '', turn = null, entry = null } = {}) {
  if (!dlg || typeof dlg !== 'object' || !entry) return;
  const sid = String(sessionId || '').trim();
  const { boundTurnId, aliasKeys } = resolveTurnKeysForArchive(turn, turnId);
  const primaryTid = boundTurnId || String(turnId || '').trim();
  const tagged = { ...entry, ...(sid ? { sessionId: sid } : {}), ...(primaryTid ? { turnId: primaryTid } : {}) };
  if (sid) {
    dlg.archivedReviewReceiptBySessionId = dlg.archivedReviewReceiptBySessionId || {};
    dlg.archivedReviewReceiptBySessionId[sid] = dlg.archivedReviewReceiptBySessionId[sid] || {};
    for (const k of aliasKeys) {
      dlg.archivedReviewReceiptBySessionId[sid][k] = tagged;
    }
    dlg.archivedReviewReceipt = dlg.archivedReviewReceipt || {};
    dlg.archivedReviewReceipt[sid] = tagged;
    return;
  }
  dlg.archivedReceiptByTurnId = dlg.archivedReceiptByTurnId || {};
  for (const k of aliasKeys) {
    dlg.archivedReceiptByTurnId[k] = tagged;
  }
}

export function clearArchivedReviewReceipt(dlg, { sessionId = '', turnId = '', turn = null } = {}) {
  if (!dlg || typeof dlg !== 'object') return;
  const sid = String(sessionId || '').trim();
  const { aliasKeys } = resolveTurnKeysForArchive(turn, turnId);
  if (sid) {
    if (dlg.archivedReviewReceiptBySessionId?.[sid]) {
      for (const k of aliasKeys) delete dlg.archivedReviewReceiptBySessionId[sid][k];
    }
    if (dlg.archivedReviewReceipt && Object.hasOwn(dlg.archivedReviewReceipt, sid)) {
      delete dlg.archivedReviewReceipt[sid];
    }
    for (const k of aliasKeys) {
      if (dlg.archivedReceiptByTurnId?.[k]?.sessionId === sid) delete dlg.archivedReceiptByTurnId[k];
    }
    return;
  }
  for (const k of aliasKeys) {
    if (dlg.archivedReceiptByTurnId && !dlg.archivedReceiptByTurnId[k]?.sessionId) {
      delete dlg.archivedReceiptByTurnId[k];
    }
  }
}

function findReceiptCoveringSnapshotTargets(
  receipts,
  reviewItems,
  requiredSnapshots,
  { strictIndependent = false } = {},
) {
  if (!Array.isArray(requiredSnapshots) || requiredSnapshots.length === 0) return null;
  const normalizedReq = requiredSnapshots.map(s => ({
    relPath: normRelPath(typeof s === 'string' ? s : (s?.relPath ?? s?.path ?? '')),
    sha256: String((typeof s === 'object' && s ? s.sha256 : '') || '').trim().toLowerCase(),
  })).filter(s => s.relPath);
  if (normalizedReq.length === 0) return null;

  let firstMatchedReceipt = null;
  const allCovered = normalizedReq.every(reqSnap => {
    const matchedRec = receipts.find(r => {
      if (!r || typeof r !== 'object') return false;
      if (r.isPassing !== true) return false;
      if (r.verdict && String(r.verdict).trim().toUpperCase() !== 'PASS') return false;
      if (String(r.independenceStatus || '').trim().toLowerCase() === 'same_family_self_review') return false;
      if (strictIndependent ? r.independent !== true : r.independent === false) return false;
      const hashSt = String(r.hashStatus || r.status || '').trim().toLowerCase();
      if (hashSt === 'drifted' || hashSt === 'failed' || hashSt === 'invalid' || hashSt === 'non_independent') return false;
      const targets = Array.isArray(r.targets) ? r.targets : [];
      return targets.some(t => {
        if (!t || typeof t !== 'object') return false;
        const tp = normRelPath(t.path ?? t.relPath ?? '');
        if (tp !== reqSnap.relPath) return false;
        if (String(t.status || '').trim().toLowerCase() !== 'matched') return false;
        const expectedSha = String(t.expectedSha256 || t.sha256 || '').trim().toLowerCase();
        return !reqSnap.sha256 || (Boolean(expectedSha) && expectedSha === reqSnap.sha256);
      });
    });
    if (matchedRec) {
      if (!firstMatchedReceipt) firstMatchedReceipt = matchedRec;
      return true;
    }
    const matchedItem = reviewItems.find(it => {
      if (!it || typeof it !== 'object') return false;
      const ip = normRelPath(it.path || it.relPath);
      if (ip !== reqSnap.relPath) return false;
      const ir = it.independentReview;
      if (!ir || typeof ir !== 'object') return false;
      if (ir.isPassing === false) return false;
      if (ir.verdict && String(ir.verdict).trim().toUpperCase() !== 'PASS') return false;
      if (String(ir.independenceStatus || '').trim().toLowerCase() === 'same_family_self_review') return false;
      if (strictIndependent ? ir.independent !== true : ir.independent === false) return false;
      const irStatus = String(ir.status || ir.hashStatus || '').trim().toLowerCase();
      if (irStatus !== 'matched') return false;
      if (ir.hashStatus && String(ir.hashStatus).trim().toLowerCase() !== 'matched') return false;
      const itemSha = String(it.contentSha256 || '').trim().toLowerCase();
      return !reqSnap.sha256 || (Boolean(itemSha) && itemSha === reqSnap.sha256);
    });
    if (matchedItem?.independentReview && !firstMatchedReceipt) {
      firstMatchedReceipt = matchedItem.independentReview;
    }
    return Boolean(matchedItem);
  });
  return allCovered ? (firstMatchedReceipt || { status: 'matched' }) : null;
}

export function findPersistedReceiptMatch(state, {
  receiptDigest = '',
  sessionId = '',
  turnId = '',
  turn = null,
  targetSnapshots = null,
  receiptPayload = null,
} = {}) {
  const receipts = Array.isArray(state?.snap?.independentReviewSummary?.receipts)
    ? state.snap.independentReviewSummary.receipts
    : [];
  const reviewItems = Array.isArray(state?.snap?.reviewItems) ? state.snap.reviewItems : [];
  const rawTier = state?.snap?.repoTier
    || state?.snap?.reviewSummary?.repoTier
    || (Array.isArray(state?.repos)
      ? state.repos.find(r => r && r.id === (state?.repoId || state?.snap?.repoId))?.repoTier
      : '')
    || '';
  const strictIndependent = String(rawTier).trim().toLowerCase() === 'support';
  const d = String(receiptDigest || '').trim();
  const s = String(sessionId || '').trim();
  const { aliasKeys } = resolveTurnKeysForArchive(turn, turnId);
  const directHit = receipts.find(r => {
    if (!r || typeof r !== 'object') return false;
    if (Number(r.driftedCount) > 0 || String(r.hashStatus || r.status || '').trim().toLowerCase() === 'drifted') return false;
    if (d && String(r.receiptDigest || '').trim() === d) return true;
    const rTurn = String(r.turnId || '').trim();
    return Boolean(s && rTurn && String(r.sessionId || '').trim() === s && aliasKeys.includes(rTurn));
  }) || null;
  if (directHit) return directHit;

  if (Array.isArray(targetSnapshots) && targetSnapshots.length > 0) {
    const verdict = String(receiptPayload?.verdict || '').trim().toUpperCase();
    if (verdict === 'PASS') {
      return findReceiptCoveringSnapshotTargets(receipts, reviewItems, targetSnapshots, { strictIndependent });
    }
    if (receiptPayload) {
      const elig = evaluatePartialArchiveEligibility({ receiptPayload, targetSnapshots });
      if (elig?.canPartialArchive && Array.isArray(elig.passedPaths) && elig.passedPaths.length > 0) {
        const passedSet = new Set(elig.passedPaths.map(normRelPath));
        const passedSnaps = targetSnapshots.filter(sn => passedSet.has(normRelPath(sn?.relPath ?? sn?.path ?? sn)));
        if (passedSnaps.length > 0) {
          return findReceiptCoveringSnapshotTargets(receipts, reviewItems, passedSnaps, { strictIndependent });
        }
      }
    }
  }
  return null;
}

export function resolveColdMetaForSession(dlg, curRepoId, sessionId, metaCandidate = null, activeMeta = null) {
  const sid = String(sessionId || '').trim();
  const ownBySid = sid ? (dlg?.coldReviewMetaBySessionId?.[sid] || null) : null;
  if (ownBySid && Array.isArray(ownBySid.targetSnapshots) && ownBySid.targetSnapshots.length > 0) return ownBySid;
  const fromCandidate = metaCandidate?.coldReviewMeta;
  if (fromCandidate && Array.isArray(fromCandidate.targetSnapshots) && fromCandidate.targetSnapshots.length > 0) {
    const candSid = String(metaCandidate?.sessionId || fromCandidate.sessionId || '').trim();
    if (!candSid || !sid || candSid === sid) {
      return {
        ...fromCandidate,
        repoId: fromCandidate.repoId || curRepoId,
        sessionId: candSid || sid || null,
        reviewerHostId: fromCandidate.reviewerHostId || metaCandidate?.hostId || null,
        reviewerModelId: fromCandidate.reviewerModelId || metaCandidate?.modelId || null,
        reviewMode: fromCandidate.reviewMode || 'full_cold_read',
      };
    }
  }
  const activeCold = activeMeta?.coldReviewMeta;
  const activeSid = String(activeMeta?.sessionId || activeCold?.sessionId || '').trim();
  if (activeCold && Array.isArray(activeCold.targetSnapshots) && activeCold.targetSnapshots.length > 0 && (!activeSid || !sid || activeSid === sid)) {
    return {
      ...activeCold,
      repoId: activeCold.repoId || curRepoId,
      sessionId: activeSid || sid || null,
      reviewerHostId: activeCold.reviewerHostId || activeMeta?.hostId || null,
      reviewerModelId: activeCold.reviewerModelId || activeMeta?.modelId || null,
      reviewMode: activeCold.reviewMode || 'full_cold_read',
    };
  }
  return null;
}

export function backfillColdReviewMetaFromSession(dlg, repoId, sessObj) {
  if (!dlg || typeof dlg !== 'object' || !sessObj || typeof sessObj !== 'object') return null;
  const sid = String(sessObj.sessionId || '').trim();
  const snaps = sessObj.coldReviewMeta?.targetSnapshots;
  if (!sid || !Array.isArray(snaps) || snaps.length === 0) return null;
  const normRepo = String(repoId || sessObj.repoId || 'default').trim() || 'default';
  dlg.coldReviewMetaBySessionId = dlg.coldReviewMetaBySessionId || Object.create(null);
  const existing = dlg.coldReviewMetaBySessionId[sid];
  const merged = {
    ...(existing && typeof existing === 'object' ? existing : {}),
    ...sessObj.coldReviewMeta,
    repoId: sessObj.coldReviewMeta.repoId || existing?.repoId || normRepo,
    sessionId: sid,
    reviewerHostId: sessObj.coldReviewMeta.reviewerHostId || sessObj.hostId || existing?.reviewerHostId || null,
    reviewerModelId: sessObj.coldReviewMeta.reviewerModelId || sessObj.modelId || existing?.reviewerModelId || null,
    reviewMode: sessObj.coldReviewMeta.reviewMode || existing?.reviewMode || 'full_cold_read',
  };
  dlg.coldReviewMetaBySessionId[sid] = merged;
  const bucket = ensureSessionBucket(dlg, normRepo, sid);
  bucket.meta = {
    ...(bucket.meta && typeof bucket.meta === 'object' ? bucket.meta : {}),
    ...sessObj,
    sessionId: sid,
    coldReviewMeta: merged,
  };
  return merged;
}

export function findPendingColdReviewReceiptTurns(dlg, curRepoId, state = null) {
  if (!dlg || typeof dlg !== 'object') return [];
  const repoKey = String(curRepoId || '').trim();
  const activeSid = String(dlg.activeSessionByRepo?.[repoKey] ?? dlg.activeSessionId ?? '').trim();
  const activeMeta = (repoKey && dlg.activeSessionMetaByRepo?.[repoKey]) || {};
  const candidates = [];
  const seenKeys = new Set();

  const pushTurns = (turns, fallbackSid, meta) => {
    if (!Array.isArray(turns) || turns.length === 0) return;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (!turn || turn.role !== 'assistant' || turn.isStreaming) continue;
      const receipt = extractReceiptBlockFromText(turn.text);
      if (!receipt) continue;
      const sid = String(turn.serverSessionId || fallbackSid || '').trim();
      const { domTurnId, boundTurnId } = resolveTurnKeysForArchive(turn, `turn-${i}`);
      const dedupeKey = `${sid || '__local__'}::${boundTurnId || domTurnId}`;
      const domFlightKey = `${sid || '__local__'}::${domTurnId}`;
      if (seenKeys.has(dedupeKey) || seenKeys.has(domFlightKey)) break;
      seenKeys.add(dedupeKey);
      seenKeys.add(domFlightKey);
      const justArchivedInPanel = Boolean(
        dlg._stage2JustArchivedKeys?.[dedupeKey] || dlg._stage2JustArchivedKeys?.[domFlightKey],
      );
      const archived = resolveArchivedReviewReceipt(dlg, { sessionId: sid, turnId: domTurnId, turn });
      if (archived && !archived.isError && !justArchivedInPanel) break;
      const effMeta = meta && typeof meta === 'object' ? meta : (sid && sid === activeSid ? activeMeta : {});
      const resolvedColdMeta = resolveColdMetaForSession(dlg, repoKey, sid, effMeta, sid === activeSid ? activeMeta : null);
      if (state && !justArchivedInPanel && (!archived || !archived.isError)) {
        const receiptDigest = `sha256:${computeSha256HexSync(JSON.stringify(receipt))}`;
        const persisted = findPersistedReceiptMatch(state, {
          receiptDigest,
          sessionId: sid,
          turnId: domTurnId,
          turn,
          targetSnapshots: resolvedColdMeta?.targetSnapshots || null,
          receiptPayload: receipt,
        });
        if (persisted) break;
      }
      candidates.push({
        turn,
        sessionId: sid,
        meta: effMeta,
        isActiveSession: Boolean(sid ? sid === activeSid : !activeSid),
      });
      break;
    }
  };

  if (repoKey && Array.isArray(dlg.turnsByRepo?.[repoKey])) {
    pushTurns(dlg.turnsByRepo[repoKey], activeSid, activeMeta);
  }
  const buckets = dlg.sessionBucketsByKey && typeof dlg.sessionBucketsByKey === 'object'
    ? Object.values(dlg.sessionBucketsByKey)
    : [];
  const repoBuckets = buckets
    .filter(b => b && (!repoKey || !b.repoId || String(b.repoId) === repoKey))
    .sort((a, b) => {
      const aActive = String(a.sessionId || '') === activeSid ? 1 : 0;
      const bActive = String(b.sessionId || '') === activeSid ? 1 : 0;
      return bActive - aActive;
    });
  for (const bucket of repoBuckets) {
    const bSid = bucket.sessionId && bucket.sessionId !== '__draft__' ? String(bucket.sessionId) : '';
    pushTurns(bucket.turns, bSid, bucket.meta || (bSid === activeSid ? activeMeta : {}));
  }
  return candidates;
}

export async function hydrateCompletedColdReviewSessionsForStage2({
  state,
  dlg,
  repoId,
  writable = false,
  apiJson = null,
  onHydrated = null,
} = {}) {
  const repoKey = String(repoId || state?.repoId || '').trim();
  if (
    !dlg
    || !repoKey
    || !writable
    || typeof apiJson !== 'function'
    || state?.readonly
    || state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer'
  ) {
    return { ok: false, skipped: true, hydratedCount: 0 };
  }
  dlg._stage2ColdSessionsHydratingByRepo = dlg._stage2ColdSessionsHydratingByRepo || Object.create(null);
  dlg._stage2ColdSessionsHydratedByRepo = dlg._stage2ColdSessionsHydratedByRepo || Object.create(null);
  if (dlg._stage2ColdSessionsHydratingByRepo[repoKey]) {
    return dlg._stage2ColdSessionsHydratingByRepo[repoKey];
  }
  if (dlg._stage2ColdSessionsHydratedByRepo[repoKey]) {
    return { ok: true, skipped: true, hydratedCount: 0 };
  }
  const job = (async () => {
    let hydratedCount = 0;
    try {
      const res = await apiJson(
        `/api/studio/sessions?repo=${encodeURIComponent(repoKey)}&role=review&summary=1`,
        { cache: 'no-store' },
      ).catch(() => null);
      const summaries = Array.isArray(res?.sessions) ? res.sessions : [];
      const eligible = summaries
        .filter(s => s && s.sessionId && s.hasColdReviewMeta === true && s.hasCompletedAssistantTurn === true)
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, MAX_STAGE2_HYDRATED_COLD_SESSIONS);
      for (const sum of eligible) {
        const sid = String(sum.sessionId).trim();
        const bucket = ensureSessionBucket(dlg, repoKey, sid);
        const hasTurns = Array.isArray(bucket.turns) && bucket.turns.length > 0;
        const hasMeta = Array.isArray(dlg.coldReviewMetaBySessionId?.[sid]?.targetSnapshots)
          && dlg.coldReviewMetaBySessionId[sid].targetSnapshots.length > 0;
        if (hasTurns && hasMeta) continue;
        const detail = await apiJson(
          `/api/studio/sessions/${encodeURIComponent(sid)}?repo=${encodeURIComponent(repoKey)}`,
          { cache: 'no-store' },
        ).catch(() => null);
        const sessObj = detail?.session || (detail && detail.ok !== false ? detail : null);
        if (!sessObj || typeof sessObj !== 'object') continue;
        backfillColdReviewMetaFromSession(dlg, repoKey, sessObj);
        if (!bucket.streamingActive && (!Array.isArray(bucket.turns) || bucket.turns.length === 0)) {
          bucket.turns = hydrateSessionTurnsFromPayload(sessObj);
        }
        hydratedCount += 1;
      }
      dlg._stage2ColdSessionsHydratedByRepo[repoKey] = true;
      if (hydratedCount > 0 && typeof onHydrated === 'function') {
        onHydrated(hydratedCount);
      }
      return { ok: true, skipped: false, hydratedCount };
    } finally {
      delete dlg._stage2ColdSessionsHydratingByRepo[repoKey];
    }
  })();
  dlg._stage2ColdSessionsHydratingByRepo[repoKey] = job;
  return job;
}
