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
import { normalizeRequirementsPayload } from './requirements-mod-shared.mjs';
import {
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
  renderReviewGateBlockerBanner,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

function buildDeriveTasksPrompt(curRepoName, selectedReqs = []) {
  if (!Array.isArray(selectedReqs) || selectedReqs.length === 0) {
    return `请根据当前项目「${curRepoName}」的需求清单，拆解出可执行的开发与验证任务列表（注明涉及文件与验收标准）。`;
  }
  const lines = selectedReqs.map(it => {
    const id = String(it.id || '').trim();
    const title = String(it.title || '').trim();
    const status = String(it.status || 'planned').trim();
    const summary = String(it.expectedOutcome || it.summary || '').trim().slice(0, 140);
    return `- [${id}]（${status}）${title}${summary ? `：${summary}` : ''}`;
  });
  return [
    `请根据当前项目「${curRepoName}」以下已选需求，拆解出可执行的开发与验证任务列表（注明涉及文件、前置依赖与验收标准）：`,
    ...lines,
  ].join('\n');
}

function renderRequirementTaskPickerCard(doc, {
  mk,
  testBtn,
  cleanState,
  orchState,
  curRepoId,
  curRepoName,
  writable,
  onOpenTab,
  onToast,
  onOpenAnchorSession,
  remountOrchestrationIfActive,
}) {
  const rq = cleanState.requirements;
  const payload = rq.dataByRepo?.[curRepoId] || null;
  const allItems = Array.isArray(payload?.requirements)
    ? payload.requirements
    : (Array.isArray(payload?.items) ? payload.items : []);
  const activeItems = allItems.filter(it => String(it?.disposition || '') !== 'dropped');
  const displayItems = activeItems.length > 0 ? activeItems : allItems;
  const loading = Boolean(rq.loadingByRepo?.[curRepoId]);

  if (!orchState.deriveSelectedIdsByRepo || typeof orchState.deriveSelectedIdsByRepo !== 'object') {
    orchState.deriveSelectedIdsByRepo = {};
  }
  if (!Array.isArray(orchState.deriveSelectedIdsByRepo[curRepoId]) && displayItems.length > 0) {
    const actionable = displayItems.filter(it => (
      !['done', 'verified', 'accepted'].includes(String(it?.status || ''))
      && it?.satisfaction !== 'verified_satisfied'
      && it?.computedSatisfaction !== 'verified_satisfied'
    ));
    const pool = actionable.length > 0
      ? actionable
      : displayItems.filter(it => ['active', 'planned', 'draft'].includes(String(it?.status || '')));
    const picked = (pool.length > 0 ? pool : displayItems).slice(-5);
    orchState.deriveSelectedIdsByRepo[curRepoId] = picked.map(it => it.id);
  }
  const selectedIdSet = new Set(Array.isArray(orchState.deriveSelectedIdsByRepo[curRepoId]) ? orchState.deriveSelectedIdsByRepo[curRepoId] : []);
  const selectedReqs = displayItems.filter(it => selectedIdSet.has(it.id));

  const card = mk('div', null, 'st-card st-wb-section-stack');
  card.setAttribute('data-testid', 'orch-derive-from-req-panel');

  const hdr = mk('div', null, 'st-graph-controls');
  hdr.append(mk('strong', `从已有需求派生开发任务 - ${curRepoName}`));
  hdr.append(testBtn('收起', 'orch-derive-close-btn', 'st-btn st-btn-xs', () => {
    orchState.derivePickerOpen = false;
    remountOrchestrationIfActive();
  }));
  card.append(hdr);

  if (loading) {
    card.append(mk('div', '正在读取当前仓库需求清单...', 'st-muted-xs'));
    return card;
  }

  if (displayItems.length === 0) {
    card.append(mk('div', `当前仓库「${curRepoName}」暂无可选需求条目；可直接前往 ① 对话生成任务，或先在 ② 新建需求。`, 'st-muted-xs'));
    const fallbackRow = mk('div', null, 'st-graph-controls');
    fallbackRow.append(
      testBtn('带入默认指令到 ① 对话', 'orch-derive-fallback-dialogue-btn', 'st-btn st-btn-xs st-btn-emerald', () => {
        cleanState.dialogue.composerText = buildDeriveTasksPrompt(curRepoName, []);
        orchState.derivePickerOpen = false;
        onOpenTab?.('dialogue');
        onToast?.('已在对话输入框预填任务拆解指令，点击发送即可生成开发任务', { tone: 'indigo' });
      }),
      testBtn('前往 ② 需求清单新建需求', 'orch-derive-goto-reqs-btn', 'st-btn st-btn-xs', () => {
        cleanState.requirements.subView = 'ledger';
        cleanState.requirements.createFormOpen = true;
        orchState.derivePickerOpen = false;
        onOpenTab?.('requirements');
      }),
    );
    card.append(fallbackRow);
    return card;
  }

  const bulkRow = mk('div', null, 'st-graph-controls');
  bulkRow.append(
    mk('span', `已选 ${selectedReqs.length}/${displayItems.length} 项需求`, 'st-muted-xs st-tabular'),
    testBtn('全选未淘汰', 'orch-derive-select-all-btn', 'st-btn st-btn-xs', () => {
      orchState.deriveSelectedIdsByRepo[curRepoId] = displayItems.map(it => it.id);
      remountOrchestrationIfActive();
    }),
    testBtn('清空', 'orch-derive-clear-all-btn', 'st-btn st-btn-xs', () => {
      orchState.deriveSelectedIdsByRepo[curRepoId] = [];
      remountOrchestrationIfActive();
    }),
  );
  card.append(bulkRow);

  const listWrap = mk('div', null, 'st-wb-section-stack');
  for (const item of displayItems) {
    const row = mk('label', null, 'st-graph-controls');
    row.setAttribute('data-testid', `orch-derive-req-item-${item.id}`);
    const cb = doc.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedIdSet.has(item.id);
    cb.setAttribute('data-testid', `orch-derive-req-check-${item.id}`);
    cb.addEventListener('change', () => {
      const next = new Set(Array.isArray(orchState.deriveSelectedIdsByRepo[curRepoId]) ? orchState.deriveSelectedIdsByRepo[curRepoId] : []);
      if (cb.checked) next.add(item.id);
      else next.delete(item.id);
      orchState.deriveSelectedIdsByRepo[curRepoId] = [...next];
      remountOrchestrationIfActive();
    });
    row.append(
      cb,
      mk('span', item.id, 'st-tabular'),
      mk('span', String(item.title || ''), 'st-strong-sm'),
      mk('span', `${item.status || 'planned'} / ${item.disposition || 'pending'}`, 'st-muted-xs'),
    );
    listWrap.append(row);
  }
  card.append(listWrap);

  const actRow = mk('div', null, 'st-graph-controls');
  const submitDialogueBtn = testBtn('带入选中需求到 ① 对话派生任务', 'orch-derive-submit-dialogue-btn', 'st-btn st-btn-xs st-btn-emerald', () => {
    const picked = selectedReqs.length > 0 ? selectedReqs : [displayItems[0]];
    cleanState.dialogue.composerText = buildDeriveTasksPrompt(curRepoName, picked);
    orchState.derivePickerOpen = false;
    onOpenTab?.('dialogue');
    onToast?.(`已将 ${picked.length} 项需求带入 ① 对话输入框，点击发送即可派生开发任务`, { tone: 'indigo' });
  });
  actRow.append(submitDialogueBtn);

  if (writable && typeof onOpenAnchorSession === 'function') {
    const implBtn = testBtn('直接启动实现会话', 'orch-launch-impl-session-btn', 'st-btn st-btn-xs', () => {
      const picked = selectedReqs.length > 0 ? selectedReqs : [displayItems[0]];
      const lead = picked[0];
      orchState.derivePickerOpen = false;
      void onOpenAnchorSession({
        anchor: lead
          ? {
              kind: 'requirement',
              uid: lead.uid || `requirement:${lead.id}`,
              code: lead.id,
              path: lead.sourcePath || '',
              title: lead.title || lead.id,
            }
          : { kind: 'stage', uid: 'stage:orchestration', title: '开发与任务' },
        dispatchTier: 'exec',
        toolProfile: 'code_and_test',
        role: 'build',
        title: lead ? `实现需求：${lead.title || lead.id}` : `开发实现：${curRepoName}`,
        repoId: curRepoId,
        prompt: `${buildDeriveTasksPrompt(curRepoName, picked)}\n\n请按上述需求落实具体代码与测试改动，并在改动完成后运行对应验证以便在事务确认卡中审阅 Diff。`,
        autoSend: false,
      });
    });
    implBtn.setAttribute('data-dispatch', 'exec');
    actRow.append(implBtn);
  }

  if (selectedReqs.length === 1 && typeof onOpenAnchorSession === 'function') {
    const onlyReq = selectedReqs[0];
    actRow.append(testBtn(`为 ${onlyReq.id} 开启专项会话`, 'orch-derive-anchor-session-btn', 'st-btn st-btn-xs', () => {
      orchState.derivePickerOpen = false;
      void onOpenAnchorSession({
        anchor: {
          kind: 'requirement',
          uid: onlyReq.uid || `requirement:${onlyReq.id}`,
          code: onlyReq.id,
          path: onlyReq.sourcePath || '',
          title: onlyReq.title || onlyReq.id,
        },
        dispatchTier: 'think',
        role: 'clarify',
        title: `任务拆解：${onlyReq.id} ${onlyReq.title || ''}`.trim(),
        repoId: curRepoId,
        prompt: buildDeriveTasksPrompt(curRepoName, [onlyReq]),
        autoSend: false,
      });
    }));
  }

  actRow.append(testBtn(writable ? '前往 ② 拆解下游制品' : '前往 ② 查看需求清单', 'orch-derive-goto-downstream-btn', 'st-btn st-btn-xs', () => {
    const picked = selectedReqs[0] || displayItems[0];
    cleanState.requirements.subView = 'ledger';
    if (picked?.id) {
      cleanState.requirements.highlightedReqId = picked.id;
      cleanState.requirements.expandedDetailId = picked.id;
      cleanState.requirements.decomposeOpenReqId = picked.id;
    }
    orchState.derivePickerOpen = false;
    onOpenTab?.('requirements');
  }));
  card.append(actRow);

  return card;
}

export function mountCleanOrchestrationModule(host, opts = {}) {
  const {
    doc = document,
    state,
    snap = state?.snap || null,
    repo,
    repoId,
    writable = true,
    apiJson,
    onToast,
    onOpenTab,
    onOpenAnchorSession,
    onStateChange,
    onBindRealSession,
    mountExistingRuntimePanel,
  } = opts;
  const { mk, testBtn } = createDom(doc);
  if (!hasValidSelectedRepo(state, { repoId, repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'orchestration',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const cleanState = ensureCleanShellState(state);
  const orchState = cleanState.orchestration;
  const curRepoId = repoId || state?.repoId || 'default';
  const resolvedRepo = repo || (Array.isArray(state?.repos) ? state.repos.find(r => r.id === curRepoId) : null) || null;
  const curRepoName = resolvedRepo?.name || snap?.repoName || curRepoId;
  const remountOrchestrationIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'orchestration') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanOrchestrationModule(host, opts);
    }
  };
  const triggerLoadRepoRequirements = (force = false) => {
    const rq = cleanState.requirements;
    if (!force && (Object.hasOwn(rq.dataByRepo, curRepoId) || rq.loadingByRepo[curRepoId])) return;
    if (typeof apiJson !== 'function') return;
    rq.loadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(res, snap);
      })
      .catch(() => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(null, snap);
      })
      .finally(() => {
        rq.loadingByRepo[curRepoId] = false;
        remountOrchestrationIfActive();
      });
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
    const reviewGate = computeActiveReviewGateState(state, snap, curRepoId);
    if (reviewGate.blocked) {
      const gateBanner = renderReviewGateBlockerBanner(doc, reviewGate, {
        onGoReview: () => {
          cleanState.requirements.subView = 'review';
          onOpenTab?.('requirements');
        },
      });
      if (gateBanner) primaryCanvas.append(gateBanner);
    }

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

    if (orchState.derivePickerOpen && !reviewGate.blocked) {
      primaryCanvas.append(renderRequirementTaskPickerCard(doc, {
        mk,
        testBtn,
        cleanState,
        orchState,
        curRepoId,
        curRepoName,
        writable,
        onOpenTab,
        onToast,
        onOpenAnchorSession,
        remountOrchestrationIfActive,
      }));
    }

    primaryCanvas.append(renderRealOrchestrationSubTab(
      doc,
      state,
      state.navState,
      state.realOrchestration,
      {
        onCreateTasksFromRequirements: () => {
          if (reviewGate.blocked) {
            onToast?.(`前置审阅门禁阻断：本轮尚有 ${reviewGate.blockingCount || reviewGate.unresolvedAnnotations} 项内容未完成审阅，请先前往阶段②审阅并完成签收。`, { tone: 'warn' });
            return;
          }
          orchState.derivePickerOpen = !orchState.derivePickerOpen;
          if (orchState.derivePickerOpen) {
            triggerLoadRepoRequirements(false);
          }
          remountOrchestrationIfActive();
        },
        repo: resolvedRepo,
        onBindRealSession,
        onNavigateTab: onOpenTab,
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
    orchFold.append(mk('summary', `协作会话索引与绑定明细（${tasksCount} 任务 / ${sessionsCount} 会话）`));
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
