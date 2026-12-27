// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

/**
 * 审阅批注、审阅结论变更与 L2/L3 修订流转状态机操作。
 */

import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  VALID_DECISION_STATUSES,
  VALID_DISPOSITIONS,
  assertSafeObjectKeys,
  cleanString,
  computeEffectiveReviewStatus,
  countUnresolvedAnnotationsForTarget,
  qualifyRepoTargetId,
  splitQualifiedTargetId,
} from './targets.mjs';

export function applyAnnotationMutation(
  store,
  body,
  { repoId, now = new Date().toISOString(), extraSecrets = [] } = {},
) {
  assertSafeObjectKeys(body, '批注请求体');
  const action = body.action ?? 'create';
  const maskText = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });

  const syncReviewingAfterAnnotationClear = qualifiedTarget => {
    const remainingUnresolved = countUnresolvedAnnotationsForTarget(store, qualifiedTarget);
    if (remainingUnresolved === 0 && Object.hasOwn(store.decisions, qualifiedTarget)) {
      const cur = store.decisions[qualifiedTarget];
      if (cur.status === 'reviewing') {
        if (!cur.dispositionIntent && !cur.note) {
          delete store.decisions[qualifiedTarget];
        } else {
          store.decisions[qualifiedTarget] = { ...cur, status: 'pending', updatedAt: now };
        }
      }
    }
  };

  if (action === 'create') {
    const qualifiedTarget = qualifyRepoTargetId(repoId, body.target);
    const text = maskText(cleanString(body.body ?? body.text, 4000));
    if (!text) {
      throw Object.assign(new Error('批注正文不能为空；请填写具体修改建议或审阅疑问。'), { statusCode: 400 });
    }
    const cleanAnchor = cleanString(body.anchor, 160);
    const cleanQuote = cleanString(body.quote, 1000);
    const cleanAuthor = cleanString(body.author, 80) || '审阅者';
    const annotation = {
      id: `ann-${randomUUID().slice(0, 12)}`,
      target: qualifiedTarget,
      anchor: cleanAnchor ? maskText(cleanAnchor) : null,
      quote: cleanQuote ? maskText(cleanQuote) : null,
      body: text,
      author: maskText(cleanAuthor),
      resolved: false,
      createdAt: now,
      updatedAt: now,
    };
    store.annotations.push(annotation);
    return { annotation, effectiveStatus: computeEffectiveReviewStatus(qualifiedTarget, store) };
  }

  if (action === 'resolve' || action === 'toggle') {
    const id = cleanString(body.id, 80);
    const found = store.annotations.find(item => item.id === id);
    if (!found) throw Object.assign(new Error(`未找到对应的批注记录：${id}`), { statusCode: 404 });
    found.resolved = typeof body.resolved === 'boolean' ? body.resolved : !found.resolved;
    found.updatedAt = now;
    syncReviewingAfterAnnotationClear(found.target);
    return { annotation: found, effectiveStatus: computeEffectiveReviewStatus(found.target, store) };
  }

  if (action === 'delete') {
    const id = cleanString(body.id, 80);
    const found = store.annotations.find(item => item.id === id);
    if (!found) throw Object.assign(new Error(`未找到对应的批注记录：${id}`), { statusCode: 404 });
    store.annotations = store.annotations.filter(item => item.id !== id);
    syncReviewingAfterAnnotationClear(found.target);
    return { deletedId: id, target: found.target, effectiveStatus: computeEffectiveReviewStatus(found.target, store) };
  }

  throw Object.assign(
    new Error(`不支持的批注操作 "${action}"；仅允许 create、resolve、toggle 或 delete。`),
    { statusCode: 400 },
  );
}

export function applyDecisionMutation(
  store,
  body,
  { repoId, now = new Date().toISOString(), extraSecrets = [], priorDecisionStatus = undefined } = {},
) {
  assertSafeObjectKeys(body, '审阅结论请求体');
  const qualifiedTarget = qualifyRepoTargetId(repoId, body.target);
  const status = body.status === undefined ? undefined : cleanString(body.status, 40);
  if (status !== undefined && !VALID_DECISION_STATUSES.has(status)) {
    throw Object.assign(
      new Error(`无效的审阅状态 "${status}"；仅支持 pending、reviewing、changes_requested、approved 或 deferred。`),
      { statusCode: 400 },
    );
  }
  const dispositionIntent = body.dispositionIntent === undefined
    ? undefined
    : cleanString(body.dispositionIntent, 40);
  if (dispositionIntent !== undefined && !VALID_DISPOSITIONS.has(dispositionIntent)) {
    throw Object.assign(new Error(`无效的处置意向 "${dispositionIntent}"。`), { statusCode: 400 });
  }

  const prev = Object.hasOwn(store.decisions, qualifiedTarget)
    ? store.decisions[qualifiedTarget]
    : { target: qualifiedTarget, status: 'pending', dispositionIntent: '', note: '' };
  const rawNote = body.note !== undefined ? cleanString(body.note, 1000) : (prev.note ?? '');
  const nextStatus = status ?? prev.status ?? 'pending';
  const explicitPriorStatus = priorDecisionStatus !== undefined ? cleanString(priorDecisionStatus, 40) : '';
  const next = {
    target: qualifiedTarget,
    status: nextStatus,
    dispositionIntent: dispositionIntent ?? prev.dispositionIntent ?? '',
    note: maskSensitiveLiterals(String(rawNote), { extraSecrets }),
    ...(body.pendingRevisionRunId !== undefined
      ? (body.pendingRevisionRunId ? { pendingRevisionRunId: cleanString(body.pendingRevisionRunId, 120) } : {})
      : (prev.pendingRevisionRunId ? { pendingRevisionRunId: prev.pendingRevisionRunId } : {})),
    ...(body.pendingRevisionTxnId !== undefined
      ? (body.pendingRevisionTxnId ? { pendingRevisionTxnId: cleanString(body.pendingRevisionTxnId, 120) } : {})
      : (prev.pendingRevisionTxnId ? { pendingRevisionTxnId: prev.pendingRevisionTxnId } : {})),
    ...(body.lastCommittedTxnId !== undefined
      ? (body.lastCommittedTxnId ? { lastCommittedTxnId: cleanString(body.lastCommittedTxnId, 120) } : {})
      : (prev.lastCommittedTxnId ? { lastCommittedTxnId: prev.lastCommittedTxnId } : {})),
    ...(body.contentSha256 !== undefined
      ? (body.contentSha256 && nextStatus !== 'pending' ? { contentSha256: cleanString(body.contentSha256, 80) } : {})
      : (nextStatus !== 'pending' && prev.contentSha256 ? { contentSha256: prev.contentSha256 } : {})),
    updatedAt: now,
  };
  if (next.status === 'changes_requested' || next.status === 'reviewing') {
    const recordedPrior = explicitPriorStatus
      || (VALID_DECISION_STATUSES.has(prev.priorDecisionStatus)
        ? prev.priorDecisionStatus
        : (next.status === 'changes_requested' && VALID_DECISION_STATUSES.has(prev.status) && prev.status !== 'changes_requested' ? prev.status : ''));
    if (VALID_DECISION_STATUSES.has(recordedPrior)) next.priorDecisionStatus = recordedPrior;
  }
  if (
    next.status === 'pending'
    && next.dispositionIntent === ''
    && next.note === ''
    && !next.pendingRevisionRunId
    && !next.pendingRevisionTxnId
  ) {
    delete store.decisions[qualifiedTarget];
  } else {
    store.decisions[qualifiedTarget] = next;
  }
  return {
    decision: next,
    effectiveStatus: computeEffectiveReviewStatus(qualifiedTarget, store),
  };
}

/**
 * 派发审阅修订执行任务前，落盘标记 changes_requested 并登记 pendingRevisionRunId / pendingRevisionTxnId。
 */
export function markReviewRevisionDispatched(
  store,
  {
    repoId = null,
    target,
    runId,
    txnId = null,
    note = undefined,
    now = new Date().toISOString(),
    extraSecrets = [],
  } = {},
) {
  const qualifiedTarget = qualifyRepoTargetId(repoId, target);
  const cleanRunId = cleanString(runId, 120);
  if (!cleanRunId) {
    throw Object.assign(new Error('缺少修订执行编号 runId。'), { statusCode: 400 });
  }
  const priorDecisionStatus = computeEffectiveReviewStatus(qualifiedTarget, store);
  return applyDecisionMutation(
    store,
    {
      target: qualifiedTarget,
      status: 'changes_requested',
      ...(note !== undefined ? { note } : {}),
      pendingRevisionRunId: cleanRunId,
      ...(txnId ? { pendingRevisionTxnId: cleanString(txnId, 120) } : {}),
    },
    { repoId: null, now, extraSecrets, priorDecisionStatus },
  );
}

function resolveMatchingReviewDecisionKeys(store, { repoId = null, target = null, targets = null, runId = null, txnId = null } = {}) {
  const decisions = store?.decisions && typeof store.decisions === 'object' ? store.decisions : {};
  const matched = new Set();
  const rawTargets = [
    ...(target ? [target] : []),
    ...(Array.isArray(targets) ? targets : []),
  ];
  for (const raw of rawTargets) {
    try {
      const q = qualifyRepoTargetId(repoId, raw);
      if (Object.hasOwn(decisions, q)) {
        matched.add(q);
        continue;
      }
      if (Object.hasOwn(decisions, raw)) {
        matched.add(raw);
        continue;
      }
      const rawParsed = splitQualifiedTargetId(raw);
      for (const key of Object.keys(decisions)) {
        const keyParsed = splitQualifiedTargetId(key);
        if (keyParsed.rawTarget === rawParsed.rawTarget) {
          if (!rawParsed.repoId || !keyParsed.repoId || keyParsed.repoId === rawParsed.repoId) {
            matched.add(key);
          }
        }
      }
    } catch {}
  }
  const cleanRunId = runId ? cleanString(runId, 120) : '';
  const cleanTxnId = txnId ? cleanString(txnId, 120) : '';
  if (cleanRunId || cleanTxnId) {
    for (const [key, dec] of Object.entries(decisions)) {
      if (!dec || typeof dec !== 'object') continue;
      if (cleanRunId && dec.pendingRevisionRunId === cleanRunId) matched.add(key);
      if (cleanTxnId && (dec.pendingRevisionTxnId === cleanTxnId || dec.lastCommittedTxnId === cleanTxnId)) {
        matched.add(key);
      }
    }
  }
  return [...matched];
}

/**
 * L2 事务提交后，将关联的 changes_requested 审阅项自动流转为 reviewing（待人工确认通过）。
 */
export function markReviewRevisionCommitted(
  store,
  {
    repoId = null,
    target = null,
    targets = null,
    runId = null,
    txnId = null,
    now = new Date().toISOString(),
  } = {},
) {
  const keys = resolveMatchingReviewDecisionKeys(store, { repoId, target, targets, runId, txnId });
  const updatedTargets = [];
  const decisions = {};
  for (const key of keys) {
    const prev = store.decisions[key];
    if (!prev) continue;
    if (prev.status !== 'changes_requested' && !prev.pendingRevisionRunId) continue;
    const next = {
      ...prev,
      status: 'reviewing',
      updatedAt: now,
    };
    delete next.pendingRevisionRunId;
    if (txnId) {
      next.pendingRevisionTxnId = cleanString(txnId, 120);
      next.lastCommittedTxnId = cleanString(txnId, 120);
    }
    store.decisions[key] = next;
    updatedTargets.push(key);
    decisions[key] = next;
  }
  return {
    updatedTargets,
    decisions,
  };
}

/**
 * 修订执行失败、中止或用户放弃修订时：清除 pendingRevisionRunId/TxnId，
 * 将审阅项恢复为 changes_requested 且 100% 保留全部未决批注不丢失。
 */
function normalizeDecisionDiskPath(rawTarget) {
  const clean = String(rawTarget || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return null;
  if (clean.split('/').includes('..')) return null;
  return clean;
}

function readDecisionContentSha256Sync(repoReal, rawTarget) {
  if (typeof repoReal !== 'string' || !repoReal.trim()) return { ok: false, sha256: null, path: null };
  const relPath = normalizeDecisionDiskPath(rawTarget);
  if (!relPath) return { ok: false, sha256: null, path: null };
  try {
    const repoAbs = realpathSync(resolve(repoReal));
    const abs = join(repoAbs, relPath);
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, sha256: null, path: relPath };
    const real = realpathSync(abs);
    const rel = relative(repoAbs, real);
    if (!rel || rel.startsWith('..') || rel.startsWith('/')) return { ok: false, sha256: null, path: relPath };
    const bytes = readFileSync(real);
    return { ok: true, sha256: createHash('sha256').update(bytes).digest('hex'), path: relPath };
  } catch {
    return { ok: false, sha256: null, path: relPath };
  }
}

export function revertReviewRevisionToChangesRequested(
  store,
  {
    repoId = null,
    target = null,
    targets = null,
    runId = null,
    txnId = null,
    repoReal = null,
    revertedPaths = null,
    allChangedPaths = null,
    now = new Date().toISOString(),
  } = {},
) {
  const keys = resolveMatchingReviewDecisionKeys(store, { repoId, target, targets, runId, txnId });
  const revertedTargets = [];
  const preservedApprovedTargets = [];
  const decisions = {};
  const revertedPathSet = new Set((Array.isArray(revertedPaths) ? revertedPaths : []).map(p => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean));
  const changedPathSet = new Set((Array.isArray(allChangedPaths) ? allChangedPaths : []).map(p => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean));
  const cleanTxnId = txnId ? cleanString(txnId, 120) : '';
  for (const key of keys) {
    const prev = store.decisions[key];
    if (!prev) continue;
    const unresolved = countUnresolvedAnnotationsForTarget(store, key);
    const originalStatus = VALID_DECISION_STATUSES.has(prev.priorDecisionStatus)
      ? prev.priorDecisionStatus
      : (VALID_DECISION_STATUSES.has(prev.status) ? prev.status : 'pending');
    const revertingCommittedTxn = Boolean(cleanTxnId && prev.pendingRevisionTxnId === cleanTxnId);
    let nextStatus = 'changes_requested';
    let preserveApproved = false;
    if (revertingCommittedTxn && (unresolved > 0 || originalStatus === 'changes_requested')) {
      nextStatus = 'changes_requested';
    } else if (originalStatus === 'approved') {
      const rawTarget = splitQualifiedTargetId(key).rawTarget;
      const disk = readDecisionContentSha256Sync(repoReal, rawTarget);
      const diskPath = disk.path;
      const partialNotRestored = Boolean(
        diskPath
        && changedPathSet.has(diskPath)
        && Array.isArray(revertedPaths)
        && !revertedPathSet.has(diskPath),
      );
      const expectedSha = typeof prev.contentSha256 === 'string'
        ? prev.contentSha256.trim().toLowerCase().replace(/^sha256:/, '')
        : '';
      const hashMatches = Boolean(
        disk.ok
        && /^[0-9a-f]{64}$/.test(expectedSha)
        && disk.sha256 === expectedSha
        && !partialNotRestored,
      );
      if (unresolved === 0 && hashMatches) {
        preserveApproved = true;
        nextStatus = 'approved';
      }
    } else if (originalStatus === 'pending' || originalStatus === 'deferred') {
      nextStatus = originalStatus;
    }
    const next = {
      ...prev,
      status: nextStatus,
      updatedAt: now,
    };
    delete next.pendingRevisionRunId;
    delete next.pendingRevisionTxnId;
    if (!preserveApproved && nextStatus === 'changes_requested') delete next.priorDecisionStatus;
    store.decisions[key] = next;
    if (preserveApproved) preservedApprovedTargets.push(key);
    revertedTargets.push(key);
    decisions[key] = next;
  }
  return {
    revertedTargets,
    preservedApprovedTargets,
    decisions,
  };
}
