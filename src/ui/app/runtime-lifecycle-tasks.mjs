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
// 运行态任务推进树视图与跨仓库空态降级统计。

import { t } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  summarizeStructuredJsonForHumans,
} from '../../human-semantic-summary.mjs';
import { renderSafeMarkdownToDom } from '../fleet-ui.mjs';
import { GLOSSARY, renderEntityBrief } from '../tooltips.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import { el, formatIsoShort, state } from './state-and-dom.mjs';
import { buildRuntimeEmptyStateCard } from './runtime-lifecycle-widgets.mjs';

function deriveFallbackOtherRepos(plans = [], curRepoId = null) {
  const other = plans.filter(p => p && !p.isSandbox && p.repoId !== curRepoId);
  const byRepo = new Map();
  for (const p of other) {
    const rid = p.repoId || p.repoName || 'workspace';
    if (!byRepo.has(rid)) {
      byRepo.set(rid, { repoId: p.repoId || null, repoName: p.repoName || rid, runCount: 0, activeCount: 0, latestTs: 0 });
    }
    const item = byRepo.get(rid);
    item.runCount += 1;
    if (p.status === 'in_progress') item.activeCount += 1;
    const ts = p.updatedAt ? Date.parse(p.updatedAt) : 0;
    if (Number.isFinite(ts) && ts > item.latestTs) item.latestTs = ts;
  }
  const recentRepos = [...byRepo.values()].sort((a, b) => (b.activeCount - a.activeCount) || (b.latestTs - a.latestTs) || (b.runCount - a.runCount));
  return { otherPlansCount: other.length, recentRepos, mostRecentRepo: recentRepos[0] || null };
}

export function renderTaskTreeView(host, scopedTargets, {
  plans = [],
  workspaceSummary = null,
  curRepo = null,
  fleetFamCount = 0,
  onGoFleet = null,
  onRunSandbox = null,
  onMountSource = null,
  onScopeWorkspace = null,
  onJumpRepo = null,
  onFallbackRefresh = null,
} = {}) {
  const scopedPlans = plans.filter(p => {
    if (state.rtSelectedTargetId !== '__all__' && p.targetId !== state.rtSelectedTargetId) return false;
    if (state.rtScope === 'repo' && p.repoId !== state.repoId && !p.isSandbox) return false;
    return true;
  });

  if (scopedPlans.length === 0) {
    const fb = deriveFallbackOtherRepos(plans, state.repoId);
    const otherPlansCount = typeof workspaceSummary?.otherRepoRunCount === 'number'
      ? workspaceSummary.otherRepoRunCount
      : fb.otherPlansCount;
    const otherRepos = Array.isArray(workspaceSummary?.recentRepos) ? workspaceSummary.recentRepos : fb.recentRepos;
    const mostRecentRepo = workspaceSummary?.mostRecentRepo ?? fb.mostRecentRepo;
    const emptyCard = buildRuntimeEmptyStateCard(document, {
      curRepoName: curRepo?.displayName || curRepo?.name || '',
      rtScope: state.rtScope,
      scopedTargetFilterActive: state.rtSelectedTargetId !== '__all__',
      otherPlansCount,
      otherRepos,
      mostRecentRepo,
      totalPlansCount: plans.length,
      fleetFamCount,
      writable: state.writable,
      onResetTargetFilter: () => {
        state.rtSelectedTargetId = '__all__';
        if (typeof onScopeWorkspace === 'function') onScopeWorkspace();
        else onFallbackRefresh?.({ forceRefresh: false });
      },
      onViewWorkspaceTasks: () => {
        state.rtScope = 'workspace';
        state.rtSelectedTargetId = '__all__';
        if (typeof onScopeWorkspace === 'function') onScopeWorkspace();
        else onFallbackRefresh?.({ forceRefresh: false });
      },
      onJumpRecentRepo: targetRepo => {
        if (!targetRepo?.repoId || typeof onJumpRepo !== 'function') return;
        if (state.repoId && state.repoId !== targetRepo.repoId) {
          state.rtReturnRepo = { id: state.repoId, name: curRepo?.displayName || curRepo?.name || state.repoId };
        }
        state.rtScope = 'repo';
        state.rtSelectedTargetId = '__all__';
        onJumpRepo(targetRepo.repoId);
      },
      onGoFleet,
      onRunSandbox,
      onMountSource,
    });
    host.append(emptyCard);
    return;
  }

  const shell = el('div', null, 'st-master-detail');
  const masterCard = el('aside', null, 'st-card st-md-master');
  const detailCol = el('div', null, 'st-md-detail');

  const mTop = el('div', null, 'st-repo-opt-head');
  mTop.append(el('strong', t('common.exec_plan_list_scopedplans_length', { length: scopedPlans.length })));
  const mntBtn = el('button', t('common.add_source'), 'st-btn st-btn-xs');
  mntBtn.type = 'button';
  mntBtn.disabled = !state.writable;
  mntBtn.addEventListener('click', () => onMountSource?.());
  mTop.append(mntBtn);

  const filterRow = el('div', null, 'st-graph-controls');
  const planSearch = el('input', null, 'st-input');
  planSearch.id = 'st-plan-search';
  planSearch.type = 'search';
  planSearch.placeholder = t('common.search_plan_title_summary_repo');
  planSearch.value = state.rtPlanQuery || '';

  const planList = el('div', null, 'st-md-list');
  masterCard.append(mTop, filterRow, planSearch, planList);
  shell.append(masterCard, detailCol);
  host.append(shell);

  const matchesNodeFilter = (node, q) => {
    const children = node.children || [];
    if (children.length > 0) {
      const childHits = children.some(ch => matchesNodeFilter(ch, q));
      if (!childHits) return false;
      if (state.rtTaskFilter === 'focus' && !['running', 'blocked'].includes(node.status) && !childHits) return false;
      return true;
    }
    if (state.rtTaskFilter === 'incomplete' && node.status === 'done') return false;
    if (state.rtTaskFilter === 'focus' && !['running', 'blocked'].includes(node.status)) return false;
    if (q && !`${node.id} ${node.title} ${node.group || ''} ${node.detail || ''}`.toLowerCase().includes(q)) return false;
    return true;
  };

  const renderNodeBranch = (node, targetId, q, onRepaint) => {
    if (!matchesNodeFilter(node, q)) return null;
    const hasKids = Array.isArray(node.children) && node.children.length > 0;
    const key = `${targetId}::${node.id}`;
    const isCollapsed = !q && state.rtCollapsedTreeIds.has(key);
    const box = el('div', null, 'st-tree-node');
    const row = el('div', null, `st-tree-row${!hasKids && node.status === 'running' ? ' is-active-leaf' : ''}`);
    const left = el('div', null, 'st-graph-controls');
    if (hasKids) {
      const tog = el('button', isCollapsed ? '▸' : '▾', 'st-tree-toggle');
      tog.type = 'button';
      tog.setAttribute('aria-label', t('common.collapse_expand_subtask'));
      tog.addEventListener('click', () => {
        if (state.rtCollapsedTreeIds.has(key)) state.rtCollapsedTreeIds.delete(key);
        else state.rtCollapsedTreeIds.add(key);
        onRepaint();
      });
      left.append(tog);
    }
    const kindLbl = node.kind === 'wave' ? t('common.wave') : (node.kind === 'stage' ? t('common.stage') : (node.kind === 'task' ? t('common.parent_task') : node.id));
    left.append(el('span', kindLbl, 'st-badge st-badge-zinc'), el('strong', node.title));
    if (Array.isArray(node.blockedBy) && node.blockedBy.length > 0) {
      left.append(el('span', t('common.blocked_by_node_blockedby_join', { join: node.blockedBy.join(', ') }), 'st-badge st-badge-amber'));
    }
    const right = el('div', null, 'st-graph-controls');
    const stTone = node.status === 'done' ? 'emerald' : (node.status === 'running' ? 'indigo' : (node.status === 'blocked' ? 'rose' : 'zinc'));
    const stTxt = node.status === 'done' ? t('common.done') : (node.status === 'running' ? t('common.in_progress') : (node.status === 'blocked' ? t('common.blocked') : t('common.todo')));
    if (hasKids) right.append(el('span', `${node.done}/${node.total} (${node.percent}%)`, 'st-muted-xs st-tabular'));
    else if (node.detail) right.append(el('span', node.detail, 'st-muted-xs'));
    right.append(createStatusBadgeNode(document, stTxt, stTone, { withDot: true }));
    row.append(left, right);
    box.append(row);
    if (hasKids && !isCollapsed) {
      const chWrap = el('div', null, 'st-tree-children');
      for (const ch of node.children) {
        const chEl = renderNodeBranch(ch, targetId, q, onRepaint);
        if (chEl) chWrap.append(chEl);
      }
      if (chWrap.children.length > 0) box.append(chWrap);
    }
    return box;
  };

  const renderPlanDetail = plan => {
    detailCol.replaceChildren();
    if (!plan) {
      detailCol.append(el('p', t('common.left_select_entry_run_plan_history_plan_view_task_tree_details'), 'st-muted-xs'));
      return;
    }
    const ts = plan.taskSummary || { total: 0, done: 0, running: 0, blocked: 0, todo: 0, percent: plan.percent || 0, tree: [] };
    const focusBox = el('div', null, 'st-focus-banner');
    if (plan.planPath) focusBox.dataset.planPath = plan.planPath;
    const planHumanTitle = humanizeDocumentBaseTitle(plan.planPath || '', plan.title || '') || plan.title || t('common.exec_plan');
    focusBox.title = formatEntityHoverTooltip({
      title: planHumanTitle,
      id: plan.id || '',
      path: plan.planPath || '',
    });
    const fTop = el('div', null, 'st-repo-opt-head');
    fTop.append(
      renderEntityBrief(document, {
        title: planHumanTitle,
        summary: plan.summary,
        code: '',
        typeLabel: plan.repoName,
        badge: plan.badge,
        path: plan.planPath,
      }, { showCode: false, showPath: false }),
      el('div', null, 'st-graph-controls'),
    );
    const toneCls = plan.status === 'completed' ? 'st-badge-emerald' : (plan.status === 'in_progress' ? 'st-badge-indigo' : 'st-badge-zinc');
    if (plan.repoId && plan.repoId !== state.repoId && typeof onJumpRepo === 'function') {
      const jumpRepoBtn = el('button', t('common.switch_repo_plan_reponame', { repo_name: plan.repoName }), 'st-jump-pill');
      jumpRepoBtn.type = 'button';
      jumpRepoBtn.addEventListener('click', () => {
        if (state.repoId) {
          state.rtReturnRepo = { id: state.repoId, name: curRepo?.displayName || curRepo?.name || state.repoId };
        }
        state.rtScope = 'repo';
        state.rtSelectedTargetId = '__all__';
        onJumpRepo(plan.repoId);
      });
      fTop.lastChild.append(jumpRepoBtn);
    }
    const statusSpan = el('span', `${plan.statusLabel} | ${plan.percent ?? ts.percent ?? 0}%`, `st-badge ${toneCls}`);
    statusSpan.title = GLOSSARY['rt:taskStatus']?.short || '';
    fTop.lastChild.append(statusSpan);
    focusBox.append(fTop);

    const total = ts.total || 0;
    if (total > 0) {
      const bar = el('div', null, 'st-progress-multi');
      const seg = (cls, cnt) => { const d = el('div', null, cls); d.style.width = `${((cnt / total) * 100).toFixed(2)}%`; return d; };
      bar.append(seg('st-prog-seg-done', ts.done), seg('st-prog-seg-running', ts.running), seg('st-prog-seg-blocked', ts.blocked), seg('st-prog-seg-todo', ts.todo));
      const focusLine = el('div', t('common.done_ts_done_in_progress_ts_running_blocked_ts_blocked_todo_ts_todo_total_item_extra', { done: ts.done, running: ts.running, blocked: ts.blocked, todo: ts.todo, total: total, percent: ts.percent }), 'st-muted-xs st-tabular');
      focusLine.style.marginTop = '8px';
      focusBox.append(bar, focusLine);
    } else if (plan.updatedAt) {
      focusBox.append(el('div', plan.isHistorical ? t('common.runtime_plan_recent_update_archived', { updated_at: formatIsoShort(plan.updatedAt) }) : t('common.runtime_plan_recent_update', { updated_at: formatIsoShort(plan.updatedAt) }), 'st-muted-xs'));
    }
    detailCol.append(focusBox);

    const card = el('div', null, 'st-card st-guide-section');
    const treeRoots = ts.tree || [];
    if (!treeRoots.length) {
      const pPath = String(plan.planPath || '');
      const isCsv = plan.fileFormat === 'csv' || /\.csv$/i.test(pPath);
      const isJson = plan.fileFormat === 'json' || /\.json$/i.test(pPath);
      if (isJson || isCsv) {
        if (isJson && plan.structuredText) {
          let parsedObj = null;
          try { parsedObj = JSON.parse(plan.structuredText); } catch {}
          const humanSummary = parsedObj ? summarizeStructuredJsonForHumans(parsedObj, planHumanTitle) : null;
          card.append(
            el('h3', humanSummary?.headline || t('common.status_receipt'), ''),
          );
          card.firstChild.style.marginTop = '0';
          if (Array.isArray(humanSummary?.bullets) && humanSummary.bullets.length > 0) {
            const ul = el('ul', null, 'st-prose-list');
            for (const bTxt of humanSummary.bullets) ul.append(el('li', bTxt));
            card.append(ul);
          }
          const rawFold = el('details', null, 'st-page-diagnostics-fold');
          rawFold.append(el('summary', t('common.view_raw_structured_data_path_details')));
          const pre = el('pre', null, 'st-code-block');
          pre.style.maxHeight = '520px';
          pre.style.overflow = 'auto';
          pre.append(el('code', plan.structuredText));
          rawFold.append(pre);
          card.append(rawFold);
        } else {
          card.append(
            el('h3', t('common.table_data_status_record_preview'), ''),
            el('p', t('common.file_record_stage_status_item_expand_view_raw_record_content'), 'st-muted-xs'),
          );
          card.firstChild.style.marginTop = '0';
          if (plan.structuredText) {
            const rawFold = el('details', null, 'st-page-diagnostics-fold');
            rawFold.append(el('summary', t('common.view_raw_table_text')));
            const pre = el('pre', null, 'st-code-block');
            pre.style.maxHeight = '520px';
            pre.style.overflow = 'auto';
            pre.append(el('code', plan.structuredText));
            rawFold.append(pre);
            card.append(rawFold);
          }
        }
      } else if (plan.markdownText) {
        card.append(
          el('h3', t('common.plan_spec_section_body'), ''),
          el('p', t('common.markdown_doc_section_description_stage_target_exec_plan_independent_step_cells_section_body'), 'st-muted-xs'),
        );
        card.firstChild.style.marginTop = '0';
        const proseBox = el('div', null, 'st-prose-container');
        proseBox.append(renderSafeMarkdownToDom(plan.markdownText, document));
        card.append(proseBox);
      } else {
        card.append(
          el('h3', t('common.plan_spec_doc_summary'), ''),
          el('p', t('common.markdown_doc_section_record_plan_target_step_title_summary_recent_update_time'), 'st-muted-xs'),
        );
        card.firstChild.style.marginTop = '0';
      }
      if (fleetFamCount > 0 && typeof onGoFleet === 'function') {
        const quickRow = el('div', null, 'st-empty-actions');
        quickRow.style.marginTop = '12px';
        const fb = el('button', t('common.view_local_fleetfamcount_group_agent_sessions', { fleet_fam_count: fleetFamCount }), 'st-btn');
        fb.type = 'button';
        fb.addEventListener('click', onGoFleet);
        quickRow.append(fb);
        card.append(quickRow);
      }
      detailCol.append(card);
      return;
    }

    const ctrl = el('div', null, 'st-graph-toolbar');
    ctrl.style.padding = '0 0 12px 0';
    const pills = el('div', null, 'st-graph-controls');
    const qInp = el('input', null, 'st-input');
    qInp.id = 'st-runtime-plan-search';
    qInp.type = 'search';
    qInp.style.width = '240px';
    qInp.placeholder = t('common.wave_id_step_filter');
    qInp.value = state.rtTaskQuery;
    ctrl.append(pills, qInp);
    const treeMount = el('div', null, 'st-task-tree-root');
    card.append(ctrl, treeMount);
    detailCol.append(card);

    const paintTree = () => {
      pills.replaceChildren();
      for (const [fk, fl] of [['all', t('common.all_task_tree')], ['incomplete', t('common.unfinished_only')], ['focus', t('common.focus_current_active_chain')]]) {
        const b = el('button', fl, `st-btn${state.rtTaskFilter === fk ? ' is-active' : ''}`);
        b.type = 'button';
        b.addEventListener('click', () => { state.rtTaskFilter = fk; paintTree(); });
        pills.append(b);
      }
      treeMount.replaceChildren();
      const q = state.rtTaskQuery.trim().toLowerCase();
      let renderedCount = 0;
      for (const rootNode of treeRoots) {
        const elNode = renderNodeBranch(rootNode, plan.id, q, paintTree);
        if (elNode) { treeMount.append(elNode); renderedCount += 1; }
      }
      if (renderedCount === 0) {
        const emptyRow = el('div', null, 'st-empty-actions');
        const clrTreeBtn = el('button', t('common.clear_filter'), 'st-btn');
        clrTreeBtn.type = 'button';
        clrTreeBtn.addEventListener('click', () => { state.rtTaskFilter = 'all'; state.rtTaskQuery = ''; qInp.value = ''; paintTree(); });
        emptyRow.append(el('span', t('common.plan_current_filter_no_match_item'), 'st-muted-xs'), clrTreeBtn);
        treeMount.append(emptyRow);
      }
    };
    qInp.addEventListener('input', () => { state.rtTaskQuery = qInp.value; paintTree(); });
    paintTree();
  };

  const paintMaster = () => {
    filterRow.replaceChildren();
    const counts = {
      all: scopedPlans.length,
      in_progress: scopedPlans.filter(p => p.status === 'in_progress' || p.status === 'pending').length,
      completed: scopedPlans.filter(p => p.status === 'completed').length,
    };
    for (const [fk, fl] of [['all', t('common.all_counts_all', { all: counts.all })], ['in_progress', t('common.in_progress_counts_in_progress', { in_progress: counts.in_progress })], ['completed', t('common.done_counts_completed', { completed: counts.completed })]]) {
      const b = el('button', fl, `st-btn st-btn-xs${state.rtPlanFilter === fk ? ' is-active' : ''}`);
      b.type = 'button';
      b.addEventListener('click', () => { state.rtPlanFilter = fk; paintMaster(); });
      filterRow.append(b);
    }

    const pq = (state.rtPlanQuery || '').trim().toLowerCase();
    const visiblePlans = scopedPlans.filter(p => {
      if (state.rtPlanFilter === 'in_progress' && p.status === 'completed') return false;
      if (state.rtPlanFilter === 'completed' && p.status !== 'completed') return false;
      if (pq && !`${p.title} ${p.summary} ${p.repoName} ${p.planPath}`.toLowerCase().includes(pq)) return false;
      return true;
    });

    planList.replaceChildren();
    if (!visiblePlans.length) {
      planList.append(el('p', t('common.current_filter_condition_no_match_plan'), 'st-muted-xs'));
      const clr = el('button', t('common.clear_filter'), 'st-btn');
      clr.type = 'button';
      clr.addEventListener('click', () => { state.rtPlanFilter = 'all'; state.rtPlanQuery = ''; planSearch.value = ''; paintMaster(); });
      planList.append(clr);
      return visiblePlans;
    }
    if (!visiblePlans.some(p => p.id === state.rtSelectedPlanId)) {
      state.rtSelectedPlanId = visiblePlans[0].id;
    }

    const planDisambig = computeDisambiguatedLabels(visiblePlans, {
      getTitle: p => humanizeDocumentBaseTitle(p.planPath || '', p.title || '') || p.title || t('common.exec_plan'),
      getId: p => p.id || '',
      getContextHint: p => p.repoName || extractPathDisambiguator(p.planPath || '', p.id || ''),
    });

    visiblePlans.forEach((p, pIdx) => {
      const dPlan = planDisambig[pIdx];
      const pHumanTitle = dPlan?.title || humanizeDocumentBaseTitle(p.planPath || '', p.title || '') || p.title || t('common.exec_plan');
      const card = el('button', null, `st-task-card${p.id === state.rtSelectedPlanId ? ' is-selected' : ''}`);
      card.type = 'button';
      card.dataset.planId = p.id;
      if (p.planPath) card.dataset.planPath = p.planPath;
      card.title = formatEntityHoverTooltip({
        title: pHumanTitle,
        id: p.id || '',
        path: p.planPath || '',
      });
      card.append(renderEntityBrief(document, {
        title: pHumanTitle,
        summary: p.summary,
        code: '',
        typeLabel: p.repoName,
        badge: p.badge,
        path: p.planPath,
        disambigSuffix: dPlan?.isColliding ? dPlan.disambigSuffix : '',
      }, { compact: true, showCode: false, showPath: false, maxSummaryChars: 74 }));
      const foot = el('div', null, 'st-task-card-meta st-tabular');
      foot.append(
        el('span', p.totalSteps > 0 ? t('common.step_p_completedsteps_p_totalsteps_p_percent', { completed_steps: p.completedSteps, total_steps: p.totalSteps, percent: p.percent }) : p.statusLabel),
        el('span', formatIsoShort(p.updatedAt)),
      );
      card.append(foot);
      card.addEventListener('click', () => {
        state.rtSelectedPlanId = p.id;
        planList.querySelectorAll('.st-task-card').forEach(c => c.classList.toggle('is-selected', c.dataset.planId === p.id));
        renderPlanDetail(p);
      });
      planList.append(card);
    });
    return visiblePlans;
  };

  planSearch.addEventListener('input', () => { state.rtPlanQuery = planSearch.value; paintMaster(); });
  const initList = paintMaster();
  renderPlanDetail(initList.find(p => p.id === state.rtSelectedPlanId) || initList[0] || null);
}
