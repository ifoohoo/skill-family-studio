// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 顶栏环境胶囊格式化与本机智能体引擎/隐私保护/托管项目设置弹窗（mountEnvironmentPopover）。
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222

import { t } from '../../i18n.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import { createDom } from './shared.mjs';

export function formatHostShortName(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return t('wizard_env.auto_engine');
  if (clean.includes('claude')) return 'Claude';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('deepseek') || clean === 'dsh') return t('wizard_env.deepseek_assistant');
  if (clean.includes('kimi')) return 'Kimi';
  if (clean.includes('antigravity') || clean === 'agy') return 'AGY';
  return hostId;
}

export function formatEnvPillLabel(envState, fallbackRepoName = t('wizard_env.unselected_project'), writable = true) {
  const proj = envState?.activeProjectName || fallbackRepoName || t('wizard_env.unselected_project');
  const hosts = Array.isArray(envState?.availableHosts) ? envState.availableHosts : [];
  const firstReady = hosts.find(h => h && (h.available || h.ready));
  const effectiveId = envState?.effectiveHostId
    || (envState?.preferredHostId && envState.preferredHostId !== 'auto' ? envState.preferredHostId : null)
    || firstReady?.hostId
    || firstReady?.id
    || 'auto';
  const hostName = formatHostShortName(effectiveId);
  const rwLabel = (envState?.writable ?? writable) !== false ? t('wizard_env.text') : t('wizard_env.readonly');
  return `${proj} | ${hostName} | ${rwLabel}`;
}

const KNOWN_HOST_CATALOG = Object.freeze([
  { id: 'antigravity', label: 'Antigravity CLI (agy)', get installHint() { return t('wizard_env.install_antigravity_cli_agy_complete_intranet_config_pre_env_script'); } },
  { id: 'claude-code', label: 'Claude Code CLI', get installHint() { return t('wizard_env.install_claude_code_cli_row_claude_login_complete'); } },
  { id: 'codex', label: 'Codex CLI', get installHint() { return t('wizard_env.install_codex_cli_row_codex_login_complete'); } },
  { id: 'kimi-code', label: 'Kimi Code CLI', get installHint() { return t('wizard_env.install_kimi_code_cli_complete_terminal'); } },
  { id: 'deepseek-harness', get label() { return t('wizard_env.deepseek_assistant_deepseek_harness'); }, get installHint() { return t('wizard_env.install_deepseek_harness_config_local_run'); } },
]);
function readPreferredReviewerHostId(envState) {
  if (envState?.preferredReviewerHostId) return String(envState.preferredReviewerHostId);
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('studio.preferredReviewerHostId') || 'auto';
    }
  } catch {}
  return 'auto';
}

function writePreferredReviewerHostId(val) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('studio.preferredReviewerHostId', String(val || 'auto'));
    }
  } catch {}
}

function normalizeEnvHostOptionId(raw) {
  const clean = String(raw || '').trim();
  if (!clean || clean === 'auto') return 'auto';
  if (clean === 'claude') return 'claude-code';
  if (clean === 'dsh') return 'deepseek-harness';
  if (clean === 'agy') return 'antigravity';
  return clean;
}

function mountSelectOptionsAndAssignValue(mk, selectEl, options, rawTargetValue, fallbackLabelFn) {
  const targetValue = String(rawTargetValue ?? '').trim() || 'auto';
  const mountedValues = new Set();
  for (const item of options) {
    const val = String(item?.value ?? '');
    if (mountedValues.has(val)) continue;
    mountedValues.add(val);
    const opt = mk('option', item?.label ?? val);
    opt.value = val;
    selectEl.append(opt);
  }
  if (targetValue && !mountedValues.has(targetValue)) {
    mountedValues.add(targetValue);
    const fbOpt = mk('option', typeof fallbackLabelFn === 'function' ? fallbackLabelFn(targetValue) : targetValue);
    fbOpt.value = targetValue;
    fbOpt.setAttribute('data-fallback-option', '1');
    selectEl.append(fbOpt);
  }
  for (const child of (selectEl.children || [])) {
    if (String(child?.value ?? '') === targetValue) child.selected = true;
  }
  selectEl.value = targetValue;
  return selectEl;
}

export function captureEnvPopoverDraft(host) {
  const out = { modelFoldOpen: false, modelDraft: null };
  if (!host || typeof host.querySelector !== 'function') return out;
  const fold = host.querySelector('[data-testid="env-popover-model-bindings-fold"]');
  out.modelFoldOpen = Boolean(fold && fold.open);
  const draft = {};
  let hasDraft = false;
  for (const tier of ['explore', 'exec', 'review']) {
    const hSel = host.querySelector(`[data-testid="env-model-host-${tier}"]`);
    const mInp = host.querySelector(`[data-testid="env-model-id-${tier}"]`);
    const hVal = hSel ? String(hSel.value ?? '') : '';
    const mVal = mInp ? String(mInp.value ?? '') : '';
    const hDirty = Boolean(hSel?.dataset?.userDirty === '1' || (hSel && typeof hSel.dataset?.initialValue === 'string' && hVal !== hSel.dataset.initialValue));
    const mDirty = Boolean(mInp?.dataset?.userDirty === '1' || (mInp && typeof mInp.dataset?.initialValue === 'string' && mVal !== mInp.dataset.initialValue));
    if (hDirty || mDirty) {
      hasDraft = true;
      draft[tier] = { hostId: hDirty ? hVal : null, modelId: mDirty ? mVal : null };
    }
  }
  if (hasDraft) out.modelDraft = draft;
  return out;
}

export function mountEnvironmentPopover(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    envState = null,
    appStatus = null,
    writable = true,
    securityTier = 'public',
    modelBindings = {},
    initialModelFoldOpen = null,
    initialModelDraft = null,
    onLoadHostModels = null,
    onSaveModelBindings = null,
    onClose = null,
    onSwitchEnv = null,
    onPatchEnv = null,
    onSwitchSecurityTier = null,
    onCreateBlankSkill = null,
    isReadOnlyConsumer = false,
    runtimeFreshness = null,
    onRequestRestart = null,
    onReplayOnboarding = null,
    onOpenSetupInstaller = null,
  } = opts;
  const applyEnvPatch = patch => (onPatchEnv || onSwitchEnv)?.(patch);
  const { mk, badge } = createDom(doc);
  host.replaceChildren();

  const header = mk('div', null, 'st-env-pop-head');
  header.append(
    mk('strong', t('wizard_env.agent_engine_privacy_protect_settings'), 'st-env-pop-title'),
    (() => {
      const closeBtn = mk('button', '✕', 'st-btn st-btn-xs st-env-pop-close-btn');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', t('wizard_env.close_engine_env_config_modal'));
      closeBtn.addEventListener('click', () => onClose?.());
      return closeBtn;
    })(),
  );
  host.append(header);
  const scrollHint = mk('div', t('wizard_env.all_settings_switch_immediate_active_none_save'), 'st-muted-xs');
  scrollHint.setAttribute('data-testid', 'env-popover-scroll-hint');
  host.append(scrollHint);

  const effectiveFreshness = runtimeFreshness || envState?.runtimeFreshness || null;
  if (!isReadOnlyConsumer && effectiveFreshness?.stale) {
    const staleSec = mk('div', null, 'st-env-section st-env-runtime-stale-section');
    staleSec.setAttribute('data-testid', 'env-popover-runtime-stale-section');
    staleSec.append(
      mk('div', t('wizard_env.runtime_stale_title', { changed_cnt: Number(effectiveFreshness.changedCount || 0) }), 'st-env-sec-title'),
      mk('div', t('wizard_env.runtime_stale_hint'), 'st-muted-xs'),
    );
    const restartBtn = mk('button', t('wizard_env.runtime_stale_restart'), 'st-btn st-btn-xs st-runtime-restart-btn');
    restartBtn.type = 'button';
    restartBtn.setAttribute('data-testid', 'env-popover-runtime-restart-btn');
    restartBtn.addEventListener('click', () => {
      if (typeof onRequestRestart === 'function') void onRequestRestart();
    });
    staleSec.append(restartBtn);
    host.append(staleSec);
  }

  const canMutateEnv = !isReadOnlyConsumer && (envState?.writable ?? writable) !== false && !Boolean(envState?.readonlyLocked);
  // 区块一：数据隐私保护档位
  const tierSec = mk('div', null, 'st-env-section st-env-tier-section');
  tierSec.append(mk('div', t('wizard_env.privacy_protect'), 'st-env-sec-title'));
  const tierList = mk('div', null, 'st-env-tier-grid');
  tierList.setAttribute('role', 'radiogroup');
  tierList.setAttribute('aria-label', t('wizard_env.privacy_protect'));
  const activeTier = securityTier === 'intranet' ? 'intranet' : 'public';
  for (const [tierKey, testId, tierLabel] of [
    ['intranet', 'env-popover-tier-intranet', t('wizard_env.intranet_model_data_stays_intranet')],
    ['public', 'env-popover-tier-public', t('wizard_env.public_model_auto_redact_original_doc_sheet_graph_sensitive_rule_check_none')],
  ]) {
    const selected = activeTier === tierKey;
    const tBtn = mk('button', null, `st-env-tier-btn${selected ? ' is-selected' : ''}`);
    tBtn.type = 'button';
    tBtn.disabled = !canMutateEnv;
    tBtn.setAttribute('role', 'radio');
    tBtn.setAttribute('aria-checked', String(selected));
    tBtn.setAttribute('data-testid', testId);
    tBtn.append(
      mk('span', tierLabel),
      ...(selected ? [badge(t('wizard_env.current_ui_3793'), 'emerald')] : []),
    );
    tBtn.addEventListener('click', () => {
      if (!canMutateEnv) return;
      void onSwitchSecurityTier?.(tierKey);
    });
    tierList.append(tBtn);
  }
  tierSec.append(tierList);
  host.append(tierSec);

  // 区块二：受支持 CLI 多智能体池配置（默认主执行者 + 默认独立审阅者 + 启动前置环境脚本）
  const engineSec = mk('div', null, 'st-env-section st-env-engine-section');
  engineSec.setAttribute('data-testid', 'env-popover-cli-pool-section');
  engineSec.append(
    mk('div', t('wizard_env.agent_engine_select_row'), 'st-env-sec-title'),
    mk('div', t('wizard_env.workbench_pass_agent_antigravity_claude_code_codex_kimi_code_deepseek_assistant_dialogue'), 'st-muted-xs'),
  );

  const detected = Array.isArray(envState?.preEntryReadiness?.cliHosts) && envState.preEntryReadiness.cliHosts.length > 0
    ? envState.preEntryReadiness.cliHosts
    : (Array.isArray(envState?.availableHosts) ? envState.availableHosts : []);
  const preferred = envState?.preferredHostId || 'auto';
  const preferredReviewer = readPreferredReviewerHostId(envState);
  const hostGrid = mk('div', null, 'st-env-host-grid');

  const hostOptionButtons = new Map();
  const setBtnSelected = (btn, selected) => {
    if (!btn) return;
    if (btn.classList?.toggle) {
      btn.classList.toggle('is-selected', Boolean(selected));
      return;
    }
    const parts = new Set(String(btn.className || '').split(/\s+/).filter(Boolean));
    if (selected) parts.add('is-selected'); else parts.delete('is-selected');
    btn.className = [...parts].join(' ');
  };
  const markHostSelected = selectedId => {
    for (const [id, btn] of hostOptionButtons.entries()) setBtnSelected(btn, id === selectedId);
  };
  const chooseEngine = optionId => {
    markHostSelected(optionId);
    void applyEnvPatch({ preferredHostId: optionId });
    onClose?.();
  };
  const autoSelected = preferred === 'auto';
  const effectiveHostId = envState?.effectiveHostId && envState.effectiveHostId !== 'auto' ? envState.effectiveHostId : '';
  const effectiveShort = effectiveHostId ? formatHostShortName(effectiveHostId) : '';
  const autoBtn = mk('button', null, `st-env-host-btn${autoSelected ? ' is-selected' : ''}`);
  autoBtn.type = 'button';
  autoBtn.disabled = !canMutateEnv;
  autoBtn.dataset.hostOption = 'auto';
  autoBtn.append(
    mk('span', effectiveShort ? t('wizard_env.auto_cli_effectiveshort', { effective_short: effectiveShort }) : t('wizard_env.auto_cli')),
    autoSelected ? badge(t('wizard_env.current_ui_3798'), 'emerald') : badge(t('wizard_env.recommended'), 'indigo'),
  );
  autoBtn.addEventListener('click', () => {
    if (!canMutateEnv) return;
    chooseEngine('auto');
  });
  hostOptionButtons.set('auto', autoBtn);
  hostGrid.append(autoBtn);

  const mergedHosts = [];
  const seen = new Set();
  for (const h of detected) {
    const rawId = h?.hostId || h?.id;
    if (!rawId) continue;
    const normId = rawId === 'claude'
      ? 'claude-code'
      : (rawId === 'dsh' ? 'deepseek-harness' : (rawId === 'agy' ? 'antigravity' : rawId));
    if (seen.has(normId)) continue;
    seen.add(normId);
    const known = KNOWN_HOST_CATALOG.find(k => k.id === normId);
    const label = known ? known.label : (h.label || h.name || formatHostShortName(normId));
    mergedHosts.push({ ...h, id: normId, rawId, label, installHint: known?.installHint || '' });
  }
  for (const k of KNOWN_HOST_CATALOG) {
    if (!seen.has(k.id)) mergedHosts.push({ id: k.id, rawId: k.id, label: k.label, installHint: k.installHint, ready: false, available: false, version: null });
  }

  const readyHosts = mergedHosts.filter(h => Boolean(h.available ?? h.ready));

  for (const h of mergedHosts) {
    const ready = Boolean(h.available ?? h.ready);
    const active = preferred === h.id || preferred === h.rawId;
    const hb = mk('button', null, `st-env-host-btn${active ? ' is-selected' : ''}`);
    hb.type = 'button';
    hb.dataset.hostOption = h.id;
    hb.disabled = !ready || !canMutateEnv;
    const ver = h.version ? ` v${String(h.version).replace(/^v/i, '')}` : '';
    const badgesWrap = mk('span', null, 'st-env-host-badges');
    badgesWrap.append(
      createStatusBadgeNode(doc, ready ? t('wizard_env.ready_ver', { ver: ver }) : t('wizard_env.install'), ready ? 'indigo' : 'zinc', { withDot: true }),
    );
    if (active) badgesWrap.append(badge(t('wizard_env.current_row'), 'emerald'));
    if (autoSelected && (effectiveHostId === h.id || effectiveHostId === h.rawId)) badgesWrap.append(badge(t('wizard_env.text_ui_3802'), 'emerald'));
    hb.append(
      mk('span', h.label || formatHostShortName(h.id)),
      badgesWrap,
    );
    hb.addEventListener('click', () => {
      if (!ready || !canMutateEnv) return;
      chooseEngine(h.id);
    });
    hostOptionButtons.set(h.id, hb);
    hostGrid.append(hb);
  }
  engineSec.append(hostGrid);
  if (autoSelected) engineSec.append(mk('div', t('wizard_env.auto_select_button_current_page_engine_pill_label_row'), 'st-muted-xs'));

  // 默认独立审阅者选择
  const reviewerWrap = mk('div', null, 'st-env-reviewer-row');
  reviewerWrap.setAttribute('data-testid', 'env-popover-reviewer-section');
  reviewerWrap.append(mk('div', t('wizard_env.default_independent_review_heterogeneous_review'), 'st-env-sec-title'));
  const reviewerSel = mk('select', null, 'st-select');
  reviewerSel.setAttribute('data-testid', 'env-popover-reviewer-select');
  reviewerSel.setAttribute('aria-label', t('wizard_env.select_default_independent_review_cli'));
  const normPreferredReviewer = normalizeEnvHostOptionId(preferredReviewer);
  mountSelectOptionsAndAssignValue(
    mk,
    reviewerSel,
    [
      { value: 'auto', label: t('wizard_env.auto_heterogeneous_cli_recommended') },
      ...readyHosts.map(h => ({ value: h.id, label: `${h.label}（${formatHostShortName(h.id)}）` })),
    ],
    normPreferredReviewer,
    id => formatHostShortName(id),
  );
  reviewerSel.disabled = (readyHosts.length === 0 && normPreferredReviewer === 'auto') || !canMutateEnv;
  reviewerSel.addEventListener('change', () => {
    if (!canMutateEnv) return;
    writePreferredReviewerHostId(reviewerSel.value);
    applyEnvPatch({ preferredReviewerHostId: reviewerSel.value });
  });
  reviewerWrap.append(reviewerSel);
  engineSec.append(reviewerWrap);

  // 分层模型路由配置（折叠展示以保持移动端弹窗紧凑：explore / exec / review）
  if (!isReadOnlyConsumer && typeof onSaveModelBindings === 'function') {
    const modelFold = mk('details', null, 'st-env-advanced-fold');
    modelFold.setAttribute('data-testid', 'env-popover-model-bindings-fold');
    if (initialModelFoldOpen === true) modelFold.open = true;
    modelFold.append(mk('summary', t('wizard_env.model_explore_row_independent_review')));
    const mbBody = mk('div', null, 'st-env-section');
    const curBindings = modelBindings && typeof modelBindings === 'object' ? modelBindings : {};
    const draft = {
      explore: { hostId: normalizeEnvHostOptionId(curBindings.explore?.hostId || preferred || 'auto'), modelId: String(curBindings.explore?.modelId || '').trim() },
      exec: { hostId: normalizeEnvHostOptionId(curBindings.exec?.hostId || preferred || 'auto'), modelId: String(curBindings.exec?.modelId || '').trim() },
      review: { hostId: normalizeEnvHostOptionId(curBindings.review?.hostId || preferredReviewer || 'auto'), modelId: String(curBindings.review?.modelId || '').trim() },
    };
    if (initialModelDraft && typeof initialModelDraft === 'object') {
      for (const tier of ['explore', 'exec', 'review']) {
        const saved = initialModelDraft[tier];
        if (!saved || typeof saved !== 'object') continue;
        if (typeof saved.hostId === 'string' && saved.hostId.trim()) draft[tier].hostId = normalizeEnvHostOptionId(saved.hostId);
        if (typeof saved.modelId === 'string') draft[tier].modelId = saved.modelId;
      }
    }
    const modelDatalistId = 'st-env-detected-models-list';
    const datalist = mk('datalist');
    datalist.id = modelDatalistId;
    const syncDatalistOptions = (detectedModels = []) => {
      const seenIds = new Set();
      datalist.replaceChildren();
      for (const m of detectedModels) {
        const id = String(m?.id || '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const opt = mk('option');
        opt.value = id;
        opt.label = m.label || id;
        datalist.append(opt);
      }
      for (const tier of ['explore', 'exec', 'review']) {
        const savedModel = String(draft[tier]?.modelId || '').trim();
        if (!savedModel || seenIds.has(savedModel)) continue;
        seenIds.add(savedModel);
        const fbOpt = mk('option');
        fbOpt.value = savedModel;
        fbOpt.label = savedModel;
        fbOpt.setAttribute('data-fallback-option', '1');
        datalist.append(fbOpt);
      }
    };
    syncDatalistOptions([]);
    mbBody.append(datalist);
    const loadModelsHint = mk('div', t('wizard_env.expand_auto_current_host_model_manual_model'), 'st-muted-xs');
    const populateModels = async (targetHostId, forceRefresh = false) => {
      if (typeof onLoadHostModels !== 'function') return;
      loadModelsHint.textContent = t('wizard_env.in_progress_model_column');
      const primaryHost = targetHostId || 'antigravity';
      const probeHost = async hostId => {
        try {
          const res = await onLoadHostModels(hostId, forceRefresh);
          return Array.isArray(res?.models) ? res.models : [];
        } catch {
          return [];
        }
      };
      try {
        const [primaryRes, agyRes] = await Promise.all([
          onLoadHostModels(primaryHost, forceRefresh).catch(() => null),
          primaryHost === 'antigravity'
            ? Promise.resolve(null)
            : probeHost('antigravity'),
        ]);
        const combined = [];
        const seen = new Set();
        const pushList = list => {
          for (const m of (Array.isArray(list) ? list : [])) {
            const id = String(m?.id || '').trim();
            if (!id || seen.has(id)) continue;
            seen.add(id);
            combined.push(m);
          }
        };
        pushList(primaryRes?.models);
        pushList(agyRes);
        syncDatalistOptions(combined);
        loadModelsHint.textContent = combined.length > 0
          ? t('wizard_env.list_length_count_model_item', { length: combined.length })
          : (primaryRes?.note || t('wizard_env.current_host_back_model_list_leave_blank_default_manual'));
      } catch {
        loadModelsHint.textContent = t('wizard_env.model_column_fail_degraded_manual');
      }
    };
    let modelsLoadedOnce = false;
    modelFold.addEventListener('toggle', () => {
      if (modelFold.open && !modelsLoadedOnce) {
        modelsLoadedOnce = true;
        void populateModels(preferred === 'auto' ? 'antigravity' : preferred, false);
      }
    });
    if (modelFold.open) {
      modelsLoadedOnce = true;
      void populateModels(preferred === 'auto' ? 'antigravity' : preferred, false);
    }
    const quotaWarn = mk('div', '', 'st-muted-xs');
    const effectiveHostForTier = tierKey => {
      const explicit = String(curBindings[tierKey]?.hostId || '').trim();
      if (explicit && explicit !== 'auto') return explicit;
      if (tierKey === 'review' && preferredReviewer && preferredReviewer !== 'auto') return preferredReviewer;
      return preferred && preferred !== 'auto' ? preferred : (readyHosts[0]?.id || 'auto');
    };
    const effectiveModelForTier = tierKey => {
      const explicit = String(draft[tierKey]?.modelId || '').trim();
      if (explicit) return explicit;
      const effHost = effectiveHostForTier(tierKey);
      return effHost && effHost !== 'auto' ? t('wizard_env.effective_default_host_hint', { host: formatHostShortName(effHost) }) : t('wizard_env.default_leave_blank_select_input_model');
    };
    const syncQuotaHint = () => { quotaWarn.textContent = /opus|xhigh|carbon-high/i.test(draft.exec.modelId || '') ? t('wizard_env.row_select_review_model_elapsed') : ''; };
    for (const [tierKey, tierLabel] of [
      ['explore', t('wizard_env.readonly_explore')],
      ['exec', t('wizard_env.doc_and_code_row')],
      ['review', t('wizard_env.independent_cold_read_review_heterogeneous_model')],
    ]) {
      const row = mk('div', null, 'st-env-reviewer-row');
      row.append(mk('div', tierLabel, 'st-muted-xs'));
      const inputsRow = mk('div', null, 'st-env-input-row');
      const hSel = mk('select', null, 'st-select');
      hSel.setAttribute('data-testid', `env-model-host-${tierKey}`);
      mountSelectOptionsAndAssignValue(
        mk,
        hSel,
        [
          { value: 'auto', label: t('wizard_env.auto') },
          ...readyHosts.map(h => ({ value: h.id, label: formatHostShortName(h.id) })),
        ],
        draft[tierKey].hostId,
        id => formatHostShortName(id),
      );
      if (hSel.dataset) hSel.dataset.initialValue = String(hSel.value ?? '');
      hSel.disabled = !canMutateEnv;
      hSel.addEventListener('change', () => {
        if (hSel.dataset) hSel.dataset.userDirty = '1';
        draft[tierKey].hostId = hSel.value;
      });
      const mInp = mk('input', null, 'st-input');
      mInp.type = 'text';
      mInp.setAttribute('list', modelDatalistId);
      mInp.setAttribute('data-testid', `env-model-id-${tierKey}`);
      mInp.placeholder = effectiveModelForTier(tierKey);
      mInp.value = draft[tierKey].modelId;
      if (mInp.dataset) mInp.dataset.initialValue = String(mInp.value ?? '');
      mInp.disabled = !canMutateEnv;
      mInp.addEventListener('input', () => {
        if (mInp.dataset) mInp.dataset.userDirty = '1';
        draft[tierKey].modelId = mInp.value.trim();
        syncQuotaHint();
      });
      inputsRow.append(hSel, mInp);
      row.append(inputsRow);
      mbBody.append(row);
    }
    syncQuotaHint();
    const actRow = mk('div', null, 'st-env-rw-row');
    const refreshModelsBtn = mk('button', t('wizard_env.refresh_model_column'), 'st-btn st-btn-xs');
    refreshModelsBtn.type = 'button';
    refreshModelsBtn.disabled = !canMutateEnv;
    refreshModelsBtn.addEventListener('click', () => {
      void populateModels(preferred === 'auto' ? 'antigravity' : preferred, true);
    });
    const saveMbBtn = mk('button', t('wizard_env.save'), 'st-btn st-btn-xs');
    saveMbBtn.type = 'button';
    saveMbBtn.setAttribute('data-testid', 'env-model-bindings-save-btn');
    saveMbBtn.disabled = !canMutateEnv;
    saveMbBtn.addEventListener('click', () => {
      void onSaveModelBindings({
        explore: { hostId: draft.explore.hostId, modelId: draft.explore.modelId || null },
        exec: { hostId: draft.exec.hostId, modelId: draft.exec.modelId || null },
        review: { hostId: draft.review.hostId, modelId: draft.review.modelId || null },
      });
    });
    actRow.append(refreshModelsBtn, saveMbBtn);
    mbBody.append(loadModelsHint, quotaWarn, actRow);
    modelFold.append(mbBody);
    engineSec.append(modelFold);
  }

  // 可选：企业内网 / 代理启动前置环境脚本（仅保存路径，绝不展示脚本原文或凭据）
  const initSec = mk('div', null, 'st-env-reviewer-row');
  initSec.setAttribute('data-testid', 'env-popover-cli-init-script-section');
  initSec.append(
    mk('div', t('wizard_env.start_pre_env_script_intranet_proxy'), 'st-env-sec-title'),
    mk('div', t('wizard_env.read_export_key_value_proxy_row_script_variable_expand_command_script'), 'st-muted-xs'),
  );
  const initRow = mk('div', null, 'st-env-input-row');
  const initInp = mk('input', null, 'st-input');
  initInp.type = 'text';
  initInp.setAttribute('data-testid', 'env-popover-cli-init-script-input');
  initInp.setAttribute('aria-label', t('wizard_env.cli_start_pre_env_script_path'));
  initInp.placeholder = t('wizard_env.etc_profile_d_proxy_sh_user_dir_script_path');
  initInp.value = String(envState?.cliEnvInitScript || '');
  const canEditInitScript = canMutateEnv;
  initInp.disabled = !canEditInitScript;
  const initSaveBtn = mk('button', t('wizard_env.save_ui_3824'), 'st-btn st-btn-primary st-btn-xs');
  initSaveBtn.type = 'button';
  initSaveBtn.setAttribute('data-testid', 'env-popover-cli-init-script-save');
  initSaveBtn.disabled = !canEditInitScript;
  const initClearBtn = mk('button', t('wizard_env.clear'), 'st-btn st-btn-xs');
  initClearBtn.type = 'button';
  initClearBtn.setAttribute('data-testid', 'env-popover-cli-init-script-clear');
  initClearBtn.disabled = !canEditInitScript || !String(envState?.cliEnvInitScript || '').trim();
  initSaveBtn.addEventListener('click', async () => {
    if (!canEditInitScript || initSaveBtn.disabled) return;
    initSaveBtn.disabled = true;
    initSaveBtn.classList.add('is-loading');
    initSaveBtn.textContent = t('wizard_env.detecting');
    initClearBtn.disabled = true;
    try {
      await applyEnvPatch({ cliEnvInitScript: String(initInp.value || '').trim() });
    } finally {
      if (initSaveBtn.isConnected) {
        initSaveBtn.classList.remove('is-loading');
        initSaveBtn.textContent = t('wizard_env.save_ui_3824');
        initSaveBtn.disabled = !canEditInitScript;
      }
      if (initClearBtn.isConnected) {
        initClearBtn.disabled = !canEditInitScript || !String(envState?.cliEnvInitScript || '').trim();
      }
    }
  });
  initClearBtn.addEventListener('click', async () => {
    if (!canEditInitScript || initClearBtn.disabled) return;
    initInp.value = '';
    initClearBtn.disabled = true;
    initClearBtn.textContent = t('wizard_env.clear_ui_3825');
    try {
      await applyEnvPatch({ cliEnvInitScript: '' });
    } finally {
      if (initClearBtn.isConnected) {
        initClearBtn.textContent = t('wizard_env.clear');
      }
    }
  });
  initRow.append(initInp, initSaveBtn, initClearBtn);
  initSec.append(initRow);

  const initStatus = envState?.cliEnvInitStatus || null;
  const initStatusWrap = mk('div', null, 'st-env-rw-row');
  initStatusWrap.setAttribute('data-testid', 'env-popover-cli-init-script-status');
  if (initStatus?.configured) {
    if (initStatus.ok && initStatus.proxyDetected) {
      const proxyKeys = (initStatus.appliedKeys || []).filter(k => /proxy/i.test(k));
      initStatusWrap.append(createStatusBadgeNode(
        doc,
        (proxyKeys.length ? t('wizard_env.init_script_proxy_detected', { keys: proxyKeys.slice(0, 3).join(', ') }) : t('wizard_env.init_script_proxy_empty')),
        'emerald',
        { withDot: true },
      ));
    } else if (initStatus.ok) {
      initStatusWrap.append(createStatusBadgeNode(doc, t('wizard_env.undetected_proxy_env_variable'), 'indigo', { withDot: true }));
    } else {
      const INIT_SCRIPT_ERR_LABELS = {
        INIT_SCRIPT_NOT_FOUND: t('wizard_env.script_file'),
        INIT_SCRIPT_TIMEOUT: t('wizard_env.script_read_timeout'),
        INIT_SCRIPT_UNSAFE_FILE: t('wizard_env.file'),
        INIT_SCRIPT_OWNER_MISMATCH: t('wizard_env.file_current_user'),
        INIT_SCRIPT_DYNAMIC_SYNTAX_REJECTED: t('wizard_env.variable_expand_command'),
        INIT_SCRIPT_TOO_LARGE: t('wizard_env.file_size_security_256_kb'),
        INVALID_INIT_SCRIPT_PATH: t('wizard_env.path'),
        INIT_SCRIPT_READ_FAILED: t('wizard_env.none_read_script_file'),
      };
      const errLabel = INIT_SCRIPT_ERR_LABELS[initStatus.error] || t('wizard_env.fail');
      initStatusWrap.append(createStatusBadgeNode(doc, t('wizard_env.pre_script_error_errlabel', { err_label: errLabel }), 'rose', { withDot: true }));
    }
  } else {
    initStatusWrap.append(mk('span', t('wizard_env.config_pre_script_current_terminal_env'), 'st-muted-xs'));
  }
  initSec.append(initStatusWrap);
  engineSec.append(initSec);

  if (readyHosts.length === 0) {
    const zeroGuide = mk('div', null, 'st-notice-banner is-warn st-env-cli-guide');
    zeroGuide.setAttribute('data-testid', 'env-popover-zero-cli-guide');
    zeroGuide.append(
      mk('strong', t('wizard_env.current_undetected_cli_agent')),
      mk('div', t('wizard_env.install_cli_complete_refresh_start_collab'), 'st-muted-xs'),
      ...KNOWN_HOST_CATALOG.map(k => mk('div', `${k.label}：${k.installHint}`, 'st-muted-xs')),
    );
    engineSec.append(zeroGuide);
  } else if (readyHosts.length === 1) {
    const singleWarn = mk(
      'div',
      t('wizard_env.current_1_count_cli_readyhosts_0_label_host_model_independent_review_install', { ready_hosts: readyHosts[0].label }),
      'st-notice-banner is-warn',
    );
    singleWarn.setAttribute('data-testid', 'env-popover-single-cli-warn');
    engineSec.append(singleWarn);
  }

  host.append(engineSec);

  const advFold = mk('details', null, 'st-env-advanced-fold');
  advFold.append(mk('summary', t('wizard_env.more_dir_switch_permission_settings')));

  const projSec = mk('div', null, 'st-env-section');
  projSec.append(mk('div', t('wizard_env.skill_project_user_dir_skillstudio_projects'), 'st-env-sec-title'));
  const managed = Array.isArray(envState?.managedProjects) ? envState.managedProjects : [];
  if (managed.length > 0) {
    const list = mk('div', null, 'st-env-proj-list');
    for (const mp of managed) {
      const mpPath = mp.path || mp.realPath || '';
      const isCur = mpPath && envState?.activeRoot && mpPath === envState.activeRoot;
      const btn = mk('button', null, `st-env-proj-item${isCur ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.disabled = !canMutateEnv;
      btn.dataset.managedProject = mp.slug || mp.name || mpPath;
      btn.append(
        mk('span', mp.title || mp.name || mp.slug),
        badge(isCur ? t('wizard_env.current_ui_3844') : t('wizard_env.switch'), isCur ? 'emerald' : 'zinc'),
      );
      btn.addEventListener('click', () => {
        if (!canMutateEnv) return;
        applyEnvPatch({ lastWorkspaceRoot: mpPath });
      });
      list.append(btn);
    }
    projSec.append(list);
  } else {
    projSec.append(mk('div', t('wizard_env.project_input_name_create_skill'), 'st-muted-xs'));
  }

  const createRow = mk('div', null, 'st-env-input-row');
  const newNameInp = mk('input', null, 'st-input');
  newNameInp.id = 'st-env-new-skill-name';
  newNameInp.type = 'text';
  newNameInp.disabled = !canMutateEnv;
  newNameInp.placeholder = t('wizard_env.input_skill_name_assistant');
  const effWritable = canMutateEnv;
  const locked = Boolean(envState?.readonlyLocked) || Boolean(isReadOnlyConsumer);
  const createBtn = mk('button', t('wizard_env.create_skill'), 'st-btn st-btn-primary st-btn-xs');
  createBtn.type = 'button';
  createBtn.id = 'st-env-create-skill-btn';
  createBtn.disabled = !effWritable;
  createBtn.addEventListener('click', () => {
    if (!effWritable) return;
    const nm = String(newNameInp.value || '').trim();
    if (!nm) return;
    onCreateBlankSkill?.(nm);
  });
  createRow.append(newNameInp, createBtn);
  projSec.append(createRow);
  advFold.append(projSec);

  const dirSec = mk('div', null, 'st-env-section');
  dirSec.append(mk('div', t('wizard_env.local_engineering_dir_hot_switch'), 'st-env-sec-title'));
  const dirRow = mk('div', null, 'st-env-input-row');
  const dirInp = mk('input', null, 'st-input');
  dirInp.id = 'st-env-custom-root';
  dirInp.type = 'text';
  dirInp.value = envState?.activeRoot || '';
  dirInp.placeholder = t('wizard_env.input_local_engineering_dir_path');
  dirInp.disabled = !canMutateEnv;
  const dirBtn = mk('button', t('wizard_env.hot_switch_dir'), 'st-btn st-btn-xs');
  dirBtn.type = 'button';
  dirBtn.id = 'st-env-apply-root-btn';
  dirBtn.disabled = !canMutateEnv;
  dirBtn.addEventListener('click', () => {
    if (!canMutateEnv) return;
    const p = String(dirInp.value || '').trim();
    if (!p) return;
    applyEnvPatch({ lastWorkspaceRoot: p });
  });
  dirRow.append(dirInp, dirBtn);
  dirSec.append(dirRow);
  advFold.append(dirSec);

  const footSec = mk('div', null, 'st-env-section');
  const rwRow = mk('div', null, 'st-env-rw-row');
  const rwBtn = mk(
    'button',
    effWritable ? t('wizard_env.current_switch_readonly') : t('wizard_env.current_readonly_switch'),
    `st-btn st-btn-xs ${effWritable ? 'st-btn-emerald' : 'st-btn-amber'}`,
  );
  rwBtn.type = 'button';
  rwBtn.id = 'st-env-rw-toggle-btn';
  rwBtn.disabled = locked;
  if (locked) rwBtn.title = isReadOnlyConsumer ? t('wizard_env.colleague_readonly_run_forbid_switch') : t('wizard_env.current_cli_readonly_lock_readonly');
  rwBtn.addEventListener('click', () => {
    if (locked) return;
    applyEnvPatch({ writable: !effWritable });
  });
  rwRow.append(rwBtn);
  footSec.append(rwRow);

  const appInfo = appStatus || envState?.appInstallStatus || null;
  const appCard = mk('div', null, 'st-env-app-box');
  if (appInfo?.installed) {
    appCard.append(
      mk('div', t('wizard_env.apply_install_appinfo_windowbackend_appinfo_platform_native', { window_backend: appInfo.windowBackend || appInfo.platform || 'native' }), 'st-env-sec-title'),
      mk('div', appInfo.appEntryPath || '', 'st-muted-xs'),
    );
  } else {
    appCard.append(
      mk('div', t('wizard_env.not_yet_install_apply'), 'st-env-sec-title'),
      mk('div', t('wizard_env.agent_install_skill_family_studio_apply_run_command'), 'st-muted-xs'),
    );
    const cmdRow = mk('div', null, 'st-env-input-row');
    const cmdCode = mk('code', 'npx skill-family-studio install-app', 'st-inline-code');
    const copyCmdBtn = mk('button', t('wizard_env.copy'), 'st-btn st-btn-xs');
    copyCmdBtn.type = 'button';
    copyCmdBtn.addEventListener('click', () => onCopyText?.('npx skill-family-studio install-app', copyCmdBtn));
    cmdRow.append(cmdCode, copyCmdBtn);
    appCard.append(cmdRow);
  }
  footSec.append(appCard);
  advFold.append(footSec);
  host.append(advFold);

  // 两步工作流扩展摘要与新手引导重播入口（同事只读视角严格隐藏）
  const closure = envState?.preEntryReadiness?.pluginClosure || null;
  if (closure || (!isReadOnlyConsumer && typeof onReplayOnboarding === 'function')) {
    const pluginSec = mk('div', null, 'st-env-section');
    pluginSec.setAttribute('data-testid', 'env-popover-plugin-closure');
    if (closure) {
      const plugHead = mk('div', null, 'st-env-rw-row');
      const isOptionalMiss = closure.status === 'missing_required' || closure.status === 'missing_recommended';
      const missTotal = (closure.plugins || []).filter(p => !p.ok).length + (closure.companionClis || []).filter(c => !c.available).length;
      const plugTone = closure.status === 'no_host' ? 'amber' : 'emerald';
      const plugLabel = closure.status === 'no_host'
        ? t('wizard_env.plugin_install_agent')
        : (isOptionalMiss
            ? t('wizard_env.plugin_misstotal_1_item_recommended_plugin_install_missing', { miss_total: missTotal || 1 })
            : t('wizard_env.plugin_all_ready'));
      plugHead.append(createStatusBadgeNode(doc, plugLabel, plugTone, { withDot: true }));
      if (effWritable && (closure.status === 'no_host' || isOptionalMiss) && typeof onOpenSetupInstaller === 'function') {
        const goInstBtn = mk('button', closure.status === 'no_host' ? t('wizard_env.go_install') : t('wizard_env.plugin'), 'st-btn st-btn-xs');
        goInstBtn.type = 'button';
        goInstBtn.setAttribute('data-testid', 'env-popover-open-installer-btn');
        goInstBtn.addEventListener('click', () => onOpenSetupInstaller());
        plugHead.append(goInstBtn);
      }
      pluginSec.append(plugHead);
    }
    if (!isReadOnlyConsumer && typeof onReplayOnboarding === 'function') {
      const replayRow = mk('div', null, 'st-env-rw-row');
      const replayBtn = mk('button', t('wizard_env.onboarding'), 'st-btn st-btn-xs');
      replayBtn.type = 'button';
      replayBtn.setAttribute('data-testid', 'onboarding-replay-btn');
      replayBtn.addEventListener('click', () => {
        onClose?.();
        onReplayOnboarding();
      });
      replayRow.append(replayBtn);
      pluginSec.append(replayRow);
    }
    host.append(pluginSec);
  }
}
