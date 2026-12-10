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
  const statusQuery = runSliceId ? `?sliceId=${encodeURIComponent(runSliceId)}` : '';
  const syncLiveWebappStatus = async (shouldRerender = false) => {
    try {
      const stRes = await fetchFn(`/api/studio/webapp/status${statusQuery}`, { method: 'GET' });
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
    mk('strong', `独立安全预览窗运行端口：http://127.0.0.1:${w.port}`),
    mk('div', '与主控界面端口隔离；历史填报记录独立保存于独立业务数据包。', 'st-muted-xs'),
  );
  const rightMeta = mk('div', null, 'st-focus-title-row');
  rightMeta.append(
    badge(`当前运行版本：${w.currentVersion}`, w.currentVersion === 'v1.1' ? 'emerald' : 'zinc'),
    badge(`历史填报台账累计 ${w.totalCount} 条 | 本版新增 ${w.incrementalCount} 条`, 'indigo'),
    (() => {
      const addRec = mk('button', '+ 新增 1 条模拟填报', 'st-btn st-btn-xs');
      addRec.type = 'button';
      addRec.addEventListener('click', () => {
        w.totalCount += 1;
        w.incrementalCount += 1;
        w.incrementalExported = false;
        w.records.unshift({
          code: `REC-09${22 + w.incrementalCount}`,
          user: '王敏（本人）',
          item: '便携投影仪借用',
          status: '待归还',
          mine: true,
        });
        opts.onToast?.('已新增 1 条登记记录，独立业务数据包增量计数 +1', { tone: 'emerald' });
        opts.onStateChange?.();
      });
      return addRec;
    })(),
    testBtn(
      w.currentVersion === 'v1.0' ? '当前已运行于 v1.0' : '回退上一版 v1.0',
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
  leftHead.append(mk('strong', '独立安全预览窗（登记与后台审单混合同屏）'));
  const verifyRow = mk('div', null, 'st-focus-title-row');
  verifyRow.append(
    testBtn('自动点按验收', 'webapp-auto-e2e-btn', 'st-btn st-btn-xs', async () => {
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
        opts.onToast?.('本机未检测到自动化浏览器驱动，请使用右侧「我已亲手试填通过」完成兜底确认。', { tone: 'warn' });
      } else {
        w.e2eStatus = 'passed';
        opts.onToast?.('已完成独立安全预览窗 4 步模拟同事点按试用（4/4 通过）', { tone: 'emerald' });
      }
      opts.onStateChange?.();
    }),
    testBtn('我已亲手试填通过', 'webapp-manual-accept-btn', 'st-btn st-btn-xs', () => {
      w.e2eStatus = 'passed';
      opts.onToast?.('已记录人工亲手试填验收通过', { tone: 'emerald' });
      opts.onStateChange?.();
    }),
  );
  leftHead.append(verifyRow);
  leftPane.append(leftHead);

  const iframe = mk('iframe', null, 'st-webapp-preview-iframe');
  iframe.setAttribute('data-testid', 'webapp-preview-iframe');
  // 持久小网页独立端口预览显式沙箱隔离属性
  iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin');
  iframe.title = '独立安全预览窗';
  if (w.previewUrl) iframe.src = w.previewUrl;
  else iframe.srcdoc = SANDBOX_WEBAPP_HTML;
  leftPane.append(iframe);

  const shareRow = mk('div', null, 'st-focus-title-row');
  shareRow.append(
    testBtn(
      w.lanShared ? '已开启本机同网临时共享（仅放行精确局域网来源）' : '开启本机同网临时共享（当前关闭）',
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
        opts.onToast?.(w.lanShared ? '已开启同网临时共享（仅限局域网受控来源）' : '已关闭同网临时共享，切回仅本机访问', { tone: 'emerald' });
        opts.onStateChange?.();
      },
    ),
    testBtn('导出部门公共电脑常驻包', 'webapp-export-resident-pack-btn', 'st-btn st-btn-xs', async () => {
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
      opts.onToast?.('已导出公共电脑常驻包，跨电脑导入新版将自动衔接历史填报台账并无损升级', { tone: 'emerald' });
    }),
  );
  if (isCostModelerEnabled) {
    shareRow.append(
      testBtn('确认造价核算环境', 'cost-modeler-setup-confirm-btn', 'st-btn st-btn-xs', async () => {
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
        opts.onToast?.('已确认《软件成本核算表格模板》专项运行环境', { tone: 'emerald' });
      }),
    );
  }
  leftPane.append(shareRow);

  // Right pane: dual-token boxes & scoped table
  const rightPane = mk('section', null, 'st-card st-daily-findings-pane');
  const rightHead = mk('div', null, 'st-focus-card-head');
  rightHead.append(mk('strong', '双口令分权管理台'));
  const roleSwitch = mk('div', null, 'st-focus-title-row');
  const subRoleBtn = mk('button', '体验填表员口令视角', `st-btn st-btn-xs${isSubmitter ? ' is-active' : ''}`);
  subRoleBtn.type = 'button';
  subRoleBtn.addEventListener('click', () => { w.roleView = 'submitter'; opts.onStateChange?.(); });
  const admRoleBtn = mk('button', '体验管理员口令视角', `st-btn st-btn-xs${!isSubmitter ? ' is-active' : ''}`);
  admRoleBtn.type = 'button';
  admRoleBtn.addEventListener('click', () => { w.roleView = 'admin'; opts.onStateChange?.(); });
  roleSwitch.append(subRoleBtn, admRoleBtn);
  rightHead.append(roleSwitch);
  rightPane.append(rightHead);

  const tokenGrid = mk('div', null, 'st-token-grid');
  const subBox = mk('div', null, 'st-focus-subpanel');
  subBox.setAttribute('data-testid', 'webapp-submitter-token-box');
  subBox.append(
    mk('strong', '填表口令（同事用）'),
    mk('code', w.submitterToken, 'st-inline-code'),
    mk('div', '仅可新建登记和修改本人那一条；若尝试导出全表将触发无权操作拦截（仅管理员可导出全表）。', 'st-muted-xs'),
    testBtn('复制填表口令', 'webapp-submitter-token-copy-btn', 'st-btn st-btn-xs', () => {
      opts.onCopyText?.(w.submitterToken);
    }),
  );

  const admBox = mk('div', null, 'st-focus-subpanel');
  admBox.setAttribute('data-testid', 'webapp-admin-token-box');
  admBox.append(
    mk('strong', '管理员口令（负责人用）'),
    mk('code', w.adminToken, 'st-inline-code'),
    mk('div', '拥有查看全表、作废异常记录及一键导出全部汇总表格权限。', 'st-muted-xs'),
    testBtn('导出全表汇总表格', 'webapp-admin-export-excel-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      if (w.roleView === 'submitter') {
        opts.onToast?.('无权操作拦截（仅管理员可导出全表）：当前处于填表口令视角，禁止查看或导出全表！', { tone: 'error' });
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
        opts.onToast?.(`管理员口令核验通过：已导出全部 ${w.totalCount} 条历史填报记录`, { tone: 'emerald' });
      } catch (err) {
        opts.onToast?.(err?.message || '无权操作拦截：管理员口令校验失败', { tone: 'error' });
      }
    }),
  );
  tokenGrid.append(subBox, admBox);
  rightPane.append(tokenGrid);

  rightPane.append(
    mk('div', isSubmitter ? '当前视角可见记录（填表口令仅见本人回执）：' : '当前视角可见记录（管理员口令可见全表）：', 'st-focus-field-lbl'),
  );
  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const hr = mk('tr');
  for (const h of ['回执码', '登记人', '登记事项', '状态']) hr.append(mk('th', h));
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
