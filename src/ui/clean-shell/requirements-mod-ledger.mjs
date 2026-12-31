// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 需求台账四列表格、原地筛选刷新、详情展开、处置编辑与诊断折叠区
import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { applyReadOnlyLockToButton, computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  ensureCleanShellState,
  resolveReqTargetDisplay,
  syncRepoRequirementCountFromPayload,
} from './state-and-tree.mjs';
import { appActions } from '../app/state-and-dom.mjs';
import {
  DISPOSITION_META,
  SATISFACTION_META, appendRequirementDetailReviewFields, renderRequirementLedgerToolbarActions,
  normalizeRequirementsPayload,
  humanizeRequirementReaderTitle,
  resolveRequirementEmptyExtractAction,
} from './requirements-mod-shared.mjs';
import { renderRequirementsCreateForm, renderRequirementsInboxPanel } from './requirements-mod-create-form.mjs';
import {
  renderReqDecomposeInlinePanel,
  renderStage2DownstreamCreateCard,
} from './requirements-mod-downstream.mjs';
import {
  renderDownstreamArtifactEditorCard,
  renderRequirementInlineEditForm,
} from './requirements-mod-edit.mjs';
import {
  mountStage2DualModeDrawer,
  renderRequirementQuoteCell,
  resolveActiveStage2Drawer,
  setActiveStage2Drawer,
} from './requirements-mod-drawer-host.mjs';
import { renderLedgerAdvancedEditMenu } from './requirements-mod-relation-picker.mjs';
import { renderRequirementAlignmentInlineControl } from './requirements-mod-alignment.mjs';
export function renderRequirementsLedgerSection(doc, {
  state,
  opts,
  rq,
  curRepoId,
  snap,
  writable,
  isUnconfRepo,
  payload,
  items,
  counts,
  apiJson,
  apiPost,
  onToast,
  onCopyText,
  onRefreshRepo,
  triggerLoadRequirements,
  remountRequirementsIfActive,
  primaryCanvas,
  wrap,
}) {
  const { mk, badge, testBtn } = createDom(doc);

  // Subview 1: Ledger CRUD + Dedup + Disposition (toolbar fused directly atop #req-ledger-table inside tblCard)
  const toolbar = mk('div', null, 'st-lc-matrix-toolbar st-req-ledger-toolbar');
  const leftTools = mk('div', null, 'st-graph-controls');
  const filterInp = mk('input', null, 'st-input');
  filterInp.type = 'search';
  filterInp.style.maxWidth = '280px';
  filterInp.placeholder = t('requirements.requirement_name_quote');
  filterInp.value = rq.filterQuery || '';
  const reqTotalCount = Array.isArray(payload?.requirements)
    ? payload.requirements.length
    : (Array.isArray(payload?.items) ? payload.items.length : 0);
  filterInp.hidden = reqTotalCount === 0 && !rq.filterQuery && !rq.loadingByRepo?.[curRepoId];
  filterInp.setAttribute('data-testid', 'req-filter-input');
  filterInp.setAttribute('data-preserve-focus', 'req-filter-input');
  leftTools.append(filterInp);

  const statusSeg = mk('div', null, 'st-segmented-control');
  const statusBtns = new Map();
  for (const [stKey, stLbl] of [
    ['all', t('requirements.all')],
    ['retained', t('requirements.retained')],
    ['deferred', t('requirements.deferred')],
    ['merged', t('requirements.merged_ui_2802')],
    ['abandoned', t('requirements.discard')],
  ]) {
    const sb = mk('button', stLbl, `st-seg-btn${rq.statusFilter === stKey ? ' is-active' : ''}`);
    sb.type = 'button';
    statusBtns.set(stKey, sb);
    statusSeg.append(sb);
  }
  leftTools.append(statusSeg);
  toolbar.append(leftTools, renderRequirementLedgerToolbarActions(doc, { opts, state, rq, curRepoId, writable, triggerLoadRequirements, remountRequirementsIfActive, payload, snap, apiPost, onToast, onRefreshRepo }));
  const activeDrawerKind = !isUnconfRepo ? resolveActiveStage2Drawer(rq) : null;
  const advEditMenu = renderLedgerAdvancedEditMenu(doc, {
    state, rq, writable, isUnconfRepo, activeDrawerKind, hideCreateAction: true,
    artifactMetaConfigured: payload?.artifactMeta?.configured !== false,
    onToggleCreate: () => { rq.createFormOpen = !rq.createFormOpen; remountRequirementsIfActive(); },
    onToggleDownstream: () => {
      setActiveStage2Drawer(rq, activeDrawerKind === 'create' ? null : 'create', 'stage2-open-downstream-btn');
      rq.downstreamError = null;
      remountRequirementsIfActive();
    },
    onToggleEdit: () => {
      setActiveStage2Drawer(rq, activeDrawerKind === 'edit' ? null : 'edit', 'stage2-open-artifact-edit-btn');
      rq.artifactEditSaveMsg = null;
      remountRequirementsIfActive();
    },
  });
  if (advEditMenu) toolbar.append(advEditMenu);
  const downstreamCtx = {
    rq,
    payload,
    items,
    curRepoId,
    snap,
    writable,
    apiJson,
    apiPost,
    onToast,
    onRefreshRepo,
    triggerLoadRequirements,
    remountRequirementsIfActive,
    onOpenReviewArtifact: targetUid => {
      if (!targetUid) return;
      state._reviewUserSelected = true;
      state.selectedUid = targetUid;
      state.activeDocumentId = targetUid;
      state.selectedAnchor = null;
      rq.subView = 'review';
      remountRequirementsIfActive();
    },
  };
  if (rq.createFormOpen) {
    primaryCanvas.append(renderRequirementsCreateForm(doc, {
      rq,
      payload,
      curRepoId,
      snap,
      writable,
      isUnconfRepo,
      apiJson,
      apiPost,
      onToast,
      onCopyText,
      onRefreshRepo,
      triggerLoadRequirements,
      remountRequirementsIfActive,
    }));
  }
  // 4-Column Ledger Table with IN-PLACE tbody refresh (never blurs #req-filter-input!)
  const tblCard = mk('div', null, 'st-card st-wb-panel-card');
  const tblWrap = mk('div', null, 'st-table-wrap');
  const tbl = mk('table', null, 'st-table st-req-ledger-table');
  tbl.setAttribute('data-testid', 'req-ledger-table');
  tbl.setAttribute('data-req-hydrated', Object.hasOwn(rq.dataByRepo, curRepoId) ? '1' : '0');
  const thead = mk('thead');
  const htr = mk('tr');
  for (const h of [t('requirements.requirement_name_quote_summary'), t('requirements.link_design_verify'), t('requirements.verify_progress'), t('requirements.current_places_action')]) {
    htr.append(mk('th', h));
  }
  thead.append(htr);
  const tbody = mk('tbody');
  const reqDisambigList = computeDisambiguatedLabels(items, {
    getTitle: it => it.displayTitle || humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || it.id || t('requirements.unnamed_requirement'),
    getId: it => it.id || it.reqId || '',
    getContextHint: it => extractPathDisambiguator(it.path || it.sourcePath || '', it.id || it.reqId || ''),
  });
  const reqDisambigById = new Map();
  const reqTitleById = new Map();
  items.forEach((it, idx) => {
    const id = it.id || it.reqId || '';
    const d = reqDisambigList[idx];
    if (id && d) {
      reqDisambigById.set(id, d);
      reqTitleById.set(id, d.title);
    }
  });
  const renderReqRowsInPlace = () => {
    preserveScrollAndFocus(tbody, () => {
      tbody.replaceChildren();
    const q = String(rq.filterQuery || '').trim().toLowerCase();
    const filtered = items.filter(it => {
      const disp = it.disposition || 'retained';
      if (rq.statusFilter !== 'all' && disp !== rq.statusFilter) return false;
      if (q) {
        const hay = `${it.id || ''} ${it.displayTitle || ''} ${it.title || ''} ${it.quote || ''} ${it.rawQuote || ''} ${it.summary || ''} ${it.dispositionReason || ''} ${it.owner || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (filtered.length === 0) {
      const tr = mk('tr');
      const td = mk('td', null, 'st-muted-xs');
      td.colSpan = 4;
      if (rq.loadingByRepo[curRepoId]) {
        td.textContent = t('requirements.in_progress_load_requirement_ledger');
      } else if (items.length === 0) {
        const extractAction = resolveRequirementEmptyExtractAction(snap, ensureCleanShellState(state)?.dialogue?.treeByRepo?.[curRepoId]);
        const emptyWrap = mk('div', null, 'st-req-empty-state');
        emptyWrap.setAttribute('data-testid', 'req-ledger-empty-state');
        emptyWrap.append(mk('strong', t('requirements.current_project_not_yet_requirement_item')), mk('div', extractAction.emptyDesc, 'st-muted-xs'));
        const emptyBtns = mk('div', null, 'st-graph-controls');
        emptyBtns.append(testBtn(extractAction.label, 'req-empty-extract-btn', 'st-btn st-btn-xs', () => {
          ensureCleanShellState(state).dialogue.activeToolDrawer = extractAction.drawer;
          opts.onOpenTab?.('dialogue');
        }));
        emptyWrap.append(emptyBtns);
        td.append(emptyWrap);
      } else {
        td.textContent = t('requirements.current_items_none_requirement_item_clear_switch_places');
      }
      tr.append(td);
      tbody.append(tr);
      return;
    }
    for (const req of filtered) {
      const reqId = req.id || req.reqId || '';
      const dReq = reqDisambigById.get(reqId);
      const reqHumanTitle = humanizeRequirementReaderTitle(dReq?.title
        || req.displayTitle
        || humanizeDocumentBaseTitle(req.path || req.sourcePath || '', req.title || '')
        || req.title
        || t('requirements.unnamed_requirement'));
      const reqSourcePath = req.path || req.sourcePath || '';
      const isEditing = rq.editingDispositionId === reqId;
      const isDetailOpen = rq.expandedDetailId === reqId;
      const isDecomposeOpen = rq.decomposeOpenReqId === reqId;
      const trCls = [
        'st-clickable-row',
        rq.highlightedReqId === reqId ? 'is-highlighted-row' : '',
        isEditing ? 'is-editing-row' : '',
        isDetailOpen ? 'is-detail-open' : '',
      ].filter(Boolean).join(' ');
      const tr = mk('tr', null, trCls);
      tr.id = `req-row-${reqId}`;
      tr.dataset.reqId = reqId;
      tr.setAttribute('data-req-id', reqId);
      tr.title = formatEntityHoverTooltip({
        title: reqHumanTitle,
        id: reqId,
        path: reqSourcePath,
      });

      const toggleDetail = () => {
        rq.expandedDetailId = rq.expandedDetailId === reqId ? null : reqId;
        renderReqRowsInPlace();
      };

      const tdTitle = mk('td');
      const tTop = mk('div', null, 'st-graph-controls');
      let idBadge = null;
      if (reqId) {
        idBadge = badge(reqId, 'zinc', 'st-tabular st-req-id-badge');
        idBadge.dataset.reqIdBadge = reqId;
        idBadge.setAttribute('data-testid', `req-id-badge-${reqId}`);
      }
      const titleBtn = mk('button', reqHumanTitle, 'st-row-title-btn st-primary-title');
      titleBtn.type = 'button';
      titleBtn.setAttribute('data-testid', `req-row-open-detail-${reqId}`);
      titleBtn.setAttribute('aria-expanded', isDetailOpen ? 'true' : 'false');
      titleBtn.addEventListener('click', ev => {
        ev.stopPropagation?.();
        toggleDetail();
      });
      tTop.append(titleBtn);
      if (dReq?.isColliding && dReq.disambigSuffix) {
        const disHint = mk('span', `（${dReq.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        tTop.append(disHint);
      }
      if (req.category) tTop.append(badge(req.category === 'technical' ? t('requirements.text_ui_2811') : (req.category === 'hybrid' ? t('requirements.text_ui_2812') : t('requirements.text_ui_2813')), 'zinc'));
      if (req.status) {
        const lcTone = req.status === 'verified' || req.status === 'done' || req.status === 'accepted'
          ? 'emerald'
          : (req.status === 'active' || req.status === 'open' ? 'indigo' : (req.status === 'planned' ? 'amber' : 'zinc'));
        const lcBadge = badge(formatHumanStatus(req.status) || req.status, lcTone);
        lcBadge.dataset.reqStatus = req.status;
        tTop.append(lcBadge);
      }
      if (req.isIsolated) {
        const isoBadge = badge(t('requirements.isolated'), 'amber');
        isoBadge.dataset.reqIsolated = '1';
        tTop.append(isoBadge);
      }
      tdTitle.append(tTop);
      tdTitle.append(renderRequirementQuoteCell(doc, {
        req,
        reqId,
        rq,
        writable,
        isUnconfRepo,
        renderReqRowsInPlace,
        remountRequirementsIfActive,
      }));
      if (idBadge) {
        const idLine = mk('div', null, 'st-muted-xs');
        idLine.append(mk('span', t('requirements.ledger_internal_id')), idBadge);
        tdTitle.append(idLine);
      }

      const tdAlloc = mk('td');
      const allocRow = mk('div', null, 'real-repo-chip-row');
      if (req.owner) allocRow.append(badge(t('requirements.req_owner', { owner: req.owner }), 'zinc'));
      const resolvedTargetsList = Array.isArray(req.resolvedTargets) && req.resolvedTargets.length > 0
        ? req.resolvedTargets
        : (
          req.allocatedTargets
          || req.downstreamTargets
          || req.inRepoTargets
          || (req.allocations || []).map(a => a.targetRepo || a.targetUid).filter(Boolean)
        ).map(t => resolveReqTargetDisplay(t, snap));
      const targetsExpanded = Boolean(rq.expandedTargetsByReqId?.[reqId]);
      const visibleTargets = targetsExpanded ? resolvedTargetsList : resolvedTargetsList.slice(0, 2);
      for (const targetRef of visibleTargets) {
        const targetObj = resolveReqTargetDisplay(targetRef, snap);
        const targetTitleForReader = humanizeRequirementReaderTitle(targetObj.title);
        const badgeLabel = targetTitleForReader === targetObj.typeLabel
          ? targetTitleForReader
          : `${targetObj.typeLabel}：${targetTitleForReader}`;
        const bEl = badge(badgeLabel, 'zinc');
        bEl.classList?.add?.('st-req-alloc-chip');
        if (targetObj.code) bEl.dataset.targetCode = targetObj.code;
        if (targetObj.uid) bEl.dataset.targetUid = targetObj.uid;
        bEl.title = formatEntityHoverTooltip({
          title: targetTitleForReader,
          id: targetObj.code || targetObj.uid || '',
          path: targetObj.path || '',
        });
        allocRow.append(bEl);
      }
      if (resolvedTargetsList.length > 2) {
        const moreBtn = mk('button', targetsExpanded ? t('requirements.collapse_link_items') : t('requirements.resolvedtargetslist_length_2_items_link', { length: resolvedTargetsList.length - 2 }), 'st-btn st-btn-xs');
        moreBtn.type = 'button';
        moreBtn.setAttribute('data-testid', `req-targets-toggle-${reqId}`);
        moreBtn.addEventListener('click', ev => {
          ev.stopPropagation?.();
          rq.expandedTargetsByReqId = rq.expandedTargetsByReqId || {};
          rq.expandedTargetsByReqId[reqId] = !targetsExpanded;
          renderReqRowsInPlace();
        });
        allocRow.append(moreBtn);
      }
      if ((allocRow.children?.length ?? allocRow.childNodes?.length ?? 0) === 0) allocRow.append(mk('span', t('requirements.downstream'), 'st-muted-xs'));
      tdAlloc.append(allocRow);

      const tdSat = mk('td');
      const satKey = req.computedSatisfaction || req.satisfaction || req.derivedStatus || 'uncovered';
      const satMeta = SATISFACTION_META[satKey] || { label: req.satisfactionBadge || t('requirements.text_ui_2820'), tone: 'zinc' };
      const satLabel = req.satisfactionBadge || satMeta.label;
      tdSat.append(badge(satLabel, satMeta.tone, { withDot: true }));

      // L2: 宽屏分栏对照模式（.is-compact-compare）下在左表第 1 列保留紧凑关联与缺口速览（零 U+00B7）
      const compactMeta = mk('div', null, 'st-req-compact-link-meta');
      compactMeta.setAttribute('data-testid', `req-compact-link-meta-${reqId}`);
      const hasDownstream = resolvedTargetsList.length > 0;
      const isUncovered = satKey === 'uncovered' || satMeta.tone === 'zinc' || satMeta.tone === 'amber';
      compactMeta.append(
        mk('span', hasDownstream ? t('requirements.link_resolvedtargetslist_length_items_downstream', { length: resolvedTargetsList.length }) : t('requirements.downstream_design_0_items_pending_fill_downstream_design'), hasDownstream ? '' : 'st-req-compact-gap'),
        mk('span', ' / '),
        mk('span', isUncovered ? t('requirements.satlabel_pending_fill_verify', { sat_label: satLabel }) : t('requirements.verify_progress_satlabel', { sat_label: satLabel }), isUncovered ? 'st-req-compact-gap' : ''),
      );
      tdTitle.append(compactMeta);

      const tdDisp = mk('td');
      const dispKey = req.disposition || 'retained';
      const dispMeta = DISPOSITION_META[dispKey] || { label: dispKey, tone: 'zinc' };
      const dRow = mk('div', null, 'st-graph-controls');
      dRow.append(badge(dispMeta.label, dispMeta.tone));
      if (req.mergedInto) {
        const mKey = String(req.mergedInto).replace(/^requirement:/i, '').trim();
        const mTitle = req.mergedIntoTitle || reqTitleById.get(mKey) || reqTitleById.get(req.mergedInto) || humanizeDocumentBaseTitle('', mKey) || t('requirements.requirement_ui_2825');
        const mBadge = badge(t('requirements.mtitle', { m_title: mTitle }), 'amber');
        mBadge.dataset.mergedInto = String(req.mergedInto);
        mBadge.title = formatEntityHoverTooltip({ title: mTitle, id: String(req.mergedInto) });
        dRow.append(mBadge);
      }
      const roTip = t('requirements.readonly_locked_action_tip');
      const lockIfRo = btn => (!writable ? applyReadOnlyLockToButton(btn, roTip) : btn);
      dRow.append(
        testBtn(isDetailOpen ? t('requirements.collapse_details') : t('requirements.details'), `req-detail-btn-${reqId}`, 'st-btn st-btn-xs', ev => { ev?.stopPropagation?.(); toggleDetail(); }),
        lockIfRo(testBtn(isEditing ? t('requirements.collapse_ui_2020') : t('requirements.change'), `req-disposition-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
          ev?.stopPropagation?.();
          if (!writable) return;
          if (rq.editingDispositionId === reqId) rq.editingDispositionId = null;
          else { rq.editingDispositionId = reqId; rq.dispositionValue = dispKey; rq.dispositionStatus = req.status || ''; rq.dispositionReason = req.dispositionReason || ''; rq.dispositionMergeTarget = req.mergedInto || ''; }
          renderReqRowsInPlace();
        }, !writable)),
        ...(!isUnconfRepo ? [lockIfRo(testBtn(isDecomposeOpen ? t('requirements.collapse_ui_2830') : t('requirements.downstream_ui_2831'), `req-decompose-open-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
          ev?.stopPropagation?.();
          if (!writable) return;
          rq.decomposeOpenReqId = rq.decomposeOpenReqId === reqId ? null : reqId;
          remountRequirementsIfActive();
        }, !writable))] : []),
      );
      tdDisp.append(dRow);
      if (req.dispositionReason) tdDisp.append(mk('div', t('requirements.note_req_dispositionreason', { disposition_reason: req.dispositionReason }), 'st-muted-xs'));

      tr.addEventListener('click', () => toggleDetail());
      tr.append(tdTitle, tdAlloc, tdSat, tdDisp);
      tbody.append(tr);

      if (isDetailOpen) {
        const detTr = mk('tr', null, 'st-inline-detail-tr');
        const detTd = mk('td');
        detTd.colSpan = 4;
        const detBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
        detBox.setAttribute('data-testid', 'req-inline-detail-panel'); detBox.dataset.reqId = reqId;
        detBox.append(
          mk('strong', t('requirements.requirement_details_reqhumantitle', { req_human_title: reqHumanTitle }), 'st-primary-title'),
          mk('div', req.quote || req.summary || t('requirements.none_quote_pass_collab_session_supplement'), 'st-muted-xs'),
        );
        appendRequirementDetailReviewFields(detBox, req, mk);
        const isColleagueView = Boolean(
          state?.navState?.entryRole === 'colleague'
          || state?.navState?.previewRole === 'colleague'
          || state?.navState?.consumerLockMode === 'locked_consumer',
        );
        const alignmentControl = renderRequirementAlignmentInlineControl(doc, req, {
          state, opts, rq, curRepoId, snap, payload, writable, isColleagueView, isUnconfRepo,
          apiJson, apiPost, onToast, onRefreshRepo, triggerLoadRequirements, remountRequirementsIfActive,
        });
        if (alignmentControl) detBox.append(alignmentControl);
        const detLinks = mk('div', null, 'real-repo-chip-row');
        detLinks.append(mk('span', t('requirements.downstream_link'), 'st-muted-xs'));
        if (resolvedTargetsList.length > 0) {
          for (const targetItem of resolvedTargetsList) {
            const targetObj = resolveReqTargetDisplay(targetItem, snap);
            detLinks.append(badge(`${targetObj.typeLabel}：${targetObj.title}`, 'indigo'));
            if (!isUnconfRepo && targetObj.uid && !String(targetObj.uid).startsWith('requirement:')) {
              detLinks.append(lockIfRo(testBtn(t('requirements.edit_targetobj_code_targetobj_title', { code: targetObj.code || targetObj.title }), `req-target-edit-${targetObj.code || targetObj.uid}`, 'st-btn st-btn-xs', () => {
                if (!writable) return;
                setActiveStage2Drawer(rq, 'edit', 'stage2-open-artifact-edit-btn');
                rq.editingArtifactTarget = targetObj.uid || targetObj.code || targetObj.path;
                rq.loadedArtifactEdit = null;
                rq.artifactEditSaveMsg = null;
                remountRequirementsIfActive();
              }, !writable)));
            }
          }
        } else {
          detLinks.append(mk('span', t('requirements.not_yet_downstream_design_scenario_node'), 'st-muted-xs'));
        }
        detBox.append(detLinks);

        if (!isColleagueView) {
          const allowedLifecycleStatuses = payload?.requirementMeta?.allowedStatuses || ['planned', 'active', 'accepted', 'verified', 'done', 'deprecated'];
          const curStatusVal = rq.statusValueByReqId?.[reqId] || req.status || allowedLifecycleStatuses[0];
          const statusRow = mk('div', null, 'st-graph-controls');
          statusRow.append(mk('span', t('requirements.status_ui_2838'), 'st-muted-xs'));
          const lcSel = mk('select', null, 'st-select');
          lcSel.style.maxWidth = '150px';
          lcSel.disabled = !writable;
          if (!writable) lcSel.title = roTip;
          lcSel.setAttribute('data-testid', `req-status-select-${reqId}`);
          for (const sv of allowedLifecycleStatuses) {
            const opt = mk('option', formatHumanStatus(sv) || sv);
            opt.value = sv;
            if (sv === curStatusVal) opt.selected = true;
            lcSel.append(opt);
          }
          lcSel.addEventListener('change', () => { rq.statusValueByReqId = rq.statusValueByReqId || {}; rq.statusValueByReqId[reqId] = lcSel.value; });
          const statusSaving = Boolean(rq.statusSavingByReqId?.[reqId]);
          const saveStatusBtn = testBtn(statusSaving ? t('requirements.text_ui_2839') : t('requirements.update_status'), `req-status-save-btn-${reqId}`, 'st-btn st-btn-xs', async () => {
            if (typeof apiPost !== 'function' || statusSaving) return;
            const targetStatus = rq.statusValueByReqId?.[reqId] || lcSel.value;
            rq.statusSavingByReqId[reqId] = true;
            renderReqRowsInPlace();
            try {
              const stRes = await apiPost('/api/studio/requirements/status', { repo: curRepoId, reqId, status: targetStatus });
              if (stRes?.code === 'READONLY_HANDOFF_REQUIRED') {
                onToast?.(t('requirements.current_requirement_ledger_readonly_generated_status_change'), { tone: 'amber' });
              } else {
                delete rq.dataByRepo[curRepoId];
                if (typeof apiJson === 'function') {
                  const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
                  if (fresh) {
                    const normalized = normalizeRequirementsPayload(fresh, snap);
                    rq.dataByRepo[curRepoId] = normalized;
                    if (syncRepoRequirementCountFromPayload(state, curRepoId, normalized) !== null) appActions?.renderV8Sidebar?.();
                  }
                } else {
                  triggerLoadRequirements(true);
                }
              await onRefreshRepo?.();
              rq.statusSavingByReqId[reqId] = false;
              remountRequirementsIfActive();
              onToast?.(t('requirements.reqhumantitle_status_update_formathumanstatus_targetstatus', { req_human_title: reqHumanTitle, format_human_status: formatHumanStatus(targetStatus) || targetStatus }), { tone: 'emerald' });
            }
          } catch (err) {
            onToast?.(resolveServerMessage(err, 'requirements.update_status_failed'), { tone: 'warn' });
          } finally {
            if (rq.statusSavingByReqId[reqId]) { rq.statusSavingByReqId[reqId] = false; remountRequirementsIfActive(); }
          }
          }, !writable || statusSaving);
          lockIfRo(saveStatusBtn);
          statusRow.append(lcSel, saveStatusBtn);
          detBox.append(statusRow);

          const detActs = mk('div', null, 'st-graph-controls');
          const reqAnchor = { kind: 'requirement', uid: `requirement:${reqId}`, code: reqId, path: reqSourcePath, title: reqHumanTitle };
          const discussBtn = testBtn(t('requirements.agent_impact'), 'req-detail-discuss-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenAnchorSession?.({
              anchor: reqAnchor,
              dispatchTier: 'think',
              role: 'clarify',
              title: t('requirements.requirement_reqhumantitle', { req_human_title: reqHumanTitle }),
              prompt: t('requirements.requirement_body_design_contract_artifact_requirement_reqhumantitle_impact_add_downstream_artifact_us', { req_human_title: reqHumanTitle }),
              autoSend: true,
            });
          });
          discussBtn.setAttribute('data-dispatch', 'think');

          const reviseBtn = testBtn(t('requirements.change_requirement_body'), 'req-detail-revise-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenAnchorSession?.({
              anchor: reqAnchor,
              dispatchTier: 'exec',
              role: 'revise',
              title: t('requirements.revision_requirement_reqhumantitle', { req_human_title: reqHumanTitle }),
              prompt: t('requirements.revision_requirement_reqhumantitle_body_acceptance_condition_column_controlled_persist', { req_human_title: reqHumanTitle }),
              autoSend: false,
            });
          }, !writable);
          lockIfRo(reviseBtn);
          reviseBtn.setAttribute('data-dispatch', 'exec');

          const isReqEditOpen = rq.editOpenReqId === reqId;
          const inlineEditBtn = lockIfRo(testBtn(
            isReqEditOpen ? t('requirements.collapse_requirement_edit') : t('requirements.edit_requirement_summary'),
            'req-detail-edit-btn',
            `st-btn st-btn-xs${isReqEditOpen ? ' is-active' : ''}`,
            () => {
              if (!writable) return;
              rq.editOpenReqId = isReqEditOpen ? null : reqId;
              remountRequirementsIfActive();
            },
            !writable,
          ));
          const devGateBlocked = computeActiveReviewGateState(state, snap, curRepoId).blocked;
          const launchDevBtn = testBtn(t('requirements.develop_session'), 'req-detail-launch-dev-btn', 'st-btn st-btn-xs', () => {
            if (!writable) return;
            if (devGateBlocked) { onToast?.(t('requirements.unreviewed_done_round_review_signoff'), { tone: 'warn' }); return; }
            opts.onOpenAnchorSession?.({
              anchor: reqAnchor, dispatchTier: 'exec', role: 'build', title: t('requirements.develop_execute_reqhumantitle', { req_human_title: reqHumanTitle }),
              prompt: (reqSourcePath ? t('requirements.req_dev_prompt_with_file', { title: reqHumanTitle, id: reqId, path: reqSourcePath }) : t('requirements.req_dev_prompt', { title: reqHumanTitle, id: reqId })),
              autoSend: false,
            });
          }, !writable || devGateBlocked);
          if (devGateBlocked) launchDevBtn.title = t('requirements.unreviewed_done_round_review_signoff_develop_session');
          else lockIfRo(launchDevBtn);
          launchDevBtn.setAttribute('data-dispatch', 'exec');

          detActs.append(discussBtn, reviseBtn, launchDevBtn, inlineEditBtn);
          detBox.append(detActs);
          if (isReqEditOpen) {
            detBox.append(renderRequirementInlineEditForm(doc, req, downstreamCtx));
          }
        }
        detTd.append(detBox);
        detTr.append(detTd);
        tbody.append(detTr);
      }

      if (isEditing) {
        const editTr = mk('tr', null, 'is-editing-row');
        const editTd = mk('td');
        editTd.colSpan = 4;
        const edBox = mk('div', null, 'st-wb-subcard clean-req-disp-editor');
        edBox.dataset.reqId = reqId;
        edBox.setAttribute('data-testid', 'req-disposition-editor');
        edBox.title = formatEntityHoverTooltip({ title: reqHumanTitle, id: reqId, path: reqSourcePath });
        const edHead = mk('div', null, 'st-focus-card-head');
        edHead.style.marginBottom = '6px';
        edHead.append(mk('strong', t('requirements.in_progress_change_reqhumantitle_places_status', { req_human_title: reqHumanTitle })));
        edBox.append(edHead);

        const edRow = mk('div', null, 'st-graph-controls');
        const sel = mk('select', null, 'st-select');
        sel.style.maxWidth = '180px';
        sel.setAttribute('data-testid', 'req-disposition-select');
        for (const [dk, dm] of Object.entries(DISPOSITION_META)) {
          const opt = mk('option', dm.label);
          opt.value = dk;
          if (rq.dispositionValue === dk) opt.selected = true;
          sel.append(opt);
        }
        const reasonInp = mk('input', null, 'st-input');
        reasonInp.style.maxWidth = '280px';
        reasonInp.placeholder = t('requirements.places_ui_2855');
        reasonInp.value = rq.dispositionReason || '';
        reasonInp.setAttribute('data-testid', 'req-disposition-reason');
        reasonInp.addEventListener('input', () => { rq.dispositionReason = reasonInp.value; });

        const mergeInp = mk('input', null, 'st-input');
        mergeInp.style.maxWidth = '220px';
        mergeInp.placeholder = t('requirements.select_input_requirement');
        mergeInp.value = rq.dispositionMergeTarget || '';
        mergeInp.hidden = rq.dispositionValue !== 'merged';
        mergeInp.setAttribute('data-testid', 'req-disposition-merge-target');
        const mergeListId = `req-merge-datalist-${reqId}`;
        mergeInp.setAttribute('list', mergeListId);
        const mergeDatalist = mk('datalist');
        mergeDatalist.id = mergeListId;
        for (const cand of items) {
          const cId = cand.id || cand.reqId || '';
          if (!cId || cId === reqId) continue;
          const cTitle = reqTitleById.get(cId) || cand.displayTitle || cand.title || cId;
          const optEl = mk('option', cTitle);
          optEl.value = cId;
          optEl.setAttribute('label', cTitle);
          mergeDatalist.append(optEl);
        }
        mergeInp.addEventListener('input', () => { rq.dispositionMergeTarget = mergeInp.value; });

        sel.addEventListener('change', () => {
          rq.dispositionValue = sel.value;
          mergeInp.hidden = sel.value !== 'merged';
        });

        const resolveMergeTargetId = rawVal => {
          const v = String(rawVal || '').trim();
          if (!v) return '';
          const byTitle = items.find(cand => {
            const cId = cand.id || cand.reqId || '';
            const cTitle = reqTitleById.get(cId) || cand.displayTitle || cand.title || '';
            return cTitle && cTitle === v;
          });
          return byTitle ? (byTitle.id || byTitle.reqId || v) : v;
        };

        const saveDispBtn = testBtn(rq.dispositionSaving ? t('requirements.save') : t('requirements.confirm_update_places'), 'req-disposition-save-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
          if (typeof apiPost !== 'function') return;
          rq.dispositionSaving = true;
          renderReqRowsInPlace();
          const resolvedMergeId = rq.dispositionValue === 'merged'
            ? resolveMergeTargetId(rq.dispositionMergeTarget)
            : undefined;
          try {
            await apiPost('/api/studio/requirements/disposition', {
              repo: curRepoId,
              id: reqId,
              reqId,
              disposition: rq.dispositionValue,
              ...(rq.dispositionStatus ? { status: rq.dispositionStatus } : {}),
              reason: rq.dispositionReason,
              mergedInto: resolvedMergeId,
              mergeTarget: resolvedMergeId,
            });
            rq.editingDispositionId = null;
            delete rq.dataByRepo[curRepoId];
            if (typeof apiJson === 'function') {
              const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
              const normalized = normalizeRequirementsPayload(fresh, snap);
              rq.dataByRepo[curRepoId] = normalized;
              if (syncRepoRequirementCountFromPayload(state, curRepoId, normalized) !== null) appActions?.renderV8Sidebar?.();
            } else {
              triggerLoadRequirements(true);
            }
            onToast?.(t('requirements.update_reqhumantitle_places_status_disposition_meta_rq_dispositionvalue_label_rq_dispositionvalue', { req_human_title: reqHumanTitle, disposition_meta: DISPOSITION_META[rq.dispositionValue]?.label || rq.dispositionValue }), { tone: 'emerald' });
          } catch (err) {
            if (err?.code === 'READONLY_HANDOFF_REQUIRED' || err?.payload?.handoffMarkdown) {
              rq.createReadOnlyHandoff = err.payload?.handoffMarkdown || err.payload?.markdown || err.message;
              rq.createFormOpen = true;
              onToast?.(t('requirements.current_requirement_ledger_readonly_generated_standard_places'), { tone: 'amber' });
            } else {
              onToast?.(resolveServerMessage(err, 'requirements.update_places_status_failed'), { tone: 'warn' });
            }
          } finally {
            rq.dispositionSaving = false;
            remountRequirementsIfActive();
          }
        }, rq.dispositionSaving);

        const cancelDispBtn = testBtn(t('common.action.cancel'), `req-disposition-cancel-${reqId}`, 'st-btn st-btn-xs', () => {
          rq.editingDispositionId = null;
          renderReqRowsInPlace();
        });

        const lcDispStatuses = payload?.requirementMeta?.allowedStatuses || ['planned', 'active', 'accepted', 'verified', 'done', 'deprecated'];
        const dispStatusSel = mk('select', null, 'st-select');
        dispStatusSel.style.maxWidth = '140px';
        dispStatusSel.setAttribute('data-testid', 'req-disposition-status-select');
        for (const sv of lcDispStatuses) {
          const opt = mk('option', formatHumanStatus(sv) || sv);
          opt.value = sv;
          if ((rq.dispositionStatus || req.status) === sv) opt.selected = true;
          dispStatusSel.append(opt);
        }
        dispStatusSel.addEventListener('change', () => { rq.dispositionStatus = dispStatusSel.value; });

        edRow.append(sel, dispStatusSel, reasonInp, mergeInp, mergeDatalist, saveDispBtn, cancelDispBtn);
        edBox.append(edRow);
        editTd.append(edBox);
        editTr.append(editTd);
        tbody.append(editTr);
      }

      if (isDecomposeOpen && !isUnconfRepo) {
        const decTr = mk('tr', null, 'st-inline-detail-tr');
        const decTd = mk('td');
        decTd.colSpan = 4;
        decTd.append(renderReqDecomposeInlinePanel(doc, req, reqHumanTitle, downstreamCtx));
        decTr.append(decTd);
        tbody.append(decTr);
      }
    }
    }, { doc });
  };

  filterInp.addEventListener('input', () => {
    rq.filterQuery = filterInp.value;
    renderReqRowsInPlace();
  });
  for (const [stKey, sb] of statusBtns.entries()) {
    sb.addEventListener('click', () => {
      rq.statusFilter = stKey;
      for (const [k, btn] of statusBtns.entries()) {
        btn.className = `st-seg-btn${rq.statusFilter === k ? ' is-active' : ''}`;
      }
      renderReqRowsInPlace();
    });
  }

  renderReqRowsInPlace();
  tbl.append(thead, tbody);
  tblWrap.append(tbl);
  tblCard.append(toolbar, tblWrap);
  let drawerCard = null;
  if (!isUnconfRepo && !rq.activeStage2Drawer && rq.downstreamCreateOpen && rq.artifactEditOpen) {
    const dualWrap = mk('div', null, 'st-focus-stack');
    dualWrap.append(
      renderStage2DownstreamCreateCard(doc, downstreamCtx),
      renderDownstreamArtifactEditorCard(doc, downstreamCtx),
    );
    drawerCard = dualWrap;
  } else if (activeDrawerKind === 'create') {
    drawerCard = renderStage2DownstreamCreateCard(doc, downstreamCtx);
  } else if (activeDrawerKind === 'edit') {
    drawerCard = renderDownstreamArtifactEditorCard(doc, downstreamCtx);
  }
  mountStage2DualModeDrawer(doc, {
    primaryCanvas,
    tblCard,
    drawerCard,
    drawerKind: activeDrawerKind,
    titleText: activeDrawerKind === 'edit' ? t('requirements.edit_artifact') : t('requirements.create_downstream_artifact_link'),
    items,
    rq,
    onClose: () => {
      setActiveStage2Drawer(rq, null);
      remountRequirementsIfActive();
    },
  });
  const inboxPanelEl = renderRequirementsInboxPanel(doc, { state, rq, curRepoId, writable, apiJson, apiPost, onToast, remountRequirementsIfActive }); if (inboxPanelEl) primaryCanvas.append(inboxPanelEl);
  wrap.append(primaryCanvas);

  // Tier 3: 默认折叠台账统计与源目录详情
  const reqFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  reqFold.setAttribute('data-testid', 'req-diagnostics-fold');
  reqFold.setAttribute('data-preserve-key', 'req-diagnostics-fold');
  reqFold.append(mk('summary', t('requirements.requirement_ledger_dir_counts_total_items_discard_counts_abandoned_items', { total: counts.total, abandoned: counts.abandoned })));
  const reqFoldBody = mk('div', null, 'st-page-diagnostics-body');
  reqFoldBody.append(mk(
    'div',
    isUnconfRepo ? t('requirements.ledger_snapshot_isolated', { retained: counts.retained, verified: counts.verified, deferred: counts.deferred, merged: counts.merged, abandoned: counts.abandoned }) : t('requirements.ledger_snapshot_project', { retained: counts.retained, verified: counts.verified, deferred: counts.deferred, merged: counts.merged, abandoned: counts.abandoned }),
    'st-muted-xs st-tabular',
  ));
  reqFold.append(reqFoldBody);
  wrap.append(reqFold);
}
