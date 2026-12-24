// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段②下游制品直接新建与单需求一键联动拆解（含双向边自动对称补齐与验证预检）

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { formatHumanStatus, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { state } from '../app/state-and-dom.mjs';
import { createDom } from './shared-dom.mjs';
import { normalizeRequirementsPayload } from './requirements-mod-shared.mjs';
import {
  CORE_LINK_DEFS,
  EXTENDED_LINK_DEFS,
  isLegalArtifactRelation,
  resolveExtendedLinkGroups,
  buildDownstreamLinksPayload,
} from './requirements-mod-downstream-links.mjs';
import { setActiveStage2Drawer } from './requirements-mod-drawer-host.mjs';
import { mergeOptimisticArtifactIntoPayload, scheduleBackgroundRepoRefresh } from '../app/repo-refresh.mjs';

const DECOMPOSE_TYPES = Object.freeze([
  ['user_story', t('requirements.user_story_ui_1732')],
  ['feature', t('requirements.feature')],
  ['scenario', t('requirements.acceptance_scenario')],
  ['decision', t('requirements.text_ui_1735')],
]);

export async function refreshLedgerAfterArtifactWrite(ctx, opts = {}) {
  ctx?.state?.docCache?.clear?.();
  ctx?.docCache?.clear?.();
  state?.docCache?.clear?.();
  const { rq, curRepoId, snap, apiJson, triggerLoadRequirements, onRefreshRepo } = ctx;
  if (opts.optimisticArtifact && rq?.dataByRepo?.[curRepoId]) {
    mergeOptimisticArtifactIntoPayload(rq.dataByRepo[curRepoId], opts.optimisticArtifact);
  }
  const runBackgroundRefresh = async () => {
    if (typeof apiJson === 'function') {
      const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
      if (fresh) rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, ctx.state?.snap || snap);
    } else {
      triggerLoadRequirements(true);
    }
    await onRefreshRepo?.();
  };
  await scheduleBackgroundRepoRefresh(`requirements-write:${curRepoId || 'default'}`, runBackgroundRefresh);
  return { scheduled: true, refreshed: true };
}

export function renderStage2DownstreamCreateCard(doc, ctx) {
  const {
    rq,
    payload,
    items,
    curRepoId,
    writable,
    apiPost,
    onToast,
    remountRequirementsIfActive,
  } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const previewBusy = Boolean(rq.downstreamPreviewBusy);
  const submitBusy = Boolean(rq.downstreamSubmitBusy);
  const artMeta = payload?.artifactMeta || null;
  const creatable = (artMeta?.creatableTypes || []).filter(c => c.type !== 'requirement');
  const existingByType = artMeta?.existingArtifactsByType || {};
  const form = rq.downstreamForm || (rq.downstreamForm = {
    type: 'feature',
    customId: '',
    title: '',
    status: 'active',
    summary: '',
    content: '',
    acceptanceCriteria: '',
    parentReqId: '',
    parentReqIds: [],
    featureId: '',
    featureIds: [],
    decisionId: '',
    decisionIds: [],
    scenarioId: '',
    scenarioIds: [],
    designId: '',
    designIds: [],
    specIds: [],
    autoLinkDesign: false,
  });
  if (!Array.isArray(form.parentReqIds)) {
    form.parentReqIds = form.parentReqId ? [form.parentReqId] : [];
  }
  if (!Array.isArray(form.decisionIds)) {
    form.decisionIds = form.decisionId ? [form.decisionId] : [];
  }
  if (!Array.isArray(form.scenarioIds)) {
    form.scenarioIds = form.scenarioId ? [form.scenarioId] : [];
  }
  if (!Array.isArray(form.featureIds)) {
    form.featureIds = form.featureId ? [form.featureId] : [];
  }
  if (!Array.isArray(form.designIds)) {
    form.designIds = form.designId ? [form.designId] : [];
  }
  const relationSnap = {
    ...(ctx.snap || {}),
    artifactMeta: artMeta,
    ...(artMeta?.relationFields ? { relationFields: artMeta.relationFields } : {}),
    ...(Array.isArray(artMeta?.allowedEdges) ? { allowedEdges: artMeta.allowedEdges } : {}),
  };
  const relationConfig = relationSnap.relationFields && typeof relationSnap.relationFields === 'object' ? relationSnap.relationFields : null;
  const isLegalLinkType = (formType, targetType) => {
    if (isLegalArtifactRelation(formType, targetType, relationSnap)) return true;
    if (targetType !== 'design') return false;
    return !relationConfig || !Object.hasOwn(relationConfig, 'design');
  };

  if (creatable.length > 0 && !creatable.some(c => c.type === form.type)) {
    form.type = creatable[0].type;
  }
  const typeMeta = creatable.find(c => c.type === form.type) || creatable[0] || null;
  const statuses = form.type === 'e2e_test'
    ? ['planned', 'active', 'done', 'deprecated']
    : (Array.isArray(typeMeta?.statuses) && typeMeta.statuses.length > 0
      ? typeMeta.statuses
      : ['active', 'planned', 'accepted', 'verified', 'done']);
  if (!statuses.includes(form.status)) {
    form.status = form.type === 'e2e_test' ? 'planned' : (statuses.includes('active') ? 'active' : statuses[0]);
  }
  const designItems = existingByType.design || [];

  const card = mk('section', null, 'st-card st-wb-panel-card st-downstream-create-card');
  card.setAttribute('data-testid', 'stage2-create-artifact-form');

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('h3', t('requirements.create_downstream_artifact_trace_relation'), 'st-wb-h3'),
    badge(writable ? t('requirements.save_auto_link_refresh_graph') : t('requirements.readonly_mode_generate_preview'), writable ? 'indigo' : 'amber'),
  );
  card.append(head);

  const row1 = mk('div', null, 'grid-2');
  const typeBox = mk('label', null, 'st-field');
  typeBox.append(mk('span', t('requirements.downstream_artifact'), 'st-field-label'));
  const typeSel = mk('select', null, 'st-select');
  typeSel.setAttribute('data-testid', 'downstream-type-select');
  if (creatable.length === 0 && rq.loadingByRepo?.[curRepoId]) {
    const loadingOpt = mk('option', t('requirements.in_progress_load_artifact'));
    loadingOpt.value = '';
    loadingOpt.disabled = true;
    loadingOpt.selected = true;
    typeSel.append(loadingOpt);
    typeSel.disabled = true;
  } else {
    for (const c of creatable) {
      const opt = mk('option', c.displayName || c.type);
      opt.value = c.type;
      if (c.type === form.type) opt.selected = true;
      typeSel.append(opt);
    }
  }
  typeSel.addEventListener('change', () => {
    const nextType = typeSel.value;
    const drawerBody = doc.querySelector?.('.st-stage2-drawer-body');
    const prevScrollTop = drawerBody?.scrollTop || rq._stage2DrawerScrollTop || 0;
    rq._stage2DrawerScrollTop = prevScrollTop;
    const removedLabels = [];
    for (const def of [...CORE_LINK_DEFS, ...EXTENDED_LINK_DEFS]) {
      if (isLegalLinkType(nextType, def.type)) continue;
      let hadSelection = false;
      for (const key of [...new Set([def.formField, def.linksKey, ...(def.aliases || [])].filter(Boolean))]) {
        if (Array.isArray(form[key]) && form[key].length > 0) { form[key] = []; hadSelection = true; }
        else if (typeof form[key] === 'string' && form[key]) { form[key] = ''; hadSelection = true; }
      }
      if (def.legacyField && form[def.legacyField]) { form[def.legacyField] = ''; hadSelection = true; }
      if (hadSelection) { removedLabels.push(def.label); if (def.type === 'design') form.autoLinkDesign = false; }
    }
    form.type = nextType;
    rq.downstreamLinkNotice = removedLabels.length > 0
      ? t('requirements.link_filtered_removed_notice', { count: removedLabels.length, labels: formatList(removedLabels) })
      : null;
    rq.downstreamPreview = null;
    remountRequirementsIfActive();
    const nextBody = doc.querySelector?.('.st-stage2-drawer-body');
    if (nextBody && prevScrollTop > 0) nextBody.scrollTop = prevScrollTop;
  });
  typeBox.append(typeSel);

  const stBox = mk('label', null, 'st-field');
  stBox.append(mk('span', t('requirements.status_ui_2698'), 'st-field-label'));
  const stSel = mk('select', null, 'st-select');
  stSel.setAttribute('data-testid', 'downstream-status-select');
  for (const sv of statuses) {
    const opt = mk('option', formatHumanStatus(sv) || sv);
    opt.value = sv;
    if (sv === form.status) opt.selected = true;
    stSel.append(opt);
  }
  stSel.addEventListener('change', () => {
    form.status = stSel.value;
    rq.downstreamPreview = null;
  });
  stBox.append(stSel);
  row1.append(typeBox, stBox);

  const row2 = mk('div', null, 'grid-2');
  const titleBox = mk('label', null, 'st-field');
  titleBox.append(mk('span', t('requirements.artifact_title'), 'st-field-label'));
  const titleInp = mk('input', null, 'st-input');
  titleInp.value = form.title || '';
  titleInp.placeholder = t('requirements.export_structured_validate_report');
  titleInp.setAttribute('data-testid', 'downstream-title-input');
  titleInp.addEventListener('input', () => { form.title = titleInp.value; rq.downstreamPreview = null; });
  titleBox.append(titleInp);

  const idBox = mk('label', null, 'st-field');
  idBox.append(mk('span', t('requirements.custom_id_leave_blank_auto'), 'st-field-label'));
  const idInp = mk('input', null, 'st-input');
  idInp.value = form.customId || '';
  idInp.placeholder = typeMeta?.nextAutoId ? t('requirements.leave_blank_typemeta_nextautoid', { next_auto_id: typeMeta.nextAutoId }) : t('requirements.leave_blank_auto_generate');
  idInp.setAttribute('data-testid', 'downstream-id-input');
  idInp.addEventListener('input', () => { form.customId = idInp.value; rq.downstreamPreview = null; });
  idBox.append(idInp);
  row2.append(titleBox, idBox);

  const rowLinks = mk('div', null, 'grid-2');
  const mkRefSelect = (labelTxt, testId, list, currentVal, onChange, emptyTxt = t('requirements.link_ui_2704')) => {
    const box = mk('label', null, 'st-field');
    box.append(mk('span', labelTxt, 'st-field-label'));
    const sel = mk('select', null, 'st-select');
    sel.setAttribute('data-testid', testId);
    const noneOpt = mk('option', emptyTxt);
    noneOpt.value = '';
    sel.append(noneOpt);
    for (const it of list) {
      const id = it.id || it.code || '';
      if (!id) continue;
      const human = humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || id;
      const opt = mk('option', human);
      opt.value = id;
      opt.title = `${human} (${id})`;
      if (currentVal === id) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    box.append(sel);
    return box;
  };

  const mkMultiRefPicker = (labelTxt, testId, list, selectedArr, onChange) => {
    const box = mk('div', null, 'st-field');
    const selectedSet = new Set(Array.isArray(selectedArr) ? selectedArr.filter(Boolean) : []);
    const countSpan = mk('span', selectedSet.size > 0 ? t('requirements.selected_selectedset_size_items', { size: selectedSet.size }) : t('requirements.unselected'), 'st-muted-xs st-tabular');
    const lblRow = mk('div', null, 'st-focus-card-head');
    lblRow.append(mk('span', labelTxt, 'st-field-label'), countSpan);
    const picker = mk('div', null, 'st-multi-ref-picker');
    picker.setAttribute('data-testid', testId);
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', labelTxt);
    if (!list || list.length === 0) {
      picker.append(mk('span', t('requirements.current_none_optional_link_item'), 'st-muted-xs'));
    } else {
      for (const it of list) {
        const id = it.id || it.code || '';
        if (!id) continue;
        const human = humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || id;
        const lbl = mk('label', null, 'st-checkbox-pill');
        lbl.title = `${human} (${id})`;
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.value = id;
        cb.checked = selectedSet.has(id);
        cb.dataset.refId = id;
        cb.setAttribute('data-testid', `${testId}-opt-${id}`);
        cb.addEventListener('change', () => {
          if (cb.checked) selectedSet.add(id);
          else selectedSet.delete(id);
          const next = [...selectedSet];
          countSpan.textContent = next.length > 0 ? t('requirements.selected_next_length_items', { length: next.length }) : t('requirements.unselected');
          onChange(next);
        });
        lbl.append(cb, mk('span', `${id}：${human}`));
        picker.append(lbl);
      }
    }
    box.append(lblRow, picker);
    return box;
  };

  const emptyRelNames = [];
  const populatedRelBoxes = [];
  const relItemsForDef = def => (def.type === 'requirement' ? items : (existingByType[def.type] || []));
  const makeDefPicker = (def, list) => mkMultiRefPicker(def.label, def.testId, list, form[def.formField] || [], nextIds => {
    form[def.formField] = nextIds;
    if (def.legacyField) form[def.legacyField] = nextIds[0] || '';
    if (def.type === 'design') form.autoLinkDesign = nextIds.length > 0;
    rq.downstreamPreview = null;
  });
  for (const def of CORE_LINK_DEFS) {
    const list = relItemsForDef(def);
    if (def.type !== 'requirement' && !isLegalLinkType(form.type, def.type)) continue;
    if (list.length === 0 && def.type !== 'requirement') { emptyRelNames.push(def.label); continue; }
    populatedRelBoxes.push(makeDefPicker(def, list));
  }
  const extendedGroups = resolveExtendedLinkGroups({
    formType: form.type,
    snap: relationSnap,
    nodesByType: existingByType,
  });
  let moreLinksFold = null;
  if (extendedGroups.length > 0) {
    moreLinksFold = mk('details', null, 'st-page-diagnostics-fold');
    moreLinksFold.setAttribute('data-testid', 'downstream-more-links-fold');
    moreLinksFold.setAttribute('data-preserve-key', 'downstream-more-links-fold');
    moreLinksFold.append(mk('summary', t('requirements.more_link_contract_upstream_node_extendedgroups_length', { length: extendedGroups.length })));
    for (const group of extendedGroups) {
      const field = group.formField;
      if (!Array.isArray(form[field])) {
        const inherited = [field, ...(group.aliases || [])].flatMap(k => (Array.isArray(form[k]) ? form[k] : [])).filter(Boolean);
        form[field] = [...new Set(inherited)];
      }
      moreLinksFold.append(makeDefPicker(group, group.items));
    }
  }
  const relGrid = mk('div', null, populatedRelBoxes.length > 1 ? 'grid-2' : 'st-focus-stack');
  for (const b of populatedRelBoxes) relGrid.append(b);
  const emptyRelSummary = emptyRelNames.length > 0
    ? mk(
        'div',
        emptyRelNames.length >= 2
          ? t('requirements.emptyrelnames_join_none_item', { join: formatList(emptyRelNames) })
          : t('requirements.current_repo_none_link_emptyrelnames_0', { empty_rel_names: emptyRelNames[0] }),
        'st-muted-xs st-empty-rel-summary',
      )
    : null;
  if (emptyRelSummary) emptyRelSummary.setAttribute('data-testid', 'downstream-empty-relations-summary');
  const filteredLinksNotice = rq.downstreamLinkNotice
    ? (() => {
        const note = mk('div', rq.downstreamLinkNotice, 'st-notice-banner is-warn');
        note.setAttribute('data-testid', 'downstream-link-filter-notice');
        return note;
      })()
    : null;

  const isDecisionType = form.type === 'decision';
  const summaryBox = mk('label', null, 'st-field');
  summaryBox.append(mk('span', isDecisionType ? t('requirements.summary_optional') : t('requirements.summary_optional_ui_2715'), 'st-field-label'));
  const summaryInp = mk('input', null, 'st-input');
  summaryInp.value = form.summary || '';
  summaryInp.placeholder = isDecisionType
    ? t('requirements.reason_leave_blank_auto_generate_conclusion')
    : t('requirements.artifact_boundary_review');
  summaryInp.setAttribute('data-testid', 'downstream-summary-input');
  summaryInp.addEventListener('input', () => { form.summary = summaryInp.value; rq.downstreamPreview = null; });
  summaryBox.append(summaryInp);

  const contentBox = mk('label', null, 'st-field');
  contentBox.append(mk('span', isDecisionType ? t('requirements.conclusion_body') : t('requirements.capability_body_acceptance_condition'), 'st-field-label'));
  const contentTa = mk('textarea', null, 'st-textarea');
  contentTa.rows = 2;
  contentTa.value = form.content || '';
  contentTa.placeholder = isDecisionType
    ? t('requirements.input_proposal_constraint_conclusion_write_conclusion_write')
    : t('requirements.input_note_trigger_step_leave_blank_title_generate_standard_template_body');
  contentTa.setAttribute('data-testid', 'downstream-content-input');
  contentTa.addEventListener('input', () => { form.content = contentTa.value; });
  contentBox.append(contentTa);

  card.append(
    row1,
    row2,
    ...(filteredLinksNotice ? [filteredLinksNotice] : []),
    summaryBox,
    relGrid,
    ...(emptyRelSummary ? [emptyRelSummary] : []),
    ...(moreLinksFold ? [moreLinksFold] : []),
    contentBox,
  );

  if (typeMeta?.idPattern || typeMeta?.nextAutoId) {
    const ruleDet = mk('details', null, 'st-page-diagnostics-fold');
    ruleDet.setAttribute('data-preserve-key', 'downstream-id-rule-fold');
    ruleDet.append(mk('summary', t('requirements.id_save_dir_preview')));
    const b = mk('div', null, 'st-page-diagnostics-body');
    b.append(mk('div', t('requirements.downstream_type_meta_line', { dir: typeMeta?.dirBase || 'artifacts', next: typeMeta?.nextAutoId || '-', pattern: typeMeta?.idPattern || t('requirements.downstream_type_meta_default_pattern') }), 'st-muted-xs st-tabular'));
    ruleDet.append(b);
    card.append(ruleDet);
  }

  const buildArtifactPayload = () => {
    const { links, autoLinkDesign } = buildDownstreamLinksPayload(form);
    return {
      type: form.type,
      customId: form.customId?.trim() || undefined,
      title: form.title?.trim(),
      status: form.status || 'active',
      summary: form.summary?.trim() || undefined,
      content: form.content?.trim() || undefined,
      autoLinkDesign,
      links,
    };
  };

  if (rq.downstreamPreview?.files?.length > 0) {
    const pvDet = mk('details', null, 'st-page-diagnostics-fold');
    pvDet.setAttribute('data-testid', 'downstream-preview-details');
    pvDet.setAttribute('data-preserve-key', 'downstream-preview-details');
    pvDet.open = true;
    pvDet.append(mk('summary', t('requirements.link_preview_add_rq_downstreampreview_createdcount_copies_rq_downstreampreview_updatedlinkscount_copies_rq', { created_count: rq.downstreamPreview.createdCount, updated_links_count: rq.downstreamPreview.updatedLinksCount, length: rq.downstreamPreview.validationIssues?.length || 0 })));
    const pvBody = mk('div', null, 'st-page-diagnostics-body');
    for (const f of rq.downstreamPreview.files) {
      pvBody.append(mk('div', f.action === 'create'
        ? t('requirements.downstream_file_created', { id: f.id, path: f.path })
        : t('requirements.downstream_file_backfilled', { id: f.id, path: f.path }), 'st-muted-xs st-tabular'));
    }
    const pvIssues = Array.isArray(rq.downstreamPreview.validationIssues) ? rq.downstreamPreview.validationIssues : [];
    const severityOf = iss => String(
      typeof iss === 'object' && iss ? (iss.severity || '') : '',
    ).trim().toLowerCase();
    const isNonBlocking = iss => {
      const sev = severityOf(iss);
      return sev === 'warning' || sev === 'info';
    };
    const issueText = iss => (
      typeof iss === 'string'
        ? iss
        : (iss?.message || iss?.code || JSON.stringify(iss))
    );
    const blockingIssues = pvIssues.filter(iss => !isNonBlocking(iss));
    const warningIssues = pvIssues.filter(isNonBlocking);
    if (blockingIssues.length > 0) {
      const blockingBox = mk('div', null, 'st-page-diagnostics-body');
      blockingBox.setAttribute('data-testid', 'downstream-preview-blocking-issues');
      blockingBox.setAttribute('role', 'alert');
      for (const iss of blockingIssues) {
        const code = typeof iss === 'object' && iss?.code ? `[${iss.code}] ` : '';
        blockingBox.append(mk('div', t('requirements.graph_blocking_code_issuetext_iss', { code: code, issue_text: issueText(iss) }), 'st-muted-xs'));
      }
      pvBody.append(blockingBox);
    }
    if (warningIssues.length > 0) {
      const warnGroups = new Map();
      for (const iss of warningIssues) {
        const code = String((typeof iss === 'object' && iss?.code) || 'WARNING').trim() || 'WARNING';
        const group = warnGroups.get(code) || { code, count: 0, samples: [] };
        group.count += 1;
        if (group.samples.length < 3) group.samples.push(issueText(iss));
        warnGroups.set(code, group);
      }
      const warnFold = mk('details', null, 'st-page-diagnostics-fold');
      warnFold.setAttribute('data-testid', 'downstream-preview-warnings-fold');
      warnFold.append(mk('summary', t('requirements.blocking_warning_total_warningissues_length_items_warngroups_size_default', { length: warningIssues.length, size: warnGroups.size })));
      const warnBody = mk('div', null, 'st-page-diagnostics-body');
      for (const group of warnGroups.values()) {
        const sampleText = group.samples.length > 0 ? t('requirements.group_samples_join', { join: group.samples.join('；') }) : '';
        warnBody.append(mk('div', `${group.code} ×${group.count}${sampleText}`, 'st-muted-xs'));
      }
      warnFold.append(warnBody);
      pvBody.append(warnFold);
    }
    pvDet.append(pvBody);
    card.append(pvDet);
  }

  if (rq.downstreamError) {
    card.append(mk('div', rq.downstreamError, 'st-notice-banner is-warn'));
  }

  const actRow = mk('div', null, 'st-wb-action-bar');
  actRow.append(
    testBtn(
      previewBusy ? t('requirements.preview_running') : t('requirements.preview_id_link'),
      'downstream-preview-btn',
      previewBusy ? 'st-btn is-loading' : 'st-btn',
      async () => {
        if (!form.title?.trim()) {
          rq.downstreamError = t('requirements.artifact_title_ui_2730');
          remountRequirementsIfActive();
          return;
        }
        if (typeof apiPost !== 'function') return;
        rq.downstreamPreviewBusy = true;
        rq.downstreamBusy = true;
        rq.downstreamError = null;
        remountRequirementsIfActive();
        try {
          rq.downstreamPreview = await apiPost('/api/studio/artifacts/draft-preview', {
            repo: curRepoId,
            artifacts: [buildArtifactPayload()],
          });
        } catch (err) {
          rq.downstreamError = resolveServerMessage(err, 'requirements.link_preview_failed');
        } finally {
          rq.downstreamPreviewBusy = false;
          rq.downstreamBusy = Boolean(rq.downstreamSubmitBusy);
          remountRequirementsIfActive();
        }
      },
      previewBusy || submitBusy,
    ),
    testBtn(
      submitBusy ? t('requirements.text_ui_2732') : t('requirements.confirm_link'),
      'downstream-submit-btn',
      submitBusy ? 'st-btn st-btn-emerald is-loading' : 'st-btn st-btn-emerald',
      async () => {
        if (!form.title?.trim()) {
          rq.downstreamError = t('requirements.artifact_title_ui_2730');
          remountRequirementsIfActive();
          return;
        }
        if (typeof apiPost !== 'function') return;
        rq.downstreamSubmitBusy = true;
        rq.downstreamBusy = true;
        rq.downstreamError = null;
        remountRequirementsIfActive();
        try {
          const submitted = buildArtifactPayload();
          const res = await apiPost('/api/studio/artifacts/create', {
            repo: curRepoId,
            artifact: submitted,
          });
          if (res?.code === 'READONLY_HANDOFF_REQUIRED') {
            rq.downstreamPreview = res.preview || null;
            onToast?.(t('requirements.current_readonly_mode_generated_downstream_artifact_preview'), { tone: 'amber' });
          } else {
            const newItem = res?.created?.[0] || null;
            const newId = newItem?.id || '';
            const targetReviewUid = newItem?.reviewUid || newItem?.uid || '';
            const optimisticArtifact = newItem
              ? { ...newItem, links: submitted.links || {} }
              : { id: submitted.customId || '', type: submitted.type, title: submitted.title, status: submitted.status, links: submitted.links || {} };
            form.title = '';
            form.customId = '';
            form.summary = '';
            form.content = '';
            form.parentReqId = '';
            form.parentReqIds = [];
            form.featureId = '';
            form.featureIds = [];
            form.decisionId = '';
            form.decisionIds = [];
            form.scenarioId = '';
            form.scenarioIds = [];
            form.designId = '';
            form.designIds = [];
            form.specIds = [];
            form.autoLinkDesign = false;
            for (const def of [...CORE_LINK_DEFS, ...EXTENDED_LINK_DEFS]) {
              if (Array.isArray(form[def.formField])) form[def.formField] = [];
              for (const alias of def.aliases || []) {
                if (Array.isArray(form[alias])) form[alias] = [];
              }
            }
            rq.downstreamPreview = null;
            rq.downstreamPreviewBusy = false;
            rq.downstreamSubmitBusy = false;
            rq.downstreamBusy = false;
            setActiveStage2Drawer(rq, null);
            if (optimisticArtifact.id) mergeOptimisticArtifactIntoPayload(rq.dataByRepo?.[curRepoId], optimisticArtifact);
            onToast?.(
              t('requirements.downstream_artifact_newid_auto_traceability_link', { new_id: newId ? ` ${newId}` : '' }),
              {
                tone: 'emerald',
                ...(targetReviewUid && typeof ctx.onOpenReviewArtifact === 'function'
                  ? { actionLabel: t('requirements.go_item_by_item_review'), onAction: () => ctx.onOpenReviewArtifact(targetReviewUid) }
                  : {}),
              },
            );
            remountRequirementsIfActive();
            void refreshLedgerAfterArtifactWrite(ctx, { optimisticArtifact });
            return;
          }
        } catch (err) {
          rq.downstreamError = resolveServerMessage(err, 'requirements.downstream_artifact_failed');
          onToast?.(rq.downstreamError, { tone: 'warn' });
        } finally {
          rq.downstreamPreviewBusy = false;
          rq.downstreamSubmitBusy = false;
          rq.downstreamBusy = false;
          remountRequirementsIfActive();
        }
      },
      !writable || submitBusy || previewBusy,
    ),
    testBtn(t('requirements.collapse'), 'downstream-cancel-btn', 'st-btn', () => {
      setActiveStage2Drawer(rq, null);
      remountRequirementsIfActive();
    }),
  );
  card.append(actRow);
  return card;
}

export function renderReqDecomposeInlinePanel(doc, req, reqHumanTitle, ctx) {
  const { rq, payload, curRepoId, writable, apiPost, onToast, remountRequirementsIfActive } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const reqId = req.id || req.reqId || '';
  const creatableSet = new Set((payload?.artifactMeta?.creatableTypes || []).map(c => c.type));
  const designItems = payload?.artifactMeta?.existingArtifactsByType?.design || [];
  const profileCtx = ctx.profileContext
    || ctx.snap?.profileContext
    || ctx.state?.snap?.profileContext
    || payload?.profileContext
    || ctx.state?.profileContext
    || state?.snap?.profileContext
    || null;
  const enabledTypes = Array.isArray(profileCtx?.enabledTypes) ? profileCtx.enabledTypes : null;
  const disabledTypes = new Set(Array.isArray(profileCtx?.disabledTypes) ? profileCtx.disabledTypes : []);
  const specEnabledByProfile = enabledTypes && enabledTypes.length > 0
    ? enabledTypes.includes('spec')
    : (creatableSet.size === 0 || creatableSet.has('spec'));
  const specAvailable = !disabledTypes.has('spec') && specEnabledByProfile;
  const decomposeTypeOptions = specAvailable && !DECOMPOSE_TYPES.some(([k]) => k === 'spec')
    ? [...DECOMPOSE_TYPES, ['spec', t('requirements.spec')]]
    : [...DECOMPOSE_TYPES];

  const draftState = rq.decomposeDraftByReqId[reqId] || (rq.decomposeDraftByReqId[reqId] = {
    includeTypes: decomposeTypeOptions
      .map(([k]) => k)
      .filter(k => (k === 'spec' ? specAvailable : (creatableSet.size === 0 || creatableSet.has(k)))),
    initialStatus: 'active',
    linkDesignId: designItems[0]?.id || '',
    preview: null,
    selected: [],
    error: null,
  });
  const busy = Boolean(rq.decomposeBusyByReqId?.[reqId]);

  const panel = mk('div', null, 'st-wb-subcard st-req-decompose-panel');
  panel.setAttribute('data-testid', 'req-decompose-panel');
  panel.dataset.reqId = reqId;
  panel.title = `${reqHumanTitle} (${reqId})`;

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', t('requirements.reqhumantitle_downstream_traceability_artifact', { req_human_title: reqHumanTitle })),
    badge(draftState.preview ? t('requirements.draftstate_selected_filter_boolean_length_items', { filter: draftState.selected.filter(Boolean).length }) : t('requirements.requirement_generate'), draftState.preview ? 'emerald' : 'indigo'),
  );
  panel.append(head);

  const cfgRow = mk('div', null, 'st-graph-controls');
  for (const [tKey, tLabel] of decomposeTypeOptions) {
    if (tKey === 'spec') {
      if (!specAvailable) continue;
    } else if (creatableSet.size > 0 && !creatableSet.has(tKey)) continue;
    const lbl = mk('label', null, 'st-checkbox-pill');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.checked = draftState.includeTypes.includes(tKey);
    cb.setAttribute('data-testid', `decompose-type-check-${tKey}`);
    cb.addEventListener('change', () => {
      if (cb.checked && !draftState.includeTypes.includes(tKey)) draftState.includeTypes.push(tKey);
      else if (!cb.checked) draftState.includeTypes = draftState.includeTypes.filter(x => x !== tKey);
    });
    lbl.append(cb, mk('span', tLabel));
    cfgRow.append(lbl);
  }
  panel.append(cfgRow);

  const runDecomposePreview = async mode => {
    if (typeof apiPost !== 'function' || busy || draftState.includeTypes.length === 0) return;
    rq.decomposeBusyByReqId[reqId] = true;
    draftState.error = null;
    remountRequirementsIfActive();
    try {
      const res = await apiPost('/api/studio/requirements/decompose', {
        repo: curRepoId,
        reqId,
        mode,
        includeTypes: draftState.includeTypes,
        linkDesignIds: draftState.linkDesignId ? [draftState.linkDesignId] : [],
        initialStatus: draftState.initialStatus || 'active',
        apply: false,
      });
      draftState.preview = res;
      draftState.selected = (res?.draft?.artifacts || []).map(() => true);
    } catch (err) {
      draftState.error = resolveServerMessage(err, 'requirements.generate_downstream_failed');
    } finally {
      rq.decomposeBusyByReqId[reqId] = false;
      remountRequirementsIfActive();
    }
  };

  const genRow = mk('div', null, 'st-graph-controls');
  genRow.append(
    testBtn(
      busy ? t('requirements.generate') : t('requirements.prefill_downstream_drafts_count', { count: draftState.includeTypes.length }),
      'req-decompose-template-btn',
      'st-btn st-btn-xs',
      () => { void runDecomposePreview('template'); },
      busy || draftState.includeTypes.length === 0,
    ),
  );
  const agentBtn = testBtn(
    busy ? t('requirements.agent') : t('requirements.controlled_agent_generate_downstream'),
    'req-decompose-agent-btn',
    'st-btn st-btn-xs',
    () => { void runDecomposePreview('agent'); },
    !writable || busy || draftState.includeTypes.length === 0,
  );
  agentBtn.setAttribute('data-dispatch', 'exec');
  genRow.append(agentBtn);
  panel.append(genRow);

  if (draftState.error) {
    panel.append(mk('div', draftState.error, 'st-notice-banner is-warn'));
  }

  const artifacts = draftState.preview?.draft?.artifacts || [];
  if (artifacts.length > 0) {
    const list = mk('div', null, 'st-focus-stack');
    artifacts.forEach((art, idx) => {
      const row = mk('div', null, 'st-draft-item-row');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(draftState.selected[idx]);
      cb.addEventListener('change', () => { draftState.selected[idx] = cb.checked; remountRequirementsIfActive(); });
      const labelTxt = decomposeTypeOptions.find(([k]) => k === art.type)?.[1]
        || DECOMPOSE_TYPES.find(([k]) => k === art.type)?.[1]
        || art.type;
      const kindSpan = mk('span', labelTxt, 'st-badge st-badge-zinc');
      const inp = mk('input', null, 'st-input st-draft-title-input');
      inp.value = art.title || '';
      inp.setAttribute('data-testid', `decompose-draft-title-${idx}`);
      inp.addEventListener('input', () => { art.title = inp.value; });
      row.append(cb, kindSpan, inp);
      list.append(row);
    });
    panel.append(list);

    const detFiles = mk('details', null, 'st-page-diagnostics-fold');
    detFiles.setAttribute('data-preserve-key', `decompose-files-${reqId}`);
    detFiles.append(mk('summary', t('requirements.preview_write_file_add_draftstate_preview_createdcount_artifacts_length_copies_draftstate_preview', { created_count: draftState.preview.createdCount || artifacts.length, updated_links_count: draftState.preview.updatedLinksCount || 0 })));
    const body = mk('div', null, 'st-page-diagnostics-body');
    for (const f of draftState.preview.files || []) {
      body.append(mk('div', f.action === 'create'
          ? t('requirements.downstream_file_created', { id: f.id, path: f.path })
          : t('requirements.decompose_file_updated', { id: f.id, path: f.path }), 'st-muted-xs st-tabular'));
    }
    detFiles.append(body);
    panel.append(detFiles);

    const applyAct = mk('div', null, 'st-graph-controls');
    applyAct.append(
      testBtn(
        busy ? t('requirements.persist') : t('requirements.confirm_auto'),
        'req-decompose-apply-btn',
        'st-btn st-btn-emerald st-btn-xs',
        async () => {
          const chosen = artifacts.filter((_, i) => Boolean(draftState.selected[i]));
          if (typeof apiPost !== 'function' || !writable || busy || chosen.length === 0) return;
          rq.decomposeBusyByReqId[reqId] = true;
          draftState.error = null;
          remountRequirementsIfActive();
          try {
            const res = await apiPost('/api/studio/artifacts/apply-draft', {
              repo: curRepoId,
              draft: { artifacts: chosen },
            });
            if (res?.code === 'READONLY_HANDOFF_REQUIRED') {
              draftState.error = resolveServerMessage(res, 'requirements.readonly_mode_none_persist');
            } else {
              rq.decomposeOpenReqId = null;
              delete rq.decomposeDraftByReqId[reqId];
              await refreshLedgerAfterArtifactWrite(ctx);
              onToast?.(t('requirements.reqhumantitle_res_created_length_copies_downstream_artifact_link', { req_human_title: reqHumanTitle, res: (res.created || []).length }), { tone: 'emerald' });
            }
          } catch (err) {
            draftState.error = resolveServerMessage(err, 'requirements.apply_failed');
          } finally {
            rq.decomposeBusyByReqId[reqId] = false;
            remountRequirementsIfActive();
          }
        },
        !writable || busy,
      ),
      testBtn(t('requirements.collapse_ui_2752'), `req-decompose-close-${reqId}`, 'st-btn st-btn-xs', () => {
        rq.decomposeOpenReqId = null;
        remountRequirementsIfActive();
      }),
    );
    panel.append(applyAct);
  }
  return panel;
}
