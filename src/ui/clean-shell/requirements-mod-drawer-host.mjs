// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段二双模自适应侧滑抽屉宿主（宽屏 >=960px 主舞台内联分栏绝不遮盖右栏；<960px 退化为 z-index:85 无障碍模态抽屉）

import { t } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';

const WIDE_SPLIT_MIN_WIDTH_PX = 960;
let activeDrawerResizeObserver = null;
let activeDrawerKeyHandler = null;

export function resolveActiveStage2Drawer(rq) {
  if (!rq || typeof rq !== 'object') return null;
  if (rq.activeStage2Drawer === 'create') {
    if (rq.downstreamCreateOpen === false) { rq.activeStage2Drawer = null; return null; }
    return 'create';
  }
  if (rq.activeStage2Drawer === 'edit') {
    if (rq.artifactEditOpen === false) { rq.activeStage2Drawer = null; return null; }
    return 'edit';
  }
  if (rq.downstreamCreateOpen) return 'create';
  if (rq.artifactEditOpen) return 'edit';
  return null;
}

export function setActiveStage2Drawer(rq, mode, triggerTestId = null) {
  if (!rq || typeof rq !== 'object') return;
  const next = (mode === 'create' || mode === 'edit') ? mode : null;
  rq.activeStage2Drawer = next;
  rq.downstreamCreateOpen = next === 'create';
  rq.artifactEditOpen = next === 'edit';
  if (next && triggerTestId) rq._lastStage2DrawerTriggerTestId = triggerTestId;
}

function setElemClass(el, cls, on) {
  if (!el) return;
  if (el.classList && typeof el.classList.toggle === 'function') {
    el.classList.toggle(cls, Boolean(on));
    return;
  }
  const parts = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
  if (on) parts.add(cls);
  else parts.delete(cls);
  el.className = [...parts].join(' ');
}

function cleanupDrawerListeners(doc) {
  if (activeDrawerResizeObserver) {
    try { activeDrawerResizeObserver.disconnect(); } catch {}
    activeDrawerResizeObserver = null;
  }
  if (activeDrawerKeyHandler && doc && typeof doc.removeEventListener === 'function') {
    doc.removeEventListener('keydown', activeDrawerKeyHandler, true);
    activeDrawerKeyHandler = null;
  }
  const mainCanvas = doc?.getElementById?.('st-main-canvas');
  if (mainCanvas) setElemClass(mainCanvas, 'is-drawer-scroll-locked', false);
}

function collectFocusable(root) {
  if (!root?.querySelectorAll) return [];
  return [...root.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  )].filter(el => !el.hidden && el.offsetParent !== null);
}

export function renderRequirementQuoteCell(doc, {
  req,
  reqId,
  rq,
  writable,
  isUnconfRepo,
  renderReqRowsInPlace,
  remountRequirementsIfActive,
}) {
  const { mk } = createDom(doc);
  const displayQuote = req.quote || req.rawQuote || req.summary || '';
  const wrap = mk('div', null, 'st-req-quote-wrap');
  if (displayQuote) {
    const quoteExpanded = rq.expandedQuotes.has(reqId);
    wrap.append(mk('div', displayQuote, `st-muted-xs st-req-quote-clamp${quoteExpanded ? ' is-expanded' : ''}`));
    if (displayQuote.length > 80) {
      const toggleBtn = mk('button', quoteExpanded ? t('requirements.collapse') : t('requirements.expand_ui_2753'), 'st-btn st-btn-xs');
      toggleBtn.type = 'button';
      toggleBtn.style.marginTop = '3px';
      toggleBtn.setAttribute('data-testid', `req-quote-toggle-${reqId}`);
      toggleBtn.addEventListener('click', ev => {
        ev.stopPropagation?.();
        if (rq.expandedQuotes.has(reqId)) rq.expandedQuotes.delete(reqId);
        else rq.expandedQuotes.add(reqId);
        renderReqRowsInPlace();
      });
      wrap.append(toggleBtn);
    }
    return wrap;
  }
  if (writable && !isUnconfRepo) {
    const addQuoteLink = mk('button', t('requirements.supplement_quote_summary'), 'st-inline-link-btn st-muted-xs');
    addQuoteLink.type = 'button';
    addQuoteLink.setAttribute('data-testid', `req-inline-add-quote-${reqId}`);
    addQuoteLink.addEventListener('click', ev => {
      ev.stopPropagation?.();
      rq.expandedDetailId = reqId;
      rq.editOpenReqId = reqId;
      remountRequirementsIfActive();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          doc?.querySelector?.('[data-testid="req-inline-edit-quote-input"], [data-testid="req-inline-edit-summary-input"]')?.focus?.();
        });
      }
    });
    wrap.append(addQuoteLink);
  } else {
    wrap.append(mk('span', t('requirements.none_quote_summary'), 'st-muted-xs'));
  }
  return wrap;
}

export function mountStage2DualModeDrawer(doc, {
  primaryCanvas,
  tblCard,
  drawerCard,
  drawerKind,
  titleText,
  items = [],
  rq,
  onClose,
}) {
  cleanupDrawerListeners(doc);
  if (!drawerCard || !drawerKind) {
    primaryCanvas.append(tblCard);
    return;
  }
  const { mk } = createDom(doc);
  const splitWrap = mk('div', null, 'st-req-split-layout is-drawer-open');
  splitWrap.setAttribute('data-testid', 'stage2-drawer-split-layout');
  const leftPane = mk('div', null, 'st-req-split-left');
  leftPane.append(tblCard);

  const backdrop = mk('div', null, 'st-stage2-drawer-backdrop');
  backdrop.setAttribute('data-testid', 'stage2-drawer-backdrop');

  const drawerShell = mk('aside', null, 'st-stage2-drawer');
  drawerShell.setAttribute('data-testid', 'stage2-downstream-drawer');
  drawerShell.setAttribute('data-drawer-kind', drawerKind);
  const headingId = `st-stage2-drawer-title-${drawerKind}`;

  const dHead = mk('div', null, 'st-stage2-drawer-head');
  const dTitle = mk('strong', titleText || (drawerKind === 'edit' ? t('requirements.edit_artifact') : t('requirements.create_downstream_artifact_link')));
  dTitle.id = headingId;
  const closeBtn = mk('button', '×', 'st-btn st-btn-xs st-stage2-drawer-close-btn');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('requirements.close_drawer'));
  closeBtn.setAttribute('data-testid', 'stage2-drawer-close-btn');

  const triggerClose = () => {
    const restoreId = rq?._lastStage2DrawerTriggerTestId || (drawerKind === 'edit' ? 'stage2-open-artifact-edit-btn' : 'stage2-open-downstream-btn');
    cleanupDrawerListeners(doc);
    onClose?.();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        doc?.querySelector?.(`[data-testid="${restoreId}"]`)?.focus?.();
      });
    }
  };
  closeBtn.addEventListener('click', triggerClose);
  backdrop.addEventListener('click', triggerClose);
  dHead.append(dTitle, closeBtn);
  drawerShell.append(dHead);

  // 窄屏下折叠式「关联需求原话速览」条，确保模态态下仍可随时对照原需求
  const linkedReqIds = Array.isArray(rq?.downstreamForm?.parentReqIds) && rq.downstreamForm.parentReqIds.length > 0
    ? rq.downstreamForm.parentReqIds
    : (rq?.highlightedReqId ? [rq.highlightedReqId] : []);
  const previewReqs = linkedReqIds.length > 0
    ? items.filter(it => linkedReqIds.includes(it.id || it.reqId))
    : items.slice(0, 2);
  if (previewReqs.length > 0) {
    const refFold = mk('details', null, 'st-stage2-drawer-ref-fold');
    refFold.setAttribute('data-testid', 'stage2-drawer-req-ref-fold');
    refFold.append(mk('summary', t('requirements.requirement_quote_previewreqs_length_items_reference', { length: previewReqs.length })));
    const refList = mk('div', null, 'st-stage2-drawer-ref-list');
    for (const r of previewReqs.slice(0, 3)) {
      const rId = r.id || r.reqId || '';
      const qTxt = r.quote || r.rawQuote || r.summary || t('requirements.none_quote_summary');
      refList.append(mk('div', `${rId} ${r.title || ''}：${qTxt}`, 'st-muted-xs'));
    }
    refFold.append(refList);
    drawerShell.append(refFold);
  }

  const dBody = mk('div', null, 'st-stage2-drawer-body');
  dBody.append(drawerCard);
  drawerShell.append(dBody);
  if (drawerKind === 'create' && typeof drawerCard.querySelector === 'function') {
    const directFooter = drawerCard.querySelector('.st-wb-action-bar');
    if (directFooter && directFooter.parentNode === drawerCard) {
      directFooter.setAttribute?.('data-stage2-drawer-footer', '1');
      drawerShell.append(directFooter);
    }
  }

  splitWrap.append(leftPane, backdrop, drawerShell);
  primaryCanvas.append(splitWrap);

  const shellHost = doc?.getElementById?.('cleanShellHost') || primaryCanvas;
  const mainCanvas = doc?.getElementById?.('st-main-canvas');
  let isModalMode = false;

  const syncModeByWidth = () => {
    const w = shellHost?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1200);
    isModalMode = w < WIDE_SPLIT_MIN_WIDTH_PX;
    setElemClass(splitWrap, 'is-modal-mode', isModalMode);
    setElemClass(splitWrap, 'is-wide-split', !isModalMode);
    setElemClass(tblCard, 'is-compact-compare', !isModalMode);
    backdrop.hidden = !isModalMode;
    if (isModalMode) {
      drawerShell.setAttribute('role', 'dialog');
      drawerShell.setAttribute('aria-modal', 'true');
      drawerShell.setAttribute('aria-labelledby', headingId);
      if (mainCanvas) setElemClass(mainCanvas, 'is-drawer-scroll-locked', true);
    } else {
      drawerShell.setAttribute('role', 'region');
      drawerShell.removeAttribute?.('aria-modal');
      drawerShell.setAttribute('aria-labelledby', headingId);
      if (mainCanvas) setElemClass(mainCanvas, 'is-drawer-scroll-locked', false);
    }
  };

  syncModeByWidth();
  if (typeof ResizeObserver === 'function' && shellHost && typeof shellHost.getBoundingClientRect === 'function') {
    activeDrawerResizeObserver = new ResizeObserver(() => syncModeByWidth());
    try { activeDrawerResizeObserver.observe(shellHost); } catch {}
  }

  if (doc && typeof doc.addEventListener === 'function') {
    activeDrawerKeyHandler = ev => {
      if (typeof doc.contains === 'function' && !doc.contains(drawerShell)) {
        cleanupDrawerListeners(doc);
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        triggerClose();
        return;
      }
      if (isModalMode && ev.key === 'Tab') {
        const focusables = collectFocusable(drawerShell);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (ev.shiftKey && doc.activeElement === first) {
          ev.preventDefault?.();
          last.focus?.();
        } else if (!ev.shiftKey && doc.activeElement === last) {
          ev.preventDefault?.();
          first.focus?.();
        }
      }
    };
    doc.addEventListener('keydown', activeDrawerKeyHandler, true);
  }
}
