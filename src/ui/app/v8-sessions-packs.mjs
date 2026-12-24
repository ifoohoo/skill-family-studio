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
// 按需功能扩展组件（UI Packs）状态拉取、安装/停用/卸载与抽屉渲染

import { t, resolveServerMessage } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  callV1ApiWithFallback,
  isPlainLanguageMode,
} from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import { ensureV8State } from './v8-sessions-state.mjs';

export async function fetchUiPacksState() {
  const v8 = ensureV8State();
  const res = await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs',
    { method: 'GET' },
    () => ({ ok: true, packs: Object.values(v8.uiPacks) }),
  ).catch(() => null);
  const packsList = res?.data?.packs;
  if (Array.isArray(packsList)) {
    for (const p of packsList) {
      if (p?.packId) v8.uiPacks[p.packId] = { ...(v8.uiPacks[p.packId] || {}), ...p };
    }
  }
  return v8.uiPacks;
}

export async function handleInstallOrEnablePack(packId) {
  const v8 = ensureV8State();
  v8.uiPackError = '';
  const target = v8.uiPacks[packId];
  const res = await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs/install',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({
        packId,
        version: target?.version || '1.0.0',
        mode: 'online',
        enableAfterInstall: true,
        csrfToken: state.csrfToken || null,
      }),
    },
    () => ({ ok: true, packId, installed: true, enabled: true }),
  );
  if (v8.uiPacks[packId]) {
    v8.uiPacks[packId].installed = res.data?.installed !== false;
    v8.uiPacks[packId].enabled = res.data?.enabled !== false;
  }
  const cleanDlgRenderers = ensureCleanShellState(state).dialogue?.turnRenderers;
  const allRenderers = [
    ...v8.turnRenderers.values(),
    ...(cleanDlgRenderers ? cleanDlgRenderers.values() : []),
  ];
  for (const r of allRenderers) {
    r.setUiPacks(v8.uiPacks);
    await r.rehydratePack(packId);
  }
  showStudioToast(t('dialogue.enable_extension_component_v8_uipacks_packid_displayname_packid', { ui_packs: v8.uiPacks[packId]?.displayName || packId }), { tone: 'emerald' });
  if (appActions.isCleanShellActive() && state.cleanTab === 'dialogue' && cleanDlgRenderers?.size > 0) {
    renderUiPacksDrawer();
    appActions.renderCleanRightProgressRail();
  } else {
    appActions.renderTriView();
  }
}

async function handleRemoveOrDisablePack(packId, mode = 'disable') {
  const v8 = ensureV8State();
  v8.uiPackError = '';
  await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs/remove',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({ packId, mode, csrfToken: state.csrfToken || null }),
    },
    () => ({ ok: true, packId, mode }),
  );
  if (v8.uiPacks[packId]) {
    v8.uiPacks[packId].enabled = false;
    if (mode === 'uninstall') v8.uiPacks[packId].installed = false;
  }
  const cleanDlgRenderers = ensureCleanShellState(state).dialogue?.turnRenderers;
  const allRenderers = [
    ...v8.turnRenderers.values(),
    ...(cleanDlgRenderers ? cleanDlgRenderers.values() : []),
  ];
  for (const r of allRenderers) {
    r.setUiPacks(v8.uiPacks);
    r.downgradePack(packId);
  }
  showStudioToast(mode === 'uninstall' ? t('dialogue.uninstall_extension_component_packid', { pack_id: packId }) : t('dialogue.deprecated_extension_component_packid_retained_local_verify_dir', { pack_id: packId }), { tone: 'zinc' });
  if (appActions.isCleanShellActive() && state.cleanTab === 'dialogue' && cleanDlgRenderers?.size > 0) {
    renderUiPacksDrawer();
    appActions.renderCleanRightProgressRail();
  } else {
    appActions.renderTriView();
  }
}

export function renderUiPacksDrawer() {
  const backdrop = document.getElementById('uiPacksDrawerBackdrop');
  const v8 = ensureV8State();
  const nav = state.navState;
  if (!backdrop) return;
  backdrop.hidden = !v8.uiPacksDrawerOpen;
  backdrop.classList.toggle('hidden', !v8.uiPacksDrawerOpen);
  if (!v8.uiPacksDrawerOpen) return;
  if (!v8.uiPackVerifyResults) v8.uiPackVerifyResults = {};

  backdrop.replaceChildren();
  const sheet = el('aside', null, 'drawer-sheet');
  const head = el('div', null, 'st-focus-card-head');
  head.append(
    el('strong', t('dialogue.extension_component_license')),
    (() => {
      const cls = el('button', t('dialogue.close_ui_0093'), 'pill-btn');
      cls.type = 'button';
      cls.addEventListener('click', () => {
        v8.uiPacksDrawerOpen = false;
        if (appActions.isCleanShellActive()) {
          renderUiPacksDrawer();
          appActions.renderCleanRightProgressRail();
        } else {
          appActions.renderTriView();
        }
      });
      return cls;
    })(),
  );
  sheet.append(head);
  sheet.append(el(
    'div',
    t('dialogue.all_plugin_local_implementation_none_cdn_download_install_disk_byte_verify_fingerprint'),
    'st-muted-xs',
  ));

  if (v8.uiPackError) {
    const errBar = el('div', v8.uiPackError, 'list-row badge-red');
    errBar.setAttribute('data-testid', 'ui-pack-license-error-banner');
    sheet.append(errBar);
  }

  for (const p of Object.values(v8.uiPacks)) {
    const co = el('div', null, 'bezel-outer');
    const ci = el('div', null, 'bezel-inner');
    ci.setAttribute('data-testid', `ui-pack-card-${p.packId}`);

    const rTop = el('div', null, 'st-focus-card-head');
    rTop.append(
      el('strong', p.displayName),
      el('span', p.installed && p.enabled ? t('dialogue.install_enable') : (p.installed ? t('dialogue.install_deprecated') : t('dialogue.install_ui_1371')), `badge ${p.installed && p.enabled ? 'badge-green' : 'badge-neutral'}`),
    );
    const packMeta = el('details', null, 'st-muted-xs');
    packMeta.append(
      el('summary', t('dialogue.version_license')),
      el('div', t('dialogue.pack_meta_line', { pack_id: p.packId, version: p.version || t('dialogue.pack_version_unlabeled'), licenses: (p.spdxLicenses || []).join(' / '), components: p.sbomSummary || '' })),
    );
    ci.append(rTop, el('div', p.description || t('dialogue.local_extension_component'), 'st-muted-xs'), packMeta);

    const acts = el('div', null, 'st-focus-title-row');
    acts.style.marginTop = '8px';
    const actBtn = el('button', p.installed && p.enabled ? t('dialogue.text_ui_1375') : t('dialogue.install_enable_ui_1376'), 'pill-btn');
    actBtn.type = 'button';
    actBtn.setAttribute('data-testid', `ui-pack-action-btn-${p.packId}`);
    actBtn.addEventListener('click', () => {
      if (p.installed && p.enabled) void handleRemoveOrDisablePack(p.packId, 'disable');
      else void handleInstallOrEnablePack(p.packId);
    });
    acts.append(actBtn);

    if (p.installed) {
      const verifyBtn = el('button', t('dialogue.verify_signature'), 'pill-btn');
      verifyBtn.type = 'button';
      verifyBtn.setAttribute('data-testid', `ui-pack-verify-btn-${p.packId}`);
      verifyBtn.addEventListener('click', async () => {
        verifyBtn.disabled = true;
        try {
          const res = await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/ui-packs/verify',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                packId: p.packId,
                version: p.version || null,
                csrfToken: state.csrfToken || null,
              }),
            },
            () => ({ ok: true, valid: true, packDigestSha256: p.packDigestSha256 || null }),
          );
          const vData = res?.data || res;
          v8.uiPackVerifyResults[p.packId] = vData;
          v8.uiPackDetailsOpen[p.packId] = true;
          showStudioToast(
            vData?.valid ? t('dialogue.plugin_p_displayname_verify_pass', { display_name: p.displayName }) : t('dialogue.plugin_p_displayname_signature_verify_error', { display_name: p.displayName }),
            { tone: vData?.valid ? 'emerald' : 'warn' },
          );
          renderUiPacksDrawer();
        } catch (err) {
          showStudioToast(t('dialogue.verify_plugin_fail_err_message', { message: resolveServerMessage(err, 'dialogue.pack_verify_no_message') }), { tone: 'warn' });
        } finally {
          verifyBtn.disabled = false;
        }
      });
      acts.append(verifyBtn);

      const uninstBtn = el('button', t('dialogue.uninstall'), 'pill-btn');
      uninstBtn.type = 'button';
      uninstBtn.addEventListener('click', () => { void handleRemoveOrDisablePack(p.packId, 'uninstall'); });
      acts.append(uninstBtn);
    }

    const detBtn = el('button', t('dialogue.verify_list_details'), 'pill-btn');
    detBtn.type = 'button';
    detBtn.setAttribute('data-testid', `ui-pack-details-toggle-${p.packId}`);
    detBtn.addEventListener('click', () => {
      v8.uiPackDetailsOpen[p.packId] = !v8.uiPackDetailsOpen[p.packId];
      renderUiPacksDrawer();
    });
    acts.append(detBtn);
    ci.append(acts);

    if (v8.uiPackDetailsOpen[p.packId]) {
      const vr = v8.uiPackVerifyResults[p.packId];
      const sizeStr = Number(p.diskBytes) > 0
        ? `${Number(p.diskBytes)} B (${(Number(p.diskBytes) / 1024).toFixed(1)} KB)`
        : t('dialogue.install_ui_1383');
      const verifyLine = vr
        ? ` | ${vr.valid ? t('dialogue.pack_verify_line_valid') : t('dialogue.pack_verify_line_invalid', { reason: vr.reason || t('dialogue.pack_verify_status_mismatch') })}`
        : '';
      ci.append(el('div', t('dialogue.pack_fingerprint_meta', { fingerprint: p.packDigestSha256 || t('dialogue.pack_fingerprint_generated_after_install'), size: sizeStr, verify: verifyLine }), 'st-muted-xs'));
    }
    co.append(ci);
    sheet.append(co);
  }
  const diagRow = el('div', null, 'ui-pack-diagnostic-row');
  diagRow.setAttribute('data-testid', 'ui-pack-diagnostic-row');
  diagRow.append(el('span', t('dialogue.ui_pack_diagnostic_row_hint'), 'st-muted-xs'));
  const testGplBtn = el('button', isPlainLanguageMode(nav) ? t('dialogue.extension_component_intercept_check') : t('dialogue.import_gpl_mermaid_12_x_test'), 'pill-btn ui-pack-diagnostic-btn');
  testGplBtn.type = 'button';
  testGplBtn.setAttribute('data-testid', 'ui-pack-test-gpl-btn');
  testGplBtn.addEventListener('click', async () => {
    try {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/ui-packs/install',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            packId: 'mermaid-gpl-probe',
            spdxLicenses: ['GPL-3.0'],
            sbom: { components: [{ name: 'mermaid', version: '12.0.0', license: 'EPL-2.0' }] },
            csrfToken: state.csrfToken || null,
          }),
        },
        () => {
          const e = new Error(t('dialogue.ui_pack_license_forbidden_license_gpl_3_0_epl_2_0_mermaid'));
          e.statusCode = 422;
          e.code = 'UI_PACK_LICENSE_FORBIDDEN';
          throw e;
        },
      );
    } catch (err) {
      v8.uiPackError = `422 ${err.code || 'UI_PACK_LICENSE_FORBIDDEN'}: ${err.message}`;
      renderUiPacksDrawer();
    }
  });
  diagRow.append(testGplBtn);
  sheet.append(diagRow);
  backdrop.append(sheet);
}
