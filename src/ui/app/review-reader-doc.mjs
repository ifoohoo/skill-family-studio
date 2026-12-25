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
// 文档阅读器主装配与正文异步加载、锚点定位渲染

import { t, resolveServerMessage } from '../../i18n.mjs';
import { humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  STATUS_META,
  appActions,
  el,
  getEffectiveStatus,
  getTargetAnnotations,
  qualifiedTarget,
  state,
} from './state-and-dom.mjs';
import { apiJson } from './api-and-feedback.mjs';
import { showStudioToast } from './api-and-feedback.mjs';
import { buildReaderTopBars } from './review-reader-header-bars.mjs';
import { buildReaderDock } from './review-reader-dock.mjs';
import { findNextPendingHumanItem } from './review-reader-core.mjs';

let docReaderLoadSeq = 0;
const readerAbortByContainer = new WeakMap();

export function cancelActiveDocumentReaderRequest(container = null) {
  if (!container || typeof container !== 'object') return;
  const prev = readerAbortByContainer.get(container);
  try { prev?.abort?.(); } catch {}
  readerAbortByContainer.delete(container);
}

export async function mountDocumentReader(container, item, options = {}) {
  const myReaderLoadSeq = ++docReaderLoadSeq;
  cancelActiveDocumentReaderRequest(container);
  const loadAbortController = typeof AbortController === 'function' ? new AbortController() : null;
  if (loadAbortController && container && typeof container === 'object') {
    readerAbortByContainer.set(container, loadAbortController);
  }
  container.dataset.readerLoadSeq = String(myReaderLoadSeq);
  container.dataset.readerLoading = '1';
  container.replaceChildren();
  if (!item) {
    container.dataset.readerEmpty = '1';
    container.append(el('div', t('requirements.left_graph_artifact_node_start_read_review'), 'st-prose-container st-muted-xs'));
    return;
  }
  container.dataset.readerEmpty = '0';
  if (!options.inModal) {
    state.activeDocumentId = item.uid;
  }
  const anchorId = options.anchorId ?? state.selectedAnchor ?? null;
  const archifyContext = options.archifyContext ?? state.archifySelectedNode ?? null;
  const rawTarget = item.target || item.uid;
  const eff = getEffectiveStatus(rawTarget);
  const meta = STATUS_META[eff] || STATUS_META.pending;
  const qTarget = qualifiedTarget(rawTarget);
  const curDec = state.decisions[qTarget] || {};
  const anns = getTargetAnnotations(rawTarget);

  const isColleagueViewer = Boolean(
    state.navState?.entryRole === 'colleague'
    || state.navState?.previewRole === 'colleague'
    || state.navState?.consumerLockMode === 'locked_consumer',
  );
  const itemHumanTitle = humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || t('requirements.current_artifact');
  const itemAnchor = {
    kind: 'artifact',
    uid: String(item.uid || rawTarget || ''),
    code: String(item.code || ''),
    path: String(item.path || ''),
    title: itemHumanTitle,
  };

  const { actionBar, approveNextBtn, returnToAuthorBtn } = buildReaderTopBars({
    container,
    item,
    options,
    itemHumanTitle,
    itemAnchor,
    rawTarget,
    eff,
    meta,
    anchorId,
    archifyContext,
    isColleagueViewer,
    onRemountReader: (targetItem, nextOptions) => mountDocumentReader(container, targetItem, nextOptions),
  });

  const readerLayout = el('div', null, 'st-reader-layout');
  const mainCol = el('div', null, 'st-reader-main');
  mainCol.tabIndex = 0;
  mainCol.setAttribute('aria-label', t('requirements.markdown_reading_copy'));

  let bodyDivRef = null;
  const dockApi = buildReaderDock({
    item,
    itemHumanTitle,
    itemAnchor,
    rawTarget,
    eff,
    curDec,
    anns,
    anchorId,
    isColleagueViewer,
    hostContext: options.inGraphInspector ? 'graph' : (options.inModal ? 'modal' : 'review'),
    getBodyDiv: () => bodyDivRef,
  });
  const { dockCol, statusSignoffBtns, handleStatusCommit } = dockApi;
  approveNextBtn.addEventListener('click', () => {
    const mode = approveNextBtn.getAttribute('data-advance-mode') || 'approve';
    if (mode === 'next-pending') {
      const { item: nextPending } = findNextPendingHumanItem(item.uid);
      if (nextPending && nextPending.uid !== item.uid) {
        state._reviewUserSelected = true;
        state.selectedUid = nextPending.uid;
        state.activeDocumentId = nextPending.uid;
        state.selectedAnchor = null;
        appActions.renderActiveTab();
      }
      return;
    }
    if (mode === 'all-approved') {
      const navItems = (state.snap?.reviewItems || []).filter(x => x && !x.isMachineContract);
      const curIdx = navItems.findIndex(x => x.uid === item.uid);
      const nextNav = curIdx >= 0 ? (navItems[curIdx + 1] || navItems[0]) : null;
      if (nextNav && nextNav.uid !== item.uid) {
        state._reviewUserSelected = true;
        state.selectedUid = nextNav.uid;
        state.activeDocumentId = nextNav.uid;
        state.selectedAnchor = null;
        appActions.renderActiveTab();
      }
      return;
    }
    void handleStatusCommit('approved', true);
  });
  returnToAuthorBtn?.addEventListener('click', () => {
    dockCol.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void handleStatusCommit('changes_requested', false);
  });

  const jumpDockBar = el('div', null, 'st-jump-dock-bar');
  const jumpDockBtn = el('button', t('requirements.skip_to_annotation_signoff'), 'st-btn');
  jumpDockBtn.type = 'button';
  jumpDockBtn.addEventListener('click', () => dockCol.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  jumpDockBar.append(el('span', t('requirements.in_progress_read_mode'), 'st-muted-xs'), jumpDockBtn);

  const proseWrap = el('article', null, 'st-prose-container st-md-body');
  proseWrap.append(el('p', t('requirements.in_progress_load_artifact_body'), 'st-muted-xs'));

  mainCol.append(jumpDockBar, proseWrap);
  readerLayout.append(mainCol, dockCol);
  container.append(readerLayout);

  const readerLoadingBanner = el('div', t('common.v018_stage2_reader_loading'), 'st-muted-xs');
  readerLoadingBanner.setAttribute('data-testid', 'stage2-reader-loading');
  dockCol.setAttribute('data-loading', '1');
  if (typeof dockCol.prepend === 'function') dockCol.prepend(readerLoadingBanner);
  else if (Array.isArray(dockCol.children)) dockCol.children.unshift(readerLoadingBanner);
  else dockCol.append(readerLoadingBanner);
  const clearReaderLoading = ({ allowStale = false } = {}) => {
    if (!allowStale && String(container.dataset?.readerLoadSeq || '') !== String(myReaderLoadSeq)) return;
    if (String(container.dataset?.readerLoadSeq || '') === String(myReaderLoadSeq)) {
      container.dataset.readerLoading = '0';
    }
    container.setAttribute?.('data-reader-loading', '0');
    dockCol.setAttribute('data-loading', '0');
    if (typeof readerLoadingBanner.remove === 'function') readerLoadingBanner.remove();
    else if (readerLoadingBanner.parentNode?.removeChild) readerLoadingBanner.parentNode.removeChild(readerLoadingBanner);
    else if (Array.isArray(dockCol.children)) dockCol.children = dockCol.children.filter(c => c !== readerLoadingBanner);
  };

  const activeRepoId = state.snap?.repoId || state.repoId;
  const versionKey = String(
    state.snap?.headSha
      || state.snap?.version
      || state.currentRelease?.releaseId
      || state.currentRelease?.pointer?.releaseId
      || state.lifecycleProgress?.activeSliceId
      || '',
  );
  const baseCacheKey = `${activeRepoId}::${item.uid}::${item.path}`;
  const cacheKey = versionKey ? `${baseCacheKey}::${versionKey}` : baseCacheKey;
  let doc = state.docCache.get(cacheKey);
  let fetchedAsync = false;
  if (!doc) {
    fetchedAsync = true;
    approveNextBtn.disabled = true;
    for (const sb of statusSignoffBtns) sb.disabled = true;
    try {
      const q = new URLSearchParams({ repo: activeRepoId || '', path: item.path || '', uid: item.uid || '' });
      doc = await apiJson(`/api/studio/doc?${q}`, loadAbortController ? { signal: loadAbortController.signal } : undefined);
      state.docCache.set(cacheKey, doc);
    } catch (err) {
      if (loadAbortController?.signal?.aborted || myReaderLoadSeq !== docReaderLoadSeq || !container.isConnected) {
        if (String(container.dataset?.readerLoadSeq || '') === String(myReaderLoadSeq)) clearReaderLoading({ allowStale: true });
        return;
      }
      clearReaderLoading();
      const errMsg = resolveServerMessage(err, 'common.status.failed');
      proseWrap.replaceChildren(el('p', t('requirements.read_original_failed_err_message', { message: errMsg }), 'st-muted-xs'));
      const dockErr = el('div', t('common.v018_stage2_reader_load_failed', { message: errMsg }), 'st-notice-banner is-warn');
      dockErr.setAttribute('data-testid', 'stage2-reader-load-error');
      dockCol.append(dockErr);
      return;
    }
  }
  // P0-1 + v11 B-P0-01 防竞态守卫：仅在异步拉取返回后检查 container.isConnected，避免同步缓存命中在宿主挂树前被误丢弃导致永久卡死加载态
  if (loadAbortController?.signal?.aborted || myReaderLoadSeq !== docReaderLoadSeq || (!options.inModal && state.activeDocumentId !== item.uid) || (fetchedAsync && !container.isConnected)) {
    if (String(container.dataset?.readerLoadSeq || '') === String(myReaderLoadSeq)) clearReaderLoading({ allowStale: true });
    return;
  }
  clearReaderLoading();
  actionBar.dataset.activeTitle = itemHumanTitle;
  approveNextBtn.disabled = !state.writable;

  if (returnToAuthorBtn) returnToAuthorBtn.disabled = !state.writable;
  for (const sb of statusSignoffBtns) sb.disabled = !state.writable;
  proseWrap.replaceChildren();
  const hasHero = String(doc.html || '').includes('st-doc-hero');
  const bodyDiv = el('div');
  bodyDivRef = bodyDiv;
  bodyDiv.innerHTML = doc.html || '';
  if (!state.writable) {
    bodyDiv.querySelectorAll('.st-heading-anchor').forEach(btn => {
      btn.disabled = true;
      btn.hidden = true;
      btn.style.display = 'none';
    });
  }
  dockApi.refreshAnchorsAfterDocLoad();
  if (eff !== 'approved') {
    bodyDiv.querySelectorAll('[data-doc-lifecycle-badge="1"]').forEach(badgeEl => {
      badgeEl.classList.remove('st-badge-emerald');
      badgeEl.classList.add('st-badge-zinc');
      const rawSt = String(badgeEl.getAttribute('data-raw-status') || '').toLowerCase();
      if (rawSt === 'active' || rawSt === 'approved' || rawSt === 'verified') {
        badgeEl.textContent = t('requirements.body_human_review');
      } else {
        badgeEl.textContent = String(badgeEl.textContent || '').replace(/^状态：/, t('requirements.status'));
      }
    });
  }
  if (doc.isMachineContract && state.docViewMode === 'raw') {
    bodyDiv.hidden = true;
    const h1 = el('h1', doc.title || item.title);
    h1.style.marginTop = '0';
    const rawPre = el('pre', doc.rawText || '', 'st-code-block');
    proseWrap.append(h1, bodyDiv, rawPre);
  } else {
    bodyDiv.addEventListener('click', e => {
      const jump = e.target.closest('[data-jump-target]');
      if (jump) {
        const target = jump.dataset.jumpTarget;
        const hit = (state.snap?.reviewItems || []).find(x => x.uid === target || x.target === target);
        if (hit) {
          if (options.inModal) {
            mountDocumentReader(container, hit, { ...options, anchorId: null });
          } else {
            state._reviewUserSelected = true;
            state.selectedUid = hit.uid;
            state.activeDocumentId = hit.uid;
            state.selectedAnchor = null;
            appActions.renderActiveTab();
          }
        }
      }
      const anc = e.target.closest('[data-anchor-id]');
      if (anc) {
        if (!state.writable) return;
        const hitAnchorId = anc.dataset.anchorId || null;
        if (options.inGraphInspector) {
          state._reviewUserSelected = true;
          state.selectedUid = item.uid;
          state.selectedAnchor = hitAnchorId;
          ensureCleanShellState(state).requirements.subView = 'review';
          appActions.switchCleanTab('requirements');
          requestAnimationFrame(() => {
            const annTa = document.querySelector(t('requirements.st_ann_box_textarea_placeholder_annotation'));
            if (annTa) {
              annTa.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
              annTa.focus?.();
            }
          });
          showStudioToast(t('requirements.switched_item_by_item_review_lock_annotation'), { tone: 'indigo' });
          return;
        }
        dockApi.selectHeadingAnchor(hitAnchorId);
      }
    });
    if (hasHero) {
      proseWrap.append(bodyDiv);
    } else {
      const h1 = el('h1', doc.title || item.title);
      h1.style.marginTop = '0';
      proseWrap.append(h1, bodyDiv);
    }
  }

  if (anchorId && !(doc.isMachineContract && state.docViewMode === 'raw')) {
    const hitHeading = bodyDiv.querySelector(`#${CSS.escape(anchorId)}`)
      || [...bodyDiv.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${anchorId}`));
    if (hitHeading) {
      hitHeading.classList.add('is-anchor-hit');
      hitHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}
