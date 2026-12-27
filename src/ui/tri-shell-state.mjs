// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-017
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// 三态壳层状态、词汇守卫、图闭合门禁与实时通道门面（Facade）。

export {
  DENSITY_MODES,
  ENTRY_ROLES,
  SUPPORTED_AGENT_HOSTS,
  TRI_VIEWS,
  applyVocabularyGuard,
  computeTrueWindowStats,
  discardAssetIterationDraft,
  isPlainLanguageMode,
  normalizeAgentHost,
  promoteAssetDraftRelease,
  resolveInitialDensityState,
  scanJargonHits,
  startAssetIterationDraft,
} from './tri-shell-state/density-and-vocab.mjs';

export {
  ALL_COMPLETENESS_DIMENSIONS,
  ARTIFACT_KINDS,
  ARTIFACT_KIND_LABELS,
  COMPLETENESS_DIMENSION_LABELS,
  DEFAULT_PIPELINE_NODES,
  FIRST_RUN_ONBOARDING_STEPS,
  NON_REMOVABLE_PIPELINE_NODES,
  V1_WIZARD_STEPS,
  buildLockedEditEntry,
  checkLiteralFidelity,
  extractNumbersAndComparators,
  getArtifactKindLabel,
  getModuleSwitcherLayout,
  normalizeLegacyDevTab,
  normalizeOnboardingState,
  normalizeSliceId,
} from './tri-shell-state/schema-and-fidelity.mjs';

export {
  createDefaultNavigationState,
  createDefaultSliceState,
  createDemoMultiSlicePreset,
  resolveInitialScreenMode,
  resolveInitialTriView,
} from './tri-shell-state/slice-and-screen-state.mjs';

export {
  createDebouncedUiStateSaver,
  discardSliceDraft,
  editSliceInWizard,
  inspectSliceInOverview,
  serializeUiStateForPersistence,
  switchSliceKindLossless,
  switchTriView,
} from './tri-shell-state/mutations-and-persistence.mjs';

export {
  callV1ApiWithFallback,
  canPromoteSliceRelease,
  computeForwardImpactClosure,
  computeUpstreamClosure,
  evaluateRollbackSafety,
  getBlindEvalStats,
  validatePipelineAssembly,
} from './tri-shell-state/graph-and-gates.mjs';

export {
  TONE_TO_STATUS_DOT,
  appendLastEventIdParam,
  createIdCodeNode,
  createResilientEventSource,
  createStatusBadgeNode,
  createStatusDotNode,
  createStudioTabSync,
  formatTestCaseDisplayId,
  stripUiEmoji,
} from './tri-shell-state/dom-and-realtime.mjs';

const TERMINAL_SERVER_TURN_STATES = new Set(['completed', 'done', 'idle', 'error', 'failed', 'aborted', 'timed_out', 'cancelled']);

function resolvePersistedTurnDurationMs(turn) {
  const direct = Number(turn?.durationMs ?? turn?.elapsedMs ?? 0);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const endMs = Date.parse(String(turn?.finishedAt || turn?.completedAt || ''));
  const startMs = Date.parse(String(turn?.startedAt || turn?.at || ''));
  if (Number.isFinite(endMs) && Number.isFinite(startMs) && endMs >= startMs) return endMs - startMs;
  return 0;
}

function pickServerTurnForWatchdog(sess, runId) {
  const turns = Array.isArray(sess?.turns) ? sess.turns : [];
  if (turns.length > 0) {
    if (runId) {
      const matched = turns.find(turn => turn && String(turn.runId || '') === String(runId));
      if (matched) return matched;
    }
    return turns[turns.length - 1] || null;
  }
  const messages = Array.isArray(sess?.messages) ? sess.messages : [];
  if (runId) {
    const matched = messages.find(msg => msg && String(msg.runId || '') === String(runId));
    if (matched) return matched;
  }
  return messages.length > 0 ? messages[messages.length - 1] : null;
}

function isTerminalServerTurn(turn) {
  if (!turn || typeof turn !== 'object') return false;
  if (turn.role === 'user') return false;
  const stopReason = String(turn.stopReason || '').trim().toLowerCase();
  if (stopReason === 'running') return false;
  if (stopReason) return true;
  if (turn.finishedAt || turn.completedAt) return true;
  const status = String(turn.status || turn.runStatus || '').trim().toLowerCase();
  if (status && status !== 'running' && TERMINAL_SERVER_TURN_STATES.has(status)) return true;
  if (turn.aborted === true || turn.timedOut === true) return true;
  return false;
}

/**
 * 活跃流式会话的 SSE 心跳停滞看门狗：连续 staleMs（默认 15s）无增量事件时静默对账服务端会话，
 * 一旦服务端轮次进入非 running 终态即收敛本地流式态、回填持久化耗时并拉取待确认修订列表。
 */
export function createDialogueSseWatchdog({
  dlg,
  repoId,
  sessionId,
  apiJson,
  rerenderDialogue,
  onSessionsChanged,
  staleMs = 15000,
  tickMs = 5000,
  now = () => Date.now(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const capturedSid = String(sessionId || '').trim();
  const rid = String(repoId || '').trim() || 'default';
  const resolveSid = () => {
    const direct = String(dlg?.activeSessionByRepo?.[rid] ?? dlg?.activeSessionId ?? '').trim();
    if (direct) return direct;
    const streamingMap = dlg?.streamingBySessionId || {};
    for (const [key, active] of Object.entries(streamingMap)) {
      if (active && key) return String(key);
    }
    return capturedSid;
  };
  let timer = null;
  let stopped = false;
  let checking = false;

  const clear = () => {
    if (timer !== null) {
      try { clearIntervalFn(timer); } catch {}
      timer = null;
    }
  };

  const isStillActive = () => Boolean(
    dlg?.streamingActive
    || Object.values(dlg?.streamingBySessionId || {}).some(Boolean),
  );

  const markActivity = (ts = now()) => {
    if (!dlg) return;
    dlg.lastStreamActivityAt = Number(ts) || now();
  };

  const normalizeSlot = sessionId => String(sessionId ?? '').trim() || '__draft__';

  const convergeLocalState = (target, options = {}) => {
    if (!dlg) return false;
    const currentEpoch = Number(dlg.dialogueEpoch) || 0;
    if (options.epoch !== undefined && options.epoch !== null && Number(options.epoch) !== currentEpoch) {
      return false;
    }
    const sid = options.sessionId !== undefined
      ? String(options.sessionId || '').trim()
      : (String(target?.sessionId || '').trim() || resolveSid());
    const activeSidRaw = String(dlg.activeSessionByRepo?.[rid] ?? dlg.activeSessionId ?? '').trim();
    const activeSlot = normalizeSlot(activeSidRaw);
    const targetSlot = normalizeSlot(sid);
    const activeTurnBuckets = [];
    const runId = String(
      dlg.activeRunIdBySessionId?.[sid]
      || (targetSlot === activeSlot ? dlg.activeRunId : '')
      || '',
    );
    dlg.streamingBySessionId = dlg.streamingBySessionId || {};
    if (sid) {
      dlg.streamingBySessionId[sid] = false;
    } else {
      for (const key of Object.keys(dlg.streamingBySessionId)) {
        if (normalizeSlot(key) === '__draft__' || !String(key || '').trim()) dlg.streamingBySessionId[key] = false;
      }
    }
    if (targetSlot === activeSlot) {
      dlg.streamingActive = false;
      dlg.activeRunId = null;
    }
    for (const bucket of Object.values(dlg.sessionBucketsByKey || {})) {
      if (!bucket) continue;
      const sameRepoBucket = !bucket.repoId || String(bucket.repoId) === rid;
      if (!sameRepoBucket) continue;
      const bucketSlot = normalizeSlot(bucket.sessionId);
      if (sid) {
        // 非空 sessionId 严禁跨桶清零空白草稿桶（__draft__）
        if (bucket.sessionId !== sid) continue;
      } else {
        if (bucketSlot !== '__draft__') continue;
      }
      bucket.streamingActive = false;
      bucket.activeRunId = null;
      activeTurnBuckets.push(bucket);
    }
    try { dlg.stopStreamTicker?.(); } catch {}
    try { dlg.eventSource?.close?.(); } catch {}
    dlg.eventSource = null;
    const turnSources = [];
    if (targetSlot === activeSlot && Array.isArray(dlg.turnsByRepo?.[rid])) turnSources.push(dlg.turnsByRepo[rid]);
    for (const bucket of activeTurnBuckets) {
      if (Array.isArray(bucket.turns)) turnSources.push(bucket.turns);
    }
    const turns = turnSources.flat();
    let localTurn = null;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (!turn || turn.role === 'user') continue;
      if (turn.isStreaming) { localTurn = turn; break; }
      if (!localTurn) localTurn = turn;
    }
    if (!localTurn && runId) {
      localTurn = turns.find(turn => turn && String(turn.runId || '') === runId) || null;
    }
    if (localTurn) {
      localTurn.isStreaming = false;
      if (target?.stopReason) localTurn.stopReason = target.stopReason;
      if (target?.aborted) localTurn.aborted = true;
      if (target?.txnId) localTurn.txnId = target.txnId;
      if (Array.isArray(target?.changes)) localTurn.changes = target.changes;
      if (typeof target?.assistantText === 'string' && target.assistantText.trim()) {
        const cur = String(localTurn.text || '').trim();
        const next = target.assistantText.trim();
        if (!cur || (next.startsWith(cur) && next.length > cur.length)) localTurn.text = next;
      } else if (!String(localTurn.text || '').trim() && target?.text) {
        localTurn.text = String(target.text);
      }
      const durationMs = resolvePersistedTurnDurationMs(target);
      if (durationMs > 0) {
        localTurn.durationMs = durationMs;
        localTurn.thoughtSeconds = Math.max(0.3, durationMs / 1000).toFixed(1);
      }
    }
    if (sid) {
      dlg.activeRunIdBySessionId = dlg.activeRunIdBySessionId || {};
      delete dlg.activeRunIdBySessionId[sid];
    }
    return true;
  };

  const reconcile = async () => {
    if (stopped || checking) return null;
    if (!isStillActive()) { clear(); return null; }
    const epochAtCheck = Number(dlg?.dialogueEpoch) || 0;
    const lastActivity = Number(dlg?.lastStreamActivityAt) || 0;
    if (lastActivity <= 0) {
      markActivity();
      return null;
    }
    if (now() - lastActivity < staleMs) return null;
    checking = true;
    try {
      const sid = resolveSid();
      const query = `repo=${encodeURIComponent(rid)}${sid ? `&sessionId=${encodeURIComponent(sid)}` : ''}`;
      const sess = await Promise.resolve(apiJson(`/api/studio/explore/session?${query}`)).catch(() => null);
      if (stopped || !isStillActive()) return null;
      if ((Number(dlg?.dialogueEpoch) || 0) !== epochAtCheck) return null;
      if (!sess || sess.ok === false) return null;
      if (sid && sess.sessionId && String(sess.sessionId) !== sid) return null;
      const runId = String(dlg?.activeRunIdBySessionId?.[sid] || dlg?.activeRunId || '');
      const target = pickServerTurnForWatchdog(sess, runId);
      if (!target || !isTerminalServerTurn(target)) {
        markActivity();
        return { terminal: false, turn: target || null };
      }
      if (!convergeLocalState(target, { sessionId: sid, epoch: epochAtCheck })) {
        return { terminal: false, stale: true, turn: target || null };
      }
      const txnsRes = await Promise.resolve(apiJson(`/api/studio/txns?repo=${encodeURIComponent(rid)}&limit=10`)).catch(() => null);
      if (stopped || (Number(dlg?.dialogueEpoch) || 0) !== epochAtCheck) return { terminal: false, stale: true, turn: target || null };
      if (txnsRes && txnsRes.ok !== false) {
        dlg.txnsByRepo = dlg.txnsByRepo || {};
        dlg.txnsByRepo[rid] = txnsRes;
      }
      clear();
      if (dlg._sseWatchdog && dlg._sseWatchdog.repoId === rid) dlg._sseWatchdog = null;
      try { onSessionsChanged?.(); } catch {}
      try { rerenderDialogue?.(); } catch {}
      return { terminal: true, turn: target };
    } finally {
      checking = false;
    }
  };

  const start = () => {
    if (stopped || timer !== null || typeof setIntervalFn !== 'function') return;
    const step = Math.max(1000, Math.min(5000, Number(tickMs) || 5000));
    timer = setIntervalFn(() => { void reconcile(); }, step);
    if (timer && typeof timer.unref === 'function') timer.unref();
  };

  const stop = () => {
    stopped = true;
    clear();
  };

  return {
    get sessionId() { return resolveSid(); },
    repoId: rid,
    start,
    stop,
    markActivity,
    convergeLocalState,
    checkNow: reconcile,
    stopWatchdog: stop,
  };
}
