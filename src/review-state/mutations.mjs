// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

/**
 * 审阅批注、审阅结论变更与 L2/L3 修订流转状态机操作。
 */

import { randomUUID } from 'node:crypto';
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
  { repoId, now = new Date().toISOString(), extraSecrets = [] } = {},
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
      ? (body.contentSha256 && nextStatus === 'approved' ? { contentSha256: cleanString(body.contentSha256, 80) } : {})
      : (nextStatus === 'approved' && prev.contentSha256 ? { contentSha256: prev.contentSha256 } : {})),
    updatedAt: now,
  };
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
  return applyDecisionMutation(
    store,
    {
      target: qualifiedTarget,
      status: 'changes_requested',
      ...(note !== undefined ? { note } : {}),
      pendingRevisionRunId: cleanRunId,
      ...(txnId ? { pendingRevisionTxnId: cleanString(txnId, 120) } : {}),
    },
    { repoId: null, now, extraSecrets },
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
export function revertReviewRevisionToChangesRequested(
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
  const revertedTargets = [];
  const decisions = {};
  for (const key of keys) {
    const prev = store.decisions[key];
    if (!prev) continue;
    const next = {
      ...prev,
      status: 'changes_requested',
      updatedAt: now,
    };
    delete next.pendingRevisionRunId;
    delete next.pendingRevisionTxnId;
    store.decisions[key] = next;
    revertedTargets.push(key);
    decisions[key] = next;
  }
  return {
    revertedTargets,
    decisions,
  };
}
