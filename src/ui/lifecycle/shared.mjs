// @feature STU004
// @feature STU005
// @feature STU008

/**
 * 技能族全生命周期驾驶舱共享标签枚举与 DOM 构建辅助函数。
 */

import { createStatusBadgeNode } from '../tri-shell-state.mjs';

export const ROLE_LABELS = Object.freeze({
  lead: { label: '主导', tone: 'indigo' },
  'co-owner': { label: '共建', tone: 'emerald' },
  gate: { label: '门禁', tone: 'amber' },
  evidence: { label: '证据', tone: 'purple' },
  'slot-provider': { label: '方法槽位', tone: 'emerald' },
});

export const MATURITY_META = Object.freeze({
  implemented: { label: '已落地', tone: 'emerald' },
  partial: { label: '部分就绪', tone: 'indigo' },
  planned: { label: '规划待建', tone: 'zinc' },
  risk_drift: { label: '断代/环路风险', tone: 'rose' },
});

export const PLANE_LABELS = Object.freeze({
  asset_evidence_plane: '资产与证据平面',
  execution_plane: '执行平面',
  governance_security_plane: '治理与安全平面',
  collaboration_plane: '协作平面',
});

export const CAP_STATUS_META = Object.freeze({
  implemented: { label: '已落地', tone: 'emerald' },
  partial: { label: '部分就绪', tone: 'indigo' },
  gap: { label: '能力缺口', tone: 'amber' },
});

export const FLOW_STATUS_META = Object.freeze({
  active: { label: '已贯通单向契约', tone: 'emerald' },
  risk_cycle: { label: '双向耦合环（待剪断）', tone: 'rose' },
  version_drift: { label: '底座版本断代漂移', tone: 'amber' },
  planned: { label: '规划待落地契约', tone: 'zinc' },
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
  const probeLine = (sourceText, prefix = '机器探针来源：') => {
    const line = mk('div', `${prefix}${sourceText || '注册表声明'}`, 'st-lc-probe-source st-tabular');
    return line;
  };
  return { mk, badge, probeLine };
}
