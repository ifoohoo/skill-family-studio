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
// 三层双向一致性与代码互锁体检总览面板

import {
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { renderIndependentReviewSummaryBanner } from './review-receipts-view.mjs';
import {
  GLOSSARY,
  renderEntityBrief,
} from '../tooltips.mjs';
import {
  createStatusBadgeNode,
  createStatusDotNode,
} from '../tri-shell-state.mjs';
import {
  appActions,
  countRepoProgress,
  el,
  state,
  wrapProseTable,
} from './state-and-dom.mjs';
import {
  jumpToRepoAndItem,
  startGuidedReview,
} from './review-reader-core.mjs';

export function renderAlignmentOverview(host, { onRefreshReviewPanel } = {}) {
  const wrap = el('div', null, 'st-alignment-panel');
  const al = state.alignment;
  if (!al) {
    wrap.append(el('div', '正在计算三层双向一致性与代码互锁体检…', 'st-card st-guide-section st-muted-xs'));
    host.append(wrap);
    return;
  }

  if (al.portfolio?.present) {
    const pf = al.portfolio;
    const sum = pf.summary || {};
    const card = el('div', null, 'st-card st-guide-section');
    const headRow = el('div', null, 'st-graph-toolbar');
    headRow.style.padding = '0 0 12px 0';
    const leftTitle = el('div');
    leftTitle.append(
      el('h2', pf.title || '高阶需求进展与双向对齐总览表', ''),
      el('p', '满足概况由下游存在性、摘要互锁与代码/测试双锁自动派生；悬停表头可查看口径规则，点击条目或下游胶囊可直接阅读原文或跨仓跳入子技能。', 'st-muted-xs'),
    );
    leftTitle.firstChild.style.margin = '0 0 4px 0';
    leftTitle.lastChild.style.margin = '0';

    const filterGroup = el('div', null, 'st-graph-controls');
    const stepNextBtn = el('button', '下一步：开始逐篇审阅正文 →', appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    stepNextBtn.type = 'button';
    stepNextBtn.addEventListener('click', startGuidedReview);
    const alertTotal = (sum.driftCount ?? 0) + (sum.missingCount ?? 0) + (sum.unallocated ?? 0);
    for (const [fKey, fDotTone, fLabel] of [
      ['all', null, `全部 (${sum.total ?? 0})`],
      ['alerts', 'rose', `双向告警 (${alertTotal})`],
      ['in_progress', 'indigo', `推进/部分 (${(sum.allocatedInProgress ?? 0) + (sum.partiallyAllocated ?? 0)})`],
      ['traceability_locked', 'indigo', `追溯双锁齐备 (${sum.traceabilityLocked ?? 0})`],
      ['verified', 'emerald', `已验证满足 (${sum.verifiedSatisfied ?? 0})`],
      ['not_applicable', 'zinc', `按处置不计 (${sum.notApplicable ?? 0})`],
    ]) {
      const b = el('button', null, `st-btn${state.alignFilter === fKey ? ' is-active' : ''}`);
      b.type = 'button';
      if (fDotTone) b.append(createStatusDotNode(document, fDotTone));
      b.append(el('span', fLabel));
      b.addEventListener('click', () => { state.alignFilter = fKey; onRefreshReviewPanel?.(); });
      filterGroup.append(b);
    }
    filterGroup.append(stepNextBtn);
    const qInp = el('input', null, 'st-input');
    qInp.id = 'st-align-search';
    qInp.type = 'search';
    qInp.style.width = '240px';
    qInp.placeholder = '按需求标题、摘要、编号或目标仓搜索…';
    qInp.value = state.alignQuery;
    headRow.append(leftTitle, filterGroup);

    const searchBar = el('div', null, 'st-graph-controls');
    searchBar.style.margin = '10px 0';
    searchBar.append(qInp);

    const tblWrap = el('div', null, 'st-table-wrap');
    const tbl = el('table', null, 'st-prose-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [hLbl, tipKey] of [
      ['需求标题与摘要', 'col:alignItem'],
      ['业务处置与承接去向', 'col:alignDisposition'],
      ['实际满足度（机器派生）', 'col:alignSatisfaction'],
      ['双向对齐结论', 'col:alignHealth'],
    ]) {
      const th = el('th', hLbl);
      if (tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el('tbody');

    const paintRows = () => {
      tbody.replaceChildren();
      const q = state.alignQuery.trim().toLowerCase();
      const rows = (pf.items || []).filter(item => {
        if (state.alignFilter === 'alerts' && !(item.issues || []).some(i => ['UNALLOCATED_ACTIVE_DEMAND', 'SOURCE_ARTIFACT_MISSING', 'TARGET_MISSING', 'UNRECIPROCATED_ALLOCATION', 'UPSTREAM_DESIGN_CHANGED', 'DOWNSTREAM_DESIGN_EVOLVED'].includes(i.code))) return false;
        if (state.alignFilter === 'in_progress' && !['allocated_in_progress', 'partially_allocated'].includes(item.computedSatisfaction)) return false;
        if (state.alignFilter === 'traceability_locked' && item.computedSatisfaction !== 'traceability_locked') return false;
        if (state.alignFilter === 'verified' && item.computedSatisfaction !== 'verified_satisfied') return false;
        if (state.alignFilter === 'not_applicable' && item.computedSatisfaction !== 'not_applicable') return false;
        if (q) {
          const hay = `${item.sourceUid} ${item.sourceCode || ''} ${item.title} ${item.sourceSummary || ''} ${item.dispositionNote} ${(item.allocations || []).map(a => `${a.targetRepoName} ${a.targetUid} ${a.targetTitle || ''} ${a.targetSummary || ''}`).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      if (!rows.length) {
        const emptyTr = el('tr');
        const td = el('td');
        td.colSpan = 4;
        const emptyBox = el('div', null, 'st-empty-actions');
        emptyBox.style.marginTop = '0';
        const clrBtn = el('button', '清空筛选条件', 'st-btn');
        clrBtn.type = 'button';
        clrBtn.addEventListener('click', () => {
          state.alignFilter = 'all';
          state.alignQuery = '';
          onRefreshReviewPanel?.();
        });
        emptyBox.append(el('span', '当前筛选条件下无匹配的高阶需求记录。', 'st-muted-xs'), clrBtn);
        td.append(emptyBox);
        emptyTr.append(td);
        tbody.append(emptyTr);
        return;
      }
      for (const item of rows) {
        const tr = el('tr');
        const tdSrc = el('td');
        const srcBtn = el('button', null, 'st-repo-item-btn');
        srcBtn.type = 'button';
        srcBtn.append(renderEntityBrief(document, {
          title: item.title,
          summary: item.sourceSummary,
          code: item.sourceCode || item.sourceUid,
          typeLabel: item.sourceTypeLabel || '高阶需求',
          path: item.sourcePath,
        }));
        srcBtn.addEventListener('click', () => jumpToRepoAndItem(state.repoId, item.sourceUid, 'review', 'reader'));
        tdSrc.append(srcBtn);

        const tdDisp = el('td');
        const allocWrap = el('div', null, 'st-alignment-alloc-list');
        const dispHead = el('div', null, 'st-graph-controls');
        dispHead.append(el('span', item.dispositionLabel, 'st-badge st-badge-zinc'));
        if (item.mergedInto) dispHead.append(el('span', `→ ${item.mergedInto}`, 'st-muted-xs'));
        allocWrap.append(dispHead);
        if (item.dispositionNote) allocWrap.append(el('div', item.dispositionNote, 'st-muted-xs'));
        const allAllocs = item.allocations || [];
        const allocKey = `${state.repoId}::${item.sourceUid}`;
        const isAllocExpanded = state.expandedAllocKeys.has(allocKey);
        const visibleAllocs = allAllocs.length > 4 && !isAllocExpanded ? allAllocs.slice(0, 4) : allAllocs;
        for (const alRowItem of visibleAllocs) {
          const aRow = el('div', null, 'st-alignment-alloc-row');
          const allocHead = el('div', null, 'st-graph-controls');
          const jumpLbl = `↗ ${alRowItem.targetRepoName} | ${alRowItem.targetTitle || alRowItem.targetCode || alRowItem.targetUid}`;
          if (alRowItem.targetRepoId) {
            const jumpBtn = el('button', jumpLbl, 'st-jump-pill');
            jumpBtn.type = 'button';
            jumpBtn.title = alRowItem.targetPath || '';
            jumpBtn.addEventListener('click', () => jumpToRepoAndItem(alRowItem.targetRepoId, alRowItem.targetUid, 'review', 'reader'));
            allocHead.append(jumpBtn);
          } else {
            allocHead.append(el('span', `${alRowItem.targetRepoName} | ${alRowItem.targetTitle || alRowItem.targetUid}`, 'st-badge st-badge-zinc'));
          }
          const ringBadge = alRowItem.ringBadge
            || pf.ringByRepoName?.[alRowItem.targetRepoName]
            || state.lifecycleSummary?.ringByRepoName?.[alRowItem.targetRepoName]
            || state.lifecycleData?.ringByRepoName?.[alRowItem.targetRepoName]
            || null;
          if (ringBadge?.label) {
            allocHead.append(el('span', ringBadge.label, `st-badge st-badge-${ringBadge.tone || 'zinc'}`));
          }
          const lockBadgeText = (alRowItem.codeLocksFresh && alRowItem.executionVerified)
            ? '实测收据与版本已对齐'
            : (alRowItem.codeLocksFresh ? '追溯版本已对齐' : '待补代码/测试锁');
          const lockBadgeTone = (alRowItem.codeLocksFresh && alRowItem.executionVerified)
            ? 'emerald'
            : (alRowItem.codeLocksFresh ? 'indigo' : 'amber');
          allocHead.append(createStatusBadgeNode(document, lockBadgeText, lockBadgeTone, { withDot: true }));
          aRow.append(allocHead);
          if (alRowItem.targetSummary) {
            const sumLine = el('div', alRowItem.targetSummary, 'st-alloc-subline');
            if (alRowItem.targetPath) sumLine.title = alRowItem.targetPath;
            aRow.append(sumLine);
          }
          allocWrap.append(aRow);
        }
        if (allAllocs.length > 4) {
          const toggleAllocBtn = el('button', isAllocExpanded ? `收起（共 ${allAllocs.length} 项）` : `+${allAllocs.length - 4} 展开`, 'st-btn st-btn-xs st-alloc-more-btn');
          toggleAllocBtn.type = 'button';
          toggleAllocBtn.addEventListener('click', () => {
            if (state.expandedAllocKeys.has(allocKey)) state.expandedAllocKeys.delete(allocKey);
            else state.expandedAllocKeys.add(allocKey);
            paintRows();
          });
          allocWrap.append(toggleAllocBtn);
        }
        tdDisp.append(allocWrap);

        const tdSat = el('td');
        const satMeta = item.satisfactionMeta || {};
        tdSat.append(createStatusBadgeNode(document, satMeta.label || item.computedSatisfaction, satMeta.tone || 'zinc'));
        if (Array.isArray(item.remainingScope) && item.remainingScope.length > 0) {
          const ul = el('ul');
          ul.style.margin = '6px 0 0 16px';
          ul.style.padding = '0';
          for (const rem of item.remainingScope) ul.append(el('li', `剩余范围：${rem}`, 'st-muted-xs'));
          tdSat.append(ul);
        }

        const tdHealth = el('td');
        const h = item.health || {};
        tdHealth.append(createStatusBadgeNode(document, h.label || '未知', h.tone || 'zinc'));
        for (const iss of item.issues || []) {
          const issLine = el('div', null, 'st-graph-controls');
          issLine.style.marginTop = '4px';
          issLine.dataset.issueCode = String(iss.code || '');
          const issSpan = el('span', iss.message || formatHumanStatus(iss.code), 'st-muted-xs');
          issSpan.dataset.issueCode = String(iss.code || '');
          issSpan.title = GLOSSARY[`err:${iss.code}`]?.meaning || iss.code || '';
          issLine.append(issSpan);
          tdHealth.append(issLine);
        }

        tr.append(tdSrc, tdDisp, tdSat, tdHealth);
        tbody.append(tr);
      }
    };
    qInp.addEventListener('input', () => { state.alignQuery = qInp.value; paintRows(); });
    paintRows();
    tbl.append(thead, tbody);
    tblWrap.append(tbl);
    card.append(headRow, searchBar, tblWrap);
    wrap.append(card);
  }

  if (al.upstreamBindings?.present) {
    const up = al.upstreamBindings;
    const upCard = el('div', null, 'st-card st-guide-section');
    upCard.append(
      el('h2', `上游高阶规划绑定（来自 ${up.upstreamRepoName}）`, ''),
      el('p', '核对本仓详细设计与上游高阶规划仓的摘要一致性；点击条目可直接阅读本仓原文或跨仓跳回高阶需求。', 'st-muted-xs'),
    );
    const tbl = el('table', null, 'st-prose-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [hLbl, tipKey] of [
      ['本仓条目标记', 'col:upstreamLocal'],
      ['对应高阶规划来源', 'col:upstreamSource'],
      ['双向互锁健康度', 'col:upstreamHealth'],
    ]) {
      const th = el('th', hLbl);
      if (tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el('tbody');
    for (const b of up.bindings || []) {
      const tr = el('tr');
      const tdLocal = el('td');
      const localBtn = el('button', null, 'st-repo-item-btn');
      localBtn.type = 'button';
      localBtn.append(renderEntityBrief(document, {
        title: b.localTitle || b.localUid,
        summary: b.localSummary,
        code: b.localCode || b.localUid,
        typeLabel: b.localTypeLabel || '本仓详设',
        path: b.localPath,
      }));
      localBtn.addEventListener('click', () => jumpToRepoAndItem(state.repoId, b.localUid, 'review', 'reader'));
      tdLocal.append(localBtn);

      const tdUp = el('td');
      if (b.upstreamRepoId || up.upstreamRepoId) {
        const upHuman = humanizeDocumentBaseTitle(b.upstreamPath || '', b.upstreamTitle || '') || b.upstreamTitle || '高阶需求';
        const upBtn = el('button', `↖ ${up.upstreamRepoName} | ${upHuman}`, 'st-jump-pill');
        upBtn.type = 'button';
        upBtn.dataset.upstreamCode = String(b.upstreamCode || b.upstreamUid || '');
        upBtn.title = formatEntityHoverTooltip({
          title: upHuman,
          id: String(b.upstreamCode || b.upstreamUid || ''),
          path: b.upstreamPath || '',
        });
        upBtn.addEventListener('click', () => jumpToRepoAndItem(b.upstreamRepoId || up.upstreamRepoId, b.upstreamUid, 'review', 'reader'));
        tdUp.append(upBtn);
      }
      tdUp.append(renderEntityBrief(document, {
        title: b.upstreamTitle || b.upstreamUid,
        summary: b.upstreamSummary,
        code: b.upstreamCode || b.upstreamUid,
        typeLabel: b.upstreamTypeLabel || '上游高阶',
        path: b.upstreamPath,
      }, { compact: true }));

      const tdHealth = el('td');
      tdHealth.append(createStatusBadgeNode(document, b.health?.label || '已绑定', b.health?.tone || 'zinc'));
      for (const iss of b.issues || []) {
        const row = el('div', null, 'st-graph-controls');
        row.dataset.issueCode = String(iss.code || '');
        const issSpan = el('span', iss.message || formatHumanStatus(iss.code), 'st-muted-xs');
        issSpan.dataset.issueCode = String(iss.code || '');
        issSpan.title = GLOSSARY[`err:${iss.code}`]?.meaning || iss.code || '';
        row.append(issSpan);
        tdHealth.append(row);
      }
      tr.append(tdLocal, tdUp, tdHealth);
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    upCard.append(wrapProseTable(tbl));
    wrap.append(upCard);
  }

  const ic = al.internalCodeLocks || {};
  const isPortfolioNoCode = Boolean(
    al.portfolio?.present
    && !ic.requireCodeLocks
    && (ic.implementsCount ?? 0) === 0
    && (ic.verifiesCount ?? 0) === 0
    && (ic.matchedEntriesCount ?? 0) === 0
  );
  const codeCard = el('div', null, 'st-card st-guide-section');
  const codeHead = el('div', null, 'st-repo-opt-head');
  codeHead.style.marginBottom = '10px';
  codeHead.append(el('h2', '单仓内部「详设 ↔ 代码与测试」双向互锁体检', ''));
  codeHead.firstChild.style.margin = '0';
  if (!al.portfolio?.present) {
    const stepNextBtn = el('button', '下一步：开始逐篇审阅正文 →', appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    stepNextBtn.type = 'button';
    stepNextBtn.addEventListener('click', startGuidedReview);
    codeHead.append(stepNextBtn);
  }
  codeCard.append(codeHead);
  const kpiRow = el('div', null, 'st-kpi-grid');
  const mkBox = (lbl, val, tone, tipKey, statusLabel = null) => {
    const c = el('div', null, 'st-card st-kpi-card');
    const top = el('div', null, 'st-graph-controls');
    const lblEl = el('span', lbl, 'st-muted-xs');
    if (tipKey && GLOSSARY[tipKey]?.short) lblEl.title = GLOSSARY[tipKey].short;
    top.append(lblEl);
    const badgeTxt = statusLabel || (tone === 'emerald' ? '覆盖正常' : (tone === 'zinc' ? '无需代码锁' : '需关注'));
    c.append(top, el('div', val, 'st-kpi-val'), createStatusBadgeNode(document, badgeTxt, tone));
    kpiRow.append(c);
  };
  mkBox('代码实现锁 (implements)', `${ic.implementsCount ?? 0} 条`, (ic.implementsCount ?? 0) > 0 ? 'emerald' : (ic.requireCodeLocks ? 'rose' : 'zinc'), 'lockCard:implements', isPortfolioNoCode ? '高阶规划仓豁免' : null);
  mkBox('测试验证锁 (verifies)', `${ic.verifiesCount ?? 0} 条`, (ic.verifiesCount ?? 0) > 0 ? 'emerald' : 'zinc', 'lockCard:verifies', isPortfolioNoCode ? '高阶规划仓豁免' : null);
  mkBox('声明式代码/技能入口', `${ic.matchedEntriesCount ?? 0} 个`, isPortfolioNoCode ? 'zinc' : ((ic.unclaimedEntries?.length ?? 0) === 0 ? 'emerald' : 'amber'), 'lockCard:entries', isPortfolioNoCode ? '仅含高阶规划' : null);
  mkBox('未认领入口与锁漂移', `${(ic.unclaimedEntries?.length ?? 0) + (ic.drifts?.length ?? 0)} 项`, ic.healthy ? 'emerald' : 'rose', 'lockCard:unclaimed', isPortfolioNoCode && ic.healthy ? '零漂移' : null);
  codeCard.append(kpiRow);

  if (state.snap?.independentReviewSummary?.totalReceipts > 0) {
    const curRepoAlign = state.repos.find(r => r.id === state.repoId) || null;
    const alignHumanProg = curRepoAlign
      ? countRepoProgress(curRepoAlign)
      : { decided: 0, total: state.snap.reviewItems?.filter(i => !i.isMachineContract).length || 0 };
    const indSummaryBanner = renderIndependentReviewSummaryBanner(
      document,
      state.snap.independentReviewSummary,
      alignHumanProg,
      { createBadge: createStatusBadgeNode },
    );
    if (indSummaryBanner) codeCard.append(indSummaryBanner);
  }

  const unclaimedDetails = ic.unclaimedEntryDetails || (ic.unclaimedEntries || []).map(p => ({ path: p, title: humanizeDocumentBaseTitle(p, ''), typeLabel: '待绑定源码入口' }));
  if (unclaimedDetails.length > 0) {
    const warnLine = el('div', null, 'st-graph-controls');
    warnLine.dataset.issueCode = 'UNCLAIMED_IMPLEMENTATION_ENTRY';
    const warnTxt = el('span', '以下核心入口文件尚未绑定至制品与代码版本锁：', 'st-muted-xs');
    warnTxt.title = GLOSSARY['err:UNCLAIMED_IMPLEMENTATION_ENTRY']?.meaning || 'UNCLAIMED_IMPLEMENTATION_ENTRY';
    warnLine.append(createStatusDotNode(document, 'amber'), warnTxt);
    const list = el('div', null, 'st-md-list');
    for (const det of unclaimedDetails) list.append(renderEntityBrief(document, det, { compact: true }));
    codeCard.append(warnLine, list);
  }
  const driftDetails = ic.driftDetails || ic.drifts || [];
  if (driftDetails.length > 0) {
    const driftLine = el('div', null, 'st-graph-controls');
    driftLine.append(createStatusDotNode(document, 'amber'), el('span', '以下代码/测试锁存在摘要漂移（修改后尚未刷新 version-lock）：', 'st-muted-xs'));
    codeCard.append(driftLine);
    const list = el('div', null, 'st-md-list');
    for (const d of driftDetails) {
      list.append(renderEntityBrief(document, {
        title: d.title || d.path || d.code,
        summary: d.summary,
        code: d.code,
        typeLabel: d.typeLabel || '锁漂移',
        path: d.path,
      }, { compact: true }));
    }
    codeCard.append(list);
  }
  if (isPortfolioNoCode && ic.healthy) {
    codeCard.append(el('p', '高阶规划仓不直接承载业务代码锁（通过上方跨仓分配总账互锁）。', 'st-muted-xs'));
  } else if (ic.healthy) {
    const okP = el('p', null, 'st-muted-xs st-focus-title-row');
    okP.append(createStatusDotNode(document, 'emerald'), el('span', '本仓核心源码、SKILL.md 入口与测试文件均已完成双向版本锁绑定且版本已对齐。'));
    codeCard.append(okP);
  }

  const fa = al.foundationAlignment;
  if (fa && fa.status !== 'not_applicable') {
    const fBox = el('div', null, 'st-provenance-card');
    fBox.style.marginTop = '12px';
    const leftF = el('div');
    const titleLine = el('div', null, 'st-graph-controls');
    const tierTitle = al.role === 'portfolio' ? '高阶规划仓' : (fa.repoTierLabel || '业务仓');
    const faStrong = el('strong', `底座依赖协同体检 | ${tierTitle}`);
    faStrong.title = GLOSSARY['foundation:alignment']?.short || '';
    titleLine.append(faStrong);
    leftF.append(titleLine, el('div', fa.headline, 'st-muted-xs'));
    fBox.append(leftF, createStatusBadgeNode(document, fa.badgeLabel, fa.badgeTone || 'zinc'));
    codeCard.append(fBox);
  }

  wrap.append(codeCard);
  host.append(wrap);
}
