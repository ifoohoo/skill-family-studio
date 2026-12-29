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
// 全局 DOM 按钮、弹窗失焦收起与快捷键（⌘K/⌘\\/⌘,/Esc）绑定

import { t } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { openTemplateWizardModal } from '../template-wizard-ui.mjs';
import {
  closeGlobalTooltip,
  isTooltipOpen,
} from '../tooltips.mjs';
import {
  appActions,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  closeRepoPopover,
  showStudioToast,
} from './api-and-feedback.mjs';
import { syncModuleTabBarFades } from './onboarding-shell-tabs.mjs';

export function bindStudioBootDomEvents() {
  const toggleTheme = () => {
    const nxt = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = nxt;
    localStorage.setItem('st-theme', nxt);
    const frame = document.querySelector('.st-archify-frame');
    if (frame?.src && frame.isConnected !== false) {
      try {
        const u = new URL(frame.src, location.href);
        u.searchParams.set('theme', nxt);
        const nextSrc = u.toString();
        if (frame.getAttribute?.('data-archify-src') !== nextSrc && frame.src !== nextSrc) {
          frame.setAttribute?.('data-archify-src', nextSrc);
          frame.src = nextSrc;
        }
      } catch {}
    }
    appActions.syncTopbarOverflowMenu?.();
  };
  document.getElementById('st-theme-btn')?.addEventListener('click', toggleTheme);
  document.getElementById('st-menu-theme-btn')?.addEventListener('click', () => {
    toggleTheme();
    appActions.closeTopbarOverflowMenu?.();
  });
  document.getElementById('st-progress-capsule')?.addEventListener('click', appActions.openExportDrawer);
  document.getElementById('st-exec-drawer-toggle')?.addEventListener('click', () => {
    if (state.execDrawerOpen) {
      state.execDrawerOpen = false;
      appActions.renderExecDrawer();
    } else {
      appActions.openExecDrawer({ actionId: state.execActionId || 'artifact_validate' });
    }
  });

  const exportBackdrop = document.getElementById('st-export-backdrop');
  document.getElementById('st-export-close')?.addEventListener('click', () => { if (exportBackdrop) exportBackdrop.hidden = true; });
  exportBackdrop?.addEventListener('click', ev => { if (ev.target === exportBackdrop) exportBackdrop.hidden = true; });

  const copyMdBtn = document.getElementById('st-copy-md-btn');
  copyMdBtn?.addEventListener('click', async () => {
    const orig = t('shell.copy_markdown_acceptance');
    try {
      await navigator.clipboard?.writeText(document.getElementById('st-export-preview')?.textContent || '');
      copyMdBtn.textContent = t('shell.copied');
      setTimeout(() => { copyMdBtn.textContent = orig; }, 1500);
    } catch {
      copyMdBtn.textContent = t('shell.copy_restricted_download_below');
      setTimeout(() => { copyMdBtn.textContent = orig; }, 2000);
    }
  });

  const trig = document.getElementById('st-repo-trigger');
  const pop = document.getElementById('st-repo-popover');
  trig?.addEventListener('click', ev => {
    ev.stopPropagation();
    if (!pop) return;
    const nextOpen = pop.hidden;
    appActions.closeTopbarHealthPopover?.();
    appActions.closeTopbarOverflowMenu?.();
    pop.hidden = !nextOpen;
    trig.setAttribute('aria-expanded', String(nextOpen));
    if (nextOpen) { appActions.renderRepoPopover(); document.getElementById('st-repo-search')?.focus(); }
  });
  document.getElementById('st-repo-search')?.addEventListener('input', appActions.renderRepoPopover);

  document.getElementById('st-topbar-health-btn')?.addEventListener('click', ev => {
    ev.stopPropagation();
    const nextOpen = !state.healthPopoverOpen;
    closeRepoPopover();
    appActions.closeEnvPopover?.();
    appActions.closeSecurityPopover?.();
    appActions.closeModuleDropdown?.();
    appActions.closeTopbarOverflowMenu?.();
    state.healthPopoverOpen = nextOpen;
    appActions.renderTopbarHealthLight?.();
  });

  document.getElementById('st-topbar-overflow-btn')?.addEventListener('click', ev => {
    ev.stopPropagation();
    const nextOpen = !state.overflowMenuOpen;
    closeRepoPopover();
    appActions.closeEnvPopover?.();
    appActions.closeSecurityPopover?.();
    appActions.closeModuleDropdown?.();
    appActions.closeTopbarHealthPopover?.();
    state.overflowMenuOpen = nextOpen;
    appActions.syncTopbarOverflowMenu?.();
  });

  document.getElementById('st-menu-onboarding-btn')?.addEventListener('click', () => {
    appActions.closeTopbarOverflowMenu?.();
    appActions.startReplayOnboarding?.();
  });

  const toggleManualGuide = () => {
    closeRepoPopover();
    appActions.closeEnvPopover?.();
    appActions.closeSecurityPopover?.();
    appActions.closeModuleDropdown?.();
    appActions.closeTopbarHealthPopover?.();
    appActions.closeTopbarOverflowMenu?.();
    if (appActions.isCleanShellActive()) {
      if (state.cleanTab === 'guide') {
        const backTab = appActions.isCleanReadOnlyConsumer()
          ? 'release'
          : (state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue');
        appActions.switchCleanTab(backTab);
      } else {
        appActions.switchCleanTab('guide');
      }
      return;
    }
    if (state.tab === 'guide') {
      appActions.switchTab(state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
    } else {
      appActions.switchTab('guide');
    }
  };
  document.getElementById('st-menu-guide-btn')?.addEventListener('click', toggleManualGuide);

  document.getElementById('st-menu-export-report-btn')?.addEventListener('click', () => {
    appActions.closeTopbarOverflowMenu?.();
    appActions.openExportDrawer?.();
  });
  document.getElementById('st-menu-repo-meta-btn')?.addEventListener('click', () => {
    appActions.closeTopbarOverflowMenu?.();
    const cur = state.repos.find(r => r.id === state.repoId);
    if (cur) appActions.openRepoMetaModal?.(cur);
  });
  document.getElementById('st-menu-devmode-btn')?.addEventListener('click', () => {
    appActions.closeTopbarOverflowMenu?.();
    appActions.toggleUiMode?.();
  });

  const moduleTabBarEl = document.getElementById('studioModuleTabBar');
  if (moduleTabBarEl) {
    const syncFades = () => syncModuleTabBarFades(moduleTabBarEl);
    moduleTabBarEl.addEventListener('scroll', syncFades, { passive: true });
    window.addEventListener('resize', syncFades, { passive: true });
    if (typeof ResizeObserver === 'function') {
      try {
        const tabBarResizeObserver = new ResizeObserver(syncFades);
        tabBarResizeObserver.observe(moduleTabBarEl);
      } catch {}
    }
    syncFades();
  }
  if (typeof window !== 'undefined' && !window.__studioSidebarResizeBound) {
    window.__studioSidebarResizeBound = true;
    let lastNarrow1023 = Number(window.innerWidth) > 0 && Number(window.innerWidth) <= 1023;
    window.addEventListener('resize', () => {
      const curNarrow1023 = Number(window.innerWidth) > 0 && Number(window.innerWidth) <= 1023;
      const crossed1023 = curNarrow1023 !== lastNarrow1023;
      lastNarrow1023 = curNarrow1023;
      if (appActions.getSidebarPref?.() === 'auto' && state.navState) {
        const prev = Boolean(state.navState.sidebarCollapsed);
        appActions.syncAutoSidebarState?.({ showFirstCollapseToast: false });
        if (crossed1023 || Boolean(state.navState.sidebarCollapsed) !== prev) {
          appActions.renderV8Sidebar?.();
        }
      }
    }, { passive: true });
  }
  document.getElementById('st-wizard-repo-btn')?.addEventListener('click', () => {
    if (!state.writable || appActions.isCleanReadOnlyConsumer?.()) return;
    closeRepoPopover();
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
          if (cleanActive) {
            if (state.repoId !== created.addedRepoId) {
              await appActions.selectCleanRepo(created.addedRepoId, { preferredTab: 'dialogue' });
            } else {
              appActions.syncCleanModuleTabs?.();
            }
          } else {
            appActions.switchTab('graph');
          }
        }
      },
    });
  });
  document.getElementById('st-add-repo-btn')?.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
  document.getElementById('st-edit-repo-meta-btn')?.addEventListener('click', () => {
    const cur = state.repos.find(r => r.id === state.repoId);
    if (cur) appActions.openRepoMetaModal(cur);
  });
  document.querySelectorAll('.st-tab-btn').forEach(b => {
    if (b.id === 'st-manual-btn') return;
    b.addEventListener('click', () => appActions.switchTab(b.dataset.tab));
  });
  document.getElementById('st-manual-btn')?.addEventListener('click', toggleManualGuide);
  document.getElementById('devModeReturnBtn')?.addEventListener('click', () => {
    appActions.applyShellMode('clean');
  });

  // v1.0.0 固定三态导航与安全徽标绑定
  document.getElementById('st-nav-run-btn')?.addEventListener('click', () => appActions.switchTriViewAndRender('run'));
  document.getElementById('st-nav-wizard-btn')?.addEventListener('click', () => appActions.switchTriViewAndRender('wizard'));
  document.getElementById('st-nav-overview-btn')?.addEventListener('click', () => appActions.switchTriViewAndRender('overview'));
  document.getElementById('overviewDevDetailsToggle')?.addEventListener('click', () => { void appActions.toggleDeveloperDetails(); });
  document.getElementById('cascadeGoOverviewBtn')?.addEventListener('click', () => appActions.switchTriViewAndRender('overview'));
  document.getElementById('modelSecurityBadge')?.addEventListener('click', ev => {
    ev.stopPropagation();
    state.securityPopoverOpen = !state.securityPopoverOpen;
    appActions.renderTriShellTopbar();
  });
  document.getElementById('modelConfigDropzone')?.addEventListener('click', () => {
    void appActions.setSecurityTier('intranet');
    showStudioToast(t('shell.imported_intranet_model_preset_config_switch_company_intranet_private_model_data_stays_intranet'), { tone: 'emerald' });
  });

  const envPillBtn = document.getElementById('studioEnvPillBtn');
  const collapsedEnvBtn = document.getElementById('sidebarCollapsedEnvBtn');
  const envPop = document.getElementById('st-env-popover');
  envPillBtn?.addEventListener('click', ev => {
    ev.stopPropagation();
    appActions.toggleEnvPopover();
  });
  collapsedEnvBtn?.addEventListener('click', ev => {
    ev.stopPropagation();
    appActions.toggleEnvPopover();
  });
  const repoLockBadgeEl = document.getElementById('st-repo-lock-badge');
  if (repoLockBadgeEl && !repoLockBadgeEl.__initTraceBound) {
    repoLockBadgeEl.__initTraceBound = true;
    const onActivateInitTrace = () => {
      if (state.writable && state.snap?.configStatus === 'unconfigured' && !appActions.isCleanReadOnlyConsumer()) {
        appActions.triggerInitTraceConfigGuide();
      }
    };
    repoLockBadgeEl.addEventListener('click', onActivateInitTrace);
    repoLockBadgeEl.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        onActivateInitTrace();
      }
    });
  }
  const repoRoleBadgeEl = document.getElementById('st-repo-role-badge');
  if (repoRoleBadgeEl && !repoRoleBadgeEl.__profileSwitchBound) {
    repoRoleBadgeEl.__profileSwitchBound = true;
    const onActivateProfileSwitch = () => {
      if (
        appActions.isCleanShellActive()
        && state.snap?.configStatus !== 'unconfigured'
        && state.writable
        && !appActions.isCleanReadOnlyConsumer()
      ) {
        const cs = ensureCleanShellState(state);
        const alreadyOpen = cs.dialogue.activeToolDrawer === 'profiles' && (state.cleanTab === 'dialogue' || Boolean(state.returnCleanTab));
        if (alreadyOpen) {
          cs.dialogue.activeToolDrawer = null;
          const retTab = state.returnCleanTab || state.returnTabBeforeProfileDrawer;
          const retSubView = state.returnSubView;
          state.returnCleanTab = null;
          state.returnSubView = null;
          state.returnTabBeforeProfileDrawer = null;
          if (retTab && retTab !== 'dialogue' && retTab !== 'guide') {
            if (retTab === 'requirements' && retSubView && cs.requirements) cs.requirements.subView = retSubView;
            appActions.switchCleanTab(retTab);
          } else {
            appActions.renderCleanShell();
          }
          appActions.updateTopbarSummary?.();
          appActions.syncFirstRunOnboardingBar?.();
          return;
        }
        const sourceTab = state.cleanTab && state.cleanTab !== 'guide' ? state.cleanTab : 'dialogue';
        state.returnCleanTab = sourceTab;
        state.returnSubView = sourceTab === 'requirements' ? (cs.requirements?.subView || 'ledger') : null;
        state.returnTabBeforeProfileDrawer = sourceTab;
        cs.dialogue.activeToolDrawer = 'profiles';
        cs.dialogue.previewCollapsed = true;
        state.wbProfilesData = null;
        state.wbProfileComposed = null;
        state.wbProfileKind = null;
        state.wbProfileCustomPaths = null;
        state.wbProfileCustomSpecs = null;
        state._profilesLoadError = null;
        appActions.switchCleanTab('dialogue');
        appActions.updateTopbarSummary?.();
        appActions.syncFirstRunOnboardingBar?.();
      }
    };
    repoRoleBadgeEl.addEventListener('click', onActivateProfileSwitch);
    repoRoleBadgeEl.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        onActivateProfileSwitch();
      }
    });
  }
  document.getElementById('studioModeToggleBtn')?.addEventListener('click', appActions.toggleUiMode);
  window.addEventListener('studio:toggle-ui-mode', () => {
    if (appActions.isCleanReadOnlyConsumer?.()) return;
    appActions.toggleUiMode();
  });
  window.addEventListener('studio:open-env-drawer', () => {
    if (appActions.isCleanReadOnlyConsumer?.()) return;
    if (!state.envPopoverOpen) appActions.toggleEnvPopover();
  });
  if (!window.__studioOpenAnchorSessionBound) {
    window.__studioOpenAnchorSessionBound = true;
    window.addEventListener('studio:open-anchor-session', ev => {
      appActions.closeEnvPopover();
      const detail = ev?.detail && typeof ev.detail === 'object' ? ev.detail : {};
      void appActions.openAnchorCollaborationSession(detail);
    });
  }

  // 点击空白处收起浮层；Escape 按优先级依次关闭浮层/全屏模式
  document.addEventListener('pointerdown', ev => {
    const railProjBtn = document.getElementById('railProjectsBtn');
    if (pop && trig && !pop.hidden && !pop.contains(ev.target) && !trig.contains(ev.target) && (!railProjBtn || !railProjBtn.contains(ev.target))) {
      closeRepoPopover();
    }
    const healthPop = document.getElementById('st-topbar-health-popover');
    const healthBtn = document.getElementById('st-topbar-health-btn');
    if (state.healthPopoverOpen && healthPop && !healthPop.contains(ev.target) && (!healthBtn || !healthBtn.contains(ev.target))) {
      appActions.closeTopbarHealthPopover?.();
    }
    const overflowMenu = document.getElementById('st-topbar-overflow-menu');
    const overflowBtn = document.getElementById('st-topbar-overflow-btn');
    if (state.overflowMenuOpen && overflowMenu && !overflowMenu.contains(ev.target) && (!overflowBtn || !overflowBtn.contains(ev.target))) {
      appActions.closeTopbarOverflowMenu?.();
    }
    if (
      state.envPopoverOpen
      && envPop
      && !envPop.contains(ev.target)
      && (!envPillBtn || !envPillBtn.contains(ev.target))
      && (!collapsedEnvBtn || !collapsedEnvBtn.contains(ev.target))
    ) {
      appActions.closeEnvPopover();
    }
    const secPop = document.getElementById('modelSecurityPopover');
    const secBtn = document.getElementById('modelSecurityBadge');
    if (state.securityPopoverOpen && secPop && !secPop.contains(ev.target) && secBtn && !secBtn.contains(ev.target)) {
      appActions.closeSecurityPopover();
    }
    const modMenu = document.getElementById('moduleDropdownMenu');
    const modWrap = document.getElementById('st-module-switcher');
    if (state.moduleDropdownOpen && modMenu && modWrap && !modWrap.contains(ev.target)) {
      appActions.closeModuleDropdown();
    }
  });
  document.addEventListener('keydown', ev => {
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key === '\\') {
      ev.preventDefault();
      if (state.navState) {
        const nextCollapsed = !state.navState.sidebarCollapsed;
        state.navState.sidebarCollapsed = nextCollapsed;
        const vwNow = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1440;
        if (vwNow <= 1023) state._narrowSidebarManualOpen = !nextCollapsed;
        else state._narrowSidebarManualOpen = false;
        appActions.setSidebarPref(nextCollapsed ? 'collapsed' : 'expanded');
        appActions.renderV8Sidebar();
        appActions.scheduleUiStateSave();
      }
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key === ',') {
      ev.preventDefault();
      if (appActions.isCleanReadOnlyConsumer?.()) return;
      appActions.toggleEnvPopover();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'e') {
      ev.preventDefault();
      if (appActions.isCleanReadOnlyConsumer?.()) return;
      appActions.toggleUiMode();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'k') {
      ev.preventDefault();
      if (!pop.hidden) {
        const rs = document.getElementById('st-repo-search');
        rs?.focus();
        rs?.select?.();
        return;
      }
      if (state.tab === 'review') {
        const targetSearch = state.reviewMode === 'alignment'
          ? (document.getElementById('st-align-search') || document.getElementById('st-review-search'))
          : (document.getElementById('st-review-search') || document.getElementById('st-align-search'));
        if (targetSearch) {
          targetSearch.focus();
          targetSearch.select?.();
          return;
        }
      } else if (state.tab === 'lifecycle') {
        const lcSearch = document.getElementById('st-lc-rollout-search') || document.getElementById('st-lc-cap-search');
        if (lcSearch) {
          lcSearch.focus();
          lcSearch.select?.();
          return;
        }
      } else if (state.tab === 'runtime') {
        const rtSearch = document.getElementById('st-plan-search')
          || document.querySelector('#st-panel-runtime .st-md-master input[type="search"], #st-panel-runtime input[type="search"]');
        if (rtSearch) {
          rtSearch.focus();
          rtSearch.select?.();
          return;
        }
      }
      pop.hidden = false;
      trig.setAttribute('aria-expanded', 'true');
      appActions.renderRepoPopover();
      const rs = document.getElementById('st-repo-search');
      rs?.focus();
      rs?.select?.();
      return;
    }
    if (ev.key !== 'Escape') return;
    const mobileChatBackdrop = document.getElementById('mobileChatDrawerBackdrop');
    if (mobileChatBackdrop && !mobileChatBackdrop.hidden) {
      appActions.closeMobileChatDrawer?.();
      return;
    }
    const guideLightbox = document.getElementById('st-guide-shot-lightbox');
    if (guideLightbox) { guideLightbox.remove(); return; }
    if (isTooltipOpen(document)) { closeGlobalTooltip(document); return; }
    if (state.overflowMenuOpen) { appActions.closeTopbarOverflowMenu?.(); return; }
    if (state.healthPopoverOpen) { appActions.closeTopbarHealthPopover?.(); return; }
    if (state.envPopoverOpen) { appActions.closeEnvPopover(); return; }
    if (state.securityPopoverOpen) { appActions.closeSecurityPopover(); return; }
    if (state.moduleDropdownOpen) { appActions.closeModuleDropdown(); return; }
    if (state.focusAdvancedMenuOpen) { state.focusAdvancedMenuOpen = false; appActions.renderFocusView(); return; }
    if (state.v8?.uiPacksDrawerOpen) {
      state.v8.uiPacksDrawerOpen = false;
      appActions.renderUiPacksDrawer();
      if (appActions.isCleanShellActive()) appActions.renderCleanCollabRail?.();
      return;
    }
    if (state.execDrawerOpen) {
      state.execDrawerOpen = false;
      appActions.renderExecDrawer();
      void appActions.silentRefreshRepoAndState({ refresh: true });
      return;
    }
    const docPreviewModal = document.getElementById('st-doc-preview-modal');
    if (docPreviewModal) { docPreviewModal.remove(); return; }
    const wizModal = document.getElementById('st-wizard-modal');
    if (wizModal) { wizModal.remove(); return; }
    const repoModal = document.getElementById('st-repo-modal');
    if (repoModal) { repoModal.remove(); return; }
    const rtModal = document.getElementById('st-rt-reg-modal');
    if (rtModal) { rtModal.remove(); return; }
    if (appActions.isCleanShellActive() && state.cleanTab === 'dialogue') {
      const dlg = ensureCleanShellState(state).dialogue;
      if (dlg.redactionModal) {
        dlg.redactionModal = null;
        appActions.renderCleanShell();
        return;
      }
      if (dlg.thresholdModal) {
        dlg.thresholdModal = null;
        appActions.renderCleanShell();
        return;
      }
      if (dlg.activeToolDrawer) {
        dlg.activeToolDrawer = null;
        appActions.renderCleanShell();
        return;
      }
    }
    if (state._dailyExtra?.activeModal && state._dailyExtra.activeModal !== 'none') {
      state._dailyExtra.activeModal = 'none';
      if (appActions.isCleanShellActive()) appActions.renderCleanShell();
      else appActions.renderDailyRunView({ forceShowActive: true });
      return;
    }
    if (state._overviewExtra?.customizeModalOpen) {
      state._overviewExtra.customizeModalOpen = false;
      appActions.renderTriView();
      return;
    }
    if (state._v1SheetModalState?.open && state._v1SheetModalState.open !== 'none') {
      state._v1SheetModalState.open = 'none';
      appActions.renderFocusView();
      return;
    }
    if (state.navState?.wizardBySlice) {
      const activeSlice = state.navState.wizardBySlice[state.navState.activeWizardSliceId]
        || Object.values(state.navState.wizardBySlice).find(s => Array.isArray(s?.pendingConflictPrompts) && s.pendingConflictPrompts.length > 0);
      if (Array.isArray(activeSlice?.pendingConflictPrompts) && activeSlice.pendingConflictPrompts.length > 0) {
        activeSlice.pendingConflictPrompts.shift();
        appActions.renderFocusView();
        return;
      }
    }
    if (exportBackdrop && !exportBackdrop.hidden) { exportBackdrop.hidden = true; return; }
    if (pop && !pop.hidden) { closeRepoPopover(); return; }
    if (state.fullscreenGraph) {
      state.fullscreenGraph = false;
      const split = document.querySelector('#st-panel-graph .st-graph-split');
      split?.classList.remove('is-fullscreen');
      if (state.tab === 'graph') appActions.renderGraphPanel();
      return;
    }
    if (appActions.isCleanShellActive() && state.cleanTab === 'dialogue') {
      const dlg = ensureCleanShellState(state).dialogue;
      const curRepoKey = state.repoId || 'default';
      const previewPane = document.querySelector('[data-testid="dialogue-preview-pane"]');
      if (previewPane && !dlg.previewCollapsed && dlg.selectedPathByRepo?.[curRepoKey]) {
        delete dlg.selectedPathByRepo[curRepoKey];
        dlg.selectedFile = null;
        dlg.previewDismissedByRepo[curRepoKey] = true;
        dlg.previewAutoSelectedByRepo[curRepoKey] = false;
        dlg.previewCollapsed = true;
        dlg.previewManualOpen = false;
        appActions.renderCleanShell();
        return;
      }
      if (previewPane && dlg.previewManualOpen) {
        dlg.previewManualOpen = false;
        appActions.renderCleanShell();
        return;
      }
    }
    if (appActions.isCleanShellActive() && state.cleanTab === 'guide') {
      appActions.switchCleanTab(state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue');
      return;
    }
    if (!appActions.isCleanShellActive() && state.navState?.developerDetailsExpanded && state.tab === 'guide') {
      appActions.switchTab(state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
      return;
    }
    const curNav = state.navState;
    if (curNav && curNav.previewRole === 'colleague' && curNav.entryRole !== 'colleague' && curNav.consumerLockMode !== 'locked_consumer') {
      curNav.previewRole = 'author';
      if (appActions.isCleanShellActive()) {
        appActions.switchCleanTab('dialogue');
      } else {
        appActions.renderTriView();
      }
      return;
    }
    const isEmbed = Boolean(curNav?.isEmbed || new URLSearchParams(location.search || '').get('embed') === '1');
    if (!appActions.isCleanShellActive() && !isEmbed && !isDemoMode && !appActions.isCleanReadOnlyConsumer()) {
      appActions.applyShellMode('clean');
    }
  });
}
