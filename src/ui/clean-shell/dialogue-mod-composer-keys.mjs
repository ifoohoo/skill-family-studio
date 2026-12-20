// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-029
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 对话输入键盘防误触纯函数与 (repoId, sessionId) 双键强隔离状态桶读写器

import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';

export function normalizeSessionSlotId(sessionId) {
  const s = String(sessionId ?? '').trim();
  return s || '__draft__';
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
  dlg._activeRepoId = normRepo;
  dlg.activeSessionId = rawSid;
  dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
  dlg.activeSessionByRepo[normRepo] = rawSid;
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

export function promoteDraftSessionBucket(dlg, repoId, newSessionId) {
  const normRepo = String(repoId ?? '').trim() || 'default';
  const cleanSid = String(newSessionId ?? '').trim();
  if (!cleanSid || !dlg || typeof dlg !== 'object') return ensureSessionBucket(dlg, normRepo, cleanSid || null);
  const draftBucket = ensureSessionBucket(dlg, normRepo, null);
  const targetBucket = ensureSessionBucket(dlg, normRepo, cleanSid);
  if (targetBucket !== draftBucket) {
    const wasActiveDraft = String(dlg._activeRepoId || normRepo) === normRepo && !dlg.activeSessionByRepo?.[normRepo];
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
    if (wasActiveDraft) {
      dlg.activeSessionId = cleanSid;
      dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
      dlg.activeSessionByRepo[normRepo] = cleanSid;
      dlg.turnsByRepo = dlg.turnsByRepo || {};
      dlg.turnsByRepo[normRepo] = targetBucket.turns;
      dlg._lastComposerSyncKey = targetBucket.key;
      dlg._lastSyncedComposerValue = targetBucket.draftText;
      dlg.composerText = targetBucket.draftText;
    }
  }
  return targetBucket;
}

export function routeStreamPayloadToBucket(dlg, { repoId, sessionId, runId = null, streamSeq = null, applyFn } = {}) {
  const bucket = ensureSessionBucket(dlg, repoId, sessionId);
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
