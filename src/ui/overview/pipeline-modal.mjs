// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 自定义增减流水线环节弹窗（四维底线硬锁保护）

import { t } from '../../i18n.mjs';
import {
  DEFAULT_PIPELINE_NODES,
  NON_REMOVABLE_PIPELINE_NODES,
  callV1ApiWithFallback,
  validatePipelineAssembly,
} from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './shared.mjs';

function buildPipelineNodesForToggle(pipelineNodeToggles = {}) {
  return DEFAULT_PIPELINE_NODES.map(n => ({
    ...n,
    enabled: pipelineNodeToggles[n.id] !== undefined ? Boolean(pipelineNodeToggles[n.id]) : n.enabled,
  }));
}

export function renderCustomizePipelineModal(doc, navState, extra, opts) {
  if (!extra.customizeModalOpen) return null;
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const nodes = buildPipelineNodesForToggle(navState.pipelineNodeToggles);
  const check = validatePipelineAssembly(nodes);

  const backdrop = mk('div', null, 'st-modal-backdrop');
  backdrop.addEventListener('click', ev => {
    if (ev.target === backdrop) {
      extra.customizeModalOpen = false;
      opts.onStateChange?.();
    }
  });
  const modal = mk('div', null, 'st-card st-v1-modal-card');
  modal.append(
    mk('h3', t('orchestration.custom_lock_protect'), 'st-focus-h3'),
    mk('p', t('orchestration.optional_plugin_sheet_select_boundary_confirm_human_blindwalk_redact_export_items_coverage'), 'st-muted-xs'),
  );

  const listWrap = mk('div', null, 'st-sheet-list');
  for (const node of nodes) {
    const isBottomLine = node.removable === false || NON_REMOVABLE_PIPELINE_NODES.includes(node.id);
    const row = mk('label', null, 'st-sheet-row');
    const left = mk('span', null, 'st-focus-title-row');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.checked = node.enabled;
    cb.dataset.pipelineNodeId = node.id;
    cb.addEventListener('change', () => {
      if (!navState.pipelineNodeToggles) navState.pipelineNodeToggles = {};
      navState.pipelineNodeToggles[node.id] = Boolean(cb.checked);
      opts.onStateChange?.();
    });
    left.append(cb, mk('span', node.name));
    row.append(left, badge(isBottomLine ? t('orchestration.text_ui_4645') : t('orchestration.optional_plugin'), isBottomLine ? 'indigo' : 'zinc'));
    listWrap.append(row);
  }
  modal.append(listWrap);

  const guardBanner = mk(
    'div',
    check.valid ? '' : check.message,
    `st-notice-banner is-danger${check.valid ? ' st-is-hidden' : ''}`,
  );
  guardBanner.setAttribute('data-testid', 'pipeline-4d-lock-guard');
  if (check.valid) guardBanner.hidden = true;
  modal.append(guardBanner);

  const actions = mk('div', null, 'st-modal-actions');
  const closeBtn = mk('button', t('common.action.close'), 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => {
    extra.customizeModalOpen = false;
    opts.onStateChange?.();
  });
  const saveBtn = testBtn(t('orchestration.save_config'), null, 'st-btn st-btn-primary', async () => {
    if (!check.valid) return;
    await callV1ApiWithFallback(
      fetchFn,
      '/api/studio/ui-state',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          pipelineNodeToggles: navState.pipelineNodeToggles,
          csrfToken: opts.csrfToken || null,
        }),
      },
      () => ({ ok: true }),
    );
    extra.customizeModalOpen = false;
    await opts.onFlushSave?.();
    opts.onToast?.(t('orchestration.saved_pipeline_config'), { tone: 'emerald' });
    opts.onStateChange?.();
  }, !check.valid);
  actions.append(closeBtn, saveBtn);
  modal.append(actions);
  backdrop.append(modal);
  return backdrop;
}
