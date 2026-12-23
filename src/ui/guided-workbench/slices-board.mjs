// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
/**
 * 需求切片 × 全周期工序二维看板与底层语义变更分流体检视图模块。
 */

import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { closeGlobalTooltip } from '../tooltips.mjs';
import { createStatusBadgeNode, stripUiEmoji } from '../tri-shell-state.mjs';
import { SLICE_COL_ACTION_MAP, SLICE_COL_ORDER, createDomHelpers } from './shared.mjs';
import {
  classifySliceCellMeta,
  renderSliceGlyphLegend,
  renderSliceSelectedDetail,
} from './slices-board-meta.mjs';

export function renderSlicesBoardView(doc, state, opts = {}) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange = () => {}, onOpenExecutionDrawer } = opts;

  const board = state.wbSlicesBoard;
  const wrap = mk('div', null, 'st-wb-section-stack');
  if (!board) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', t('requirements.in_progress_scan_module_progress_change_impact'), 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  // 1. 语义变更分流体检条（Tier 3 默认折叠于切片看板下方，保留全部校验按钮与统计信息）
  const triage = board.triage || {};
  const tSum = triage.summary || {};
  const tFiles = Array.isArray(triage.files) ? triage.files : [];
  const cosmeticCount = tSum.cosmeticProseCount ?? tFiles.filter(f => f.classification === 'cosmetic_prose').length;
  const substantiveTotal = (tSum.substantiveSemanticCount ?? tFiles.filter(f => f.classification === 'substantive_semantic').length)
    + (tSum.structuralRelationCount ?? tFiles.filter(f => f.classification === 'structural_relation').length);
  const totalChanged = Math.max(Number(tSum.totalChangedFiles ?? 0), tFiles.length, cosmeticCount + substantiveTotal);
  const triageCard = mk('div', null, 'st-wb-triage-inner');
  const tHead = mk('div', null, 'st-wb-card-head');
  const tLeft = mk('div', null, 'st-graph-controls');
  tLeft.append(
    mk('h3', t('requirements.change_triage'), 'st-wb-h3'),
    badge(t('requirements.workspace_change_totalchanged_items', { total_changed: totalChanged }), 'zinc'),
    createStatusBadgeNode(doc, t('requirements.polish_re_review_cosmeticcount', { cosmetic_count: cosmeticCount }), cosmeticCount > 0 ? 'emerald' : 'zinc', { withDot: true }),
    createStatusBadgeNode(doc, t('requirements.change_pending_sync_substantivetotal', { substantive_total: substantiveTotal }), substantiveTotal > 0 ? 'amber' : 'zinc', { withDot: true }),
  );
  tHead.append(tLeft);

  if (Boolean(board.canOneClickRefresh) && typeof onOpenExecutionDrawer === 'function') {
    const refreshBtn = mk('button', t('requirements.polish_re_review_lock'), 'st-btn st-btn-emerald st-btn-xs');
    refreshBtn.type = 'button';
    refreshBtn.id = 'st-wb-cosmetic-refresh-btn';
    refreshBtn.addEventListener('click', () => onOpenExecutionDrawer({
      actionId: 'version_lock_refresh',
    }));
    tHead.append(refreshBtn);
  } else if (cosmeticCount > 0 && substantiveTotal > 0) {
    tHead.append(badge(t('requirements.done_change_downstream_sync_lock'), 'amber'));
  }
  triageCard.append(tHead);

  if (tFiles.length > 0) {
    const fileList = mk('div', null, 'st-wb-triage-list');
    const triageDisambig = computeDisambiguatedLabels(tFiles.slice(0, 8), {
      getTitle: f => f.displayTitle || humanizeDocumentBaseTitle(f.filePath || '', ''),
      getId: f => f.filePath,
      getContextHint: f => extractPathDisambiguator(f.filePath || '', f.filePath),
    });
    tFiles.slice(0, 8).forEach((f, fIdx) => {
      const dLbl = triageDisambig[fIdx];
      const fTitle = dLbl?.title || f.displayTitle || humanizeDocumentBaseTitle(f.filePath || '', '');
      const whyWhat = f.changeWhyAndWhat || (f.reasons || []).join('；');
      const row = mk('div', null, 'st-wb-triage-row');
      row.dataset.filePath = f.filePath || '';
      row.title = formatEntityHoverTooltip({
        title: fTitle,
        path: f.filePath || '',
        extra: whyWhat,
      });
      const titleWrap = mk('span');
      const titleStrong = mk('strong', fTitle, 'st-primary-title');
      titleStrong.dataset.fullLabel = dLbl?.fullLabel || fTitle;
      titleStrong.setAttribute('data-full-label', dLbl?.fullLabel || fTitle);
      titleWrap.append(titleStrong);
      if (dLbl?.isColliding && dLbl.disambigSuffix) {
        const disHint = mk('span', `（${dLbl.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        titleWrap.append(disHint);
      }
      row.append(
        createStatusBadgeNode(doc, stripUiEmoji(f.statusBadge || (f.classification === 'cosmetic_prose' ? t('requirements.polish_re_review') : t('requirements.sync'))), f.classification === 'cosmetic_prose' ? 'emerald' : 'amber', { withDot: true }),
        titleWrap,
        mk('span', whyWhat, 'st-muted-xs'),
      );
      const downItems = Array.isArray(f.downstreamSyncItems) && f.downstreamSyncItems.length > 0
        ? f.downstreamSyncItems
        : (f.downstreamSyncRequired || []).map(d => ({
          uid: d.uid || '',
          code: d.code || '',
          path: d.path || '',
          title: humanizeDocumentBaseTitle(d.path || '', d.title || '') || d.code || d.uid || '',
        }));
      if (downItems.length > 0) {
        const downLabel = formatList(downItems.map(d => d.title || d.code || d.uid).filter(Boolean));
        const downBadge = badge(t('requirements.downstream_downlabel', { down_label: downLabel }), 'amber');
        downBadge.dataset.downstreamCodes = downItems.map(d => d.code || d.uid).filter(Boolean).join(',');
        downBadge.title = downItems
          .map(d => formatEntityHoverTooltip({ title: d.title, id: d.code || d.uid, path: d.path }))
          .filter(Boolean)
          .join('\n---\n');
        downBadge.style.whiteSpace = 'normal';
        downBadge.style.maxWidth = '100%';
        downBadge.style.overflowWrap = 'anywhere';
        row.append(downBadge);
      }
      fileList.append(row);
    });
    triageCard.append(fileList);
  } else {
    triageCard.append(mk('p', triage.available ? t('requirements.current_workspace_none_submit_change_all_artifact_graph_places_sync_baseline') : (resolveServerMessage(triage, 'requirements.none_change_triage_record')), 'st-muted-xs'));
  }

  // 2. 二维看板（Tier 2 主角）：功能与需求切片 × 5 大全周期工序（符号优先 + >=80% 同态聚合横幅）
  const cols = Array.isArray(board.columns) && board.columns.length > 0 ? board.columns : SLICE_COL_ORDER;
  const slices = Array.isArray(board.slices) ? board.slices : [];
  const sliceDisambig = slices.length > 0
    ? computeDisambiguatedLabels(slices, {
        getTitle: sl => sl.displayTitle || humanizeDocumentBaseTitle(sl.path || '', sl.title || '') || sl.title || sl.code || sl.sliceId,
        getId: sl => sl.code || sl.uid || sl.sliceId,
        getContextHint: sl => extractPathDisambiguator(sl.path || '', sl.code || sl.sliceId),
      })
    : [];

  const totalCells = slices.length * cols.length;
  const bucketCounts = new Map();
  const bucketLabelFreq = new Map();
  let firstSyncOrActionCell = null;
  let fallbackFirstCell = null;

  slices.forEach((sl, slIdx) => {
    const dLbl = sliceDisambig[slIdx];
    const humanTitle = dLbl?.title || sl.displayTitle || sl.title || sl.code || sl.sliceId || '';
    for (const col of cols) {
      const cell = sl.cells?.[col.id];
      const meta = classifySliceCellMeta(cell, board.states);
      bucketCounts.set(meta.bucketKey, (bucketCounts.get(meta.bucketKey) || 0) + 1);
      if (!bucketLabelFreq.has(meta.bucketKey)) bucketLabelFreq.set(meta.bucketKey, new Map());
      const lMap = bucketLabelFreq.get(meta.bucketKey);
      lMap.set(meta.humanLabel, (lMap.get(meta.humanLabel) || 0) + 1);

      const cand = { slice: sl, humanTitle, col, cell, meta };
      if (!fallbackFirstCell) fallbackFirstCell = cand;
      if (!firstSyncOrActionCell && (meta.isAnomaly || meta.bucketKey === 'needs_sync' || meta.bucketKey === 'pending_review')) {
        firstSyncOrActionCell = cand;
      }
    }
  });

  let dominantBucket = null;
  let dominantCount = 0;
  for (const [bKey, cnt] of bucketCounts.entries()) {
    if (cnt > dominantCount) {
      dominantBucket = bKey;
      dominantCount = cnt;
    }
  }
  const isUniformDominant = slices.length >= 2 && totalCells > 0 && (dominantCount / totalCells) >= 0.8;
  let dominantHumanLabel = t('requirements.text_ui_4304');
  if (dominantBucket && bucketLabelFreq.has(dominantBucket)) {
    let bestCnt = -1;
    for (const [lbl, cnt] of bucketLabelFreq.get(dominantBucket).entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        dominantHumanLabel = lbl;
      }
    }
  }

  const tableCard = mk('div', null, 'st-card st-wb-panel-card');
  const bHead = mk('div', null, 'st-wb-card-head');
  const headRight = mk('div', null, 'st-graph-controls');
  if (!isUniformDominant) {
    headRight.append(renderSliceGlyphLegend(mk));
  }
  headRight.append(mk('span', t('requirements.cell_expand'), 'st-muted-xs st-wb-slice-hint'));
  bHead.append(
    mk('h3', t('requirements.module_progress_change_impact_slices_length_items', { length: slices.length }), 'st-wb-h3'),
    headRight,
  );
  tableCard.append(bHead);

  if (isUniformDominant) {
    const aggBanner = mk('div', null, 'st-wb-slice-agg-banner');
    aggBanner.setAttribute('data-testid', 'slices-uniform-state-banner');
    aggBanner.append(
      mk('span', dominantCount < totalCells
        ? t('requirements.slices_uniform_banner_with_ratio', { count: slices.length, status: dominantHumanLabel, dominant: dominantCount, total: totalCells })
        : t('requirements.slices_uniform_banner', { count: slices.length, status: dominantHumanLabel }), 'st-wb-slice-agg-text'),
      renderSliceGlyphLegend(mk),
    );
    const targetCandidate = firstSyncOrActionCell || fallbackFirstCell;
    if (targetCandidate && (typeof onOpenExecutionDrawer === 'function' || firstSyncOrActionCell)) {
      const syncBtn = mk('button', t('requirements.sync_check'), 'st-btn st-btn-xs st-btn-ghost');
      syncBtn.type = 'button';
      syncBtn.setAttribute('data-testid', 'slices-uniform-sync-check-btn');
      syncBtn.addEventListener('click', () => {
        const slCode = targetCandidate.slice.code || targetCandidate.slice.sliceId || '';
        const cellKey = `${slCode}:${targetCandidate.col.id}`;
        state._wbSliceHintDismissed = true;
        state.wbSelectedSliceCell = {
          slice: { ...targetCandidate.slice, displayTitle: targetCandidate.humanTitle },
          col: targetCandidate.col,
          cell: targetCandidate.cell,
        };
        state.execReturnCellKey = cellKey;
        if (typeof onOpenExecutionDrawer === 'function') {
          const actionId = targetCandidate.meta.bucketKey === 'needs_sync'
            ? 'semantic_triage'
            : (SLICE_COL_ACTION_MAP[targetCandidate.col.id] || 'artifact_validate');
          onOpenExecutionDrawer({ actionId, sliceCode: slCode, colId: targetCandidate.col.id });
        }
        onStateChange();
      });
      aggBanner.append(syncBtn);
    }
    tableCard.append(aggBanner);
  }

  const scroll = mk('div', null, 'st-table-wrap');
  const tbl = mk('table', null, 'st-table st-wb-slice-table');
  tbl.dataset.role = 'slices-board-table';
  tbl.setAttribute('data-role', 'slices-board-table');
  tbl.setAttribute('role', 'grid');
  const thead = mk('thead');
  const htr = mk('tr');
  htr.setAttribute('role', 'row');
  htr.append(mk('th', t('requirements.requirement_slice')));
  for (const col of cols) {
    htr.append(mk('th', col.label || col.title || col.id));
  }
  thead.append(htr);

  const tbody = mk('tbody');
  const cellBtnMatrix = [];

  if (slices.length === 0) {
    const tr = mk('tr');
    const td = mk('td', t('requirements.current_repo_not_yet_requirement_feature_slice_pass_concept_dialogue_reverse_draft_select_project'), 'st-muted-xs');
    td.colSpan = cols.length + 1;
    tr.append(td);
    tbody.append(tr);
  } else {
    slices.forEach((sl, slIdx) => {
      const dLbl = sliceDisambig[slIdx];
      const slCode = sl.code || sl.sliceId || `slice-${slIdx}`;
      const humanTitle = dLbl?.title || sl.displayTitle || sl.title || slCode;
      const fullSliceLabel = dLbl?.fullLabel || humanTitle;
      const tr = mk('tr');
      tr.setAttribute('role', 'row');
      tr.dataset.sliceCode = slCode;
      if (sl.uid) tr.dataset.uid = sl.uid;
      tr.title = formatEntityHoverTooltip({
        title: humanTitle,
        id: slCode || sl.uid || '',
        path: sl.path || '',
      });

      const tdName = mk('td');
      const titleClamp = mk('div', null, 'st-wb-slice-title-clamp');
      titleClamp.dataset.fullLabel = fullSliceLabel;
      titleClamp.setAttribute('data-full-label', fullSliceLabel);
      const titleStrong = mk('strong', humanTitle, 'st-primary-title');
      titleStrong.dataset.fullLabel = fullSliceLabel;
      titleStrong.setAttribute('data-full-label', fullSliceLabel);
      titleClamp.append(titleStrong);
      if (dLbl?.isColliding && dLbl.disambigSuffix) {
        const disSpan = mk('span', `（${dLbl.disambigSuffix}）`, 'st-disambig-hint');
        disSpan.dataset.disambig = '1';
        titleClamp.append(disSpan);
      }
      tdName.append(titleClamp);

      let rowAnomalyMeta = null;
      for (const col of cols) {
        const m = classifySliceCellMeta(sl.cells?.[col.id], board.states);
        if (m.isAnomaly) {
          rowAnomalyMeta = m;
          break;
        }
      }
      if (rowAnomalyMeta) {
        const nameTop = mk('div', null, 'st-graph-controls');
        nameTop.style.marginTop = '4px';
        nameTop.append(
          createStatusBadgeNode(doc, rowAnomalyMeta.shortLabel, rowAnomalyMeta.tone, { withDot: true }),
        );
        tdName.append(nameTop);
      }
      tr.append(tdName);

      const rowBtns = [];
      cols.forEach((col, colIdx) => {
        const cell = sl.cells?.[col.id];
        const colLabel = col.label || col.title || col.id || '';
        const cellMeta = classifySliceCellMeta(cell, board.states);
        const cellKey = `${slCode}:${col.id}`;

        const td = mk('td');
        td.setAttribute('role', 'gridcell');
        td.dataset.sliceCell = cellKey;
        td.setAttribute('data-slice-cell', cellKey);

        const isSelectedCell = Boolean(
          state.wbSelectedSliceCell
          && state.wbSelectedSliceCell.slice?.code === slCode
          && state.wbSelectedSliceCell.col?.id === col.id,
        );
        const btnCls = `st-wb-slice-cell is-${cellMeta.stateClass}${cellMeta.isAnomaly ? ' is-anomaly' : ''}${cellMeta.isDanger ? ' is-danger' : ''}${isSelectedCell ? ' is-selected' : ''}`;
        const btn = mk('button', null, btnCls);
        btn.type = 'button';
        btn.dataset.sliceCell = cellKey;
        btn.setAttribute('data-slice-cell', cellKey);
        btn.setAttribute('aria-pressed', isSelectedCell ? 'true' : 'false');
        btn.setAttribute('data-preserve-focus', `slice-cell:${cellKey}`);

        const cellAriaText = `${humanTitle} | ${colLabel}：${cellMeta.humanLabel}`;
        const compactTip = `${colLabel}：${cellMeta.humanLabel}`;
        btn.setAttribute('aria-label', cellAriaText);
        btn.dataset.overflowTooltip = compactTip;
        btn.setAttribute('data-overflow-tooltip', compactTip);

        const gSpan = mk('span', cellMeta.glyph, 'st-slice-glyph');
        gSpan.dataset.glyphTone = cellMeta.tone;
        gSpan.setAttribute('data-glyph-tone', cellMeta.tone);
        gSpan.setAttribute('aria-hidden', 'true');
        btn.append(gSpan);

        if (cellMeta.isAnomaly && cellMeta.shortLabel) {
          btn.append(mk('span', cellMeta.shortLabel, 'st-slice-anomaly-label'));
        }

        const hoverCta = mk('span', t('requirements.text_ui_4329'), 'st-slice-hover-cta');
        hoverCta.setAttribute('aria-hidden', 'true');
        btn.append(hoverCta);

        const selectSliceCell = () => {
          closeGlobalTooltip(doc);
          state._wbSliceHintDismissed = true;
          state.wbSelectedSliceCell = { slice: { ...sl, code: slCode, displayTitle: humanTitle }, col, cell };
          state.execReturnCellKey = cellKey;
          onStateChange();
        };

        td.addEventListener('click', selectSliceCell);
        btn.addEventListener('click', ev => {
          ev?.stopPropagation?.();
          selectSliceCell();
        });
        btn.addEventListener('keydown', ev => {
          const k = ev?.key;
          if (!k) return;
          if (k === 'ArrowRight') {
            const nextBtn = cellBtnMatrix[slIdx]?.[colIdx + 1];
            if (nextBtn) { ev.preventDefault?.(); nextBtn.focus?.(); }
          } else if (k === 'ArrowLeft') {
            const prevBtn = cellBtnMatrix[slIdx]?.[colIdx - 1];
            if (prevBtn) { ev.preventDefault?.(); prevBtn.focus?.(); }
          } else if (k === 'ArrowDown') {
            const downBtn = cellBtnMatrix[slIdx + 1]?.[colIdx];
            if (downBtn) { ev.preventDefault?.(); downBtn.focus?.(); }
          } else if (k === 'ArrowUp') {
            const upBtn = cellBtnMatrix[slIdx - 1]?.[colIdx];
            if (upBtn) { ev.preventDefault?.(); upBtn.focus?.(); }
          } else if (k === 'Home') {
            const firstBtn = cellBtnMatrix[slIdx]?.[0];
            if (firstBtn) { ev.preventDefault?.(); firstBtn.focus?.(); }
          } else if (k === 'End') {
            const lastBtn = cellBtnMatrix[slIdx]?.[cols.length - 1];
            if (lastBtn) { ev.preventDefault?.(); lastBtn.focus?.(); }
          } else if (k === 'Enter' || k === ' ') {
            ev.preventDefault?.();
            selectSliceCell();
          }
        });

        rowBtns.push(btn);
        td.append(btn);
        tr.append(td);
      });
      cellBtnMatrix.push(rowBtns);
      tbody.append(tr);
    });
  }
  tbl.append(thead, tbody);
  scroll.append(tbl);
  tableCard.append(scroll);

  if (state.wbSelectedSliceCell) {
    tableCard.append(renderSliceSelectedDetail(doc, state, board, tbl, opts));
  }
  wrap.append(tableCard);

  const triageFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  triageFold.open = false;
  triageFold.setAttribute('data-testid', 'slices-triage-diagnostics-fold');
  triageFold.setAttribute('data-preserve-key', 'slices-triage-diagnostics-fold');
  triageFold.append(
    mk('summary', t('requirements.low_level_file_change_triage_review_totalchanged_items_change', { total_changed: totalChanged })),
    triageCard,
  );
  wrap.append(triageFold);
  return wrap;
}
