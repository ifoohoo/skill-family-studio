// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 真实项目全景工作台主视图组装（顶部 KPI 条、四类子页签与焦点保持挂载）

import { t } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  createDom,
  getRealProjectSubTab,
  sanitizeRealInspectorCopy,
  setRealProjectSubTab,
} from './shared.mjs';
import {
  renderRealGraphSubTab,
  renderRealLocksSubTab,
} from './real-graph-and-locks.mjs';
import {
  normalizeRealTestSuite,
  renderRealTestsSubTab,
} from './real-tests-tab.mjs';
import { renderRealOrchestrationSubTab } from './real-orchestration-tab.mjs';

export function renderRealProjectInspector(doc, host, opts = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const state = opts.state || {};
  const navState = opts.navState || null;
  const onStateChange = opts.onStateChange || (() => {});
  const repo = opts.repo || (Array.isArray(state.repos) ? state.repos.find(r => r.id === state.repoId) : null) || null;
  const snap = opts.snap ?? state.snap ?? null;
  const alignment = opts.alignment ?? state.alignment ?? null;
  const orchData = opts.realOrchestration ?? state.realOrchestration ?? state._overviewExtra?.realOrchestration ?? null;
  const activeTab = getRealProjectSubTab(state);

  const nodesCount = snap?.counts?.nodes ?? (Array.isArray(snap?.nodes) ? snap.nodes.length : (repo?.nodeCount ?? 0));
  const edgesCount = snap?.counts?.edges ?? (Array.isArray(snap?.edges) ? snap.edges.length : 0);
  const ts = normalizeRealTestSuite(snap);
  const orchSessions = Array.isArray(orchData?.sessions) ? orchData.sessions.filter(s => s && s.poolStatus !== 'archived') : [];

  const root = mk('div', null, 'st-overview-shell');
  root.setAttribute('data-testid', 'real-project-inspector');

  // Top Header Card
  const headOuter = mk('div', null, 'bezel-outer');
  const headCard = mk('div', null, 'bezel-inner real-repo-header');

  const topRow = mk('div', null, 'st-focus-card-head');
  const idLeft = mk('div');
  const titleLine = mk('div', null, 'st-focus-title-row');
  const repoTitle = sanitizeRealInspectorCopy(repo?.displayName || repo?.name || snap?.repoName || t('orchestration.local_project'), navState);
  titleLine.append(
    mk('h1', repoTitle, 'st-focus-h2'),
    ...(repo?.groupLabel ? [badge(sanitizeRealInspectorCopy(repo.groupLabel, navState), 'zinc')] : []),
    ...(repo?.repoRoleLabel || snap?.repoRoleLabel ? [badge(repo?.repoRoleLabel || snap?.repoRoleLabel, 'blue')] : []),
    ...(snap?.configStatus === 'unconfigured' ? [badge(t('orchestration.business_dir'), 'amber')] : []),
  );
  idLeft.append(titleLine);
  if (repo?.description) {
    idLeft.append(mk('div', sanitizeRealInspectorCopy(repo.description, navState), 'st-muted-xs'));
  }

  const actions = mk('div', null, 'st-focus-title-row');
  actions.append(
    testBtn(t('orchestration.refresh'), 'real-repo-refresh-btn', 'pill-btn outlined', () => {
      opts.onRefreshRealRepo?.();
    }),
    testBtn(t('orchestration.open_dir'), 'real-repo-open-dir-btn', 'pill-btn outlined', () => {
      opts.onOpenLocalDir?.();
    }, navState?.consumerLockMode === 'locked_consumer'),
  );
  topRow.append(idLeft, actions);
  headCard.append(topRow);

  const selectSubTab = nextTab => {
    setRealProjectSubTab(state, nextTab);
    if (typeof opts.onSelectRealProjectTab === 'function') {
      opts.onSelectRealProjectTab(nextTab);
    } else {
      onStateChange();
    }
  };

  // 4 Real KPI Capsules
  const kpiStrip = mk('div', null, 'real-repo-kpi-strip');
  const mkKpi = (tid, text, tabTarget) => {
    const b = testBtn(text, tid, `real-repo-kpi-pill${activeTab === tabTarget ? ' is-current' : ''}`, () => selectSubTab(tabTarget));
    return b;
  };
  kpiStrip.append(
    mkKpi('real-repo-kpi-nodes', t('orchestration.artifact_code_node_nodescount', { nodes_count: nodesCount }), 'graph'),
    mkKpi('real-repo-kpi-edges', t('orchestration.traceability_lock_edgescount', { edges_count: edgesCount }), 'locks'),
    mkKpi('real-repo-kpi-tests', t('orchestration.tests_case_ts_summary_e2ecasecount_e2e_ts_summary_testfilecount_script', { e2e_case_count: ts.summary.e2eCaseCount, test_file_count: ts.summary.testFileCount }), 'tests'),
    mkKpi('real-repo-kpi-sessions', t('orchestration.link_child_session_orchsessions_length', { length: orchSessions.length }), 'orchestration'),
  );
  headCard.append(kpiStrip);

  // 4 First-Class Sub-Tabs
  const tabBar = mk('div', null, 'real-repo-tabs');
  tabBar.setAttribute('role', 'tablist');
  for (const [tabId, label] of [
    ['graph', t('orchestration.artifact_dependency')],
    ['tests', t('orchestration.tests_case_measured_receipt')],
    ['orchestration', t('orchestration.task_host_session')],
    ['locks', t('orchestration.code_lock_review_alignment')],
  ]) {
    const isAct = activeTab === tabId;
    const tb = testBtn(label, `real-repo-tab-${tabId}`, `pill-btn${isAct ? ' active' : ''}`, () => selectSubTab(tabId));
    tb.setAttribute('role', 'tab');
    tb.setAttribute('aria-selected', String(isAct));
    tabBar.append(tb);
  }
  headCard.append(tabBar);
  headOuter.append(headCard);
  root.append(headOuter);

  // Active Sub-Tab Body
  if (!snap && opts.loading) {
    const loadingCard = mk('div', null, 'st-card st-focus-card');
    loadingCard.append(mk('div', t('orchestration.in_progress_load_local_project_artifact_graph_tests_receipt_host_session'), 'st-muted-xs'));
    root.append(loadingCard);
  } else if (activeTab === 'graph') {
    root.append(renderRealGraphSubTab(doc, state, snap, opts, onStateChange));
  } else if (activeTab === 'tests') {
    root.append(renderRealTestsSubTab(doc, snap, navState, opts));
  } else if (activeTab === 'orchestration') {
    root.append(renderRealOrchestrationSubTab(doc, state, navState, orchData, opts, onStateChange));
  } else if (activeTab === 'locks') {
    root.append(renderRealLocksSubTab(doc, snap, alignment, opts));
  }

  preserveScrollAndFocus(host, () => {
    host.replaceChildren(root);
  }, { doc });
}
