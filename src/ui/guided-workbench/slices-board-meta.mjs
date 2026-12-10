// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 切片看板单元状态分类、符号图例与选中单元格明细渲染辅助模块。
 */

import {
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { createStatusBadgeNode, stripUiEmoji } from '../tri-shell-state.mjs';
import { SLICE_COL_ACTION_MAP, createDomHelpers } from './shared.mjs';

export function classifySliceCellMeta(cell, boardStates = {}) {
  const rawState = String(cell?.state || cell?.status || cell?.code || 'planned').trim();
  const stLower = rawState.toLowerCase();
  const cleanLabel = stripUiEmoji(
    String(cell?.label || boardStates?.[rawState]?.label || boardStates?.[stLower]?.label || '').trim(),
  );

  if (stLower === 'blocked' || /blocked|阻塞|阻断/i.test(rawState) || /阻塞|阻断/.test(cleanLabel)) {
    return {
      bucketKey: 'blocked',
      stateClass: 'blocked',
      isAnomaly: true,
      isDanger: true,
      glyph: '⊘',
      shortLabel: '阻塞',
      humanLabel: cleanLabel || '已阻塞',
      tone: 'rose',
    };
  }
  if (stLower === 'failed' || stLower === 'error' || /failed|error/i.test(rawState) || /失败|未通过|异常/.test(cleanLabel)) {
    return {
      bucketKey: 'failed',
      stateClass: 'failed',
      isAnomaly: true,
      isDanger: true,
      glyph: '✕',
      shortLabel: '失败',
      humanLabel: cleanLabel || '未通过',
      tone: 'rose',
    };
  }
  if (
    stLower === 'changes_requested'
    || stLower === 'rejected'
    || stLower === 'rework'
    || /changes_requested|rejected|rework/i.test(rawState)
    || /需修改|需改|驳回|退回/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'changes_requested',
      stateClass: 'changes_requested',
      isAnomaly: true,
      isDanger: false,
      glyph: '△',
      shortLabel: '需改',
      humanLabel: cleanLabel || '需修改',
      tone: 'amber',
    };
  }
  if (
    stLower === 'verified'
    || stLower === 'aligned'
    || stLower === 'approved'
    || stLower === 'passed'
    || /已核验|已通过|已对齐/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'verified',
      stateClass: 'verified',
      isAnomaly: false,
      isDanger: false,
      glyph: '✓',
      shortLabel: '',
      humanLabel: cleanLabel || '已核验',
      tone: 'emerald',
    };
  }
  if (
    stLower === 'needs_sync'
    || stLower === 'stale'
    || stLower === 'drifted'
    || /upstream_design_changed|downstream_design_evolved|needs_sync/i.test(rawState)
    || /待增量同步|待同步|漂移/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'needs_sync',
      stateClass: 'needs_sync',
      isAnomaly: false,
      isDanger: false,
      glyph: '↻',
      shortLabel: '',
      humanLabel: cleanLabel || '待增量同步',
      tone: 'amber',
    };
  }
  if (
    stLower === 'pending_review'
    || stLower === 'reviewing'
    || stLower === 'needs_review'
    || /pending_review|needs_review/i.test(rawState)
    || /待复审|待审阅|审阅中/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'pending_review',
      stateClass: 'pending_review',
      isAnomaly: false,
      isDanger: false,
      glyph: '◇',
      shortLabel: '',
      humanLabel: cleanLabel || '待复审',
      tone: 'purple',
    };
  }
  if (
    stLower === 'in_progress'
    || stLower === 'active'
    || stLower === 'running'
    || /进行中|推进中|运行中/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'in_progress',
      stateClass: 'in_progress',
      isAnomaly: false,
      isDanger: false,
      glyph: '◐',
      shortLabel: '',
      humanLabel: cleanLabel || '进行中',
      tone: 'indigo',
    };
  }
  return {
    bucketKey: 'planned',
    stateClass: 'planned',
    isAnomaly: false,
    isDanger: false,
    glyph: '○',
    shortLabel: '',
    humanLabel: cleanLabel || '规划中',
    tone: 'zinc',
  };
}

export function renderSliceGlyphLegend(mk) {
  const legendBar = mk('div', null, 'st-wb-slice-glyph-legend');
  for (const [glyph, lbl, tone] of [
    ['○', '规划中', 'zinc'],
    ['◐', '进行中', 'indigo'],
    ['◇', '待复审', 'purple'],
    ['✓', '已核验', 'emerald'],
    ['↻', '待同步', 'amber'],
  ]) {
    const item = mk('span', null, 'st-wb-glyph-legend-item');
    const gEl = mk('span', glyph, 'st-slice-glyph');
    gEl.dataset.glyphTone = tone;
    gEl.setAttribute('data-glyph-tone', tone);
    gEl.setAttribute('aria-hidden', 'true');
    item.append(gEl, mk('span', ` ${lbl}`));
    legendBar.append(item);
  }
  return legendBar;
}

export function renderSliceSelectedDetail(doc, state, board, tbl, opts = {}) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange = () => {}, onOpenExecutionDrawer } = opts;
  const { slice, col, cell } = state.wbSelectedSliceCell;
  const slCode = slice.code || slice.sliceId || '';
  const colLabel = col.label || col.title || col.id || '';
  const cellMeta = classifySliceCellMeta(cell, board.states);
  const sliceHumanTitle = slice.displayTitle || humanizeDocumentBaseTitle(slice.path || '', slice.title || '') || slice.title || slCode;
  const det = mk('div', null, 'st-wb-subcard');
  det.dataset.sliceCode = slCode;
  det.title = formatEntityHoverTooltip({
    title: sliceHumanTitle,
    id: slCode || slice.uid || '',
    path: slice.path || '',
  });
  const detHead = mk('div', null, 'st-graph-controls');
  const closeDetBtn = mk('button', '收起明细', 'st-btn st-btn-xs st-btn-ghost');
  closeDetBtn.type = 'button';
  closeDetBtn.setAttribute('data-testid', 'slice-cell-close-detail-btn');
  closeDetBtn.addEventListener('click', () => {
    const returnKey = `${slCode}:${col.id}`;
    state.wbSelectedSliceCell = null;
    onStateChange();
    const triggerEl = doc?.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`)
      || tbl.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`);
    triggerEl?.focus?.({ preventScroll: true });
  });
  detHead.append(
    mk('strong', `切片明细：「${sliceHumanTitle}」— ${colLabel}`),
    createStatusBadgeNode(doc, cellMeta.humanLabel, cell?.tone || cellMeta.tone || 'zinc', { withDot: true }),
    closeDetBtn,
  );
  det.append(
    detHead,
    mk('p', cell?.detail || '', 'st-muted-xs'),
  );
  const cellItems = Array.isArray(cell?.items) && cell.items.length > 0
    ? cell.items
    : (cell?.paths || []).map(p => ({
      uid: '',
      code: '',
      path: p,
      title: humanizeDocumentBaseTitle(p, ''),
      typeLabel: '关联文件',
      statusLabel: '',
    }));
  if (cellItems.length > 0) {
    const itemStack = mk('div', null, 'st-wb-triage-list');
    for (const it of cellItems) {
      const iRow = mk('div', null, 'st-graph-controls');
      if (it.uid) iRow.dataset.uid = it.uid;
      if (it.code) iRow.dataset.entityCode = it.code;
      if (it.path) iRow.dataset.filePath = it.path;
      iRow.title = formatEntityHoverTooltip({
        title: it.title,
        id: it.code || it.uid || '',
        path: it.path || '',
      });
      const itSpan = mk('span', `${it.typeLabel || '受管制品'}：${it.title}`, 'st-primary-title');
      itSpan.dataset.fullLabel = `${it.typeLabel || '受管制品'}：${it.title}`;
      itSpan.setAttribute('data-full-label', `${it.typeLabel || '受管制品'}：${it.title}`);
      iRow.append(itSpan);
      if (it.statusLabel) iRow.append(badge(it.statusLabel, 'zinc'));
      itemStack.append(iRow);
    }
    det.append(itemStack);
  }
  if ((cell?.paths || []).length > 0) {
    const pathFold = mk('details', null, 'st-inline-files-fold');
    pathFold.append(mk('summary', `查看涉及的 ${cell.paths.length} 个文件路径`));
    const pRow = mk('div', null, 'st-wb-chip-row');
    for (const p of cell.paths) pRow.append(mk('code', p, 'st-inline-code'));
    pathFold.append(pRow);
    det.append(pathFold);
  }
  if (typeof onOpenExecutionDrawer === 'function') {
    const actionId = SLICE_COL_ACTION_MAP[col.id] || 'artifact_validate';
    const runBtn = mk('button', '在执行抽屉运行该工序', 'st-btn st-btn-xs');
    runBtn.type = 'button';
    runBtn.setAttribute('data-testid', 'slice-cell-open-exec-drawer-btn');
    runBtn.addEventListener('click', () => {
      state.execReturnCellKey = `${slCode}:${col.id}`;
      onOpenExecutionDrawer({ actionId, sliceCode: slCode, colId: col.id });
    });
    const actRow = mk('div', null, 'st-graph-controls');
    actRow.style.marginTop = '8px';
    actRow.append(runBtn);
    det.append(actRow);
  }
  return det;
}
