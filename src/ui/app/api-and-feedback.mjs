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

import {
  el,
  state,
} from './state-and-dom.mjs';

let csrfMutexChain = Promise.resolve();

function runWithCsrfMutex(taskFn) {
  const next = csrfMutexChain.then(taskFn, taskFn);
  csrfMutexChain = next.catch(() => {});
  return next;
}

async function fetchFreshCsrfTokenLocked() {
  try {
    const res = await fetch('/api/studio/driver/csrf', {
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
    const envRes = await fetch('/api/studio/env', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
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
    let res = await fetch(url, injectCsrfIntoRequestOptions(options, token));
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
      res = await fetch(url, injectCsrfIntoRequestOptions(options, freshToken));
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
  const method = String(options?.method || 'GET').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const res = isMutation
    ? await lockedMutationFetch(url, options)
    : await fetch(url, options);
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    const err = new Error(data?.error || data?.message || `请求失败 (${res.status})`);
    err.status = res.status;
    if (data?.code) err.code = data.code;
    err.payload = data;
    throw err;
  }
  return data;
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
    closeBtn.setAttribute('aria-label', '关闭通知');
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
      btnNode.textContent = '✓ 已复制';
      setTimeout(() => { btnNode.textContent = orig; }, 1500);
    }
    showStudioToast('已复制到剪贴板', { tone: 'emerald' });
  } catch {
    showStudioToast('浏览器剪贴板受限，请手动复制文本', { tone: 'warn' });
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
  return fetch(url, options);
}

export async function apiJsonWithSilentCsrf(url, bodyObj) {
  return apiJson(url, {
    method: 'POST',
    body: JSON.stringify(bodyObj || {}),
  });
}
