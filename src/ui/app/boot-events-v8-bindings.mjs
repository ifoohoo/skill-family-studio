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
// V8 外壳交互事件绑定（侧栏、页签键盘导航、扩展包抽屉、双轨发布与演示路由）

import { resolveServerMessage, t } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { createDefaultTaskFleetState } from '../overview-ui.mjs';
import { openTemplateWizardModal } from '../template-wizard-ui.mjs';
import {
  callV1ApiWithFallback,
  discardAssetIterationDraft,
  startAssetIterationDraft,
} from '../tri-shell-state.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';

export function bindV8ShellEvents() {
  const nav = state.navState;
  const v8 = appActions.ensureV8State();

  document.getElementById('sidebarCollapseBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    const nextCollapsed = !state.navState.sidebarCollapsed;
    state.navState.sidebarCollapsed = nextCollapsed;
    const vwNow = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1440;
    if (vwNow <= 1023) state._narrowSidebarManualOpen = !nextCollapsed;
    else state._narrowSidebarManualOpen = false;
    appActions.setSidebarPref(nextCollapsed ? 'collapsed' : 'expanded');
    appActions.renderV8Sidebar();
    appActions.scheduleUiStateSave();
  });

  document.getElementById('railProjectsBtn')?.addEventListener('click', ev => {
    ev.stopPropagation();
    const popEl = document.getElementById('st-repo-popover');
    const trigEl = document.getElementById('st-repo-trigger');
    if (!popEl || !trigEl) return;
    const willOpen = Boolean(popEl.hidden);
    popEl.hidden = !willOpen;
    trigEl.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      appActions.renderRepoPopover();
      const rs = document.getElementById('st-repo-search');
      rs?.focus();
      rs?.select?.();
    }
  });

  document.getElementById('newAssistantBtn')?.addEventListener('click', () => {
    if (!state.navState || !state.writable || appActions.isCleanReadOnlyConsumer?.()) return;
    if (appActions.isCleanShellActive()) {
      openTemplateWizardModal({
        writable: state.writable,
        doc: document,
        apiJson,
        onCreated: async created => {
          if (created?.guardHealth) state.guardHealth = created.guardHealth;
          const cleanActive = appActions.isCleanShellActive();
          if (cleanActive) state.cleanTab = 'dialogue';
          if (created?.ecosystem) {
            await appActions.applyEcosystemUpdate(created.ecosystem, created.addedRepoId);
          }
          showStudioToast(t('shell.approved_template_wizard_created_and_mounted_project_created_project_projectname_created_project_projectid', { project_name: created?.project?.projectName || created?.project?.projectId || '' }), { tone: 'emerald' });
          if (created?.addedRepoId) {
            if (state.repoId !== created.addedRepoId) {
              await appActions.selectCleanRepo(created.addedRepoId, { preferredTab: 'dialogue' });
            } else if (cleanActive) {
              appActions.syncCleanModuleTabs?.();
            }
          }
        },
      });
      return;
    }
    state.navState.activeScreen = 'launcher';
    state.navState.activeScenario = 'launcher';
    appActions.switchTriViewAndRender('wizard');
  });

  document.getElementById('sidebarImportDirBtn')?.addEventListener('click', () => {
    appActions.openAddRepoModal({ allowUnconfigured: true });
  });

  const exitCopyBtnEl = document.getElementById('workspaceCopyExitBtn');
  exitCopyBtnEl?.addEventListener('click', () => {
    const targetRepo = state.repos.find(r => r.id === state.repoId);
    const label = targetRepo?.displayName || targetRepo?.name || state.repoId || t('shell.current_dir');
    appActions.requestUnregisterRepo(state.repoId, label, { allowEmpty: true });
  });

  const activateCleanTabBtn = btn => {
    if (!btn?.dataset?.cleanTab) return;
    const subAttr = btn.dataset.stage2Sub || '';
    if (btn.dataset.cleanTab === 'requirements' && subAttr) {
      ensureCleanShellState(state).requirements.subView = subAttr;
    }
    appActions.switchCleanTab(btn.dataset.cleanTab);
  };
  const bindTabBarNavigation = barEl => {
    if (!barEl) return;
    barEl.querySelectorAll('[data-clean-tab]').forEach(btn => {
      btn.addEventListener('click', () => activateCleanTabBtn(btn));
    });
    barEl.addEventListener('keydown', ev => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
      const visibleTabs = [...barEl.querySelectorAll('[data-clean-tab]')].filter(
        b => !b.hidden && b.offsetParent !== null,
      );
      if (visibleTabs.length === 0) return;
      const curIdx = visibleTabs.indexOf(document.activeElement);
      if (curIdx < 0) return;
      ev.preventDefault();
      let nextIdx = curIdx;
      if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % visibleTabs.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + visibleTabs.length) % visibleTabs.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = visibleTabs.length - 1;
      const targetBtn = visibleTabs[nextIdx];
      targetBtn?.focus();
      activateCleanTabBtn(targetBtn);
    });
  };
  bindTabBarNavigation(document.getElementById('studioModuleTabBar'));

  document.getElementById('backToLauncherBtn')?.addEventListener('click', () => {
    if (
      !state.navState
      || state.navState.entryRole === 'colleague'
      || state.navState.consumerLockMode === 'locked_consumer'
    ) {
      return;
    }
    state.navState.previewRole = 'author';
    if (appActions.isCleanShellActive()) {
      const curRole = state.repos.find(r => r.id === state.repoId)?.repoRole || 'standalone';
      const fallback = (state.repos.length === 0 || state.snap?.configStatus === 'unconfigured')
        ? 'dialogue'
        : ((curRole === 'portfolio' || curRole === 'subproject') ? 'requirements' : 'graph');
      appActions.switchCleanTab(fallback);
      return;
    }
    state.navState.activeScreen = 'launcher';
    state.navState.activeScenario = 'launcher';
    appActions.switchTriViewAndRender('wizard');
  });

  document.getElementById('uiPacksQuickBtn')?.addEventListener('click', () => {
    if (appActions.isCleanReadOnlyConsumer?.()) return;
    v8.uiPacksDrawerOpen = true;
    void appActions.fetchUiPacksState().then(() => appActions.renderUiPacksDrawer());
    appActions.renderUiPacksDrawer();
  });

  document.getElementById('uiPacksDrawerBackdrop')?.addEventListener('click', ev => {
    if (ev.target === ev.currentTarget) {
      v8.uiPacksDrawerOpen = false;
      if (appActions.isCleanShellActive()) {
        appActions.renderUiPacksDrawer();
        appActions.renderCleanRightProgressRail();
      } else {
        appActions.renderUiPacksDrawer();
      }
    }
  });

  document.getElementById('startNextIterationBtn')?.addEventListener('click', async () => {
    const asset = appActions.getActiveAsset();
    if (!asset) return;
    const m = /^v(\d+)\.(\d+)$/i.exec(asset.publishedVersion || 'v2.1');
    const nextVer = m ? `v${m[1]}.${Number(m[2]) + 1}` : 'v2.2';
    try {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/releases/start-draft',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            sliceId: asset.assetId,
            assetId: asset.assetId,
            baseVersionLabel: asset.publishedVersion,
            nextVersionLabel: nextVer,
            csrfToken: state.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
    } catch (err) {
      if (err?.code !== 'NO_VERIFIED_RELEASE') throw err;
    }
    startAssetIterationDraft(v8.dualTrackAssets, asset.assetId);
    appActions.renderTriView();
  });

  document.getElementById('trackTabPublishedBtn')?.addEventListener('click', () => {
    const asset = appActions.getActiveAsset();
    if (asset) asset.activeTrack = 'published';
    appActions.renderTriView();
  });

  document.getElementById('trackTabDraftBtn')?.addEventListener('click', () => {
    const asset = appActions.getActiveAsset();
    if (asset && asset.hasDraft) asset.activeTrack = 'draft';
    appActions.renderTriView();
  });

  document.getElementById('discardIterationDraftBtn')?.addEventListener('click', async () => {
    const asset = appActions.getActiveAsset();
    if (!asset) return;
    await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/releases/discard-draft',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ sliceId: asset.assetId, csrfToken: state.csrfToken || null }),
      },
      () => ({ ok: true, discarded: false }),
    ).catch(() => null);
    discardAssetIterationDraft(v8.dualTrackAssets, asset.assetId);
    appActions.renderTriView();
  });

  document.getElementById('runRedlineGateBtn')?.addEventListener('click', async () => {
    const asset = appActions.getActiveAsset();
    const sliceId = asset?.assetId || appActions.getScenarioKey() || 'primary-slice';
    const btn = document.getElementById('runRedlineGateBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = t('shell.verify_running');
    }
    try {
      const evalRes = await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/releases/evaluate-draft',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            sliceId,
            ensureDraft: Boolean(asset?.hasDraft),
            baseVersionLabel: asset?.publishedVersion || null,
            nextVersionLabel: asset?.draftVersion || null,
            csrfToken: state.csrfToken || null,
          }),
        },
        null,
      );
      if (evalRes?.data?.ok === true && evalRes?.data?.evalPassed === true) {
        if (asset) {
          asset.evalPassed = true;
          asset.evaluatedCaseCount = evalRes.data.evaluatedCaseCount ?? 0;
          asset.evalReceiptDigest = evalRes.data.evalReceiptDigest || null;
        }
        if (state.navState?.wizardBySlice?.[sliceId]) {
          state.navState.wizardBySlice[sliceId].evalPassed = true;
          state.navState.wizardBySlice[sliceId].blindTested = true;
        }
        v8.publishPopoverOpen = true;
        showStudioToast(t('shell.server_regression_verify_approved_unlocked_release_confirm_button'), { tone: 'emerald' });
      } else {
        if (asset) asset.evalPassed = false;
        showStudioToast(t('shell.server_verify_failed_forbid_unlock_release_confirm_button'), { tone: 'warn' });
      }
    } catch (err) {
      if (asset) asset.evalPassed = false;
      const verifyMessage = resolveServerMessage(err, 'shell.boot_verify_failed_fallback');
      showStudioToast(t('shell.boot_verify_failed_detail', { message: verifyMessage }), { tone: 'warn' });
    } finally {
      if (btn) btn.disabled = false;
      appActions.renderTriView();
    }
  });

  document.getElementById('publishGateTriggerBtn')?.addEventListener('click', () => {
    v8.publishPopoverOpen = !v8.publishPopoverOpen;
    appActions.renderProjectContextChrome();
  });

  document.getElementById('rightCanvasToggleBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.rightCanvasOpen = state.navState.rightCanvasOpen === false;
    appActions.renderTriView();
  });

  document.getElementById('rolePreviewToggle')?.addEventListener('click', () => {
    if (!state.navState) return;
    const nextColleague = state.navState.entryRole !== 'colleague' && state.navState.previewRole !== 'colleague';
    state.navState.previewRole = nextColleague ? 'colleague' : 'author';
    if (appActions.isCleanShellActive()) {
      if (nextColleague) {
        state.cleanTab = 'release';
        appActions.syncCleanModuleTabs();
        appActions.renderTriView();
      } else {
        const curRole = state.repos.find(r => r.id === state.repoId)?.repoRole || 'standalone';
        const fallback = (state.repos.length === 0 || state.snap?.configStatus === 'unconfigured')
          ? 'dialogue'
          : ((curRole === 'portfolio' || curRole === 'subproject') ? 'requirements' : 'graph');
        appActions.switchCleanTab(fallback);
      }
      return;
    }
    if (nextColleague) appActions.switchTriViewAndRender('run');
    else appActions.renderTriView();
  });

  document.getElementById('densityGuidedBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.densityMode = 'guided';
    state.navState.densityLockedByUser = 'guided';
    appActions.renderTriView();
  });

  document.getElementById('densityWorkbenchBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.densityMode = 'workbench';
    state.navState.densityLockedByUser = 'workbench';
    appActions.renderTriView();
  });

  // 演示浮窗快捷路由
  document.getElementById('protoScenarioLauncherBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.activeScreen = 'launcher';
    state.navState.activeScenario = 'launcher';
    appActions.switchTriViewAndRender('wizard');
  });
  document.getElementById('protoScenarioCodeBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'code_review';
    appActions.switchTriViewAndRender('wizard');
  });
  document.getElementById('protoScenarioItsmBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    v8.selectedAssetId = 'itsm';
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'itsm';
    appActions.switchTriViewAndRender('wizard');
  });
  document.getElementById('protoScenarioStudioBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.activeScreen = 'overview';
    state.navState.activeScenario = 'studio';
    if (state._overviewExtra) state._overviewExtra.taskFleet = createDefaultTaskFleetState('studio_active');
    appActions.switchTriViewAndRender('overview');
  });
  document.getElementById('protoScenarioGuidedBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.entryRole = 'colleague';
    state.navState.previewRole = 'colleague';
    appActions.switchTriViewAndRender('run');
  });
  document.getElementById('protoEmbedToggleBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.isEmbed = !state.navState.isEmbed;
    appActions.renderTriView();
  });
  document.getElementById('acpStreamDemoBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    if (state.navState.activeScreen !== 'project') {
      state.navState.activeScreen = 'project';
      state.navState.activeScenario = 'code_review';
      appActions.switchTriViewAndRender('wizard');
    }
    void appActions.runStreamingDemo();
  });
  document.getElementById('authorOpenReturnedSampleBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.entryRole = 'author';
    state.navState.previewRole = 'author';
    v8.selectedAssetId = 'itsm';
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'itsm';
    appActions.switchTriViewAndRender('wizard');
  });
  void nav;
}
