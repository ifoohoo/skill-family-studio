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
    .replace(/待确认[（(]\s*pending_confirm\s*[）)]/gi, '待确认采纳')
    .replace(/[（(]\s*pending_confirm\s*[）)]/gi, '（待确认采纳）')
    .replace(/\bpending_confirm\b/gi, '待确认采纳');
}

function formatEmbedSessionStatusLabel(rawStatus) {
  const st = String(rawStatus || '').trim().toLowerCase();
  if (st === 'pending_confirm' || st === 'waiting_confirm') return '待确认采纳';
  return '运行中';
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
    const activeName = curRepo ? (curRepo.displayName || curRepo.name) : '未选择本地项目';
    const envData = state.env || state.envState || null;
    const explicitEngineName = appActions.resolveEnvPillEngineText?.(envData) || '自动';
    const curSecTier = nav?.securityTier === 'intranet' ? 'intranet' : 'public';
    const tierLabel = curSecTier === 'intranet' ? '内网直连' : '公网自动脱敏';
    const envWarn = roConsumer ? '' : (appActions.computeEnvRailWarning?.() || '');
    const isUnconfigured = state.snap?.configStatus === 'unconfigured';

    // 1. 紧凑顶部栏（<= 52px）：项目名 + 打开完整工作台
    const topbar = el('div', null, 'st-embed-companion-topbar');
    const titleGrp = el('div', null, 'st-embed-companion-title-group');
    titleGrp.append(createStatusDotNode(document, envWarn ? 'amber' : 'emerald'));
    const repoLbl = el('strong', activeName, 'st-embed-companion-repo');
    repoLbl.title = activeName;
    titleGrp.append(repoLbl);
    const fsBtn = el('button', '打开完整工作台', 'st-btn st-btn-xs');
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
      pill.title = `${st.label || MACRO_STAGE_SHORT_LABELS[st.id] || st.id}（点击进入完整工作台）`;
      pill.append(el('span', `${st.symbol || appActions.railStatusSymbol?.(stState) || '○'} ${MACRO_STAGE_SHORT_LABELS[st.id] || st.label || st.id}`));
      pill.addEventListener('click', () => exitEmbedToWorkbench(roConsumer ? 'release' : (MACRO_STAGE_TO_CLEAN_TAB[st.id] || 'dialogue')));
      embedStrip.append(pill);
    }
    host.append(embedStrip);

    // 2. 下一步建议卡
    let nextAdviceTitle = '继续在工作台推进当前阶段';
    let nextAdviceDesc = '各阶段状态已实时同步，可在完整工作台展开细节审阅或测试。';
    let nextAdviceTab = 'requirements';
    let nextAdviceBtnLabel = '打开完整工作台';
    const firstRework = (lp.macroStages || []).find(s => s.status === 'rework');
    const firstPending = (lp.macroStages || []).find(s => s.status !== 'completed');
    if (roConsumer) {
      nextAdviceTitle = '打开只读日常运行与核对视图';
      nextAdviceDesc = '当前处于同事只读保护模式，可在完整工作台安全使用已发布工具或查阅交付就绪状态。';
      nextAdviceTab = 'release';
      nextAdviceBtnLabel = '打开只读工作台';
    } else if (envWarn) {
      nextAdviceTitle = '先完成执行引擎与环境配置';
      nextAdviceDesc = envWarn;
      nextAdviceTab = 'dialogue';
      nextAdviceBtnLabel = '前往配置引擎';
    } else if (isUnconfigured) {
      nextAdviceTitle = '初始化目录追溯配置';
      nextAdviceDesc = '当前目录尚未建链，建议先梳理目标边界并生成追溯配置。';
      nextAdviceTab = 'dialogue';
      nextAdviceBtnLabel = '前往构想与配置';
    } else if (firstRework) {
      nextAdviceTab = MACRO_STAGE_TO_CLEAN_TAB[firstRework.id] || 'tests';
      nextAdviceTitle = humanizeEmbedStatusCopy(`处理待修正项：${firstRework.label || MACRO_STAGE_SHORT_LABELS[firstRework.id] || firstRework.id}`);
      nextAdviceDesc = humanizeEmbedStatusCopy(firstRework.reason || (lp.reworkReasons && lp.reworkReasons[0]) || '当前阶段存在待重检或未解决条目。');
      nextAdviceBtnLabel = '前往处理';
    } else if (firstPending) {
      nextAdviceTab = MACRO_STAGE_TO_CLEAN_TAB[firstPending.id] || 'requirements';
      const adviceByStage = {
        clarify: ['确认四维业务目标与验收边界', '补全构想对话中的四项核心边界确认后进入设计。', '进入构想与对话'],
        design: ['完成需求拆解与图文审阅', '逐篇审阅故事、需求与图谱并签收确认。', '进入需求清单'],
        build: ['跟进开发任务与会话绑定', '查看真实执行计划树并与协作会话关联。', '进入开发与任务'],
        verify: ['运行脚本测试与无小抄盲测', '跑通冒烟/全套脚本并完成盲测校验清零。', '前往测试与盲测'],
        release: ['完成准出核验与交付准备', '确认全部门禁通过后生成分享包或发布。', '前往试用与发布'],
      };
      const picked = adviceByStage[firstPending.id];
      if (picked) [nextAdviceTitle, nextAdviceDesc, nextAdviceBtnLabel] = picked;
    } else {
      nextAdviceTitle = '全部阶段已就绪';
      nextAdviceDesc = '构想、设计、开发、测试与发布门禁均已满足，可放心使用或打包分享。';
      nextAdviceTab = 'release';
      nextAdviceBtnLabel = '前往试用与发布';
    }
    const nextCard = el('div', null, 'st-embed-companion-card');
    nextCard.setAttribute('data-testid', 'sidebar-next-step-card');
    const nextHead = el('div', null, 'st-repo-opt-head');
    nextHead.append(el('strong', '下一步建议'), createStatusBadgeNode(document, firstRework ? '待修正' : (firstPending ? '推进中' : '已就绪'), firstRework ? 'amber' : (firstPending ? 'indigo' : 'emerald'), { withDot: true }));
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
      el('strong', '后台执行任务'),
      el('span', `${activeSessions.length + activePlans.length} 项`, 'st-badge st-badge-zinc'),
    );
    tasksCard.append(tHead);
    if (activeSessions.length === 0 && activePlans.length === 0) {
      tasksCard.append(el('div', '当前无正在运行的后台执行任务；上方“下一步建议”是流程的下一步，不是后台任务。', 'st-muted-xs'));
    } else {
      for (const s of activeSessions.slice(0, 4)) {
        const r = el('div', null, 'list-row');
        if (s.sessionId) r.dataset.sessionId = s.sessionId;
        const lbl = el('span', humanizeEmbedStatusCopy(s.displayTitle || s.name || '活跃智能体会话'), 'st-primary-title');
        lbl.style.flex = '1 1 0%';
        lbl.style.minWidth = '0';
        lbl.style.overflow = 'hidden';
        lbl.style.textOverflow = 'ellipsis';
        lbl.style.whiteSpace = 'nowrap';
        r.append(lbl, createStatusBadgeNode(document, formatEmbedSessionStatusLabel(s.status), 'indigo', { withDot: true }));
        tasksCard.append(r);
      }
      for (const p of activePlans.slice(0, 4)) {
        const r = el('div', null, 'list-row');
        if (p.planPath) r.dataset.planPath = p.planPath;
        const lbl = el('span', p.displayTitle || p.title || '活跃执行计划', 'st-primary-title');
        lbl.style.flex = '1 1 0%';
        lbl.style.minWidth = '0';
        lbl.style.overflow = 'hidden';
        lbl.style.textOverflow = 'ellipsis';
        lbl.style.whiteSpace = 'nowrap';
        r.append(lbl, createStatusBadgeNode(document, `${p.percent ?? 0}%`, 'indigo', { withDot: true }));
        tasksCard.append(r);
      }
    }
    host.append(tasksCard);

    // 4. 待处理事项（仅真实告警/锁漂移/审阅驳回/未归属会话）
    const realBlockers = [];
    if (envWarn) realBlockers.push({ label: '执行引擎或核心扩展待配置', tone: 'amber', severity: '阻断', actionLabel: '去配置', actionTab: 'dialogue' });
    const vlIssues = Number(state.snap?.versionLock?.issueCount || 0);
    if (state.snap?.versionLock?.status === 'stale' || vlIssues > 0) {
      realBlockers.push({ label: `版本锁存在 ${vlIssues || 1} 处漂移待同步`, tone: 'amber', severity: '待办', actionLabel: '去同步', actionTab: 'requirements' });
    }
    for (const rawReason of lp.reworkReasons || []) {
      const reason = humanizeEmbedStatusCopy(rawReason);
      if (reason && !realBlockers.some(b => b.label === reason)) {
        realBlockers.push({ label: reason, tone: 'rose', severity: '待修正', actionLabel: '去处理', actionTab: nextAdviceTab || 'tests' });
      }
    }
    const unboundRealCount = (state.realOrchestration?.sessions || []).filter(s => s.poolStatus === 'unbound_pool').length;
    if (unboundRealCount > 0) {
      realBlockers.push({ label: `${unboundRealCount} 个探索会话待绑定到任务`, tone: 'indigo', severity: '建议', actionLabel: '去绑定', actionTab: 'orchestration' });
    }
    const alertsCard = el('div', null, 'st-embed-companion-card');
    alertsCard.setAttribute('data-testid', 'sidebar-micro-fleet-alerts');
    const aHead = el('div', null, 'st-repo-opt-head');
    aHead.append(
      el('strong', '待处理事项'),
      createStatusBadgeNode(document, realBlockers.length > 0 ? `${realBlockers.length} 项待办` : '无阻塞', realBlockers.length > 0 ? 'amber' : 'emerald', { withDot: true }),
    );
    alertsCard.append(aHead);
    if (realBlockers.length === 0) {
      alertsCard.append(el('div', '当前无阻塞待办事项', 'st-muted-xs'));
    } else {
      for (const blk of realBlockers.slice(0, 5)) {
        const r = el('div', null, 'list-row');
        const left = el('span', blk.label);
        left.style.flex = '1 1 auto';
        const right = el('span', null, 'st-graph-controls');
        right.append(createStatusBadgeNode(document, blk.severity || '待办', blk.tone || 'amber', { withDot: false }));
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
      footer.setAttribute('aria-label', `执行引擎配置：${explicitEngineName} | ${tierLabel}`);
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
  alertInner.append(el('strong', '置顶会话异常与高水位告警'));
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
      const rb = el('button', '502 单批重发', 'pill-btn primary');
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
          showStudioToast(err?.message || '502 单批重发失败', { tone: 'warn' });
        }
      });
      row.append(rb);
    } else if (isHandedOff) {
      row.append(el('span', '已拆半派发', 'badge badge-neutral'));
    } else if (pct > 35 && s.status !== 'handed_off') {
      const sb = el('button', '按写集拆半重派 (2 子批次)', 'pill-btn primary');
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
          showStudioToast(err?.message || '拆半重派持久化失败', { tone: 'warn' });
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
          el('span', ch.status === 'done' ? `已完成 | ${chStat.displayPercentText}` : `运行中 | ${chStat.displayPercentText}`, `badge ${ch.status === 'done' ? 'badge-green' : 'badge-neutral'}`),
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
  taskInner.append(el('strong', '当前里程碑门禁'));
  for (const t of tf.tasks) {
    const row = el('div', null, 'list-row');
    row.style.marginTop = '6px';
    const isBlocked = t.gateRequired && blockers.releaseBlocked;
    row.append(el('span', t.title), el('span', isBlocked ? '受阻待清零' : (t.status === 'done' ? '已通过' : '就绪'), `badge ${isBlocked ? 'badge-red' : 'badge-green'}`));
    taskInner.append(row);
  }
  taskOuter.append(taskInner);
  host.append(taskOuter);

  // 3. 打开完整工作台按钮
  const castOuter = el('div', null, 'bezel-outer');
  const castInner = el('div', null, 'bezel-inner');
  castInner.setAttribute('data-testid', 'sidebar-micro-fullscreen-cast');
  const fsBtn = el('button', '打开完整工作台', 'pill-btn primary');
  fsBtn.type = 'button';
  fsBtn.style.width = '100%';
  fsBtn.setAttribute('data-testid', 'sidebar-open-fullscreen-btn');
  fsBtn.addEventListener('click', () => exitEmbedToWorkbench());
  castInner.append(fsBtn);
  castOuter.append(castInner);
  host.append(castOuter);
}
