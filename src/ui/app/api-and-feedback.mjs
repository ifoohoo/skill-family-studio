// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture

import { getLocale, resolveServerMessage, t } from '../../i18n.mjs';
import {
  el,
  state,
} from './state-and-dom.mjs';

export const STUDIO_COMMON_I18N_KEYS = Object.freeze({
  confirm: 'common.action.confirm',
  cancel: 'common.action.cancel',
  close: 'common.action.close',
  save: 'common.action.save',
  delete: 'common.action.delete',
  retry: 'common.action.retry',
  loading: 'common.status.loading',
  empty: 'common.status.empty',
  failed: 'common.status.failed',
  greeting: 'common.greeting',
  countItems: 'common.count_items',
  nestedValue: 'common.nested_value',
  pair: 'common.pair',
  rawPattern: 'common.raw_pattern',
  ampersandHint: 'common.ampersand_hint',
});

export function withStudioLocaleQuery(rawUrl) {
  const url = String(rawUrl || '');
  if (!url || /[?&]locale=/.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}locale=${encodeURIComponent(getLocale())}`;
}

let csrfMutexChain = Promise.resolve();

function withLocaleRequestOptions(rawOptions = {}) {
  const opts = { ...(rawOptions || {}) };
  const headers = new Headers(opts.headers || {});
  headers.set('X-Studio-Locale', getLocale());
  opts.headers = headers;
  return opts;
}

function studioFetch(url, options = {}) {
  return fetch(url, withLocaleRequestOptions(options));
}

function runWithCsrfMutex(taskFn) {
  const next = csrfMutexChain.then(taskFn, taskFn);
  csrfMutexChain = next.catch(() => {});
  return next;
}

async function fetchFreshCsrfTokenLocked() {
  try {
    const res = await studioFetch('/api/studio/driver/csrf', {
      cache: 'no-store',
      headers: { 'X-Studio-Request': '1' },
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.token || data?.csrfToken) {
        state.csrfToken = data.token || data.csrfToken;
        return state.csrfToken;
      }
    }
  } catch {}
  try {
    const envRes = await studioFetch('/api/studio/env', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
    if (envRes) {
      state.env = envRes;
      state.envState = envRes;
      state.appStatus = envRes.appInstallStatus || state.appStatus;
      if (envRes.csrfToken) {
        state.csrfToken = envRes.csrfToken;
        return state.csrfToken;
      }
    }
  } catch {}
  return state.csrfToken || '';
}

function injectCsrfIntoRequestOptions(rawOptions, token) {
  const opts = { ...(rawOptions || {}) };
  const headers = new Headers(opts.headers || {});
  headers.set('X-Studio-Request', '1');
  headers.set('X-Studio-Locale', getLocale());
  if (token) headers.set('X-Studio-Csrf-Token', token);
  if (typeof opts.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let body = opts.body;
  if (typeof body === 'string' && token) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed.csrfToken = token;
        body = JSON.stringify(parsed);
      }
    } catch {}
  }
  opts.headers = headers;
  opts.body = body;
  return opts;
}

async function lockedMutationFetch(url, options = {}) {
  return runWithCsrfMutex(async () => {
    const token = state.csrfToken || await fetchFreshCsrfTokenLocked();
    let res = await studioFetch(url, injectCsrfIntoRequestOptions(options, token));
    let payload = null;
    try {
      payload = await res.clone().json();
      if (payload?.nextCsrfToken || payload?.csrfToken) {
        state.csrfToken = payload.nextCsrfToken || payload.csrfToken;
      }
    } catch {}

    const isInvalidCsrf = res.status === 403 && (
      payload?.code === 'INVALID_CSRF_TOKEN'
      || String(payload?.error || payload?.message || '').includes('CSRF')
    );
    if (isInvalidCsrf) {
      const freshToken = await fetchFreshCsrfTokenLocked();
      res = await studioFetch(url, injectCsrfIntoRequestOptions(options, freshToken));
      try {
        const retryPayload = await res.clone().json();
        if (retryPayload?.nextCsrfToken || retryPayload?.csrfToken) {
          state.csrfToken = retryPayload.nextCsrfToken || retryPayload.csrfToken;
        }
      } catch {}
    }
    return res;
  });
}

export async function apiJson(url, options = {}) {
  const { timeoutMs: rawTimeoutMs, ...requestOptionsBase } = options || {};
  const timeoutMs = Number(rawTimeoutMs);
  const externalSignal = requestOptionsBase.signal || null;
  let requestOptions = requestOptionsBase;
  let cleanupTimeout = () => {};
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    const controller = new AbortController();
    const onExternalAbort = () => { try { controller.abort(); } catch {} };
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener?.('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
      try { controller.abort(new Error('REQUEST_TIMEOUT')); } catch {}
    }, timeoutMs);
    cleanupTimeout = () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.('abort', onExternalAbort);
    };
    requestOptions = { ...requestOptionsBase, signal: controller.signal };
  }
  try {
    const method = String(requestOptions?.method || 'GET').toUpperCase();
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const res = isMutation
      ? await lockedMutationFetch(url, requestOptions)
      : await studioFetch(url, requestOptions);
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      const fallbackPayload = {
        ...(data && typeof data === 'object' ? data : {}),
        params: {
          ...((data && typeof data === 'object' && (data.i18nParams || data.params)) || {}),
          status: res.status,
        },
      };
      const err = new Error(resolveServerMessage(fallbackPayload, 'common.request_failed_res_status'));
      err.status = res.status;
      if (data?.code) err.code = data.code;
      err.payload = data;
      throw err;
    }
    return data;
  } finally {
    cleanupTimeout();
  }
}

export function closeRepoPopover() {
  const pop = document.getElementById('st-repo-popover');
  const trig = document.getElementById('st-repo-trigger');
  if (pop) pop.hidden = true;
  if (trig) trig.setAttribute('aria-expanded', 'false');
}

let toastTimer = null;
export function clearStudioToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (typeof document !== 'undefined') {
    document.getElementById('st-toast-host')?.replaceChildren();
  }
}
export function showStudioToast(message, { tone = 'emerald', actionLabel = null, onAction = null, durationMs = 4000, dismissible = true } = {}) {
  const host = document.getElementById('st-toast-host');
  if (!host) return;
  clearStudioToast();
  const toneCls = (tone === 'warn' || tone === 'amber')
    ? ' is-warn'
    : (tone === 'error' ? ' is-error' : (tone === 'zinc' ? ' is-zinc' : (tone === 'indigo' ? ' is-indigo' : '')));
  const bar = el('div', null, `st-toast st-toast-bar${toneCls}`);
  const left = el('div', null, 'st-graph-controls');
  left.append(el('span', message));
  if (actionLabel && typeof onAction === 'function') {
    const act = el('button', actionLabel, 'st-btn st-toast-action-btn');
    act.type = 'button';
    act.addEventListener('click', async () => {
      clearStudioToast();
      await onAction();
    });
    left.append(act);
  }
  bar.append(left);
  if (dismissible !== false) {
    const closeBtn = el('button', '×', 'st-btn st-btn-xs st-toast-action-btn st-toast-close-btn');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', t('common.close_toast'));
    closeBtn.setAttribute('data-testid', 'studio-toast-close-btn');
    closeBtn.addEventListener('click', () => clearStudioToast());
    bar.append(closeBtn);
  }
  host.append(bar);
  if (durationMs > 0) {
    toastTimer = setTimeout(() => { clearStudioToast(); }, durationMs);
  }
}

export async function copyTextToClipboard(text, btnNode = null) {
  const orig = btnNode?.textContent || '';
  try {
    await navigator.clipboard?.writeText(String(text || ''));
    if (btnNode) {
      btnNode.textContent = t('common.copied');
      setTimeout(() => { btnNode.textContent = orig; }, 1500);
    }
    showStudioToast(t('common.copied_clipboard'), { tone: 'emerald' });
  } catch {
    showStudioToast(t('common.browser_clipboard_restricted_manual_copy_text'), { tone: 'warn' });
  }
}

export async function ensureSilentCsrfToken(forceRefresh = false) {
  return runWithCsrfMutex(async () => {
    if (!forceRefresh && state.csrfToken) return state.csrfToken;
    return fetchFreshCsrfTokenLocked();
  });
}

export async function fetchV1WithCsrf(url, options = {}) {
  const method = String(options?.method || 'GET').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  if (isMutation) {
    return lockedMutationFetch(url, options);
  }
  return studioFetch(url, options);
}

export async function apiJsonWithSilentCsrf(url, bodyObj) {
  return apiJson(url, {
    method: 'POST',
    body: JSON.stringify(bodyObj || {}),
  });
}
