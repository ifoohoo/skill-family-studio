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
// 文档阅读器顶部操作栏、独立审阅条、同源契约互跳条与上游绑定胶囊

import {
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { renderDocumentIndependentReviewStrip } from './review-receipts-view.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  resolveStudioItemByPageId,
  state,
} from './state-and-dom.mjs';
import { showStudioToast } from './api-and-feedback.mjs';
import {
  jumpToRepoAndItem,
  resolveCompanionItem,
} from './review-reader-core.mjs';

export function buildReaderTopBars({
  container,
  item,
  options,
  itemHumanTitle,
  itemAnchor,
  rawTarget,
  eff,
  meta,
  anchorId,
  archifyContext,
  isColleagueViewer,
  onRemountReader,
}) {
  const actionBar = el('div', null, 'st-action-bar');
  actionBar.dataset.entityCode = String(item.code || item.uid || '');
  if (item.uid) {
    actionBar.dataset.uid = String(item.uid);
    actionBar.dataset.activeDocumentId = String(item.uid);
  }
  actionBar.title = formatEntityHoverTooltip({
    title: humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || '',
    id: String(item.code || item.uid || ''),
    path: item.path || '',
  });
  const leftInfo = el('div', null, 'st-graph-controls');
  const typeBadge = el('span', item.typeLabel || '受管文档', 'st-badge st-badge-indigo');
  typeBadge.dataset.entityCode = String(item.code || item.uid || '');
  const fmtBadge = el(
    'span',
    item.formatLabel || (item.isMachineContract ? 'JSON 数据契约' : 'Markdown 阅读稿'),
    `st-badge ${item.isMachineContract ? 'st-badge-amber' : 'st-badge-zinc'}`,
  );
  fmtBadge.title = GLOSSARY[item.isMachineContract ? 'docFmt:json' : 'docFmt:markdown']?.short || '';
  leftInfo.append(
    typeBadge,
    fmtBadge,
    createStatusBadgeNode(document, meta.label, meta.tone),
  );

  const rightBtns = el('div', null, 'st-graph-controls');
  if (!isColleagueViewer) {
    const discussBtn = el('button', '没看懂 / 先探讨一下', 'st-btn st-btn-xs');
    discussBtn.type = 'button';
    discussBtn.disabled = !state.writable;
    discussBtn.title = state.writable
      ? '在对话区发起只读解读，暂不修改文件'
      : '当前处于只读浏览模式（--readonly），不可发起在线探讨会话';
    discussBtn.setAttribute('data-dispatch', 'think');
    discussBtn.setAttribute('data-testid', options.inGraphInspector ? 'graph-node-discuss-btn' : 'reader-discuss-artifact-btn');
    discussBtn.addEventListener('click', () => {
      if (!state.writable) return;
      void appActions.openAnchorCollaborationSession({
        anchor: itemAnchor,
        dispatchTier: 'think',
        role: 'clarify',
        title: `探讨：${itemHumanTitle}`,
        prompt: `请用平实中文帮我解释「${itemHumanTitle}」的核心内容、上下游关联与关键边界，暂不修改文件。`,
        autoSend: true,
      });
    });
    rightBtns.append(discussBtn);

    if (options.inGraphInspector) {
      const goReviewAnnotateBtn = el('button', '前往逐篇批注与修订 →', 'st-btn st-btn-xs');
      goReviewAnnotateBtn.type = 'button';
      goReviewAnnotateBtn.setAttribute('data-dispatch', 'exec');
      goReviewAnnotateBtn.setAttribute('data-testid', 'graph-node-revise-btn');
      goReviewAnnotateBtn.addEventListener('click', () => {
        state._reviewUserSelected = true;
        state.selectedUid = item.uid;
        state.selectedAnchor = null;
        ensureCleanShellState(state).requirements.subView = 'review';
        appActions.switchCleanTab('requirements');
        requestAnimationFrame(() => {
          const annTa = document.querySelector('.st-ann-box textarea, textarea[placeholder*="批注"]');
          if (annTa) {
            annTa.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            annTa.focus?.();
          }
        });
        showStudioToast(`已切换至逐篇审阅并定位到「${itemHumanTitle}」批注区。`, { tone: 'indigo' });
      });
      rightBtns.append(goReviewAnnotateBtn);
      if (state.writable && !item.isMachineContract && typeof item.path === 'string' && item.path.endsWith('.md')) {
        const isReqItem = String(item.uid || '').startsWith('requirement:') || item.type === 'requirement';
        const editDirectBtn = el('button', isReqItem ? '去需求清单拆解 ›' : '去需求清单编辑制品 ›', 'st-btn st-btn-xs');
        editDirectBtn.type = 'button';
        editDirectBtn.setAttribute('data-testid', 'graph-node-edit-artifact-btn');
        editDirectBtn.addEventListener('click', () => {
          if (isReqItem) {
            appActions.openRequirementDecompose?.(item.code || item.uid);
          } else {
            appActions.openArtifactEditor?.(item.uid || item.code || item.path);
          }
        });
        rightBtns.append(editDirectBtn);
      }
    }
  }
  if (!options.inModal && !options.inGraphInspector && state.writable && !item.isMachineContract) {
    const itemType = String(item.type || '').toLowerCase();
    if (['spec', 'requirement', 'decision', 'design'].includes(itemType) && typeof appActions.openAnchorCollaborationSession === 'function') {
      const devBtn = el('button', '发起开发会话 ›', 'st-btn st-btn-xs');
      devBtn.type = 'button';
      devBtn.setAttribute('data-testid', 'reader-launch-dev-session-btn');
      devBtn.setAttribute('data-dispatch', 'exec');
      devBtn.title = '打开锚定当前规格/需求的实时开发协作会话，预填结构化简报供确认后执行';
      devBtn.addEventListener('click', () => {
        const code = item.code || item.uid || '';
        const relPath = item.path || '';
        const summaryTxt = item.summary ? `\n核心摘要：${item.summary}` : '';
        void appActions.openAnchorCollaborationSession({
          anchor: {
            kind: itemType === 'requirement' ? 'requirement' : 'artifact',
            uid: item.uid || code,
            code,
            path: relPath,
            title: itemHumanTitle,
          },
          dispatchTier: 'exec',
          role: 'build',
          title: `开发执行：${itemHumanTitle}`,
          prompt: `请基于已定稿的「${itemHumanTitle}」（${code}${relPath ? `，文件：${relPath}` : ''}）推进代码实现与聚焦测试验证。${summaryTxt}\n请先核对关联需求与验收条件，给出最小变更范围后再受控落盘并跑通聚焦测试。`,
          autoSend: false,
        });
      });
      rightBtns.append(devBtn);
    }
  }
  if (!options.inModal && !options.inGraphInspector && Array.isArray(state.snap?.reviewItems)) {
    const navItems = state.snap.reviewItems.filter(x => x && !x.isMachineContract);
    const curNavIdx = navItems.findIndex(x => x.uid === item.uid);
    if (curNavIdx >= 0 && navItems.length > 1) {
      const prevNavItem = curNavIdx > 0 ? navItems[curNavIdx - 1] : null;
      const nextNavItem = curNavIdx < navItems.length - 1 ? navItems[curNavIdx + 1] : null;
      const navGroup = el('div', null, 'st-graph-controls st-reader-seq-nav');
      navGroup.setAttribute('data-testid', 'reader-seq-nav');
      const prevBtn = el('button', '← 上一篇', 'st-btn st-btn-xs');
      prevBtn.type = 'button';
      prevBtn.disabled = !prevNavItem;
      prevBtn.setAttribute('data-testid', 'reader-prev-doc-btn');
      if (prevNavItem) {
        prevBtn.addEventListener('click', () => {
          state._reviewUserSelected = true;
          state.selectedUid = prevNavItem.uid;
          state.activeDocumentId = prevNavItem.uid;
          state.selectedAnchor = null;
          appActions.renderActiveTab();
        });
      }
      const cursorPill = el('span', `第 ${curNavIdx + 1} / ${navItems.length} 篇`, 'st-badge st-badge-zinc st-tabular');
      cursorPill.setAttribute('data-testid', 'reader-doc-cursor');
      const nextBtn = el('button', '下一篇 →', 'st-btn st-btn-xs');
      nextBtn.type = 'button';
      nextBtn.disabled = !nextNavItem;
      nextBtn.setAttribute('data-testid', 'reader-next-doc-btn');
      if (nextNavItem) {
        nextBtn.addEventListener('click', () => {
          state._reviewUserSelected = true;
          state.selectedUid = nextNavItem.uid;
          state.activeDocumentId = nextNavItem.uid;
          state.selectedAnchor = null;
          appActions.renderActiveTab();
        });
      }
      navGroup.append(prevBtn, cursorPill, nextBtn);
      rightBtns.append(navGroup);
    }
  }
  const approveNextBtn = el('button', '通过并审下一项 →', 'st-btn st-btn-emerald');
  approveNextBtn.type = 'button';
  approveNextBtn.setAttribute('data-testid', 'reader-approve-next-btn');
  approveNextBtn.disabled = !state.writable;

  rightBtns.append(approveNextBtn);
  actionBar.append(leftInfo, rightBtns);
  container.append(actionBar);

  if (item.independentReview) {
    const indStrip = renderDocumentIndependentReviewStrip(document, item.independentReview, {
      createBadge: createStatusBadgeNode,
    });
    if (indStrip) container.append(indStrip);
  }

  // 同源 Markdown <-> JSON 数据契约互跳条
  const companion = resolveCompanionItem(item);
  if (companion || item.isMachineContract) {
    const pairBar = el('div', null, 'st-contract-pair-bar');
    const pairLeft = el('div', null, 'st-graph-controls');
    if (companion) {
      const compTitle = humanizeDocumentBaseTitle(companion.path || '', companion.title || '') || companion.title || '对应文档';
      const jumpLabel = item.isMachineContract
        ? `切换到对应的人读版 Markdown 文档（${compTitle}）→`
        : `查看对应的结构化数据契约（${compTitle}）→`;
      const jumpBtn = el('button', jumpLabel, 'st-jump-pill');
      jumpBtn.type = 'button';
      jumpBtn.dataset.entityCode = String(companion.code || companion.uid || '');
      jumpBtn.title = formatEntityHoverTooltip({
        title: compTitle,
        id: String(companion.code || companion.uid || ''),
        path: companion.path || '',
      });
      jumpBtn.addEventListener('click', () => {
        state._reviewUserSelected = true;
        state.selectedUid = companion.uid;
        state.selectedAnchor = null;
        appActions.renderActiveTab();
      });
      pairLeft.append(jumpBtn);
    } else if (item.isMachineContract) {
      pairLeft.append(el('span', '机器数据契约文件（供自动化校验读取；主阅读队列已默认跳过）', 'st-muted-xs'));
    }
    const pairRight = el('div', null, 'st-graph-controls');
    if (item.isMachineContract) {
      const sumBtn = el('button', '结构化可读摘要', `st-btn${state.docViewMode === 'summary' ? ' is-active' : ''}`);
      sumBtn.type = 'button';
      sumBtn.addEventListener('click', () => { state.docViewMode = 'summary'; onRemountReader(item, options); });
      const rawBtn = el('button', '{ } 原始源码', `st-btn${state.docViewMode === 'raw' ? ' is-active' : ''}`);
      rawBtn.type = 'button';
      rawBtn.addEventListener('click', () => { state.docViewMode = 'raw'; onRemountReader(item, options); });
      pairRight.append(sumBtn, rawBtn);
    }
    pairBar.append(pairLeft, pairRight);
    container.append(pairBar);
  }

  // 若当前制品或当前仓库关联了上游高阶规划来源，按 upstreamUid 去重渲染「上游高阶来源」跨仓回跳条
  const upInfo = state.alignment?.upstreamBindings;
  if (upInfo?.present && Array.isArray(upInfo.bindings) && upInfo.bindings.length > 0) {
    const directMatches = upInfo.bindings.filter(b => b.localUid === item.uid || b.localPath === item.path);
    const candidateBindings = directMatches.length > 0 ? directMatches : upInfo.bindings;
    const seenUpIds = new Set();
    const listToShow = [];
    for (const b of candidateBindings) {
      const dedupeKey = `${b.upstreamRepoId || upInfo.upstreamRepoId || ''}::${b.upstreamUid || b.upstreamCode || ''}`;
      if (!dedupeKey || seenUpIds.has(dedupeKey)) continue;
      seenUpIds.add(dedupeKey);
      listToShow.push(b);
      if (directMatches.length === 0 && listToShow.length >= 3) break;
    }
    const upTitlePrefix = directMatches.length > 0 ? '上游高阶来源' : '所属高阶规划';
    const buildUpItemsList = () => {
      const upLeft = el('div', null, 'st-graph-controls');
      if (!(options.inGraphInspector && listToShow.length >= 2)) {
        upLeft.append(el('span', `${upTitlePrefix}：`, 'st-muted-xs'));
      }
      for (const b of listToShow) {
        const cleanUpTitle = humanizeDocumentBaseTitle(b.upstreamPath || '', b.upstreamTitle || '')
          || b.upstreamTitle
          || '上游规划条目';
        const itemPair = el('span', null, 'st-upstream-binding-pair');
        const pill = el('button', cleanUpTitle, 'st-jump-pill');
        pill.type = 'button';
        pill.dataset.upstreamRepo = String(b.upstreamRepoId || upInfo.upstreamRepoId || '');
        pill.dataset.upstreamCode = String(b.upstreamCode || b.upstreamUid || '');
        pill.title = formatEntityHoverTooltip({
          title: cleanUpTitle,
          id: String(b.upstreamCode || b.upstreamUid || ''),
          path: b.upstreamPath || '',
          extra: b.upstreamSummary || '',
        });
        pill.addEventListener('click', () => jumpToRepoAndItem(b.upstreamRepoId || upInfo.upstreamRepoId, b.upstreamUid, 'review', 'reader'));
        const tone = eff === 'approved' ? (b.health?.tone || 'zinc') : 'zinc';
        const healthLbl = eff === 'approved'
          ? (b.health?.label || '已绑定')
          : '已关联高阶规划';
        itemPair.append(pill, createStatusBadgeNode(document, healthLbl, tone));
        upLeft.append(itemPair);
      }
      return upLeft;
    };

    if (appActions.isCleanShellActive() || (options.inGraphInspector && listToShow.length >= 2)) {
      const allAligned = eff === 'approved' && listToShow.every(b => b.health?.tone === 'emerald');
      const fold = el('details', null, 'st-upstream-capsule-bar st-upstream-capsule-fold');
      const sum = el('summary', null, 'st-upstream-capsule-summary');
      sum.append(
        el('span', `${upTitlePrefix}（${listToShow.length} 项）`, 'st-muted-xs'),
        createStatusBadgeNode(document, allAligned ? '均与高阶规划双向一致' : (eff === 'approved' ? '点击展开查看' : '已关联高阶规划（点击展开）'), allAligned ? 'emerald' : 'zinc'),
      );
      fold.append(sum, buildUpItemsList());
      container.append(fold);
    } else {
      const upBar = el('div', null, 'st-upstream-capsule-bar');
      upBar.append(buildUpItemsList());
      container.append(upBar);
    }
  }

  if (archifyContext && Array.isArray(archifyContext.bindings) && archifyContext.bindings.length > 0) {
    const bindBar = el('div', null, 'st-archify-bindings');
    bindBar.append(el('span', `图节点「${archifyContext.label || '业务节点'}」关联说明：`, 'st-muted-xs'));
    const seenArchKeys = new Set();
    const dedupedArch = [];
    for (const b of archifyContext.bindings) {
      const k = `${b.pageId || ''}::${b.anchor || ''}`;
      if (seenArchKeys.has(k)) continue;
      seenArchKeys.add(k);
      dedupedArch.push(b);
      if (dedupedArch.length >= 8) break;
    }
    for (const b of dedupedArch) {
      const targetItem = resolveStudioItemByPageId(b.pageId);
      const targetHumanTitle = humanizeDocumentBaseTitle(targetItem?.path || '', targetItem?.title || '') || targetItem?.title || '关联说明';
      const labelTxt = targetHumanTitle;
      const isCur = targetItem?.uid === item.uid && (b.anchor || null) === anchorId;
      const chipBtn = el('button', labelTxt, `st-btn${isCur ? ' is-active' : ''}`);
      chipBtn.type = 'button';
      chipBtn.dataset.entityCode = String(targetItem?.code || b.pageId || '');
      chipBtn.title = formatEntityHoverTooltip({
        title: targetHumanTitle,
        id: String(targetItem?.code || b.pageId || ''),
        path: targetItem?.path || '',
        extra: b.anchor ? `章节锚点：#${b.anchor}` : '',
      });
      chipBtn.style.height = '26px';
      chipBtn.style.fontSize = 'var(--fs-12)';
      chipBtn.addEventListener('click', () => {
        if (!targetItem) return;
        state.selectedUid = targetItem.uid;
        state.selectedAnchor = b.anchor || null;
        onRemountReader(targetItem, { ...options, anchorId: state.selectedAnchor, archifyContext });
      });
      bindBar.append(chipBtn);
    }
    container.append(bindBar);
  }

  return { actionBar, approveNextBtn };
}
