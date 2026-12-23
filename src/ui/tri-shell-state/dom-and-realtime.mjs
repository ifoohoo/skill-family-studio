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
// UI 语义圆点/徽章 DOM 工厂、测试用例编号格式化、断线重连 SSE 客户端与跨标签页同步。

import { t } from '../../i18n.mjs';
const UI_DECORATIVE_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u26FF\u2700-\u27BF\uFE0Fⓘ✎]/gu;
const STATUS_PREFIX_EMOJI_RE = /^\s*(?:[\u{1F7E0}-\u{1F7EB}\u26AA\u26AB\u2705\u2713\u2714\u2715\u2716\u2717\u2718\u274C\u23F3\u23F8\u26A0]\uFE0F?|\u{1F517}\uFE0F?|\u{1F6E1}\uFE0F?|\u{1F4DD}\uFE0F?|\u{1F512}\uFE0F?|\u{1F513}\uFE0F?)\s*/u;

export const TONE_TO_STATUS_DOT = Object.freeze({
  emerald: 'is-ok',
  ok: 'is-ok',
  amber: 'is-warn',
  warn: 'is-warn',
  rose: 'is-err',
  err: 'is-err',
  danger: 'is-err',
  indigo: 'is-info',
  blue: 'is-info',
  purple: 'is-purple',
  info: 'is-info',
  zinc: 'is-muted',
  muted: 'is-muted',
});

/**
 * 清理界面展示文本中的彩色装饰性 Emoji 与 ⓘ 标记（保留普通标点与字母数字）。
 * @param {string} text
 * @returns {string}
 */
export function stripUiEmoji(text) {
  return String(text ?? '')
    .replace(UI_DECORATIVE_EMOJI_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 创建统一 8px 语义圆点节点（.st-status-dot.is-*）。
 */
export function createStatusDotNode(doc, tone = 'zinc') {
  const dot = doc.createElement('span');
  const cls = TONE_TO_STATUS_DOT[String(tone || 'zinc')] || 'is-muted';
  dot.className = `st-status-dot ${cls}`;
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

/**
 * 创建干净胶囊标签；当原文本带状态图标前缀或显式指定 withDot 时，渲染语义圆点 + 纯净中文标签。
 */
export function createStatusBadgeNode(doc, text, tone = 'zinc', { withDot = null } = {}) {
  const raw = String(text ?? '');
  const hadStatusPrefix = STATUS_PREFIX_EMOJI_RE.test(raw);
  const cleanLabel = stripUiEmoji(raw);
  const span = doc.createElement('span');
  span.className = `st-badge st-badge-${tone || 'zinc'}`;
  const showDot = withDot === true || (withDot !== false && hadStatusPrefix);
  if (showDot && cleanLabel) {
    const lbl = doc.createElement('span');
    lbl.textContent = cleanLabel;
    span.append(createStatusDotNode(doc, tone), lbl);
  } else {
    span.textContent = cleanLabel;
  }
  return span;
}

/**
 * 创建统一编号标签节点：<code data-kind="id">...</code>。
 */
export function createIdCodeNode(doc, idText, extraClass = '') {
  const node = doc.createElement('code');
  node.setAttribute('data-kind', 'id');
  if (extraClass) node.className = extraClass;
  node.textContent = String(idText ?? '');
  return node;
}

/**
 * 格式化 E2E 测试场景为全局无歧义编号（如 TC-J-001、TC-R-001、TC-W-001、TC-Z-001）。
 */
export function formatTestCaseDisplayId(spec, rawCaseId) {
  const raw = String(rawCaseId || 'TC').trim();
  const hay = `${spec?.specId || ''} ${spec?.path || ''} ${spec?.title || ''}`;
  let suiteCode = '';
  if (/USER[-_]?JOURNEY|用户旅程|核心用户旅程/i.test(hay)) suiteCode = 'J';
  else if (/SMOKE[-_]?AND[-_]?REGRESSION|V1[-_]?SMOKE|冒烟与回归|回归/i.test(hay)) suiteCode = 'R';
  else if (/WORKBENCH|工作台/i.test(hay)) suiteCode = 'W';
  else if (/ZERO[-_]?THRESHOLD|零门槛/i.test(hay)) suiteCode = 'Z';
  else if (/CLIENT|桌面/i.test(hay)) suiteCode = 'C';
  if (!suiteCode) return raw;
  const m = /^TC-(\d+[a-z]?)$/i.exec(raw);
  if (m) return `TC-${suiteCode}-${m[1]}`;
  return `${suiteCode}-${raw}`;
}

/**
 * 为 SSE 地址安全追加或更新 lastEventId 查询参数（兼容相对路径与绝对 URL）。
 */
export function appendLastEventIdParam(rawUrl, lastEventId) {
  const baseStr = String(rawUrl || '').trim();
  if (!baseStr) return '';
  const cleanId = lastEventId === null || lastEventId === undefined ? '' : String(lastEventId).trim();
  if (!cleanId) return baseStr;
  const isAbs = /^[a-z][a-z0-9+.-]*:\/\//i.test(baseStr);
  try {
    const parsed = new URL(baseStr, isAbs ? undefined : 'http://127.0.0.1');
    parsed.searchParams.set('lastEventId', cleanId);
    return isAbs ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    const sep = baseStr.includes('?') ? '&' : '?';
    return `${baseStr}${sep}lastEventId=${encodeURIComponent(cleanId)}`;
  }
}

/**
 * 创建具备 Last-Event-ID 断线指数退避重连与幂等去重能力的 SSE 客户端句柄。
 * 返回句柄兼容标准 EventSource.close()，便于无缝替换现有订阅点。
 */
export function createResilientEventSource(streamUrl, options = {}) {
  const EventSourceCtor = options.EventSourceCtor ?? (typeof EventSource !== 'undefined' ? EventSource : null);
  if (typeof EventSourceCtor !== 'function') {
    throw new Error(t('common.current_run_env_missing_eventsource_implementation'));
  }
  const events = options.events && typeof options.events === 'object' ? options.events : {};
  const terminalSet = new Set(Array.isArray(options.terminalEvents) ? options.terminalEvents : ['turn_complete', 'done']);
  const backoffMs = Array.isArray(options.backoffMs) && options.backoffMs.length > 0
    ? options.backoffMs.map(v => Math.max(0, Number(v) || 0))
    : [250, 750, 1500];
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0
    ? options.maxRetries
    : backoffMs.length;
  const maxTotalRetries = Number.isInteger(options.maxTotalRetries) && options.maxTotalRetries >= maxRetries
    ? options.maxTotalRetries
    : Math.max(maxRetries * 3, maxRetries);
  const setTimeoutFn = options.setTimeoutFn || setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;

  let currentEs = null;
  let retryTimer = null;
  let closed = false;
  let completed = false;
  let lastEventId = options.initialLastEventId ? String(options.initialLastEventId).trim() : '';
  let lastNativeEventId = '';
  let reconnectCount = 0;
  let consecutiveFailures = 0;
  const seenEventIds = new Set();

  const parseSeqFromData = ev => {
    try {
      const parsed = JSON.parse(ev?.data || '{}');
      if (parsed && (typeof parsed.seq === 'number' || typeof parsed.seq === 'string')) {
        const s = String(parsed.seq).trim();
        if (s) return s;
      }
    } catch {}
    return '';
  };

  const extractEventId = ev => {
    const seqId = parseSeqFromData(ev);
    const nativeId = ev?.lastEventId === null || ev?.lastEventId === undefined ? '' : String(ev.lastEventId).trim();
    if (seqId) {
      if (nativeId) lastNativeEventId = nativeId;
      return { id: seqId, inherited: false };
    }
    if (!nativeId) return { id: '', inherited: false };
    if (nativeId === lastNativeEventId) {
      // Per W3C EventSource spec, an event without an explicit `id:` line inherits the
      // previous event's lastEventId. Treat an unchanged native lastEventId without data.seq
      // as inherited so we never silently drop legitimate id-less events.
      return { id: '', inherited: true };
    }
    lastNativeEventId = nativeId;
    return { id: nativeId, inherited: false };
  };

  const advanceCheckpointId = nextId => {
    if (!nextId) return;
    const nextNum = /^\d+$/.test(nextId) ? Number(nextId) : null;
    const curNum = /^\d+$/.test(lastEventId) ? Number(lastEventId) : null;
    if (nextNum !== null && curNum !== null) {
      if (nextNum > curNum) lastEventId = nextId;
      return;
    }
    lastEventId = nextId;
  };

  const clearPendingTimer = () => {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  };

  const closeCurrentEs = () => {
    if (currentEs) {
      const target = currentEs;
      currentEs = null;
      try { target.onerror = null; } catch {}
      try { target.onopen = null; } catch {}
      try { target.close(); } catch {}
    }
  };

  const openConnection = isRetry => {
    if (closed || completed) return;
    const targetUrl = isRetry && lastEventId ? appendLastEventIdParam(streamUrl, lastEventId) : String(streamUrl);
    const es = new EventSourceCtor(targetUrl);
    currentEs = es;
    let notifiedReconnected = false;

    es.onopen = () => {
      if (closed || completed || currentEs !== es) return;
      // Do NOT reset consecutiveFailures here: if the server returns 200 and closes
      // immediately without delivering a new event, consecutiveFailures must advance so
      // maxRetries / onExhausted terminates cleanly instead of looping forever.
      if (isRetry && !notifiedReconnected) {
        notifiedReconnected = true;
        options.onReconnected?.({ attempt: reconnectCount, lastEventId: lastEventId || null, url: targetUrl });
      }
    };

    for (const [eventName, handler] of Object.entries(events)) {
      if (typeof handler !== 'function') continue;
      es.addEventListener(eventName, ev => {
        if (closed || completed || currentEs !== es) return;
        const { id: evId } = extractEventId(ev);
        if (evId) {
          if (seenEventIds.has(evId)) return;
          seenEventIds.add(evId);
          advanceCheckpointId(evId);
        }
        consecutiveFailures = 0;
        const isTerminal = terminalSet.has(eventName);
        if (isTerminal) {
          completed = true;
          clearPendingTimer();
          closeCurrentEs();
        }
        handler(ev, { eventId: evId || null, reconnectCount });
      });
    }

    es.onerror = err => {
      if (closed || completed || currentEs !== es) return;
      closeCurrentEs();
      if (consecutiveFailures < maxRetries && reconnectCount < maxTotalRetries) {
        consecutiveFailures += 1;
        reconnectCount += 1;
        const delayMs = backoffMs[Math.min(consecutiveFailures - 1, backoffMs.length - 1)];
        const nextUrl = lastEventId ? appendLastEventIdParam(streamUrl, lastEventId) : String(streamUrl);
        options.onReconnecting?.({
          attempt: consecutiveFailures,
          totalReconnects: reconnectCount,
          maxRetries,
          lastEventId: lastEventId || null,
          delayMs,
          url: nextUrl,
          error: err,
        });
        retryTimer = setTimeoutFn(() => {
          retryTimer = null;
          openConnection(true);
        }, delayMs);
        return;
      }
      closed = true;
      clearPendingTimer();
      options.onExhausted?.({
        attempts: consecutiveFailures,
        totalReconnects: reconnectCount,
        lastEventId: lastEventId || null,
        error: err,
      });
    };
  };

  openConnection(false);

  return {
    close() {
      closed = true;
      clearPendingTimer();
      closeCurrentEs();
    },
    getLastEventId() {
      return lastEventId || null;
    },
    getReconnectCount() {
      return reconnectCount;
    },
    getState() {
      if (completed) return 'completed';
      if (closed) return 'closed';
      if (retryTimer !== null) return 'reconnecting';
      return 'open';
    },
    get current() {
      return currentEs;
    },
  };
}

/**
 * 跨标签页并发写入同步协调器：优先使用 BroadcastChannel，并挂载 storage 事件兜底与消息去重。
 */
export function createStudioTabSync(options = {}) {
  const channelName = String(options.channelName || 'skill-family-studio-sync-v1');
  const storageKey = String(options.storageKey || 'studio:tab-sync:v1');
  const win = options.win ?? (typeof window !== 'undefined' ? window : null);
  const BroadcastChannelCtor = options.BroadcastChannelCtor
    ?? (typeof BroadcastChannel !== 'undefined' ? BroadcastChannel : win?.BroadcastChannel ?? null);
  const onRemoteMessage = typeof options.onRemoteMessage === 'function' ? options.onRemoteMessage : () => {};
  const clientId = String(options.clientId || `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  let channel = null;
  let closed = false;
  let seq = 0;
  const seenMsgIds = new Set();

  const rememberMsgId = id => {
    if (!id) return false;
    if (seenMsgIds.has(id)) return false;
    seenMsgIds.add(id);
    if (seenMsgIds.size > 200) {
      const oldest = seenMsgIds.values().next().value;
      if (oldest) seenMsgIds.delete(oldest);
    }
    return true;
  };

  const handleIncoming = raw => {
    if (closed || !raw || typeof raw !== 'object') return;
    if (raw.clientId === clientId) return;
    if (raw.msgId && !rememberMsgId(String(raw.msgId))) return;
    try {
      Promise.resolve(onRemoteMessage(raw)).catch(() => {});
    } catch {}
  };

  if (typeof BroadcastChannelCtor === 'function') {
    try {
      channel = new BroadcastChannelCtor(channelName);
      channel.onmessage = ev => {
        handleIncoming(ev?.data);
      };
    } catch {
      channel = null;
    }
  }

  const onStorage = ev => {
    if (closed || !ev || ev.key !== storageKey || !ev.newValue) return;
    try {
      const parsed = JSON.parse(ev.newValue);
      handleIncoming(parsed);
    } catch {}
  };
  if (win && typeof win.addEventListener === 'function') {
    try {
      win.addEventListener('storage', onStorage);
    } catch {}
  }

  return {
    clientId,
    broadcast(payload = {}) {
      if (closed) return null;
      seq += 1;
      const envelope = {
        msgId: `${clientId}-${seq}-${Date.now()}`,
        clientId,
        ts: Date.now(),
        ...payload,
      };
      rememberMsgId(envelope.msgId);
      if (channel) {
        try { channel.postMessage(envelope); } catch {}
      }
      try {
        const storage = win?.localStorage;
        if (storage && typeof storage.setItem === 'function') {
          storage.setItem(storageKey, JSON.stringify(envelope));
        }
      } catch {}
      return envelope;
    },
    close() {
      closed = true;
      if (channel) {
        try { channel.close(); } catch {}
        channel = null;
      }
      if (win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('storage', onStorage); } catch {}
      }
    },
  };
}
