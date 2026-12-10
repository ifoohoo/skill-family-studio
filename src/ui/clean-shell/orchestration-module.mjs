// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderRealOrchestrationSubTab } from '../overview-ui.mjs';
import {
  areModuleExitAssertionsAllPassed,
  createDom,
  renderCanonicalPageSummaryStrip,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

export function mountCleanOrchestrationModule(host, opts = {}) {
  const {
    doc = document,
    state,
    snap = state?.snap || null,
    repo,
    repoId,
    onStateChange,
    onBindRealSession,
    mountExistingRuntimePanel,
  } = opts;
  const { mk, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const orchState = cleanState.orchestration;
  const curRepoId = repoId || state?.repoId || 'default';
  const remountOrchestrationIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'orchestration') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanOrchestrationModule(host, opts);
    }
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-orchestration');

    const orchData = state.realOrchestration || {};
    const tasksCount = Array.isArray(orchData.tasks) ? orchData.tasks.length : 0;
    const allOrchSessions = Array.isArray(orchData.sessions) ? orchData.sessions : [];
    const unboundIds = Array.isArray(orchData.unboundSessionIds)
      ? orchData.unboundSessionIds
      : (Array.isArray(orchData.unboundSessions) ? orchData.unboundSessions : []);
    const unboundIdSet = new Set(unboundIds);
    const boundSessionsCount = allOrchSessions.filter(s => (
      s && ((Array.isArray(s.boundTaskIds) && s.boundTaskIds.length > 0) || s.poolStatus === 'bound')
    )).length;
    const unboundRootCount = allOrchSessions.filter(s => (
      s
      && !s.parentSessionId
      && (!Array.isArray(s.boundTaskIds) || s.boundTaskIds.length === 0)
      && (s.poolStatus === 'unbound_pool' || unboundIdSet.has(s.sessionId))
    )).length;
    const unboundCount = unboundRootCount;
    const sessionsCount = boundSessionsCount;

    const otherOrArchivedSessionsCount = Math.max(0, allOrchSessions.length - sessionsCount - unboundCount);
    const orchSessBreakdown = otherOrArchivedSessionsCount > 0
      ? `（本仓待归属 ${unboundCount} 个 + 他仓/已归档 ${otherOrArchivedSessionsCount} 个，共扫描 ${allOrchSessions.length} 个会话）`
      : (unboundCount > 0 ? `（另有本仓待归属主会话 ${unboundCount} 个）` : '');

    // Tier 1: 统一内联副标题与标签栏操作
    wrap.append(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'orchestration',
      statusTone: orchState.subView === 'runtime' ? 'indigo' : (tasksCount > 0 ? 'emerald' : 'zinc'),
      exitAssertionsPassed: orchState.subView !== 'runtime' && areModuleExitAssertionsAllPassed(state, snap, opts, 'orchestration', false),
      conclusionText: orchState.subView === 'runtime'
        ? '当前正在查看跨仓执行计划树、原始会话日志流与运行锁排障状态；可随时切回任务拓扑视图。'
        : `已识别 ${tasksCount} 项开发规格任务与 ${sessionsCount} 个已关联任务会话${orchSessBreakdown}；可在下方派生任务或归属会话。`,
      primaryAction: null,
    }));

    // Tier 2: 主工作区
    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    const subNav = mk('div', null, 'st-card st-clean-subnav');
    const pills = mk('div', null, 'st-segmented-control');
    pills.append(
      testBtn('任务与会话拓扑', 'orch-subview-topology', `st-seg-btn${orchState.subView === 'topology' ? ' is-active' : ''}`, () => {
        orchState.subView = 'topology';
        remountOrchestrationIfActive();
      }),
      testBtn('运行日志与锁排障', 'orch-subview-runtime', `st-seg-btn${orchState.subView === 'runtime' ? ' is-active' : ''}`, () => {
        orchState.subView = 'runtime';
        remountOrchestrationIfActive();
      }),
    );
    subNav.append(pills);
    primaryCanvas.append(subNav);

    if (orchState.subView === 'runtime') {
      const rtSlot = mk('div', null, 'clean-orch-runtime-slot');
      primaryCanvas.append(rtSlot);
      wrap.append(primaryCanvas);

      const rtFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      rtFold.setAttribute('data-testid', 'orch-diagnostics-fold');
      rtFold.setAttribute('data-preserve-key', 'orch-diagnostics-fold');
      rtFold.append(mk('summary', `任务与会话计数明细（${tasksCount} 任务 / ${sessionsCount} 会话 / ${unboundCount} 待归属）`));
      const rtFoldBody = mk('div', null, 'st-page-diagnostics-body');
      rtFoldBody.append(mk('div', `任务 ${tasksCount} | 已关联会话 ${sessionsCount} | 待归属会话 ${unboundCount}`, 'st-muted-xs st-tabular'));
      rtFold.append(rtFoldBody);
      wrap.append(rtFold);

      host.append(wrap);
      if (typeof mountExistingRuntimePanel === 'function') {
        mountExistingRuntimePanel(rtSlot);
      }
      return;
    }

    primaryCanvas.append(renderRealOrchestrationSubTab(
      doc,
      state,
      state.navState,
      state.realOrchestration,
      {
        onCreateTasksFromRequirements: () => {
          const cs = ensureCleanShellState(state);
          cs.dialogue.composerText = `请根据当前项目「${curRepoName}」的需求清单，拆解出可执行的开发与验证任务列表（注明涉及文件与验收标准）。`;
          onOpenTab?.('dialogue');
          onToast?.('已在对话输入框预填任务拆解指令，点击发送即可生成开发任务', { tone: 'indigo' });
        },
        repo: repo || (Array.isArray(state.repos) ? state.repos.find(r => r.id === (repoId || state.repoId)) : null),
        onBindRealSession,
        onNavigateTab: opts.onOpenTab,
      },
      () => {
        onStateChange?.();
        remountOrchestrationIfActive();
      },
    ));
    wrap.append(primaryCanvas);

    // Tier 3: 默认折叠运行摘要详情
    const orchFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    orchFold.setAttribute('data-testid', 'orch-diagnostics-fold');
    orchFold.setAttribute('data-preserve-key', 'orch-diagnostics-fold');
    orchFold.append(mk('summary', `多宿主会话索引与绑定明细（${tasksCount} 任务 / ${sessionsCount} 会话）`));
    const orchFoldBody = mk('div', null, 'st-page-diagnostics-body');
    orchFoldBody.append(mk('div', `已扫描任务 ${tasksCount} | 已绑定会话 ${sessionsCount} | 待归属池 ${unboundCount}`, 'st-muted-xs st-tabular'));
    orchFold.append(orchFoldBody);
    wrap.append(orchFold);

    host.append(wrap);
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 模块 6：试用与发布（无真实发布时绝不渲染假业务单据；常驻 .skillpack 打包导出同步与发布准出检查）
 */
