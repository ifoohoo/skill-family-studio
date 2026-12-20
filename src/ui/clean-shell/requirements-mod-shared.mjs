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
// 需求台账共享常量、数据归一化与顶部页签摘要条渲染

import {
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  renderCanonicalPageSummaryStrip,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

const REQUIREMENT_READER_TERM_REPLACEMENTS = [
  ['ACP / DSH / 外挂宿主', '多宿主与外部执行器'],
  ['ACP', '多宿主智能体对话'],
  ['DSH', 'DeepSeek Harness'],
  ['CSRF', '请求防伪校验'],
  ['RBAC', '角色权限'],
];
export function humanizeRequirementReaderTitle(value) {
  let text = String(value || '');
  for (const [from, to] of REQUIREMENT_READER_TERM_REPLACEMENTS) text = text.split(from).join(to);
  return text;
}

export const DISPOSITION_META = Object.freeze({
  retained: { label: '保留', tone: 'indigo' },
  deferred: { label: '暂缓执行', tone: 'purple' },
  merged: { label: '已合并去重', tone: 'amber' },
  abandoned: { label: '已放弃', tone: 'rose' },
});

export const SATISFACTION_META = Object.freeze({
  verified_satisfied: { label: '已验证满足', tone: 'emerald' },
  traceability_locked: { label: '已锁代码追溯（待跑测试）', tone: 'indigo' },
  design_linked: { label: '已关联下游设计', tone: 'indigo' },
  implemented_unverified: { label: '已实现待验', tone: 'indigo' },
  partial: { label: '部分承接', tone: 'amber' },
  not_applicable: { label: '按处置不计满足', tone: 'zinc' },
  uncovered: { label: '待拆解承接', tone: 'zinc' },
});

export function normalizeInteractiveReqItem(it) {
  if (!it || typeof it !== 'object') return it;
  const allocs = Array.isArray(it.allocations) ? it.allocations : [];
  const rawTargets = Array.isArray(it.allocatedTargets || it.downstreamTargets || it.inRepoTargets)
    ? (it.allocatedTargets || it.downstreamTargets || it.inRepoTargets)
    : allocs.map(a => (
      typeof a === 'string'
        ? a
        : (a?.targetRepoName || a?.targetRepoId || a?.sliceTitle || a?.targetUid || '')
    )).filter(Boolean);
  return {
    ...it,
    id: it.id || it.reqId || '',
    quote: it.quote ?? it.rawQuote ?? it.summary ?? '',
    dispositionReason: it.dispositionReason ?? it.dispositionNote ?? '',
    satisfaction: it.computedSatisfaction ?? it.satisfaction ?? it.derivedStatus ?? 'uncovered',
    category: it.category ?? it.demandKind ?? 'business',
    allocatedTargets: rawTargets,
    path: it.path ?? it.sourcePath ?? '',
  };
}

export function normalizeRequirementsPayload(rawRes, snap) {
  if (rawRes && rawRes.ok !== false && Array.isArray(rawRes.requirements || rawRes.items)) {
    const rawItems = rawRes.requirements || rawRes.items;
    return {
      ok: true,
      fromFallback: false,
      requirements: rawItems.map(normalizeInteractiveReqItem),
      stats: rawRes.stats || rawRes.summary || null,
      requirementMeta: rawRes.requirementMeta || null,
      artifactMeta: rawRes.artifactMeta || null,
      ledgerPath: rawRes.ledgerPath || rawRes.sourcePath || '',
      readonly: rawRes.writable === false || Boolean(rawRes.readonly),
    };
  }
  const reqNodes = (snap?.nodes || []).filter(n => n.type === 'requirement');
  const items = reqNodes.map(n => ({
    id: n.code || n.uid,
    title: n.title || n.code || n.uid,
    quote: n.summary || '',
    status: n.status || undefined,
    disposition: n.status === 'deferred' ? 'deferred' : 'retained',
    satisfaction: 'uncovered',
    allocatedTargets: (snap?.edges || [])
      .filter(e => e.to === n.uid || e.from === n.uid)
      .slice(0, 4)
      .map(e => (e.to === n.uid ? e.from : e.to)),
    category: 'business',
    path: n.path || '',
  }));
  return {
    ok: true,
    fromFallback: true,
    requirements: items,
    stats: null,
    ledgerPath: '',
    readonly: false,
  };
}

export function renderRequirementsSummaryStrip(doc, {
  state,
  snap,
  opts,
  rq,
  curRepoId,
  writable,
  isUnconfRepo,
  counts,
  triggerLoadRequirements,
  remountRequirementsIfActive,
}) {
  if (rq.subView === 'slices') {
    const slicesCount = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices.length : 0;
    return renderCanonicalPageSummaryStrip(doc, {
      pageId: 'requirements',
      statusTone: slicesCount > 0 ? 'indigo' : 'zinc',
      exitAssertionsPassed: areModuleExitAssertionsAllPassed(state, snap, opts, 'requirements', false),
      conclusionText: `正在查看功能切片拆分与改动影响看板（共 ${slicesCount} 个交付切片）；点击表格行可直接查看或启动执行，底层变更明细默认收起在页底。`,
      secondaryActions: typeof opts.onOpenTab === 'function'
        ? [{ label: '前往制品图谱 ›', testId: 'req-go-graph-btn', onClick: () => opts.onOpenTab('graph') }]
        : [],
      primaryAction: {
        label: '刷新拆分看板',
        testId: 'req-slices-refresh-primary-btn',
        onClick: () => {
          state.wbSlicesBoard = null;
          rq._slicesForceRefresh = true;
          remountRequirementsIfActive();
        },
      },
    });
  }
  if (rq.subView === 'review') {
    const revGate = computeActiveReviewGateState(state, snap, curRepoId);
    const allReviewed2 = !revGate.blocked && (revGate.activeTotal > 0 || revGate.baselineTotal > 0);
    renderCanonicalPageSummaryStrip(doc, {
      pageId: 'requirements',
      statusTone: allReviewed2 ? 'emerald' : 'indigo',
      exitAssertionsPassed: allReviewed2 && areModuleExitAssertionsAllPassed(state, snap, opts, 'requirements', false),
      conclusionText: '',
      secondaryActions: [],
      primaryAction: allReviewed2 && typeof opts.onOpenTab === 'function'
        ? {
            label: '前往 ③ 开发与任务 ›',
            testId: 'req-review-go-build-btn',
            onClick: () => opts.onOpenTab('orchestration'),
          }
        : {
            label: revGate.blockingCount > 0 ? `跳至下一篇待审 (剩余 ${revGate.blockingCount} 篇) →` : '跳至下一篇待审 →',
            testId: 'req-review-next-pending-btn',
            onClick: () => {
              opts.onJumpNextPendingReview?.();
            },
          },
    });
    return null;
  }

  const toggleCreateOpen = () => {
    rq.createFormOpen = !rq.createFormOpen;
    rq.createError = null;
    rq.createReadOnlyHandoff = null;
    remountRequirementsIfActive();
  };
  const refreshLedger = () => {
    delete rq.dataByRepo[curRepoId];
    triggerLoadRequirements(true);
    remountRequirementsIfActive();
  };
  const reqLedgerExitPassed = !isUnconfRepo
    && (rq.subView || 'ledger') === 'ledger'
    && areModuleExitAssertionsAllPassed(
      state,
      snap,
      opts,
      'requirements',
      counts.retained > 0 && counts.verified === counts.retained,
    );
  const hideNaturalChangePrimary = state?.uiPersona === 'colleague' || Boolean(state?.consumerLocked);
  const conclusionBase = `当前共收录 ${counts.total} 条需求（纳入范围 ${counts.retained} 条，其中已验证满足 ${counts.verified} 条 | 暂缓或合并 ${counts.deferred + counts.merged} 条）`;
  return renderCanonicalPageSummaryStrip(doc, {
    pageId: 'requirements',
    statusTone: isUnconfRepo ? 'amber' : (counts.total > 0 ? 'emerald' : 'zinc'),
    exitAssertionsPassed: reqLedgerExitPassed,
    conclusionText: isUnconfRepo
      ? `${conclusionBase}；当前目录尚未创建追溯配置，新增需求将先写入隔离台账。`
      : `${conclusionBase}。`,
    secondaryActions: isUnconfRepo
      ? [
          { label: rq.createFormOpen ? '收起新增表单' : '＋ 新增需求', testId: 'req-create-open-btn', onClick: toggleCreateOpen },
          { label: '刷新', testId: 'req-refresh-btn', onClick: refreshLedger },
        ]
      : [
          ...(!hideNaturalChangePrimary
            ? [{ label: rq.createFormOpen ? '收起新增表单' : '＋ 新增需求', testId: 'req-create-open-btn', onClick: toggleCreateOpen }]
            : []),
          { label: '刷新', testId: 'req-refresh-btn', onClick: refreshLedger },
        ],
    primaryAction: isUnconfRepo
      ? {
          label: '初始化项目追溯配置',
          testId: 'page-primary-init-trace-btn',
          disabled: !writable,
          ...(!writable ? { title: '当前处于只读浏览模式（--readonly），无法写入配置文件' } : {}),
          onClick: () => {
            if (!writable) return;
            opts.onTriggerInitTrace?.();
          },
        }
      : (hideNaturalChangePrimary
          ? null
          : {
              label: '用大白话提出方案调整 →',
              testId: 'req-natural-change-cta-btn',
              disabled: !writable,
              ...(!writable ? { title: '当前处于只读浏览模式（--readonly），无法发起对话调整方案' } : {}),
              onClick: () => {
                if (!writable || typeof opts.onOpenTab !== 'function') return;
                const dlgState = ensureCleanShellState(state).dialogue;
                if (typeof dlgState.composerText !== 'string') dlgState.composerText = '';
                opts.onOpenTab('dialogue');
                const focusComposer = () => {
                  const input = doc.querySelector?.('[data-testid="clean-acp-composer-input"]');
                  if (input && typeof input.focus === 'function') input.focus();
                };
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusComposer);
                else focusComposer();
              },
            }),
  });
}
