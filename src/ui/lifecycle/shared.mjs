// @feature STU004
// @feature STU005
// @feature STU008

import { t } from '../../i18n.mjs';
/**
 * 技能族全生命周期驾驶舱共享标签枚举与 DOM 构建辅助函数。
 */

import { createStatusBadgeNode } from '../tri-shell-state.mjs';

export const RELEASE_SHELL_I18N_KEYS = Object.freeze({
  actionPrepare: 'release.action.prepare',
  emptyHint: 'release.empty_hint',
  railShortPublish: 'release.rail_short_publish',
  title: 'release.title',
});

export const ROLE_LABELS = Object.freeze({
  lead: { get label() { return t('release.text_ui_4592'); }, tone: 'indigo' },
  'co-owner': { get label() { return t('release.total'); }, tone: 'emerald' },
  gate: { get label() { return t('release.gate'); }, tone: 'amber' },
  evidence: { get label() { return t('release.evidence_ui_4595'); }, tone: 'purple' },
  'slot-provider': { get label() { return t('release.text_ui_4596'); }, tone: 'emerald' },
});
export const MATURITY_META = Object.freeze({
  implemented: { get label() { return t('release.text_ui_4471'); }, tone: 'emerald' },
  partial: { get label() { return t('release.ready'); }, tone: 'indigo' },
  planned: { get label() { return t('release.plan'); }, tone: 'zinc' },
  risk_drift: { get label() { return t('release.text_ui_4598'); }, tone: 'rose' },
});
export const PLANE_LABELS = Object.freeze({
  get asset_evidence_plane() { return t('release.evidence_ui_4599'); },
  get execution_plane() { return t('release.execute'); },
  get governance_security_plane() { return t('release.governance_safe_ui_4600'); },
  get collaboration_plane() { return t('release.collab'); },
});
export const CAP_STATUS_META = Object.freeze({
  implemented: { get label() { return t('release.text_ui_4471'); }, tone: 'emerald' },
  partial: { get label() { return t('release.ready'); }, tone: 'indigo' },
  gap: { get label() { return t('release.capability_gap'); }, tone: 'amber' },
});
export const FLOW_STATUS_META = Object.freeze({
  active: { get label() { return t('release.single_contract'); }, tone: 'emerald' },
  risk_cycle: { get label() { return t('release.text_ui_4602'); }, tone: 'rose' },
  version_drift: { get label() { return t('release.base_version_drift'); }, tone: 'amber' },
  planned: { get label() { return t('release.plan_contract'); }, tone: 'zinc' },
});
export function createDomHelpers(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', extraCls = '') => {
    const node = createStatusBadgeNode(doc, text, tone);
    if (extraCls) node.className += ` ${extraCls}`;
    return node;
  };
  const probeLine = (sourceText, prefix = t('release.probe_source')) => {
    const line = mk('div', `${prefix}${sourceText || t('release.probe_source_registry')}`, 'st-lc-probe-source st-tabular');
    return line;
  };
  return { mk, badge, probeLine };
}
