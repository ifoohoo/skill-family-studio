// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// 冷读审阅宿主与模型候选：宿主归一化、目录缓存探测与内联下拉控件。

import { t, getLocale } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { formatStudioHostLabel } from './state-and-tree.mjs';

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
} = {}) {
  const host = normalizeReviewHostId(hostId) || DEFAULT_REVIEW_HOST;
  const rid = String(repoId || 'default');
  dlg.coldReviewModelsByHost = dlg.coldReviewModelsByHost || {};
  const repoCache = dlg.coldReviewModelsByHost[rid] = dlg.coldReviewModelsByHost[rid] || {};
  if (!force && Array.isArray(repoCache[host]?.models)) return repoCache[host];
  const fetcher = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetcher) {
    const empty = { models: [], warning: '', source: 'unavailable' };
    repoCache[host] = empty;
    return empty;
  }
  try {
    const res = await fetcher(`/api/studio/env/models?hostId=${encodeURIComponent(host)}${force ? '&refresh=1' : ''}`, {
      headers: { 'X-Studio-Locale': getLocale() },
    });
    const payload = res && typeof res.json === 'function' ? await res.json() : null;
    const models = Array.isArray(payload?.models)
      ? payload.models.filter(m => m && typeof m === 'object' && String(m.id || '').trim() !== '')
      : [];
    const entry = {
      models,
      warning: payload?.warning || '',
      source: payload?.source || '',
    };
    repoCache[host] = entry;
    return entry;
  } catch {
    const entry = { models: [], warning: '', source: 'error' };
    repoCache[host] = entry;
    return entry;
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
  const modelsHint = mk('div', '', 'st-muted-xs');
  modelsHint.setAttribute('data-testid', 'cold-review-models-hint');
  const cached = dlg.coldReviewModelsByHost?.[curRepoId]?.[selectedHost];
  populateModelDatalist(doc, datalist, cached?.models || []);
  modelsHint.textContent = Array.isArray(cached?.models)
    ? (cached.models.length > 0
      ? t('wizard_env.list_length_count_model_item', { length: cached.models.length })
      : (cached.warning || t('wizard_env.current_host_back_model_list_leave_blank_default_manual')))
    : '';

  let modelInputRef = null;
  const runLoad = async (hostId, force = false) => {
    const res = await loadColdReviewHostModels(dlg, { repoId: curRepoId, hostId, force });
    if (normalizeReviewHostId(hostSelect.value) !== normalizeReviewHostId(hostId)) return;
    const count = populateModelDatalist(doc, datalist, res.models);
    modelsHint.textContent = count > 0
      ? t('wizard_env.list_length_count_model_item', { length: count })
      : (res.warning || t('wizard_env.current_host_back_model_list_leave_blank_default_manual'));
    onModelsUpdated?.(hostId, res);
  };

  hostSelect.addEventListener('change', () => {
    const nextHost = normalizeReviewHostId(hostSelect.value) || DEFAULT_REVIEW_HOST;
    dlg.coldReviewHostOverride = nextHost;
    dlg.coldReviewModelOverride = '';
    if (modelInputRef) modelInputRef.value = '';
    const cachedNow = dlg.coldReviewModelsByHost?.[curRepoId]?.[nextHost];
    if (Array.isArray(cachedNow?.models)) {
      const count = populateModelDatalist(doc, datalist, cachedNow.models);
      modelsHint.textContent = count > 0
        ? t('wizard_env.list_length_count_model_item', { length: count })
        : (cachedNow.warning || t('wizard_env.current_host_back_model_list_leave_blank_default_manual'));
    } else {
      populateModelDatalist(doc, datalist, []);
      modelsHint.textContent = t('wizard_env.in_progress_model_column');
      void runLoad(nextHost, false);
    }
  });

  const modelInput = mk('input', null, 'st-input');
  modelInput.type = 'text';
  modelInput.setAttribute('list', datalist.id);
  modelInput.setAttribute('data-testid', 'cold-review-model-input');
  modelInput.placeholder = t('dialogue.review_model_leave_blank_config');
  const slotHost = normalizeReviewHostId(reviewSlot?.hostId);
  const defaultModel = (!dlg.coldReviewModelOverride && selectedHost === (slotHost || DEFAULT_REVIEW_HOST))
    ? (reviewSlot?.modelId || '')
    : '';
  modelInput.value = dlg.coldReviewModelOverride !== undefined && dlg.coldReviewModelOverride !== null
    ? String(dlg.coldReviewModelOverride)
    : defaultModel;
  modelInput.addEventListener('input', () => {
    dlg.coldReviewModelOverride = modelInput.value;
  });
  modelInputRef = modelInput;

  if (!Array.isArray(cached?.models)) {
    void runLoad(selectedHost, false);
  }

  return { hostSelect, modelInput, datalist, modelsHint, selectedHost };
}
