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
// 日常运行台共享常量、状态初始化、DOM 构造器与子视图路由

export const DEFAULT_AUDIT_DOC_PAGES = Object.freeze([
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

export const DEFAULT_AUDIT_FINDINGS = Object.freeze([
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

export const DEFAULT_REDACTION_ZONES = Object.freeze([
  { id: 'rz-price', label: '协议进货底价', secretSample: '¥820.00 / 晚', placeholder: '已涂黑协议底价' },
  { id: 'rz-discount', label: '大客户返点折扣', secretSample: '内部协议 6.8 折（返点 12%）', placeholder: '已涂黑折扣比例' },
]);

export const DEFAULT_WEBAPP_RECORDS = Object.freeze([
  { code: 'REC-0921', user: '王敏（本人）', item: '3F 东区会议室 + 无线投屏器', status: '使用中', mine: true },
  { code: 'REC-0920', user: '张强（财务部）', item: '4K 录像机套装', status: '已归还', mine: false },
  { code: 'REC-0919', user: '李娜（研发部）', item: '5F 培训大厅', status: '已完成', mine: false },
]);

export const DEFAULT_PROCESS_GAPS = Object.freeze([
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

export const SANDBOX_WEBAPP_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><style>:root{--fs-12:12px;--r-sm:6px;}</style></head><body style="font-family:sans-serif;padding:16px;background:#FBFBFA;color:#1F2326;">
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

export function createDom(doc) {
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

export const CLEAN_PROJECT_AUDIT_DOC_PAGES = Object.freeze([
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

export const CLEAN_PROJECT_AUDIT_FINDINGS = Object.freeze([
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

export function getDefaultFetch(fetchFn) {
  if (typeof fetchFn === 'function') return fetchFn;
  if (typeof fetch === 'function') return fetch.bind(globalThis);
  return async () => ({ status: 404, json: async () => null });
}

export function ensureDailyExtra(state, { cleanShellMode = false } = {}) {
  if (!state._dailyExtra || Boolean(state._dailyExtra.cleanShellMode) !== Boolean(cleanShellMode)) {
    state._dailyExtra = createInitialDailyRunExtraState({ cleanShellMode });
  }
  return state._dailyExtra;
}

export function resolveDailySubView(navState, extra) {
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

/**
 * 暴露供外部模块（如向导第 5 步）安全弹出 .skillpack 导出弹窗的入口。
 */
export function openDailySkillpackExportModal(state, onStateChange) {
  const extra = ensureDailyExtra(state);
  extra.activeModal = 'export_skillpack';
  onStateChange?.();
}
