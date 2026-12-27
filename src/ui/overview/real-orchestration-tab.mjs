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

import { t } from '../../i18n.mjs';
import {
  collectSpecStatusConflicts, compareDeterministicListItems, computeDisambiguatedLabels, formatEntityHoverTooltip,
  humanizeModelLabel, humanizeSessionDuty, isCompletedStatus, stripLeadingMachineIdPrefix, summarizePathsByCapability,
} from '../../human-semantic-summary.mjs';
import { callV1ApiWithFallback, computeTrueWindowStats } from '../tri-shell-state.mjs';
import {
  createDom, formatHostDisplayName, formatSignalBadgeLabel, formatTokenShort, getDefaultFetch, getRealOrchSelection,
  getSessionStatusMeta, getTaskStatusMeta, sanitizeRealInspectorCopy,
} from './shared.mjs';
import { partitionOrchestrationSessions, renderOtherAndArchivedSessionsFold } from './orchestration-session-scope.mjs';

export function renderRealOrchestrationSubTab(doc, state, navState, orchData, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const selState = getRealOrchSelection(state);
  const reviewGateBlocked = Boolean(opts?.reviewGateBlocked);
  const isReadOnlyLocked = opts?.writable === false || state?.writable === false || navState?.consumerLockMode === 'locked_consumer';
  const readonlyTip = t('orchestration.readonly_locked_action_tip');
  const markReadOnlyBtn = btn => {
    if (!isReadOnlyLocked || !btn) return btn;
    btn.disabled = true;
    btn.setAttribute('data-readonly-locked', '1');
    btn.setAttribute('aria-disabled', 'true');
    btn.className = `${String(btn.className || '').trim()} is-readonly-locked`.trim();
    btn.title = readonlyTip;
    return btn;
  };
  const normalizeHeadingKey = s => String(s || '').replace(/[\s\u3000:：—\-_|()（）[\]【】]+/g, '').toLowerCase();

  const root = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  root.setAttribute('data-testid', 'real-repo-orchestration-view');

  const rawMilestones = Array.isArray(orchData?.milestones) ? orchData.milestones : [];
  const tasks = Array.isArray(orchData?.tasks) ? orchData.tasks : [];
  const conflictInfo = collectSpecStatusConflicts(rawMilestones, tasks);
  const milestones = [...rawMilestones].sort((a, b) => compareDeterministicListItems(a, b, {
    getId: item => item?.milestoneId,
    getStatus: item => item?.status,
    isConflict: item => conflictInfo.conflictedMilestoneIds.has(String(item?.milestoneId || '')),
  }));
  const rawSessions = Array.isArray(orchData?.sessions) ? orchData.sessions : [];
  const bindings = Array.isArray(orchData?.bindings) ? orchData.bindings : [];
  const unboundIdsSet = new Set(Array.isArray(orchData?.unboundSessionIds) ? orchData.unboundSessionIds : []);
  const pendingConfirmItems = Array.isArray(opts?.pendingConfirmItems)
    ? opts.pendingConfirmItems
    : (Array.isArray(orchData?.pendingConfirmItems)
      ? orchData.pendingConfirmItems
      : (Array.isArray(state?._cleanShell?.dialogue?.txnsByRepo?.[opts?.repo?.id || state?.repoId || 'default']?.pendingConfirmItems)
        ? state._cleanShell.dialogue.txnsByRepo[opts?.repo?.id || state?.repoId || 'default'].pendingConfirmItems
        : []));
  const partitioned = partitionOrchestrationSessions(rawSessions, { unboundIdsSet, pendingConfirmItems });
  const sessions = partitioned.activeVisibleSessions;
  const isOrchEmpty = Boolean(orchData && tasks.length === 0 && rawSessions.length === 0 && milestones.length === 0);

  const topHead = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div');
  hLeft.append(
    mk('strong', t('orchestration.milestone_agent_collab')),
    ...(!isOrchEmpty
      ? [mk('div', reviewGateBlocked
        ? t('orchestration.review_gate_blocked_history_scope')
        : t('orchestration.develop_task_link_session_task_cancel'), 'st-muted-xs')]
      : []),
  );
  topHead.append(hLeft);

  if (selState.selectedTaskId || selState.selectedSessionId) {
    topHead.append(
      testBtn(t('orchestration.text_ui_4698'), 'real-orch-clear-filter-btn', 'pill-btn', () => {
        selState.selectedTaskId = null;
        selState.selectedSessionId = null;
        onStateChange();
      }),
    );
  }
  root.append(topHead);

  if (!orchData) {
    root.append(mk('div', t('orchestration.in_progress_current_project_milestone_local_collab_session_record'), 'st-muted-xs'));
    return root;
  }

  const sessionsById = new Map(sessions.map(s => [s.sessionId, s]));

  if (isOrchEmpty) {
    const emptyWrap = mk('div', null, 'st-focus-stack');
    emptyWrap.setAttribute('data-testid', 'real-orch-empty-state');
    emptyWrap.append(mk('div', t('orchestration.current_isolated_workspace_none_develop_task_link_session_requirement_develop_task_back_concept_dialogue'), 'st-muted-xs'));
    if (typeof opts.onNavigateTab === 'function') {
      const emptyActs = mk('div', null, 'st-graph-controls');
      emptyActs.append(
        testBtn(t('orchestration.requirement_develop_task'), 'orch-empty-go-dialogue-btn', 'st-btn st-btn-install-cta', () => {
          if (typeof opts.onCreateTasksFromRequirements === 'function') {
            opts.onCreateTasksFromRequirements();
          } else {
            opts.onNavigateTab('dialogue');
          }
        }),
        testBtn(t('orchestration.view_requirement_list'), 'orch-empty-go-req-btn', 'st-btn', () => opts.onNavigateTab('requirements')),
        testBtn(t('orchestration.go_concept_dialogue'), 'orch-empty-open-dialogue-btn', 'st-btn', () => opts.onNavigateTab('dialogue')),
      );
      emptyWrap.append(emptyActs);
    }
    root.append(emptyWrap);
    return root;
  }

  // Bidirectional highlight closures
  const highlightedSessionIds = new Set();
  if (selState.selectedTaskId) {
    const selTask = tasks.find(taskItem => taskItem.taskId === selState.selectedTaskId);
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
  taskCol.append(mk('strong', reviewGateBlocked
    ? t('orchestration.historical_task_column_heading', { length: tasks.length })
    : t('orchestration.milestone_change_task_tasks_length_items', { length: tasks.length })));

  const tasksByMs = new Map();
  for (const taskItem of tasks) {
    const mKey = taskItem.milestoneId || '__other__';
    if (!tasksByMs.has(mKey)) tasksByMs.set(mKey, []);
    tasksByMs.get(mKey).push(taskItem);
  }
  for (const list of tasksByMs.values()) {
    list.sort((a, b) => compareDeterministicListItems(a, b, {
      getId: item => item?.taskId,
      getStatus: item => item?.status,
      isConflict: item => conflictInfo.conflictedTaskIds.has(String(item?.taskId || '')),
    }));
  }

  const RAW_PATH_TITLE_RE = /(?:^|[\s`、，,;；])(?:packages|src|test|scripts|artifacts|docs)\/[A-Za-z0-9_./-]+/i;
  const looksLikeRawCodePathTitle = txt => Boolean(txt && RAW_PATH_TITLE_RE.test(txt));
  const resolveCleanTaskHeading = taskItem => {
    const raw = sanitizeRealInspectorCopy(
      stripLeadingMachineIdPrefix(taskItem.displayTitle || taskItem.title || ''),
      navState,
    );
    if (raw && !looksLikeRawCodePathTitle(raw)) return raw;
    const summaryFallback = sanitizeRealInspectorCopy(
      stripLeadingMachineIdPrefix(taskItem.changeSummary || ''),
      navState,
    );
    if (summaryFallback && !looksLikeRawCodePathTitle(summaryFallback)) {
      return summaryFallback.length > 48 ? `${summaryFallback.slice(0, 48)}…` : summaryFallback;
    }
    const paths = Array.isArray(taskItem.expectedWritePaths) ? taskItem.expectedWritePaths : [];
    const cap = paths.length > 0 ? sanitizeRealInspectorCopy(summarizePathsByCapability(paths), navState) : '';
    if (cap && !looksLikeRawCodePathTitle(cap)) return t('orchestration.cap_task', { cap: cap });
    return t('orchestration.change_task');
  };
  const resolveCleanMilestoneHeading = ms => {
    const raw = sanitizeRealInspectorCopy(
      stripLeadingMachineIdPrefix(ms?.title || ''),
      navState,
    );
    if (raw && !looksLikeRawCodePathTitle(raw)) return raw;
    const extractedPaths = raw.match(/(?:packages|src|test|scripts|artifacts|docs)\/[A-Za-z0-9_./-]+/gi) || [];
    const cap = extractedPaths.length > 0
      ? sanitizeRealInspectorCopy(summarizePathsByCapability(extractedPaths), navState)
      : '';
    if (cap && !looksLikeRawCodePathTitle(cap)) return t('orchestration.cap_items', { cap: cap });
    return t('orchestration.items_phase');
  };

  const taskDisambigById = new Map();
  const taskDisambigList = computeDisambiguatedLabels(tasks, {
    getTitle: resolveCleanTaskHeading,
    getId: taskItem => taskItem.taskId,
    getContextHint: taskItem => {
      const msObj = milestones.find(m => m.milestoneId === taskItem.milestoneId);
      return msObj?.title || taskItem.milestoneId || '';
    },
  });
  tasks.forEach((taskItem, idx) => {
    taskDisambigById.set(taskItem.taskId, taskDisambigList[idx]);
  });

  const renderTaskCard = (task, { parentMilestoneStatus = null, extraGateName = '' } = {}) => {
    const isSelected = selState.selectedTaskId === task.taskId;
    const isLinked = highlightedTaskIds.has(task.taskId);
    const isDimmed = Boolean(selState.selectedSessionId) && !isLinked;
    const rawStatusStr = String(task.status || '').toLowerCase();
    const taskConflict = conflictInfo.conflictedTaskIds.has(String(task.taskId || ''));
    const effectiveTaskStatus = taskConflict
      ? 'status_conflict'
      : ((isCompletedStatus(rawStatusStr)
        || ((!rawStatusStr || rawStatusStr === 'todo') && isCompletedStatus(parentMilestoneStatus)))
        ? 'done'
        : task.status);
    const rawTaskMeta = getTaskStatusMeta(effectiveTaskStatus);
    const isHistoricalCompletedTask = reviewGateBlocked && !taskConflict && isCompletedStatus(effectiveTaskStatus);
    const tMeta = isHistoricalCompletedTask
      ? { label: t('orchestration.historical_completed_non_current'), tone: 'zinc' }
      : rawTaskMeta;
    const dTask = taskDisambigById.get(task.taskId);
    const wPaths = Array.isArray(task.expectedWritePaths) ? task.expectedWritePaths : [];
    const cleanTaskTitle = dTask?.title || resolveCleanTaskHeading(task);
    const cardCls = `task-node${isSelected || isLinked ? ' active-focus' : ''}${isDimmed ? ' dimmed' : ''}`;
    const card = mk('div', null, cardCls);
    card.dataset.taskId = task.taskId;
    card.setAttribute('data-testid', `real-orch-task-${task.taskId}`);
    if (taskConflict) card.setAttribute('data-status-conflict', '1');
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
      ...(extraGateName ? [badge(extraGateName, 'amber')] : []),
      badge(tMeta.label, tMeta.tone),
      badge(t('orchestration.boundcount_session', { bound_count: boundCount }), boundCount > 0 ? 'indigo' : 'zinc'),
    );
    r1.append(leftTitle, rightBadges);
    card.append(r1);

    if (task.changeReason) {
      card.append(mk('div', t('orchestration.reason_sanitizerealinspectorcopy_task_changereason_navstate', { sanitize_real_inspector_copy: sanitizeRealInspectorCopy(task.changeReason, navState) }), 'st-muted-xs'));
    }
    const summaryText = task.changeSummary || summarizePathsByCapability(wPaths);
    if (summaryText) {
      card.append(mk('div', t('orchestration.sanitizerealinspectorcopy_summarytext_navstate', { sanitize_real_inspector_copy: sanitizeRealInspectorCopy(summaryText, navState) }), 'st-muted-xs'));
    }

    if (wPaths.length > 0) {
      const filesFold = mk('details', null, 'st-inline-files-fold');
      filesFold.addEventListener('click', ev => ev?.stopPropagation?.());
      filesFold.append(mk('summary', t('orchestration.view_wpaths_length_items_file', { length: wPaths.length })));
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
    emptyCard.append(mk('div', t('orchestration.current_project_0_items_develop_task_requirement_task_auto_dialogue_generate_task_binding_explore_session'), 'st-muted-xs'));
    if (typeof opts.onNavigateTab === 'function') {
      const actRow = mk('div', null, 'st-graph-controls');
      actRow.append(
        testBtn(t('orchestration.requirement_develop_task'), 'orch-empty-go-dialogue-btn', 'st-btn', () => {
          if (typeof opts.onCreateTasksFromRequirements === 'function') {
            opts.onCreateTasksFromRequirements();
          } else {
            opts.onNavigateTab('dialogue');
          }
        }),
        testBtn(t('orchestration.view_requirement_list'), 'orch-empty-go-req-btn', 'st-btn', () => opts.onNavigateTab('requirements')),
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
      const msTasks = tasksByMs.get(ms.milestoneId) || [];
      const allMsTasksDone = msTasks.length > 0 && msTasks.every(ti => isCompletedStatus(ti.status));
      const rawMsStatus = String(ms.status || '').toLowerCase();
      const msConflict = conflictInfo.conflictedMilestoneIds.has(String(ms.milestoneId || ''));
      msBox.dataset.statusConflict = msConflict ? '1' : '0';
      const effectiveMsStatus = msConflict
        ? 'status_conflict'
        : ((isCompletedStatus(rawMsStatus)
          || ((!rawMsStatus || rawMsStatus === 'todo') && allMsTasksDone))
          ? 'done'
          : ms.status);
      const msMeta = (reviewGateBlocked && !msConflict && isCompletedStatus(effectiveMsStatus))
        ? { label: t('orchestration.historical_completed_non_current'), tone: 'zinc' }
        : getTaskStatusMeta(effectiveMsStatus);
      const singleTask = msTasks.length === 1 ? msTasks[0] : null;
      const singleTaskTitle = singleTask
        ? (taskDisambigById.get(singleTask.taskId)?.title || resolveCleanTaskHeading(singleTask))
        : '';
      const isDuplicateSingleTitle = Boolean(
        singleTask
        && normalizeHeadingKey(msHumanTitle)
        && normalizeHeadingKey(msHumanTitle) === normalizeHeadingKey(singleTaskTitle),
      );
      if (isDuplicateSingleTitle) {
        msBox.dataset.dedupedSingleTask = '1';
      } else {
        const msHead = mk('div', null, 'st-focus-card-head');
        const msTitle = mk('div', null, 'st-focus-title-row');
        msTitle.append(mk('strong', msHumanTitle, 'st-primary-title'));
        const msRight = mk('div', null, 'st-focus-title-row');
        if (ms.gateName) msRight.append(badge(ms.gateName, 'amber'));
        msRight.append(badge(msMeta.label, msMeta.tone));
        msHead.append(msTitle, msRight);
        msBox.append(msHead);
      }

      if (msTasks.length === 0) {
        msBox.append(mk('div', t('orchestration.milestone_none_task_item'), 'st-muted-xs'));
      } else {
        for (const taskItem of msTasks) {
          msBox.append(renderTaskCard(taskItem, {
            parentMilestoneStatus: effectiveMsStatus,
            extraGateName: isDuplicateSingleTitle ? (ms.gateName || '') : '',
          }));
        }
      }
      taskCol.append(msBox);
      tasksByMs.delete(ms.milestoneId);
    }
    for (const [remKey, remTasks] of tasksByMs.entries()) {
      const msBox = mk('div', null, 'real-orch-milestone-group');
      msBox.dataset.milestoneId = remKey;
      msBox.append(mk('strong', remKey === '__other__' ? t('orchestration.advance_task') : t('orchestration.supplement_advance_phase')));
      for (const taskItem of remTasks) msBox.append(renderTaskCard(taskItem));
      taskCol.append(msBox);
    }
  }

  // Right Pane: Multi-Host Parent-Child Session Topology + True Window Watermark
  const sessCol = mk('div', null, 'pane-col');
  sessCol.setAttribute('data-testid', 'real-repo-orch-sessions');

  const { childrenByParent, unboundSessions, topSessions, otherAndArchivedSessions, pendingCountBySession } = partitioned;
  const archivedOrOtherSessionsCount = otherAndArchivedSessions.length;
  const sessScopeNote = archivedOrOtherSessionsCount > 0
    ? t('orchestration.current_repo_unboundsessions_length_items_link_topsessions_length_items_repo_archived_archivedorothersessionscount_items', { length: unboundSessions.length, length_2: topSessions.length, archived_or_other_sessions_count: archivedOrOtherSessionsCount })
    : t('orchestration.link_topsessions_length_items_current_repo_unboundsessions_length_items', { length: topSessions.length, length_2: unboundSessions.length });
  const sessHeadRow = mk('div', null, 'st-focus-title-row');
  sessHeadRow.append(
    mk('strong', t('orchestration.task_collab_session_sessscopenote', { sess_scope_note: sessScopeNote })),
    badge(t('orchestration.current_repo_bound_badge', { count: topSessions.length }), topSessions.length > 0 ? 'indigo' : 'zinc'),
    badge(t('orchestration.current_repo_unbound_badge', { count: unboundSessions.length }), unboundSessions.length > 0 ? 'amber' : 'zinc'),
    ...(archivedOrOtherSessionsCount > 0 ? [badge(t('orchestration.other_archived_badge', { count: archivedOrOtherSessionsCount }), 'zinc')] : []),
  );
  sessCol.append(sessHeadRow);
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
      const taskObj = tasks.find(taskItem => taskItem.taskId === taskId);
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
        const taskObj = tasks.find(taskItem => taskItem.taskId === taskId);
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
        sess.rawRole && sess.rawRole !== sessHumanTitle ? t('orchestration.role_define_sess_rawrole', { raw_role: sess.rawRole }) : '',
        sess.modelId ? t('orchestration.model_sess_modelid', { model_id: sess.modelId }) : '',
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
    const rawStatusMeta = getSessionStatusMeta(sess.status, Boolean(sess.lastHttpError));
    const isHistoricalCompletedSession = reviewGateBlocked
      && ['done', 'completed', 'passed'].includes(String(sess.status || '').toLowerCase());
    const statusMeta = isHistoricalCompletedSession
      ? { label: t('orchestration.historical_completed_non_current'), tone: 'zinc' }
      : rawStatusMeta;
    const rightMeta = mk('div', null, 'st-focus-title-row');
    if (sess.modelId) {
      const modelBadge = badge(humanizeModelLabel(sess.modelId, hostLabel), 'zinc');
      modelBadge.dataset.modelId = sess.modelId;
      modelBadge.title = sess.modelId;
      rightMeta.append(modelBadge);
    }
    const pendingConfirmCnt = pendingCountBySession.get(sess.sessionId) || 0;
    if (pendingConfirmCnt > 0) {
      const pcBadge = badge(t('orchestration.pending_confirm_session_badge', { count: pendingConfirmCnt }), 'amber', { withDot: true });
      pcBadge.setAttribute('data-testid', `real-orch-pending-confirm-${sess.sessionId}`);
      rightMeta.append(pcBadge);
    }
    rightMeta.append(badge(statusMeta.label, statusMeta.tone));
    head.append(titleWrap, rightMeta);
    card.append(head);

    const sessSummaryText = sess.changeSummary
      || (wPaths.length > 0
        ? summarizePathsByCapability(wPaths, { verb: t('orchestration.change') })
        : (String(sess.dispatchTier || '').toLowerCase() === 'exec'
          ? t('orchestration.exec_no_file_changes')
          : t('orchestration.readonly_source_file_suffix')));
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
      mk('span', t('orchestration.pctlabel_occstr', { pct_label: pctLabel, occ_str: occStr }), 'st-muted-xs st-tabular'),
    );
    card.append(barRow);

    // Matched binding signals + collapsed write paths
    const sessBindings = bindings.filter(b => b.sessionId === sess.sessionId && (!selState.selectedTaskId || b.taskId === selState.selectedTaskId));
    const signalLabels = new Set();
    const manualPinnedBindings = [];
    for (const b of sessBindings) {
      if (b.bindingSource === 'manual_pinned') {
        signalLabels.add(t('orchestration.human'));
        manualPinnedBindings.push(b);
      }
      for (const sig of b.matchedSignals || []) {
        signalLabels.add(formatSignalBadgeLabel(sig));
      }
    }

    if (signalLabels.size > 0 || manualPinnedBindings.length > 0) {
      const metaRow = mk('div', null, 'real-repo-chip-row');
      for (const sigLbl of signalLabels) {
        metaRow.append(badge(sigLbl, sigLbl === t('orchestration.human') ? 'emerald' : 'indigo'));
      }
      for (const mb of manualPinnedBindings.slice(0, 1)) {
        metaRow.append(
          markReadOnlyBtn(testBtn(t('orchestration.regression'), `real-orch-undo-pin-${sess.sessionId}`, 'pill-btn', async ev => {
            ev?.stopPropagation?.();
            await performSessionBindAction({ sessionId: sess.sessionId, taskId: mb.taskId, action: 'undo' });
          }, isReadOnlyLocked)),
        );
      }
      card.append(metaRow);
    }

    if (wPaths.length > 0) {
      const filesFold = mk('details', null, 'st-inline-files-fold');
      filesFold.addEventListener('click', ev => ev?.stopPropagation?.());
      filesFold.append(mk('summary', t('orchestration.view_wpaths_length_items_file', { length: wPaths.length })));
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
    const selTaskObj = tasks.find(taskItem => taskItem.taskId === selState.selectedTaskId);
    const selTaskTitle = sanitizeRealInspectorCopy(selTaskObj?.title || selState.selectedTaskId, navState);
    const filterBar = mk('div', null, 'st-notice-banner is-info real-orch-filter-banner');
    filterBar.setAttribute('data-testid', 'real-orch-active-task-filter');
    const filterLeft = mk(
      'span',
      highlightedSessionIds.size > 0
        ? t('orchestration.current_task_seltasktitle_link_highlightedsessionids_size_items_session', { sel_task_title: selTaskTitle, size: highlightedSessionIds.size })
        : t('orchestration.current_task_seltasktitle_current_task_none_link_session', { sel_task_title: selTaskTitle }),
    );
    const clearBtn = testBtn(t('orchestration.task_ui_4729'), 'real-orch-clear-task-filter-btn', 'st-btn st-btn-xs', () => {
      selState.selectedTaskId = null;
      onStateChange();
    });
    filterBar.append(filterLeft, clearBtn);
    sessCol.append(filterBar);
  }

  if (topSessions.length === 0) {
    sessCol.append(
      mk('div', t('orchestration.current_none_link_task_collab_session'), 'st-muted-xs'),
      mk('div', t('orchestration.hint_concept_dialogue_proposal_doc_agent_collab_task_collab_session_progress_auto'), 'st-muted-xs'),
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

  // Bottom collapsible unbound exploration session pool (default expanded when current repo has unbound sessions)
  const poolFold = mk('details', null, 'real-orch-unbound-fold');
  poolFold.setAttribute('data-testid', 'real-repo-unbound-pool');
  if (unboundSessions.length > 0) poolFold.open = true;
  poolFold.append(mk('summary', t('orchestration.current_repo_explore_session_unboundsessions_length_items', { length: unboundSessions.length })));

  if (unboundSessions.length === 0) {
    poolFold.append(mk('div', t('orchestration.current_no_explore_session'), 'st-muted-xs'));
  } else {
    const poolList = mk('div', null, 'st-focus-stack');
    const isLocked = isReadOnlyLocked;
    const sanitizeUnboundTitle = raw => {
      const cleaned = String(raw || '')
        .replace(/\s*[（(][^）)]*#?[0-9a-f]{8}-[0-9a-f-]{4,}[^）)]*[）)]?\s*/gi, ' ')
        .replace(/\s*[（(][^）)]*#[0-9a-f-]{6,}[^）)]*[）)]\s*/gi, ' ')
        .replace(/\b#?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
        .replace(/\b#?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{4,}[….]*/gi, '')
        .replace(/（源文件亦保存在[^）]*）/g, '')
        .replace(/\/\.gemini\/[^\s）)]+/g, t('orchestration.local_session_record'))
        .replace(/['"`]?\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._/-]+['"`]?/g, t('orchestration.local_dir'))
        .replace(/[（(]\s*[）)]/g, '')
        .replace(/[（(]\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return cleaned.length > 52 ? `${cleaned.slice(0, 52)}…` : (cleaned || t('orchestration.unnamed_explore_session'));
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
        ...(uChildCount > 0 ? [badge(t('orchestration.uchildcount_items_child_session', { u_child_count: uChildCount }), 'zinc')] : []),
        mk('span', t('orchestration.number_upct_tofixed_1', { u_pct: Number(uPct).toFixed(1) }), 'st-muted-xs st-tabular'),
      );
      const ops = mk('div', null, 'st-focus-title-row real-unbound-ops');
      if (tasks.length > 0) {
        const sel = mk('select', null, 'pill-btn');
        sel.setAttribute('data-testid', `real-orch-unbound-select-${u.sessionId}`);
        for (const taskItem of tasks) {
          const dTaskOpt = taskDisambigById.get(taskItem.taskId);
          const optLabel = dTaskOpt?.fullLabel
            || resolveCleanTaskHeading(taskItem)
            || t('orchestration.pending_task');
          const op = mk('option', optLabel);
          op.value = taskItem.taskId;
          sel.append(op);
        }
        const chosenTaskId = selState.selectedTaskId || selState.pendingTargetBySession[u.sessionId] || tasks[0]?.taskId || '';
        if (chosenTaskId) sel.value = chosenTaskId;
        sel.addEventListener('change', () => {
          selState.pendingTargetBySession[u.sessionId] = sel.value;
        });
        ops.append(
          sel,
          markReadOnlyBtn(testBtn(
            t('orchestration.task_ui_4740'),
            `real-orch-pin-btn-${u.sessionId}`,
            'pill-btn primary',
            async () => {
              const targetTid = selState.selectedTaskId || sel.value || tasks[0]?.taskId;
              if (!targetTid) return;
              await performSessionBindAction({ sessionId: u.sessionId, taskId: targetTid, action: 'pin' });
            },
            isLocked,
          )),
        );
      } else {
        if (typeof opts.onNavigateTab === 'function') {
          ops.append(
            markReadOnlyBtn(testBtn(
              t('orchestration.go_task'),
              `real-orch-go-split-btn-${u.sessionId}`,
              'st-btn st-btn-xs',
              () => opts.onNavigateTab('dialogue'),
              isLocked,
            )),
          );
        } else {
          ops.append(badge(t('orchestration.task_ui_4742'), 'zinc'));
        }
      }
      ops.append(
        markReadOnlyBtn(testBtn(
          t('orchestration.archive'),
          `real-orch-archive-btn-${u.sessionId}`,
          'pill-btn',
          async () => {
            await performSessionBindAction({ sessionId: u.sessionId, action: 'archive' });
          },
          isLocked,
        )),
      );
      row.append(left, ops);
      poolList.append(row);
    }
    poolFold.append(poolList);
  }
  root.append(poolFold);

  const otherFold = renderOtherAndArchivedSessionsFold({
    mk, badge, t, sessions: otherAndArchivedSessions, navState, formatHostDisplayName, sanitizeRealInspectorCopy,
  });
  if (otherFold) root.append(otherFold);

  return root;
}
