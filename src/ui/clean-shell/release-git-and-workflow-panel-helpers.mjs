// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 阶段⑤ Git 摘要超时加载器与多发布单元选择器辅助（纯 DOM/状态辅助，零外部依赖）。

import { t, resolveServerMessage } from '../../i18n.mjs';

export const GIT_SUMMARY_TIMEOUT_MS = 10000;

export function normalizeReleaseUnitIds(rawUnits) {
  const out = [];
  for (const item of (Array.isArray(rawUnits) ? rawUnits : [])) {
    const id = String((typeof item === 'string' ? item : item?.id) || '').trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export function syncReleaseUnitsFromStatus(gw, rawUnits) {
  if (!gw || typeof gw !== 'object') return false;
  const ids = normalizeReleaseUnitIds(rawUnits);
  if (ids.length === 0) return false;
  gw.releaseUnits = ids;
  gw.selectedUnits = gw.selectedUnits && typeof gw.selectedUnits === 'object' ? gw.selectedUnits : {};
  for (const id of ids) {
    if (!Object.hasOwn(gw.selectedUnits, id)) gw.selectedUnits[id] = true;
  }
  for (const key of Object.keys(gw.selectedUnits)) {
    if (!ids.includes(key)) delete gw.selectedUnits[key];
  }
  return true;
}

export function readSelectedReleaseUnits(gw) {
  const ids = normalizeReleaseUnitIds(gw?.releaseUnits);
  if (ids.length <= 1) return [];
  return ids.filter(id => gw?.selectedUnits?.[id] !== false);
}

export function hasReleaseUnitSelection(gw) {
  const ids = normalizeReleaseUnitIds(gw?.releaseUnits);
  if (ids.length <= 1) return true;
  return readSelectedReleaseUnits(gw).length > 0;
}

export function renderReleaseUnitSelector({ mk, gw, onSelectionChange = null } = {}) {
  if (!mk || !gw) return null;
  const ids = normalizeReleaseUnitIds(gw.releaseUnits);
  if (ids.length <= 1) return null;
  const box = mk('div', null, 'st-wb-subcard st-focus-stack');
  box.setAttribute('data-testid', 'release-unit-selector');
  box.append(mk('div', t('shell.release_unit_selector_label'), 'st-muted-xs'));
  const row = mk('div', null, 'st-graph-controls');
  for (const id of ids) {
    const lbl = mk('label', null, 'st-wb-check-label');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.setAttribute('data-testid', `release-unit-checkbox-${id}`);
    cb.setAttribute('data-unit-id', id);
    cb.checked = gw.selectedUnits?.[id] !== false;
    cb.addEventListener('change', () => {
      gw.selectedUnits = gw.selectedUnits && typeof gw.selectedUnits === 'object' ? gw.selectedUnits : {};
      gw.selectedUnits[id] = Boolean(cb.checked);
      onSelectionChange?.(readSelectedReleaseUnits(gw));
    });
    lbl.append(cb, mk('span', id));
    row.append(lbl);
  }
  box.append(row);
  return box;
}

export function renderReleaseGitSummaryError({ mk, testBtn, gw, onRetry = null } = {}) {
  if (!mk || !testBtn || !gw || !gw.summaryError) return null;
  const box = mk('div', null, 'st-notice-banner is-warn st-graph-controls');
  box.setAttribute('data-testid', 'release-git-summary-error');
  box.setAttribute('role', 'alert');
  box.append(mk('span', String(gw.summaryError), 'st-muted-xs'));
  box.append(testBtn(
    t('shell.release_git_summary_retry_btn'),
    'release-git-summary-retry-btn',
    'st-btn st-btn-xs',
    () => { if (typeof onRetry === 'function') onRetry(); },
    Boolean(gw.summaryPromise),
  ));
  return box;
}

function pickFreshCachedSummary(relState, curRepoId) {
  const cache = relState?.deliverySummaryByRepo;
  const cached = cache && typeof cache === 'object' ? cache[curRepoId] : null;
  if (!cached || typeof cached !== 'object' || cached.ok === false) return null;
  if (relState?.deliverySummaryLoadingByRepo?.[curRepoId] === true) return null;
  return cached;
}

export function seedGitSummaryFromCache(gw, relState, curRepoId) {
  if (!gw || typeof gw !== 'object' || gw.summary != null) return false;
  const cached = pickFreshCachedSummary(relState, curRepoId);
  if (!cached) return false;
  gw.summary = cached;
  const files = Array.isArray(cached.changedFiles) ? cached.changedFiles : [];
  if (files.length > 0) {
    const nextSel = {};
    for (const f of files) {
      if (!f?.path) continue;
      nextSel[f.path] = Object.hasOwn(gw.selectedFiles || {}, f.path) ? gw.selectedFiles[f.path] : true;
    }
    gw.selectedFiles = nextSel;
  }
  return true;
}

export function createReleaseGitSummaryLoader({
  apiJson,
  gw,
  curRepoId,
  relState,
  repoQs = '',
  onToast = null,
  remountReleaseIfActive = null,
} = {}) {
  const refreshGitState = ({ forceRefresh = false } = {}) => {
    if (!forceRefresh && gw.summaryPromise) return gw.summaryPromise;
    if (forceRefresh) {
      try { gw.summaryAbortController?.abort(); } catch {}
      gw.summaryRequestToken = null;
      gw.summaryPromise = null;
      gw.summaryError = null;
      gw.summaryAbortController = null;
    }
    seedGitSummaryFromCache(gw, relState, curRepoId);
    const cachedSummary = !forceRefresh ? pickFreshCachedSummary(relState, curRepoId) : null;
    const reuseCached = Boolean(cachedSummary && gw.summary === cachedSummary);
    if (reuseCached && !cachedSummary.hasGit && !gw.branches) {
      gw.branches = { ok: true, hasGit: false, current: null, branches: [], localBranches: [] };
    }
    if (reuseCached && cachedSummary.hasGit && gw.branches && !gw.summaryError) {
      return Promise.resolve(gw.summary);
    }
    const token = Symbol('git-summary');
    gw.summaryRequestToken = token;
    let timedOut = false;
    const isCurrent = () => gw.summaryRequestToken === token;

    const requestJson = async url => {
      const controller = new AbortController();
      gw.summaryAbortController = controller;
      let rejectTimeout = null;
      const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
      const timer = setTimeout(() => {
        timedOut = true;
        try { controller.abort(new Error('REQUEST_TIMEOUT')); } catch {}
        rejectTimeout(Object.assign(new Error('REQUEST_TIMEOUT'), { name: 'AbortError' }));
      }, GIT_SUMMARY_TIMEOUT_MS);
      try {
        return await Promise.race([
          apiJson(url, { signal: controller.signal, timeoutMs: GIT_SUMMARY_TIMEOUT_MS }),
          timeoutPromise,
        ]);
      } finally {
        clearTimeout(timer);
      }
    };

    const pending = (async () => {
      gw.summaryLoading = true;
      try {
        let sum;
        if (reuseCached) {
          sum = cachedSummary;
        } else {
          sum = await requestJson(`/api/studio/delivery/summary${repoQs}`);
          if (!isCurrent()) return;
          gw.summary = sum;
          relState.deliverySummaryByRepo = relState.deliverySummaryByRepo && typeof relState.deliverySummaryByRepo === 'object'
            ? relState.deliverySummaryByRepo
            : {};
          relState.deliverySummaryByRepo[curRepoId] = sum;
        }
        if (!isCurrent()) return;
        gw.summaryError = null;
        if (sum && !sum.hasGit) {
          gw.branches = { ok: true, hasGit: false, current: null, branches: [], localBranches: [] };
          gw.selectedFiles = {};
        } else {
          if (sum?.hasGit && (!reuseCached || !gw.branches)) {
            const branches = await requestJson(`/api/studio/delivery/git-branches${repoQs}`);
            if (!isCurrent()) return;
            gw.branches = branches;
          } else if (!gw.branches) {
            gw.branches = { ok: true, hasGit: false, current: null, branches: [], localBranches: [] };
          }
          const files = Array.isArray(sum?.changedFiles) ? sum.changedFiles : [];
          const nextSel = {};
          for (const f of files) {
            if (!f?.path) continue;
            nextSel[f.path] = Object.hasOwn(gw.selectedFiles || {}, f.path) ? gw.selectedFiles[f.path] : true;
          }
          gw.selectedFiles = nextSel;
        }
      } catch (err) {
        if (!isCurrent()) return;
        const aborted = timedOut || err?.name === 'AbortError' || err?.message === 'REQUEST_TIMEOUT' || /aborted|timeout/i.test(String(err?.message || ''));
        gw.summaryError = aborted
          ? t('shell.release_git_summary_timeout')
          : (resolveServerMessage(err, 'release.refresh_git_status_failed') || err?.message || t('release.refresh_git_status_failed'));
        onToast?.(gw.summaryError, { tone: 'warn' });
      } finally {
        if (isCurrent()) {
          gw.summaryLoading = false;
          gw.summaryPromise = null;
          gw.summaryAbortController = null;
          gw.summaryRequestToken = null;
          remountReleaseIfActive?.();
        }
      }
    })();
    gw.summaryPromise = pending;
    return pending;
  };

  const ensureGitSummaryLoaded = () => {
    if (gw.summary != null) {
      if (gw.summary?.hasGit && !gw.branches && !gw.summaryPromise && !gw.summaryError) return refreshGitState();
      return gw.summaryPromise || null;
    }
    if (gw.summaryPromise || gw.summaryError) return gw.summaryPromise || null;
    return refreshGitState();
  };

  return { refreshGitState, ensureGitSummaryLoaded };
}
