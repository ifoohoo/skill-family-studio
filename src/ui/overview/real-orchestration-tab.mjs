// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 真实项目工作台子页签：真实业务里程碑与多宿主主/子会话双向编排

import {
  computeDisambiguatedLabels,
  formatEntityHoverTooltip,
  humanizeModelLabel,
  humanizeSessionDuty,
  stripLeadingMachineIdPrefix,
  summarizePathsByCapability,
} from '../../human-semantic-summary.mjs';
import {
  callV1ApiWithFallback,
  computeTrueWindowStats,
} from '../tri-shell-state.mjs';
import {
  createDom,
  formatHostDisplayName,
  formatSignalBadgeLabel,
  formatTokenShort,
  getDefaultFetch,
  getRealOrchSelection,
  getSessionStatusMeta,
  getTaskStatusMeta,
  sanitizeRealInspectorCopy,
} from './shared.mjs';

export function renderRealOrchestrationSubTab(doc, state, navState, orchData, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const selState = getRealOrchSelection(state);

  const root = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  root.setAttribute('data-testid', 'real-repo-orchestration-view');

  const milestones = Array.isArray(orchData?.milestones) ? orchData.milestones : [];
  const tasks = Array.isArray(orchData?.tasks) ? orchData.tasks : [];
  const rawSessions = Array.isArray(orchData?.sessions) ? orchData.sessions : [];
  const bindings = Array.isArray(orchData?.bindings) ? orchData.bindings : [];
  const unboundIdsSet = new Set(Array.isArray(orchData?.unboundSessionIds) ? orchData.unboundSessionIds : []);
  const sessions = rawSessions.filter(s => s && s.poolStatus !== 'archived' && s.status !== 'archived');
  const isOrchEmpty = Boolean(orchData && tasks.length === 0 && sessions.length === 0 && milestones.length === 0);

  const topHead = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div');
  hLeft.append(
    mk('strong', '真实业务里程碑与智能体分工协作'),
    ...(!isOrchEmpty
      ? [mk('div', '点击左侧开发任务可高亮右侧关联会话，点击右侧会话可反向高亮所属任务（再次点击取消高亮）。', 'st-muted-xs')]
      : []),
  );
  topHead.append(hLeft);

  if (selState.selectedTaskId || selState.selectedSessionId) {
    topHead.append(
      testBtn('清除筛选高亮', 'real-orch-clear-filter-btn', 'pill-btn', () => {
        selState.selectedTaskId = null;
        selState.selectedSessionId = null;
        onStateChange();
      }),
    );
  }
  root.append(topHead);

  if (!orchData) {
    root.append(mk('div', '正在采集当前项目的里程碑与本地协作会话记录…', 'st-muted-xs'));
    return root;
  }

  const sessionsById = new Map(sessions.map(s => [s.sessionId, s]));

  if (isOrchEmpty) {
    const emptyWrap = mk('div', null, 'st-focus-stack');
    emptyWrap.setAttribute('data-testid', 'real-orch-empty-state');
    emptyWrap.append(mk('div', '当前隔离工作区尚无已拆分的开发任务或关联会话。可直接从已有需求派生开发任务，或返回 ① 构想与对话继续协作与查看历史会话。', 'st-muted-xs'));
    if (typeof opts.onNavigateTab === 'function') {
      const emptyActs = mk('div', null, 'st-graph-controls');
      emptyActs.append(
        testBtn('从已有需求派生开发任务', 'orch-empty-go-dialogue-btn', 'st-btn st-btn-install-cta', () => {
          if (typeof opts.onCreateTasksFromRequirements === 'function') {
            opts.onCreateTasksFromRequirements();
          } else {
            opts.onNavigateTab('dialogue');
          }
        }),
        testBtn('查看 ② 需求清单', 'orch-empty-go-req-btn', 'st-btn', () => opts.onNavigateTab('requirements')),
        testBtn('前往 ① 构想与对话', 'orch-empty-open-dialogue-btn', 'st-btn', () => opts.onNavigateTab('dialogue')),
      );
      emptyWrap.append(emptyActs);
    }
    root.append(emptyWrap);
    return root;
  }

  // Bidirectional highlight closures
  const highlightedSessionIds = new Set();
  if (selState.selectedTaskId) {
    const selTask = tasks.find(t => t.taskId === selState.selectedTaskId);
    for (const sid of selTask?.boundSessionIds || []) highlightedSessionIds.add(sid);
    for (const b of bindings) {
      if (b.taskId === selState.selectedTaskId) highlightedSessionIds.add(b.sessionId);
    }
    // Keep parent visible when child is bound
    for (const sid of [...highlightedSessionIds]) {
      const ch = sessionsById.get(sid);
      if (ch?.parentSessionId) highlightedSessionIds.add(ch.parentSessionId);
    }
  }

  const highlightedTaskIds = new Set();
  if (selState.selectedSessionId) {
    const selSess = sessionsById.get(selState.selectedSessionId);
    for (const tid of selSess?.boundTaskIds || []) highlightedTaskIds.add(tid);
    for (const b of bindings) {
      if (b.sessionId === selState.selectedSessionId) highlightedTaskIds.add(b.taskId);
    }
  }

  const dualPane = mk('div', null, 'fleet-dual-pane');

  // Left Pane: Real Business Milestones & Change Tasks
  const taskCol = mk('div', null, 'pane-col');
  taskCol.setAttribute('data-testid', 'real-repo-orch-tasks');
  taskCol.append(mk('strong', `真实里程碑与变更任务 (${tasks.length} 项)`));

  const tasksByMs = new Map();
  for (const t of tasks) {
    const mKey = t.milestoneId || '__other__';
    if (!tasksByMs.has(mKey)) tasksByMs.set(mKey, []);
    tasksByMs.get(mKey).push(t);
  }

  const RAW_PATH_TITLE_RE = /(?:^|[\s`、，,;；])(?:packages|src|test|scripts|artifacts|docs)\/[A-Za-z0-9_./-]+/i;
  const looksLikeRawCodePathTitle = txt => Boolean(txt && RAW_PATH_TITLE_RE.test(txt));
  const resolveCleanTaskHeading = t => {
    const raw = sanitizeRealInspectorCopy(
      stripLeadingMachineIdPrefix(t.displayTitle || t.title || '') || t.displayTitle || t.title || '',
      navState,
    );
    if (raw && !looksLikeRawCodePathTitle(raw)) return raw;
    const summaryFallback = sanitizeRealInspectorCopy(t.changeSummary || '', navState);
    if (summaryFallback && !looksLikeRawCodePathTitle(summaryFallback)) {
      return summaryFallback.length > 48 ? `${summaryFallback.slice(0, 48)}…` : summaryFallback;
    }
    const paths = Array.isArray(t.expectedWritePaths) ? t.expectedWritePaths : [];
    const cap = paths.length > 0 ? sanitizeRealInspectorCopy(summarizePathsByCapability(paths), navState) : '';
    if (cap && !looksLikeRawCodePathTitle(cap)) return `${cap}改造任务`;
    return '变更实施任务';
  };
  const resolveCleanMilestoneHeading = ms => {
    const raw = sanitizeRealInspectorCopy(
      stripLeadingMachineIdPrefix(ms?.title || '') || ms?.title || '',
      navState,
    );
    if (raw && !looksLikeRawCodePathTitle(raw)) return raw;
    const extractedPaths = raw.match(/(?:packages|src|test|scripts|artifacts|docs)\/[A-Za-z0-9_./-]+/gi) || [];
    const cap = extractedPaths.length > 0
      ? sanitizeRealInspectorCopy(summarizePathsByCapability(extractedPaths), navState)
      : '';
    if (cap && !looksLikeRawCodePathTitle(cap)) return `${cap}专项改造`;
    return '专项改造阶段';
  };

  const taskDisambigById = new Map();
  const taskDisambigList = computeDisambiguatedLabels(tasks, {
    getTitle: resolveCleanTaskHeading,
    getId: t => t.taskId,
    getContextHint: t => {
      const msObj = milestones.find(m => m.milestoneId === t.milestoneId);
      return msObj?.title || t.milestoneId || '';
    },
  });
  tasks.forEach((t, idx) => {
    taskDisambigById.set(t.taskId, taskDisambigList[idx]);
  });

  const renderTaskCard = task => {
    const isSelected = selState.selectedTaskId === task.taskId;
    const isLinked = highlightedTaskIds.has(task.taskId);
    const isDimmed = Boolean(selState.selectedSessionId) && !isLinked;
    const tMeta = getTaskStatusMeta(task.status);
    const dTask = taskDisambigById.get(task.taskId);
    const wPaths = Array.isArray(task.expectedWritePaths) ? task.expectedWritePaths : [];
    const cleanTaskTitle = dTask?.title || resolveCleanTaskHeading(task);
    const cardCls = `task-node${isSelected || isLinked ? ' active-focus' : ''}${isDimmed ? ' dimmed' : ''}`;
    const card = mk('div', null, cardCls);
    card.dataset.taskId = task.taskId;
    card.setAttribute('data-testid', `real-orch-task-${task.taskId}`);
    card.title = formatEntityHoverTooltip({
      title: cleanTaskTitle,
      id: task.taskId,
      path: wPaths[0] || '',
    });
    card.addEventListener('click', () => {
      selState.selectedTaskId = selState.selectedTaskId === task.taskId ? null : task.taskId;
      selState.selectedSessionId = null;
      onStateChange();
    });

    const r1 = mk('div', null, 'st-focus-card-head');
    const leftTitle = mk('div', null, 'st-focus-title-row');
    leftTitle.append(mk('strong', cleanTaskTitle, 'st-primary-title'));
    if (dTask?.isColliding && dTask.disambigSuffix) {
      const disHint = mk('span', `（${dTask.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      leftTitle.append(disHint);
    }
    const rightBadges = mk('div', null, 'st-focus-title-row');
    const boundCount = new Set([
      ...(task.boundSessionIds || []),
      ...bindings.filter(b => b.taskId === task.taskId).map(b => b.sessionId),
    ]).size;
    rightBadges.append(
      badge(tMeta.label, tMeta.tone),
      badge(`${boundCount} 会话`, boundCount > 0 ? 'indigo' : 'zinc'),
    );
    r1.append(leftTitle, rightBadges);
    card.append(r1);

    if (task.changeReason) {
      card.append(mk('div', `改动原因：${sanitizeRealInspectorCopy(task.changeReason, navState)}`, 'st-muted-xs'));
    }
    const summaryText = task.changeSummary || summarizePathsByCapability(wPaths);
    if (summaryText) {
      card.append(mk('div', `改动内容：${sanitizeRealInspectorCopy(summaryText, navState)}`, 'st-muted-xs'));
    }

    if (wPaths.length > 0) {
      const filesFold = mk('details', null, 'st-inline-files-fold');
      filesFold.addEventListener('click', ev => ev?.stopPropagation?.());
      filesFold.append(mk('summary', `查看涉及的 ${wPaths.length} 个文件`));
      const wpRow = mk('div', null, 'real-repo-chip-row');
      for (const wp of wPaths) {
        const chip = mk('span', wp, 'real-write-path-chip');
        chip.title = wp;
        wpRow.append(chip);
      }
      filesFold.append(wpRow);
      card.append(filesFold);
    }
    return card;
  };

  if (milestones.length === 0 && tasks.length === 0) {
    const emptyCard = mk('div', null, 'st-focus-subpanel st-focus-stack');
    emptyCard.setAttribute('data-testid', 'real-orch-zero-tasks-card');
    emptyCard.append(mk('div', '当前项目为 0 项开发任务。可直接从已有需求发起任务拆解并自动带入对话指令，生成任务后即可绑定右侧探索会话。', 'st-muted-xs'));
    if (typeof opts.onNavigateTab === 'function') {
      const actRow = mk('div', null, 'st-graph-controls');
      actRow.append(
        testBtn('从已有需求派生开发任务', 'orch-empty-go-dialogue-btn', 'st-btn', () => {
          if (typeof opts.onCreateTasksFromRequirements === 'function') {
            opts.onCreateTasksFromRequirements();
          } else {
            opts.onNavigateTab('dialogue');
          }
        }),
        testBtn('查看 ② 需求清单', 'orch-empty-go-req-btn', 'st-btn', () => opts.onNavigateTab('requirements')),
      );
      emptyCard.append(actRow);
    }
    taskCol.append(emptyCard);
  } else {
    for (const ms of milestones) {
      const msBox = mk('div', null, 'real-orch-milestone-group');
      msBox.dataset.milestoneId = ms.milestoneId || '';
      const msHumanTitle = resolveCleanMilestoneHeading(ms);
      msBox.title = formatEntityHoverTooltip({
        title: msHumanTitle,
        id: ms.milestoneId || '',
      });
      const msHead = mk('div', null, 'st-focus-card-head');
      const msMeta = getTaskStatusMeta(ms.status);
      const msTitle = mk('div', null, 'st-focus-title-row');
      msTitle.append(mk('strong', msHumanTitle, 'st-primary-title'));
      const msRight = mk('div', null, 'st-focus-title-row');
      if (ms.gateName) msRight.append(badge(ms.gateName, 'amber'));
      msRight.append(badge(msMeta.label, msMeta.tone));
      msHead.append(msTitle, msRight);
      msBox.append(msHead);

      const msTasks = tasksByMs.get(ms.milestoneId) || [];
      if (msTasks.length === 0) {
        msBox.append(mk('div', '该里程碑暂无子任务条目', 'st-muted-xs'));
      } else {
        for (const t of msTasks) msBox.append(renderTaskCard(t));
      }
      taskCol.append(msBox);
      tasksByMs.delete(ms.milestoneId);
    }
    for (const [remKey, remTasks] of tasksByMs.entries()) {
      const msBox = mk('div', null, 'real-orch-milestone-group');
      msBox.dataset.milestoneId = remKey;
      msBox.append(mk('strong', remKey === '__other__' ? '其他推进任务' : '补充推进阶段'));
      for (const t of remTasks) msBox.append(renderTaskCard(t));
      taskCol.append(msBox);
    }
  }

  // Right Pane: Multi-Host Parent-Child Session Topology + True Window Watermark
  const sessCol = mk('div', null, 'pane-col');
  sessCol.setAttribute('data-testid', 'real-repo-orch-sessions');

  const childrenByParent = new Map();
  const unboundSessions = [];
  const unboundRootIds = new Set();
  const topSessions = [];

  for (const s of sessions) {
    if (!s || s.poolStatus === 'archived' || s.status === 'archived') continue;
    const isUnbound = (s.poolStatus === 'unbound_pool' || unboundIdsSet.has(s.sessionId))
      && (!Array.isArray(s.boundTaskIds) || s.boundTaskIds.length === 0)
      && !s.parentSessionId;
    if (isUnbound) {
      unboundSessions.push(s);
      unboundRootIds.add(s.sessionId);
      continue;
    }
    if (s.parentSessionId && sessionsById.has(s.parentSessionId)) {
      if (!childrenByParent.has(s.parentSessionId)) childrenByParent.set(s.parentSessionId, []);
      childrenByParent.get(s.parentSessionId).push(s);
    } else {
      topSessions.push(s);
    }
  }
  const archivedOrOtherSessionsCount = Math.max(0, rawSessions.length - topSessions.length - unboundSessions.length);
  const sessScopeNote = archivedOrOtherSessionsCount > 0
    ? `本仓待归属 ${unboundSessions.length} 个 | 已关联 ${topSessions.length} 个 | 他仓/已归档 ${archivedOrOtherSessionsCount} 个`
    : `已关联 ${topSessions.length} 个 | 本仓待归属 ${unboundSessions.length} 个`;
  sessCol.append(mk('strong', `任务与协作会话归属（${sessScopeNote}）`));
  const countDescendantSessions = (rootId, visited = new Set()) => {
    if (visited.has(rootId)) return 0;
    visited.add(rootId);
    const kids = childrenByParent.get(rootId) || [];
    let total = kids.length;
    for (const ch of kids) {
      total += countDescendantSessions(ch.sessionId, visited);
    }
    return total;
  };

  const performSessionBindAction = async ({ sessionId, taskId, action }) => {
    if (typeof opts.onBindRealSession === 'function') {
      await opts.onBindRealSession({ sessionId, taskId, action });
      return;
    }
    await callV1ApiWithFallback(
      fetchFn,
      '/api/studio/tasks/bind-session',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          repoId: opts.repo?.id || state?.repoId || null,
          sessionId,
          taskId: taskId || null,
          action,
          csrfToken: opts.csrfToken || null,
        }),
      },
      () => ({ ok: true }),
    );
    // Optimistic local state update when running standalone without full server roundtrip
    if (action === 'archive') {
      const target = sessionsById.get(sessionId);
      if (target) target.poolStatus = 'archived';
    } else if (action === 'pin' && taskId) {
      const target = sessionsById.get(sessionId);
      if (target) {
        target.poolStatus = 'bound';
        if (!Array.isArray(target.boundTaskIds)) target.boundTaskIds = [];
        if (!target.boundTaskIds.includes(taskId)) target.boundTaskIds.push(taskId);
      }
      const taskObj = tasks.find(t => t.taskId === taskId);
      if (taskObj) {
        if (!Array.isArray(taskObj.boundSessionIds)) taskObj.boundSessionIds = [];
        if (!taskObj.boundSessionIds.includes(sessionId)) taskObj.boundSessionIds.push(sessionId);
      }
      if (!bindings.some(b => b.sessionId === sessionId && b.taskId === taskId)) {
        bindings.push({
          bindingId: `bind:${taskId}:${sessionId}`,
          taskId,
          sessionId,
          bindingSource: 'manual_pinned',
          score: 100,
          matchedSignals: ['task_id'],
          pinnedAt: new Date().toISOString(),
        });
      }
      if (Array.isArray(orchData.unboundSessionIds)) {
        orchData.unboundSessionIds = orchData.unboundSessionIds.filter(id => id !== sessionId);
      }
    } else if (action === 'undo') {
      const target = sessionsById.get(sessionId);
      if (target && Array.isArray(target.boundTaskIds)) {
        target.boundTaskIds = taskId ? target.boundTaskIds.filter(id => id !== taskId) : [];
        if (target.boundTaskIds.length === 0) {
          target.poolStatus = 'unbound_pool';
          if (Array.isArray(orchData.unboundSessionIds) && !orchData.unboundSessionIds.includes(sessionId)) {
            orchData.unboundSessionIds.push(sessionId);
          }
        }
      }
      if (taskId) {
        const taskObj = tasks.find(t => t.taskId === taskId);
        if (taskObj && Array.isArray(taskObj.boundSessionIds)) {
          taskObj.boundSessionIds = taskObj.boundSessionIds.filter(id => id !== sessionId);
        }
      }
      if (Array.isArray(orchData.bindings)) {
        orchData.bindings = orchData.bindings.filter(b => !(b.sessionId === sessionId && (!taskId || b.taskId === taskId)));
      }
    }
    onStateChange();
  };

  const sessDisambigById = new Map();
  const sessDisambigList = computeDisambiguatedLabels(sessions, {
    getTitle: s => sanitizeRealInspectorCopy(
      s.displayTitle || humanizeSessionDuty(s.rawRole || s.name || '', s.sessionId, { isParent: !s.parentSessionId }),
      navState,
    ),
    getId: s => s.sessionId,
    getContextHint: s => formatHostDisplayName(s.hostId || s.host),
  });
  sessions.forEach((s, idx) => {
    sessDisambigById.set(s.sessionId, sessDisambigList[idx]);
  });

  const renderSessionCard = (sess, isChild = false) => {
    const isSelected = selState.selectedSessionId === sess.sessionId;
    const isLinked = highlightedSessionIds.has(sess.sessionId);
    const isDimmed = Boolean(selState.selectedTaskId) && !isLinked;
    const wStat = computeTrueWindowStats(sess.occupancyTokens, sess.contextWindowTokens);
    const pctNum = sess.trueWindowPercent ?? wStat.trueWindowPercent ?? 0;
    const pctLabel = Number.isFinite(Number(pctNum)) ? `${Number(pctNum).toFixed(1)}%` : wStat.displayPercentText;
    const wmLevel = sess.watermarkLevel || wStat.watermarkLevel || 'normal';
    const isDanger = Boolean(sess.lastHttpError || sess.status === 'error' || wmLevel === 'high_watermark');
    const wPaths = Array.isArray(sess.writePaths) ? sess.writePaths : [];
    const dSess = sessDisambigById.get(sess.sessionId);
    const sessHumanTitle = dSess?.title || sanitizeRealInspectorCopy(
      sess.displayTitle || humanizeSessionDuty(sess.rawRole || sess.name || '', sess.sessionId, { isParent: !sess.parentSessionId }),
      navState,
    );

    const cls = `${isChild ? 'child-shard-card' : 'agent-card'}${isSelected || isLinked ? ' active-focus' : ''}${isDanger ? ' alert-node' : ''}${isDimmed ? ' dimmed' : ''}`;
    const card = mk('div', null, cls);
    card.dataset.sessionId = sess.sessionId;
    card.setAttribute('data-testid', `real-orch-session-${sess.sessionId}`);
    card.title = formatEntityHoverTooltip({
      title: sessHumanTitle,
      id: sess.sessionId,
      extra: [
        sess.rawRole && sess.rawRole !== sessHumanTitle ? `角色定义：${sess.rawRole}` : '',
        sess.modelId ? `模型标识：${sess.modelId}` : '',
      ],
    });
    card.addEventListener('click', () => {
      selState.selectedSessionId = selState.selectedSessionId === sess.sessionId ? null : sess.sessionId;
      selState.selectedTaskId = null;
      onStateChange();
    });

    const head = mk('div', null, 'st-focus-card-head');
    const titleWrap = mk('div', null, 'st-focus-title-row');
    const hostLabel = formatHostDisplayName(sess.hostId || sess.host);
    titleWrap.append(
      badge(hostLabel, 'blue'),
      mk('strong', `${isChild ? '↳ ' : ''}${sessHumanTitle}`, 'st-primary-title'),
    );
    if (dSess?.isColliding && dSess.disambigSuffix) {
      const disHint = mk('span', `（${dSess.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      titleWrap.append(disHint);
    }
    const statusMeta = getSessionStatusMeta(sess.status, Boolean(sess.lastHttpError));
    const rightMeta = mk('div', null, 'st-focus-title-row');
    if (sess.modelId) {
      const modelBadge = badge(humanizeModelLabel(sess.modelId, hostLabel), 'zinc');
      modelBadge.dataset.modelId = sess.modelId;
      modelBadge.title = sess.modelId;
      rightMeta.append(modelBadge);
    }
    rightMeta.append(badge(statusMeta.label, statusMeta.tone));
    head.append(titleWrap, rightMeta);
    card.append(head);

    const sessSummaryText = sess.changeSummary
      || (wPaths.length > 0 ? summarizePathsByCapability(wPaths, { verb: '本次修改' }) : '只读调研与核查（未改动源码文件）');
    card.append(mk('div', sanitizeRealInspectorCopy(sessSummaryText, navState), 'st-muted-xs'));

    // True window watermark bar
    const barRow = mk('div', null, 'real-window-row');
    const barTrack = mk('div', null, 'real-window-bar-track');
    const barFill = mk('div', null, `real-window-bar-fill is-${wmLevel}`);
    barFill.style.width = `${Math.min(100, Math.max(0, Number(pctNum) || 0))}%`;
    barTrack.append(barFill);
    const occStr = `${formatTokenShort(sess.occupancyTokens)} / ${formatTokenShort(sess.contextWindowTokens)}`;
    barRow.append(
      barTrack,
      mk('span', `窗口 ${pctLabel} (${occStr})`, 'st-muted-xs st-tabular'),
    );
    card.append(barRow);

    // Matched binding signals + collapsed write paths
    const sessBindings = bindings.filter(b => b.sessionId === sess.sessionId && (!selState.selectedTaskId || b.taskId === selState.selectedTaskId));
    const signalLabels = new Set();
    const manualPinnedBindings = [];
    for (const b of sessBindings) {
      if (b.bindingSource === 'manual_pinned') {
        signalLabels.add('人工固定');
        manualPinnedBindings.push(b);
      }
      for (const sig of b.matchedSignals || []) {
        signalLabels.add(formatSignalBadgeLabel(sig));
      }
    }

    if (signalLabels.size > 0 || manualPinnedBindings.length > 0) {
      const metaRow = mk('div', null, 'real-repo-chip-row');
      for (const sigLbl of signalLabels) {
        metaRow.append(badge(sigLbl, sigLbl === '人工固定' ? 'emerald' : 'indigo'));
      }
      for (const mb of manualPinnedBindings.slice(0, 1)) {
        metaRow.append(
          testBtn('撤回归属', `real-orch-undo-pin-${sess.sessionId}`, 'pill-btn', async ev => {
            ev?.stopPropagation?.();
            await performSessionBindAction({ sessionId: sess.sessionId, taskId: mb.taskId, action: 'undo' });
          }, navState?.consumerLockMode === 'locked_consumer'),
        );
      }
      card.append(metaRow);
    }

    if (wPaths.length > 0) {
      const filesFold = mk('details', null, 'st-inline-files-fold');
      filesFold.addEventListener('click', ev => ev?.stopPropagation?.());
      filesFold.append(mk('summary', `查看涉及的 ${wPaths.length} 个文件`));
      const wpRow = mk('div', null, 'real-repo-chip-row');
      for (const wp of wPaths) {
        const chip = mk('span', wp, 'real-write-path-chip');
        chip.title = wp;
        wpRow.append(chip);
      }
      filesFold.append(wpRow);
      card.append(filesFold);
    }

    return card;
  };

  if (selState.selectedTaskId) {
    const selTaskObj = tasks.find(t => t.taskId === selState.selectedTaskId);
    const selTaskTitle = sanitizeRealInspectorCopy(selTaskObj?.title || selState.selectedTaskId, navState);
    const filterBar = mk('div', null, 'st-notice-banner is-info real-orch-filter-banner');
    filterBar.setAttribute('data-testid', 'real-orch-active-task-filter');
    const filterLeft = mk(
      'span',
      highlightedSessionIds.size > 0
        ? `当前筛选任务：${selTaskTitle}（关联 ${highlightedSessionIds.size} 个会话，其余会话已淡化）`
        : `当前筛选任务：${selTaskTitle}（当前任务暂无关联会话，下方其余会话已置灰淡化）`,
    );
    const clearBtn = testBtn('清除任务筛选', 'real-orch-clear-task-filter-btn', 'st-btn st-btn-xs', () => {
      selState.selectedTaskId = null;
      onStateChange();
    });
    filterBar.append(filterLeft, clearBtn);
    sessCol.append(filterBar);
  }

  if (topSessions.length === 0) {
    sessCol.append(
      mk('div', '当前暂无已关联任务的协作会话。', 'st-muted-xs'),
      mk('div', '提示：在「① 构想与对话」或任意方案文档发起智能体协作后，主任务与子协作会话的进度会在此自动显示。', 'st-muted-xs'),
    );
  } else {
    for (const s of topSessions) {
      sessCol.append(renderSessionCard(s, false));
      const kids = childrenByParent.get(s.sessionId) || [];
      if (kids.length > 0) {
        const kidWrap = mk('div', null, 'real-orch-children-wrap');
        for (const ch of kids) kidWrap.append(renderSessionCard(ch, true));
        sessCol.append(kidWrap);
      }
    }
  }

  dualPane.append(taskCol, sessCol);
  root.append(dualPane);

  // Bottom collapsible unbound exploration session pool
  const poolFold = mk('details', null, 'real-orch-unbound-fold');
  poolFold.setAttribute('data-testid', 'real-repo-unbound-pool');
  poolFold.append(mk('summary', `本仓未归属探索会话池 (${unboundSessions.length} 个)`));

  if (unboundSessions.length === 0) {
    poolFold.append(mk('div', '当前没有未归属的探索会话。', 'st-muted-xs'));
  } else {
    const poolList = mk('div', null, 'st-focus-stack');
    const isLocked = navState?.consumerLockMode === 'locked_consumer';
    const sanitizeUnboundTitle = raw => {
      const cleaned = String(raw || '')
        .replace(/\s*[（(][^）)]*#?[0-9a-f]{8}-[0-9a-f-]{4,}[^）)]*[）)]?\s*/gi, ' ')
        .replace(/\s*[（(][^）)]*#[0-9a-f-]{6,}[^）)]*[）)]\s*/gi, ' ')
        .replace(/\b#?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
        .replace(/\b#?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{4,}[….]*/gi, '')
        .replace(/（源文件亦保存在[^）]*）/g, '')
        .replace(/\/\.gemini\/[^\s）)]+/g, '本机会话记录')
        .replace(/['"`]?\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._/-]+['"`]?/g, '本机目录')
        .replace(/[（(]\s*[）)]/g, '')
        .replace(/[（(]\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return cleaned.length > 52 ? `${cleaned.slice(0, 52)}…` : (cleaned || '未命名探索会话');
    };
    for (const u of unboundSessions) {
      const row = mk('div', null, 'list-row real-unbound-row');
      row.dataset.sessionId = u.sessionId;
      const dUnbound = sessDisambigById.get(u.sessionId);
      const uRawTitle = dUnbound?.fullLabel || sanitizeRealInspectorCopy(
        u.displayTitle || humanizeSessionDuty(u.rawRole || u.name || '', u.sessionId, { isParent: !u.parentSessionId }),
        navState,
      );
      const uTitle = sanitizeUnboundTitle(uRawTitle);
      row.title = formatEntityHoverTooltip({
        title: uTitle,
        id: u.sessionId,
      });
      const left = mk('div', null, 'st-focus-title-row real-unbound-meta');
      const uStat = computeTrueWindowStats(u.occupancyTokens, u.contextWindowTokens);
      const uPct = u.trueWindowPercent ?? uStat.trueWindowPercent ?? 0;
      const uChildCount = countDescendantSessions(u.sessionId);
      left.append(
        badge(formatHostDisplayName(u.hostId || u.host), 'blue'),
        mk('strong', uTitle, 'st-primary-title real-unbound-title'),
        ...(uChildCount > 0 ? [badge(`含 ${uChildCount} 个子会话`, 'zinc')] : []),
        mk('span', `窗口 ${Number(uPct).toFixed(1)}%`, 'st-muted-xs st-tabular'),
      );
      const ops = mk('div', null, 'st-focus-title-row real-unbound-ops');
      if (tasks.length > 0) {
        const sel = mk('select', null, 'pill-btn');
        sel.setAttribute('data-testid', `real-orch-unbound-select-${u.sessionId}`);
        for (const t of tasks) {
          const dTaskOpt = taskDisambigById.get(t.taskId);
          const optLabel = dTaskOpt?.fullLabel
            || sanitizeRealInspectorCopy(stripLeadingMachineIdPrefix(t.displayTitle || t.title || '') || t.displayTitle || t.title || '待推进任务', navState);
          const op = mk('option', optLabel);
          op.value = t.taskId;
          sel.append(op);
        }
        const chosenTaskId = selState.selectedTaskId || selState.pendingTargetBySession[u.sessionId] || tasks[0]?.taskId || '';
        if (chosenTaskId) sel.value = chosenTaskId;
        sel.addEventListener('change', () => {
          selState.pendingTargetBySession[u.sessionId] = sel.value;
        });
        ops.append(
          sel,
          testBtn(
            '归属到所选任务',
            `real-orch-pin-btn-${u.sessionId}`,
            'pill-btn primary',
            async () => {
              const targetTid = selState.selectedTaskId || sel.value || tasks[0]?.taskId;
              if (!targetTid) return;
              await performSessionBindAction({ sessionId: u.sessionId, taskId: targetTid, action: 'pin' });
            },
            isLocked,
          ),
        );
      } else {
        if (typeof opts.onNavigateTab === 'function') {
          ops.append(
            testBtn(
              '前往拆解任务',
              `real-orch-go-split-btn-${u.sessionId}`,
              'st-btn st-btn-xs',
              () => opts.onNavigateTab('dialogue'),
              isLocked,
            ),
          );
        } else {
          ops.append(badge('拆解任务后可归属', 'zinc'));
        }
      }
      ops.append(
        testBtn(
          '归档',
          `real-orch-archive-btn-${u.sessionId}`,
          'pill-btn',
          async () => {
            await performSessionBindAction({ sessionId: u.sessionId, action: 'archive' });
          },
          isLocked,
        ),
      );
      row.append(left, ops);
      poolList.append(row);
    }
    poolFold.append(poolList);
  }
  root.append(poolFold);

  return root;
}
