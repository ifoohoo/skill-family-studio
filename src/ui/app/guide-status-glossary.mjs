// @requirement REQ-STUDIO-027
// @feature STU002
// @feature STU006
// @design design-studio-ui-architecture
// 手册页精确来路标题解析与顶部高频状态词典速查卡（数据来自 guide-content 单一事实源）

import { t } from '../../i18n.mjs';
export const GUIDE_SECTION_TITLE_KEYS = Object.freeze({
  onboard: 'dialogue.workbench',
  visualFlow: 'dialogue.action_flow',
  visualStep: 'dialogue.action_step',
  why: 'dialogue.tool_ui_0451',
  conversationalStart: 'dialogue.threshold_ui_0452',
  roles: 'dialogue.role_select_action',
  pages: 'dialogue.ui',
  diagrams: 'dialogue.status',
  faq: 'dialogue.eight',
});
const REQUIREMENTS_SUBVIEW_LABELS = Object.freeze({
  get ledger() { return t('dialogue.requirement_list_ui_0487'); },
  get review() { return t('dialogue.doc_count_doc_review'); },
  get slices() { return t('dialogue.progress'); },
});
export function resolveGuideReturnTitle(state, inClean, prevTab, cleanTabLabels, legacyTabLabels) {
  if (!inClean) {
    return legacyTabLabels?.[prevTab] || t('dialogue.workbench_ui_0490');
  }
  if (prevTab === 'requirements') {
    const subView = state?._cleanShell?.requirements?.subView || 'ledger';
    return REQUIREMENTS_SUBVIEW_LABELS[subView] || cleanTabLabels?.requirements || t('dialogue.requirement_list_ui_0487');
  }
  return cleanTabLabels?.[prevTab] || t('dialogue.workbench_ui_0490');
}

export function renderGuideQuickGlossaryCard(el, quickGlossary = []) {
  const items = Array.isArray(quickGlossary) ? quickGlossary : [];
  if (items.length === 0) return null;
  const sec = el('details', null, 'st-card st-guide-section st-page-diagnostics-fold');
  sec.id = 'guide-sec-quick-glossary';
  sec.setAttribute('data-testid', 'guide-status-glossary');
  const termPreview = items.map(r => r.term).filter(Boolean).slice(0, 4).join(' | ');
  const sum = el('summary', t('dialogue.status_badge_items_length_item_count_termpreview_expand_action', { length: items.length, term_preview: termPreview }));
  sec.append(sum);
  const grid = el('div', null, 'st-guide-glossary-grid');
  for (const row of items) {
    const itemEl = el('div', null, 'st-guide-glossary-item');
    itemEl.append(
      el('strong', row.term || ''),
      el('div', row.meaning || '', 'st-muted-xs'),
      ...(row.action ? [el('div', t('dialogue.action_row_action', { action: row.action }), 'st-muted-xs')] : []),
    );
    grid.append(itemEl);
  }
  sec.append(grid);
  return sec;
}
