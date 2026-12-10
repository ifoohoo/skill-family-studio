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
// 三态壳层与聚焦向导基础状态、防抖落盘、浮层收起与延迟回调钩子。

import {
  callV1ApiWithFallback,
  createDebouncedUiStateSaver,
} from '../tri-shell-state.mjs';
import { appActions, state } from './state-and-dom.mjs';
import { fetchV1WithCsrf } from './api-and-feedback.mjs';

export const triFocusHooks = {
  renderTriView: (...args) => appActions.renderTriView?.(...args),
  switchTriViewAndRender: (...args) => appActions.switchTriViewAndRender?.(...args),
  toggleDeveloperDetails: (...args) => appActions.toggleDeveloperDetails?.(...args),
  renderFocusView: (...args) => appActions.renderFocusView?.(...args),
  renderTriShellTopbar: (...args) => appActions.renderTriShellTopbar?.(...args),
  setSecurityTier: (...args) => appActions.setSecurityTier?.(...args),
  selectModuleFromTopbar: null,
  applyUiMode: null,
};

export function closeEnvPopover() {
  state.envPopoverOpen = false;
  document.body?.classList?.toggle?.('is-env-popover-open', false);
  const pop = document.getElementById('st-env-popover');
  const btn = document.getElementById('studioEnvPillBtn');
  const collapsedBtn = document.getElementById('sidebarCollapsedEnvBtn');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
  if (collapsedBtn) collapsedBtn.setAttribute('aria-expanded', 'false');
}

function normalizeMilestoneStatus(raw) {
  if (raw === 'running') return 'active';
  if (raw === 'completed') return 'passed';
  if (raw === 'reworking') return 'reworking';
  if (raw === 'failed') return 'failed';
  return raw || 'pending';
}

export function applyTheaterMilestoneEvent(d) {
  if (!d || typeof d !== 'object') return;
  if (Array.isArray(d.milestones)) {
    const tileKeys = ['draft', 'deterministic', 'review', 'ready'];
    const nextTheater = { ...state.focusTheater };
    tileKeys.forEach((key, idx) => {
      const m = d.milestones[idx];
      if (!m) return;
      nextTheater[key] = {
        status: normalizeMilestoneStatus(m.status),
        note: m.humanMessage || m.title || '',
        reworking: m.status === 'reworking',
      };
    });
    state.focusTheater = nextTheater;
  } else if (d.tiles && typeof d.tiles === 'object') {
    state.focusTheater = { ...state.focusTheater, ...d.tiles };
  } else if (d.tileId) {
    state.focusTheater = {
      ...state.focusTheater,
      [d.tileId]: {
        status: normalizeMilestoneStatus(d.status),
        note: d.humanMessage || d.note || d.message || '',
        reworking: Boolean(d.reworking) || d.status === 'reworking',
      },
    };
  }
  if (d.humanMessage || d.message || d.broadcast) {
    state.focusLiveBroadcast = d.humanMessage || d.message || d.broadcast;
  }
}

function ensureUiStateSaver() {
  if (!state._uiStateSaver) {
    state._uiStateSaver = createDebouncedUiStateSaver(payload => {
      if (!state.writable || appActions.isCleanReadOnlyConsumer()) return null;
      return callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/ui-state',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ ...payload, csrfToken: state.csrfToken || null }),
        },
        () => ({ ok: true, localOnly: true }),
      ).then(res => {
        if (res && !res.fromFallback && res.data?.ok !== false) {
          state._tabSync?.broadcast({
            type: 'ui-state-saved',
            repoId: state.repoId || null,
            activeScreen: payload?.activeScreen || null,
          });
        }
        return res;
      }).catch(() => null);
    }, 400);
  }
  return state._uiStateSaver;
}

export function scheduleUiStateSave() {
  if (!state.navState || appActions.isCleanReadOnlyConsumer()) return;
  ensureUiStateSaver().scheduleSave(state.navState);
}

export async function flushUiStateSave() {
  if (!state.navState) return;
  await ensureUiStateSaver().flushSave(state.navState);
}

export function getActiveWizardSlice() {
  const nav = state.navState;
  if (!nav?.wizardBySlice) return null;
  return nav.wizardBySlice[nav.activeWizardSliceId] || Object.values(nav.wizardBySlice)[0] || null;
}

export function closeModuleDropdown() {
  state.moduleDropdownOpen = false;
  const menu = document.getElementById('moduleDropdownMenu');
  if (menu) menu.hidden = true;
}

export function closeSecurityPopover() {
  state.securityPopoverOpen = false;
  const pop = document.getElementById('modelSecurityPopover');
  const btn = document.getElementById('modelSecurityBadge');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function syncTriPanelVisibility() {
  const triView = state.navState?.triView || 'wizard';
  document.querySelectorAll('[data-tri-panel]').forEach(p => {
    p.hidden = p.dataset.triPanel !== triView;
  });
}
