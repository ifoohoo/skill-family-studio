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
// 运行环境配置浮层、热更新补丁与空白技能项目创建。

import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { mountEnvironmentPopover } from '../focus-wizard-ui.mjs';
import { appActions, state } from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  copyTextToClipboard,
  ensureSilentCsrfToken,
  showStudioToast,
} from './api-and-feedback.mjs';
import { closeEnvPopover, triFocusHooks } from './tri-focus-state.mjs';
import { setSecurityTier } from './tri-focus-topbar.mjs';
import { renderFocusView } from './tri-focus-focus.mjs';

async function handleEnvPatch(patch) {
  try {
    const res = await apiJsonWithSilentCsrf('/api/studio/env', { patch });
    state.env = res;
    state.envState = res;
    state._envMutationSeq = (Number(state._envMutationSeq) || 0) + 1;
    state.appStatus = res.appInstallStatus || state.appStatus;
    state.writable = res.writable !== false;
    appActions.renderTopContextBars();
    if (patch?.uiMode === 'focus' || patch?.uiMode === 'architect') {
      triFocusHooks.applyUiMode?.(patch.uiMode);
    }
    const repoSuffix = state.repoId ? `&repo=${encodeURIComponent(state.repoId)}` : '';
    const fresh = await apiJson(`/api/studio/state?refresh=1${repoSuffix}`);
    state.decisions = fresh.decisions || {};
    state.annotations = fresh.annotations || [];
    state.lifecycleSummary = fresh.lifecycle || state.lifecycleSummary;
    if (typeof fresh.ownsLifecycleMatrix === 'boolean') {
      appActions.syncRepoLifecycleOwnership(state.repoId, fresh.ownsLifecycleMatrix);
    }
    if (fresh.lifecycleProgress) state.lifecycleProgress = fresh.lifecycleProgress;
    state.lifecycleData = null;
    appActions.syncLifecycleTabVisibility();
    await appActions.applyEcosystemUpdate(fresh.ecosystem);
    renderEnvPopover();
    if (state.uiMode === 'focus') renderFocusView();
    if (appActions.isCleanShellActive()) appActions.renderCleanRightProgressRail();
    showStudioToast('已热更新运行环境配置', { tone: 'emerald' });
  } catch (err) {
    showStudioToast(err?.message || '更新环境配置失败', { tone: 'warn' });
  }
}

async function handleCreateBlankSkill(title) {
  try {
    closeEnvPopover();
    const res = await apiJsonWithSilentCsrf('/api/studio/env', {
      patch: { createProjectTitle: title },
    });
    state.env = res;
    state.envState = res;
    state.appStatus = res.appInstallStatus || state.appStatus;
    state.writable = res.writable !== false;
    state.focusSkillTitle = title;
    state.focusDistilled = null;
    state.focusStep = 'chat';
    const fresh = await apiJson('/api/studio/state?refresh=1').catch(() => null);
    if (fresh) {
      await appActions.applyEcosystemUpdate(fresh.ecosystem);
    }
    triFocusHooks.applyUiMode?.('focus');
    showStudioToast(`已创建空白技能项目「${res.activeProjectName || title}」`, { tone: 'emerald' });
  } catch (err) {
    showStudioToast(err?.message || '新建空白技能失败', { tone: 'warn' });
  }
}

function renderEnvPopover() {
  const pop = document.getElementById('st-env-popover');
  if (!pop) return;
  const wasOpen = !pop.hidden;
  const prevScrollTop = wasOpen ? Number(pop.scrollTop || 0) : 0;
  const prevInitInp = wasOpen ? pop.querySelector('[data-testid="env-popover-cli-init-script-input"]') : null;
  const hadInitFocus = Boolean(prevInitInp && document.activeElement === prevInitInp);
  const prevInitVal = prevInitInp ? String(prevInitInp.value ?? '') : null;
  const prevSavedVal = String((state.env || state.envState)?.cliEnvInitScript || '');
  const hasUnsavedInitDraft = Boolean(wasOpen && prevInitInp && hadInitFocus && prevInitVal !== prevSavedVal);
  pop.hidden = !state.envPopoverOpen;
  if (!state.envPopoverOpen) return;
  const cur = state.repos.find(r => r.id === state.repoId) || null;
  const activeName = cur ? (cur.displayName || cur.name) : null;
  const envData = state.env || state.envState || null;
  const effectiveEnv = envData && activeName
    ? { ...envData, activeProjectName: activeName }
    : envData;
  mountEnvironmentPopover(pop, {
    doc: document,
    envState: effectiveEnv,
    appStatus: state.appStatus,
    writable: state.writable,
    securityTier: state.navState?.securityTier || 'public',
    modelBindings: state.navState?.modelBindings || {},
    onLoadHostModels: async (hostId, forceRefresh = false) => apiJson(
      `/api/studio/env/models?hostId=${encodeURIComponent(hostId || 'antigravity')}${forceRefresh ? '&refresh=1' : ''}`,
    ),
    onSaveModelBindings: async nextBindings => {
      try {
        const saved = await apiJsonWithSilentCsrf('/api/studio/ui-state', {
          ...(state.navState || {}),
          modelBindings: nextBindings,
        });
        state.navState = saved?.uiState || saved?.state || { ...(state.navState || {}), modelBindings: nextBindings };
        renderEnvPopover();
        showStudioToast('已保存分层模型绑定配置', { tone: 'emerald' });
      } catch (err) {
        showStudioToast(err?.message || '保存分层模型绑定失败', { tone: 'warn' });
      }
    },
    onSwitchSecurityTier: async tier => {
      await setSecurityTier(tier);
      renderEnvPopover();
      if (appActions.isCleanShellActive()) appActions.renderCleanShell();
    },
    onClose: closeEnvPopover,
    onSwitchEnv: handleEnvPatch,
    onCreateBlankSkill: handleCreateBlankSkill,
    onCopyText: copyTextToClipboard,
    isReadOnlyConsumer: appActions.isCleanReadOnlyConsumer(),
    onReplayOnboarding: () => { void appActions.startReplayOnboarding(); },
    onOpenSetupInstaller: () => {
      closeEnvPopover();
      const dlg = ensureCleanShellState(state).dialogue;
      dlg.readinessExpanded = true;
      if (state.cleanTab === 'dialogue') {
        appActions.renderCleanShell();
      } else {
        appActions.switchCleanTab('dialogue');
      }
    },
  });
  if (wasOpen && prevScrollTop > 0) {
    pop.scrollTop = prevScrollTop;
  }
  if (hasUnsavedInitDraft) {
    const nextInp = pop.querySelector('[data-testid="env-popover-cli-init-script-input"]');
    if (nextInp) {
      nextInp.value = prevInitVal;
      try { nextInp.focus({ preventScroll: true }); } catch {}
    }
  }
}

let envPopoverFetchSeq = 0;

export async function toggleEnvPopover() {
  if (appActions.isCleanReadOnlyConsumer?.()) return;
  state.envPopoverOpen = !state.envPopoverOpen;
  document.body?.classList?.toggle?.('is-env-popover-open', Boolean(state.envPopoverOpen));
  appActions.renderEnvPill();
  renderEnvPopover();
  if (state.envPopoverOpen) {
    const myPopSeq = ++envPopoverFetchSeq;
    const mutSeqAtStart = Number(state._envMutationSeq) || 0;
    try {
      const envPromise = apiJson('/api/studio/env', { cache: 'no-store' })
        .then(envRes => {
          if (envRes && myPopSeq === envPopoverFetchSeq && (Number(state._envMutationSeq) || 0) === mutSeqAtStart) {
            state.env = envRes;
            state.envState = envRes;
            if (state.envPopoverOpen) {
              appActions.renderEnvPill();
              renderEnvPopover();
            }
          }
          return envRes;
        })
        .catch(() => null);
      const appPromise = apiJson('/api/studio/app-status', { cache: 'no-store' })
        .then(appRes => {
          if (appRes && myPopSeq === envPopoverFetchSeq) {
            state.appStatus = appRes;
            if (state.envPopoverOpen) renderEnvPopover();
          }
          return appRes;
        })
        .catch(() => null);
      const csrfPromise = !state.csrfToken
        ? ensureSilentCsrfToken(true).catch(() => null)
        : Promise.resolve(null);
      await Promise.all([envPromise, appPromise, csrfPromise]);
    } catch {}
  }
}
