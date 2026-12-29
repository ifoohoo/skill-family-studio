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
// 顶栏执行引擎胶囊、上下文提示条与仓库摘要渲染
import { getLocale, t } from '../../i18n.mjs';
import { deriveCanonicalProfileRoleLabel } from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import {
  createStatusDotNode,
  stripUiEmoji,
} from '../tri-shell-state.mjs';
import {
  MACRO_STAGE_TO_CLEAN_TAB,
  appActions,
  countRepoProgress,
  el,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import { renderTopbarReviewRunPill } from './review-run-banner.mjs';
import { syncConsumerZeroDomGuard } from './onboarding-shell-mode.mjs';
import { evaluateGuardHealthAlert, focusTopbarGuardPanel, syncTopbarGuardHealthDom } from '../clean-shell/guard-ui.mjs';
import { deriveStageObservation } from '../clean-shell/stage-observation.mjs';
import { STAGE_NUM_TO_CLEAN_TAB, derivePendingConfirmTargetStage, resolveCleanTabStageNum } from '../clean-shell/pending-confirm-stage.mjs';
import { syncRuntimeUpgradeBanner } from './runtime-freshness-banner.mjs';
import { createStage4TopbarHealthIssue } from '../clean-shell/stage4-gate-blockers.mjs';
import { apiJson, apiJsonWithSilentCsrf, showStudioToast } from './api-and-feedback.mjs'; import { getGoStageCtaLabel, getPendingConfirmDetailText } from './topbar-pending-confirm-helper.mjs'; import { syncTopbarVersionBadge } from './topbar-version-badge.mjs';
const REVIEW_SUMMARY_KEYS = Object.freeze({ base: 'shell.review_approved_base', changes: 'shell.review_approved_changes', unresolved: 'shell.review_approved_unresolved', changesUnresolved: 'shell.review_approved_changes_unresolved',
  baseBaseline: 'shell.review_approved_base_with_baseline', changesBaseline: 'shell.review_approved_changes_with_baseline', unresolvedBaseline: 'shell.review_approved_unresolved_with_baseline', fullBaseline: 'shell.review_approved_full_with_baseline' });
function syncTopbarRepoCreateImportButtons() {
  if (typeof document === 'undefined') return;
  const roConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  if (roConsumer) return;
  const wizBtn = document.getElementById('st-wizard-repo-btn');
  if (wizBtn) {
    wizBtn.disabled = !state.writable;
    wizBtn.title = state.writable ? t('shell.template_wizard_create_project') : t('shell.current_change_count_readonly_forbid_create_project');
  }
  const addBtn = document.getElementById('st-add-repo-btn');
  if (addBtn) {
    addBtn.disabled = !state.writable;
    addBtn.title = state.writable ? t('shell.open_import_local_project_dir') : t('shell.current_change_count_readonly_forbid_import_local_project');
  }
}
function mapExplicitEngineCliName(rawHostId) {
  const clean = String(rawHostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return t('shell.deepseek');
  if (clean.includes('antigravity') || clean === 'agy') return 'Antigravity';
  return String(rawHostId);
}
export function resolveEnvPillEngineText(envData) {
  if (!envData) return t('shell.detecting');
  const pre = envData.preEntryReadiness || null;
  const preReady = Array.isArray(pre?.availableCliHosts) ? pre.availableCliHosts.filter(h => h && (h.hostId || h.id)) : [];
  const hosts = Array.isArray(pre?.cliHosts) && pre.cliHosts.length > 0
    ? pre.cliHosts
    : (Array.isArray(envData.availableHosts) ? envData.availableHosts : []);
  const readyCliHosts = preReady.length > 0
    ? preReady
    : hosts.filter(h => h && (h.available || h.ready));
  const preferred = envData.preferredHostId || 'auto';
  const effective = envData.effectiveHostId || null;
  const firstReadyCli = readyCliHosts[0] || null;
  const firstReadyCliId = firstReadyCli ? (firstReadyCli.hostId || firstReadyCli.id) : null;
  const activeId = (effective && effective !== 'auto') ? effective : firstReadyCliId;
  if (preferred === 'auto') {
    if (activeId) {
      return t('shell.auto_mapexplicitenginecliname_activeid', { map_explicit_engine_cli_name: mapExplicitEngineCliName(activeId) || activeId });
    }
    return t('shell.cli_not_detected');
  }
  const explicitLabel = mapExplicitEngineCliName(preferred);
  const preferredReady = readyCliHosts.some(h => (h?.hostId || h?.id) === preferred);
  if (!activeId && !preferredReady && pre?.hasAvailableCli === false) {
    return t('shell.cli_not_detected');
  }
  return explicitLabel || (activeId ? mapExplicitEngineCliName(activeId) : t('shell.cli_not_detected'));
}
export function renderEnvPill() {
  const pillBtn = typeof document !== 'undefined' ? document.getElementById('studioEnvPillBtn') : null;
  if (!pillBtn) return;
  const curRepo = state.repos.find(r => r.id === state.repoId);
  const activeName = curRepo ? (curRepo.displayName || curRepo.name) : t('shell.open_project');
  const envData = state.env || state.envState || null;
  const effectiveEnv = envData
    ? { ...envData, activeProjectName: curRepo ? activeName : (envData.activeProjectName || activeName) }
    : { activeProjectName: activeName };
  const explicitEngineName = resolveEnvPillEngineText(envData);
  const hasActiveRepo = Boolean(curRepo);
  const isCopyWritable = hasActiveRepo && appActions.isCleanShellActive() && state.snap?.configStatus === 'unconfigured';
  const writableBool = (effectiveEnv.writable ?? state.writable) !== false;
  const rwLabel = !hasActiveRepo
    ? t('shell.open_project')
    : (writableBool ? (isCopyWritable ? t('shell.original_file_readonly') : t('shell.text_topbar_repos_topbar')) : t('shell.readonly'));
  const fullRwTitle = !hasActiveRepo
    ? t('shell.current_open_project_dir_original_disk_file_keep_readonly_no_change')
    : (writableBool
      ? (isCopyWritable ? t('shell.original_folder_keep_readonly_no_change_confirm_write_original_file') : t('shell.text_topbar_repos_topbar'))
      : t('shell.readonly'));
  pillBtn.style.position = '';
  pillBtn.replaceChildren();
  const srProj = el('span', `${activeName} | `, 'st-sr-only');
  const railIconWrap = el('span', null, 'st-rail-icon st-env-rail-icon');
  railIconWrap.setAttribute('aria-hidden', 'true');
  const svgNs = 'http://www.w3.org/2000/svg';
  const railSvg = document.createElementNS(svgNs, 'svg');
  railSvg.setAttribute('width', '15');
  railSvg.setAttribute('height', '15');
  railSvg.setAttribute('viewBox', '0 0 24 24');
  railSvg.setAttribute('fill', 'none');
  railSvg.setAttribute('stroke', 'currentColor');
  railSvg.setAttribute('stroke-width', '1.5');
  railSvg.setAttribute('stroke-linecap', 'round');
  railSvg.setAttribute('stroke-linejoin', 'round');
  railSvg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2.5' }],
    ['polyline', { points: '7.5 9.5 10.5 12 7.5 14.5' }],
    ['line', { x1: '12.5', y1: '14.5', x2: '16.5', y2: '14.5' }],
  ]) {
    const shape = document.createElementNS(svgNs, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    railSvg.append(shape);
  }
  const railDot = el('span', null, 'st-env-dot st-env-collapsed-dot');
  railDot.setAttribute('aria-hidden', 'true');
  railIconWrap.append(railSvg);
  const railShortLbl = el('span', t('shell.engine'), 'st-rail-short-label');
  railShortLbl.setAttribute('aria-hidden', 'true');
  // P1-4: 展开态把「执行引擎：名称 + 切换引擎 ▾」放在顶行，把「副本可写 / 公网自动脱敏」只读状态徽章清晰分置到底行解耦
  const topRow = el('span', null, 'st-env-pill-top');
  const titleEl = el('span', null, 'st-env-pill-title');
  const engineEl = el('span', explicitEngineName, 'st-env-pill-engine');
  engineEl.title = t('shell.current_engine_explicitenginename', { explicit_engine_name: explicitEngineName });
  titleEl.append(el('span', null, 'st-env-dot'), el('span', t('shell.engine_topbar_repos_topbar')), engineEl);
  const actionsEl = el('span', null, 'st-env-pill-actions');
  const switchSeg = el('span', t('shell.switch_engine'), 'st-env-pill-seg is-switch');
  actionsEl.append(switchSeg);
  topRow.append(titleEl, actionsEl);
  const curSecTier = state.navState?.securityTier === 'intranet' ? 'intranet' : 'public';
  const tierLabel = curSecTier === 'intranet' ? t('shell.intranet') : t('shell.public_auto_redact');
  const tierSeg = el('span', tierLabel, `st-env-pill-seg is-tier is-${curSecTier}`);
  tierSeg.setAttribute('data-testid', 'env-pill-tier-badge');
  tierSeg.title = curSecTier === 'intranet' ? t('shell.data_stays_intranet_model') : t('shell.outbound_public_auto_detect_redact');
  const rwSeg = el('span', rwLabel, 'st-env-pill-seg is-rw');
  rwSeg.title = fullRwTitle;
  const bottomRow = el('span', null, 'st-env-pill-bottom');
  bottomRow.append(rwSeg, tierSeg);
  pillBtn.append(srProj, railDot, railIconWrap, railShortLbl, topRow, bottomRow);
  pillBtn.setAttribute('aria-label', t('shell.activename_engine_explicitenginename_switch_engine_rwlabel_tierlabel', { active_name: activeName, explicit_engine_name: explicitEngineName, rw_label: rwLabel, tier_label: tierLabel }));
  pillBtn.title = t('shell.activename_engine_explicitenginename_tierlabel_fullrwtitle', { active_name: activeName, explicit_engine_name: explicitEngineName, tier_label: tierLabel, full_rw_title: fullRwTitle });
  pillBtn.setAttribute('aria-expanded', String(Boolean(state.envPopoverOpen)));
  const collapsedBtn = typeof document !== 'undefined' ? document.getElementById('sidebarCollapsedEnvBtn') : null;
  if (collapsedBtn) {
    collapsedBtn.title = t('shell.activename_engine_explicitenginename_tierlabel_fullrwtitle', { active_name: activeName, explicit_engine_name: explicitEngineName, tier_label: tierLabel, full_rw_title: fullRwTitle });
    collapsedBtn.setAttribute('aria-expanded', String(Boolean(state.envPopoverOpen)));
  }
  const warnMsg = appActions.computeEnvRailWarning();
  const hasHealthy = Boolean(envData) && !warnMsg;
  pillBtn.classList?.toggle?.('is-warning', Boolean(warnMsg));
  pillBtn.classList?.toggle?.('is-healthy', hasHealthy);
  pillBtn.dataset.envHealth = warnMsg ? 'warning' : (hasHealthy ? 'healthy' : 'unknown');
}
export function renderTopContextBars() {
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
  syncTopbarRepoCreateImportButtons();
  renderEnvPill();
  renderTopbarHealthLight();
  syncTopbarOverflowMenu();
  appActions.syncFirstRunOnboardingBar();
  appActions.syncDevModeReturnBar();
  const copyBanner = typeof document !== 'undefined' ? document.getElementById('workspaceCopyBanner') : null;
  if (copyBanner) {
    const showIsolation = Boolean(
      state.bootLoaded
      && !appActions.isCleanReadOnlyConsumer?.()
      && state.cleanTab !== 'guide'
      && (isDemoMode || state.snap?.configStatus === 'unconfigured'),
    );
    copyBanner.hidden = !showIsolation;
    copyBanner.classList.toggle('hidden', !showIsolation);
  }
  const roBar = typeof document !== 'undefined' ? document.getElementById('st-readonly-bar') : null;
  if (!roBar) {
    if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
    return;
  }
  const nav = state.navState;
  const isLocked = nav?.consumerLockMode === 'locked_consumer';
  const isColleague = Boolean(nav && (nav.entryRole === 'colleague' || nav.previewRole === 'colleague'));
  const canExitColleaguePreview = Boolean(
    nav
    && nav.previewRole === 'colleague'
    && nav.entryRole !== 'colleague'
    && !isLocked,
  );
  if (!state.writable) {
    roBar.classList.remove('is-colleague-info');
    roBar.replaceChildren(el('span', t('shell.current_workbench_change_count_readonly_project_write_batch_annotation_locked_doc_count')));
    roBar.hidden = false;
  } else if (isLocked) {
    roBar.classList.add('is-colleague-info');
    roBar.replaceChildren(el('span', t('shell.current_change_count_colleague_readonly_lock_run_published_tool_export_redact')));
    roBar.hidden = false;
  } else if (isColleague) {
    roBar.classList.add('is-colleague-info');
    const nodes = [
      el('span', t('shell.current_change_count_colleague_readonly_protect_run_published_tool_change_config')),
    ];
    if (canExitColleaguePreview) {
      const exitBtn = el('button', t('shell.exit_colleague'), 'st-btn st-btn-xs');
      exitBtn.type = 'button';
      exitBtn.setAttribute('data-testid', 'readonly-exit-colleague-preview-btn');
      exitBtn.addEventListener('click', () => {
        if (!state.navState || state.navState.entryRole === 'colleague' || state.navState.consumerLockMode === 'locked_consumer') return;
        state.navState.previewRole = 'author';
        if (appActions.isCleanShellActive()) {
          state.cleanTab = 'dialogue';
          appActions.syncCleanModuleTabs();
        }
        appActions.renderTriView();
      });
      nodes.push(exitBtn);
    }
    roBar.replaceChildren(...nodes);
    roBar.hidden = false;
  } else {
    roBar.classList.remove('is-colleague-info');
    roBar.hidden = true;
  }
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
}
export function deriveCleanStandaloneRepoRoleLabel(profileCtx = null) {
  return deriveCanonicalProfileRoleLabel(profileCtx, t('shell.text_topbar_repos_topbar_2'), getLocale());
}
export function updateTopbarSummary() {
  const curRepo = state.repos.find(r => r.id === state.repoId);
  const isSynchronizing = Boolean(
    !state.bootLoaded
    || (curRepo && (!state.snap || state.snap.repoId !== curRepo.id)),
  );
  const stripMidDot = txt => String(txt ?? '').replace(/\s*\u00b7\s*/g, ' | ').replace(/\u00b7/g, ' ');
  const curNameEl = typeof document !== 'undefined' ? document.getElementById('st-current-repo-name') : null;
  if (curNameEl) {
    curNameEl.textContent = curRepo
      ? stripMidDot(curRepo.displayName || curRepo.name)
      : (isSynchronizing ? t('shell.syncing') : t('shell.open_project'));
  }

  const editMetaBtn = document.getElementById('st-edit-repo-meta-btn');
  if (editMetaBtn) editMetaBtn.hidden = !curRepo || isSynchronizing;

  const rolePair = document.getElementById('st-role-pair');
  const roleBadge = document.getElementById('st-repo-role-badge');
  const roleInfoSlot = document.getElementById('st-role-info-slot');
  const clearRoleActionAttrs = () => {
    if (!roleBadge) return;
    roleBadge.removeAttribute('role');
    roleBadge.removeAttribute('tabindex');
    roleBadge.removeAttribute('data-testid');
    roleBadge.removeAttribute('aria-expanded');
    roleBadge.classList.remove('is-active');
  };
  if (rolePair && roleBadge && curRepo && !isSynchronizing) {
    const isUnconf = state.snap?.configStatus === 'unconfigured';
    const rRole = isUnconf ? 'unconfigured' : (curRepo.repoRole || 'standalone');
    const pCtx = state.snap?.profileContext || null;
    const declaredSpecs = Array.isArray(pCtx?.declaredSpecs) ? pCtx.declaredSpecs : [];
    const canSwitchProfileFromTopbar = Boolean(
      appActions.isCleanShellActive()
      && !isUnconf
      && state.writable
      && !appActions.isCleanReadOnlyConsumer(),
    );
    const isProfileDrawerActive = Boolean(
      canSwitchProfileFromTopbar
      && state.cleanTab === 'dialogue'
      && ensureCleanShellState(state).dialogue?.activeToolDrawer === 'profiles',
    );
    if (appActions.isCleanShellActive()) {
      const cleanRoleLabel = isUnconf
        ? t('shell.local_dir')
        : (rRole === 'portfolio' ? t('shell.project_topbar_repos_topbar') : (rRole === 'subproject' ? t('shell.separate_module') : deriveCleanStandaloneRepoRoleLabel(pCtx)));
      roleBadge.textContent = canSwitchProfileFromTopbar
        ? `${cleanRoleLabel} ${isProfileDrawerActive ? '▴' : '▾'}`
        : cleanRoleLabel;
      roleBadge.title = [
        canSwitchProfileFromTopbar ? (isProfileDrawerActive ? t('shell.collapse_profile_back_page') : t('shell.switch_project_profile_artifact_mount_custom_profile_pack')) : '',
        declaredSpecs.length > 0 ? t('shell.profile_pack_declaredspecs_join', { join: declaredSpecs.join(' + ') }) : '',
        GLOSSARY[`role:${rRole}`]?.short || curRepo.repoRoleLabel || cleanRoleLabel,
      ].filter(Boolean).join(' | ');
    } else {
      roleBadge.textContent = isUnconf ? t('shell.local_dir_topbar_repos_topbar') : (curRepo.repoRoleLabel || t('shell.standalone_repo'));
      roleBadge.title = GLOSSARY[`role:${rRole}`]?.short || '';
    }
    const baseRoleTone = isUnconf || rRole === 'portfolio' ? 'st-badge-amber' : (rRole === 'subproject' ? 'st-badge-emerald' : 'st-badge-zinc');
    if (canSwitchProfileFromTopbar) {
      roleBadge.className = `st-badge ${baseRoleTone} is-action-badge${isProfileDrawerActive ? ' is-active' : ''}`;
      roleBadge.setAttribute('role', 'button');
      roleBadge.tabIndex = 0;
      roleBadge.setAttribute('aria-expanded', String(isProfileDrawerActive));
      roleBadge.setAttribute('data-testid', 'topbar-profile-switch-badge');
    } else {
      clearRoleActionAttrs();
      roleBadge.className = `st-badge ${baseRoleTone}`;
    }
    if (roleInfoSlot) {
      roleInfoSlot.replaceChildren();
    }
    rolePair.hidden = false;
  } else if (rolePair) {
    clearRoleActionAttrs();
    rolePair.hidden = true;
  }

  const lockBadge = typeof document !== 'undefined' ? document.getElementById('st-repo-lock-badge') : null;
  const lockInfoSlot = typeof document !== 'undefined' ? document.getElementById('st-lock-info-slot') : null;
  const clearLockActionAttrs = () => {
    if (!lockBadge) return;
    lockBadge.removeAttribute('role');
    lockBadge.removeAttribute('tabindex');
    lockBadge.removeAttribute('data-testid');
  };
  if (!lockBadge) {
    clearLockActionAttrs();
  } else if (isSynchronizing) {
    clearLockActionAttrs();
    lockBadge.textContent = t('shell.syncing');
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = '';
  } else if (state.repos.length === 0) {
    clearLockActionAttrs();
    lockBadge.textContent = t('shell.text_topbar_repos_topbar_3');
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = '';
  } else if (state.snap?.configStatus === 'unconfigured') {
    lockBadge.textContent = t('shell.initialize_trace_config');
    lockBadge.className = `st-badge st-badge-amber${state.writable ? ' is-action-badge' : ''}`;
    lockBadge.setAttribute('role', 'button');
    lockBadge.tabIndex = 0;
    lockBadge.setAttribute('data-testid', 'topbar-init-trace-badge');
    lockBadge.title = state.writable
      ? t('shell.current_not_yet_trace_config_local_dir_go_initialize_config_dir_keep')
      : t('shell.current_change_count_readonly_none_initialize_trace_config');
  } else if (state.snap?.versionLock) {
    clearLockActionAttrs();
    const vl = state.snap.versionLock;
    const rawLockLabel = stripUiEmoji(vl.badgeLabel || '').replace(/\s*\u00b7\s*/g, ' | ').replace(/\u00b7/g, ' ');
    if (appActions.isCleanShellActive()) {
      if (vl.status === 'fresh') {
        lockBadge.replaceChildren(createStatusDotNode(document, 'emerald'), el('span', t('shell.trace_synced')));
      } else if (vl.status === 'stale' || Number(vl.issueCount || 0) > 0) {
        lockBadge.replaceChildren(createStatusDotNode(document, 'amber'), el('span', t('shell.pending_sync_alignment_number_vl_issuecount_0', { vl: Number(vl.issueCount || 0) })));
      } else {
        lockBadge.textContent = rawLockLabel || t('shell.pending_verify');
      }
      lockBadge.title = [
        rawLockLabel,
        t('shell.doc_and_code_trace_lock_traceability_version_lock_json_npm_pip_lock'),
        GLOSSARY.versionLock?.short,
      ].filter(Boolean).join(' | ');
    } else {
      lockBadge.textContent = rawLockLabel || vl.badgeLabel;
      lockBadge.title = [
        rawLockLabel,
        t('shell.doc_and_code_trace_lock_traceability_version_lock_json_npm_pip_lock'),
        GLOSSARY.versionLock?.short,
      ].filter(Boolean).join(' | ');
    }
    lockBadge.className = `st-badge st-badge-${vl.badgeTone || 'zinc'}`;
  } else if (curRepo) {
    clearLockActionAttrs();
    const curVlLabel = (stripUiEmoji(curRepo.versionLockLabel || '') || t('shell.pending_verify')).replace(/\s*\u00b7\s*/g, ' | ').replace(/\u00b7/g, ' ');
    lockBadge.textContent = curVlLabel;
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = curVlLabel;
  }
  if (lockInfoSlot) {
    lockInfoSlot.replaceChildren();
  }

  const isSoftSyncing = Boolean(state.repoSyncing && curRepo && state.snap && state.snap.repoId === curRepo.id);
  if (lockBadge) lockBadge.classList.toggle('is-syncing', isSoftSyncing);
  const pText = document.getElementById('st-progress-text');
  const pCap = document.getElementById('st-progress-capsule');
  const pPair = document.getElementById('st-progress-pair');
  if (isSynchronizing && !isSoftSyncing) {
    const syncStr = t('shell.review_progress_syncing');
    if (pText) pText.textContent = syncStr;
    if (pCap) pCap.title = syncStr;
    if (pPair) pPair.hidden = appActions.isCleanShellActive() || !curRepo;
  } else if (curRepo) {
    const p = countRepoProgress(curRepo);
    const hasActiveReview = p.reviewing > 0 || p.unresolvedAnnotations > 0;
    const hasBaseline = Number(p.baselineTotal || 0) > 0;
    let summaryStr;
    if (hasBaseline && p.total === 0 && !p.hasUnreviewedBlocking) {
      summaryStr = t('shell.round_none_pending_review_baseline_p_baselinetotal_doc_count', { baseline_total: p.baselineTotal });
    } else if (appActions.isCleanShellActive() && p.approved === 0 && p.changes === 0 && !hasActiveReview) {
      summaryStr = hasBaseline
        ? t('shell.review_pending_start_with_baseline', { total: p.total, baselineTotal: p.baselineTotal })
        : t('shell.review_pending_start', { total: p.total });
    } else if (hasActiveReview && p.approved === 0 && p.changes === 0) {
      summaryStr = t('shell.reviewing_reviewed_p_decided_p_total_p_unresolvedannotations_p_reviewing', { decided: p.decided, total: p.total, unresolved_annotations: p.unresolvedAnnotations || p.reviewing });
    } else {
      const hasChanges = p.changes > 0;
      const hasUnresolved = p.unresolvedAnnotations > 0;
      const summaryKey = hasBaseline
        ? (hasChanges && hasUnresolved ? REVIEW_SUMMARY_KEYS.fullBaseline
          : hasChanges ? REVIEW_SUMMARY_KEYS.changesBaseline
            : hasUnresolved ? REVIEW_SUMMARY_KEYS.unresolvedBaseline : REVIEW_SUMMARY_KEYS.baseBaseline)
        : (hasChanges && hasUnresolved ? REVIEW_SUMMARY_KEYS.changesUnresolved
          : hasChanges ? REVIEW_SUMMARY_KEYS.changes
            : hasUnresolved ? REVIEW_SUMMARY_KEYS.unresolved : REVIEW_SUMMARY_KEYS.base);
      summaryStr = t(summaryKey, { approved: p.approved, total: p.total, changes: p.changes, unresolved: p.unresolvedAnnotations, baselineTotal: p.baselineTotal });
    }
    const fullDetailStr = hasBaseline
      ? t('shell.review_full_detail_with_baseline', { approved: p.approved, reviewing: p.reviewing, unresolved: p.unresolvedAnnotations, changes: p.changes, deferred: p.deferred, total: p.total, baselineTotal: p.baselineTotal, referenceTotal: p.referenceTotal || 0 })
      : t('shell.review_full_detail', { approved: p.approved, reviewing: p.reviewing, unresolved: p.unresolvedAnnotations, changes: p.changes, deferred: p.deferred, total: p.total });
    if (pText) pText.textContent = summaryStr;
    if (pCap) pCap.title = t('shell.fulldetailstr_expand_all_managed_repo_summary_acceptance_sheet', { full_detail_str: fullDetailStr });
    if (pPair) pPair.hidden = appActions.isCleanShellActive();
  } else {
    const emptyStr = appActions.isCleanShellActive() ? t('shell.review_pending_start_0') : t('shell.review_approved_0');
    const fullEmptyStr = t('shell.review_progress_approved_0_reviewing_0_changes_requested_0_deferred_0_total');
    if (pText) pText.textContent = emptyStr;
    if (pCap) pCap.title = t('shell.fullemptystr_expand_all_managed_repo_summary_acceptance_sheet', { full_empty_str: fullEmptyStr });
    if (pPair) pPair.hidden = appActions.isCleanShellActive();
  }
  const progInfoSlot = document.getElementById('st-progress-info-slot');
  if (progInfoSlot) {
    renderTopbarReviewRunPill(document, progInfoSlot, {
      run: state.activeReviewRunByRepo?.[curRepo?.id] || null,
      onOpenReview: () => appActions.switchCleanTab?.('requirements'),
    });
  }
  syncTopbarRepoCreateImportButtons();
  renderEnvPill();
  renderTopbarHealthLight();
  syncTopbarOverflowMenu();
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
}

export function collectTopbarHealthIssues(curRepo) {
  const issues = [];
  const envData = state.env || state.envState || null;
  const envWarn = appActions.computeEnvRailWarning?.() || '';
  const authStatus = Number(envData?.lastAuthStatus || envData?.authStatus || 0);
  const authFailed = Boolean(envData?.authError || envData?.authExpired || authStatus === 401);
  const quotaExhausted = Boolean(envData?.quotaExhausted || envData?.rateLimited);
  const noCli = Boolean(envData?.preEntryReadiness?.hasAvailableCli === false);
  const engineFailure = Boolean(authFailed || quotaExhausted || noCli || envWarn);
  if (engineFailure) {
    const engineTitle = authFailed ? t('shell.engine_401') : (quotaExhausted ? t('shell.current_engine') : (noCli ? t('shell.undetected_engine') : t('shell.engine_error_alert')));
    const engineDetail = String(envData?.authError || envWarn || t('shell.go_engine_check_connect_switch_engine'));
    issues.push({
      id: 'engine', priority: 1, severity: (authFailed || quotaExhausted || noCli) ? 'blocker' : 'warn',
      title: engineTitle, detail: engineDetail, ctaLabel: t('shell.switch_engine_topbar_repos_topbar'),
      onJump: () => { closeTopbarHealthPopover(); if (!state.envPopoverOpen) appActions.toggleEnvPopover?.(); },
    });
  }

  if (curRepo && state.snap?.repoId === curRepo.id) {
    const prog = countRepoProgress(curRepo);
    if (prog.hasUnreviewedBlocking || prog.blockingCount > 0 || prog.missingIndependentReceiptCount > 0) {
      const missingIndep = Number(prog.missingIndependentReceiptCount || 0);
      const humanDecided = Number(prog.humanDecided ?? prog.decided ?? 0);
      const humanTotal = Number(prog.total || 0);
      const humanPending = Number(prog.humanPending ?? Math.max(0, humanTotal - humanDecided));
      const onlyMissingIndependent = missingIndep > 0 && humanPending === 0;
      const reviewTitle = onlyMissingIndependent
        ? t('shell.stage2_missing_independent_receipts_only', { missing_indep: missingIndep })
        : t('shell.stage_countnum_doc_count_doc_human_review', { count_num: humanPending || prog.blockingCount || prog.unresolvedAnnotations || 1 });
      const reviewDetail = onlyMissingIndependent
        ? t('shell.human_confirmed_round_missing_independent', { approved: humanDecided, total: humanTotal, missing_indep: missingIndep })
        : (missingIndep > 0 ? t('shell.missingindep_doc_count_missing_heterogeneous_independent_review_archive_only_after_complete_advance_dev_and_release_pending_doc_count_requirement_row', { missing_indep: missingIndep }) : t('shell.not_yet_complete_human_review_doc_requirement_row_verify_progress_separate'));
      const onStage2 = state.cleanTab === 'requirements' || state.cleanTab === 'graph';
      issues.push({
        id: 'review', targetStageNum: 2, priority: 2, severity: 'blocker', title: reviewTitle, detail: reviewDetail,
        ctaLabel: onStage2 ? t('shell.action_bar_locate_next_pending_doc') : t('shell.go_stage_review'),
        nextAction: onStage2 ? 'stage2-locate-next-pending-doc' : 'topbar-health-jump-review',
        onJump: () => {
          closeTopbarHealthPopover();
          const reqSt = ensureCleanShellState(state).requirements;
          if (state.cleanTab === 'requirements' && reqSt.subView === 'review') {
            const nxt = appActions.findNextPendingHumanItem?.(state.selectedUid)?.item || null;
            if (nxt) { state._reviewUserSelected = true; state.selectedUid = nxt.uid; state.selectedAnchor = null; state.reviewMode = 'reader'; appActions.renderReviewPanel?.(); return; }
            const coldEl = document.querySelector?.('[data-testid="stage2-cold-review-inline-host"], [data-testid="reader-missing-independent-review-strip"]');
            if (coldEl) { coldEl.scrollIntoView?.({ behavior: 'smooth', block: 'center' }); return; }
          }
          reqSt.subView = 'review';
          appActions.switchCleanTab?.('requirements');
        },
      });
    }
  }

  const lp = state.bootLoaded ? appActions.getEffectiveLifecycleProgress?.() : null;
  const pendingConfirmCount = Number(lp?.threeTruthGate?.pendingConfirmCount || 0);
  const stage4GateIssue = createStage4TopbarHealthIssue({
    state, snap: state.snap, lp, repoId: state.repoId, onClose: closeTopbarHealthPopover, onSwitchTab: appActions.switchCleanTab,
  });
  const reworkStages = Array.isArray(lp?.macroStages)
    ? lp.macroStages.filter(s => s && s.status === 'rework' && !(s.id === 'verify' && stage4GateIssue))
    : [];
  const dualAssets = Array.isArray(state.v8?.dualTrackAssets) ? state.v8.dualTrackAssets : [];
  const publishedRework = dualAssets.filter(a => Number(a?.publishedReturnedCount || 0) > 0 || a?.publishedStatus === 'rework');
  const draftRework = dualAssets.filter(a => Number(a?.draftReturnedCount || 0) > 0 || a?.draftStatus === 'rework');
  if (pendingConfirmCount > 0) {
    const pendingTarget = derivePendingConfirmTargetStage({ state, repoId: state.repoId, lifecycleProgress: lp });
    const targetStageNum = pendingTarget?.targetStageNum || 1;
    const targetTab = pendingTarget?.targetTab || STAGE_NUM_TO_CLEAN_TAB[targetStageNum] || 'dialogue';
    const onTargetStage = resolveCleanTabStageNum(state.cleanTab) === targetStageNum;
    issues.push({
      id: 'pending-confirm', targetStageNum, targetTab, code: 'GLOBAL_REWORK_ALERT', priority: 4.2, severity: 'warn',
      title: t('shell.pending_confirm_revision_pendingconfirmcount', { pending_confirm_count: pendingConfirmCount }),
      detail: getPendingConfirmDetailText(targetStageNum),
      ctaLabel: onTargetStage ? t('shell.action_bar_locate_pending_revision') : getGoStageCtaLabel(targetStageNum),
      nextAction: onTargetStage ? 'other-sessions-pending-confirm-fold' : 'topbar-health-jump-pending-confirm',
      onJump: () => {
        closeTopbarHealthPopover();
        const focusPendingCard = () => {
          if (typeof document === 'undefined') return;
          const elTarget = document.querySelector?.('[data-testid="session-txn-diff-card"], [data-testid="other-sessions-pending-confirm-fold"]');
          if (!elTarget) return;
          if (String(elTarget.tagName || '').toLowerCase() === 'details') elTarget.open = true;
          elTarget.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          elTarget.focus?.();
        };
        const jumpTab = targetStageNum === 3 ? 'orchestration' : (targetStageNum === 1 ? 'dialogue' : targetTab);
        if (onTargetStage) { if (targetStageNum === 1) appActions.switchCleanTab?.('dialogue'); focusPendingCard(); return; }
        appActions.switchCleanTab?.(jumpTab);
        if (typeof queueMicrotask === 'function') queueMicrotask(focusPendingCard); else focusPendingCard();
      },
    });
  }
  if (publishedRework.length > 0) {
    issues.push({
      id: 'rework-published', code: 'GLOBAL_REWORK_ALERT', priority: 4.25, severity: 'warn',
      title: t('shell.stable_track_rework_alert_publishedrework_length', { length: publishedRework.length }),
      detail: t('shell.online_stable_pending_separate_check_colleague'), ctaLabel: t('shell.stable'),
      onJump: () => { closeTopbarHealthPopover(); appActions.switchCleanTab?.('release'); },
    });
  }
  if (draftRework.length > 0) {
    issues.push({
      id: 'rework-draft', code: 'GLOBAL_REWORK_ALERT', priority: 4.25, severity: 'warn',
      title: t('shell.draft_track_rework_alert_draftrework_length', { length: draftRework.length }),
      detail: t('shell.iteration_draft_track_rework_item_draft'), ctaLabel: t('shell.draft'),
      onJump: () => { closeTopbarHealthPopover(); appActions.switchCleanTab?.('release'); },
    });
  }
  if (stage4GateIssue) issues.push(stage4GateIssue);
  if (reworkStages.length > 0 && publishedRework.length === 0 && draftRework.length === 0) {
    const firstStage = reworkStages[0];
    issues.push({
      id: `rework-${firstStage.id}`, code: 'GLOBAL_REWORK_ALERT', priority: 4.25, severity: 'warn',
      title: t('shell.reworkstages_length_count_stage_pending_rework_review', { length: reworkStages.length }),
      detail: String(firstStage.reason || t('shell.upstream_content_updated_check_stage_confirm')), ctaLabel: t('shell.rework'),
      onJump: () => { closeTopbarHealthPopover(); appActions.switchCleanTab?.(MACRO_STAGE_TO_CLEAN_TAB[firstStage.id] || 'requirements'); },
    });
  }

  const ts = state._cleanShell?.tests || null;
  const severeBlockers = Number(ts?.severeBlockerCount ?? state.snap?.testSummary?.severeBlockerCount ?? lp?.threeTruthGate?.severeBlockerCount ?? 0);
  const failedTests = ts?.runStatus === 'failed' || state.snap?.testSummary?.verdict === 'FAIL';
  if (severeBlockers > 0 || failedTests) {
    issues.push({
      id: 'tests', priority: 4, severity: 'blocker',
      title: severeBlockers > 0 ? t('shell.stage_severe_blocker_severeblockers', { severe_blockers: severeBlockers }) : t('shell.stage_verify_failed_item'),
      detail: t('shell.go_stage_failed_details_row_review'), ctaLabel: t('shell.go_stage_topbar_repos_topbar'),
      onJump: () => { closeTopbarHealthPopover(); appActions.switchCleanTab?.('tests'); },
    });
  }

  const guardAlert = evaluateGuardHealthAlert({ state, snap: state.snap, repo: curRepo, repoId: curRepo?.id || state.repoId, isReadOnlyConsumer: Boolean(appActions.isCleanReadOnlyConsumer?.()) });
  if (guardAlert) {
    issues.push({
      ...guardAlert,
      onJump: () => { state.healthPopoverOpen = true; renderTopbarHealthLight(); focusTopbarGuardPanel(document); },
    });
  }

  const vl = state.snap?.versionLock || null;
  if (curRepo && state.snap?.repoId === curRepo.id && vl && (vl.status === 'stale' || Number(vl.issueCount || 0) > 0)) {
    const issueCount = Number(vl.issueCount || 0);
    issues.push({
      id: 'version-lock', priority: 5, severity: 'warn',
      title: issueCount > 0 ? t('shell.version_lock_pending_sync_alignment_issuecount', { issue_count: issueCount }) : t('shell.version_lock'),
      detail: t('shell.doc_and_code_trace_lock_refresh_lock_restore_sync'), ctaLabel: t('shell.sync'),
      onJump: () => { closeTopbarHealthPopover(); appActions.openExecDrawer?.({ actionId: 'version_lock_refresh' }); },
    });
  }

  issues.sort((a, b) => a.priority - b.priority);
  return issues;
}

export function closeTopbarHealthPopover() { state.healthPopoverOpen = false;
  if (typeof document === 'undefined') return;
  const pop = document.getElementById('st-topbar-health-popover');
  const btn = document.getElementById('st-topbar-health-btn');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function renderTopbarHealthLight() {
  if (typeof document === 'undefined') return;
  const isRoConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  syncTopbarVersionBadge(document, { studioVersion: state.studioVersion, isReadOnlyConsumer: isRoConsumer });
  syncRuntimeUpgradeBanner(document, { state, runtimeFreshness: state.runtimeFreshness || state.env?.runtimeFreshness || state.envState?.runtimeFreshness || null, isReadOnlyConsumer: isRoConsumer, onRequestRestart: () => { if (typeof appActions.requestRuntimeRestart === 'function') { void appActions.requestRuntimeRestart(); return; } const rb = document.getElementById('topbarRuntimeRestartBtn'); if (rb && !rb.hidden) rb.click?.(); } });
  const btn = document.getElementById('st-topbar-health-btn');
  const pop = document.getElementById('st-topbar-health-popover');
  if (!btn || !pop) return;

  const wrap = btn.closest?.('.st-topbar-health-wrap') || null;
  if (wrap) wrap.hidden = isRoConsumer;
  if (isRoConsumer) {
    closeTopbarHealthPopover();
    return;
  }

  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const isSyncing = Boolean(!state.bootLoaded || (curRepo && (!state.snap || state.snap.repoId !== curRepo.id)));
  syncTopbarGuardHealthDom(document, state, { isSyncing, apiPost: apiJsonWithSilentCsrf, apiJson, onToast: showStudioToast, onHealthUpdated: () => renderTopbarHealthLight() });
  const issues = isSyncing ? [] : collectTopbarHealthIssues(curRepo);
  const topIssue = issues[0] || null;
  const pendingObs = topIssue
    ? deriveStageObservation({
        cleanTab: state.cleanTab || 'dialogue', state, snap: state.snap, repo: curRepo, repoId: state.repoId,
        lifecycleProgress: (state.bootLoaded ? appActions.getEffectiveLifecycleProgress?.() : null) || state.lifecycleProgress || null,
        globalHealthIssues: issues, isReadOnlyConsumer: Boolean(appActions.isCleanReadOnlyConsumer?.()),
      })
    : null;
  const pendingRestCount = Number(pendingObs?.extraPendingCount || 0);
  const healthState = isSyncing
    ? 'syncing'
    : (!topIssue ? 'ready' : (topIssue.severity === 'blocker' ? 'blocker' : 'warn'));

  btn.dataset.healthState = healthState;
  btn.classList.toggle('is-syncing', healthState === 'syncing');
  btn.classList.toggle('is-ready', healthState === 'ready');
  btn.classList.toggle('is-warn', healthState === 'warn');
  btn.classList.toggle('is-blocker', healthState === 'blocker');
  btn.classList.toggle('is-guide-muted', state.cleanTab === 'guide');
  btn.setAttribute('aria-expanded', String(Boolean(state.healthPopoverOpen)));

  const dot = el('span', null, 'st-topbar-health-dot');
  dot.setAttribute('aria-hidden', 'true');
  const shortLabel = isSyncing || !topIssue
    ? ''
    : (pendingRestCount > 0 ? t('shell.health_pending_multiple_short', { count: pendingRestCount, title: topIssue.title }) : topIssue.title);
  if (shortLabel) {
    btn.replaceChildren(dot, el('span', shortLabel));
  } else {
    btn.replaceChildren(dot);
  }
  const ariaMsg = isSyncing
    ? t('shell.project_health_check')
    : (!topIssue ? t('shell.project_health_none_alert') : t('shell.shortlabel_project_health_total_issues_length_item', { short_label: shortLabel, length: issues.length }));
  btn.setAttribute('aria-label', ariaMsg);
  btn.title = ariaMsg;

  let liveRegion = document.getElementById('st-topbar-health-live');
  if (!liveRegion && wrap) {
    liveRegion = el('span', '', 'st-sr-only');
    liveRegion.id = 'st-topbar-health-live';
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    wrap.append(liveRegion);
  }
  if (liveRegion && liveRegion.dataset.lastAnnounced !== ariaMsg) {
    liveRegion.dataset.lastAnnounced = ariaMsg;
    liveRegion.textContent = ariaMsg;
  }

  pop.hidden = !state.healthPopoverOpen;
  if (!state.healthPopoverOpen) return;

  pop.replaceChildren();
  const head = el('div', null, 'st-topbar-health-popover-head');
  head.append(
    el('span', issues.length > 0 ? t('shell.health_check_and_pending_alert_issues_length', { length: issues.length }) : t('shell.project_health')),
    el('span', healthState === 'ready' ? t('shell.all') : (healthState === 'blocker' ? t('shell.text_topbar_repos_topbar_4') : (healthState === 'warn' ? t('shell.text') : t('shell.syncing_topbar_repos_topbar'))), `st-badge st-badge-${healthState === 'ready' ? 'emerald' : (healthState === 'blocker' ? 'rose' : (healthState === 'warn' ? 'amber' : 'indigo'))}`),
  );
  pop.append(head);

  if (isSyncing) {
    pop.append(el('div', t('shell.in_progress_sync_current_project_status_check'), 'st-topbar-health-empty'));
  } else if (issues.length === 0) {
    pop.append(el('div', t('shell.engine_doc_review_rework_track_verify_version_lock_stage'), 'st-topbar-health-empty'));
  } else {
    const list = el('div', null, 'st-topbar-health-list');
    for (const issue of issues) {
      const row = el('div', null, `st-topbar-health-item is-${issue.severity}`);
      row.setAttribute('data-testid', `topbar-health-item-${issue.id}`);
      const copy = el('div', null, 'st-topbar-health-item-copy');
      copy.append(
        el('div', issue.title, 'st-topbar-health-item-title'),
        el('div', issue.detail),
      );
      const jumpBtn = el('button', issue.ctaLabel, `st-btn st-btn-xs${issue.restartAction ? ' st-runtime-restart-btn' : ''}`);
      jumpBtn.type = 'button';
      jumpBtn.setAttribute('data-testid', `topbar-health-jump-${issue.id}`);
      if (issue.restartAction) { jumpBtn.id = 'topbar-health-restart-btn'; jumpBtn.setAttribute('data-restart-action', '1'); }
      jumpBtn.addEventListener('click', () => issue.onJump());
      row.append(copy, jumpBtn);
      list.append(row);
    }
    pop.append(list);
  }
  syncTopbarGuardHealthDom(document, state, { isSyncing, apiPost: apiJsonWithSilentCsrf, apiJson, onToast: showStudioToast, onHealthUpdated: () => renderTopbarHealthLight() });
}

export function closeTopbarOverflowMenu() {
  state.overflowMenuOpen = false;
  if (typeof document === 'undefined') return;
  const menu = document.getElementById('st-topbar-overflow-menu');
  const btn = document.getElementById('st-topbar-overflow-btn');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function syncTopbarOverflowMenu() {
  if (typeof document === 'undefined') return;
  const menu = document.getElementById('st-topbar-overflow-menu');
  const btn = document.getElementById('st-topbar-overflow-btn');
  if (!menu || !btn) return;
  menu.hidden = !state.overflowMenuOpen;
  btn.setAttribute('aria-expanded', String(Boolean(state.overflowMenuOpen)));
  if (state.overflowMenuOpen) {
    const rect = typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : null;
    const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : (Number(document.documentElement?.clientWidth) || 0);
    const mw = Number(menu.offsetWidth) || 224;
    if (rect && vw > 0 && menu.style) {
      const l = Number(rect.left) || 0;
      const r = Number.isFinite(Number(rect.right)) ? Number(rect.right) : l + (Number(rect.width) || 0);
      const flip = l < 12 || r - mw < 8;
      menu.style.left = flip ? '0' : 'auto'; menu.style.right = flip ? 'auto' : '0';
      if (menu.dataset) menu.dataset.align = flip ? 'start' : 'end';
    }
  }
  const isRoConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const isClean = Boolean(appActions.isCleanShellActive?.());
  const isGuide = isClean ? state.cleanTab === 'guide' : state.tab === 'guide';
  const themeBtn = document.getElementById('st-menu-theme-btn');
  if (themeBtn) {
    const isDark = document.documentElement?.dataset?.theme === 'dark';
    const lbl = themeBtn.querySelector('span');
    if (lbl) lbl.textContent = isDark ? t('shell.switch_light_theme') : t('shell.switch_dark_theme');
  }
  const onboardingBtn = document.getElementById('st-menu-onboarding-btn');
  if (onboardingBtn) onboardingBtn.hidden = isRoConsumer;
  const guideBtn = document.getElementById('st-menu-guide-btn');
  if (guideBtn) guideBtn.classList.toggle('is-active', isGuide);
  const exportBtn = document.getElementById('st-menu-export-report-btn');
  if (exportBtn) exportBtn.hidden = isRoConsumer;
  const metaBtn = document.getElementById('st-menu-repo-meta-btn');
  if (metaBtn) metaBtn.hidden = isRoConsumer || !curRepo;
  const devBtn = document.getElementById('st-menu-devmode-btn');
  if (devBtn) { devBtn.hidden = isRoConsumer; devBtn.classList.toggle('is-active', !isClean); }
  const verEl = document.getElementById('st-menu-studio-version');
  if (verEl) {
    verEl.hidden = isRoConsumer;
    if (!isRoConsumer) verEl.textContent = state.studioVersion ? `Studio v${state.studioVersion}` : t('shell.studio_version');
  }
  const seps = menu.querySelectorAll('.st-topbar-overflow-sep');
  seps.forEach(sep => { sep.hidden = isRoConsumer; });
}
