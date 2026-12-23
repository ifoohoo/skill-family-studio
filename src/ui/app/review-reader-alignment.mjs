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

import { t } from '../../i18n.mjs';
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
    wrap.append(el('div', t('requirements.in_progress_code_lock'), 'st-card st-guide-section st-muted-xs'));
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
      el('h2', pf.title || t('requirements.requirement_alignment_overview'), ''),
      el('p', t('requirements.downstream_summary_lock_code_test_lock_auto_baseline_rule_item_downstream_pill'), 'st-muted-xs'),
    );
    leftTitle.firstChild.style.margin = '0 0 4px 0';
    leftTitle.lastChild.style.margin = '0';

    const filterGroup = el('div', null, 'st-graph-controls');
    const stepNextBtn = el('button', t('requirements.next_start_item_by_item_review_body'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    stepNextBtn.type = 'button';
    stepNextBtn.addEventListener('click', startGuidedReview);
    const alertTotal = (sum.driftCount ?? 0) + (sum.missingCount ?? 0) + (sum.unallocated ?? 0);
    for (const [fKey, fDotTone, fLabel] of [
      ['all', null, t('requirements.all_sum_total_0', { total: sum.total ?? 0 })],
      ['alerts', 'rose', t('requirements.alert_alerttotal', { alert_total: alertTotal })],
      ['in_progress', 'indigo', t('requirements.sum_allocatedinprogress_0_sum_partiallyallocated_0', { sum: (sum.allocatedInProgress ?? 0) + (sum.partiallyAllocated ?? 0) })],
      ['traceability_locked', 'indigo', t('requirements.traceability_lock_sum_traceabilitylocked_0', { traceability_locked: sum.traceabilityLocked ?? 0 })],
      ['verified', 'emerald', t('requirements.verified_satisfied_sum_verifiedsatisfied_0', { verified_satisfied: sum.verifiedSatisfied ?? 0 })],
      ['not_applicable', 'zinc', t('requirements.places_sum_notapplicable_0', { not_applicable: sum.notApplicable ?? 0 })],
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
    qInp.placeholder = t('requirements.requirement_title_summary_id_repo_search');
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
      [t('requirements.requirement_title_summary'), 'col:alignItem'],
      [t('requirements.places_ui_0530'), 'col:alignDisposition'],
      [t('requirements.text'), 'col:alignSatisfaction'],
      [t('requirements.alignment_conclusion'), 'col:alignHealth'],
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
        const clrBtn = el('button', t('requirements.clear_items'), 'st-btn');
        clrBtn.type = 'button';
        clrBtn.addEventListener('click', () => {
          state.alignFilter = 'all';
          state.alignQuery = '';
          onRefreshReviewPanel?.();
        });
        emptyBox.append(el('span', t('requirements.current_items_none_requirement_record'), 'st-muted-xs'), clrBtn);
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
          typeLabel: item.sourceTypeLabel || t('requirements.requirement'),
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
            ? t('requirements.measured_receipt_version_alignment')
            : (alRowItem.codeLocksFresh ? t('requirements.traceability_version_alignment') : t('requirements.pending_fill_code_test_lock'));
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
          const toggleAllocBtn = el('button', isAllocExpanded ? t('requirements.collapse_total_allallocs_length_items', { length: allAllocs.length }) : t('requirements.allallocs_length_4_expand', { length: allAllocs.length - 4 }), 'st-btn st-btn-xs st-alloc-more-btn');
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
          for (const rem of item.remainingScope) ul.append(el('li', t('requirements.remaining_scope_rem', { rem: rem }), 'st-muted-xs'));
          tdSat.append(ul);
        }

        const tdHealth = el('td');
        const h = item.health || {};
        tdHealth.append(createStatusBadgeNode(document, h.label || t('requirements.unknown'), h.tone || 'zinc'));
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
      el('h2', t('requirements.upstream_up_upstreamreponame', { upstream_repo_name: up.upstreamRepoName }), ''),
      el('p', t('requirements.check_current_repo_design_upstream_portfolio_repo_summary_item_read_current_repo_cross_repo_requirement'), 'st-muted-xs'),
    );
    const tbl = el('table', null, 'st-prose-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [hLbl, tipKey] of [
      [t('requirements.current_repo_item'), 'col:upstreamLocal'],
      [t('requirements.source'), 'col:upstreamSource'],
      [t('requirements.lock_health'), 'col:upstreamHealth'],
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
        typeLabel: b.localTypeLabel || t('requirements.current_repo'),
        path: b.localPath,
      }));
      localBtn.addEventListener('click', () => jumpToRepoAndItem(state.repoId, b.localUid, 'review', 'reader'));
      tdLocal.append(localBtn);

      const tdUp = el('td');
      if (b.upstreamRepoId || up.upstreamRepoId) {
        const upHuman = humanizeDocumentBaseTitle(b.upstreamPath || '', b.upstreamTitle || '') || b.upstreamTitle || t('requirements.requirement');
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
        typeLabel: b.upstreamTypeLabel || t('requirements.upstream'),
        path: b.upstreamPath,
      }, { compact: true }));

      const tdHealth = el('td');
      tdHealth.append(createStatusBadgeNode(document, b.health?.label || t('requirements.text_ui_0550'), b.health?.tone || 'zinc'));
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
  codeHead.append(el('h2', t('requirements.single_repo_internal_code_test_lock'), ''));
  codeHead.firstChild.style.margin = '0';
  if (!al.portfolio?.present) {
    const stepNextBtn = el('button', t('requirements.next_start_item_by_item_review_body'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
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
    const badgeTxt = statusLabel || (tone === 'emerald' ? t('requirements.coverage') : (tone === 'zinc' ? t('requirements.none_code_lock') : t('requirements.text_ui_0554')));
    c.append(top, el('div', val, 'st-kpi-val'), createStatusBadgeNode(document, badgeTxt, tone));
    kpiRow.append(c);
  };
  mkBox(t('requirements.implements_lock_implements'), t('requirements.count_items_unit', { count: ic.implementsCount ?? 0 }), (ic.implementsCount ?? 0) > 0 ? 'emerald' : (ic.requireCodeLocks ? 'rose' : 'zinc'), 'lockCard:implements', isPortfolioNoCode ? t('requirements.portfolio_repo') : null);
  mkBox(t('requirements.verifies_lock_verifies'), t('requirements.count_items_unit', { count: ic.verifiesCount ?? 0 }), (ic.verifiesCount ?? 0) > 0 ? 'emerald' : 'zinc', 'lockCard:verifies', isPortfolioNoCode ? t('requirements.portfolio_repo') : null);
  mkBox(t('requirements.code_skill_entry'), t('requirements.count_entries_unit', { count: ic.matchedEntriesCount ?? 0 }), isPortfolioNoCode ? 'zinc' : ((ic.unclaimedEntries?.length ?? 0) === 0 ? 'emerald' : 'amber'), 'lockCard:entries', isPortfolioNoCode ? t('requirements.text_ui_0559') : null);
  mkBox(t('requirements.entry_lock_drift'), t('common.count_items', { count: (ic.unclaimedEntries?.length ?? 0) + (ic.drifts?.length ?? 0) }), ic.healthy ? 'emerald' : 'rose', 'lockCard:unclaimed', isPortfolioNoCode && ic.healthy ? t('requirements.drift') : null);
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

  const unclaimedDetails = ic.unclaimedEntryDetails || (ic.unclaimedEntries || []).map(p => ({ path: p, title: humanizeDocumentBaseTitle(p, ''), typeLabel: t('requirements.source_entry') }));
  if (unclaimedDetails.length > 0) {
    const warnLine = el('div', null, 'st-graph-controls');
    warnLine.dataset.issueCode = 'UNCLAIMED_IMPLEMENTATION_ENTRY';
    const warnTxt = el('span', t('requirements.entry_file_not_yet_artifact_code_version_lock'), 'st-muted-xs');
    warnTxt.title = GLOSSARY['err:UNCLAIMED_IMPLEMENTATION_ENTRY']?.meaning || 'UNCLAIMED_IMPLEMENTATION_ENTRY';
    warnLine.append(createStatusDotNode(document, 'amber'), warnTxt);
    const list = el('div', null, 'st-md-list');
    for (const det of unclaimedDetails) list.append(renderEntityBrief(document, det, { compact: true }));
    codeCard.append(warnLine, list);
  }
  const driftDetails = ic.driftDetails || ic.drifts || [];
  if (driftDetails.length > 0) {
    const driftLine = el('div', null, 'st-graph-controls');
    driftLine.append(createStatusDotNode(document, 'amber'), el('span', t('requirements.code_test_lock_summary_drift_change_not_yet_refresh_version_lock'), 'st-muted-xs'));
    codeCard.append(driftLine);
    const list = el('div', null, 'st-md-list');
    for (const d of driftDetails) {
      list.append(renderEntityBrief(document, {
        title: d.title || d.path || d.code,
        summary: d.summary,
        code: d.code,
        typeLabel: d.typeLabel || t('requirements.lock_drift'),
        path: d.path,
      }, { compact: true }));
    }
    codeCard.append(list);
  }
  if (isPortfolioNoCode && ic.healthy) {
    codeCard.append(el('p', t('requirements.portfolio_repo_code_lock_pass_cross_repo_lock'), 'st-muted-xs'));
  } else if (ic.healthy) {
    const okP = el('p', null, 'st-muted-xs st-focus-title-row');
    okP.append(createStatusDotNode(document, 'emerald'), el('span', t('requirements.current_repo_source_skill_md_entry_test_file_completed_version_lock_version_alignment')));
    codeCard.append(okP);
  }

  const fa = al.foundationAlignment;
  if (fa && fa.status !== 'not_applicable') {
    const fBox = el('div', null, 'st-provenance-card');
    fBox.style.marginTop = '12px';
    const leftF = el('div');
    const titleLine = el('div', null, 'st-graph-controls');
    const tierTitle = al.role === 'portfolio' ? t('requirements.portfolio_repo_ui_0568') : (fa.repoTierLabel || t('requirements.business_repo'));
    const faStrong = el('strong', t('requirements.collab_tiertitle', { tier_title: tierTitle }));
    faStrong.title = GLOSSARY['foundation:alignment']?.short || '';
    titleLine.append(faStrong);
    leftF.append(titleLine, el('div', fa.headline, 'st-muted-xs'));
    fBox.append(leftF, createStatusBadgeNode(document, fa.badgeLabel, fa.badgeTone || 'zinc'));
    codeCard.append(fBox);
  }

  wrap.append(codeCard);
  host.append(wrap);
}
