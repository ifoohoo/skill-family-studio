// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// 阶段②受控需求原位编辑表单（支持摘要重算保留 <=/>=）与已有下游制品通用编辑正门

import { t, resolveServerMessage } from '../../i18n.mjs';
import { formatHumanStatus, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { refreshLedgerAfterArtifactWrite } from './requirements-mod-downstream.mjs';
import { setActiveStage2Drawer } from './requirements-mod-drawer-host.mjs';
import { mergeOptimisticArtifactIntoPayload, mergeOptimisticRequirementIntoPayload } from '../app/repo-refresh.mjs';
import {
  renderBusinessRelationMultiPicker,
  resolveRelationFieldMeta,
} from './requirements-mod-relation-picker.mjs';

function dispositionOptions() {
  return [
    ['retained', t('requirements.retained')],
    ['deferred', t('requirements.deferred_execute')],
    ['merged', t('requirements.merged')],
    ['abandoned', t('requirements.discard')],
  ];
}

function makeField(mk, labelText, control) {
  const box = mk('label', null, 'st-field');
  box.append(mk('span', labelText, 'st-field-label'), control);
  return box;
}

/**
 * 渲染需求台账详情行内的“编辑需求与摘要”表单，写入 /api/studio/requirements/update 并刷新台账。
 */
export function renderRequirementInlineEditForm(doc, req, ctx) {
  const { rq, payload, curRepoId, writable, apiPost, onToast, remountRequirementsIfActive } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const reqId = req.id || req.reqId || '';

  rq.reqEditFormById = rq.reqEditFormById || {};
  const allowedStatuses = Array.isArray(payload?.artifactMeta?.allowedStatuses) && payload.artifactMeta.allowedStatuses.length > 0
    ? payload.artifactMeta.allowedStatuses
    : ['planned', 'active', 'draft', 'verified', 'accepted', 'done'];

  const initialTitle = String(req.title || '');
  const initialStatus = String(req.status || allowedStatuses[0] || 'planned');
  const initialDisposition = String(req.disposition || 'retained');
  const initialRawQuote = String(req.rawQuote || req.quote || '');
  const initialProblemContext = String(req.problemContext || '');
  const initialExpectedOutcome = String(req.expectedOutcome || '');
  const initialOpenQuestionsText = Array.isArray(req.openQuestions) ? req.openQuestions.join('\n') : '';

  const form = rq.reqEditFormById[reqId] || (rq.reqEditFormById[reqId] = {
    title: initialTitle,
    summary: String(req.summary || ''),
    status: initialStatus,
    disposition: initialDisposition,
    rawQuote: initialRawQuote,
    problemContext: initialProblemContext,
    expectedOutcome: initialExpectedOutcome,
    openQuestionsText: initialOpenQuestionsText,
    busy: false,
    error: null,
  });

  const panel = mk('div', null, 'st-wb-subcard st-wb-section-stack');
  panel.setAttribute('data-testid', 'req-inline-edit-panel');

  const hdr = mk('div', null, 'st-focus-card-head');
  hdr.append(
    mk('strong', t('requirements.edit_requirement_summary_reqid', { req_id: reqId })),
    badge(writable ? t('requirements.controlled_sync_refresh_version_lock') : t('requirements.readonly_preview_mode'), writable ? 'indigo' : 'amber'),
  );
  panel.append(hdr);

  const rowTop = mk('div', null, 'grid-2');
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.value = form.title;
  titleInp.setAttribute('data-testid', 'req-edit-title-input');
  titleInp.addEventListener('input', () => { form.title = titleInp.value; });

  const statusSel = mk('select', null, 'st-select');
  statusSel.setAttribute('data-testid', 'req-edit-status-select');
  const stChoices = allowedStatuses.includes(form.status) ? allowedStatuses : [form.status, ...allowedStatuses];
  for (const sv of stChoices) {
    const opt = mk('option', formatHumanStatus(sv) || sv);
    opt.value = sv;
    if (sv === form.status) opt.selected = true;
    statusSel.append(opt);
  }
  statusSel.addEventListener('change', () => { form.status = statusSel.value; });
  rowTop.append(makeField(mk, t('requirements.requirement_title'), titleInp), makeField(mk, t('requirements.status_ui_2767'), statusSel));
  panel.append(rowTop);

  const rowMeta = mk('div', null, 'grid-2');
  const sumInp = mk('input', null, 'st-input');
  sumInp.type = 'text';
  sumInp.value = form.summary;
  sumInp.placeholder = t('requirements.retained_leave_blank_button_result_auto');
  sumInp.setAttribute('data-testid', 'req-edit-summary-input');
  sumInp.addEventListener('input', () => { form.summary = sumInp.value; });

  const dispSel = mk('select', null, 'st-select');
  dispSel.setAttribute('data-testid', 'req-edit-disposition-select');
  for (const [dv, dl] of dispositionOptions()) {
    const opt = mk('option', dl);
    opt.value = dv;
    if (dv === form.disposition) opt.selected = true;
    dispSel.append(opt);
  }
  dispSel.addEventListener('change', () => { form.disposition = dispSel.value; });
  rowMeta.append(makeField(mk, t('requirements.summary_retained'), sumInp), makeField(mk, t('requirements.places_ui_2770'), dispSel));
  panel.append(rowMeta);

  const quoteTa = mk('textarea', null, 'st-textarea');
  quoteTa.rows = 2;
  quoteTa.value = form.rawQuote;
  quoteTa.setAttribute('data-testid', 'req-edit-rawquote-input');
  quoteTa.addEventListener('input', () => { form.rawQuote = quoteTa.value; });

  const ctxTa = mk('textarea', null, 'st-textarea');
  ctxTa.rows = 2;
  ctxTa.value = form.problemContext;
  ctxTa.setAttribute('data-testid', 'req-edit-context-input');
  ctxTa.addEventListener('input', () => { form.problemContext = ctxTa.value; });

  const outTa = mk('textarea', null, 'st-textarea');
  outTa.rows = 3;
  outTa.value = form.expectedOutcome;
  outTa.setAttribute('data-testid', 'req-edit-outcome-input');
  outTa.addEventListener('input', () => { form.expectedOutcome = outTa.value; });

  const qTa = mk('textarea', null, 'st-textarea');
  qTa.rows = 2;
  qTa.value = form.openQuestionsText;
  qTa.placeholder = t('requirements.row_items_none_leave_blank');
  qTa.setAttribute('data-testid', 'req-edit-questions-input');
  qTa.addEventListener('input', () => { form.openQuestionsText = qTa.value; });

  panel.append(
    makeField(mk, t('requirements.original_user_quote'), quoteTa),
    makeField(mk, t('requirements.places_ui_2773'), ctxTa),
    makeField(mk, t('requirements.acceptance_baseline'), outTa),
    makeField(mk, t('requirements.pending_confirm_ui_2775'), qTa),
  );

  if (form.error) {
    panel.append(mk('div', form.error, 'st-notice-banner is-warn'));
  }

  const submitReqUpdate = async (rebuildSummary = false) => {
    if (form.busy || typeof apiPost !== 'function') return;
    form.busy = true;
    form.error = null;
    remountRequirementsIfActive();
    try {
      const bodyPayload = {
        repo: curRepoId,
        reqId,
        title: form.title,
        summary: rebuildSummary ? undefined : form.summary,
        rebuildSummary,
        status: form.status,
        disposition: form.disposition,
      };
      if (form.rawQuote !== initialRawQuote) bodyPayload.rawQuote = form.rawQuote;
      if (form.problemContext !== initialProblemContext) bodyPayload.problemContext = form.problemContext;
      if (form.expectedOutcome !== initialExpectedOutcome) bodyPayload.expectedOutcome = form.expectedOutcome;
      if (form.openQuestionsText !== initialOpenQuestionsText) {
        bodyPayload.openQuestions = String(form.openQuestionsText || '')
          .split('\n')
          .map(s => s.trim())
          .filter(Boolean);
      }
      const res = await apiPost('/api/studio/requirements/update', bodyPayload);
      if (res?.ok === false) {
        form.error = resolveServerMessage(res, 'requirements.current_generate_preview_write_repo');
        onToast?.(form.error, { tone: 'warn' });
      } else {
        if (res?.updated?.summary !== undefined) form.summary = res.updated.summary;
        const optimisticReq = {
          id: reqId,
          title: form.title,
          status: form.status,
          disposition: form.disposition,
          summary: form.summary,
          quote: form.rawQuote,
          rawQuote: form.rawQuote,
          problemContext: form.problemContext,
          expectedOutcome: form.expectedOutcome,
          openQuestions: String(form.openQuestionsText || '').split('\n').map(s => s.trim()).filter(Boolean),
        };
        mergeOptimisticRequirementIntoPayload(rq.dataByRepo?.[curRepoId], optimisticReq);
        delete rq.reqEditFormById[reqId];
        rq.editOpenReqId = null;
        void refreshLedgerAfterArtifactWrite(ctx);
        onToast?.(t('requirements.saved_requirement_reqid_body_summary_revision', { req_id: reqId }), { tone: 'emerald' });
      }
    } catch (err) {
      form.error = resolveServerMessage(err, 'requirements.requirement_save_failed');
      onToast?.(form.error, { tone: 'warn' });
    } finally {
      form.busy = false;
      remountRequirementsIfActive();
    }
  };

  const actRow = mk('div', null, 'st-graph-controls');
  actRow.append(
    testBtn(form.busy ? t('requirements.in_progress_save') : t('requirements.save_requirement_revision_refresh_version_lock'), 'req-edit-save-btn', 'st-btn st-btn-emerald st-btn-xs', () => {
      void submitReqUpdate(false);
    }, form.busy || !writable),
    testBtn(t('requirements.result_summary_save'), 'req-edit-recompute-summary-btn', 'st-btn st-btn-xs', () => {
      void submitReqUpdate(true);
    }, form.busy || !writable),
    testBtn(t('common.action.cancel'), 'req-edit-cancel-btn', 'st-btn st-btn-xs', () => {
      rq.editOpenReqId = null;
      delete rq.reqEditFormById[reqId];
      remountRequirementsIfActive();
    }),
  );
  panel.append(actRow);
  return panel;
}

/**
 * 渲染阶段②已有制品通用编辑器：支持编辑 US / Feature / Scenario / Decision / Design / 契约 / Skill 正文、状态与关联边。
 */
export function renderDownstreamArtifactEditorCard(doc, ctx) {
  const { rq, payload, curRepoId, writable, apiJson, apiPost, onToast, remountRequirementsIfActive } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const existingByType = payload?.artifactMeta?.existingArtifactsByType || {};

  const SKIP_EDIT_TYPES = new Set(['implementation', 'test', 'code']);
  const orderedTypeList = (payload?.artifactMeta?.creatableTypes || [])
    .map(c => c.type)
    .filter(t => !SKIP_EDIT_TYPES.has(t));
  const allTypes = [
    ...orderedTypeList,
    ...Object.keys(existingByType).filter(t => !SKIP_EDIT_TYPES.has(t) && !orderedTypeList.includes(t)),
  ];

  const isEditableMdItem = item => Boolean(item && (item.id || item.uid) && String(item.path || '').endsWith('.md'));
  const dedupeEditableList = (typeName, rawList) => {
    const filtered = (rawList || []).filter(isEditableMdItem);
    if (typeName !== 'e2e_test') return filtered;
    const seenPaths = new Set();
    return filtered.filter(it => {
      if (seenPaths.has(it.path)) return false;
      seenPaths.add(it.path);
      return true;
    });
  };
  const allNodes = [];
  for (const typeName of allTypes) {
    for (const item of dedupeEditableList(typeName, existingByType[typeName])) {
      allNodes.push(item);
    }
  }

  const card = mk('section', null, 'st-card st-wb-panel-card st-wb-section-stack');
  card.setAttribute('data-testid', 'stage2-edit-artifact-form');

  const hdr = mk('div', null, 'st-focus-card-head');
  hdr.append(
    mk('h3', t('requirements.edit_downstream_managed_artifact_body_status_link'), 'st-wb-h3'),
    badge(writable ? t('requirements.controlled_graph_validate_auto_refresh_version_lock') : t('requirements.readonly_mode'), writable ? 'indigo' : 'amber'),
  );
  card.append(hdr);

  if (allNodes.length === 0) {
    const emptyMsg = rq.loadingByRepo?.[curRepoId]
      ? t('requirements.in_progress_load_register_managed_markdown_artifact_column')
      : t('requirements.current_repo_none_register_managed_markdown_artifact_add_requirement_create_downstream_artifact');
    card.append(mk('div', emptyMsg, 'st-muted-xs'));
    card.append(testBtn(t('requirements.collapse'), 'artifact-edit-close-btn', 'st-btn st-btn-xs', () => {
      setActiveStage2Drawer(rq, null);
      remountRequirementsIfActive();
    }));
    return card;
  }

  if (!rq.editingArtifactTarget) {
    const first = allNodes[0];
    rq.editingArtifactTarget = first.uid || first.id;
  }
  const selectedTarget = String(rq.editingArtifactTarget || '');

  const pickerRow = mk('div', null, 'st-graph-controls st-drawer-picker-row');
  const targetSel = mk('select', null, 'st-select st-drawer-title-select');
  targetSel.setAttribute('data-testid', 'artifact-edit-target-select');
  for (const typeName of allTypes) {
    const list = dedupeEditableList(typeName, existingByType[typeName]);
    if (list.length === 0) continue;
    const og = doc.createElement('optgroup');
    const cMeta = (payload?.artifactMeta?.creatableTypes || []).find(c => c.type === typeName);
    og.label = cMeta?.displayName || typeName;
    for (const it of list) {
      const val = it.uid || it.id;
      const displayId = typeName === 'e2e_test' && String(it.id || '').includes(':') ? String(it.id).split(':')[0] : it.id;
      const opt = mk('option', `${displayId} - ${humanizeDocumentBaseTitle(it.path || '', it.title || '') || it.title || displayId}`);
      opt.value = val;
      if (val === selectedTarget || it.id === selectedTarget || it.path === selectedTarget) {
        opt.selected = true;
      }
      og.append(opt);
    }
    targetSel.append(og);
  }
  targetSel.addEventListener('change', () => {
    rq.editingArtifactTarget = targetSel.value;
    rq.loadedArtifactEdit = null;
    rq.artifactEditError = null;
    remountRequirementsIfActive();
  });
  pickerRow.append(targetSel);

  const loaded = rq.loadedArtifactEdit;
  const matchesLoaded = loaded && (
    loaded.targetKey === selectedTarget
    || loaded.uid === selectedTarget
    || loaded.id === selectedTarget
    || loaded.path === selectedTarget
  );

  const selectedNode = allNodes.find(n => (
    (n.uid && n.uid === selectedTarget) || (n.id && n.id === selectedTarget) || (n.path && n.path === selectedTarget)
  )) || null;
  if (!matchesLoaded && !rq.loadingArtifactEdit && typeof apiJson === 'function') {
    rq.loadingArtifactEdit = true;
    rq.artifactEditError = null;
    const readQs = new URLSearchParams({
      repo: curRepoId,
      target: selectedTarget,
      includeMeta: '0',
      ...(selectedNode?.path ? { path: selectedNode.path } : {}),
    });
    void apiJson(`/api/studio/artifacts/read?${readQs.toString()}`)
      .then(res => {
        if (res && res.ok !== false) {
          rq.loadedArtifactEdit = {
            targetKey: selectedTarget,
            ...res,
            form: {
              title: String(res.title || ''),
              status: String(res.status || 'active'),
              summary: String(res.summary || ''),
              body: String(res.body || ''),
              relations: Object.fromEntries(
                Object.entries(res.relations || {}).map(([k, arr]) => [k, Array.isArray(arr) ? arr.join(', ') : String(arr || '')]),
              ),
              busy: false,
            },
          };
        } else {
          rq.artifactEditError = resolveServerMessage(res, 'requirements.read_artifact_failed');
        }
      })
      .catch(err => {
        rq.artifactEditError = resolveServerMessage(err, 'requirements.read_artifact_failed');
      })
      .finally(() => {
        rq.loadingArtifactEdit = false;
        remountRequirementsIfActive();
      });
  }

  pickerRow.append(testBtn(t('requirements.collapse'), 'artifact-edit-close-btn', 'st-btn st-btn-xs', () => {
    setActiveStage2Drawer(rq, null);
    remountRequirementsIfActive();
  }));
  card.append(pickerRow);

  if (rq.loadingArtifactEdit) {
    card.append(mk('div', t('requirements.in_progress_load_artifact_selectedtarget', { selected_target: selectedTarget }), 'st-muted-xs'));
    return card;
  }
  if (rq.artifactEditError) {
    card.append(mk('div', rq.artifactEditError, 'st-notice-banner is-warn'));
    return card;
  }
  if (!matchesLoaded) {
    card.append(mk('div', t('requirements.select_edit_artifact_item'), 'st-muted-xs'));
    return card;
  }

  const form = rq.loadedArtifactEdit.form;
  card.append(mk('div', t('requirements.file_path_loaded_path_id_loaded_id_loaded_typelabel_loaded_type', { path: loaded.path, id: loaded.id, type_label: loaded.typeLabel || loaded.type }), 'st-muted-xs st-tabular'));

  const rowTop = mk('div', null, 'grid-2');
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.value = form.title;
  titleInp.setAttribute('data-testid', 'artifact-edit-title-input');
  titleInp.addEventListener('input', () => { form.title = titleInp.value; });

  const statusSel = mk('select', null, 'st-select');
  statusSel.setAttribute('data-testid', 'artifact-edit-status-select');
  const stChoices = Array.isArray(loaded.allowedStatuses) && loaded.allowedStatuses.length > 0
    ? loaded.allowedStatuses
    : ['active', 'planned', 'draft', 'verified', 'accepted'];
  const effectiveStChoices = stChoices.includes(form.status) ? stChoices : [form.status, ...stChoices];
  for (const sv of effectiveStChoices) {
    const opt = mk('option', formatHumanStatus(sv) || sv);
    opt.value = sv;
    if (sv === form.status) opt.selected = true;
    statusSel.append(opt);
  }
  statusSel.addEventListener('change', () => { form.status = statusSel.value; });
  rowTop.append(makeField(mk, t('requirements.artifact_title_ui_2791'), titleInp), makeField(mk, t('requirements.status_ui_2767'), statusSel));
  card.append(rowTop);

  const sumInp = mk('input', null, 'st-input');
  sumInp.type = 'text';
  sumInp.value = form.summary;
  sumInp.placeholder = t('requirements.optional_update_summary');
  sumInp.setAttribute('data-testid', 'artifact-edit-summary-input');
  sumInp.addEventListener('input', () => { form.summary = sumInp.value; });
  card.append(makeField(mk, t('requirements.summary_optional_ui_2715'), sumInp));

  const relFields = Array.isArray(loaded.relationFields) ? loaded.relationFields : [];
  if (relFields.length > 0) {
    const relGrid = mk('div', null, 'grid-2');
    for (const rf of relFields) {
      const meta = resolveRelationFieldMeta(rf, payload?.artifactMeta);
      relGrid.append(renderBusinessRelationMultiPicker(doc, {
        fieldName: rf,
        label: meta.label,
        valueText: form.relations[rf] || '',
        candidates: meta.candidates,
        writable,
        onChange: nextVal => { form.relations[rf] = nextVal; },
      }));
    }
    card.append(relGrid);
  }

  const bodyTa = mk('textarea', null, 'st-textarea');
  bodyTa.rows = 8;
  bodyTa.value = form.body;
  bodyTa.setAttribute('data-testid', 'artifact-edit-body-input');
  bodyTa.addEventListener('input', () => { form.body = bodyTa.value; });
  card.append(makeField(mk, t('requirements.artifact_body_markdown'), bodyTa));

  if (rq.artifactEditSaveMsg) {
    card.append(mk('div', rq.artifactEditSaveMsg, 'st-notice-banner'));
  }

  const saveRow = mk('div', null, 'st-graph-controls');
  saveRow.append(
    testBtn(form.busy ? t('requirements.in_progress_save') : t('requirements.save_artifact_revision_refresh_trace_lock'), 'artifact-edit-save-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      if (form.busy || typeof apiPost !== 'function') return;
      form.busy = true;
      rq.artifactEditSaveMsg = null;
      remountRequirementsIfActive();
      try {
        const res = await apiPost('/api/studio/artifacts/update', {
          repo: curRepoId,
          target: loaded.uid || loaded.id,
          path: loaded.path,
          title: form.title,
          status: form.status,
          summary: form.summary,
          relations: form.relations,
          body: form.body,
        });
        if (res?.ok === false) {
          rq.artifactEditSaveMsg = resolveServerMessage(res, 'requirements.readonly_mode_change_file');
        } else {
          const updatedId = res?.updated?.id || loaded.id || '';
          const optimisticArtifact = {
            id: updatedId,
            uid: res?.updated?.uid || loaded.uid || `${loaded.type}:${updatedId}`,
            type: loaded.type || res?.updated?.type,
            title: form.title,
            status: form.status,
            path: loaded.path,
            typeLabel: loaded.typeLabel || loaded.type,
            summary: form.summary,
          };
          mergeOptimisticArtifactIntoPayload(rq.dataByRepo?.[curRepoId], optimisticArtifact);
          const revInfo = res?.updatedLinksCount > 0 ? t('requirements.synced_update_res_updatedlinkscount_copies_link_artifact', { updated_links_count: res.updatedLinksCount }) : '';
          const warnInfo = res?.validation?.errorCount > 0 || res?.validation?.warningCount > 0
            ? t('requirements.graph_check_res_validation_errorcount_error_res_validation_warningcount_warning_revinfo', { error_count: res.validation.errorCount, warning_count: res.validation.warningCount, rev_info: revInfo })
            : t('requirements.graph_validate_pass_refresh_version_lock_revinfo', { rev_info: revInfo });
          rq.artifactEditSaveMsg = t('requirements.saved_res_updated_id_loaded_id_warninfo', { id: updatedId, warn_info: warnInfo });
          void refreshLedgerAfterArtifactWrite(ctx, { optimisticArtifact });
          return;
        }
      } catch (err) {
        rq.artifactEditSaveMsg = resolveServerMessage(err, 'requirements.save_failed');
      } finally {
        form.busy = false;
        remountRequirementsIfActive();
      }
    }, form.busy || !writable),
  );
  card.append(saveRow);
  return card;
}
