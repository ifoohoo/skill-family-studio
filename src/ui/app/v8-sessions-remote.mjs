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
// 窄屏伴随视图（IDE 侧栏嵌入模式：5 段式真实状态卡与演示编排遥控台）

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  buildBackendExtraTasks,
  buildBackendSessionsSeed,
  computeTaskFleetBlockers,
  createDefaultTaskFleetState,
} from '../overview-ui.mjs';
import {
  callV1ApiWithFallback,
  computeTrueWindowStats,
  createStatusBadgeNode,
  createStatusDotNode,
} from '../tri-shell-state.mjs';
import {
  MACRO_STAGE_SHORT_LABELS,
  MACRO_STAGE_TO_CLEAN_TAB,
  appActions,
  el,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import {
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import { isCleanReadOnlyConsumer } from './onboarding-shell-mode.mjs';

function humanizeEmbedStatusCopy(raw) {
  return String(raw || '')
    .replace(/待确认[（(]\s*pending_confirm\s*[）)]/gi, t('dialogue.pending_confirm_accept'))
    .replace(/[（(]\s*pending_confirm\s*[）)]/gi, t('dialogue.pending_confirm_accept_ui_1387'))
    .replace(/\bpending_confirm\b/gi, t('dialogue.pending_confirm_accept'));
}

function formatEmbedSessionStatusLabel(rawStatus) {
  const st = String(rawStatus || '').trim().toLowerCase();
  if (st === 'pending_confirm' || st === 'waiting_confirm') return t('dialogue.pending_confirm_accept');
  return t('dialogue.running_ui_1388');
}

export function renderSidebarRemoteStack(host) {
  const nav = state.navState;
  const isDemoStudio = Boolean(isDemoMode && nav?.activeScenario === 'studio');
  host.replaceChildren();

  const exitEmbedToWorkbench = (targetCleanTab = null) => {
    nav.isEmbed = false;
    document.documentElement.dataset.embed = '0';
    if (typeof location !== 'undefined') {
      const u = new URL(location.href);
      u.searchParams.delete('embed');
      history.replaceState(null, '', u);
    }
    if (isDemoMode || !appActions.isCleanShellActive()) {
      nav.activeScreen = 'overview';
      appActions.switchTriViewAndRender('overview');
    } else {
      if (targetCleanTab) state.cleanTab = targetCleanTab;
      appActions.syncCleanModuleTabs();
      appActions.renderTriView();
    }
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  };

  if (!isDemoStudio) {
    // 非演示真实工作区：5 段式真实窄屏伴随视图（零伪造 Batch-4 / 502）
    const roConsumer = isCleanReadOnlyConsumer();
    const lp = appActions.getEffectiveLifecycleProgress?.() || { macroStages: [] };
    const curRepo = state.repos.find(r => r.id === state.repoId) || null;
    const activeName = curRepo ? (curRepo.displayName || curRepo.name) : t('dialogue.unselected_local_project');
    const envData = state.env || state.envState || null;
    const explicitEngineName = appActions.resolveEnvPillEngineText?.(envData) || t('dialogue.auto');
    const curSecTier = nav?.securityTier === 'intranet' ? 'intranet' : 'public';
    const tierLabel = curSecTier === 'intranet' ? t('dialogue.intranet') : t('dialogue.public_auto_redact');
    const envWarn = roConsumer ? '' : (appActions.computeEnvRailWarning?.() || '');
    const isUnconfigured = state.snap?.configStatus === 'unconfigured';

    // 1. 紧凑顶部栏（<= 52px）：项目名 + 打开完整工作台
    const topbar = el('div', null, 'st-embed-companion-topbar');
    const titleGrp = el('div', null, 'st-embed-companion-title-group');
    titleGrp.append(createStatusDotNode(document, envWarn ? 'amber' : 'emerald'));
    const repoLbl = el('strong', activeName, 'st-embed-companion-repo');
    repoLbl.title = activeName;
    titleGrp.append(repoLbl);
    const fsBtn = el('button', t('dialogue.open_workbench'), 'st-btn st-btn-xs');
    fsBtn.type = 'button';
    fsBtn.setAttribute('data-testid', 'sidebar-open-fullscreen-btn');
    fsBtn.addEventListener('click', () => exitEmbedToWorkbench(roConsumer ? 'release' : null));
    topbar.append(titleGrp, fsBtn);
    host.append(topbar);

    // 紧凑五阶段胶囊条
    const embedStrip = el('div', null, 'st-embed-lifecycle-strip');
    embedStrip.setAttribute('data-testid', 'embed-compact-lifecycle-strip');
    for (const st of lp.macroStages || []) {
      const stState = st.status === 'completed' || st.status === 'rework' ? st.status : 'pending';
      const pill = el('button', null, `st-embed-stage-pill is-${stState}`);
      pill.type = 'button';
      pill.setAttribute('data-testid', `embed-macro-stage-${st.id}`);
      pill.setAttribute('data-stage-state', stState);
      pill.title = t('dialogue.st_label_macro_stage_short_labels_st_id_st_id_enter_workbench', { label: st.label || MACRO_STAGE_SHORT_LABELS[st.id] || st.id });
      pill.append(el('span', `${st.symbol || appActions.railStatusSymbol?.(stState) || '○'} ${MACRO_STAGE_SHORT_LABELS[st.id] || st.label || st.id}`));
      pill.addEventListener('click', () => exitEmbedToWorkbench(roConsumer ? 'release' : (MACRO_STAGE_TO_CLEAN_TAB[st.id] || 'dialogue')));
      embedStrip.append(pill);
    }
    host.append(embedStrip);

    // 2. 下一步建议卡
    let nextAdviceTitle = t('dialogue.continue_workbench_current_stage');
    let nextAdviceDesc = t('dialogue.stage_status_sync_workbench_expand_review_test');
    let nextAdviceTab = 'requirements';
    let nextAdviceBtnLabel = t('dialogue.open_workbench');
    const firstRework = (lp.macroStages || []).find(s => s.status === 'rework');
    const firstPending = (lp.macroStages || []).find(s => s.status !== 'completed');
    if (roConsumer) {
      nextAdviceTitle = t('dialogue.open_readonly_run_check_view');
      nextAdviceDesc = t('dialogue.current_change_count_colleague_readonly_protect_workbench_security_published_tool_delivery_ready_status');
      nextAdviceTab = 'release';
      nextAdviceBtnLabel = t('dialogue.open_readonly_workbench');
    } else if (envWarn) {
      nextAdviceTitle = t('dialogue.complete_engine_env_config');
      nextAdviceDesc = envWarn;
      nextAdviceTab = 'dialogue';
      nextAdviceBtnLabel = t('dialogue.go_config_engine');
    } else if (isUnconfigured) {
      nextAdviceTitle = t('dialogue.initialize_dir_trace_config');
      nextAdviceDesc = t('dialogue.current_dir_not_yet_boundary_generate_trace_config');
      nextAdviceTab = 'dialogue';
      nextAdviceBtnLabel = t('dialogue.go_concept_config');
    } else if (firstRework) {
      nextAdviceTab = MACRO_STAGE_TO_CLEAN_TAB[firstRework.id] || 'tests';
      nextAdviceTitle = humanizeEmbedStatusCopy(t('dialogue.change_count_item_firstrework_label_macro_stage_short_labels_firstrework_id_firstrework_id', { label: firstRework.label || MACRO_STAGE_SHORT_LABELS[firstRework.id] || firstRework.id }));
      nextAdviceDesc = humanizeEmbedStatusCopy(firstRework.reason || (lp.reworkReasons && lp.reworkReasons[0]) || t('dialogue.current_stage_item'));
      nextAdviceBtnLabel = t('dialogue.go_change_count');
    } else if (firstPending) {
      nextAdviceTab = MACRO_STAGE_TO_CLEAN_TAB[firstPending.id] || 'requirements';
      const adviceByStage = {
        clarify: [t('dialogue.confirm_acceptance_boundary'), t('dialogue.concept_dialogue_item_boundary_confirm_enter_design'), t('dialogue.enter_concept_dialogue')],
        design: [t('dialogue.complete_requirement_review'), t('dialogue.doc_count_review_story_requirement_graph_confirm'), t('dialogue.enter_requirement_list')],
        build: [t('dialogue.develop_task_session'), t('dialogue.row_collab_session_anchor'), t('dialogue.enter_develop_task')],
        verify: [t('dialogue.run_script_test_none_blind_eval'), t('dialogue.script_complete_blind_eval_verify'), t('dialogue.go_test_blind_eval')],
        release: [t('dialogue.complete_verify_delivery_prepare'), t('dialogue.confirm_all_pass_generate_publish'), t('dialogue.go_trial_publish')],
      };
      const picked = adviceByStage[firstPending.id];
      if (picked) [nextAdviceTitle, nextAdviceDesc, nextAdviceBtnLabel] = picked;
    } else {
      nextAdviceTitle = t('dialogue.all_stage_ready');
      nextAdviceDesc = t('dialogue.concept_design_develop_test_publish');
      nextAdviceTab = 'release';
      nextAdviceBtnLabel = t('dialogue.go_trial_publish');
    }
    const nextCard = el('div', null, 'st-embed-companion-card');
    nextCard.setAttribute('data-testid', 'sidebar-next-step-card');
    const nextHead = el('div', null, 'st-repo-opt-head');
    nextHead.append(el('strong', t('dialogue.next')), createStatusBadgeNode(document, firstRework ? t('dialogue.text_ui_1424') : (firstPending ? t('dialogue.in_progress') : t('dialogue.ready_ui_1426')), firstRework ? 'amber' : (firstPending ? 'indigo' : 'emerald'), { withDot: true }));
    const nextBtn = el('button', nextAdviceBtnLabel, 'st-btn st-btn-primary st-btn-xs');
    nextBtn.type = 'button';
    nextBtn.setAttribute('data-testid', 'embed-next-step-btn');
    nextBtn.addEventListener('click', () => exitEmbedToWorkbench(nextAdviceTab));
    nextCard.append(nextHead, el('div', nextAdviceTitle, 'st-entity-title'), el('div', nextAdviceDesc, 'st-muted-xs'), nextBtn);
    host.append(nextCard);

    // 3. 正在运行的任务（仅真实 runtime plans / realOrchestration sessions）
    const activeSessions = (state.realOrchestration?.sessions || []).filter(s =>
      ['running', 'active', 'in_progress'].includes(String(s.status || '').toLowerCase()),
    );
    const activePlans = (state.runtime?.plans || []).filter(p => !p.isSandbox && p.status === 'in_progress');
    const tasksCard = el('div', null, 'st-embed-companion-card');
    tasksCard.setAttribute('data-testid', 'sidebar-micro-tasks');
    const tHead = el('div', null, 'st-repo-opt-head');
    tHead.append(
      el('strong', t('dialogue.background_row_task')),
      el('span', t('dialogue.background_tasks_count', { count: activeSessions.length + activePlans.length }), 'st-badge st-badge-zinc'),
    );
    tasksCard.append(tHead);
    if (activeSessions.length === 0 && activePlans.length === 0) {
      tasksCard.append(el('div', t('dialogue.current_none_in_progress_run_background_row_task_next_flow_next_background_task'), 'st-muted-xs'));
    } else {
      for (const s of activeSessions.slice(0, 4)) {
        const r = el('div', null, 'list-row');
        if (s.sessionId) r.dataset.sessionId = s.sessionId;
        const sessionTitle = humanizeEmbedStatusCopy(s.displayTitle || s.name || t('dialogue.agent_session'));
        const lbl = el('span', sessionTitle, 'st-primary-title st-embed-task-title');
        lbl.title = sessionTitle;
        r.append(lbl, createStatusBadgeNode(document, formatEmbedSessionStatusLabel(s.status), 'indigo', { withDot: true }));
        tasksCard.append(r);
      }
      for (const p of activePlans.slice(0, 4)) {
        const r = el('div', null, 'list-row');
        if (p.planPath) r.dataset.planPath = p.planPath;
        const planTitle = String(p.displayTitle || p.title || t('dialogue.row_ui_1430'));
        const lbl = el('span', planTitle, 'st-primary-title st-embed-task-title');
        lbl.title = planTitle;
        r.append(lbl, createStatusBadgeNode(document, `${p.percent ?? 0}%`, 'indigo', { withDot: true }));
        tasksCard.append(r);
      }
    }
    host.append(tasksCard);

    // 4. 待处理事项（仅真实告警/锁漂移/审阅驳回/未归属会话）
    const realBlockers = [];
    if (envWarn) realBlockers.push({ label: t('dialogue.engine_plugin_config'), tone: 'amber', severity: t('dialogue.text_ui_0925'), actionLabel: t('dialogue.config'), actionTab: 'dialogue' });
    const vlIssues = Number(state.snap?.versionLock?.issueCount || 0);
    if (state.snap?.versionLock?.status === 'stale' || vlIssues > 0) {
      realBlockers.push({ label: t('dialogue.version_lock_vlissues_1_change_count_pending_sync', { vl_issues: vlIssues || 1 }), tone: 'amber', severity: t('dialogue.todo'), actionLabel: t('dialogue.sync'), actionTab: 'requirements' });
    }
    for (const rawReason of lp.reworkReasons || []) {
      const reason = humanizeEmbedStatusCopy(rawReason);
      if (reason && !realBlockers.some(b => b.label === reason)) {
        realBlockers.push({ label: reason, tone: 'rose', severity: t('dialogue.text_ui_1424'), actionLabel: t('dialogue.change_count_ui_1435'), actionTab: nextAdviceTab || 'tests' });
      }
    }
    const unboundRealCount = (state.realOrchestration?.sessions || []).filter(s => s.poolStatus === 'unbound_pool').length;
    if (unboundRealCount > 0) {
      realBlockers.push({ label: t('dialogue.unboundrealcount_count_explore_session_task', { unbound_real_count: unboundRealCount }), tone: 'indigo', severity: t('dialogue.text_ui_1437'), actionLabel: t('dialogue.text_ui_1438'), actionTab: 'orchestration' });
    }
    const alertsCard = el('div', null, 'st-embed-companion-card');
    alertsCard.setAttribute('data-testid', 'sidebar-micro-fleet-alerts');
    const aHead = el('div', null, 'st-repo-opt-head');
    aHead.append(
      el('strong', t('dialogue.pending_item')),
      createStatusBadgeNode(document, realBlockers.length > 0 ? t('dialogue.realblockers_length_item_todo', { length: realBlockers.length }) : t('dialogue.none_blocked'), realBlockers.length > 0 ? 'amber' : 'emerald', { withDot: true }),
    );
    alertsCard.append(aHead);
    if (realBlockers.length === 0) {
      alertsCard.append(el('div', t('dialogue.current_none_blocked_todo_item'), 'st-muted-xs'));
    } else {
      for (const blk of realBlockers.slice(0, 5)) {
        const r = el('div', null, 'list-row');
        const left = el('span', blk.label);
        left.style.flex = '1 1 auto';
        const right = el('span', null, 'st-graph-controls');
        right.append(createStatusBadgeNode(document, blk.severity || t('dialogue.todo'), blk.tone || 'amber', { withDot: false }));
        if (blk.actionLabel) {
          const actBtn = el('button', `${blk.actionLabel} ›`, 'st-btn st-btn-xs');
          actBtn.type = 'button';
          actBtn.setAttribute('data-testid', 'embed-blocker-action-btn');
          actBtn.addEventListener('click', () => exitEmbedToWorkbench(blk.actionTab || nextAdviceTab));
          right.append(actBtn);
        }
        r.append(left, right);
        alertsCard.append(r);
      }
    }
    host.append(alertsCard);

    // 5. 紧凑底部栏：引擎 | 隐私模式（仅制作者 author 渲染；colleague / locked_consumer 物理零 DOM）
    if (!roConsumer) {
      const footer = el('button', null, 'st-embed-companion-footer');
      footer.type = 'button';
      footer.setAttribute('data-testid', 'embed-companion-env-btn');
      footer.setAttribute('aria-keyshortcuts', 'Meta+Comma');
      footer.setAttribute('aria-label', t('dialogue.engine_config_explicitenginename_tierlabel', { explicit_engine_name: explicitEngineName, tier_label: tierLabel }));
      const grp = el('span', null, 'st-focus-title-row');
      grp.append(createStatusDotNode(document, envWarn ? 'amber' : 'emerald'), el('span', `${explicitEngineName} | ${tierLabel}`));
      footer.append(grp, el('span', '›', 'st-embed-footer-chevron'));
      footer.addEventListener('click', ev => {
        ev.stopPropagation();
        appActions.toggleEnvPopover?.();
      });
      host.append(footer);
    }
    return;
  }

  // 演示模式 (?demo=1&scenario=studio) 保留既有交互式多批编排遥控台以兼容 TC-016
  if (!state._overviewExtra) {
    state._overviewExtra = {
      l3Open: false,
      l3Result: null,
      customizeModalOpen: false,
      taskFleet: createDefaultTaskFleetState('studio_active'),
    };
  }
  const ovExtra = state._overviewExtra;
  const tf = ovExtra.taskFleet || (ovExtra.taskFleet = createDefaultTaskFleetState('studio_active'));
  const blockers = computeTaskFleetBlockers(tf);

  // 0. 嵌入窄栏顶部紧凑阶段三态胶囊（零横溢随行对齐五阶段进度）
  const lp = appActions.getEffectiveLifecycleProgress();
  const embedStrip = el('div', null, 'st-embed-lifecycle-strip');
  embedStrip.setAttribute('data-testid', 'embed-compact-lifecycle-strip');
  for (const st of lp.macroStages || []) {
    const stState = st.status === 'completed' || st.status === 'rework' ? st.status : 'pending';
    const pill = el(
      'span',
      `${st.symbol || appActions.railStatusSymbol(stState)} ${MACRO_STAGE_SHORT_LABELS[st.id] || st.label || st.id}`,
      `st-embed-stage-pill is-${stState}`,
    );
    pill.setAttribute('data-testid', `embed-macro-stage-${st.id}`);
    pill.setAttribute('data-stage-state', stState);
    embedStrip.append(pill);
  }
  host.append(embedStrip);

  // 1. 置顶多智能体告警遥控卡
  const alertOuter = el('div', null, 'bezel-outer');
  const alertInner = el('div', null, 'bezel-inner');
  alertInner.setAttribute('data-testid', 'sidebar-micro-fleet-alerts');
  alertInner.append(el('strong', t('dialogue.session_error_alert')));
  for (const s of tf.sessions) {
    const wStat = computeTrueWindowStats(s.occupancyTokens, s.contextWindowTokens);
    const pct = wStat.trueWindowPercent ?? 0;
    const isHandedOff = s.status === 'handed_off' && Array.isArray(s.childShards) && s.childShards.length > 0;
    if (s.status === 'done' && !isHandedOff) continue;
    if (s.status !== 'error' && pct <= 35 && !isHandedOff) continue;
    const row = el('div', null, 'list-row');
    row.style.marginTop = '6px';
    row.append(el('span', `${s.name} (${s.status === 'error' ? '502' : wStat.displayPercentText})`));
    if (s.status === 'error') {
      const rb = el('button', t('dialogue.x_502_batch'), 'pill-btn primary');
      rb.type = 'button';
      rb.setAttribute('data-testid', `sidebar-retry-502-btn-${s.id}`);
      rb.addEventListener('click', async () => {
        ovExtra._userTouchedFleet = true;
        try {
          await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'retry_502_batch',
                sessionId: s.id,
                sessionsSeed: buildBackendSessionsSeed(tf),
                extraTasks: buildBackendExtraTasks(tf),
                csrfToken: state.csrfToken || null,
              }),
            },
            null,
          );
          s.status = 'done';
          s.errorCode = null;
          appActions.renderTriView();
        } catch (err) {
          showStudioToast(resolveServerMessage(err, 'dialogue.x_502_batch_fail'), { tone: 'warn' });
        }
      });
      row.append(rb);
    } else if (isHandedOff) {
      row.append(el('span', t('dialogue.text_ui_1447'), 'badge badge-neutral'));
    } else if (pct > 35 && s.status !== 'handed_off') {
      const sb = el('button', t('dialogue.x_2_batch'), 'pill-btn primary');
      sb.type = 'button';
      sb.setAttribute('data-testid', `sidebar-split-half-btn-${s.id}`);
      sb.addEventListener('click', async () => {
        ovExtra._userTouchedFleet = true;
        try {
          await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'split_half_redispatch',
                sessionId: s.id,
                taskId: s.taskId || null,
                sessionsSeed: buildBackendSessionsSeed(tf),
                extraTasks: buildBackendExtraTasks(tf),
                csrfToken: state.csrfToken || null,
              }),
            },
            null,
          );
          s.status = 'handed_off';
          const halfOcc = Math.round((Number(s.occupancyTokens) || 39000) / 2);
          s.childShards = [
            { id: `${s.id}a`, label: `↳ ${s.id === 'batch-5' ? 'Batch-5A' : `${s.id}-A`}`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: s.contextWindowTokens || 100000 },
            { id: `${s.id}b`, label: `↳ ${s.id === 'batch-5' ? 'Batch-5B' : `${s.id}-B`}`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: s.contextWindowTokens || 100000 },
          ];
          appActions.renderTriView();
        } catch (err) {
          showStudioToast(resolveServerMessage(err, 'dialogue.fail'), { tone: 'warn' });
        }
      });
      row.append(sb);
    }
    alertInner.append(row);
    if (isHandedOff) {
      for (const ch of s.childShards) {
        const chStat = computeTrueWindowStats(ch.occupancyTokens, ch.contextWindowTokens);
        const chRow = el('div', null, 'list-row');
        chRow.style.marginTop = '4px';
        chRow.style.paddingLeft = '12px';
        chRow.setAttribute('data-testid', `sidebar-split-shard-${ch.id}`);
        chRow.append(
          el('span', ch.label),
          el('span', ch.status === 'done' ? t('dialogue.completed_chstat_displaypercenttext', { display_percent_text: chStat.displayPercentText }) : t('dialogue.running_chstat_displaypercenttext', { display_percent_text: chStat.displayPercentText }), `badge ${ch.status === 'done' ? 'badge-green' : 'badge-neutral'}`),
        );
        alertInner.append(chRow);
      }
    }
  }
  alertOuter.append(alertInner);
  host.append(alertOuter);

  // 2. 窄屏里程碑 Gate 清单
  const taskOuter = el('div', null, 'bezel-outer');
  const taskInner = el('div', null, 'bezel-inner');
  taskInner.setAttribute('data-testid', 'sidebar-micro-tasks');
  taskInner.append(el('strong', t('dialogue.current_ui_1452')));
  for (const task of tf.tasks) {
    const row = el('div', null, 'list-row');
    row.style.marginTop = '6px';
    const isBlocked = task.gateRequired && blockers.releaseBlocked;
    row.append(el('span', task.title), el('span', isBlocked ? t('dialogue.blocked') : (task.status === 'done' ? t('dialogue.approved') : t('dialogue.ready_ui_1454')), `badge ${isBlocked ? 'badge-red' : 'badge-green'}`));
    taskInner.append(row);
  }
  taskOuter.append(taskInner);
  host.append(taskOuter);

  // 3. 打开完整工作台按钮
  const castOuter = el('div', null, 'bezel-outer');
  const castInner = el('div', null, 'bezel-inner');
  castInner.setAttribute('data-testid', 'sidebar-micro-fullscreen-cast');
  const fsBtn = el('button', t('dialogue.open_workbench'), 'pill-btn primary');
  fsBtn.type = 'button';
  fsBtn.style.width = '100%';
  fsBtn.setAttribute('data-testid', 'sidebar-open-fullscreen-btn');
  fsBtn.addEventListener('click', () => exitEmbedToWorkbench());
  castInner.append(fsBtn);
  castOuter.append(castInner);
  host.append(castOuter);
}
