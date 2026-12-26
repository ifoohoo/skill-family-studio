// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// 冷读审阅宿主与模型候选：宿主归一化、目录缓存探测与内联下拉控件。

import { t, getLocale } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { createRepoMap, formatStudioHostLabel, getOrCreateRepoSlot } from './state-and-tree.mjs';

export const MODEL_PROBE_TIMEOUT_MS = 15000;

function resolveReviewSlotEchoModel(reviewSlot, selectedHost) {
  const modelId = typeof reviewSlot?.modelId === 'string' ? reviewSlot.modelId.trim() : '';
  if (!modelId) return '';
  const rawSlotHost = String(reviewSlot?.hostId || '').trim().toLowerCase();
  if (!rawSlotHost || rawSlotHost === 'auto') return modelId;
  const normSlot = normalizeReviewHostId(rawSlotHost);
  const normSel = normalizeReviewHostId(selectedHost) || DEFAULT_REVIEW_HOST;
  return (!normSlot || normSlot === normSel) ? modelId : '';
}

const HOST_ALIASES = Object.freeze({
  agy: 'antigravity',
  antigravity: 'antigravity',
  dsh: 'deepseek-harness',
  'deepseek-harness': 'deepseek-harness',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  codex: 'codex',
  'kimi-code': 'kimi-code',
  kimi: 'kimi-code',
});

const DEFAULT_REVIEW_HOST = 'antigravity';

export function normalizeReviewHostId(rawHostId) {
  const clean = String(rawHostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '';
  return HOST_ALIASES[clean] || clean;
}

export function collectReviewHostCandidates(state, envData, currentHostId = '') {
  const out = [];
  const seen = new Set();
  const pushHost = rawId => {
    const hostId = normalizeReviewHostId(rawId);
    if (!hostId || seen.has(hostId)) return;
    seen.add(hostId);
    out.push({ hostId, label: `${formatStudioHostLabel(hostId)}（${hostId}）` });
  };
  const envHosts = Array.isArray(envData?.preEntryReadiness?.cliHosts) && envData.preEntryReadiness.cliHosts.length > 0
    ? envData.preEntryReadiness.cliHosts
    : (Array.isArray(envData?.availableHosts) ? envData.availableHosts : []);
  for (const h of envHosts) {
    if (h && (h.available || h.ready) !== false) pushHost(h.hostId || h.id);
  }
  pushHost(currentHostId);
  if (out.length === 0) pushHost(DEFAULT_REVIEW_HOST);
  return out;
}

export function resolveDefaultReviewHost(state, envData, reviewSlot = {}) {
  const normalizedSlot = normalizeReviewHostId(reviewSlot?.hostId);
  if (normalizedSlot) return normalizedSlot;
  const candidates = collectReviewHostCandidates(state, envData, '');
  return candidates[0]?.hostId || DEFAULT_REVIEW_HOST;
}

export async function loadColdReviewHostModels(dlg, {
  repoId = 'default',
  hostId = DEFAULT_REVIEW_HOST,
  force = false,
  fetchImpl = null,
  timeoutMs = MODEL_PROBE_TIMEOUT_MS,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  const host = normalizeReviewHostId(hostId) || DEFAULT_REVIEW_HOST;
  const rid = String(repoId || 'default');
  if (!dlg.coldReviewModelsByHost || Object.getPrototypeOf(dlg.coldReviewModelsByHost) !== null) {
    dlg.coldReviewModelsByHost = createRepoMap(dlg.coldReviewModelsByHost);
  }
  const repoCache = getOrCreateRepoSlot(dlg.coldReviewModelsByHost, rid, () => createRepoMap());
  if (!force && Array.isArray(repoCache[host]?.models) && !repoCache[host]?.degraded) {
    return repoCache[host];
  }
  const fetcher = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetcher) {
    const empty = { models: [], warning: t('wizard_env.model_probe_failed_degraded'), degraded: true, timedOut: false, source: 'unavailable' };
    repoCache[host] = empty;
    return empty;
  }

  dlg._modelProbeCtrlByKey = dlg._modelProbeCtrlByKey || new Map();
  dlg._modelProbeSeqByKey = dlg._modelProbeSeqByKey || new Map();
  const reqKey = `${rid}::${host}`;
  const prevCtrl = dlg._modelProbeCtrlByKey.get(reqKey);
  if (prevCtrl) {
    try { clearTimeoutFn(prevCtrl.timerId); } catch {}
    try { prevCtrl.ac?.abort?.(); } catch {}
    dlg._modelProbeCtrlByKey.delete(reqKey);
  }
  const mySeq = (dlg._modelProbeSeqByKey.get(reqKey) || 0) + 1;
  dlg._modelProbeSeqByKey.set(reqKey, mySeq);

  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  let timerId = null;
  let timeoutReject = null;
  const timeoutPromise = new Promise((_, reject) => { timeoutReject = reject; });
  if (typeof setTimeoutFn === 'function' && Number(timeoutMs) > 0) {
    timerId = setTimeoutFn(() => {
      timedOut = true;
      try { ac?.abort?.(); } catch {}
      const err = new Error('MODEL_PROBE_TIMEOUT');
      err.name = 'AbortError';
      err.timedOut = true;
      timeoutReject?.(err);
    }, Number(timeoutMs));
    if (timerId && typeof timerId.unref === 'function') timerId.unref();
  }
  dlg._modelProbeCtrlByKey.set(reqKey, { ac, timerId, seq: mySeq });

  try {
    const fetchPromise = fetcher(`/api/studio/env/models?hostId=${encodeURIComponent(host)}${force ? '&refresh=1' : ''}`, {
      headers: { 'X-Studio-Locale': getLocale() },
      ...(ac ? { signal: ac.signal } : {}),
    });
    const res = await Promise.race([fetchPromise, timeoutPromise]);
    if (dlg._modelProbeSeqByKey.get(reqKey) !== mySeq) {
      return { stale: true, models: repoCache[host]?.models || [], warning: repoCache[host]?.warning || '', source: 'stale' };
    }
    const payload = res && typeof res.json === 'function' ? await res.json() : null;
    if (dlg._modelProbeSeqByKey.get(reqKey) !== mySeq) {
      return { stale: true, models: repoCache[host]?.models || [], warning: repoCache[host]?.warning || '', source: 'stale' };
    }
    const models = Array.isArray(payload?.models)
      ? payload.models.filter(m => m && typeof m === 'object' && String(m.id || '').trim() !== '')
      : [];
    const prevCachedModels = Array.isArray(repoCache[host]?.models) ? repoCache[host].models : [];
    const effectiveModels = models.length > 0
      ? models
      : ((payload?.degraded || payload?.timedOut) && prevCachedModels.length > 0 ? prevCachedModels : []);
    const usedLocalPrevFallback = models.length === 0 && effectiveModels.length > 0;
    const entry = {
      models: effectiveModels,
      warning: payload?.warning || '',
      degraded: Boolean(payload?.degraded || payload?.timedOut),
      timedOut: Boolean(payload?.timedOut),
      cachedFallback: Boolean(payload?.cachedFallback || usedLocalPrevFallback),
      cachedAt: payload?.cachedAt || (usedLocalPrevFallback ? (repoCache[host]?.cachedAt || null) : null),
      heterogeneousHint: payload?.heterogeneousHint || '',
      source: payload?.source || '',
      stale: false,
    };
    repoCache[host] = entry;
    return entry;
  } catch (err) {
    if (dlg._modelProbeSeqByKey.get(reqKey) !== mySeq) {
      return { stale: true, models: repoCache[host]?.models || [], warning: repoCache[host]?.warning || '', source: 'stale' };
    }
    const isTimeout = Boolean(timedOut || err?.timedOut);
    const prevCachedModels = Array.isArray(repoCache[host]?.models) ? repoCache[host].models : [];
    const hasPrev = prevCachedModels.length > 0;
    const entry = {
      models: hasPrev ? prevCachedModels : [],
      warning: isTimeout ? t('wizard_env.model_probe_timeout_degraded') : t('wizard_env.model_probe_failed_degraded'),
      degraded: true,
      timedOut: isTimeout,
      cachedFallback: hasPrev,
      cachedAt: hasPrev ? (repoCache[host]?.cachedAt || null) : null,
      source: isTimeout ? 'timeout' : 'error',
      stale: false,
    };
    repoCache[host] = entry;
    return entry;
  } finally {
    if (timerId !== null) {
      try { clearTimeoutFn(timerId); } catch {}
    }
    const activeCtrl = dlg._modelProbeCtrlByKey.get(reqKey);
    if (activeCtrl && activeCtrl.seq === mySeq) {
      dlg._modelProbeCtrlByKey.delete(reqKey);
    }
  }
}

function populateModelDatalist(doc, datalist, models) {
  datalist.replaceChildren?.();
  const list = Array.isArray(models) ? models : [];
  for (const m of list) {
    const opt = doc.createElement('option');
    opt.value = String(m.id || '');
    opt.label = String(m.label || m.id || '');
    datalist.append(opt);
  }
  return list.length;
}

export function renderColdReviewHostControls(doc, {
  state,
  dlg,
  envData,
  curRepoId,
  reviewSlot,
  onModelsUpdated,
} = {}) {
  const { mk } = createDom(doc);
  const selectedHost = normalizeReviewHostId(dlg.coldReviewHostOverride)
    || resolveDefaultReviewHost(state, envData, reviewSlot);
  dlg.coldReviewHostOverride = selectedHost;
  const candidates = collectReviewHostCandidates(state, envData, selectedHost);

  const hostSelect = mk('select', null, 'st-select');
  hostSelect.setAttribute('data-testid', 'cold-review-host-select');
  hostSelect.setAttribute('aria-label', t('dialogue.cold_review_host_select_label'));
  for (const cand of candidates) {
    const opt = mk('option', cand.label);
    opt.value = cand.hostId;
    if (cand.hostId === selectedHost) opt.selected = true;
    hostSelect.append(opt);
  }
  hostSelect.value = selectedHost;

  const datalist = mk('datalist');
  datalist.id = `cold-review-model-list-${String(curRepoId || 'default').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const modelsHintRow = mk('div', null, 'st-graph-controls st-model-probe-hint-row');
  const modelsHint = mk('div', '', 'st-muted-xs');
  modelsHint.setAttribute('data-testid', 'cold-review-models-hint');
  const retryProbeBtn = mk('button', t('wizard_env.model_probe_retry_btn'), 'st-btn st-btn-xs st-touch-target-44');
  retryProbeBtn.type = 'button';
  retryProbeBtn.setAttribute('data-testid', 'cold-review-models-retry-btn');
  retryProbeBtn.hidden = true;
  const heteroHint = mk('div', '', 'st-muted-xs st-model-heterogeneous-hint');
  heteroHint.setAttribute('data-testid', 'cold-review-heterogeneous-hint');
  modelsHintRow.append(modelsHint, retryProbeBtn, heteroHint);

  const primaryHost = normalizeReviewHostId(
    state?.navState?.modelBindings?.exec?.hostId
    || state?.navState?.modelBindings?.explore?.hostId
    || envData?.preferredHostId
    || '',
  );
  const updateHeteroHint = (hostId, resObj) => {
    const cleanHost = normalizeReviewHostId(hostId);
    const serverHint = String(resObj?.heterogeneousHint || '').trim();
    if (serverHint) {
      heteroHint.textContent = serverHint;
      heteroHint.hidden = false;
      return;
    }
    if (primaryHost && cleanHost && cleanHost === primaryHost) {
      heteroHint.textContent = t('wizard_env.model_probe_heterogeneous_same_host_warn', { host: formatStudioHostLabel(cleanHost) });
      heteroHint.hidden = false;
      return;
    }
    if (primaryHost && cleanHost && cleanHost !== primaryHost) {
      heteroHint.textContent = t('wizard_env.model_probe_heterogeneous_ok_hint', { host: formatStudioHostLabel(cleanHost) });
      heteroHint.hidden = false;
      return;
    }
    heteroHint.textContent = '';
    heteroHint.hidden = true;
  };

  const applyProbeDisplay = (hostId, entry) => {
    const count = populateModelDatalist(doc, datalist, entry?.models || []);
    modelsHint.textContent = count > 0
      ? (entry?.cachedFallback
        ? t('wizard_env.model_probe_cached_fallback_hint', { length: count, cached_at: entry.cachedAt || '' })
        : t('wizard_env.list_length_count_model_item', { length: count }))
      : (entry?.warning || t('wizard_env.current_host_back_model_list_leave_blank_default_manual'));
    const showRetry = Boolean(entry?.degraded || entry?.timedOut || entry?.cachedFallback || entry?.source === 'timeout' || entry?.source === 'error' || count === 0);
    retryProbeBtn.hidden = !showRetry;
    retryProbeBtn.disabled = false;
    updateHeteroHint(hostId, entry);
  };

  const cached = dlg.coldReviewModelsByHost?.[curRepoId]?.[selectedHost];
  if (cached) {
    applyProbeDisplay(selectedHost, cached);
  } else {
    populateModelDatalist(doc, datalist, []);
    modelsHint.textContent = t('wizard_env.in_progress_model_column');
    updateHeteroHint(selectedHost, null);
  }

  let modelInputRef = null;
  const runLoad = async (hostId, force = false) => {
    retryProbeBtn.disabled = true;
    modelsHint.textContent = t('wizard_env.in_progress_model_column');
    const res = await loadColdReviewHostModels(dlg, { repoId: curRepoId, hostId, force });
    if (res?.stale) return;
    if (normalizeReviewHostId(hostSelect.value) !== normalizeReviewHostId(hostId)) return;
    applyProbeDisplay(hostId, res);
    onModelsUpdated?.(hostId, res);
  };

  retryProbeBtn.addEventListener('click', () => {
    const targetHost = normalizeReviewHostId(hostSelect.value) || DEFAULT_REVIEW_HOST;
    void runLoad(targetHost, true);
  });

  hostSelect.addEventListener('change', () => {
    const nextHost = normalizeReviewHostId(hostSelect.value) || DEFAULT_REVIEW_HOST;
    dlg.coldReviewHostOverride = nextHost;
    dlg.coldReviewModelOverride = null;
    if (modelInputRef) modelInputRef.value = resolveReviewSlotEchoModel(reviewSlot, nextHost);
    const cachedNow = dlg.coldReviewModelsByHost?.[curRepoId]?.[nextHost];
    if (Array.isArray(cachedNow?.models) && !cachedNow?.degraded) {
      applyProbeDisplay(nextHost, cachedNow);
    } else {
      populateModelDatalist(doc, datalist, []);
      modelsHint.textContent = t('wizard_env.in_progress_model_column');
      retryProbeBtn.hidden = true;
      updateHeteroHint(nextHost, null);
      void runLoad(nextHost, false);
    }
  });

  const modelInput = mk('input', null, 'st-input');
  modelInput.type = 'text';
  modelInput.setAttribute('list', datalist.id);
  modelInput.setAttribute('data-testid', 'cold-review-model-input');
  modelInput.placeholder = t('dialogue.review_model_leave_blank_config');
  if (dlg.coldReviewModelOverride === undefined) dlg.coldReviewModelOverride = null;
  const defaultModel = resolveReviewSlotEchoModel(reviewSlot, selectedHost);
  modelInput.value = dlg.coldReviewModelOverride !== null
    ? String(dlg.coldReviewModelOverride)
    : defaultModel;
  modelInput.addEventListener('input', () => {
    dlg.coldReviewModelOverride = modelInput.value;
  });
  modelInputRef = modelInput;

  if (!Array.isArray(cached?.models)) {
    void runLoad(selectedHost, false);
  }

  return { hostSelect, modelInput, datalist, modelsHint: modelsHintRow, retryProbeBtn, heteroHint, selectedHost };
}
