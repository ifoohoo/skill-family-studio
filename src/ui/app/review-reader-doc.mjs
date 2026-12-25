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

export const STAGE2_DOC_LOAD_TIMEOUT_MS = 15000;

let docReaderLoadSeq = 0;
const readerAbortByContainer = new WeakMap();

export function cancelActiveDocumentReaderRequest(container = null) {
  if (!container || typeof container !== 'object') return;
  const prev = readerAbortByContainer.get(container);
  if (prev) {
    try { prev.clearTimer?.(); } catch {}
    try { prev.controller?.abort?.(); } catch {}
    try { prev.abort?.(); } catch {}
  }
  readerAbortByContainer.delete(container);
}

/**
 * 阶段②文档加载协调器（独立可测）：分配递增序列号、取消前一请求并施加 <=15s 兜底超时，
 * 拦截 404/空响应/超时/网络失败并确保旧响应晚到被丢弃。
 */
export function createStage2DocumentLoader({
  apiJson: injectedApiJson = apiJson,
  timeoutMs = STAGE2_DOC_LOAD_TIMEOUT_MS,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  let seq = 0;
  let activeAc = null;
  let activeTimer = null;

  const cancel = () => {
    if (activeTimer !== null) {
      try { clearTimeoutFn(activeTimer); } catch {}
      activeTimer = null;
    }
    if (activeAc) {
      try { activeAc.abort(); } catch {}
      activeAc = null;
    }
  };

  const load = async ({ repoId = '', path = '', uid = '' } = {}) => {
    const mySeq = ++seq;
    cancel();
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    activeAc = ac;
    let timedOut = false;
    let timeoutReject = null;
    const timeoutPromise = new Promise((_, reject) => { timeoutReject = reject; });
    if (typeof setTimeoutFn === 'function' && Number(timeoutMs) > 0) {
      activeTimer = setTimeoutFn(() => {
        timedOut = true;
        try { ac?.abort?.(); } catch {}
        const err = new Error('STAGE2_DOC_LOAD_TIMEOUT');
        err.code = 'DOC_LOAD_TIMEOUT';
        err.timedOut = true;
        timeoutReject?.(err);
      }, Math.min(STAGE2_DOC_LOAD_TIMEOUT_MS, Number(timeoutMs)));
      if (activeTimer && typeof activeTimer.unref === 'function') activeTimer.unref();
    }
    try {
      const q = new URLSearchParams({ repo: String(repoId || ''), path: String(path || ''), uid: String(uid || '') });
      const fetchPromise = injectedApiJson(`/api/studio/doc?${q}`, ac ? { signal: ac.signal, cache: 'no-store' } : { cache: 'no-store' });
      const doc = await Promise.race([fetchPromise, timeoutPromise]);
      if (mySeq !== seq || (ac?.signal?.aborted && !timedOut)) {
        return { ok: false, stale: true, seq: mySeq, doc: null };
      }
      if (!doc || typeof doc !== 'object' || doc.ok === false) {
        return {
          ok: false,
          stale: false,
          seq: mySeq,
          code: doc?.code || 'DOC_NOT_FOUND',
          error: resolveServerMessage(doc, 'requirements.doc_load_empty_or_not_found'),
          doc: null,
        };
      }
      const hasContent = Boolean(String(doc.html || '').trim() || String(doc.rawText || '').trim());
      if (!hasContent) {
        return {
          ok: false,
          stale: false,
          seq: mySeq,
          code: 'DOC_EMPTY_RESPONSE',
          error: t('requirements.doc_load_empty_or_not_found'),
          doc: null,
        };
      }
      return { ok: true, stale: false, seq: mySeq, doc };
    } catch (err) {
      if (mySeq !== seq || (ac?.signal?.aborted && !timedOut)) {
        return { ok: false, stale: true, seq: mySeq, doc: null };
      }
      const isTimeout = Boolean(timedOut || err?.timedOut || err?.code === 'DOC_LOAD_TIMEOUT');
      return {
        ok: false,
        stale: false,
        seq: mySeq,
        timedOut: isTimeout,
        code: isTimeout ? 'DOC_LOAD_TIMEOUT' : (err?.code || 'DOC_LOAD_FAILED'),
        error: isTimeout
          ? t('requirements.doc_load_timeout_error')
          : resolveServerMessage(err, 'common.status.failed'),
        doc: null,
      };
    } finally {
      if (mySeq === seq) {
        if (activeTimer !== null) {
          try { clearTimeoutFn(activeTimer); } catch {}
          activeTimer = null;
        }
        if (activeAc === ac) activeAc = null;
      }
    }
  };

  return { load, cancel, getSeq: () => seq };
}

export async function mountDocumentReader(container, item, options = {}) {
  const myReaderLoadSeq = ++docReaderLoadSeq;
  cancelActiveDocumentReaderRequest(container);
  const loadAbortController = typeof AbortController === 'function' ? new AbortController() : null;
  const loadTimeoutMs = Math.min(STAGE2_DOC_LOAD_TIMEOUT_MS, Number(options.timeoutMs) || STAGE2_DOC_LOAD_TIMEOUT_MS);
  let loadTimedOut = false;
  let loadTimer = null;
  const clearLoadTimer = () => {
    if (loadTimer !== null) {
      try { (options.clearTimeoutFn || clearTimeout)(loadTimer); } catch {}
      loadTimer = null;
    }
  };
  if (loadAbortController && container && typeof container === 'object') {
    readerAbortByContainer.set(container, { controller: loadAbortController, clearTimer: clearLoadTimer });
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
    const renderDocLoadError = errMsg => {
      clearReaderLoading();
      proseWrap.replaceChildren(el('p', t('requirements.read_original_failed_err_message', { message: errMsg }), 'st-muted-xs'));
      const dockErr = el('div', t('common.v018_stage2_reader_load_failed', { message: errMsg }), 'st-notice-banner is-warn');
      dockErr.setAttribute('data-testid', 'stage2-reader-load-error');
      dockCol.append(dockErr);
    };
    try {
      const q = new URLSearchParams({ repo: activeRepoId || '', path: item.path || '', uid: item.uid || '' });
      const activeApiJson = typeof options.apiJson === 'function' ? options.apiJson : apiJson;
      let timeoutReject = null;
      const timeoutPromise = new Promise((_, reject) => { timeoutReject = reject; });
      const setTimerFn = options.setTimeoutFn || setTimeout;
      if (typeof setTimerFn === 'function' && loadTimeoutMs > 0) {
        loadTimer = setTimerFn(() => {
          loadTimedOut = true;
          try { loadAbortController?.abort?.(); } catch {}
          const err = new Error('STAGE2_DOC_LOAD_TIMEOUT');
          err.timedOut = true;
          timeoutReject?.(err);
        }, loadTimeoutMs);
        if (loadTimer && typeof loadTimer.unref === 'function') loadTimer.unref();
      }
      doc = await Promise.race([
        activeApiJson(`/api/studio/doc?${q}`, loadAbortController ? { signal: loadAbortController.signal, cache: 'no-store' } : { cache: 'no-store' }),
        timeoutPromise,
      ]);
      clearLoadTimer();
      if (myReaderLoadSeq !== docReaderLoadSeq || (loadAbortController?.signal?.aborted && !loadTimedOut)) {
        if (String(container.dataset?.readerLoadSeq || '') === String(myReaderLoadSeq)) clearReaderLoading({ allowStale: true });
        return;
      }
      if (!doc || typeof doc !== 'object' || doc.ok === false || (!String(doc.html || '').trim() && !String(doc.rawText || '').trim())) {
        renderDocLoadError(resolveServerMessage(doc, 'requirements.doc_load_empty_or_not_found'));
        return;
      }
      state.docCache.set(cacheKey, doc);
    } catch (err) {
      clearLoadTimer();
      if ((loadAbortController?.signal?.aborted && !loadTimedOut) || myReaderLoadSeq !== docReaderLoadSeq || !container.isConnected) {
        if (String(container.dataset?.readerLoadSeq || '') === String(myReaderLoadSeq)) clearReaderLoading({ allowStale: true });
        return;
      }
      const errMsg = (loadTimedOut || err?.timedOut)
        ? t('requirements.doc_load_timeout_error')
        : resolveServerMessage(err, 'common.status.failed');
      renderDocLoadError(errMsg);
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
