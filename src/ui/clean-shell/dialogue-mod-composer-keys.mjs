// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-029
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 对话输入键盘防误触纯函数与 (repoId, sessionId) 双键强隔离状态桶读写器

import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';

export const SENDING_PENDING_WINDOW_MS = 15000;

export function normalizeSessionSlotId(sessionId) {
  const s = String(sessionId ?? '').trim();
  return s || '__draft__';
}

export function getDialogueEpoch(dlg) {
  return Number(dlg?.dialogueEpoch) || 0;
}

export function bumpDialogueEpoch(dlg, reason = '') {
  if (!dlg || typeof dlg !== 'object') return 0;
  dlg.dialogueEpoch = (Number(dlg.dialogueEpoch) || 0) + 1;
  if (reason) {
    dlg._lastEpochChange = { reason, epoch: dlg.dialogueEpoch, at: Date.now() };
  }
  return dlg.dialogueEpoch;
}

export function isDialogueEpochCurrent(dlg, epoch) {
  return getDialogueEpoch(dlg) === Number(epoch || 0);
}

export function beginSendingPendingWindow(dlg, {
  repoId = 'default',
  sessionId = null,
  epoch = null,
  nowMs = Date.now(),
  ttlMs = SENDING_PENDING_WINDOW_MS,
} = {}) {
  if (!dlg || typeof dlg !== 'object') return null;
  const boundedTtl = Math.max(1000, Math.min(SENDING_PENDING_WINDOW_MS, Number(ttlMs) || SENDING_PENDING_WINDOW_MS));
  const pending = {
    active: true,
    repoId: String(repoId || 'default'),
    sessionId: String(sessionId ?? '').trim() || null,
    epoch: epoch === null || epoch === undefined ? getDialogueEpoch(dlg) : Number(epoch),
    startedAt: Number(nowMs) || Date.now(),
    expiresAt: (Number(nowMs) || Date.now()) + boundedTtl,
  };
  dlg.sendingPendingSession = pending;
  return pending;
}

export function clearSendingPendingWindow(dlg, pending = null) {
  if (!dlg || typeof dlg !== 'object') return;
  if (!pending || dlg.sendingPendingSession === pending) dlg.sendingPendingSession = null;
}

export function isSendingPendingWindowActive(dlg, { repoId = null, sessionId = undefined, nowMs = Date.now() } = {}) {
  const pending = dlg?.sendingPendingSession;
  if (!pending || pending.active === false) return false;
  const now = Number(nowMs) || Date.now();
  if (Number(pending.expiresAt || 0) <= now) return false;
  if (repoId && String(pending.repoId || 'default') !== String(repoId || 'default')) return false;
  if (sessionId !== undefined) {
    const pendingSlot = normalizeSessionSlotId(pending.sessionId);
    const targetSlot = normalizeSessionSlotId(sessionId);
    if (pendingSlot !== targetSlot) return false;
  }
  return true;
}

export function isDraftSendingPendingActive(dlg, repoId, sessionId = null, nowMs = Date.now()) {
  if (!isSendingPendingWindowActive(dlg, { repoId, sessionId, nowMs })) return false;
  return normalizeSessionSlotId(dlg?.sendingPendingSession?.sessionId) === '__draft__';
}

export function recordStreamOverwriteAuthorization(dlg, {
  repoId = 'default',
  sessionId = null,
  streamSeq = 0,
  dialogueEpoch = 0,
  runId = null,
  reason = 'stream_overwrite',
} = {}) {
  if (!dlg || typeof dlg !== 'object') return null;
  dlg._pendingStreamOverwrites = dlg._pendingStreamOverwrites && typeof dlg._pendingStreamOverwrites === 'object'
    ? dlg._pendingStreamOverwrites
    : {};
  const record = Object.freeze({
    repoId: String(repoId || 'default'),
    sessionId: String(sessionId ?? '').trim() || null,
    slotId: normalizeSessionSlotId(sessionId),
    streamSeq: Number(streamSeq) || 0,
    dialogueEpoch: Number(dialogueEpoch) || 0,
    runId: runId || null,
    reason,
    recordedAt: Date.now(),
  });
  const key = `${record.repoId}::${record.slotId}::${record.streamSeq}::${record.dialogueEpoch}`;
  dlg._pendingStreamOverwrites[key] = record;
  return record;
}

export function consumeStreamOverwriteAuthorization(dlg, {
  repoId = 'default',
  sessionId = null,
  streamSeq = 0,
  dialogueEpoch = 0,
} = {}) {
  const store = dlg?._pendingStreamOverwrites;
  if (!store || typeof store !== 'object') return null;
  const key = `${String(repoId || 'default')}::${normalizeSessionSlotId(sessionId)}::${Number(streamSeq) || 0}::${Number(dialogueEpoch) || 0}`;
  const found = store[key] || null;
  if (found) delete store[key];
  return found;
}

export function clearPendingStreamOverwriteAuthorizations(dlg) {
  if (!dlg || typeof dlg !== 'object') return;
  if (dlg._pendingStreamOverwrites && typeof dlg._pendingStreamOverwrites === 'object') {
    dlg._pendingStreamOverwrites = {};
  }
}

export function makeSessionIsolationKey(repoId, sessionId) {
  const r = String(repoId ?? '').trim() || 'default';
  return `${r}::${normalizeSessionSlotId(sessionId)}`;
}

export function shouldTriggerChatSendKeydown(ev, {
  mentionsOpen = false,
  isWriteAction = false,
  hasBlockingModal = false,
} = {}) {
  if (!ev || ev.key !== 'Enter') return false;
  if (ev.isComposing || ev.keyCode === 229 || ev.which === 229 || Boolean(mentionsOpen)) return false;
  if (ev.shiftKey || ev.altKey) return false;
  if (Boolean(isWriteAction) || Boolean(hasBlockingModal)) return false;
  return true;
}

function createEmptyBucket(key, normRepo, normSid, seedTurns = []) {
  return {
    key,
    repoId: normRepo,
    sessionId: normSid,
    draftText: '',
    turns: seedTurns,
    anchor: null,
    meta: null,
    streamingActive: false,
    activeRunId: null,
    streamSeq: 0,
    eventSource: null,
  };
}

export function ensureSessionBucket(dlg, repoId, sessionId) {
  const normRepo = String(repoId ?? '').trim() || 'default';
  const normSid = normalizeSessionSlotId(sessionId);
  const key = makeSessionIsolationKey(normRepo, normSid);
  if (!dlg || typeof dlg !== 'object') return createEmptyBucket(key, normRepo, normSid);
  dlg.sessionBucketsByKey = dlg.sessionBucketsByKey || {};
  if (!dlg.sessionBucketsByKey[key]) {
    const activeSidNow = normalizeSessionSlotId(dlg.activeSessionByRepo?.[normRepo] ?? dlg.activeSessionId);
    const legacyTurns = dlg.turnsByRepo?.[normRepo];
    const alreadyOwned = Array.isArray(legacyTurns)
      && Object.values(dlg.sessionBucketsByKey).some(b => b && b.turns === legacyTurns);
    const seedTurns = (activeSidNow === normSid && Array.isArray(legacyTurns) && !alreadyOwned)
      ? legacyTurns
      : [];
    dlg.sessionBucketsByKey[key] = createEmptyBucket(key, normRepo, normSid, seedTurns);
    if (activeSidNow === normSid) {
      dlg.turnsByRepo = dlg.turnsByRepo || {};
      dlg.turnsByRepo[normRepo] = dlg.sessionBucketsByKey[key].turns;
    }
  }
  return dlg.sessionBucketsByKey[key];
}

export function getSessionDraftText(dlg, repoId, sessionId) {
  const bucket = ensureSessionBucket(dlg, repoId, sessionId);
  if (!dlg || typeof dlg !== 'object') return String(bucket.draftText || '');
  const activeRepo = String(dlg._activeRepoId || repoId || 'default');
  const activeSid = normalizeSessionSlotId(dlg.activeSessionByRepo?.[activeRepo] ?? dlg.activeSessionId);
  if (bucket.repoId === activeRepo && bucket.sessionId === activeSid) {
    if (dlg._lastComposerSyncKey === bucket.key && dlg.composerText !== dlg._lastSyncedComposerValue) {
      bucket.draftText = String(dlg.composerText || '');
      dlg._lastSyncedComposerValue = bucket.draftText;
    } else if (dlg._lastComposerSyncKey !== bucket.key) {
      if (!bucket.draftText && dlg.composerText && !dlg._lastComposerSyncKey) {
        bucket.draftText = String(dlg.composerText || '');
      }
      dlg._lastComposerSyncKey = bucket.key;
      dlg._lastSyncedComposerValue = bucket.draftText;
      dlg.composerText = bucket.draftText;
    }
  }
  return String(bucket.draftText || '');
}

export function setSessionDraftText(dlg, repoId, sessionId, text) {
  const bucket = ensureSessionBucket(dlg, repoId, sessionId);
  const nextVal = String(text ?? '');
  bucket.draftText = nextVal;
  if (dlg && typeof dlg === 'object') {
    const activeRepo = String(dlg._activeRepoId || repoId || 'default');
    const activeSid = normalizeSessionSlotId(dlg.activeSessionByRepo?.[activeRepo] ?? dlg.activeSessionId);
    if (bucket.repoId === activeRepo && bucket.sessionId === activeSid) {
      dlg.composerText = nextVal;
      dlg._lastComposerSyncKey = bucket.key;
      dlg._lastSyncedComposerValue = nextVal;
    }
  }
  return nextVal;
}

export function activateSessionBucket(dlg, repoId, sessionId, { turns, meta, resetDraft = false } = {}) {
  const normRepo = String(repoId ?? '').trim() || 'default';
  const rawSid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
  if (!dlg || typeof dlg !== 'object') return ensureSessionBucket(null, normRepo, rawSid);
  dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
  const prevRepoForEpoch = dlg._activeRepoId || normRepo;
  const prevSidForEpoch = dlg.activeSessionByRepo[prevRepoForEpoch] ?? dlg.activeSessionId ?? null;
  const prevKey = makeSessionIsolationKey(prevRepoForEpoch, prevSidForEpoch);
  const nextKey = makeSessionIsolationKey(normRepo, rawSid);
  const bucketChanged = prevKey !== nextKey || Boolean(resetDraft);
  dlg._activeRepoId = normRepo;
  dlg.activeSessionId = rawSid;
  dlg.activeSessionByRepo[normRepo] = rawSid;
  if (bucketChanged) {
    bumpDialogueEpoch(dlg, resetDraft ? 'new_blank' : 'switch_session');
    clearPendingStreamOverwriteAuthorizations(dlg);
    clearSendingPendingWindow(dlg);
    try { dlg.stopStreamTicker?.(); } catch {}
  }
  const bucket = ensureSessionBucket(dlg, normRepo, rawSid);
  if (resetDraft) bucket.draftText = '';
  if (Array.isArray(turns) && !bucket.streamingActive) bucket.turns = turns;
  if (meta !== undefined) {
    bucket.meta = meta;
    bucket.anchor = meta?.anchor || null;
    dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
    dlg.activeSessionMetaByRepo[normRepo] = meta;
  }
  dlg.turnsByRepo = dlg.turnsByRepo || {};
  dlg.turnsByRepo[normRepo] = bucket.turns;
  dlg.composerText = bucket.draftText;
  dlg._lastComposerSyncKey = bucket.key;
  dlg._lastSyncedComposerValue = bucket.draftText;
  dlg.streamingActive = Boolean(bucket.streamingActive);
  dlg.activeRunId = bucket.activeRunId || null;
  dlg.eventSource = bucket.eventSource || null;
  return bucket;
}

export function reconcileStartedSessionBucket(dlg, repoId, sourceSessionId, targetSid) {
  const normRepo = String(repoId ?? '').trim() || 'default';
  const cleanSource = String(sourceSessionId ?? '').trim();
  const cleanTarget = String(targetSid ?? '').trim();
  if (!cleanTarget || !dlg || typeof dlg !== 'object') {
    return ensureSessionBucket(dlg, normRepo, cleanTarget || cleanSource || null);
  }
  const targetBucket = ensureSessionBucket(dlg, normRepo, cleanTarget);
  const activeSidRaw = dlg.activeSessionByRepo?.[normRepo] ?? dlg.activeSessionId ?? null;
  const activeSidClean = String(activeSidRaw ?? '').trim();
  const activeRepoMatches = String(dlg._activeRepoId || normRepo) === normRepo;
  const syncActiveToTarget = () => {
    dlg.activeSessionId = cleanTarget;
    dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
    dlg.activeSessionByRepo[normRepo] = cleanTarget;
    dlg.turnsByRepo = dlg.turnsByRepo || {};
    dlg.turnsByRepo[normRepo] = targetBucket.turns;
    dlg.composerText = targetBucket.draftText;
    dlg._lastComposerSyncKey = targetBucket.key;
    dlg._lastSyncedComposerValue = targetBucket.draftText;
    dlg.streamingActive = Boolean(targetBucket.streamingActive);
    dlg.activeRunId = targetBucket.activeRunId || null;
    dlg.eventSource = targetBucket.eventSource || null;
  };

  // 分支 A：同会话续聊，直接返回 startBucket，严禁读取或覆盖 __draft__ 草稿桶
  if (cleanSource && cleanSource === cleanTarget) {
    return targetBucket;
  }

  // 分支 B：草稿首次升格，严禁拿空草稿桶覆盖已有非空目标桶
  if (!cleanSource) {
    const draftBucket = ensureSessionBucket(dlg, normRepo, null);
    if (targetBucket === draftBucket) return targetBucket;
    const draftHasContent = Boolean(
      draftBucket.streamingActive
      || (Array.isArray(draftBucket.turns) && draftBucket.turns.length > 0),
    );
    if (!draftHasContent) return targetBucket;
    const wasViewingDraft = activeRepoMatches && !activeSidClean;
    targetBucket.turns = draftBucket.turns;
    targetBucket.streamingActive = draftBucket.streamingActive;
    targetBucket.activeRunId = draftBucket.activeRunId;
    targetBucket.streamSeq = draftBucket.streamSeq;
    targetBucket.eventSource = draftBucket.eventSource;
    targetBucket.anchor = draftBucket.anchor || targetBucket.anchor;
    targetBucket.meta = draftBucket.meta || targetBucket.meta;
    draftBucket.turns = [];
    draftBucket.streamingActive = false;
    draftBucket.activeRunId = null;
    draftBucket.eventSource = null;
    draftBucket.draftText = '';
    if (wasViewingDraft) syncActiveToTarget();
    return targetBucket;
  }

  // 分支 C：换宿主分叉，把历史轮次 + 本轮两条消息整体迁入新分叉桶并剥离原桶本轮消息
  const startBucket = ensureSessionBucket(dlg, normRepo, cleanSource);
  if (startBucket === targetBucket) return targetBucket;
  const startTurns = Array.isArray(startBucket.turns) ? startBucket.turns : [];
  let historyTurns = startTurns.slice();
  let currentTurns = [];
  if (startTurns.length >= 2) {
    historyTurns = startTurns.slice(0, -2);
    currentTurns = startTurns.slice(-2);
    startTurns.splice(-2, 2);
  }
  targetBucket.turns = [...historyTurns, ...currentTurns];
  targetBucket.streamingActive = startBucket.streamingActive;
  targetBucket.activeRunId = startBucket.activeRunId;
  targetBucket.streamSeq = startBucket.streamSeq;
  targetBucket.eventSource = startBucket.eventSource;
  targetBucket.anchor = startBucket.anchor || targetBucket.anchor;
  targetBucket.meta = startBucket.meta || targetBucket.meta;
  startBucket.streamingActive = false;
  startBucket.activeRunId = null;
  startBucket.eventSource = null;
  if (!Array.isArray(startBucket.turns)) startBucket.turns = historyTurns;
  const wasViewingSource = (activeRepoMatches && activeSidClean === cleanSource)
    || String(dlg.activeSessionByRepo?.[normRepo] ?? '') === cleanSource;
  if (wasViewingSource) syncActiveToTarget();
  return targetBucket;
}

export function promoteDraftSessionBucket(dlg, repoId, newSessionId, sourceSessionId = undefined) {
  if (sourceSessionId !== undefined) {
    return reconcileStartedSessionBucket(dlg, repoId, sourceSessionId, newSessionId);
  }
  return reconcileStartedSessionBucket(dlg, repoId, null, newSessionId);
}

export function routeStreamPayloadToBucket(dlg, { repoId, sessionId, runId = null, streamSeq = null, dialogueEpoch = null, epoch = null, applyFn } = {}) {
  const bucket = ensureSessionBucket(dlg, repoId, sessionId);
  const expectedEpoch = dialogueEpoch !== null && dialogueEpoch !== undefined ? dialogueEpoch : epoch;
  if (expectedEpoch !== null && expectedEpoch !== undefined && Number(getDialogueEpoch(dlg)) !== Number(expectedEpoch)) {
    return { routed: false, isActiveSession: false, bucket, staleEpoch: true };
  }
  if (streamSeq !== null && streamSeq !== undefined && Number(bucket.streamSeq || 0) !== Number(streamSeq)) {
    return { routed: false, isActiveSession: false, bucket };
  }
  if (runId && bucket.activeRunId && bucket.activeRunId !== runId) {
    return { routed: false, isActiveSession: false, bucket };
  }
  const activeRepo = String(dlg?._activeRepoId || repoId || 'default');
  const activeSid = normalizeSessionSlotId(dlg?.activeSessionByRepo?.[activeRepo] ?? dlg?.activeSessionId);
  const isActiveSession = Boolean(dlg && bucket.repoId === activeRepo && bucket.sessionId === activeSid);
  if (typeof applyFn === 'function') applyFn(bucket, { isActiveSession, key: bucket.key });
  if (isActiveSession && dlg) {
    dlg.streamingActive = Boolean(bucket.streamingActive);
    dlg.activeRunId = bucket.activeRunId || null;
  }
  dlg?._onCollabStreamTick?.(bucket.repoId, bucket.sessionId, { isActiveSession });
  return { routed: true, isActiveSession, bucket };
}

function maskSensitiveText(raw) {
  if (typeof raw !== 'string') return raw;
  const check = inspectClientChatSensitivity(raw);
  return check?.intercepted ? check.maskedText : raw;
}

export function captureBoundRedactionSendExtra(sendExtra, curRepoId, dlg) {
  const src = (sendExtra && typeof sendExtra === 'object' && !Array.isArray(sendExtra)) ? sendExtra : {};
  const next = {};
  for (const k of ['dispatchTier', 'toolProfile', 'role']) {
    if (typeof src[k] === 'string' && src[k].trim()) next[k] = src[k].trim();
  }
  if (typeof src.title === 'string' && src.title.trim()) next.title = maskSensitiveText(src.title);
  if (src.anchor && typeof src.anchor === 'object' && !Array.isArray(src.anchor)) {
    const clean = {};
    for (const [k, v] of Object.entries(src.anchor)) {
      if (typeof v === 'string') clean[k] = maskSensitiveText(v);
      else if (typeof v === 'number' || typeof v === 'boolean' || v === null) clean[k] = v;
    }
    next.anchor = Object.freeze(clean);
  } else if (typeof src.anchor === 'string') {
    next.anchor = maskSensitiveText(src.anchor);
  }
  return {
    boundSendExtra: Object.freeze(next),
    boundRepoId: curRepoId ?? null,
    boundSessionId: dlg?.activeSessionByRepo?.[curRepoId] || dlg?.activeSessionId || null,
  };
}
