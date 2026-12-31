// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-20261225-2
// @design design-studio-ui-architecture
// CHG-V020-02：具名 heartbeat 监控、15s 降级 3s 只读轮询、bootId+stateRev 跨代际单调接收与防静默降级仲裁。

import { extractErrorCodeAndStatus } from './state-and-tree.mjs';


export const HEARTBEAT_STALE_MS = 15000;
export const POLL_INTERVAL_MS = 3000;
export const RECONNECT_BACKOFF_MS = Object.freeze([1000, 2000, 4000]);
export const MAX_AUTO_RECONNECTS = 3;
export const POLL_SUCCESSES_BEFORE_SSE_PROBE = 2;
export const MAX_SEEN_SEQ_WINDOW = 512;

export const TERMINAL_RUN_STATES = new Set([
  'completed', 'succeeded', 'done', 'failed', 'error',
  'aborted', 'canceled', 'cancelled', 'interrupted', 'timeout', 'timed_out', 'archived',
]);

export const NON_SUCCESS_TERMINAL_STATES = new Set([
  'failed', 'error', 'interrupted', 'timeout', 'timed_out', 'aborted', 'canceled', 'cancelled',
]);

export const RUNNING_STATES = new Set(['running', 'queued', 'active', 'in_progress']);

export function generateClientTurnId(prefix = 'turn') {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function isTerminalRunState(runState, terminalFlag = false) {
  if (terminalFlag === true) return true;
  const clean = String(runState || '').trim().toLowerCase();
  return clean !== '' && TERMINAL_RUN_STATES.has(clean);
}

export function isRunningRunState(runState, terminalFlag = false) {
  if (terminalFlag === true) return false;
  const clean = String(runState || '').trim().toLowerCase();
  return RUNNING_STATES.has(clean);
}

/**
 * 跨代际单调状态接收判定（SPEC §4.3 / §4.4）：
 * - bootId 变化时接受新代际并要求重置已见序号窗口与 stateRev 基线；
 * - 同代际仅接受 stateRev 严格递增。
 */
export function shouldAcceptAuthoritativeState(prev = null, next = null) {
  if (!next || typeof next !== 'object') {
    return { accepted: false, generationChanged: false, reason: 'invalid_payload' };
  }
  const prevBoot = String(prev?.bootId || '').trim();
  const nextBoot = String(next?.bootId || '').trim();
  const prevRev = Number.isFinite(Number(prev?.stateRev)) ? Number(prev.stateRev) : 0;
  const nextRev = Number.isFinite(Number(next?.stateRev)) ? Number(next.stateRev) : 0;

  if (nextBoot && prevBoot && nextBoot !== prevBoot) {
    return {
      accepted: true,
      generationChanged: true,
      nextBootId: nextBoot,
      nextStateRev: nextRev,
      reason: 'boot_generation_changed',
    };
  }
  if (nextBoot && !prevBoot) {
    return {
      accepted: true,
      generationChanged: true,
      nextBootId: nextBoot,
      nextStateRev: nextRev,
      reason: 'boot_generation_initialized',
    };
  }
  if (nextRev > prevRev) {
    return {
      accepted: true,
      generationChanged: false,
      nextBootId: nextBoot || prevBoot,
      nextStateRev: nextRev,
      reason: 'state_rev_advanced',
    };
  }
  return {
    accepted: false,
    generationChanged: false,
    nextBootId: prevBoot,
    nextStateRev: prevRev,
    reason: 'stale_state_rev',
  };
}

/**
 * 基于 (runId || sessionId, seq) 的有界帧去重与断档检测窗口。
 */
export function createSeqDedupWindow(maxSize = MAX_SEEN_SEQ_WINDOW) {
  const limit = Math.max(16, Number(maxSize) || MAX_SEEN_SEQ_WINDOW);
  const seen = new Set();
  const lastSeqByScope = new Map();

  const resolveScope = ({ runId, sessionId } = {}) => {
    const cleanRun = String(runId || '').trim();
    if (cleanRun) return `run:${cleanRun}`;
    const cleanSess = String(sessionId || '').trim();
    return cleanSess ? `sess:${cleanSess}` : 'global';
  };

  return {
    checkAndRecord({ runId = '', sessionId = '', seq = null } = {}) {
      const numSeq = Number(seq);
      if (!Number.isInteger(numSeq) || numSeq < 0) {
        return { duplicate: false, gap: false, scopeKey: resolveScope({ runId, sessionId }) };
      }
      const scopeKey = resolveScope({ runId, sessionId });
      const dedupKey = `${scopeKey}::${numSeq}`;
      if (seen.has(dedupKey)) {
        return { duplicate: true, gap: false, scopeKey, seq: numSeq };
      }
      const prevSeq = lastSeqByScope.has(scopeKey) ? lastSeqByScope.get(scopeKey) : null;
      const gap = prevSeq !== null && numSeq > prevSeq + 1;
      seen.add(dedupKey);
      if (seen.size > limit) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      if (prevSeq === null || numSeq > prevSeq) {
        lastSeqByScope.set(scopeKey, numSeq);
      }
      return {
        duplicate: false,
        gap,
        scopeKey,
        seq: numSeq,
        expectedSeq: prevSeq !== null ? prevSeq + 1 : numSeq,
      };
    },
    getLastSeq({ runId = '', sessionId = '' } = {}) {
      const scopeKey = resolveScope({ runId, sessionId });
      return lastSeqByScope.has(scopeKey) ? lastSeqByScope.get(scopeKey) : 0;
    },
    reset() {
      seen.clear();
      lastSeqByScope.clear();
    },
    size() {
      return seen.size;
    },
  };
}

export function buildAuthoritativeStatusUrl({ repoId, runId = '', sessionId = '', isColdRead = false, includeTranscript = false } = {}) {
  const useColdRead = Boolean(isColdRead || (!runId && sessionId));
  const qs = new URLSearchParams();
  qs.set('repoId', String(repoId || 'default'));
  if (useColdRead) {
    qs.set('sessionId', String(sessionId || ''));
  } else {
    qs.set('runId', String(runId || ''));
  }
  if (includeTranscript) qs.set('include', 'transcript');
  return useColdRead
    ? `/api/studio/reviews/cold-read/status?${qs.toString()}`
    : `/api/studio/execution/runs/status?${qs.toString()}`;
}

export async function queryAuthoritativeRunStatus({
  apiJson,
  repoId,
  runId = '',
  sessionId = '',
  isColdRead = false,
  includeTranscript = false,
} = {}) {
  if (typeof apiJson !== 'function' || (!runId && !sessionId)) {
    return { ok: false, queryFailed: true, notFound: false, payload: null };
  }
  const url = buildAuthoritativeStatusUrl({ repoId, runId, sessionId, isColdRead, includeTranscript });
  try {
    const payload = await apiJson(url, { cache: 'no-store' });
    if (!payload || payload.ok === false) {
      const status = Number(payload?.statusCode || payload?.status || 0);
      const code = String(payload?.code || '');
      const notFound = status === 404 || code === 'RUN_NOT_FOUND' || code === 'SESSION_NOT_FOUND';
      return { ok: false, queryFailed: !notFound, notFound, payload: payload || null };
    }
    return {
      ok: true,
      queryFailed: false,
      notFound: false,
      payload,
      running: isRunningRunState(payload.runState || payload.status, payload.terminal),
      terminal: isTerminalRunState(payload.runState || payload.status, payload.terminal),
      nonSuccessTerminal: NON_SUCCESS_TERMINAL_STATES.has(String(payload.runState || payload.status || '').trim().toLowerCase()),
    };
  } catch (err) {
    const { status, code } = extractErrorCodeAndStatus(err);
    const notFound = status === 404 || code === 'RUN_NOT_FOUND' || code === 'SESSION_NOT_FOUND';
    return { ok: false, queryFailed: !notFound, notFound, error: err, payload: null };
  }
}

/**
 * 瞬时流错误或点击「恢复执行模式」前的权威状态仲裁器（SPEC §4.2 / §4.6）：
 * - 后端仍在运行 -> 禁止退回只读、不重派，保持 exec 模式并切 3s 轮询或重挂流；
 * - 权威查询本身失败 -> 保持只读轮询与提示条，严禁盲目重派；
 * - 确认非运行：若原请求未到达服务端（404）复用原 turnId；若已落非成功终态生成新 turnId + retryOf。
 */
export async function decideExecRecoveryAction({
  apiJson,
  repoId,
  runId = '',
  sessionId = '',
  isColdRead = false,
  originalTurnId = '',
  trigger = 'transient_error',
  generateTurnIdFn = generateClientTurnId,
} = {}) {
  const statusRes = await queryAuthoritativeRunStatus({
    apiJson,
    repoId,
    runId,
    sessionId,
    isColdRead,
  });

  if (statusRes.ok && statusRes.running) {
    return {
      action: trigger === 'restore_button' ? 'reattach_stream' : 'keep_exec_polling',
      downgradeToReadonly: false,
      shouldRedispatch: false,
      statusPayload: statusRes.payload,
    };
  }

  if (statusRes.queryFailed) {
    return {
      action: 'keep_polling_with_notice',
      downgradeToReadonly: false,
      shouldRedispatch: false,
      statusPayload: null,
      error: statusRes.error || null,
    };
  }

  if (statusRes.ok && statusRes.terminal && !statusRes.nonSuccessTerminal) {
    return {
      action: 'already_succeeded',
      downgradeToReadonly: false,
      shouldRedispatch: false,
      statusPayload: statusRes.payload,
    };
  }

  if (trigger === 'transient_error') {
    return {
      action: 'downgrade_with_restore_cta',
      downgradeToReadonly: true,
      shouldRedispatch: false,
      statusPayload: statusRes.payload,
      notFound: statusRes.notFound,
    };
  }

  const cleanOrig = String(originalTurnId || '').trim();
  if (statusRes.notFound) {
    return {
      action: 'redispatch_same_turn_id',
      downgradeToReadonly: false,
      shouldRedispatch: true,
      turnId: cleanOrig || generateTurnIdFn('turn'),
      retryOf: null,
      statusPayload: statusRes.payload,
    };
  }

  return {
    action: 'redispatch_with_retry_of',
    downgradeToReadonly: false,
    shouldRedispatch: true,
    turnId: generateTurnIdFn('turn-retry'),
    retryOf: cleanOrig || null,
    statusPayload: statusRes.payload,
  };
}

/**
 * 权威 SSE 心跳与降级 3s 只读轮询监控器（SPEC §4.1 - §4.5）：
 * - 监听具名 event: heartbeat（含 bootId、stateRev、sessionId、runId、lastSeq）；
 * - 15s 无有效事件（14.9s 不触发）或断线立即进入 3s 只读轮询；
 * - 连续 2 次轮询成功作为试探重连 SSE 前置条件，退避 1s/2s/4s 最多自动重连 3 次；
 * - 仅在收到有效 heartbeat 后切回实时流并清零计数；
 * - 重连前严格先 close() 旧 EventSource；
 * - visibilitychange 回到前台立即单次权威刷新；
 * - 终态按 (bootId, runId || sessionId) 仅触发一次权威刷新并清理全部定时器。
 */
export function createAuthoritativeStreamMonitor({
  streamUrl = '',
  repoId = 'default',
  runId = '',
  sessionId = '',
  isColdRead = false,
  EventSourceCtor = typeof EventSource !== 'undefined' ? EventSource : null,
  apiJson = null,
  events = {},
  doc = typeof document !== 'undefined' ? document : null,
  now = () => Date.now(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  staleMs = HEARTBEAT_STALE_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
  backoffMs = RECONNECT_BACKOFF_MS,
  maxAutoReconnects = MAX_AUTO_RECONNECTS,
  requiredPollsBeforeProbe = POLL_SUCCESSES_BEFORE_SSE_PROBE,
  onStatusChange = null,
  onTranscriptGapFill = null,
  onTerminalRefresh = null,
  onTransientError = null,
  onDispose = null,
} = {}) {
  const dedup = createSeqDedupWindow();
  const terminalRefreshedKeys = new Set();

  let currentEs = null;
  let staleTimer = null;
  let pollTimer = null;
  let probeTimer = null;
  let disposed = false;
  let mode = 'live'; // 'live' | 'polling' | 'terminal'
  let awaitingProbeHeartbeat = false;
  let reconnectAttempts = 0;
  let consecutivePollSuccesses = 0;
  let lastEventAt = now();
  let lastUpdatedAt = now();
  let bootId = '';
  let stateRev = 0;
  let pollingInFlight = false;
  let terminalRefreshError = null;

  const getStatus = () => ({
    mode,
    degraded: mode === 'polling',
    terminal: mode === 'terminal',
    bootId,
    stateRev,
    runId: String(runId || ''),
    sessionId: String(sessionId || ''),
    lastEventAt,
    lastUpdatedAt,
    elapsedSinceUpdateSec: Math.max(0, Math.floor((now() - lastUpdatedAt) / 1000)),
    reconnectAttempts,
    maxAutoReconnects,
    consecutivePollSuccesses,
    manualReconnectAvailable: mode === 'polling',
    autoReconnectExhausted: reconnectAttempts >= maxAutoReconnects,
    terminalRefreshError,
  });

  const emitStatus = () => {
    try { onStatusChange?.(getStatus()); } catch {}
  };

  const clearTimer = refName => {
    if (refName === 'stale' && staleTimer !== null) {
      try { clearTimeoutFn(staleTimer); } catch {}
      staleTimer = null;
    } else if (refName === 'poll' && pollTimer !== null) {
      try { clearIntervalFn(pollTimer); } catch {}
      pollTimer = null;
    } else if (refName === 'probe' && probeTimer !== null) {
      try { clearTimeoutFn(probeTimer); } catch {}
      probeTimer = null;
    }
  };

  const armStaleTimer = () => {
    clearTimer('stale');
    if (disposed || mode !== 'live' || typeof setTimeoutFn !== 'function') return;
    staleTimer = setTimeoutFn(() => {
      staleTimer = null;
      checkStale();
    }, staleMs);
    if (staleTimer && typeof staleTimer.unref === 'function') staleTimer.unref();
  };

  const closeCurrentEs = () => {
    if (!currentEs) return;
    const old = currentEs;
    currentEs = null;
    try { old.onerror = null; } catch {}
    try { old.onopen = null; } catch {}
    try { old.close(); } catch {}
  };

  const acceptAuthoritativeMeta = payload => {
    if (!payload || typeof payload !== 'object') return { accepted: true, generationChanged: false };
    const hasMeta = Boolean(payload.bootId) || Number.isFinite(Number(payload.stateRev));
    if (!hasMeta) return { accepted: true, generationChanged: false };
    const check = shouldAcceptAuthoritativeState({ bootId, stateRev }, payload);
    if (!check.accepted) return check;
    if (check.generationChanged) {
      dedup.reset();
    }
    bootId = check.nextBootId || bootId;
    stateRev = check.nextStateRev;
    return check;
  };

  const acceptEqualOrAdvancedMeta = payload => {
    if (!payload || typeof payload !== 'object') return { accepted: true, generationChanged: false };
    const hasMeta = Boolean(payload.bootId) || Number.isFinite(Number(payload.stateRev));
    if (!hasMeta) return { accepted: true, generationChanged: false };
    const pBoot = String(payload.bootId || '').trim();
    const pRev = Number.isFinite(Number(payload.stateRev)) ? Number(payload.stateRev) : 0;
    if ((!pBoot || !bootId || pBoot === bootId) && pRev === stateRev) {
      return { accepted: true, generationChanged: false, nextBootId: bootId || pBoot, nextStateRev: stateRev, reason: 'state_rev_equal_gapfill' };
    }
    return acceptAuthoritativeMeta(payload);
  };

  const handleTerminalOnce = async payload => {
    const scopeId = String(payload?.runId || runId || payload?.sessionId || sessionId || 'unknown');
    const genBoot = String(payload?.bootId || bootId || '');
    const termKey = `${genBoot}::${scopeId}`;
    if (terminalRefreshedKeys.has(termKey)) return false;
    terminalRefreshedKeys.add(termKey);
    mode = 'terminal';
    awaitingProbeHeartbeat = false;
    clearTimer('stale');
    clearTimer('poll');
    clearTimer('probe');
    closeCurrentEs();
    lastUpdatedAt = now();
    emitStatus();
    let finalPayload = payload;
    const lacksBody = !String(payload?.snapshot?.assistantText || payload?.assistantText || '').trim()
      && !(Array.isArray(payload?.snapshot?.turns) && payload.snapshot.turns.length > 0);
    if (lacksBody && typeof apiJson === 'function') {
      try {
        const full = await queryAuthoritativeRunStatus({
          apiJson,
          repoId,
          runId: String(payload?.runId || runId || ''),
          sessionId: String(payload?.sessionId || sessionId || ''),
          isColdRead,
          includeTranscript: true,
        });
        if (full?.ok && full.payload) {
          const fullBoot = String(full.payload.bootId || '').trim();
          const fullRev = Number(full.payload.stateRev || 0);
          const bootOk = !fullBoot || !bootId || fullBoot === bootId;
          if (bootOk && fullRev >= stateRev) {
            if (fullRev > stateRev || (fullBoot && fullBoot !== bootId)) {
              acceptAuthoritativeMeta(full.payload);
            }
            finalPayload = { ...payload, ...full.payload };
            if (typeof onTranscriptGapFill === 'function') {
              try { onTranscriptGapFill(finalPayload); } catch {}
            }
          }
        }
      } catch {}
    }
    if (typeof onTerminalRefresh === 'function') {
      try {
        await Promise.resolve(onTerminalRefresh(finalPayload, getStatus()));
        terminalRefreshError = null;
      } catch (err) {
        terminalRefreshError = String(err?.message || 'refresh_failed');
        emitStatus();
      }
    }
    return true;
  };

  const triggerTranscriptGapFill = async () => {
    if (disposed || typeof apiJson !== 'function') return;
    const full = await queryAuthoritativeRunStatus({
      apiJson,
      repoId,
      runId,
      sessionId,
      isColdRead,
      includeTranscript: true,
    });
    if (disposed || !full.ok || !full.payload) return;
    const metaCheck = acceptEqualOrAdvancedMeta(full.payload);
    if (!metaCheck.accepted) return;
    lastUpdatedAt = now();
    if (typeof onTranscriptGapFill === 'function') {
      onTranscriptGapFill(full.payload);
    }
    if (full.terminal) {
      await handleTerminalOnce(full.payload);
    }
  };

  const scheduleSseProbe = (isManual = false) => {
    if (disposed || mode === 'terminal') return;
    if (!isManual && reconnectAttempts >= maxAutoReconnects) return;
    if (probeTimer !== null) return;
    const delay = isManual
      ? 0
      : (backoffMs[Math.min(reconnectAttempts, backoffMs.length - 1)] ?? 1000);
    if (!isManual) reconnectAttempts += 1;
    awaitingProbeHeartbeat = true;
    emitStatus();
    probeTimer = setTimeoutFn(() => {
      probeTimer = null;
      if (disposed || mode === 'terminal') return;
      openEventSource();
    }, delay);
  };

  const pollOnce = async () => {
    if (disposed || mode === 'terminal' || pollingInFlight) return null;
    if (typeof apiJson !== 'function') return null;
    pollingInFlight = true;
    try {
      const res = await queryAuthoritativeRunStatus({
        apiJson,
        repoId,
        runId,
        sessionId,
        isColdRead,
        includeTranscript: false,
      });
      if (disposed || mode === 'terminal') return res;
      if (!res.ok || !res.payload) {
        if (res.notFound) {
          await handleTerminalOnce({
            runId,
            sessionId,
            runState: 'interrupted',
            status: 'not_found',
            terminal: true,
            notFound: true,
          });
          return res;
        }
        consecutivePollSuccesses = 0;
        emitStatus();
        return res;
      }
      const metaCheck = acceptAuthoritativeMeta(res.payload);
      if (!metaCheck.accepted) {
        return res;
      }
      lastUpdatedAt = now();
      if (res.payload.runId && !runId) runId = String(res.payload.runId);
      if (res.payload.sessionId && !sessionId) sessionId = String(res.payload.sessionId);

      if (res.terminal) {
        await handleTerminalOnce(res.payload);
        return res;
      }

      if (mode === 'polling') {
        consecutivePollSuccesses += 1;
        emitStatus();
        if (
          consecutivePollSuccesses >= requiredPollsBeforeProbe
          && reconnectAttempts < maxAutoReconnects
          && !awaitingProbeHeartbeat
          && probeTimer === null
        ) {
          scheduleSseProbe(false);
        }
      }
      return res;
    } finally {
      pollingInFlight = false;
    }
  };

  const enterDegradedPolling = (reason = 'stale_or_error') => {
    if (disposed || mode === 'terminal') return;
    const wasPolling = mode === 'polling';
    mode = 'polling';
    awaitingProbeHeartbeat = false;
    consecutivePollSuccesses = 0;
    closeCurrentEs();
    clearTimer('probe');
    if (pollTimer === null && typeof setIntervalFn === 'function') {
      pollTimer = setIntervalFn(() => { void pollOnce(); }, pollIntervalMs);
      if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    }
    emitStatus();
    if (!wasPolling) {
      void pollOnce();
      try { onTransientError?.({ reason, status: getStatus() }); } catch {}
    }
  };

  const handleHeartbeatEvent = ev => {
    if (disposed || mode === 'terminal') return;
    let payload = {};
    try { payload = JSON.parse(ev?.data || '{}'); } catch { return; }
    if (!payload || typeof payload !== 'object') return;
    const metaCheck = acceptAuthoritativeMeta(payload);
    if (!metaCheck.accepted) return;
    lastEventAt = now();
    lastUpdatedAt = lastEventAt;
    if (payload.runId && !runId) runId = String(payload.runId);
    if (payload.sessionId && !sessionId) sessionId = String(payload.sessionId);
    if (Number.isInteger(payload.lastSeq)) {
      const prevSeq = dedup.getLastSeq({ runId: payload.runId || runId, sessionId: payload.sessionId || sessionId });
      if (prevSeq > 0 && payload.lastSeq > prevSeq + 1) {
        void triggerTranscriptGapFill();
      }
    }
    if (isTerminalRunState(payload.runState, payload.terminal)) {
      void handleTerminalOnce(payload);
      return;
    }
    if (mode === 'polling' || awaitingProbeHeartbeat) {
      mode = 'live';
      awaitingProbeHeartbeat = false;
      reconnectAttempts = 0;
      consecutivePollSuccesses = 0;
      clearTimer('poll');
      clearTimer('probe');
    }
    armStaleTimer();
    emitStatus();
  };

  const openEventSource = () => {
    if (disposed || mode === 'terminal') return null;
    if (!streamUrl || typeof EventSourceCtor !== 'function') return null;
    // 重连前严格先 close() 旧 EventSource
    closeCurrentEs();
    const es = new EventSourceCtor(streamUrl);
    currentEs = es;

    es.addEventListener('heartbeat', ev => {
      if (disposed || currentEs !== es) return;
      handleHeartbeatEvent(ev);
    });

    for (const [eventName, handler] of Object.entries(events)) {
      if (typeof handler !== 'function' || eventName === 'heartbeat') continue;
      es.addEventListener(eventName, ev => {
        if (disposed || currentEs !== es) return;
        let parsed = null;
        try { parsed = JSON.parse(ev?.data || '{}'); } catch {}
        if (parsed && typeof parsed === 'object') {
          const evSeq = parsed.seq ?? (ev?.lastEventId && /^\d+$/.test(String(ev.lastEventId)) ? Number(ev.lastEventId) : null);
          const check = dedup.checkAndRecord({
            runId: parsed.runId || runId,
            sessionId: parsed.sessionId || sessionId,
            seq: evSeq,
          });
          if (check.duplicate) return;
          if (check.gap) {
            void triggerTranscriptGapFill();
          }
          if (parsed.bootId || Number.isFinite(Number(parsed.stateRev))) {
            const metaCheck = acceptAuthoritativeMeta(parsed);
            if (!metaCheck.accepted) return;
          }
        }
        lastEventAt = now();
        lastUpdatedAt = lastEventAt;
        if (mode === 'live') armStaleTimer();
        handler(ev);
        if (eventName === 'turn_complete' || eventName === 'done') {
          void handleTerminalOnce({
            ...(parsed && typeof parsed === 'object' ? parsed : {}),
            runId: parsed?.runId || runId,
            sessionId: parsed?.sessionId || sessionId,
            runState: parsed?.runState || (parsed?.aborted ? 'aborted' : 'completed'),
            terminal: true,
          });
        }
      });
    }

    es.onerror = () => {
      if (disposed || currentEs !== es || mode === 'terminal') return;
      enterDegradedPolling('sse_error');
    };
    return es;
  };

  const checkStale = () => {
    if (disposed || mode !== 'live') return;
    if (now() - lastEventAt >= staleMs) {
      enterDegradedPolling('heartbeat_timeout');
    }
  };

  const handleVisibilityChange = () => {
    if (disposed || mode === 'terminal') return;
    if (doc?.visibilityState === 'visible') {
      void pollOnce();
    }
  };

  const start = () => {
    if (disposed) return;
    lastEventAt = now();
    lastUpdatedAt = lastEventAt;
    openEventSource();
    armStaleTimer();
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', handleVisibilityChange);
    }
    emitStatus();
  };

  const manualReconnect = () => {
    if (disposed || mode === 'terminal') return;
    reconnectAttempts = 0;
    consecutivePollSuccesses = 0;
    clearTimer('probe');
    scheduleSseProbe(true);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimer('stale');
    clearTimer('poll');
    clearTimer('probe');
    closeCurrentEs();
    if (doc && typeof doc.removeEventListener === 'function') {
      try { doc.removeEventListener('visibilitychange', handleVisibilityChange); } catch {}
    }
    try { onDispose?.(getStatus()); } catch {}
  };

  return {
    start,
    dispose,
    close: dispose,
    checkStale,
    pollOnce,
    refreshNow: pollOnce,
    manualReconnect,
    enterDegradedPolling,
    getStatus,
    getActiveTimersCount: () => [staleTimer, pollTimer, probeTimer].filter(x => x !== null).length,
    hasActiveEventSource: () => currentEs !== null,
  };
}

