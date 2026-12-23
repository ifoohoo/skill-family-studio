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
// 右侧进展导航栏主渲染器（返工阻塞告警区、四维澄清清单与各模块准出体检单）

import { t, resolveServerMessage } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { createStatusDotNode } from '../tri-shell-state.mjs';
import {
  GUIDE_CHAPTER_META,
  MACRO_STAGE_COMPACT_MAP,
  MACRO_STAGE_TO_CLEAN_TAB,
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  buildFallbackSubpathTrees,
  computeEnvRailWarning,
  ensureGuideRailState,
  getEffectiveLifecycleProgress,
  railStatusSymbol,
} from './clean-rail-progress.mjs';
import {
  formatAssertionNodeLabel,
  navigateToSubpathTarget,
  resolveActiveMicroSubpathId,
  spotlightElement,
} from './clean-rail-navigation.mjs';
import {
  dispatchReturnSampleToAgent,
  normalizeCleanReturnId,
  openCrossRoleReworkDialog,
  registerRailRenderer,
} from './clean-rail-rework.mjs';
import {
  renderColleagueReadonlyRail,
  renderDrawerGuideRail,
} from './clean-rail-modes.mjs';

export function renderCleanRightProgressRail() {
  if (typeof document === 'undefined') return;
  const rail = document.getElementById('cleanRightProgressRail');
  if (!rail) {
    appActions.renderCleanCollabRail?.();
    return;
  }
  appActions.renderCleanCollabRail?.();
  if (!appActions.isCleanShellActive?.()) return;

  const activeClean = state.cleanTab || 'dialogue';
  const roConsumer = appActions.isCleanReadOnlyConsumer();
  document.documentElement.dataset.consumerView = roConsumer ? '1' : '0';
  const isInReviewFocus = activeClean === 'requirements' && ensureCleanShellState(state).requirements.subView === 'review';
  const isEmptyWs = state.repos.length === 0;
  document.documentElement.classList.toggle('is-clean-empty-workspace', isEmptyWs);
  rail.hidden = Boolean(activeClean === 'guide' || isInReviewFocus || isEmptyWs);
  if (rail.hidden) return;
  const activeDrawer = ensureCleanShellState(state).dialogue.activeToolDrawer;
  const isDialogueExclusiveTool = activeClean === 'dialogue' && Boolean(activeDrawer);
  if (isDialogueExclusiveTool && !roConsumer) {
    renderDrawerGuideRail(rail, activeDrawer);
    return;
  }
  const lp = getEffectiveLifecycleProgress();
  if (roConsumer) {
    renderColleagueReadonlyRail(rail, lp);
    return;
  }
  const fbTrees = buildFallbackSubpathTrees();
  const dlg = ensureCleanShellState(state).dialogue;
  const envWarn = computeEnvRailWarning();
  const isUnconfigured = state.snap?.configStatus === 'unconfigured';

  appActions.syncModuleTabStageStates(lp);

  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();

    const subTree = lp.subpathTreesByModule?.[activeClean] || fbTrees[activeClean] || fbTrees.dialogue;
    const reworkStages = (lp.macroStages || []).filter(st => st.status === 'rework');
    const hasUnconfiguredInitItem = Boolean(isUnconfigured && !roConsumer && activeClean !== 'guide');
    const isActionableMicroNode = n => Boolean(n && n.status !== 'completed' && n.status !== 'inactive' && !n.isInformational && !n.isGuideNav);
    const countUnpassedWithChildren = nodesArr => {
      let total = 0;
      for (const n of nodesArr || []) {
        if (isActionableMicroNode(n)) total += 1;
        if (activeClean === 'dialogue' && Array.isArray(n?.children)) {
          for (const sq of n.children) {
            if (isActionableMicroNode(sq)) total += 1;
          }
        }
      }
      return total;
    };
    const unpassedMicroCount = countUnpassedWithChildren(subTree.nodes) + (hasUnconfiguredInitItem ? 1 : 0);
    const slimBlockerCount = reworkStages.length + (envWarn ? 1 : 0) + unpassedMicroCount;

    const slimTrigger = el('button', null, `st-rail-slim-trigger${reworkStages.length > 0 || envWarn ? ' is-warn' : ''}`);
    slimTrigger.type = 'button';
    slimTrigger.setAttribute('data-testid', 'clean-rail-slim-trigger');
    slimTrigger.setAttribute('aria-label', reworkStages.length > 0 ? t('dialogue.reworkstages_length_item_rework_alert_expand', { length: reworkStages.length }) : t('dialogue.complete_slimblockercount_item_expand', { slim_blocker_count: slimBlockerCount }));
    slimTrigger.setAttribute('aria-expanded', String(rail.classList.contains('is-rail-popover-open')));
    slimTrigger.append(
      el('span', reworkStages.length > 0 ? '◉' : (slimBlockerCount === 0 ? '✓' : '○'), 'st-rail-slim-glyph'),
      el('span', String(reworkStages.length > 0 ? reworkStages.length : slimBlockerCount), 'st-rail-slim-count'),
      el('span', t('dialogue.text_ui_0226'), 'st-rail-slim-label'),
      el('span', rail.classList.contains('is-rail-popover-open') ? '▸' : '◂', 'st-rail-slim-arrow'),
    );
    const setRailPopoverOpen = nextOpen => {
      rail.classList.toggle('is-rail-popover-open', nextOpen);
      slimTrigger.setAttribute('aria-expanded', String(nextOpen));
      const arrowEl = slimTrigger.querySelector?.('.st-rail-slim-arrow');
      if (arrowEl) arrowEl.textContent = nextOpen ? '▸' : '◂';
    };
    slimTrigger.addEventListener('click', ev => {
      ev.stopPropagation();
      const nextOpen = !rail.classList.contains('is-rail-popover-open');
      setRailPopoverOpen(nextOpen);
    });
    rail.append(slimTrigger);

    const fullBody = el('div', null, 'st-rail-full-body');

    // 1. Live release badge (v1 stable while v2 draft or release active)
    if (lp.liveReleaseBadge?.hasLiveRelease) {
      const badgeBox = el('div', null, 'st-clean-rail-live-badge');
      badgeBox.setAttribute('data-testid', 'clean-live-release-badge');
      badgeBox.append(el('span', t('dialogue.online_stable_run')));
      if (lp.liveReleaseBadge.versionLabel || lp.liveReleaseBadge.draftIsolated) {
        const subMeta = [
          lp.liveReleaseBadge.versionLabel ? t('dialogue.current_stable_lp_livereleasebadge_versionlabel', { version_label: lp.liveReleaseBadge.versionLabel }) : '',
          lp.liveReleaseBadge.draftIsolated ? t('dialogue.draft_independent_isolate') : '',
        ].filter(Boolean).join(' | ');
        if (subMeta) badgeBox.append(el('span', subMeta, 'st-muted-xs'));
      }
      fullBody.append(badgeBox);
    }

    // 2. Environment pre-entry warning
    if (envWarn) {
      const warnBox = el('div', null, 'st-clean-rail-env-warning');
      warnBox.setAttribute('data-testid', 'clean-rail-env-warning');
      const warnHead = el('strong', null, 'st-focus-title-row');
      warnHead.append(createStatusDotNode(document, 'amber'), el('span', t('dialogue.engine_ready')));
      warnBox.append(warnHead);
      warnBox.append(el('div', envWarn));
      if (!roConsumer) {
        const goBindBtn = el('button', t('dialogue.go_environment_ready_check'), 'st-btn st-btn-xs st-btn-amber');
        goBindBtn.type = 'button';
        goBindBtn.setAttribute('data-testid', 'clean-rail-go-bind-btn');
        goBindBtn.addEventListener('click', () => {
          ensureCleanShellState(state).dialogue.readinessExpanded = true;
          appActions.switchCleanTab('dialogue');
          requestAnimationFrame(() => {
            const target = document.querySelector('[data-testid="clean-preentry-readiness-card"], [data-testid="clean-dialogue-composer-input"], [data-testid="clean-acp-composer-input"]');
            spotlightElement(target);
          });
        });
        warnBox.append(goBindBtn);
      }
      fullBody.append(warnBox);
    }

    // 3. Upper zone: Rework & Blocker Alert Zone (手册页、未建链起点第 ① 步隐藏无上游的退回告警，避免给业务草稿目录施压)
    const hideReworkForColdStart = isUnconfigured && activeClean === 'dialogue';
    if (activeClean !== 'guide' && !hideReworkForColdStart) {
      const macroSec = el('section', null, 'st-clean-rail-section');
      const macroHead = el('div', null, 'st-clean-rail-section-title');
      const macroHeadTools = el('div', null, 'st-graph-controls');
      if (lp.activeTrack === 'draft') {
        macroHeadTools.append(el('span', t('dialogue.v2_draft'), 'st-badge st-badge-zinc'));
      }
      macroHead.append(el('span', t('dialogue.rework_blocked_alert')), macroHeadTools);
      macroSec.append(macroHead);

      const macroList = el('div', null, 'st-clean-macro-strip');
      macroList.setAttribute('data-testid', 'clean-macro-lifecycle-tree');

      const prevReworkMap = state._prevReworkByRepo || (state._prevReworkByRepo = {});
      const repoKey = state.repoId || 'default';
      const prevSet = prevReworkMap[repoKey] || null;
      const nextSet = new Set();
      const newlyFlashedStages = [];
      const reworkAlerts = [];

      for (const st of lp.macroStages || []) {
        const stState = st.status === 'completed' || st.status === 'rework' ? st.status : 'pending';
        const targetTab = MACRO_STAGE_TO_CLEAN_TAB[st.id] || 'dialogue';
        const isActiveStage = st.id === 'design'
          ? (activeClean === 'requirements' || activeClean === 'graph')
          : (activeClean === targetTab);
        const compactMeta = MACRO_STAGE_COMPACT_MAP[st.id] || { num: '', short: st.label || st.id };
        const sym = st.symbol || railStatusSymbol(stState);

        if (stState === 'rework') {
          nextSet.add(st.id);
          const isNewlyRework = Boolean(prevSet && !prevSet.has(st.id));
          if (isNewlyRework) {
            newlyFlashedStages.push(t('dialogue.rail_panel_newly_rework_stage', { stage_num: compactMeta.num, stage_short: compactMeta.short, reason: st.reason || t('dialogue.upstream_review') }));
          }
          const reasonTxt = st.reason || t('dialogue.upstream_review');
          reworkAlerts.push(`${compactMeta.num}${compactMeta.short}：${reasonTxt}`);
          const alertBtn = el(
            'button',
            null,
            `st-rework-alert-row is-rework${isActiveStage ? ' is-active' : ''}${isNewlyRework ? ' is-rework-flash' : ''}`,
          );
          alertBtn.type = 'button';
          alertBtn.setAttribute('data-testid', `macro-stage-${st.id}`);
          alertBtn.setAttribute('data-stage-state', 'rework');
          alertBtn.disabled = roConsumer && targetTab !== 'release';
          alertBtn.append(
            el('span', '◉', 'st-clean-rail-symbol'),
            el('span', `${compactMeta.short}：${reasonTxt}`),
          );
          alertBtn.addEventListener('click', () => {
            if (roConsumer && targetTab !== 'release') return;
            appActions.switchCleanTab(targetTab);
          });
          macroList.append(alertBtn);
        } else {
          const srStage = el('span', `${compactMeta.num} ${sym} ${compactMeta.short}`, `st-sr-only is-${stState}${isActiveStage ? ' is-active' : ''}`);
          srStage.setAttribute('data-testid', `macro-stage-${st.id}`);
          srStage.setAttribute('data-stage-state', stState);
          macroList.append(srStage);
        }
      }
      prevReworkMap[repoKey] = nextSet;

      // P1-2 + pro P1 #2: 退回单严格按 repoKey 隔离读取，杜绝跨仓串线
      const relCleanState = ensureCleanShellState(state).release;
      const openReturns = (
        Array.isArray(relCleanState?.returnSamplesByRepo?.[repoKey])
          ? relCleanState.returnSamplesByRepo[repoKey]
          : []
      ).filter(r => r && !r.resolved && r.status !== 'resolved' && r.status !== 'cancelled');
      for (const ret of openReturns.slice(0, 3)) {
        const retId = String(ret.returnId || ret.id || 'RET');
        const cleanRetId = normalizeCleanReturnId(retId);
        const retRow = el('div', null, 'st-rework-alert-row is-rework st-rework-manual-item');
        retRow.setAttribute('data-testid', `rail-rework-item-${retId}`);
        const retBody = el('div', null, 'st-rework-manual-body');
        retBody.append(
          el('span', t('dialogue.rail_panel_return_upstream', { reason: ret.summary || ret.colleagueNote || t('dialogue.rail_panel_return_reason_fallback') })),
          ...(ret.targetCat ? [el('div', t('dialogue.ret_targetcat', { target_cat: ret.targetCat }), 'st-muted-xs')] : []),
        );
        const retActs = el('div', null, 'st-graph-controls');
        if (!roConsumer && state.writable && typeof appActions.openAnchorCollaborationSession === 'function') {
          const fixMiniBtn = el('button', t('dialogue.text_ui_0237'), 'st-btn st-btn-xs');
          fixMiniBtn.type = 'button';
          fixMiniBtn.setAttribute('data-testid', `rail-rework-fix-btn-${cleanRetId}`);
          fixMiniBtn.setAttribute('data-dispatch', 'exec');
          fixMiniBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            dispatchReturnSampleToAgent(ret, { repoId: state.repoId });
          });
          retActs.append(fixMiniBtn);
        }
        const resolveMiniBtn = el('button', t('dialogue.change_count'), 'st-btn st-btn-xs');
        resolveMiniBtn.type = 'button';
        resolveMiniBtn.disabled = roConsumer;
        resolveMiniBtn.addEventListener('click', async ev => {
          ev.stopPropagation();
          try {
            const res = await apiJsonWithSilentCsrf('/api/studio/return-samples', {
              action: 'resolve',
              repo: state.repoId || undefined,
              returnId: retId,
            });
            if (Array.isArray(res?.returnSamples)) {
              relCleanState.returnSamplesByRepo[repoKey] = res.returnSamples;
            }
            showStudioToast(t('dialogue.rework_change_count'), { tone: 'emerald' });
            await appActions.silentRefreshRepoAndState({ refresh: true });
            renderCleanRightProgressRail();
          } catch (err) {
            showStudioToast(resolveServerMessage(err, 'dialogue.update_rework_status_failed'), { tone: 'warn' });
          }
        });
        retActs.append(resolveMiniBtn);
        retRow.append(el('span', '◉', 'st-clean-rail-symbol'), retBody, retActs);
        macroList.append(retRow);
        reworkAlerts.push(t('dialogue.human_ret_summary_retid', { summary: ret.summary || retId }));
      }

      if (newlyFlashedStages.length > 0) {
        const liveEl = document.getElementById('st-rework-live-announcer');
        if (liveEl) {
          liveEl.textContent = t('dialogue.status_newlyflashedstages_join', { join: newlyFlashedStages.join('；') });
        }
      }

      if (reworkAlerts.length === 0) {
        const stageExtraEntries = activeClean === 'graph'
          ? (lp.subpathTreesByModule?.requirements?.nodes || []).map(n => ({ mod: 'requirements', node: n }))
          : (activeClean === 'requirements'
            ? (lp.subpathTreesByModule?.graph?.nodes || []).map(n => ({ mod: 'graph', node: n }))
            : []);
        const activeEntries = [
          ...(subTree.nodes || []).map(n => ({ mod: activeClean, node: n })),
          ...stageExtraEntries,
        ];
        const activePendingCount = countUnpassedWithChildren(subTree.nodes || []) + (hasUnconfiguredInitItem ? 1 : 0);
        const reworkEntries = activeEntries.filter(e => e?.node && e.node.status === 'rework');
        const activeReworkCount = reworkEntries.length;
        const pendingMacroStages = (lp.macroStages || []).filter(st => st && st.status === 'pending').length;
        if (activeReworkCount > 0) {
          const firstEntry = reworkEntries[0];
          const firstRework = firstEntry.node;
          const detailTxt = firstRework?.reason || firstRework?.label || '';
          const alertJumpBtn = el('button', null, 'st-rework-alert-row is-rework');
          alertJumpBtn.type = 'button';
          alertJumpBtn.setAttribute('data-testid', 'clean-rail-stage-alert-btn');
          alertJumpBtn.title = t('dialogue.go_change_count_alert');
          alertJumpBtn.append(
            el('span', '◉', 'st-clean-rail-symbol'),
            el('span', detailTxt ? t('dialogue.current_stage_activereworkcount_item_alert_detailtxt', { active_rework_count: activeReworkCount, detail_txt: detailTxt }) : t('dialogue.current_stage_activereworkcount_item_alert', { active_rework_count: activeReworkCount })),
          );
          alertJumpBtn.addEventListener('click', () => {
            const targetMod = firstEntry.mod || activeClean;
            const nodeId = firstRework?.id || '';
            if (targetMod && targetMod !== state.cleanTab) {
              appActions.switchCleanTab(targetMod);
              requestAnimationFrame(() => navigateToChecklistTarget(targetMod, nodeId));
            } else {
              navigateToChecklistTarget(targetMod, nodeId);
            }
          });
          macroList.append(alertJumpBtn);
        } else {
          const quietOk = el('div', null, (activePendingCount > 0 || pendingMacroStages > 0) ? 'st-rework-quiet-pending' : 'st-rework-quiet-ok');
          if (activeClean === 'release') {
            quietOk.append(el('span', '✓', 'st-clean-rail-symbol'), el('span', t('dialogue.none_local_rework_item')));
          } else if (activePendingCount > 0 || pendingMacroStages > 0) {
            quietOk.append(el('span', '○', 'st-clean-rail-symbol'), el('span', t('dialogue.none_local_rework_item')));
          } else {
            quietOk.append(el('span', '✓', 'st-clean-rail-symbol'), el('span', t('dialogue.five_stage_pass_none_rework')));
          }
          macroList.append(quietOk);
        }
      } else {
        const srBanner = el('div', reworkAlerts.join('；'), 'st-sr-only st-clean-rail-rework-banner');
        srBanner.setAttribute('data-testid', 'clean-rail-rework-banner');
        macroSec.append(srBanner);
      }

      // P0-4 + BW10-P1-04: 全链路显式跨角色本地返工入口（统一命名「记录本地返工单」）
      if (!roConsumer && activeClean !== 'dialogue') {
        const defaultReworkStage = activeClean === 'release' || activeClean === 'tests'
          ? 'design'
          : (activeClean === 'orchestration' ? 'design' : 'clarify');
        const initReworkBtn = el('button', t('dialogue.record_local_rework_item'), 'st-btn st-btn-xs st-rail-rework-trigger');
        initReworkBtn.type = 'button';
        initReworkBtn.disabled = appActions.isCleanReadOnlyConsumer();
        initReworkBtn.setAttribute('data-testid', 'rail-initiate-rework-btn');
        initReworkBtn.title = t('dialogue.record_local_rework_list_human_copy_handoff_auto');
        initReworkBtn.addEventListener('click', () => {
          openCrossRoleReworkDialog({ defaultStage: defaultReworkStage });
        });
        macroList.append(initReworkBtn);
      }

      macroSec.append(macroList);
      fullBody.append(macroSec);
    }

    // 4. Lower checklist: Exit-criteria Assertions for current active module
    const microSec = el('section', null, 'st-clean-rail-section');
    const microHead = el('div', null, 'st-clean-rail-section-title');
    microHead.append(el('span', activeClean === 'guide' ? t('dialogue.manual') : t('dialogue.text_ui_0251')));
    microSec.append(microHead);

    const microWrap = el('div', null, 'st-clean-rail-list');
    microWrap.setAttribute('data-testid', 'clean-micro-subpath-tree');

    const prependUnconfiguredInitNode = () => {
      if (!isUnconfigured || roConsumer || activeClean === 'guide') return;
      // P1-6: 避免与顶栏唯一「初始化项目配置」主按钮重复同名，右栏仅作核对项状态引导
      const initBtn = el('button', null, 'st-clean-rail-node is-clickable is-pending is-init-guide');
      initBtn.type = 'button';
      initBtn.setAttribute('data-testid', 'micro-subpath-node-init_trace_config');
      initBtn.setAttribute('data-node-state', 'pending');
      const rowHead = el('div', null, 'st-clean-rail-node-head');
      const rowTitle = el('span', null, 'st-clean-rail-node-title');
      rowTitle.append(el('span', '○', 'st-clean-rail-symbol'), el('span', t('dialogue.project_config_initialize')));
      rowHead.append(rowTitle);
      initBtn.append(rowHead);
      initBtn.addEventListener('click', () => {
        navigateToSubpathTarget(activeClean, 'init_trace_config');
      });
      microWrap.append(initBtn);
    };

    if (activeClean === 'dialogue') {
      const allNodes = Array.isArray(subTree.nodes) ? subTree.nodes : [];
      const isClarifyDimId = id => /^[CD][1-4]$/.test(String(id || ''));
      const preflightNodes = allNodes.filter(n => !isClarifyDimId(n.id));
      const dimNodes = allNodes.filter(n => isClarifyDimId(n.id));
      const confirmedDims = dimNodes.filter(d => d.status === 'completed' || d.confirmed).length;
      const remainingCount = Number.isFinite(Number(subTree.remainingQuestionsCount))
        ? Number(subTree.remainingQuestionsCount)
        : Math.max(0, 4 - confirmedDims);

      const resolveDimX = () => {
        const focused = dlg.focusedClarifyDimId;
        if (focused && /^[CD]([1-4])$/.test(focused)) return Number(focused.slice(1));
        const reworkDim = dimNodes.find(d => d.status === 'rework');
        if (reworkDim) return Number(reworkDim.id.slice(1));
        const pendingDim = dimNodes.find(d => d.status !== 'completed');
        if (pendingDim) return Number(pendingDim.id.slice(1));
        return dimNodes.length > 0 ? 4 : 1;
      };

      const renderClarifyHdrContent = (hdrNode, dimIdx) => {
        hdrNode.replaceChildren();
        if (remainingCount === 0) {
          hdrNode.append(
            el('span', t('dialogue.acceptance_all_confirm')),
            document.createTextNode(' '),
            el('span', '(4/4)', 'st-clean-rail-nowrap'),
          );
        } else {
          hdrNode.textContent = t('dialogue.dimidx_4_confirmed_confirmeddims_4_remainingcount', { dim_idx: dimIdx, confirmed_dims: confirmedDims, remaining_count: remainingCount });
        }
      };
      const clarifyHdr = el('div', null, 'st-clean-rail-subhead st-clean-clarify-header');
      renderClarifyHdrContent(clarifyHdr, resolveDimX());
      clarifyHdr.setAttribute('data-testid', 'clean-clarify-remaining-header');

      const curRepoObjForRail = state.repos.find(r => r.id === state.repoId) || null;
      const curRepoKeyForRail = state.repoId || 'default';
      const ovForRail = state.snap?.unconfiguredOverview || null;
      const treeEntriesForRail = Array.isArray(dlg.treeByRepo?.[curRepoKeyForRail]?.entries)
        ? dlg.treeByRepo[curRepoKeyForRail].entries
        : (Array.isArray(dlg.treeByRepo?.[curRepoKeyForRail]) ? dlg.treeByRepo[curRepoKeyForRail] : []);
      const hasCodeAssetsForRail = Boolean(
        (Array.isArray(ovForRail?.scripts) && ovForRail.scripts.length > 0)
        || curRepoObjForRail?.hasSrcFiles
        || treeEntriesForRail.some(e => e?.category === 'code' || /\.(?:mjs|js|ts|py|sh|java|go|rs)$/i.test(String(e?.path || e?.relPath || e?.name || ''))),
      );
      const isPureBusinessUnconfigured = Boolean(isUnconfigured && ovForRail && !hasCodeAssetsForRail);

      let preflightTargetHost = microWrap;
      if (preflightNodes.length > 0 || (isUnconfigured && !roConsumer)) {
        if (isPureBusinessUnconfigured) {
          const engFold = el('details', null, 'st-clean-rail-eng-fold');
          engFold.setAttribute('data-testid', 'clean-rail-eng-fold');
          engFold.append(el('summary', t('dialogue.config_engine_check'), 'st-clean-rail-subhead st-clean-rail-eng-summary'));
          const engBody = el('div', null, 'st-clean-rail-list');
          engFold.append(engBody);
          microWrap.append(engFold);
          preflightTargetHost = engBody;
        } else {
          microWrap.append(el('div', t('dialogue.environment_config_ready'), 'st-clean-rail-subhead'));
        }
        if (isUnconfigured && !roConsumer && activeClean !== 'guide') {
          const initBtn = el('button', null, 'st-clean-rail-node is-clickable is-pending is-init-guide');
          initBtn.type = 'button';
          initBtn.setAttribute('data-testid', 'micro-subpath-node-init_trace_config');
          initBtn.setAttribute('data-node-state', 'pending');
          const rowHead = el('div', null, 'st-clean-rail-node-head');
          const rowTitle = el('span', null, 'st-clean-rail-node-title');
          rowTitle.append(el('span', '○', 'st-clean-rail-symbol'), el('span', t('dialogue.project_config_initialize')));
          rowHead.append(rowTitle);
          initBtn.append(rowHead);
          initBtn.addEventListener('click', () => {
            navigateToSubpathTarget(activeClean, 'init_trace_config');
          });
          preflightTargetHost.append(initBtn);
        }
      }
      const activeDlgSub = dlg.focusedClarifyDimId || state._activeSubpathByModule?.dialogue || null;
      const orderedDialogueNodes = [...preflightNodes, ...dimNodes];
      let insertedClarifyHdr = false;
      for (const node of orderedDialogueNodes) {
        const isDim = isClarifyDimId(node.id);
        if (isDim && !insertedClarifyHdr) {
          insertedClarifyHdr = true;
          microWrap.append(clarifyHdr);
        }
        const nState = node.status === 'completed' || node.status === 'rework' || node.status === 'inactive' ? node.status : 'pending';
        const isDlgCur = activeDlgSub === node.id;
        const nodeBtn = el('button', null, `st-clean-rail-node is-clickable is-${nState}${isDlgCur ? ' is-active' : ''}`);
        nodeBtn.type = 'button';
        nodeBtn.setAttribute('data-testid', isDim ? `clarify-dim-${node.id}` : `micro-subpath-node-${node.id}`);
        nodeBtn.setAttribute('data-node-state', nState);
        if (isDim) nodeBtn.setAttribute('data-dim-state', nState);

        const rowHead = el('div', null, 'st-clean-rail-node-head');
        const rowTitle = el('span', null, 'st-clean-rail-node-title');
        rowTitle.append(el('span', node.symbol || railStatusSymbol(nState), 'st-clean-rail-symbol'), el('span', node.label || node.id));
        rowHead.append(rowTitle);
        nodeBtn.append(rowHead);

        if (nState === 'rework' && (node.reason || node.reworkReason)) {
          nodeBtn.append(el('div', node.reason || node.reworkReason, 'st-clean-rail-reason'));
        } else if (isDim && node.conclusion) {
          nodeBtn.append(el('div', node.conclusion, 'st-clean-rail-conclusion'));
        }

        nodeBtn.addEventListener('click', () => {
          if (isDim) {
            dlg.focusedClarifyDimId = node.id;
            renderClarifyHdrContent(clarifyHdr, Number(node.id.slice(1)) || resolveDimX());
          }
          state._activeSubpathByModule = state._activeSubpathByModule || {};
          state._activeSubpathByModule.dialogue = node.id;
          microWrap.querySelectorAll('.st-clean-rail-node.is-active').forEach(x => x.classList.remove('is-active'));
          nodeBtn.classList.add('is-active');
          navigateToSubpathTarget('dialogue', node.id);
        });
        (isDim ? microWrap : preflightTargetHost).append(nodeBtn);

        if (isDim && Array.isArray(node.children) && node.children.length > 0) {
          const sqList = el('div', null, 'st-clean-rail-subq-list');
          for (const sq of node.children) {
            const sqState = sq.status === 'completed' || sq.status === 'rework' ? sq.status : 'pending';
            const sqBtn = el('button', null, `st-clean-rail-subq-node is-clickable is-${sqState}`);
            sqBtn.type = 'button';
            sqBtn.setAttribute('data-testid', `clarify-subq-${sq.id}`);
            sqBtn.setAttribute('data-node-state', sqState);
            const sqHead = el('div', null, 'st-clean-rail-node-title');
            sqHead.append(el('span', sq.symbol || railStatusSymbol(sqState), 'st-clean-rail-symbol'), el('span', sq.label || sq.question || sq.id));
            sqBtn.append(sqHead);
            if (sqState === 'rework' && (sq.reason || sq.reworkReason)) {
              sqBtn.append(el('div', sq.reason || sq.reworkReason, 'st-clean-rail-reason'));
            }
            sqBtn.addEventListener('click', () => {
              dlg.focusedClarifyDimId = node.id;
              renderClarifyHdrContent(clarifyHdr, Number(node.id.slice(1)) || resolveDimX());
              navigateToSubpathTarget('dialogue', node.id);
            });
            sqList.append(sqBtn);
          }
          microWrap.append(sqList);
        }
      }

      const hasUncommittedClarifyDraft = Boolean(
        dlg.clarifyTreeDraft
        || dimNodes.some(d => d.status === 'rework' || Boolean(d.conclusion) || (Array.isArray(d.children) && d.children.length > 0)),
      );
      if (hasUncommittedClarifyDraft && !roConsumer) {
        const abandonBtn = el('button', t('dialogue.discard'), 'st-btn st-btn-xs');
        abandonBtn.type = 'button';
        abandonBtn.disabled = !state.writable;
        abandonBtn.setAttribute('data-testid', 'clean-abandon-clarify-btn');
        abandonBtn.addEventListener('click', async () => {
          try {
            await apiJsonWithSilentCsrf('/api/studio/explore/abandon-clarify', {
              repo: state.repoId || null,
              sessionId: dlg.activeSessionId || null,
            });
            dlg.clarifyTreeDraft = null;
            dlg.focusedClarifyDimId = null;
            await appActions.silentRefreshRepoAndState({ refresh: true, includeSession: true });
            appActions.renderCleanShell();
            showStudioToast(t('dialogue.discard_draft_retained_history_dialogue_record'), { tone: 'emerald' });
          } catch (err) {
            showStudioToast(resolveServerMessage(err, 'dialogue.discard_draft_failed'), { tone: 'warn' });
          }
        });
        microWrap.append(abandonBtn);
      }
    } else {
      prependUnconfiguredInitNode();
      const guideRail = activeClean === 'guide' ? ensureGuideRailState() : null;
      const activeGuideId = guideRail ? (guideRail.activeChapterId || GUIDE_CHAPTER_META[0].id) : null;
      const activeMicroId = activeClean === 'guide' ? activeGuideId : resolveActiveMicroSubpathId(activeClean);
      const subNodesList = subTree.nodes || [];
      for (let nodeIdx = 0; nodeIdx < subNodesList.length; nodeIdx += 1) {
        const node = subNodesList[nodeIdx];
        const nState = node.status === 'completed' || node.status === 'rework' || node.status === 'inactive' ? node.status : 'pending';
        const isGuideNode = activeClean === 'guide' && Boolean(node.targetId);
        const isReadOnlyInactive = !isGuideNode && (nState === 'inactive' || Boolean(node.isInformational));
        const isCur = activeMicroId === node.id;
        const assertionLabel = formatAssertionNodeLabel(activeClean, node, fbTrees);
        // P1-4: 不可点/免检/生效后条款渲染为 disabled 只读 button，不挂 is-clickable，彻底移除误导性右侧 > 箭头
        const btn = el(
          'button',
          null,
          isGuideNode
            ? `st-clean-rail-node is-clickable is-guide-nav${isCur ? ' is-active' : ''}`
            : (isReadOnlyInactive
              ? `st-clean-rail-node is-readonly-info is-${nState}`
              : `st-clean-rail-node is-clickable is-${nState}${isCur ? ' is-active' : ''}`),
        );
        btn.type = 'button';
        if (isReadOnlyInactive) btn.disabled = true;
        btn.setAttribute('data-testid', `micro-subpath-node-${node.id}`);
        if (!isGuideNode) btn.setAttribute('data-node-state', nState);
        btn.setAttribute('aria-label', isGuideNode ? t('dialogue.assertionlabel', { assertion_label: assertionLabel }) : (nState === 'completed' ? t('dialogue.rail_panel_node_aria_completed', { label: assertionLabel }) : (nState === 'inactive' ? t('dialogue.rail_panel_node_aria_inactive', { label: assertionLabel }) : t('dialogue.rail_panel_node_aria_pending', { label: assertionLabel }))));
        const rowHead = el('div', null, 'st-clean-rail-node-head');
        const rowTitle = el('span', null, 'st-clean-rail-node-title');
        const guideNumPrefix = isGuideNode
          ? (/^[一二三四五六七八九十]+、/.test(assertionLabel) ? '' : `${nodeIdx + 1}.`)
          : (node.symbol || railStatusSymbol(nState));
        if (guideNumPrefix) {
          rowTitle.append(el('span', guideNumPrefix, 'st-clean-rail-symbol'));
        }
        rowTitle.append(el('span', assertionLabel));
        rowHead.append(rowTitle);
        if (isCur && !isReadOnlyInactive) {
          rowHead.append(el('span', t('dialogue.current'), 'st-clean-rail-here-pill st-sr-only'));
        }
        btn.append(rowHead);
        if (!isGuideNode && nState === 'rework' && (node.reason || node.reworkReason)) {
          btn.append(el('div', node.reason || node.reworkReason, 'st-clean-rail-reason'));
        }
        if (!isReadOnlyInactive) {
          btn.addEventListener('click', () => {
            setRailPopoverOpen(false);
            if (isGuideNode) {
              const gs = ensureGuideRailState();
              gs.visitedIds[node.id] = true;
              gs.activeChapterId = node.id;
              const secEl = document.getElementById(node.targetId);
              spotlightElement(secEl);
              renderCleanRightProgressRail();
              return;
            }
            state._activeSubpathByModule = state._activeSubpathByModule || {};
            state._activeSubpathByModule[activeClean] = node.id;
            microWrap.querySelectorAll('.st-clean-rail-node.is-active').forEach(x => x.classList.remove('is-active'));
            btn.classList.add('is-active');
            navigateToSubpathTarget(activeClean, node.id);
          });
        }
        microWrap.append(btn);
      }
    }

    microSec.append(microWrap);
    fullBody.append(microSec);
    rail.append(fullBody);
  }, { doc: document });

  const activeNode = rail.querySelector('.st-clean-rail-node.is-active, .st-clean-rail-subq-node.is-active');
  if (activeNode && rail.scrollHeight > rail.clientHeight && typeof activeNode.getBoundingClientRect === 'function') {
    const railRect = rail.getBoundingClientRect();
    const nodeRect = activeNode.getBoundingClientRect();
    const viewBottom = typeof window !== 'undefined' && window.innerHeight ? Math.min(railRect.bottom, window.innerHeight) : railRect.bottom;
    if (nodeRect.bottom > viewBottom) {
      rail.scrollTop += (nodeRect.bottom - viewBottom + 12);
    } else if (nodeRect.top < railRect.top) {
      rail.scrollTop -= (railRect.top - nodeRect.top + 12);
    }
  }
}

registerRailRenderer(renderCleanRightProgressRail);
