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

import { t } from '../../i18n.mjs';
export const DEFAULT_AUDIT_DOC_PAGES = Object.freeze([
  {
    key: 'pdf-p1',
    get label() { return t('release.invoice_pdf_page_1'); },
    get title() { return t('release.invoice_code_031002600111'); },
    get meta() { return t('release.invoice_date_2026_11_18_buyer'); },
    lines: [
      { id: null, get text() { return t('release.item_name_hotel_3'); } },
      { id: 'anchor-f1', get text() { return t('release.total_with_tax_1_620_00_540_00'); }, anchorId: 'anchor-f1' },
    ],
  },
  {
    key: 'pdf-p2',
    get label() { return t('release.invoice_pdf_page_2'); },
    get title() { return t('release.taxi_invoice_attachment_page'); },
    get meta() { return t('release.attachment_verify_e_invoice_itinerary'); },
    lines: [
      { id: 'anchor-f2', get text() { return t('release.sequential_no_8841201_no_8841202_total_380_00'); }, anchorId: 'anchor-f2' },
      { id: null, get text() { return t('release.note_e_invoice_itinerary'); } },
    ],
  },
  {
    key: 'xlsx-main',
    get label() { return t('release.expense_main_sheet_cell_locate'); },
    get title() { return t('release.x_2026_11_travel_expense_summary_main_sheet'); },
    get meta() { return t('release.main_sheet_amount_details_check'); },
    tableRows: [
      { cell: 'D12', get subject() { return t('release.hotel_fee'); }, amount: '¥1,620.00', anchorId: null },
      { cell: 'D13', get subject() { return t('release.local_transport_sequential_tear_off_ticket'); }, amount: '¥380.00', anchorId: null },
      { cell: 'D14', get subject() { return t('release.flight_change_fee'); }, amount: '¥1,240.00', anchorId: 'anchor-f3' },
    ],
  },
]);
export const DEFAULT_AUDIT_FINDINGS = Object.freeze([
  {
    id: 'f-1',
    get title() { return t('release.hotel_540_standard_500'); },
    severity: 'amber',
    get label() { return t('release.pending_special_approval'); },
    page: 'pdf-p1',
    anchorId: 'anchor-f1',
  },
  {
    id: 'f-2',
    get title() { return t('release.taxi_sequential_tear_off_ticket_2_charts_total_380_e_invoice_itinerary'); },
    severity: 'rose',
    get label() { return t('release.missing_proof'); },
    page: 'pdf-p2',
    anchorId: 'anchor-f2',
  },
  {
    id: 'f-3',
    get title() { return t('release.flight_change_fee_1_240_confirm_exempt_ok_condition'); },
    severity: 'emerald',
    get label() { return t('release.compliant_exempt'); },
    page: 'xlsx-main',
    anchorId: 'anchor-f3',
  },
]);
export const DEFAULT_REDACTION_ZONES = Object.freeze([
  { id: 'rz-price', get label() { return t('release.protocol_price'); }, get secretSample() { return t('release.daily_secret_price_sample'); }, get placeholder() { return t('release.redact_protocol_price'); } },
  { id: 'rz-discount', get label() { return t('release.text_ui_3600'); }, get secretSample() { return t('release.internal_protocol_6_8_12'); }, get placeholder() { return t('release.redact'); } },
]);
export const DEFAULT_WEBAPP_RECORDS = Object.freeze([
  { code: 'REC-0921', get user() { return t('release.text_ui_3603'); }, get item() { return t('release.x_3f_meeting_none_screen_cast'); }, get status() { return t('release.in_use'); }, mine: true },
  { code: 'REC-0920', get user() { return t('release.charts'); }, get item() { return t('release.x_4k_suite'); }, get status() { return t('release.returned'); }, mine: false },
  { code: 'REC-0919', get user() { return t('release.text_ui_3609'); }, get item() { return t('release.x_5f'); }, get status() { return t('release.completed'); }, mine: false },
]);
export const DEFAULT_PROCESS_GAPS = Object.freeze([
  {
    id: 'gap-1',
    get codeLabel() { return t('release.to_confirm_01'); },
    get title() { return t('release.amount_5_ceo_batch'); },
    get source() { return t('release.x_4_2_item_approval_explicit'); },
    resolved: false,
  },
  {
    id: 'gap-2',
    get codeLabel() { return t('release.to_confirm_02'); },
    get title() { return t('release.review'); },
    get source() { return t('release.process_branch_fallback_rule'); },
    resolved: false,
  },
]);
export const SANDBOX_WEBAPP_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><style>:root{--fs-12:12px;--r-sm:6px;}</style></head><body style="font-family:sans-serif;padding:16px;background:#FBFBFA;color:#1F2326;">
  <h3 style="margin-top:0;">${t('release.daily_sandbox_webapp_heading')}</h3>
  <p style="font-size:var(--fs-12);color:#787774;">${t('release.daily_sandbox_webapp_desc')}</p>
  <div style="display:grid;gap:8px;max-width:340px;">
    <input placeholder="${t('release.daily_sandbox_webapp_name_placeholder')}" style="padding:7px;border:1px solid #D6D5CF;border-radius:var(--r-sm);" />
    <input placeholder="${t('release.daily_sandbox_webapp_room_placeholder')}" style="padding:7px;border:1px solid #D6D5CF;border-radius:var(--r-sm);" />
    <button type="button" id="subPreviewSubmitBtn" style="padding:8px;background:#111;color:#fff;border:none;border-radius:var(--r-sm);cursor:pointer;">${t('release.daily_sandbox_webapp_submit')}</button>
    <div id="subPreviewMsg" style="font-size:var(--fs-12);color:#346538;"></div>
  </div>
  <script>document.getElementById('subPreviewSubmitBtn')?.addEventListener('click',function(){var el=document.getElementById('subPreviewMsg');if(el)el.textContent=${JSON.stringify(t('release.daily_sandbox_webapp_success'))};});</script>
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
    get label() { return t('release.attachment_source_page_1'); },
    get title() { return t('release.current_batch_input_file_preview_page_1'); },
    get meta() { return t('release.local_isolated_read_support_anchor_highlight_locate'); },
    lines: [
      { id: null, get text() { return t('release.input_material_completed_structured_segment_parse'); } },
      { id: 'anchor-f1', get text() { return t('release.hit_rule_verify_anchor_1_constraint_condition_manual_confirm'); }, anchorId: 'anchor-f1' },
    ],
  },
  {
    key: 'pdf-p2',
    get label() { return t('release.attachment_source_page_2'); },
    get title() { return t('release.supplementary_proof_verify_page'); },
    get meta() { return t('release.attachment_integrity_check'); },
    lines: [
      { id: 'anchor-f2', get text() { return t('release.hit_rule_verify_anchor_2_missing_suite_attachment_note'); }, anchorId: 'anchor-f2' },
      { id: null, get text() { return t('release.support_manual_supplement_note_release_reject'); } },
    ],
  },
  {
    key: 'xlsx-main',
    get label() { return t('release.summary_main_sheet_cell_locate'); },
    get title() { return t('release.current_batch_structured_summary_sheet'); },
    get meta() { return t('release.field_details_rule_hit_reconcile'); },
    tableRows: [
      { cell: 'B02', get subject() { return t('release.main_business_record_a'); }, get amount() { return t('release.pending_review_ui_3330'); }, anchorId: null },
      { cell: 'B03', get subject() { return t('release.main_business_record_b'); }, get amount() { return t('release.missing_attachment'); }, anchorId: null },
      { cell: 'B04', get subject() { return t('release.main_business_record_c_waiver_basis'); }, get amount() { return t('release.exempt_ok'); }, anchorId: 'anchor-f3' },
    ],
  },
]);
export const CLEAN_PROJECT_AUDIT_FINDINGS = Object.freeze([
  {
    id: 'f-1',
    get title() { return t('release.rule_check_item_1_key_metric_exceed_normal_threshold_manual_review_confirm'); },
    severity: 'amber',
    get label() { return t('release.pending_review_confirm'); },
    page: 'pdf-p1',
    anchorId: 'anchor-f1',
  },
  {
    id: 'f-2',
    get title() { return t('release.rule_check_item_2_related_evidence_complete_supplement_return'); },
    severity: 'rose',
    get label() { return t('release.missing_evidence'); },
    page: 'pdf-p2',
    anchorId: 'anchor-f2',
  },
  {
    id: 'f-3',
    get title() { return t('release.rule_check_item_3_valid_exemption_note_release_standard'); },
    severity: 'emerald',
    get label() { return t('release.compliant_release'); },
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
          flaggedTicketId: t('release.sample_1'),
          targetCategory: t('release.manual_review_waiver_release'),
          manualOverrideDone: false,
          returnModalOpen: false,
        }
      : {
          totalRows: 18420,
          flaggedTicketId: '#08503',
          targetCategory: t('release.network_vpn_error'),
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
