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
// 三态顶栏渲染、模块切换器与模型安全去向浮层。

import { t, formatList } from '../../i18n.mjs';
import {
  createStatusBadgeNode,
  createStatusDotNode,
  editSliceInWizard,
  getArtifactKindLabel,
  getModuleSwitcherLayout,
} from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import {
  closeModuleDropdown,
  closeSecurityPopover,
  flushUiStateSave,
  getActiveWizardSlice,
  triFocusHooks,
} from './tri-focus-state.mjs';

export async function selectModuleFromTopbar(sliceId) {
  if (!state.navState) return;
  editSliceInWizard(state.navState, sliceId);
  if (!['itsm', 'itsm_revision', 'travel', 'code_review', 'scratch_quote', 'scratch_blank'].includes(state.navState.activeScenario)) {
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'classic_wizard';
  } else {
    state.navState.activeScreen = 'project';
  }
  closeModuleDropdown();
  state.uiMode = 'focus';
  triFocusHooks.renderTriView?.();
  await flushUiStateSave();
}

export async function setSecurityTier(tier) {
  if (!state.navState || !state.writable || appActions.isCleanReadOnlyConsumer()) return;
  state.navState.securityTier = tier;
  closeSecurityPopover();
  renderTriShellTopbar();
  appActions.renderEnvPill();
  if (state.navState.triView === 'wizard') triFocusHooks.renderFocusView?.();
  await flushUiStateSave();
}

function renderModuleSwitcher() {
  const host = document.getElementById('st-module-switcher');
  if (!host || !state.navState) return;
  host.replaceChildren();

  if (appActions.isCleanShellActive() || state.navState.activeScenario === 'real_project') {
    const snapSlices = Array.isArray(state.snap?.slices) ? state.snap.slices : [];
    const curRepo = state.repos.find(r => r.id === state.repoId) || null;
    const hasRealMultiSlices = snapSlices.length > 1
      || (curRepo?.repoRole === 'portfolio' && Array.isArray(state.alignment?.portfolio?.items) && state.alignment.portfolio.items.length > 1);
    if (!hasRealMultiSlices) {
      host.hidden = true;
      return;
    }
  }
  host.hidden = false;

  const visible = Object.values(state.navState.wizardBySlice || {}).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const layout = getModuleSwitcherLayout(visible.length);
  host.dataset.layout = layout;

  if (visible.length <= 1) {
    if (appActions.isCleanShellActive()) {
      host.hidden = true;
      return;
    }
    const cur = visible[0];
    host.append(el('span', cur?.displayName || t('common.rule_module_ui_1212'), 'st-badge st-badge-zinc'));
    return;
  }

  if (layout === 'flat') {
    for (const s of visible) {
      const isActive = s.sliceId === state.navState.activeWizardSliceId;
      const dotTone = s.runStatus === 'paused' ? 'indigo' : (s.needsReverify ? 'amber' : (s.draftDirty ? 'zinc' : null));
      const btn = el('button', null, `st-module-tab${isActive ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.sliceId = s.sliceId;
      btn.setAttribute('data-testid', `module-tab-${s.sliceId}`);
      if (dotTone) btn.append(createStatusDotNode(document, dotTone));
      btn.append(el('span', s.displayName));
      btn.addEventListener('click', () => { void selectModuleFromTopbar(s.sliceId); });
      host.append(btn);
    }
    return;
  }

  // >= 5 modules: compact dropdown selector with status summary badge + dependency hints
  const current = getActiveWizardSlice() || visible[0];
  const pausedCount = visible.filter(s => s.runStatus === 'paused').length;
  const reverifyCount = visible.filter(s => s.needsReverify).length;
  const parts = [];
  if (pausedCount > 0) parts.push(t('common.pausedcount_paused', { paused_count: pausedCount }));
  if (reverifyCount > 0) parts.push(t('common.reverifycount_pending_reverify', { reverify_count: reverifyCount }));
  const summaryText = parts.length > 0 ? parts.join(' | ') : t('common.all_stable');

  const trig = el('button', t('common.topbar_module_selector', { module_name: current?.displayName || t('common.module_fallback'), visible_count: visible.length }), 'st-btn st-btn-xs');
  trig.type = 'button';
  trig.setAttribute('data-testid', 'module-selector-dropdown');
  trig.addEventListener('click', ev => {
    ev.stopPropagation();
    state.moduleDropdownOpen = !state.moduleDropdownOpen;
    renderModuleSwitcher();
  });

  const sumBadge = el('span', summaryText, `st-badge ${reverifyCount > 0 ? 'st-badge-amber' : 'st-badge-zinc'}`);
  sumBadge.setAttribute('data-testid', 'module-selector-status-badge');

  const menu = el('div', null, 'st-module-dropdown-menu');
  menu.id = 'moduleDropdownMenu';
  menu.hidden = !state.moduleDropdownOpen;
  for (const s of visible) {
    const upNames = (s.dependsOnSliceIds || [])
      .map(id => state.navState.wizardBySlice[id]?.orderIndex)
      .filter(Boolean);
    const downNames = visible
      .filter(other => (other.dependsOnSliceIds || []).includes(s.sliceId))
      .map(other => other.orderIndex);
    const depHint = upNames.length && downNames.length ? t('common.topbar_dep_hint_both', { up_names: upNames.join(','), down_names: downNames.join(',') }) : upNames.length ? t('common.topbar_dep_hint_up_only', { up_names: upNames.join(',') }) : downNames.length ? t('common.topbar_dep_hint_down_only', { down_names: downNames.join(',') }) : t('common.topbar_dep_hint_none');

    const opt = el('button', null, `st-module-option-row${s.sliceId === current?.sliceId ? ' is-active' : ''}`);
    opt.type = 'button';
    opt.setAttribute('data-testid', `module-option-${s.sliceId}`);
    const topLine = el('div', null, 'st-focus-title-row');
    topLine.append(el('strong', s.displayName), el('span', getArtifactKindLabel(s.artifactKind), 'st-badge st-badge-zinc'));
    if (s.needsReverify) topLine.append(createStatusBadgeNode(document, t('common.pending_reverify'), 'amber', { withDot: true }));
    if (s.runStatus === 'paused') topLine.append(createStatusBadgeNode(document, t('common.paused'), 'indigo', { withDot: true }));
    opt.append(topLine, el('span', depHint, 'st-muted-xs'));
    opt.addEventListener('click', () => { void selectModuleFromTopbar(s.sliceId); });
    menu.append(opt);
  }
  host.append(trig, sumBadge, menu);
}

function renderSecurityPopoverContent() {
  const pop = document.getElementById('modelSecurityPopover');
  if (!pop || !state.navState) return;
  pop.hidden = !state.securityPopoverOpen;
  if (!state.securityPopoverOpen) return;
  pop.replaceChildren();
  const popHead = el('div', null, 'st-repo-opt-head');
  popHead.append(el('strong', t('common.switch_model_safe')), (() => {
    const closeBtn = el('button', t('common.close'), 'st-btn st-btn-xs');
    closeBtn.type = 'button';
    closeBtn.title = t('common.close_safe_modal_esc');
    closeBtn.setAttribute('aria-label', t('common.close_model_safe_modal'));
    closeBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      closeSecurityPopover();
    });
    return closeBtn;
  })());
  pop.append(popHead);
  for (const [tier, label] of [
    ['intranet', t('common.company_intranet_private_model_data_stays_intranet')],
    ['public', t('common.public_model_sensitive_column_auto_simulate_surrogate')],
    ['unconfigured', t('common.simulate_connect_model_30_second_mount_guide')],
  ]) {
    const btn = el('button', label, `st-btn st-btn-xs${state.navState.securityTier === tier ? ' st-btn-primary' : ''}`);
    btn.type = 'button';
    btn.addEventListener('click', () => { void setSecurityTier(tier); });
    pop.append(btn);
  }
}

export function renderTriShellTopbar() {
  const nav = state.navState;
  if (!nav) return;

  const visibleSlices = Object.values(nav.wizardBySlice || {});
  const reverifySlices = visibleSlices.filter(s => s.needsReverify);
  const isLocked = nav.consumerLockMode === 'locked_consumer';

  for (const [id, viewName] of [
    ['st-nav-run-btn', 'run'],
    ['st-nav-wizard-btn', 'wizard'],
    ['st-nav-overview-btn', 'overview'],
  ]) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    const active = nav.triView === viewName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  const progBadge = document.getElementById('navRunProgressBadge');
  if (progBadge) {
    const bp = nav.dailyRunCursor?.batchProgress;
    if (bp?.status === 'running') {
      progBadge.hidden = false;
      progBadge.textContent = `(${bp.completed}/${bp.total})`;
    } else {
      progBadge.hidden = true;
    }
  }

  const lockTag = document.getElementById('navWizardLockedTag');
  if (lockTag) lockTag.hidden = !isLocked;

  const ovBadge = document.getElementById('navOverviewReverifyBadge');
  if (ovBadge) {
    ovBadge.hidden = reverifySlices.length === 0;
    if (reverifySlices.length > 0) ovBadge.textContent = t('common.reverifyslices_length_pending_reverify', { length: reverifySlices.length });
  }

  const secBadge = document.getElementById('modelSecurityBadge');
  if (secBadge) {
    secBadge.dataset.securityTier = nav.securityTier || 'public';
    secBadge.textContent = nav.securityTier === 'intranet'
      ? t('common.intranet_model')
      : (nav.securityTier === 'unconfigured'
        ? t('common.not_yet_model')
        : t('common.public_redact_model'));
    secBadge.setAttribute('aria-expanded', String(Boolean(state.securityPopoverOpen)));
  }
  renderSecurityPopoverContent();

  const onboardingCard = document.getElementById('modelOnboardingCard');
  if (onboardingCard) onboardingCard.hidden = nav.securityTier !== 'unconfigured';

  const sbBanner = document.getElementById('sandboxDegradedBanner');
  if (sbBanner) sbBanner.hidden = nav.sandboxStatus?.tier !== 'degraded_process_boundary';

  const cascadeBanner = document.getElementById('cascadeReverifyBanner');
  if (cascadeBanner) {
    cascadeBanner.hidden = reverifySlices.length === 0;
    const txt = document.getElementById('cascadeReverifyText');
    if (txt && reverifySlices.length > 0) {
      txt.textContent = t('common.topbar_reverify_banner', { count: reverifySlices.length, names: formatList(reverifySlices.map(s => s.displayName)) });
    }
  }

  const modeBtn = document.getElementById('studioModeToggleBtn');
  if (modeBtn) {
    if (!isDemoMode && !nav.isEmbed && !appActions.isCleanReadOnlyConsumer()) {
      modeBtn.textContent = appActions.isCleanShellActive() ? t('common.developer_view_e') : t('common.back_workbench_e');
      modeBtn.title = appActions.isCleanShellActive()
        ? t('common.dev_diagnostics_view_e')
        : t('common.back_standard_workbench_e');
    } else {
      modeBtn.textContent = nav.developerDetailsExpanded ? t('common.collapse_details_e') : t('common.details_e');
    }
  }

  const devToggle = document.getElementById('overviewDevDetailsToggle');
  const devPanel = document.getElementById('overviewDevDetailsPanel');
  if (devToggle) {
    devToggle.setAttribute('aria-expanded', String(Boolean(nav.developerDetailsExpanded)));
    devToggle.textContent = nav.developerDetailsExpanded ? t('common.collapse_dev_details') : t('common.expand_dev_details');
  }
  if (devPanel) devPanel.hidden = !nav.developerDetailsExpanded;

  renderModuleSwitcher();
  appActions.renderTopContextBars();
}

triFocusHooks.renderTriShellTopbar = renderTriShellTopbar;
triFocusHooks.setSecurityTier = setSecurityTier;
triFocusHooks.selectModuleFromTopbar = selectModuleFromTopbar;
