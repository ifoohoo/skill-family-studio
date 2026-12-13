// @requirement REQ-STUDIO-027
// @feature STU002
// @feature STU006
// @design design-studio-ui-architecture
// 手册页精确来路标题解析与顶部高频状态词典速查卡（数据来自 guide-content 单一事实源）

const REQUIREMENTS_SUBVIEW_LABELS = Object.freeze({
  ledger: '需求清单',
  review: '逐篇文档审阅',
  slices: '拆分进度',
});

export function resolveGuideReturnTitle(state, inClean, prevTab, cleanTabLabels, legacyTabLabels) {
  if (!inClean) {
    return legacyTabLabels?.[prevTab] || '工作台';
  }
  if (prevTab === 'requirements') {
    const subView = state?._cleanShell?.requirements?.subView || 'ledger';
    return REQUIREMENTS_SUBVIEW_LABELS[subView] || cleanTabLabels?.requirements || '需求清单';
  }
  return cleanTabLabels?.[prevTab] || '工作台';
}

export function renderGuideQuickGlossaryCard(el, quickGlossary = []) {
  const items = Array.isArray(quickGlossary) ? quickGlossary : [];
  if (items.length === 0) return null;
  const sec = el('details', null, 'st-card st-guide-section st-page-diagnostics-fold');
  sec.id = 'guide-sec-quick-glossary';
  sec.setAttribute('data-testid', 'guide-status-glossary');
  const termPreview = items.map(r => r.term).filter(Boolean).slice(0, 4).join(' | ');
  const sum = el('summary', `常见状态与徽章速查表（${items.length} 条）：${termPreview}（点击展开释义与建议操作）`);
  sec.append(sum);
  const grid = el('div', null, 'st-guide-glossary-grid');
  for (const row of items) {
    const itemEl = el('div', null, 'st-guide-glossary-item');
    itemEl.append(
      el('strong', row.term || ''),
      el('div', row.meaning || '', 'st-muted-xs'),
      ...(row.action ? [el('div', `建议操作：${row.action}`, 'st-muted-xs')] : []),
    );
    grid.append(itemEl);
  }
  sec.append(grid);
  return sec;
}
