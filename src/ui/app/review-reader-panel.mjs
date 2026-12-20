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
// 逐篇文档审阅面板（目录树筛选、状态过滤与文档阅读器联动）

import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  createIndependentReviewPill,
  renderIndependentReviewSummaryBanner,
} from './review-receipts-view.mjs';
import {
  GLOSSARY,
  renderEntityBrief,
} from '../tooltips.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import {
  STATUS_META,
  appActions,
  countRepoProgress,
  el,
  getEffectiveStatus,
  state,
} from './state-and-dom.mjs';
import { showStudioToast } from './api-and-feedback.mjs';
import {
  findNextPendingHumanItem,
  hasSavedDraft,
} from './review-reader-core.mjs';
import { mountDocumentReader } from './review-reader-doc.mjs';
import { renderAlignmentOverview } from './review-reader-alignment.mjs';

export function renderReviewPanel() {
  const host = document.getElementById('st-panel-review');
  const prevSidebar = host.querySelector('.st-review-sidebar');
  const prevSidebarTop = prevSidebar ? prevSidebar.scrollTop : 0;
  host.replaceChildren();
  if (state.repos.length === 0) {
    const empty = el('div', null, 'st-card st-guide-section');
    empty.append(
      el('h3', '当前工作区未发现受管仓库', ''),
      el('p', '请从包含 artifact-graph.config.yaml 的技能族目录启动控制台，或直接点击下方按钮接入本地项目。', 'st-muted-xs'),
    );
    empty.firstChild.style.marginTop = '0';
    const addBtn = el('button', '＋ 添加本地项目', 'st-btn st-btn-primary');
    addBtn.type = 'button';
    addBtn.disabled = !state.writable;
    addBtn.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
    empty.append(addBtn);
    host.append(empty);
    return;
  }
  if (!state.snap) { host.append(el('p', '正在加载审阅清单…', 'st-muted-xs')); return; }

  const totalAlerts = state.alignment?.totalAlerts ?? 0;
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const prog = curRepo ? countRepoProgress(curRepo) : { decided: 0, total: state.snap.reviewItems?.length || 0 };
  const inCleanShell = appActions.isCleanShellActive();
  const banner = el('div', null, 'st-guided-banner');
  const leftControls = el('div', null, 'st-graph-controls');
  const stepFlow = el('div', null, inCleanShell ? 'st-segmented-control' : 'st-step-flow');
  const step1Btn = el(
    'button',
    inCleanShell
      ? `需求与代码对齐${totalAlerts > 0 ? ` (${totalAlerts} 告警)` : ''}`
      : `① 核对需求与代码对齐${totalAlerts > 0 ? ` (${totalAlerts} 告警)` : ''}`,
    `${inCleanShell ? 'st-seg-btn' : 'st-step-btn'}${state.reviewMode === 'alignment' ? ' is-active' : ''}`,
  );
  step1Btn.type = 'button';
  step1Btn.addEventListener('click', () => { state.reviewMode = 'alignment'; renderReviewPanel(); });
  const step2Btn = el(
    'button',
    inCleanShell
      ? `逐篇正文阅读 (已审 ${prog.decided}/${prog.total})`
      : `② 按顺序逐篇审阅 (已审 ${prog.decided}/${prog.total})`,
    `${inCleanShell ? 'st-seg-btn' : 'st-step-btn'}${state.reviewMode === 'reader' ? ' is-active' : ''}`,
  );
  step2Btn.type = 'button';
  step2Btn.addEventListener('click', () => { state.reviewMode = 'reader'; renderReviewPanel(); });
  const flatAnns = Array.isArray(state.annotations)
    ? state.annotations
    : (state.annotations instanceof Map
        ? [...state.annotations.values()].flat()
        : Object.values(state.annotations || {}).flat());
  const repoAnnsOpen = flatAnns.filter(a => (
    a && !a.resolved && (!state.repoId || String(a.target || '').startsWith(`${state.repoId}::`) || String(a.target || '').startsWith(`repo:${state.repoId}:`))
  ));
  const step3Btn = el(
    'button',
    inCleanShell
      ? (repoAnnsOpen.length > 0 ? `派发修订给智能体 (${repoAnnsOpen.length})` : '前往 ③ 开发与任务 →')
      : '③ 导出验收结论',
    inCleanShell ? 'st-btn st-btn-xs' : 'st-step-btn',
  );
  step3Btn.type = 'button';
  step3Btn.setAttribute('data-testid', inCleanShell ? 'review-step3-dispatch-or-build-btn' : 'review-step3-export-btn');
  step3Btn.addEventListener('click', () => {
    if (!inCleanShell) {
      appActions.openExportDrawer();
      return;
    }
    if (repoAnnsOpen.length > 0) {
      const summaryLines = repoAnnsOpen.slice(0, 8).map((a, idx) => (
        `${idx + 1}. [${a.target || ''}${a.anchor ? `#${a.anchor}` : ''}] ${String(a.body || '').trim()}`
      ));
      const draftPrompt = `请根据以下 ${repoAnnsOpen.length} 条未解决审阅批注直接修订对应制品并验证：\n${summaryLines.join('\n')}`;
      const cs = ensureCleanShellState(state);
      cs.dialogue.composerText = draftPrompt;
      appActions.switchCleanTab('dialogue');
      showStudioToast(`已汇总 ${repoAnnsOpen.length} 条批注至「① 构想与对话」，直接点击发送即可由本机智能体原地修订`, { tone: 'indigo' });
      return;
    }
    if (prog.hasUnreviewedBlocking) {
      showStudioToast(`本轮尚有 ${prog.blockingCount || prog.unresolvedAnnotations} 项内容未完成审阅签收，完成审阅后方可进入下一步`, { tone: 'warn' });
      return;
    }
    appActions.switchCleanTab('orchestration');
  });
  if (inCleanShell && repoAnnsOpen.length === 0 && prog.hasUnreviewedBlocking) {
    step3Btn.disabled = true;
    step3Btn.title = `存在 ${prog.blockingCount || prog.unresolvedAnnotations} 项未审阅内容，完成后方可前往 ③ 开发与任务`;
  }
  if (inCleanShell) {
    stepFlow.append(step1Btn, step2Btn);
    leftControls.append(stepFlow);
    if (repoAnnsOpen.length > 0) leftControls.append(step3Btn);
  } else {
    stepFlow.append(step1Btn, el('span', '──▶', 'st-step-arrow'), step2Btn, el('span', '──▶', 'st-step-arrow'), step3Btn);
    leftControls.append(stepFlow);
  }

  const nextBtn = el('button', '跳至下一项待审条目 →', inCleanShell ? 'st-btn' : 'st-btn st-btn-primary');
  nextBtn.type = 'button';
  nextBtn.hidden = state.reviewMode === 'alignment';
  nextBtn.addEventListener('click', () => {
    const { item: nxt, allCompleted } = findNextPendingHumanItem(state.selectedUid);
    if (nxt) {
      state._reviewUserSelected = true;
      state.selectedUid = nxt.uid;
      state.selectedAnchor = null;
      state.reviewMode = 'reader';
      renderReviewPanel();
    } else if (allCompleted) {
      if (inCleanShell) {
        showStudioToast('当前仓库人读审阅项已全部签收完成，可直接前往「③ 开发与任务」推进实现', {
          tone: 'emerald',
          actionLabel: '前往 ③ 开发与任务 →',
          onAction: () => appActions.switchCleanTab('orchestration'),
        });
      } else {
        showStudioToast('当前仓库人读审阅项已全部签收完成，请点击「③ 导出验收结论」生成验收单', {
          tone: 'emerald',
          actionLabel: '打开 ③ 导出验收结论',
          onAction: appActions.openExportDrawer,
        });
      }
    }
  });
  if (!inCleanShell) {
    banner.append(leftControls, nextBtn);
    host.append(banner);
  } else {
    // P0-3: cleanShell 下彻底删除第 4 层同义导航条，直接进入逐篇正文审阅（仅当外部显式切到 alignment 时允许回到 reader）
    if (state.reviewMode === 'alignment') {
      const backReaderBar = el('div', null, 'st-guided-banner');
      const backBtn = el('button', `← 返回逐篇文档审阅 (已审 ${prog.decided}/${prog.total})`, 'st-btn st-btn-xs');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => { state.reviewMode = 'reader'; renderReviewPanel(); });
      backReaderBar.append(el('span', '需求与代码双向对齐总览', 'st-muted-xs'), backBtn);
      host.append(backReaderBar);
    }
  }

  if (state.reviewMode === 'alignment') {
    renderAlignmentOverview(host, { onRefreshReviewPanel: renderReviewPanel });
    return;
  }

  const split = el('div', null, 'st-review-split');
  const sidebar = el('aside', null, 'st-card st-review-sidebar');
  const readerCard = el('div', null, 'st-card');

  const searchInp = el('input', null, 'st-input');
  searchInp.id = 'st-review-search';
  searchInp.type = 'search';
  searchInp.placeholder = '搜索编号、标题或摘要…';
  searchInp.value = state.reviewQuery;
  sidebar.append(searchInp);

  const hasScopedBaseline = Number(prog.baselineTotal || 0) > 0 || Number(prog.referenceTotal || 0) > 0;
  if (hasScopedBaseline && !state.reviewScopeFilterByRepo) state.reviewScopeFilterByRepo = {};
  const scopeRepoKey = state.repoId || 'default';
  if (hasScopedBaseline && !state.reviewScopeFilterByRepo[scopeRepoKey]) {
    state.reviewScopeFilterByRepo[scopeRepoKey] = prog.activeTotal > 0 ? 'active' : 'all';
  }
  const activeScopeFilter = hasScopedBaseline ? (state.reviewScopeFilterByRepo[scopeRepoKey] || 'active') : 'all';
  const changedTestSpecCount = Math.max(0, Number(
    state.snap?.reviewScopeSummary?.changedTestSpecCount
    ?? (state.snap.reviewItems || []).filter(it => it && it.isTestSpec && it.isChangedInRound).length,
  ) || 0);
  if (hasScopedBaseline) {
    const scopeSel = el('select', null, 'st-select');
    scopeSel.setAttribute('aria-label', '审阅范围过滤');
    scopeSel.setAttribute('data-testid', 'review-scope-filter-select');
    const allCountNow = (state.snap.reviewItems || []).length;
    for (const [sv, sl] of [
      ['active', `本轮待审 (${prog.activeTotal} 篇)`],
      ['all', `全部存量 (${allCountNow} 篇)`],
    ]) {
      const o = el('option', sl);
      o.value = sv;
      if (activeScopeFilter === sv) o.selected = true;
      scopeSel.append(o);
    }
    scopeSel.addEventListener('change', () => {
      state.reviewScopeFilterByRepo[scopeRepoKey] = scopeSel.value;
      state._reviewUserSelected = false;
      renderReviewPanel();
    });
    sidebar.append(scopeSel);
    const scopeHintTxt = `本轮待审 ${prog.activeTotal} 篇（已豁免历史基线 ${prog.baselineTotal} 篇${prog.referenceTotal > 0 ? `，参考规格 ${prog.referenceTotal} 篇` : ''}）`;
    const scopeHintEl = el('div', scopeHintTxt, 'st-muted-xs st-tabular');
    scopeHintEl.setAttribute('data-testid', 'review-incremental-scope-hint');
    sidebar.append(scopeHintEl);
    if (activeScopeFilter === 'active' && changedTestSpecCount > 0) {
      const changedSpecsBtn = el(
        'button',
        `另有 ${changedTestSpecCount} 条已变更测试规格`,
        'st-btn st-btn-xs st-btn-ghost',
      );
      changedSpecsBtn.type = 'button';
      changedSpecsBtn.setAttribute('data-testid', 'review-changed-test-specs-btn');
      changedSpecsBtn.style.borderStyle = 'none';
      changedSpecsBtn.title = '切到全部存量视图并定位首条本轮已变更的测试规格';
      changedSpecsBtn.addEventListener('click', () => {
        state.reviewScopeFilterByRepo[scopeRepoKey] = 'all';
        state.reviewStatusFilter = 'all';
        state.reviewQuery = '';
        const firstChangedSpec = (state.snap.reviewItems || [])
          .find(it => it && it.isTestSpec && it.isChangedInRound);
        if (firstChangedSpec) {
          state._reviewUserSelected = true;
          state.selectedUid = firstChangedSpec.uid;
          state.activeDocumentId = firstChangedSpec.uid;
          state.selectedAnchor = null;
        }
        renderReviewPanel();
      });
      sidebar.append(changedSpecsBtn);
    }
  }

  const statusSel = el('select', null, 'st-select');
  statusSel.setAttribute('aria-label', '审阅状态过滤');
  for (const [val, txt] of [
    ['all', '状态过滤：全部'],
    ['pending', '待审阅'],
    ['reviewing', '审阅中（含未解决批注）'],
    ['changes_requested', '需修改'],
    ['approved', '已通过'],
    ['deferred', '暂缓'],
  ]) {
    const o = el('option', txt);
    o.value = val;
    if (state.reviewStatusFilter === val) o.selected = true;
    statusSel.append(o);
  }
  sidebar.append(statusSel);

  const listWrap = el('div', null, 'st-acc-tree');
  if (state.snap?.independentReviewSummary?.totalReceipts > 0) {
    const indBanner = renderIndependentReviewSummaryBanner(
      document,
      state.snap.independentReviewSummary,
      prog,
      { createBadge: createStatusBadgeNode, compact: true },
    );
    if (indBanner) sidebar.append(indBanner);
  }
  sidebar.append(listWrap);

  const FOLDER_DEFS = [
    { id: 'f1_stories', label: '① 用户故事', cats: new Set(['stories', 'us_stories', 'gap_resolutions']), defaultOpen: true },
    { id: 'f2_lifecycle', label: '② 生命周期讲解', cats: new Set(['lc_explanations']) },
    { id: 'f3_reqs', label: '③ 需求总纲', cats: new Set(['requirements']) },
    { id: 'f4_scenarios', label: '④ 场景剧本', cats: new Set(['scenarios']) },
    { id: 'f5_arch', label: '⑤ 领域模型与架构设计', cats: new Set(['domain', 'business_articles', 'architecture', 'verification']) },
    { id: 'f6_contracts', label: '附：结构化配置与契约（自动核验，免逐篇审读）', cats: new Set(['contracts']), isContracts: true },
  ];

  const resetReviewFilters = () => {
    state.reviewStatusFilter = 'all';
    state.reviewQuery = '';
    renderReviewPanel();
  };

  const getFilteredReviewItems = () => {
    const q = state.reviewQuery.trim().toLowerCase();
    const allItems = state.snap.reviewItems || [];
    return allItems.filter(item => {
      const eff = getEffectiveStatus(item.target || item.uid);
      if (activeScopeFilter === 'active') {
        if (item.isMachineContract || item.reviewScope === 'reference' || item.isTestSpec) return false;
        if (item.reviewScope === 'baseline' && eff !== 'changes_requested' && eff !== 'reviewing') return false;
      }
      if (state.reviewStatusFilter !== 'all' && eff !== state.reviewStatusFilter) return false;
      if (q && !`${item.id || ''} ${item.code || ''} ${item.uid || ''} ${item.path || ''} ${item.title || ''} ${item.summary || ''} ${item.typeLabel || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  };

  const pickFirstOrderedReviewItem = itemsList => {
    for (const fDef of FOLDER_DEFS) {
      const hit = itemsList.find(it => fDef.cats.has(it.category));
      if (hit) return hit;
    }
    return itemsList[0] || null;
  };

  const resolveSelectedReviewItem = filteredItems => {
    if (!filteredItems.length) return null;
    if (state._reviewUserSelected) {
      const explicitHit = filteredItems.find(i => i.uid === state.selectedUid);
      if (explicitHit) return explicitHit;
    }
    return pickFirstOrderedReviewItem(filteredItems);
  };

  const syncReaderToItem = (filteredItems, resolvedItem = null) => {
    if (!filteredItems.length || !resolvedItem) {
      readerCard.dataset.readerEmpty = '1';
      readerCard.replaceChildren();
      const emptyWrap = el('div', null, 'st-prose-container');
      emptyWrap.append(el('p', '当前筛选或搜索条件下暂无匹配的可审阅条目。', 'st-muted-xs'));
      const clrRightBtn = el('button', '清空筛选条件', 'st-btn');
      clrRightBtn.type = 'button';
      clrRightBtn.addEventListener('click', resetReviewFilters);
      emptyWrap.append(clrRightBtn);
      readerCard.append(emptyWrap);
      return;
    }
    readerCard.dataset.readerEmpty = '0';
    mountDocumentReader(readerCard, resolvedItem);
  };

  const paintList = (matchedInput = null) => {
    listWrap.replaceChildren();
    const q = state.reviewQuery.trim().toLowerCase();
    const hasFilter = Boolean(q || state.reviewStatusFilter !== 'all');
    const allItems = state.snap.reviewItems || [];
    const matchedItems = Array.isArray(matchedInput) ? matchedInput : getFilteredReviewItems();
    if (!matchedItems.length) {
      listWrap.append(el('p', '当前筛选条件下暂无匹配项。', 'st-muted-xs'));
      const clrBtn = el('button', '清空筛选条件', 'st-btn');
      clrBtn.type = 'button';
      clrBtn.addEventListener('click', resetReviewFilters);
      listWrap.append(clrBtn);
      return matchedItems;
    }

    const bucketed = new Map(FOLDER_DEFS.map(f => [f.id, { def: f, visible: [], totalAll: [] }]));
    for (const item of allItems) {
      const targetDef = FOLDER_DEFS.find(f => f.cats.has(item.category)) || FOLDER_DEFS[4];
      bucketed.get(targetDef.id).totalAll.push(item);
    }
    for (const item of matchedItems) {
      const targetDef = FOLDER_DEFS.find(f => f.cats.has(item.category)) || FOLDER_DEFS[4];
      bucketed.get(targetDef.id).visible.push(item);
    }

    const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];
    let visibleOrdinal = 0;
    for (const { def, visible, totalAll } of bucketed.values()) {
      if (!visible.length) continue;
      const toggleKey = `${state.repoId}:${def.id}`;
      const manual = state.reviewManualToggles?.get(toggleKey);
      const containsSelected = visible.some(i => i.uid === state.selectedUid);
      const isOpen = hasFilter
        ? true
        : (containsSelected ? (manual !== 'closed') : (manual ? manual === 'open' : Boolean(def.defaultOpen)));

      const decidedCnt = totalAll.filter(i => {
        const eff = getEffectiveStatus(i.target || i.uid);
        return eff === 'approved' || eff === 'changes_requested' || eff === 'deferred';
      }).length;

      const folderDisplayLabel = def.isContracts
        ? def.label
        : `${CIRCLED_NUMS[visibleOrdinal++] || `${visibleOrdinal}.`} ${def.label.replace(/^[①②③④⑤⑥⑦⑧]\s*/, '')}`;

      const folderEl = el('div', null, `st-acc-folder${def.isContracts ? ' is-contracts' : ''}`);
      const hdrWrap = el('div', null, 'st-acc-folder-hdr-wrap');
      const hdrBtn = el('button', null, 'st-acc-folder-hdr');
      hdrBtn.type = 'button';
      hdrBtn.setAttribute('aria-expanded', String(isOpen));
      const hLeft = el('span', null, 'st-acc-folder-hdr-left');
      hLeft.append(el('span', isOpen ? '▾' : '▸'), el('span', folderDisplayLabel));
      hdrBtn.append(hLeft);
      hdrBtn.addEventListener('click', () => {
        state.reviewManualToggles?.set(toggleKey, isOpen ? 'closed' : 'open');
        paintList();
      });
      const cntLbl = hasFilter
        ? `命中 ${visible.length}/${totalAll.length}`
        : `本组已审 ${decidedCnt}/${totalAll.length}`;
      if (def.isContracts) hdrBtn.title = GLOSSARY['catGroup:contracts']?.short || '';
      const hdrRight = el('span', null, 'st-acc-folder-hdr-right');
      const cntBadge = el('span', cntLbl, 'st-badge st-badge-zinc');
      cntBadge.style.cursor = 'pointer';
      cntBadge.addEventListener('click', () => {
        state.reviewManualToggles?.set(toggleKey, isOpen ? 'closed' : 'open');
        paintList();
      });
      hdrRight.append(cntBadge);
      hdrWrap.append(hdrBtn, hdrRight);
      folderEl.append(hdrWrap);

      if (isOpen) {
        const bodyEl = el('div', null, 'st-acc-folder-body');
        const folderDisambig = computeDisambiguatedLabels(visible, {
          getTitle: it => humanizeDocumentBaseTitle(it.path || '', it.title || '') || it.title || '待审文档',
          getId: it => it.code || it.uid || '',
          getContextHint: it => extractPathDisambiguator(it.path || '', it.code || ''),
        });
        visible.forEach((item, vIdx) => {
          const dRev = folderDisambig[vIdx];
          const revHumanTitle = dRev?.title || humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || '待审文档';
          const eff = getEffectiveStatus(item.target || item.uid);
          const sm = STATUS_META[eff] || STATUS_META.pending;
          const activeDocId = state.activeDocumentId || state.selectedUid;
          const b = el('button', null, `st-review-item-btn${item.uid === activeDocId ? ' is-active' : ''}`);
          b.type = 'button';
          b.dataset.uid = item.uid;
          b.dataset.title = revHumanTitle;
          if (item.code) b.dataset.entityCode = item.code;
          b.title = formatEntityHoverTooltip({
            title: revHumanTitle,
            id: item.code || item.uid || '',
            path: item.path || '',
          });
          const r1 = el('div', null, 'st-repo-opt-head st-review-item-meta');
          const r1Right = el('div', null, 'st-graph-controls');
          if (hasSavedDraft(item.uid)) r1Right.append(el('span', '草稿', 'st-draft-tag'));
          if (item.reviewScope === 'baseline') {
            r1Right.append(createStatusBadgeNode(document, '历史基线', 'zinc'));
          } else if (item.reviewScope === 'active' && item.activeReviewReason) {
            const shortReason = item.activeReviewReason.includes('新增或已改动')
              ? '本轮变更'
              : (item.activeReviewReason.includes('未定稿') ? '未定稿' : '本轮待审');
            r1Right.append(createStatusBadgeNode(document, shortReason, 'indigo'));
          }
          const indPill = createIndependentReviewPill(document, item.independentReview, {
            createBadge: createStatusBadgeNode,
          });
          if (indPill) r1Right.append(indPill);
          const stPill = createStatusBadgeNode(document, sm.label, sm.tone, { withDot: true });
          if (eff === 'pending') stPill.classList.add('st-badge-subtle');
          r1Right.append(stPill);
          const compactMeta = item.typeLabel || (item.isMachineContract ? '数据契约' : '文档');
          r1.append(el('span', compactMeta, 'st-review-type-tag'), r1Right);
          b.append(
            r1,
            renderEntityBrief(document, {
              title: revHumanTitle,
              summary: String(item.summary || '').replace(/^作为(?:一名|一个|一位)?[^，,。；\n]{2,22}[，,]\s*/, ''),
              code: item.code || '',
              path: item.path || '',
              typeLabel: '',
              disambigSuffix: dRev?.isColliding ? dRev.disambigSuffix : '',
            }, { compact: true, showCode: false, showPath: false, maxSummaryChars: 54 }),
          );
          b.addEventListener('click', () => {
            state._reviewUserSelected = true;
            state.selectedUid = item.uid;
            state.activeDocumentId = item.uid;
            state.selectedAnchor = null;
            listWrap.querySelectorAll('.st-review-item-btn').forEach(btn => {
              btn.classList.toggle('is-active', btn.dataset.uid === item.uid);
            });
            mountDocumentReader(readerCard, item);
          });
          bodyEl.append(b);
        });
        folderEl.append(bodyEl);
      }
      listWrap.append(folderEl);
    }
    return matchedItems;
  };
  const renderSidebarAndReader = (forceSyncReader = true) => {
    const matched = getFilteredReviewItems();
    const prevSelectedUid = state.activeDocumentId || state.selectedUid;
    const selValid = matched.some(i => i.uid === prevSelectedUid);
    const targetItem = (forceSyncReader || !selValid)
      ? resolveSelectedReviewItem(matched)
      : (matched.find(i => i.uid === prevSelectedUid) || resolveSelectedReviewItem(matched));
    if (targetItem) {
      state.selectedUid = targetItem.uid;
      state.activeDocumentId = targetItem.uid;
      if (targetItem.uid !== prevSelectedUid) {
        state.selectedAnchor = null;
      }
    }
    paintList(matched);
    const readerIsEmpty = readerCard.dataset.readerEmpty === '1';
    if (forceSyncReader || readerIsEmpty || !selValid || !matched.length || targetItem?.uid !== prevSelectedUid) {
      syncReaderToItem(matched, targetItem);
    }
  };
  statusSel.addEventListener('change', () => {
    state.reviewStatusFilter = statusSel.value;
    renderSidebarAndReader(true);
  });
  searchInp.addEventListener('input', () => {
    state.reviewQuery = searchInp.value;
    renderSidebarAndReader(false);
  });
  // B-P0-01: 先把 split/readerCard 接入 live DOM，再挂载文档阅读器，杜绝缓存命中时 container.isConnected === false
  split.append(sidebar, readerCard);
  host.append(split);
  renderSidebarAndReader(true);
  if (prevSidebarTop > 0) requestAnimationFrame(() => { sidebar.scrollTop = prevSidebarTop; });
}
