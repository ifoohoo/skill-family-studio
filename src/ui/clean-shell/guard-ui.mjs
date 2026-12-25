// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-02 前端护栏开关、异步本人验真轮询与顶栏实时三项体检

import { t, resolveServerMessage } from '../../i18n.mjs';

const GUARD_CHECK_KEYS = Object.freeze({
  guardAndHostCompatibility: 'common.v018_guard_check_guard_host',
  agentsMdManagedBlock: 'common.v018_guard_check_agents_md',
  gitHooks: 'common.v018_guard_check_git_hooks',
});

const GUARD_STATUS_KEYS = Object.freeze({
  pass: 'common.v018_guard_status_pass',
  warn: 'common.v018_guard_status_warn',
  fail: 'common.v018_guard_status_fail',
  unknown: 'common.v018_guard_status_unknown',
});

const GUARD_DISABLE_REASON_KEYS = Object.freeze({
  timeout: 'common.v018_guard_disable_reason_timeout',
  canceled: 'common.v018_guard_disable_reason_canceled',
  no_gui_session: 'common.v018_guard_disable_reason_no_gui_session',
  verification_failed: 'common.v018_guard_disable_reason_verification_failed',
  capability_unavailable: 'common.v018_guard_disable_reason_capability_unavailable',
  unsupported_platform: 'common.v018_guard_disable_reason_unsupported_platform',
  error: 'common.v018_guard_disable_reason_error',
});

export const GUARD_CHECK_ORDER = Object.freeze(['guardAndHostCompatibility', 'agentsMdManagedBlock', 'gitHooks']);

function safeMessage(err, fallback = '') {
  const direct = typeof err?.message === 'string' && err.message.trim() ? err.message.trim() : '';
  if (direct) return direct;
  try {
    const resolved = resolveServerMessage(err, '');
    if (resolved) return resolved;
  } catch {}
  return fallback;
}

export function isGuardHealthUnknown(health) {
  if (!health || typeof health !== 'object') return false;
  if (health.statusUnknown === true || health.status === 'unknown' || health.redBanner || health.banner) return true;
  if (health.stateReadable === false || health.activeRunCorrupt === true || health.auditChainBroken === true) return true;
  const guard = health.checks?.guardAndHostCompatibility || health.guardAndHostCompatibility;
  return Boolean(guard && guard.status === 'unknown');
}

export function resolveGuardState(health) {
  if (isGuardHealthUnknown(health)) return 'unknown';
  if (health && health.guardEnabled === false) return 'off';
  return 'on';
}

export function resolveGuardCheckStatus(health, key) {
  const raw = health?.checks?.[key]?.status
    || health?.[key]?.status
    || (key === 'guardAndHostCompatibility' ? health?.guardAndHostCompatibility?.status : null);
  return ['pass', 'warn', 'fail', 'unknown'].includes(raw) ? raw : 'unknown';
}

function describeDisableFailure(status, reason) {
  const code = String(reason || status || '').trim();
  if (code === 'timeout') return t('common.v018_guard_switch_disable_timeout');
  const key = GUARD_DISABLE_REASON_KEYS[code];
  if (key) return t('common.v018_guard_switch_disable_failed', { message: t(key) });
  if (code) return t('common.v018_guard_switch_disable_failed', { message: code });
  return t('common.v018_guard_switch_disable_timeout');
}

export async function enableGuardForRepo({ repoId, apiPost } = {}) {
  if (!repoId) throw new Error('REPO_SCOPE_REQUIRED');
  if (typeof apiPost !== 'function') throw new Error('API_POST_UNAVAILABLE');
  return await apiPost('/api/studio/guard/enable', { repoId });
}

export async function maybeEnableGuardAfterRepoCreate({ repoId, enabled = true, apiPost } = {}) {
  if (!enabled || !repoId) return null;
  try {
    return await enableGuardForRepo({ repoId, apiPost });
  } catch (err) {
    return { ok: false, error: safeMessage(err) };
  }
}

export function createGuardSwitchComponent({
  doc,
  repoId = '',
  writable = true,
  health = null,
  apiPost = null,
  apiJson = null,
  onToast = null,
  onChange = null,
  scheduler = null,
  pollIntervalMs = 1000,
  pollTimeoutMs = 60000,
  deferAction = false,
  now = () => Date.now(),
} = {}) {
  const documentRef = doc || (typeof document !== 'undefined' ? document : null);
  if (!documentRef) return null;
  const postFn = typeof apiPost === 'function' ? apiPost : null;
  const jsonFn = typeof apiJson === 'function' ? apiJson : null;
  const setTimer = scheduler?.setTimeout || globalThis.setTimeout.bind(globalThis);
  const clearTimer = scheduler?.clearTimeout || globalThis.clearTimeout.bind(globalThis);

  let localHealth = health;
  let busy = false;
  let phase = 'idle';
  let message = '';
  let progressText = '';
  let timer = null;
  let destroyed = false;

  const root = documentRef.createElement('div');
  root.className = 'st-guard-switch';
  root.setAttribute('data-testid', 'guard-switch');
  const label = documentRef.createElement('label');
  label.className = 'st-guard-switch-label';
  const checkbox = documentRef.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.setAttribute('data-testid', 'guard-switch-checkbox');
  const labelText = documentRef.createElement('span');
  labelText.textContent = t('common.v018_guard_switch_label');
  label.append(checkbox, labelText);
  const statusEl = documentRef.createElement('span');
  statusEl.className = 'st-muted-xs';
  statusEl.setAttribute('data-testid', 'guard-switch-status');
  const progressEl = documentRef.createElement('div');
  progressEl.className = 'st-muted-xs';
  progressEl.setAttribute('data-testid', 'guard-disable-progress');
  const msgEl = documentRef.createElement('div');
  msgEl.className = 'st-muted-xs';
  msgEl.setAttribute('data-testid', 'guard-switch-message');
  root.append(label, statusEl, progressEl, msgEl);

  const clearPendingTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const paint = () => {
    const state = resolveGuardState(localHealth);
    const canToggle = Boolean(writable) && !busy && (deferAction || Boolean(repoId)) && phase !== 'disabling';
    checkbox.checked = state === 'on';
    checkbox.disabled = !canToggle || state === 'unknown';
    root.setAttribute('data-guard-state', state);
    root.setAttribute('data-guard-busy', busy ? '1' : '0');
    if (state === 'unknown') {
      statusEl.textContent = t('common.v018_guard_switch_status_unknown');
    } else if (state === 'off') {
      statusEl.textContent = t('common.v018_guard_switch_off');
    } else {
      statusEl.textContent = t('common.v018_guard_switch_on');
    }
    progressEl.textContent = progressText;
    progressEl.hidden = !progressText;
    msgEl.textContent = message;
    msgEl.hidden = !message;
    root.setAttribute('data-guard-checked', checkbox.checked ? '1' : '0');
    if (state === 'unknown') root.setAttribute('data-guard-unknown', '1');
    else root.removeAttribute?.('data-guard-unknown');
  };

  const notify = () => {
    try { onChange?.({ health: localHealth, state: resolveGuardState(localHealth), enabled: resolveGuardState(localHealth) === 'on' }); } catch {}
  };

  const pollDisableStatus = async ({ challengeId, deadline }) => {
    if (destroyed) return;
    if (now() >= deadline) {
      busy = false;
      phase = 'idle';
      progressText = '';
      message = t('common.v018_guard_switch_disable_timeout');
      localHealth = { ...(localHealth || {}), guardEnabled: true };
      paint();
      onToast?.(message, { tone: 'warn' });
      return;
    }
    const remainingMs = Math.max(0, deadline - now());
    progressText = t('common.v018_guard_disable_progress', { seconds: Math.ceil(remainingMs / 1000) });
    paint();
    if (typeof jsonFn !== 'function') {
      timer = setTimer(() => { void pollDisableStatus({ challengeId, deadline }); }, pollIntervalMs);
      return;
    }
    try {
      const url = `/api/studio/guard/disable/status?challengeId=${encodeURIComponent(challengeId)}&repo=${encodeURIComponent(repoId)}`;
      const st = await jsonFn(url);
      if (destroyed) return;
      const status = String(st?.status || 'pending');
      if (status !== 'pending' && status !== 'running') {
        busy = false;
        phase = 'idle';
        progressText = '';
        if (st?.verified === true || status === 'verified' || st?.guardEnabled === false) {
          localHealth = { ...(localHealth || {}), guardEnabled: false, status: 'pass', statusUnknown: false, stateReadable: true };
          message = t('common.v018_guard_switch_disable_verified');
          onToast?.(message, { tone: 'emerald' });
        } else {
          localHealth = { ...(localHealth || {}), guardEnabled: true };
          message = describeDisableFailure(status, st?.reason || st?.failureReason);
          onToast?.(message, { tone: 'warn' });
        }
        paint();
        notify();
        return;
      }
    } catch (err) {
      if (destroyed) return;
      busy = false;
      phase = 'idle';
      progressText = '';
      localHealth = { ...(localHealth || {}), guardEnabled: true };
      message = t('common.v018_guard_disable_poll_failed', { message: safeMessage(err) });
      paint();
      onToast?.(message, { tone: 'warn' });
      return;
    }
    const nextRemaining = Math.max(0, deadline - now());
    progressText = t('common.v018_guard_disable_progress', { seconds: Math.ceil(nextRemaining / 1000) });
    paint();
    timer = setTimer(() => { void pollDisableStatus({ challengeId, deadline }); }, Math.max(1, pollIntervalMs));
  };

  const enable = async () => {
    if (busy || !postFn || !repoId) return null;
    busy = true;
    phase = 'enabling';
    message = '';
    paint();
    try {
      const res = await enableGuardForRepo({ repoId, apiPost: postFn });
      if (destroyed) return res;
      localHealth = res?.health || { ...(localHealth || {}), guardEnabled: true };
      message = t('common.v018_guard_enable_ok');
      onToast?.(message, { tone: 'emerald' });
      return res;
    } catch (err) {
      if (destroyed) return null;
      localHealth = { ...(localHealth || {}), guardEnabled: false };
      message = t('common.v018_guard_switch_enable_failed', { message: safeMessage(err) });
      onToast?.(message, { tone: 'warn' });
      return null;
    } finally {
      if (!destroyed) {
        busy = false;
        phase = 'idle';
        paint();
        notify();
      }
    }
  };

  const disable = async () => {
    if (busy || !postFn || !repoId) return null;
    busy = true;
    phase = 'disabling';
    message = '';
    progressText = t('common.v018_guard_disable_progress', { seconds: Math.ceil(pollTimeoutMs / 1000) });
    paint();
    try {
      const res = await postFn('/api/studio/guard/disable', { repoId });
      if (destroyed) return res;
      const challengeId = String(res?.challengeId || '');
      if (!challengeId) {
        busy = false;
        phase = 'idle';
        progressText = '';
        localHealth = { ...(localHealth || {}), guardEnabled: true };
        message = t('common.v018_guard_switch_disable_failed', { message: safeMessage({}, 'CHALLENGE_ID_MISSING') });
        paint();
        notify();
        return res;
      }
      const timeoutMs = Number(res?.timeoutMs) > 0 ? Number(res.timeoutMs) : pollTimeoutMs;
      const deadline = now() + timeoutMs;
      void pollDisableStatus({ challengeId, deadline });
      return res;
    } catch (err) {
      if (destroyed) return null;
      busy = false;
      phase = 'idle';
      progressText = '';
      localHealth = { ...(localHealth || {}), guardEnabled: true };
      message = t('common.v018_guard_switch_disable_failed', { message: safeMessage(err) });
      paint();
      onToast?.(message, { tone: 'warn' });
      notify();
      return null;
    }
  };

  checkbox.addEventListener('change', () => {
    if (checkbox.disabled) {
      paint();
      return;
    }
    if (deferAction) {
      localHealth = { ...(localHealth || {}), guardEnabled: Boolean(checkbox.checked), status: checkbox.checked ? 'pass' : 'warn' };
      message = '';
      progressText = '';
      paint();
      notify();
      return;
    }
    if (checkbox.checked) {
      void enable();
    } else {
      checkbox.checked = true;
      void disable();
    }
  });

  root.__guardSwitchApi = {
    enable,
    disable,
    setHealth: next => { localHealth = next; paint(); },
    getState: () => resolveGuardState(localHealth),
    destroy: () => { destroyed = true; clearPendingTimer(); },
    element: root,
  };
  paint();
  return root;
}

export function syncTopbarGuardHealthDom(doc, state, { isSyncing = false, apiPost = null, apiJson = null, onToast = null } = {}) {
  if (!doc || !state) return null;
  const btn = doc.getElementById?.('st-topbar-health-btn');
  const wrap = btn?.closest?.('.st-topbar-health-wrap') || btn?.parentElement || doc.getElementById?.('st-topbar-health-wrap');
  if (!wrap) return null;
  const health = state.guardHealth || null;
  const unknown = !isSyncing && isGuardHealthUnknown(health);

  let redBanner = doc.getElementById?.('topbar-guard-red-banner') || findTopbarChildById(wrap, 'topbar-guard-red-banner') || null;
  if (!redBanner) {
    redBanner = doc.createElement('div');
    redBanner.id = 'topbar-guard-red-banner';
    redBanner.className = 'st-notice-banner is-danger';
    redBanner.setAttribute('data-testid', 'topbar-guard-red-banner');
    redBanner.setAttribute('role', 'alert');
    redBanner.textContent = t('common.v018_guard_health_unknown_banner');
    wrap.append(redBanner);
  }
  redBanner.hidden = !unknown;
  if (redBanner.style) {
    redBanner.style.display = unknown ? '' : 'none';
    redBanner.style.flex = '0 0 auto';
    redBanner.style.padding = '2px 8px';
    redBanner.style.borderRadius = 'var(--r-pill)';
    redBanner.style.fontSize = 'var(--fs-11)';
    redBanner.style.lineHeight = '1.2';
    redBanner.style.whiteSpace = 'nowrap';
  }
  redBanner.setAttribute('data-visible', unknown ? '1' : '0');

  const panelHost = doc.getElementById?.('st-topbar-health-popover') || wrap;
  let panel = doc.getElementById?.('topbar-guard-health-panel') || findTopbarChildById(panelHost, 'topbar-guard-health-panel') || findTopbarChildById(wrap, 'topbar-guard-health-panel') || null;
  if (!panel) {
    panel = doc.createElement('div');
    panel.id = 'topbar-guard-health-panel';
    panel.className = 'st-topbar-guard-health-panel';
    panel.setAttribute('data-testid', 'topbar-guard-health-panel');
    panelHost.append(panel);
  } else if (panel.parentNode && panel.parentNode !== panelHost) {
    panelHost.append(panel);
  }
  const repoId = String(state.repoId || '');
  const prevSwitch = panel.__guardSwitch || null;
  const needRebuild = !prevSwitch || panel.getAttribute?.('data-repo-id') !== repoId;
  if (needRebuild) {
    prevSwitch?.__guardSwitchApi?.destroy?.();
    panel.replaceChildren();
    panel.setAttribute('data-repo-id', repoId);
    for (const key of GUARD_CHECK_ORDER) {
      const row = doc.createElement('div');
      row.className = 'st-topbar-guard-check';
      row.setAttribute('data-testid', `topbar-guard-check-${key}`);
      const nameEl = doc.createElement('span');
      nameEl.className = 'st-muted-xs';
      nameEl.textContent = t(GUARD_CHECK_KEYS[key]);
      const valEl = doc.createElement('span');
      valEl.className = 'st-badge st-badge-zinc';
      valEl.setAttribute('data-guard-check-value', key);
      row.append(nameEl, valEl);
      panel.append(row);
    }
    const switchEl = createGuardSwitchComponent({
      doc,
      repoId,
      writable: state.writable !== false,
      health,
      apiPost,
      apiJson,
      onToast,
      onChange: ({ health: nextHealth }) => {
        state.guardHealth = nextHealth || state.guardHealth;
        syncTopbarGuardHealthDom(doc, state, { isSyncing: false, apiPost, apiJson, onToast });
      },
    });
    const switchWrap = doc.createElement('div');
    switchWrap.className = 'st-topbar-guard-switch-wrap';
    if (switchEl) switchWrap.append(switchEl);
    panel.append(switchWrap);
    panel.__guardSwitch = switchEl;
  } else {
    prevSwitch?.__guardSwitchApi?.setHealth?.(health);
  }

  for (const key of GUARD_CHECK_ORDER) {
    const row = panel.querySelector?.(`[data-testid="topbar-guard-check-${key}"]`)
      || collectTopbarChild(panel, `topbar-guard-check-${key}`);
    if (!row) continue;
    const status = resolveGuardCheckStatus(health, key);
    row.setAttribute('data-status', status);
    const valEl = row.querySelector?.(`[data-guard-check-value="${key}"]`)
      || collectTopbarChild(row, null, `data-guard-check-value`, key);
    if (valEl) {
      valEl.textContent = t(GUARD_STATUS_KEYS[status]);
      valEl.className = `st-badge st-badge-${status === 'pass' ? 'emerald' : (status === 'warn' ? 'amber' : (status === 'fail' ? 'rose' : 'zinc'))}`;
    }
  }
  const guardSwitch = panel.__guardSwitch;
  if (guardSwitch) {
    const guardState = guardSwitch.__guardSwitchApi?.getState?.() || resolveGuardState(health);
    panel.setAttribute('data-guard-state', guardState);
    panel.setAttribute('data-guard-unknown', guardState === 'unknown' ? '1' : '0');
  }
  if (unknown) {
    panel.setAttribute('data-guard-unknown', '1');
    panel.title = t('common.v018_guard_status_unknown_never_on');
  } else {
    panel.removeAttribute?.('title');
  }
  return panel;
}

function findTopbarChildById(root, id) {
  if (!root) return null;
  const stack = [...(root.children || [])];
  while (stack.length > 0) {
    const cur = stack.shift();
    if (!cur) continue;
    if (cur.id === id || cur.getAttribute?.('id') === id) return cur;
    if (Array.isArray(cur.children)) stack.push(...cur.children);
  }
  return null;
}

function collectTopbarChild(root, testId = null, attrName = null, attrValue = null) {
  if (!root) return null;
  const stack = [...(root.children || [])];
  while (stack.length > 0) {
    const cur = stack.shift();
    if (!cur) continue;
    if (testId && cur.getAttribute?.('data-testid') === testId) return cur;
    if (attrName && cur.getAttribute?.(attrName) === attrValue) return cur;
    if (Array.isArray(cur.children)) stack.push(...cur.children);
  }
  return null;
}

export { safeMessage as describeGuardErrorMessage };
