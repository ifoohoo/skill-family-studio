// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture

import { createStatusBadgeNode } from '../tri-shell-state.mjs';

export function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', badgeOpts = {}) => createStatusBadgeNode(doc, text, tone, badgeOpts);
  const testBtn = (label, testId, cls, onClick, disabled = false) => {
    const b = mk('button', label, cls || 'st-btn');
    b.type = 'button';
    if (testId) b.setAttribute('data-testid', testId);
    b.disabled = Boolean(disabled);
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  };
  return { mk, badge, testBtn };
}

/**
 * 判定当前模块在右栏微观准出树中的全部断言是否均已达标（completed）
 */
export function areModuleExitAssertionsAllPassed(state, snap, opts, moduleId, fallbackReady = false) {
  const lp = opts?.lifecycleProgress || snap?.lifecycleProgress || state?.snap?.lifecycleProgress || null;
  const nodes = lp?.subpathTreesByModule?.[moduleId]?.nodes;
  if (Array.isArray(nodes) && nodes.length > 0) {
    return nodes.every(n => n && n.status === 'completed');
  }
  return Boolean(fallbackReady);
}

/**
 * 共享页面顶栏副标题与主次操作挂载原语（架构真源见 artifacts/design/design-studio-ui-architecture.md）。
 *
 * 契约要求（由 test/ui-v1-contract-dom.test.mjs 强制校验）：
 * 1. 所有在页面注册表中登记的 mountClean*Module 必须调用本原语渲染唯一无框内联副标题（data-testid="clean-page-inline-subtitle"），
 *    严禁重建独立卡片式顶部摘要横条；
 * 2. 当页签栏尾端槽位 #studioTabbarCtaSlot 可见时，本页操作按钮自动挂载进该槽位，避免主画布重复出现按钮；
 * 3. 仅当 exitAssertionsPassed === true（本页准出体检项全员达标）时才为主操作点亮实心 .st-btn-primary，
 *    未达标时自动降级为描边次级按钮，确保每屏最多 1 个实心强调色主按钮。
 */
export function renderCanonicalPageSummaryStrip(doc, {
  pageId,
  testId = null,
  conclusionText = '',
  statusTone = 'zinc',
  tone,
  metaBadges = [],
  primaryAction = null,
  secondaryActions = [],
  innerTestId = null,
  exitAssertionsPassed = false,
} = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const effectiveTone = tone || statusTone || 'zinc';
  const isExitReady = Boolean(exitAssertionsPassed);

  const sub = mk('div', null, 'st-page-inline-subtitle');
  sub.setAttribute('data-testid', testId || 'clean-page-inline-subtitle');
  sub.dataset.summaryReady = isExitReady ? '1' : '0';
  sub.setAttribute('data-summary-ready', isExitReady ? '1' : '0');
  if (pageId) sub.setAttribute('data-page-id', pageId);

  const left = mk('div', null, 'st-page-inline-subtitle-main');
  const dot = mk('span', null, `st-summary-dot is-${effectiveTone}`);
  dot.setAttribute('aria-hidden', 'true');
  const textEl = mk('p', conclusionText, 'st-page-inline-subtitle-text');
  left.append(dot, textEl);

  if (Array.isArray(metaBadges) && metaBadges.length > 0) {
    const metaRow = mk('span', null, 'st-page-inline-subtitle-meta');
    for (const mb of metaBadges) {
      if (mb && mb.label) metaRow.append(badge(mb.label, mb.tone || 'zinc'));
    }
    if ((metaRow.children?.length ?? metaRow.childNodes?.length ?? 0) > 0) {
      left.append(metaRow);
    }
  }
  sub.append(left);

  const validSecondary = (Array.isArray(secondaryActions) ? secondaryActions : []).filter(Boolean);
  let acts = null;
  if (validSecondary.length > 0 || primaryAction || innerTestId) {
    acts = mk('div', null, 'st-tabbar-cta-actions');
    if (innerTestId) acts.setAttribute('data-testid', innerTestId);
    for (const act of validSecondary) {
      const rawSecCls = act.className || 'st-btn st-btn-xs';
      const secCls = rawSecCls.includes('st-btn-xs') ? rawSecCls : `${rawSecCls} st-btn-xs`;
      const b = testBtn(act.label, act.testId || null, secCls, act.onClick, Boolean(act.disabled));
      if (act.id) b.id = act.id;
      if (act.title) b.title = act.title;
      acts.append(b);
    }
    if (primaryAction) {
      const loadingSuffix = String(primaryAction.accentClass || '').includes('is-loading') ? ' is-loading' : '';
      const pbCls = isExitReady
        ? `st-btn st-btn-xs st-btn-primary${loadingSuffix}`
        : (primaryAction.accentClass ? `st-btn st-btn-xs ${primaryAction.accentClass}` : 'st-btn st-btn-xs');
      const pb = testBtn(
        primaryAction.label,
        primaryAction.testId || null,
        pbCls,
        primaryAction.onClick,
        Boolean(primaryAction.disabled),
      );
      if (primaryAction.id) pb.id = primaryAction.id;
      if (primaryAction.title) pb.title = primaryAction.title;
      acts.append(pb);
    }
  }

  const tabbarEl = doc?.getElementById?.('studioModuleTabBar') || null;
  const tabbarSlot = doc?.getElementById?.('studioTabbarCtaSlot') || null;
  if (tabbarSlot) {
    tabbarSlot.replaceChildren();
  }
  const htmlEl = doc?.documentElement || null;
  const isEmbedDoc = htmlEl?.getAttribute?.('data-embed') === '1';
  const shellModeAttr = htmlEl?.getAttribute?.('data-shell-mode') || '';
  const tabbarVisible = Boolean(
    tabbarSlot
    && tabbarEl
    && !tabbarEl.hidden
    && !tabbarEl.classList?.contains?.('hidden')
    && !isEmbedDoc
    && (!shellModeAttr || shellModeAttr === 'clean'),
  );
  if (tabbarVisible) {
    if (acts) tabbarSlot.append(acts);
  } else if (acts) {
    sub.append(acts);
  }

  return sub;
}
