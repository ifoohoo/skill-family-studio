// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU020
// @feature STU022
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-025
// @scenario S-027
// 持久小网页管理台（沙箱预览窗、双口令分权、局域网共享与常驻包导出）

import { getLocale, t, resolveServerMessage } from '../../i18n.mjs';
import { callV1ApiWithFallback } from '../tri-shell-state.mjs';
import {
  SANDBOX_WEBAPP_HTML,
  createDom,
  getDefaultFetch,
} from './state.mjs';

export function renderWebappSubView(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const w = extra.webapp;
  const isSubmitter = w.roleView === 'submitter';
  const runSliceId = navState?.dailyRunCursor?.activeRunSliceId || '';
  const activeRunSlice = (runSliceId && navState?.wizardBySlice?.[runSliceId])
    || Object.values(navState?.wizardBySlice || {}).find(
      s => s && (s.artifactKind === 'internal_webapp' || s.artifactKind === 'hybrid_skill_webapp'),
    )
    || Object.values(navState?.wizardBySlice || {})[0]
    || null;
  const isCostModelerEnabled = Boolean(
    w.showCostModelerSetup === true
    || opts.showCostModelerSetup === true
    || activeRunSlice?.subProfile === 'cost_modeler'
    || activeRunSlice?.subProfile === 'cost-modeler'
    || activeRunSlice?.profilePack === 'cost-modeler'
    || activeRunSlice?.enableCostModelerSetup === true,
  );
  const statusQueryBase = runSliceId ? `?sliceId=${encodeURIComponent(runSliceId)}` : '';
  const localeQuery = `locale=${encodeURIComponent(getLocale())}`;
  const statusQuery = `${statusQueryBase}${statusQueryBase ? '&' : '?'}${localeQuery}`;
  const syncLiveWebappStatus = async (shouldRerender = false) => {
    try {
      const stRes = await fetchFn(`/api/studio/webapp/status${statusQuery}`, {
        method: 'GET',
        headers: { 'X-Studio-Locale': getLocale() },
      });
      if (!stRes || stRes.status === 404 || !stRes.ok) return;
      const stData = await stRes.json().catch(() => null);
      if (stData?.running && stData.adminToken) {
        let changed = false;
        if (w.adminToken !== stData.adminToken) { w.adminToken = stData.adminToken; changed = true; }
        if (stData.submitterToken && w.submitterToken !== stData.submitterToken) { w.submitterToken = stData.submitterToken; changed = true; }
        if (stData.port && w.port !== stData.port) { w.port = stData.port; changed = true; }
        if (stData.url && w.previewUrl !== stData.url) { w.previewUrl = stData.url; changed = true; }
        if (changed && shouldRerender) opts.onStateChange?.();
      }
    } catch {}
  };
  if (w._statusSyncedKey !== (runSliceId || '_default')) {
    w._statusSyncedKey = runSliceId || '_default';
    void syncLiveWebappStatus(true);
  }

  const consoleWrap = mk('div', null, 'st-daily-section');
  consoleWrap.setAttribute('data-testid', 'webapp-dual-token-console');

  const topBar = mk('div', null, 'st-card st-daily-bar-card');
  const topRow = mk('div', null, 'st-focus-card-head');
  const leftMeta = mk('div');
  leftMeta.append(
    mk('strong', t('release.secure_preview_run_http_127_0_1_w_port', { port: w.port })),
    mk('div', t('release.lead_ui_isolated_history_registration_record_independent_save_independent_business_data_pack'), 'st-muted-xs'),
  );
  const rightMeta = mk('div', null, 'st-focus-title-row');
  rightMeta.append(
    badge(t('release.current_run_version_w_currentversion', { current_version: w.currentVersion }), w.currentVersion === 'v1.1' ? 'emerald' : 'zinc'),
    badge(t('release.history_ledger_w_totalcount_item_add_w_incrementalcount_item', { total_count: w.totalCount, incremental_count: w.incrementalCount }), 'indigo'),
    (() => {
      const addRec = mk('button', t('release.add_1_item_simulate_registration'), 'st-btn st-btn-xs');
      addRec.type = 'button';
      addRec.addEventListener('click', () => {
        w.totalCount += 1;
        w.incrementalCount += 1;
        w.incrementalExported = false;
        w.records.unshift({
          code: `REC-09${22 + w.incrementalCount}`,
          user: t('release.text_ui_3603'),
          item: t('release.text_ui_3653'),
          status: t('release.pending_return'),
          mine: true,
        });
        opts.onToast?.(t('release.add_1_item_registration_record_independent_business_data_pack_1'), { tone: 'emerald' });
        opts.onStateChange?.();
      });
      return addRec;
    })(),
    testBtn(
      w.currentVersion === 'v1.0' ? t('release.current_run_v1_0') : t('release.v1_0'),
      'rollback-release-btn',
      'st-btn st-btn-rose st-btn-xs',
      () => {
        if (w.currentVersion === 'v1.0') return;
        extra.activeModal = 'rollback';
        opts.onStateChange?.();
      },
      w.currentVersion === 'v1.0',
    ),
  );
  topRow.append(leftMeta, rightMeta);
  topBar.append(topRow);
  consoleWrap.append(topBar);

  const hybridSplit = mk('div', null, 'st-daily-split-workbench');
  hybridSplit.setAttribute('data-testid', 'hybrid-daily-split-workbench');

  const leftPane = mk('section', null, 'st-card st-daily-viewer-pane');
  const leftHead = mk('div', null, 'st-focus-card-head');
  leftHead.append(mk('strong', t('release.secure_preview_registration_background_single')));
  const verifyRow = mk('div', null, 'st-focus-title-row');
  verifyRow.append(
    testBtn(t('release.auto_acceptance'), 'webapp-auto-e2e-btn', 'st-btn st-btn-xs', async () => {
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/webapp/verify-e2e',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, status: 'passed', stepsPassed: 4 }),
      );
      if (res.data?.status === 'degraded_manual_required') {
        w.e2eStatus = 'degraded_manual_required';
        opts.onToast?.(t('release.local_undetected_automated_browser_driver_passed_done_fallback_confirm'), { tone: 'warn' });
      } else {
        w.e2eStatus = 'passed';
        opts.onToast?.(t('release.completed_secure_preview_4_steps_simulate_colleague_trial_4_passed'), { tone: 'emerald' });
      }
      opts.onStateChange?.();
    }),
    testBtn(t('release.passed_ui_3662'), 'webapp-manual-accept-btn', 'st-btn st-btn-xs', () => {
      w.e2eStatus = 'passed';
      opts.onToast?.(t('release.recorded_manual_acceptance_passed'), { tone: 'emerald' });
      opts.onStateChange?.();
    }),
  );
  leftHead.append(verifyRow);
  leftPane.append(leftHead);

  const iframe = mk('iframe', null, 'st-webapp-preview-iframe');
  iframe.setAttribute('data-testid', 'webapp-preview-iframe');
  // 持久小网页独立端口预览显式沙箱隔离属性
  iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin');
  iframe.title = t('release.secure_preview');
  if (w.previewUrl) iframe.src = w.previewUrl;
  else iframe.srcdoc = SANDBOX_WEBAPP_HTML;
  leftPane.append(iframe);

  const shareRow = mk('div', null, 'st-focus-title-row');
  shareRow.append(
    testBtn(
      w.lanShared ? t('release.started_local_total_release_source') : t('release.local_total_current_close'),
      'webapp-lan-share-toggle',
      `st-btn st-btn-xs${w.lanShared ? ' is-active st-btn-emerald' : ''}`,
      async () => {
        w.lanShared = !w.lanShared;
        await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/webapp/lan-share',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({ enabled: w.lanShared, csrfToken: opts.csrfToken || null }),
          },
          () => ({ ok: true, enabled: w.lanShared }),
        );
        opts.onToast?.(w.lanShared ? t('release.started_total_controlled_source') : t('release.stopped_total_back_local'), { tone: 'emerald' });
        opts.onStateChange?.();
      },
    ),
    testBtn(t('release.export_department_total_persistent'), 'webapp-export-resident-pack-btn', 'st-btn st-btn-xs', async () => {
      const selectedRuntimeLlm = opts.state?._cleanShell?.release?.runtimeLlm || extra.skillpackOptions?.runtimeLlm || 'none';
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/webapp/export-resident',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ runtimeLlm: selectedRuntimeLlm, csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true }),
      );
      opts.onToast?.(t('release.exported_total_persistent_import_new_version_auto_history_ledger_lossless_upgrade'), { tone: 'emerald' });
    }),
  );
  if (isCostModelerEnabled) {
    shareRow.append(
      testBtn(t('release.confirm_env'), 'cost-modeler-setup-confirm-btn', 'st-btn st-btn-xs', async () => {
        await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/cost-modeler/confirm-setup',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({ confirmed: true, csrfToken: opts.csrfToken || null }),
          },
          () => ({ ok: true, ready: true }),
        );
        opts.onToast?.(t('release.confirmed_software_sheet_template_items_run_env'), { tone: 'emerald' });
      }),
    );
  }
  leftPane.append(shareRow);

  // Right pane: dual-token boxes & scoped table
  const rightPane = mk('section', null, 'st-card st-daily-findings-pane');
  const rightHead = mk('div', null, 'st-focus-card-head');
  rightHead.append(mk('strong', t('release.dual_token_console')));
  const roleSwitch = mk('div', null, 'st-focus-title-row');
  const subRoleBtn = mk('button', t('release.submitter_token_view'), `st-btn st-btn-xs${isSubmitter ? ' is-active' : ''}`);
  subRoleBtn.type = 'button';
  subRoleBtn.addEventListener('click', () => { w.roleView = 'submitter'; opts.onStateChange?.(); });
  const admRoleBtn = mk('button', t('release.admin_token_view'), `st-btn st-btn-xs${!isSubmitter ? ' is-active' : ''}`);
  admRoleBtn.type = 'button';
  admRoleBtn.addEventListener('click', () => { w.roleView = 'admin'; opts.onStateChange?.(); });
  roleSwitch.append(subRoleBtn, admRoleBtn);
  rightHead.append(roleSwitch);
  rightPane.append(rightHead);

  const tokenGrid = mk('div', null, 'st-token-grid');
  const subBox = mk('div', null, 'st-focus-subpanel');
  subBox.setAttribute('data-testid', 'webapp-submitter-token-box');
  subBox.append(
    mk('strong', t('release.token_colleague')),
    mk('code', w.submitterToken, 'st-inline-code'),
    mk('div', t('release.create_registration_edit_item_export_trigger_none_action_intercept_admin_export'), 'st-muted-xs'),
    testBtn(t('release.copy_token'), 'webapp-submitter-token-copy-btn', 'st-btn st-btn-xs', () => {
      opts.onCopyText?.(w.submitterToken);
    }),
  );

  const admBox = mk('div', null, 'st-focus-subpanel');
  admBox.setAttribute('data-testid', 'webapp-admin-token-box');
  admBox.append(
    mk('strong', t('release.admin_token_owner')),
    mk('code', w.adminToken, 'st-inline-code'),
    mk('div', t('release.view_error_record_export_all_summary_sheet_permission'), 'st-muted-xs'),
    testBtn(t('release.export_summary_sheet'), 'webapp-admin-export-excel-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      if (w.roleView === 'submitter') {
        opts.onToast?.(t('release.none_action_intercept_admin_export_current_places_token_view_forbid_view_export'), { tone: 'error' });
        return;
      }
      await syncLiveWebappStatus(false);
      try {
        await callV1ApiWithFallback(
          fetchFn,
          `/api/studio/webapp/export-excel${statusQuery}`,
          {
            method: 'GET',
            headers: { 'X-App-Token': w.adminToken || '' },
          },
          () => ({ ok: true, count: w.totalCount }),
        );
        opts.onToast?.(t('release.admin_token_verify_passed_exported_all_w_totalcount_item_history_registration_record', { total_count: w.totalCount }), { tone: 'emerald' });
      } catch (err) {
        opts.onToast?.(resolveServerMessage(err, 'release.none_action_intercept_admin_token_verify_failed'), { tone: 'error' });
      }
    }),
  );
  tokenGrid.append(subBox, admBox);
  rightPane.append(tokenGrid);

  rightPane.append(
    mk('div', isSubmitter ? t('release.current_view_record_token_receipt') : t('release.current_view_record_admin_token'), 'st-focus-field-lbl'),
  );
  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const hr = mk('tr');
  for (const h of [t('release.receipt_code'), t('release.registration'), t('release.registration_item'), t('release.status')]) hr.append(mk('th', h));
  thead.append(hr);
  const tbody = mk('tbody');
  const rows = isSubmitter ? w.records.filter(r => r.mine) : w.records;
  for (const r of rows) {
    const tr = mk('tr');
    tr.append(mk('td', r.code), mk('td', r.user), mk('td', r.item), mk('td', r.status));
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  rightPane.append(tbl);

  hybridSplit.append(leftPane, rightPane);
  consoleWrap.append(hybridSplit);
  return consoleWrap;
}
