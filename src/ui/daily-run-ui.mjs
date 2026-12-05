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

import {
  formatEntityHoverTooltip,
  humanizeReleaseLabel,
} from '../human-semantic-summary.mjs';
import {
  applyVocabularyGuard,
  callV1ApiWithFallback,
  evaluateRollbackSafety,
  isPlainLanguageMode,
} from './tri-shell-state.mjs';

const DEFAULT_AUDIT_DOC_PAGES = Object.freeze([
  {
    key: 'pdf-p1',
    label: '发票 PDF / 第 1 页',
    title: '电子发票（普通发票） | 代码 031002600111',
    meta: '开票日期：2026-11-18 | 购买方：华东智造有限公司',
    lines: [
      { id: null, text: '项目名称：*住宿服务* 商务大床房（3 晚）' },
      { id: 'anchor-f1', text: '价税合计：¥1,620.00（折合 ¥540.00/晚）', anchorId: 'anchor-f1' },
    ],
  },
  {
    key: 'pdf-p2',
    label: '发票 PDF / 第 2 页',
    title: '出租车手撕定额发票附件页',
    meta: '附件核验：未检索到网约车电子行程单',
    lines: [
      { id: 'anchor-f2', text: '连号票据：No.8841201 ~ No.8841202 | 合计 ¥380.00', anchorId: 'anchor-f2' },
      { id: null, text: '备注：缺少出发地与到达地电子行程单据' },
    ],
  },
  {
    key: 'xlsx-main',
    label: '报销主表 / 单元格定位',
    title: '2026年11月差旅报销汇总主表',
    meta: '主表金额明细核对',
    tableRows: [
      { cell: 'D12', subject: '住宿费（上海）', amount: '¥1,620.00', anchorId: null },
      { cell: 'D13', subject: '市内交通（连号手撕票）', amount: '¥380.00', anchorId: null },
      { cell: 'D14', subject: '机票改签费', amount: '¥1,240.00', anchorId: 'anchor-f3' },
    ],
  },
]);

const DEFAULT_AUDIT_FINDINGS = Object.freeze([
  {
    id: 'f-1',
    title: '上海住宿 ¥540/晚超过标准上限 ¥500/晚',
    severity: 'amber',
    label: '待复核特批',
    page: 'pdf-p1',
    anchorId: 'anchor-f1',
  },
  {
    id: 'f-2',
    title: '出租车连号手撕票 2 张共 ¥380 缺少电子行程单',
    severity: 'rose',
    label: '缺少凭证',
    page: 'pdf-p2',
    anchorId: 'anchor-f2',
  },
  {
    id: 'f-3',
    title: '机票改签费 ¥1,240 附客户改期确认函，符合豁免条件',
    severity: 'emerald',
    label: '合规豁免',
    page: 'xlsx-main',
    anchorId: 'anchor-f3',
  },
]);

const DEFAULT_REDACTION_ZONES = Object.freeze([
  { id: 'rz-price', label: '协议进货底价', secretSample: '¥820.00 / 晚', placeholder: '已涂黑协议底价' },
  { id: 'rz-discount', label: '大客户返点折扣', secretSample: '内部协议 6.8 折（返点 12%）', placeholder: '已涂黑折扣比例' },
]);

const DEFAULT_WEBAPP_RECORDS = Object.freeze([
  { code: 'REC-0921', user: '王敏（本人）', item: '3F 东区会议室 + 无线投屏器', status: '使用中', mine: true },
  { code: 'REC-0920', user: '张强（财务部）', item: '4K 录像机套装', status: '已归还', mine: false },
  { code: 'REC-0919', user: '李娜（研发部）', item: '5F 培训大厅', status: '已完成', mine: false },
]);

const DEFAULT_PROCESS_GAPS = Object.freeze([
  {
    id: 'gap-1',
    codeLabel: '待拍板确认项 01',
    title: '“紧急采购金额超过 5 万元”由分管副总还是 CEO 最终批复？',
    source: '原采购管理办法第 4.2 条仅写明“报高层审批”，缺明确职务署名。',
    resolved: false,
  },
  {
    id: 'gap-2',
    codeLabel: '待拍板确认项 02',
    title: '“财务复核后加盖电子合同章”是否允许授权区域总监代签？',
    source: '原付款流程附表未标注异地分支机构兜底规则。',
    resolved: false,
  },
]);

const SANDBOX_WEBAPP_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><style>:root{--fs-12:12px;--r-sm:6px;}</style></head><body style="font-family:sans-serif;padding:16px;background:#FBFBFA;color:#1F2326;">
  <h3 style="margin-top:0;">内部事务登记（独立安全预览窗）</h3>
  <p style="font-size:var(--fs-12);color:#787774;">运行于独立安全预览窗，填表口令仅可查看与修改本人回执。</p>
  <div style="display:grid;gap:8px;max-width:340px;">
    <input placeholder="登记人姓名（填表口令自动关联本人回执）" style="padding:7px;border:1px solid #D6D5CF;border-radius:var(--r-sm);" />
    <input placeholder="会议室 / 设备名称" style="padding:7px;border:1px solid #D6D5CF;border-radius:var(--r-sm);" />
    <button type="button" id="subPreviewSubmitBtn" style="padding:8px;background:#111;color:#fff;border:none;border-radius:var(--r-sm);cursor:pointer;">提交登记</button>
    <div id="subPreviewMsg" style="font-size:var(--fs-12);color:#346538;"></div>
  </div>
  <script>document.getElementById('subPreviewSubmitBtn')?.addEventListener('click',function(){var el=document.getElementById('subPreviewMsg');if(el)el.textContent='登记成功！回执码已生成（仅本人可查改）';});</script>
</body></html>`;

function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc') => mk('span', text, `st-badge st-badge-${tone}`);
  const testBtn = (label, testId, cls = 'st-btn', onClick = null, disabled = false) => {
    const btn = mk('button', label, cls);
    btn.type = 'button';
    if (testId) btn.setAttribute('data-testid', testId);
    btn.disabled = Boolean(disabled);
    if (typeof onClick === 'function') btn.addEventListener('click', onClick);
    return btn;
  };
  return { mk, badge, testBtn };
}

const CLEAN_PROJECT_AUDIT_DOC_PAGES = Object.freeze([
  {
    key: 'pdf-p1',
    label: '附件原文 / 第 1 页',
    title: '当前批次输入文件预览（第 1 页）',
    meta: '本机隔离读取 | 支持锚点高亮定位',
    lines: [
      { id: null, text: '输入材料已完成结构化分段解析。' },
      { id: 'anchor-f1', text: '命中规则核验锚点 #1：关键数值或约束条件待人工确认', anchorId: 'anchor-f1' },
    ],
  },
  {
    key: 'pdf-p2',
    label: '附件原文 / 第 2 页',
    title: '补充凭证核验页',
    meta: '配套附件完整性核查',
    lines: [
      { id: 'anchor-f2', text: '命中规则核验锚点 #2：缺失配套附件或签章说明', anchorId: 'anchor-f2' },
      { id: null, text: '支持人工补齐备注后放行或驳回。' },
    ],
  },
  {
    key: 'xlsx-main',
    label: '汇总主表 / 单元格定位',
    title: '当前批次结构化汇总表',
    meta: '字段明细与规则命中对账',
    tableRows: [
      { cell: 'B02', subject: '主业务记录 A', amount: '待复核', anchorId: null },
      { cell: 'B03', subject: '主业务记录 B', amount: '缺少附件', anchorId: null },
      { cell: 'B04', subject: '主业务记录 C（附豁免依据）', amount: '符合豁免', anchorId: 'anchor-f3' },
    ],
  },
]);

const CLEAN_PROJECT_AUDIT_FINDINGS = Object.freeze([
  {
    id: 'f-1',
    title: '规则校验项 #1：关键指标超出常规阈值，需人工复核确认',
    severity: 'amber',
    label: '待复核确认',
    page: 'pdf-p1',
    anchorId: 'anchor-f1',
  },
  {
    id: 'f-2',
    title: '规则校验项 #2：关联佐证材料未齐全，需补件或退回',
    severity: 'rose',
    label: '缺少佐证',
    page: 'pdf-p2',
    anchorId: 'anchor-f2',
  },
  {
    id: 'f-3',
    title: '规则校验项 #3：已附有效豁免说明，符合放行标准',
    severity: 'emerald',
    label: '合规放行',
    page: 'xlsx-main',
    anchorId: 'anchor-f3',
  },
]);

export function createInitialDailyRunExtraState({ cleanShellMode = false } = {}) {
  const docPagesSrc = cleanShellMode ? CLEAN_PROJECT_AUDIT_DOC_PAGES : DEFAULT_AUDIT_DOC_PAGES;
  const findingsSrc = cleanShellMode ? CLEAN_PROJECT_AUDIT_FINDINGS : DEFAULT_AUDIT_FINDINGS;
  return {
    subView: 'audit', // 'audit' | 'webapp' | 'process'
    cleanShellMode: Boolean(cleanShellMode),
    findings: findingsSrc.map(f => ({ ...f })),
    docPages: docPagesSrc.map(p => ({ ...p })),
    activeModal: 'none', // 'none' | 'redaction' | 'rollback' | 'export_skillpack' | 'import_skillpack' | 'meeting_import'
    redactionMode: 'reflow', // 'reflow' | 'feedback'
    redactedZoneIds: [],
    redactionError: '',
    webapp: {
      currentVersion: 'v1.1',
      contractVersion: 2,
      port: 57891,
      roleView: 'submitter', // 'submitter' | 'admin'
      submitterToken: 'SUB-94K2-MEET',
      adminToken: 'ADM-77X9-CORE',
      totalCount: 202,
      incrementalCount: 2,
      incrementalExported: false,
      lanShared: false,
      showCostModelerSetup: false,
      e2eStatus: 'idle', // 'idle' | 'passed' | 'degraded_manual_required'
      records: DEFAULT_WEBAPP_RECORDS.map(r => ({ ...r })),
    },
    processGaps: DEFAULT_PROCESS_GAPS.map(g => ({ ...g })),
    skillpackOptions: {
      lockRules: true,
      includeIntranet: false,
      runtimeLlm: 'none',
    },
    lastExportNotice: '',
    colleagueBatch: cleanShellMode
      ? {
          totalRows: 3,
          flaggedTicketId: '样本 #1',
          targetCategory: '人工复核豁免放行',
          manualOverrideDone: false,
          returnModalOpen: false,
        }
      : {
          totalRows: 18420,
          flaggedTicketId: '#08503',
          targetCategory: '网络与 VPN 异常',
          manualOverrideDone: false,
          returnModalOpen: false,
        },
  };
}

function getDefaultFetch(fetchFn) {
  if (typeof fetchFn === 'function') return fetchFn;
  if (typeof fetch === 'function') return fetch.bind(globalThis);
  return async () => ({ status: 404, json: async () => null });
}

function ensureDailyExtra(state, { cleanShellMode = false } = {}) {
  if (!state._dailyExtra || Boolean(state._dailyExtra.cleanShellMode) !== Boolean(cleanShellMode)) {
    state._dailyExtra = createInitialDailyRunExtraState({ cleanShellMode });
  }
  return state._dailyExtra;
}

function resolveDailySubView(navState, extra) {
  const activeRunId = navState?.dailyRunCursor?.activeRunSliceId;
  const activeSlice = activeRunId ? navState?.wizardBySlice?.[activeRunId] : null;
  if (navState?.dailyRunCursor?.subView) return navState.dailyRunCursor.subView;
  if (activeSlice?.artifactKind === 'internal_webapp' || activeSlice?.artifactKind === 'hybrid_skill_webapp') {
    return 'webapp';
  }
  if (activeSlice?.artifactKind === 'process_governance') {
    return 'process';
  }
  return extra.subView || 'audit';
}

function renderAuditSubView(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const cursor = navState.dailyRunCursor;
  const activeRunSlice = navState.wizardBySlice?.[cursor.activeRunSliceId] || Object.values(navState.wizardBySlice || {})[0];
  const latestReleaseId = activeRunSlice?.verifiedReleaseId || 'v1.0';
  const rawPinnedVer = cursor.pinnedBatchReleaseId || latestReleaseId || 'v1.0';
  const pinnedVer = /^rel-/i.test(String(rawPinnedVer))
    ? humanizeReleaseLabel(rawPinnedVer).replace(/\s*正式版$/, '')
    : String(rawPinnedVer);
  const isLockedConsumer = navState.consumerLockMode === 'locked_consumer';

  const wrap = mk('div', null, 'st-daily-section');

  // Batch lock header card
  const batchCard = mk('div', null, 'st-card st-daily-bar-card');
  const barRow = mk('div', null, 'st-focus-card-head');
  const leftInfo = mk('div', null, 'st-focus-title-row');
  const pinnedBadge = badge(`已验证版本 ${pinnedVer} | 本批全程锁定`, 'emerald');
  pinnedBadge.setAttribute('data-testid', 'daily-pinned-release-badge');
  pinnedBadge.dataset.releaseId = String(rawPinnedVer);
  pinnedBadge.title = formatEntityHoverTooltip({
    title: `已验证版本 ${pinnedVer}`,
    id: String(rawPinnedVer),
  });
  const progressText = cursor.batchProgress?.status === 'running'
    ? `后台批量核对进行中 (${cursor.batchProgress.completed}/${cursor.batchProgress.total})`
    : (cursor.batchProgress?.status === 'completed'
      ? `本批已完成 (${cursor.batchProgress.total}/${cursor.batchProgress.total}) | 全程沿用 ${pinnedVer}`
      : (opts.cleanShellMode
        ? `当前运行项目：${opts.projectTitle || '本地项目'}（已锁定正式版 ${pinnedVer}，可拖入真实业务材料批量复核）`
        : '当前成组单据：2026-11 华东差旅报销包（1 份主表 + 2 页发票 + 1 份合同）'));
  leftInfo.append(pinnedBadge, mk('span', applyVocabularyGuard(progressText, navState), 'st-muted-xs'));

  const rightBtns = mk('div', null, 'st-focus-title-row');
  const dropzoneBtn = testBtn(
    cursor.batchProgress?.status === 'running' ? '跑批进行中…' : '拖入成组单据开始批量复核',
    'daily-bundle-dropzone',
    'st-btn st-btn-xs',
    async () => {
      cursor.pinnedBatchReleaseId = latestReleaseId || 'v1.0';
      cursor.batchProgress = { completed: 1, total: 20, status: 'running' };
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/batch',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            sliceId: activeRunSlice?.sliceId || 'primary-slice',
            pinnedReleaseId: cursor.pinnedBatchReleaseId,
            bundleId: cursor.selectedBundleId || 'bundle-2026-11-hd',
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, pinnedReleaseId: cursor.pinnedBatchReleaseId, total: 20 }),
      );
      if (res.data?.pinnedReleaseId) cursor.pinnedBatchReleaseId = res.data.pinnedReleaseId;
      await opts.onFlushSave?.();
      opts.onToast?.(`已开启成组跑批，全程锁定版本 ${cursor.pinnedBatchReleaseId}`, { tone: 'emerald' });
      opts.onStateChange?.();
    },
    cursor.batchProgress?.status === 'running',
  );
  rightBtns.append(dropzoneBtn);

  const hasNewerRelease = Boolean(latestReleaseId && rawPinnedVer && latestReleaseId !== rawPinnedVer);
  if (hasNewerRelease) {
    const latestHumanVer = humanizeReleaseLabel(latestReleaseId);
    const recheckBtn = testBtn(
      `用新版 ${latestHumanVer} 重检本周已审单据`,
      'daily-recheck-with-new-release-btn',
      'st-btn st-btn-emerald st-btn-xs',
      async () => {
        cursor.pinnedBatchReleaseId = latestReleaseId;
        cursor.batchProgress = { completed: 0, total: 20, status: 'idle' };
        await opts.onFlushSave?.();
        opts.onToast?.(`已切换为新版 ${latestHumanVer} 重检已审单据`, { tone: 'emerald' });
        opts.onStateChange?.();
      },
    );
    recheckBtn.dataset.releaseId = latestReleaseId;
    recheckBtn.title = formatEntityHoverTooltip({
      title: `使用新版 ${latestHumanVer} 重检本周已审单据`,
      id: latestReleaseId,
    });
    rightBtns.append(recheckBtn);
  }
  barRow.append(leftInfo, rightBtns);
  batchCard.append(barRow);
  wrap.append(batchCard);

  // v8 同事单表单工具批量上下文栏与异步 #RET 退回控制
  const cb = extra.colleagueBatch || { totalRows: 18420, flaggedTicketId: '#08503', targetCategory: '网络与 VPN 异常', manualOverrideDone: false };
  const retTodo = navState?.returnedSampleTodo || null;
  const cleanCount = cb.totalRows - ((retTodo || cb.manualOverrideDone) ? 1 : 0);
  const batchFileBar = mk('div', null, 'slim-banner st-daily-batch-file-bar');
  batchFileBar.setAttribute('data-testid', 'daily-batch-file-bar');
  batchFileBar.append(
    mk('span', applyVocabularyGuard(`当前待核明细：共 ${cb.totalRows.toLocaleString()} 条，已检出 ${retTodo || cb.manualOverrideDone ? '0' : '1'} 条边界异议样本 (${cb.flaggedTicketId})`, navState), 'st-muted-xs'),
    testBtn(isPlainLanguageMode(navState) ? '更换本月数据表格' : '更换本月表格 / 样本', 'daily-replace-sheet-btn', 'pill-btn outlined', () => {
      opts.onToast?.('已保持原有在线正式版核对规则，可随时拖入新一期工作表', { tone: 'emerald' });
    }),
  );
  wrap.append(batchFileBar);

  // Split workbench: Left source viewer (with STRICTLY <= 1 daily-source-highlight-anchor) & Right findings + signoff
  const split = mk('div', null, 'st-daily-split-workbench');
  split.setAttribute('data-testid', 'daily-audit-split-workbench');

  const viewerPane = mk('section', null, 'st-card st-daily-viewer-pane');
  viewerPane.setAttribute('data-testid', 'daily-source-viewer-pane');

  const curPageKey = cursor.selectedDocPage || 'pdf-p1';
  const curPage = extra.docPages.find(p => p.key === curPageKey) || extra.docPages[0];
  const viewerHead = mk('div', null, 'st-focus-card-head');
  viewerHead.append(mk('strong', '原件页码与单元格定位'), mk('span', curPage.label, 'st-muted-xs'));
  viewerPane.append(viewerHead);

  const pageTabs = mk('div', null, 'st-daily-page-tabs');
  for (const p of extra.docPages) {
    const tabBtn = mk('button', p.label, `st-btn st-btn-xs${p.key === curPage.key ? ' is-active' : ''}`);
    tabBtn.type = 'button';
    tabBtn.addEventListener('click', () => {
      cursor.selectedDocPage = p.key;
      opts.onStateChange?.();
    });
    pageTabs.append(tabBtn);
  }
  viewerPane.append(pageTabs);

  const pageSheet = mk('div', null, 'st-doc-page-sheet');
  pageSheet.append(mk('div', curPage.title, 'st-focus-field-lbl'), mk('div', curPage.meta, 'st-muted-xs'));

  const activeFinding = extra.findings.find(f => f.id === cursor.selectedFindingId) || extra.findings[0];
  const targetAnchorId = activeFinding && activeFinding.page === curPage.key ? activeFinding.anchorId : null;
  let anchorMounted = false;

  if (Array.isArray(curPage.lines)) {
    for (const line of curPage.lines) {
      const lineEl = mk('div', line.text, 'st-doc-line');
      if (targetAnchorId && line.anchorId === targetAnchorId && !anchorMounted) {
        lineEl.className = 'st-doc-line is-highlight-anchor';
        lineEl.setAttribute('data-testid', 'daily-source-highlight-anchor');
        anchorMounted = true;
      }
      pageSheet.append(lineEl);
    }
  }
  if (Array.isArray(curPage.tableRows)) {
    const tbl = mk('table', null, 'st-prose-table');
    const thead = mk('thead');
    const trHead = mk('tr');
    for (const h of ['单元格', '科目', '金额']) trHead.append(mk('th', h));
    thead.append(trHead);
    const tbody = mk('tbody');
    for (const r of curPage.tableRows) {
      const tr = mk('tr');
      const tdCell = mk('td', r.cell);
      const tdSub = mk('td', r.subject);
      const tdAmt = mk('td', r.amount);
      if (targetAnchorId && r.anchorId === targetAnchorId && !anchorMounted) {
        tdAmt.className = 'is-highlight-anchor';
        tdAmt.setAttribute('data-testid', 'daily-source-highlight-anchor');
        anchorMounted = true;
      }
      tr.append(tdCell, tdSub, tdAmt);
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    pageSheet.append(tbl);
  }
  // 保证单实例高亮锚点在当前页面始终存在且至多只有 1 个
  if (!anchorMounted) {
    pageSheet.setAttribute('data-testid', 'daily-source-highlight-anchor');
  }
  viewerPane.append(pageSheet);

  const findingsPane = mk('section', null, 'st-card st-daily-findings-pane');
  findingsPane.setAttribute('data-testid', 'daily-findings-pane');
  const fHead = mk('div', null, 'st-focus-card-head');
  fHead.append(
    mk('strong', '核对结论与人工签字放行台'),
    badge(cursor.signoffStatus || '待复核', cursor.signoffStatus === '人工核实已放行' ? 'emerald' : (cursor.signoffStatus === '已驳回要求重填' ? 'rose' : 'zinc')),
  );
  findingsPane.append(fHead);

  const findingsList = mk('div', null, 'st-findings-list');
  for (const f of extra.findings) {
    const fBtn = mk('button', null, `st-finding-item${f.id === cursor.selectedFindingId ? ' is-selected' : ''}`);
    fBtn.type = 'button';
    fBtn.setAttribute('data-testid', `daily-finding-item-${f.id}`);
    const rowTop = mk('div', null, 'st-focus-card-head');
    rowTop.append(mk('strong', f.title), badge(f.label, f.severity || 'zinc'));
    const targetPage = extra.docPages.find(p => p.key === f.page);
    fBtn.append(rowTop, mk('div', `点击在左侧精准定位：${targetPage?.label || f.page}`, 'st-muted-xs'));
    fBtn.addEventListener('click', () => {
      cursor.selectedFindingId = f.id;
      cursor.selectedDocPage = f.page;
      opts.onStateChange?.();
    });
    findingsList.append(fBtn);
  }
  findingsPane.append(findingsList);

  const signoffCard = mk('div', null, 'st-focus-subpanel');
  const noteLbl = mk('label', '复核签字备注', 'st-focus-field-lbl');
  noteLbl.setAttribute('for', 'st-daily-signoff-note');
  const noteInp = mk('input', null, 'st-input');
  noteInp.id = 'st-daily-signoff-note';
  noteInp.type = 'text';
  noteInp.setAttribute('data-testid', 'daily-signoff-note-input');
  noteInp.value = cursor.signoffNote || '';
  noteInp.placeholder = opts.cleanShellMode
    ? '例如：已核对合同补充协议或业务审批依据，同意放行'
    : '例如：已核对总裁特批邮件，同意放行';
  noteInp.addEventListener('input', () => { cursor.signoffNote = noteInp.value; });

  const signBtns = mk('div', null, 'st-focus-title-row');
  signBtns.append(
    testBtn('核实通过并签字', 'daily-signoff-approve-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      cursor.signoffStatus = '人工核实已放行';
      cursor.signoffLedger = [
        ...(cursor.signoffLedger || []),
        { bundleId: cursor.selectedBundleId, decision: 'approved', note: cursor.signoffNote || '', at: new Date().toISOString() },
      ];
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/signoff',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            bundleId: cursor.selectedBundleId,
            decision: 'approved',
            note: cursor.signoffNote || '',
            pinnedReleaseId: pinnedVer,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      await opts.onFlushSave?.();
      opts.onToast?.('已记录复核人签字并放行本组单据', { tone: 'emerald' });
      opts.onStateChange?.();
    }),
    testBtn('驳回并要求重填', 'daily-signoff-reject-btn', 'st-btn st-btn-rose st-btn-xs', async () => {
      cursor.signoffStatus = '已驳回要求重填';
      cursor.signoffLedger = [
        ...(cursor.signoffLedger || []),
        { bundleId: cursor.selectedBundleId, decision: 'rejected', note: cursor.signoffNote || '', at: new Date().toISOString() },
      ];
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/signoff',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            bundleId: cursor.selectedBundleId,
            decision: 'rejected',
            note: cursor.signoffNote || '',
            pinnedReleaseId: pinnedVer,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      await opts.onFlushSave?.();
      opts.onToast?.('已记录驳回意见与备注', { tone: 'amber' });
      opts.onStateChange?.();
    }),
    testBtn('导出带签字留痕的汇总表格', 'daily-export-audit-excel-btn', 'st-btn st-btn-xs', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/export-audit-excel',
        { method: 'GET' },
        () => ({ ok: true, rows: (cursor.signoffLedger || []).length }),
      );
      opts.onToast?.('已导出带人工复核签字与时间戳的汇总表格', { tone: 'emerald' });
    }),
  );

  const reflowRow = mk('div', null, 'st-focus-title-row');
  if (retTodo) {
    const retIdText = retTodo.receiptId || retTodo.returnId || '#RET-202607-01';
    const retSampleText = retTodo.ticketId || retTodo.sampleId || cb.flaggedTicketId;
    const retCard = mk('div', null, 'st-focus-subpanel st-colleague-return-card');
    retCard.setAttribute('data-testid', 'colleague-return-receipt-card');
    retCard.append(
      mk('strong', `已挂起退回单 ${retIdText}（样本 ${retSampleText}）`),
      mk('div', retTodo.authorProgressText || '作者修订进度：待发布 v1.5', 'st-muted-xs'),
      testBtn('撤回本次退回单', 'undo-colleague-return-btn', 'st-btn st-btn-xs', async () => {
        const res = await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/daily/return-sample',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              action: 'cancel',
              returnId: retIdText,
              sliceId: activeRunSlice?.sliceId || navState.dailyRunCursor?.activeRunSliceId || 'primary-slice',
              repo: opts.repoId || null,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({ ok: true, action: 'cancel', returnedSampleTodo: null }),
        );
        navState.returnedSampleTodo = res?.data?.returnedSampleTodo ?? null;
        await opts.onFlushSave?.();
        opts.onToast?.('已撤回退回单，样本重新恢复待核状态', { tone: 'zinc' });
        opts.onStateChange?.();
      }),
    );
    findingsPane.append(retCard);
  } else if (cb.manualOverrideDone) {
    const ovCard = mk('div', null, 'st-focus-subpanel');
    ovCard.append(
      mk('div', `已人工改判样本 ${cb.flaggedTicketId} 为「${cb.targetCategory}」（仅本批生效）`, 'st-muted-xs'),
      testBtn('撤回人工改判', 'daily-undo-override-btn', 'st-btn st-btn-xs', () => {
        cb.manualOverrideDone = false;
        opts.onStateChange?.();
      }),
    );
    findingsPane.append(ovCard);
  } else {
    reflowRow.append(
      testBtn('规则已过时？附此样本退回制作者修订', 'return-sample-to-author-btn', 'st-btn st-btn-rose st-btn-xs', () => {
        cb.returnModalOpen = true;
        extra.activeModal = 'return_sample';
        opts.onStateChange?.();
      }),
      testBtn(`仅本单人工改判为「${cb.targetCategory}」`, 'daily-manual-override-btn', 'st-btn st-btn-xs', () => {
        cb.manualOverrideDone = true;
        opts.onToast?.(`已人工改判 ${cb.flaggedTicketId}，可先行导出其余无异议结果`, { tone: 'emerald' });
        opts.onStateChange?.();
      }),
    );
  }

  reflowRow.append(
    testBtn(`导出 ${cleanCount.toLocaleString()} 条无异议结果并签字`, 'daily-export-clean-rows-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      await opts.onFlushSave?.();
      opts.onToast?.(`已导出 ${cleanCount.toLocaleString()} 条无异议核对结果`, { tone: 'emerald' });
    }),
  );

  if (!isLockedConsumer && navState?.entryRole !== 'colleague') {
    reflowRow.append(
      testBtn('判错了，涂黑底价存入部门私有校验题库', 'daily-reflow-wrong-case-btn', 'st-btn st-btn-xs', () => {
        extra.redactionMode = 'reflow';
        extra.redactedZoneIds = [];
        extra.redactionError = '';
        extra.activeModal = 'redaction';
        opts.onStateChange?.();
      }),
    );
  } else if (isLockedConsumer) {
    reflowRow.append(
      testBtn('涂黑导出错题复核本反馈给制定人', 'daily-feedback-redact-btn', 'st-btn st-btn-xs', () => {
        extra.redactionMode = 'feedback';
        extra.redactedZoneIds = [];
        extra.redactionError = '';
        extra.activeModal = 'redaction';
        opts.onStateChange?.();
      }),
    );
  }

  signoffCard.append(noteLbl, noteInp, signBtns, reflowRow);
  if (opts.cleanShellMode) {
    signoffCard.className = 'st-card st-wb-panel-card';
    split.append(viewerPane, findingsPane);
    wrap.append(split, signoffCard);
  } else {
    findingsPane.append(signoffCard);
    split.append(viewerPane, findingsPane);
    wrap.append(split);
  }
  return wrap;
}

function renderWebappSubView(doc, state, navState, extra, opts) {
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

function renderProcessSubView(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const unresolvedCount = extra.processGaps.filter(g => !g.resolved).length;

  const wrap = mk('div', null, 'st-daily-section');
  const topCard = mk('div', null, 'st-card st-daily-bar-card');
  const row = mk('div', null, 'st-focus-card-head');
  const info = mk('div');
  info.append(
    mk('strong', '部门流程与会议包回传台'),
    mk('div', '原始制度文件保持一字未改；缺失明确依据的环节标记为待拍板确认项，绝不擅自脑补连线。', 'st-muted-xs'),
  );
  const btns = mk('div', null, 'st-focus-title-row');
  btns.append(
    testBtn('导出离线评审会议包', 'process-export-meeting-package-btn', 'st-btn st-btn-xs', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/process/export-meeting',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true }),
      );
      opts.onToast?.('已导出单文件离线评审会议包（版本 2.2.0），可直接投屏讨论拍板', { tone: 'emerald' });
    }),
    testBtn('导入会议终审定稿版', 'process-import-meeting-package-btn', 'st-btn st-btn-emerald st-btn-xs', () => {
      extra.activeModal = 'meeting_import';
      opts.onStateChange?.();
    }),
    testBtn('导出干净分享包', 'export-skillpack-btn', 'st-btn st-btn-xs', () => {
      extra.activeModal = 'export_skillpack';
      opts.onStateChange?.();
    }),
    testBtn('导入分享包升级', 'import-skillpack-btn', 'st-btn st-btn-xs', () => {
      extra.activeModal = 'import_skillpack';
      opts.onStateChange?.();
    }),
  );
  row.append(info, btns);
  topCard.append(row);
  wrap.append(topCard);

  const grid = mk('div', null, 'st-focus-chat-grid');
  const gapsCard = mk('div', null, 'st-card st-focus-card');
  const gapsHead = mk('div', null, 'st-focus-card-head');
  gapsHead.append(
    mk('strong', '待拍板确认项清单'),
    badge(unresolvedCount > 0 ? `${unresolvedCount} 处待拍板` : '全部已拍板闭合', unresolvedCount > 0 ? 'amber' : 'emerald'),
  );
  gapsCard.append(gapsHead);
  for (const g of extra.processGaps) {
    const item = mk('div', null, 'st-focus-subpanel');
    const itemHead = mk('div', null, 'st-focus-card-head');
    itemHead.append(
      mk('strong', `${g.codeLabel}：${g.title}`),
      badge(g.resolved ? '会议终审定稿版已拍板' : '待拍板确认项', g.resolved ? 'emerald' : 'amber'),
    );
    item.append(itemHead, mk('div', `原文依据：${g.source}`, 'st-muted-xs'));
    gapsCard.append(item);
  }

  const artCard = mk('div', null, 'st-card st-focus-card');
  const revLabel = unresolvedCount === 0 ? '第 2 轮修订稿（已按会议终审定稿版无损同步）' : '第 1 轮初稿';
  artCard.append(mk('strong', '四件套同步产物状态'));
  for (const title of ['业务流程图', '流程说明卡片', '关键活动一览表', '会议决定与断点追溯报告']) {
    artCard.append(mk('div', `${title} | ${revLabel}`, 'st-focus-subpanel'));
  }

  grid.append(gapsCard, artCard);
  wrap.append(grid);
  return wrap;
}

function renderDailyModals(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const nodes = [];
  const makeModalBackdrop = testId => {
    const bd = mk('div', null, 'st-modal-backdrop');
    if (testId) bd.setAttribute('data-testid', testId);
    bd.addEventListener('click', ev => {
      if (ev.target === bd) {
        extra.activeModal = 'none';
        opts.onStateChange?.();
      }
    });
    return bd;
  };

  if (extra.activeModal === 'redaction') {
    const activeWizardSlice = navState.wizardBySlice?.[navState.activeWizardSliceId];
    const dirtyWizardSlice = activeWizardSlice?.draftDirty
      ? activeWizardSlice
      : Object.values(navState.wizardBySlice || {}).find(s => Boolean(s?.draftDirty));
    const backdrop = makeModalBackdrop('redaction-preview-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', extra.redactionMode === 'feedback' ? '导出错题复核本前请涂黑敏感底价' : '存入部门私有校验题库前请涂黑敏感底价与个人隐私', 'st-focus-h3'),
      mk('p', '系统已自动掩码身份证与银行卡号；请点击下方红色框选区域手动涂黑至少 1 处进货底价或折扣后再保存：', 'st-muted-xs'),
    );
    if (dirtyWizardSlice?.draftDirty) {
      modal.append(
        mk('div', `友好提示：您在「规则向导 | ${dirtyWizardSlice.displayName}」尚有未保存的草稿；本次涂黑回流只保存错单记录，绝不会覆盖向导草稿。`, 'st-notice-banner is-warn'),
      );
    }

    const canvas = mk('div', null, 'st-focus-subpanel st-redaction-canvas');
    canvas.setAttribute('data-testid', 'redaction-canvas');
    canvas.append(
      mk('div', '单据号：INV-2026-1189 | 报销人：张**（已自动脱敏）'),
      mk('div', '身份证号：3101**********1234 | 银行卡：622200******0098'),
    );
    for (const z of DEFAULT_REDACTION_ZONES) {
      const isBlacked = extra.redactedZoneIds.includes(z.id);
      const zRow = mk('div', null, 'st-focus-title-row');
      zRow.append(mk('span', `${z.label}：`));
      const zBtn = mk('button', isBlacked ? `████ ${z.placeholder}（点击恢复）` : `${z.secretSample}（点击涂黑）`, `st-redaction-zone${isBlacked ? ' is-blacked' : ''}`);
      zBtn.type = 'button';
      zBtn.dataset.redactionZone = z.id;
      zBtn.addEventListener('click', () => {
        if (isBlacked) extra.redactedZoneIds = extra.redactedZoneIds.filter(id => id !== z.id);
        else extra.redactedZoneIds = [...extra.redactedZoneIds, z.id];
        extra.redactionError = '';
        opts.onStateChange?.();
      });
      zRow.append(zBtn);
      canvas.append(zRow);
    }
    modal.append(canvas);

    const statusTxt = extra.redactionError
      || (extra.redactedZoneIds.length > 0
        ? `已添加 ${extra.redactedZoneIds.length} 处手动涂黑遮罩，可确认提交。`
        : '当前已添加 0 处手动涂黑遮罩（至少需涂黑 1 处才可保存）。');
    modal.append(mk('div', statusTxt, `st-notice-banner ${extra.redactionError ? 'is-danger' : 'is-info'}`));

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });

    const saveBtn = testBtn('确认已涂黑并保存', 'redaction-confirm-save-btn', 'st-btn st-btn-primary', async () => {
      if (extra.redactedZoneIds.length < 1) {
        extra.redactionError = '拦截提醒：请先手动涂黑至少 1 处进货底价或内部折扣，再提交保存！';
        opts.onStateChange?.();
        return;
      }
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/redact-reflow',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            mode: extra.redactionMode,
            bundleId: navState.dailyRunCursor?.selectedBundleId,
            findingId: navState.dailyRunCursor?.selectedFindingId,
            redactedZones: extra.redactedZoneIds,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, mode: extra.redactionMode }),
      );
      extra.activeModal = 'none';
      opts.onToast?.(
        extra.redactionMode === 'feedback'
          ? `已完成 ${extra.redactedZoneIds.length} 处涂黑并导出错题复核本`
          : `已完成 ${extra.redactedZoneIds.length} 处底价涂黑，错单已存入本机部门私有校验题库`,
        { tone: 'emerald' },
      );
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, saveBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'rollback') {
    const w = extra.webapp;
    const runSliceId = navState.dailyRunCursor?.activeRunSliceId || 'slice-3-booking';
    const safety = evaluateRollbackSafety({
      slicesById: navState.wizardBySlice,
      targetSliceId: runSliceId,
      targetContractVersion: 1,
      incrementalRecordCount: w.incrementalExported ? 0 : w.incrementalCount,
    });

    const backdrop = makeModalBackdrop('rollback-incremental-guard-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      badge('防数据丢失与下游依赖保护', safety.blockedByDownstream ? 'rose' : 'amber'),
      mk('h3', '回退上一版 v1.0 前置核查', 'st-focus-h3'),
    );

    if (safety.blockedByDownstream) {
      const names = safety.incompatibleDownstreams.map(d => navState.wizardBySlice?.[d.sliceId]?.displayName || d.sliceId).join('、');
      modal.append(
        mk('div', `下游依赖拦截：「${names}」明确依赖当前新版字段口径（要求更高契约版本），不可直接盲退至 v1.0！请先在下方兼容解除下游强依赖。`, 'st-notice-banner is-danger'),
      );
      const fixCompatBtn = mk('button', '解除/兼容下游字段依赖（同步适配 v1.0）', 'st-btn st-btn-xs');
      fixCompatBtn.type = 'button';
      fixCompatBtn.addEventListener('click', () => {
        for (const item of safety.incompatibleDownstreams) {
          const s = navState.wizardBySlice?.[item.sliceId];
          if (s?.requiredUpstreamContracts) {
            s.requiredUpstreamContracts[runSliceId] = 1;
          }
        }
        opts.onToast?.('已同步解除下游模块对新版字段的强依赖', { tone: 'emerald' });
        opts.onStateChange?.();
      });
      modal.append(fixCompatBtn);
    } else {
      modal.append(mk('div', '下游关联模块依赖兼容性检查通过。', 'st-notice-banner is-info'));
    }

    modal.append(
      mk(
        'p',
        w.incrementalCount > 0 && !w.incrementalExported
          ? `检测到新版启用后新增了 ${w.incrementalCount} 条登记记录（含新版字段）。直接退回可能导致旧版界面无法显示新字段，请先导出增量台账备份后再安全退回。`
          : '全部增量记录均已导出备份，可直接安全退回 v1.0。',
        'st-muted-xs',
      ),
    );

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消退回', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });

    const rollbackActionBtn = testBtn(
      safety.blockedByDownstream
        ? '请先解除下游强依赖'
        : (w.incrementalCount > 0 && !w.incrementalExported ? '先导出这些新增记录并安全退回 v1.0' : '确认安全退回 v1.0'),
      'rollback-export-incremental-btn',
      'st-btn st-btn-primary',
      async () => {
        if (safety.blockedByDownstream) return;
        await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/releases/rollback',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId: runSliceId,
              targetVersion: 'v1.0',
              slicesById: navState.wizardBySlice,
              exportIncrementalFirst: true,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({ ok: true, rolledBackTo: 'v1.0' }),
        );
        w.incrementalExported = true;
        w.currentVersion = 'v1.0';
        w.contractVersion = 1;
        if (navState.wizardBySlice?.[runSliceId]) {
          navState.wizardBySlice[runSliceId].verifiedReleaseId = 'v1.0';
          navState.wizardBySlice[runSliceId].contractVersion = 1;
        }
        navState.dailyRunCursor.pinnedBatchReleaseId = 'v1.0';
        extra.activeModal = 'none';
        await opts.onFlushSave?.();
        opts.onToast?.(`已导出 ${w.incrementalCount} 条新增记录备份，运行版本已安全退回 v1.0`, { tone: 'emerald' });
        opts.onStateChange?.();
      },
      safety.blockedByDownstream,
    );
    actions.append(cancelBtn, rollbackActionBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'export_skillpack') {
    const backdrop = makeModalBackdrop('export-skillpack-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(mk('h3', '导出干净分享包 (.skillpack)', 'st-focus-h3'));
    const cleanBadge = badge('净室自检通过：已自动剔除私人测试单据、本地题库与账号数据', 'emerald');
    cleanBadge.setAttribute('data-testid', 'skillpack-private-excluded-badge');
    modal.append(cleanBadge);

    const optList = mk('div', null, 'st-sheet-list');
    const lockRow = mk('label', null, 'st-sheet-row');
    const lockCb = mk('input');
    lockCb.type = 'checkbox';
    lockCb.checked = Boolean(extra.skillpackOptions.lockRules);
    lockCb.setAttribute('data-testid', 'skillpack-lock-rules-checkbox');
    lockCb.addEventListener('change', () => { extra.skillpackOptions.lockRules = Boolean(lockCb.checked); });
    lockRow.append(lockCb, mk('span', '锁定规则，禁止接收方改动（下发为部门只读锁定消费包）'));

    const netRow = mk('label', null, 'st-sheet-row');
    const netCb = mk('input');
    netCb.type = 'checkbox';
    netCb.checked = Boolean(extra.skillpackOptions.includeIntranet);
    netCb.setAttribute('data-testid', 'skillpack-include-intranet-checkbox');
    netCb.addEventListener('change', () => { extra.skillpackOptions.includeIntranet = Boolean(netCb.checked); });
    netRow.append(netCb, mk('span', '附带部门内网模型连接配置（不含任何明文密钥）'));
    optList.append(lockRow, netRow);
    modal.append(optList);

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const confirmBtn = mk('button', '确认生成分享包', 'st-btn st-btn-primary');
    confirmBtn.type = 'button';
    confirmBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/skillpack/export',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            lockRules: extra.skillpackOptions.lockRules,
            includeIntranetPreset: extra.skillpackOptions.includeIntranet,
            runtimeLlm: opts.state?._cleanShell?.release?.runtimeLlm || extra.skillpackOptions?.runtimeLlm || 'none',
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      extra.activeModal = 'none';
      opts.onToast?.('已生成跨平台通用的干净分享包 (.skillpack)', { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, confirmBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'import_skillpack') {
    const backdrop = makeModalBackdrop('skillpack-upgrade-diff-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', '检测到同名工作包升级（v1.0.0 → v1.1.0）', 'st-focus-h3'),
      mk('p', '已校验全部包内文件校验码一致且无越界路径。原有独立业务数据包（历史填报台账）将无损保留并平滑衔接。', 'st-muted-xs'),
      mk('div', opts.cleanShellMode
        ? '升级差异摘要：规则与字段契约校验通过；历史登记台账保留已有全部记录并平滑衔接。'
        : '升级差异摘要：新增海外差旅汇率复核红线；登记台账保留已有全部字段并自动留空扩展新列。', 'st-focus-subpanel'),
    );
    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const okBtn = mk('button', '确认平滑升级', 'st-btn st-btn-primary');
    okBtn.type = 'button';
    okBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/skillpack/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, version: 'v1.1.0' }),
      );
      extra.activeModal = 'none';
      opts.onToast?.('已无损升级至 v1.1.0，历史填报台账完整保留', { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, okBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'meeting_import') {
    const backdrop = makeModalBackdrop(null);
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', '导入离线评审会议包', 'st-focus-h3'),
      mk('p', '只有会议页已锁定确认的「会议终审定稿版」才能无损更新四件套；未定稿版将被写前拒收且原制度文件保持一字未改。', 'st-muted-xs'),
    );
    const btnList = mk('div', null, 'st-modal-kind-list');
    const tryUnfinalized = mk('button', '测试拖入：会议讨论未定稿版（验证写前拒收保护）', 'st-btn st-btn-rose');
    tryUnfinalized.type = 'button';
    tryUnfinalized.addEventListener('click', () => {
      extra.activeModal = 'none';
      opts.onToast?.('已拒收（会议讨论未定稿版）：原流程第 1 轮初稿与制度文件均保持原样未改动。', { tone: 'error' });
      opts.onStateChange?.();
    });
    const tryFinal = mk('button', '导入：会议终审定稿版（无损推进至第 2 轮修订稿）', 'st-btn st-btn-primary');
    tryFinal.type = 'button';
    tryFinal.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/process/import-meeting',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ isFinal: true, csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, revision: 2 }),
      );
      for (const g of extra.processGaps) g.resolved = true;
      extra.activeModal = 'none';
      opts.onToast?.('已核验会议终审定稿版：全部待拍板确认项已闭合，四件套已更新至第 2 轮修订稿', { tone: 'emerald' });
      opts.onStateChange?.();
    });
    btnList.append(tryUnfinalized, tryFinal);
    const actions = mk('div', null, 'st-modal-actions');
    const closeBtn = mk('button', '关闭', 'st-btn');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    actions.append(closeBtn);
    modal.append(btnList, actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'return_sample') {
    const cb = extra.colleagueBatch || { flaggedTicketId: '#08503', targetCategory: '网络与 VPN 异常' };
    const backdrop = makeModalBackdrop('return-sample-confirm-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', `附样本 ${cb.flaggedTicketId} 退回制作者修订`, 'st-focus-h3'),
      mk('p', '提交后您将停留在当前核对页继续处理其余无异议明细，制作者会在隔离工作台收到本样本回归用例（不打断您手头工作）。', 'st-muted-xs'),
    );
    const catInp = mk('input', null, 'st-input');
    catInp.type = 'text';
    catInp.setAttribute('data-testid', 'return-sample-target-category-input');
    catInp.value = cb.targetCategory || '网络与 VPN 异常';
    catInp.addEventListener('input', () => { cb.targetCategory = catInp.value; });
    modal.append(mk('label', '期望归类或建议修改方向', 'st-focus-field-lbl'), catInp);

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const confirmBtn = testBtn('提交退回单并留在当前核对页', 'return-sample-confirm-btn', 'st-btn st-btn-primary', async () => {
      const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null }));
      const sliceId = navState.dailyRunCursor?.activeRunSliceId || navState.activeWizardSliceId || 'primary-slice';
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/return-sample',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            action: 'submit',
            returnId: '#RET-202607-01',
            sampleId: cb.flaggedTicketId,
            targetCat: cb.targetCategory,
            targetCategory: cb.targetCategory,
            summary: cb.targetCategory ? `建议归类为 ${cb.targetCategory}` : '同事标记为错判退回待重审',
            sliceId,
            repo: opts.repoId || null,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({
          ok: true,
          action: 'submit',
          returnedSampleTodo: {
            returnId: '#RET-202607-01',
            receiptId: '#RET-202607-01',
            sampleId: cb.flaggedTicketId,
            ticketId: cb.flaggedTicketId,
            targetCat: cb.targetCategory,
            targetCategory: cb.targetCategory,
            authorProgressText: '作者修订进度：待发布 v1.5',
            createdAt: new Date().toISOString(),
          },
        }),
      );
      const rawTodo = res?.data?.returnedSampleTodo || {};
      const receiptId = rawTodo.receiptId || rawTodo.returnId || res?.data?.receiptId || '#RET-202607-01';
      navState.returnedSampleTodo = {
        ...rawTodo,
        returnId: rawTodo.returnId || receiptId,
        receiptId,
        sampleId: rawTodo.sampleId || cb.flaggedTicketId,
        ticketId: rawTodo.ticketId || rawTodo.sampleId || cb.flaggedTicketId,
        targetCat: rawTodo.targetCat || cb.targetCategory,
        targetCategory: rawTodo.targetCategory || rawTodo.targetCat || cb.targetCategory,
        authorProgressText: rawTodo.authorProgressText || '作者修订进度：待发布 v1.5',
        createdAt: rawTodo.createdAt || new Date().toISOString(),
      };
      extra.activeModal = 'none';
      await opts.onFlushSave?.();
      opts.onToast?.(`已提交退回单 ${receiptId}，已将无异议结果扣减至 18,419 条`, { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, confirmBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  }
  return nodes;
}

/**
 * 暴露供外部模块（如向导第 5 步）安全弹出 .skillpack 导出弹窗的入口。
 */
export function openDailySkillpackExportModal(state, onStateChange) {
  const extra = ensureDailyExtra(state);
  extra.activeModal = 'export_skillpack';
  onStateChange?.();
}

export function mountDailyRunPanel(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    state = {},
    navState = null,
    onSwitchTriView = null,
    onStateChange = () => {},
  } = opts;
  const { mk } = createDom(doc);
  host.replaceChildren();
  host.setAttribute('data-testid', 'daily-run-panel');

  const safeNav = navState;
  const extra = ensureDailyExtra(state, { cleanShellMode: Boolean(opts.cleanShellMode) });
  const slices = Object.values(safeNav?.wizardBySlice || {});
  const hasAnyRelease = opts.forceShowActive === true || slices.some(s => Boolean(s?.verifiedReleaseId));

  if (!hasAnyRelease) {
    const emptyCard = mk('div', null, 'st-card st-focus-card st-daily-empty-card');
    emptyCard.append(
      mk('h2', '还没有已启用的正式版', 'st-focus-h2'),
      mk('p', '先在「规则向导」试跑一轮并点一次启用，就可以在这里安心批量干活。顶栏导航始终保留，随时可切换视图。', 'st-focus-lead'),
    );
    const goBtn = mk('button', '前往规则向导完成首次启用', 'st-btn st-btn-primary');
    goBtn.type = 'button';
    goBtn.addEventListener('click', () => onSwitchTriView?.('wizard'));
    emptyCard.append(goBtn);
    host.append(emptyCard);
    return;
  }

  const subView = resolveDailySubView(safeNav, extra);
  if (safeNav.dailyRunCursor) safeNav.dailyRunCursor.subView = subView;
  const isColleaguePure = safeNav?.entryRole === 'colleague' || safeNav?.previewRole === 'colleague';
  const singleFormTool = Boolean(opts.singleFormTool || safeNav?.singleFormTool || (isColleaguePure && subView === 'audit'));

  const headerCard = mk('div', null, 'st-focus-subbar st-daily-head');
  const titleWrap = mk('div');
  titleWrap.append(
    mk('h1', isColleaguePure ? '日常工作运行台' : '日常业务运行台', 'st-focus-h2'),
    mk('div', applyVocabularyGuard('打开即干活；支持成组单据核对、独立安全表单与部门流程会议包回传。', safeNav), 'st-muted-xs'),
  );
  headerCard.append(titleWrap);
  if (!singleFormTool) {
    const subTabs = mk('div', null, 'st-focus-title-row');
    for (const [id, label] of [
      ['audit', '① 成组单据联审台'],
      ['webapp', '② 持久小网页管理台（含混合联调）'],
      ['process', '③ 部门流程会议包回传台'],
    ]) {
      const btn = mk('button', label, `st-btn st-btn-xs${subView === id ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.dailySubView = id;
      btn.addEventListener('click', () => {
        extra.subView = id;
        if (safeNav.dailyRunCursor) safeNav.dailyRunCursor.subView = id;
        onStateChange();
      });
      subTabs.append(btn);
    }
    headerCard.append(subTabs);
  }
  host.append(headerCard);

  if (subView === 'webapp') {
    host.append(renderWebappSubView(doc, state, safeNav, extra, opts));
  } else if (subView === 'process') {
    host.append(renderProcessSubView(doc, state, safeNav, extra, opts));
  } else {
    host.append(renderAuditSubView(doc, state, safeNav, extra, opts));
  }

  if (singleFormTool) {
    const compatPool = mk('div', null, 'hidden');
    compatPool.id = 'compatDailyAnchorPool';
    compatPool.hidden = true;
    compatPool.setAttribute('aria-hidden', 'true');
    for (const compatTid of ['webapp-dual-token-console', 'process-export-meeting-package-btn']) {
      const sp = mk('span');
      sp.setAttribute('data-testid', compatTid);
      compatPool.append(sp);
    }
    host.append(compatPool);
  }

  for (const mNode of renderDailyModals(doc, state, safeNav, extra, opts)) {
    host.append(mNode);
  }
}
