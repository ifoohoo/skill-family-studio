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

import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  ensureCleanShellState,
  resolveReqTargetDisplay,
} from './state-and-tree.mjs';
import {
  DISPOSITION_META,
  SATISFACTION_META,
  normalizeRequirementsPayload,
  humanizeRequirementReaderTitle,
} from './requirements-mod-shared.mjs';
import { renderRequirementsCreateForm } from './requirements-mod-create-form.mjs';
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
  filterInp.placeholder = '按需求名称或原话内容筛选…';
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
    ['all', '全部'],
    ['retained', '保留'],
    ['deferred', '暂缓'],
    ['merged', '已合并'],
    ['abandoned', '已放弃'],
  ]) {
    const sb = mk('button', stLbl, `st-seg-btn${rq.statusFilter === stKey ? ' is-active' : ''}`);
    sb.type = 'button';
    statusBtns.set(stKey, sb);
    statusSeg.append(sb);
  }
  leftTools.append(statusSeg);
  toolbar.append(leftTools);

  const activeDrawerKind = !isUnconfRepo ? resolveActiveStage2Drawer(rq) : null;
  const advEditMenu = renderLedgerAdvancedEditMenu(doc, {
    state, rq, writable, isUnconfRepo, activeDrawerKind,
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
  for (const h of ['需求名称与原话摘要', '关联设计与验证', '验证进度', '当前处置与操作']) {
    htr.append(mk('th', h));
  }
  thead.append(htr);
  const tbody = mk('tbody');

  const reqDisambigList = computeDisambiguatedLabels(items, {
    getTitle: it => it.displayTitle || humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || it.id || '未命名需求',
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
        td.textContent = '正在加载需求台账…';
      } else if (items.length === 0) {
        const emptyWrap = mk('div', null, 'st-req-empty-state');
        emptyWrap.setAttribute('data-testid', 'req-ledger-empty-state');
        emptyWrap.append(
          mk('strong', '当前项目尚未提取需求条目'),
          mk('div', '可以从现有制度文档或笔记中一键提取需求，也可以直接手动新增第一条需求。', 'st-muted-xs'),
        );
        const emptyBtns = mk('div', null, 'st-graph-controls');
        emptyBtns.append(
          testBtn('从已有文档提取需求', 'req-empty-extract-btn', 'st-btn st-btn-xs st-btn-install-cta', () => {
            ensureCleanShellState(state).dialogue.activeToolDrawer = 'sop-reverse';
            opts.onOpenTab?.('dialogue');
          }),
          testBtn('＋ 新增需求', 'req-empty-create-btn', 'st-btn st-btn-xs', () => {
            rq.createFormOpen = true;
            remountRequirementsIfActive();
          }, !writable),
        );
        emptyWrap.append(emptyBtns);
        td.append(emptyWrap);
      } else {
        td.textContent = '当前筛选条件下暂无匹配需求条目，请清空关键词或切换处置筛选。';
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
        || '未命名需求');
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
      if (req.category) tTop.append(badge(req.category === 'technical' ? '技术' : (req.category === 'hybrid' ? '混合' : '业务'), 'zinc'));
      if (req.status) {
        const lcTone = req.status === 'verified' || req.status === 'done' || req.status === 'accepted'
          ? 'emerald'
          : (req.status === 'active' || req.status === 'open' ? 'indigo' : (req.status === 'planned' ? 'amber' : 'zinc'));
        const lcBadge = badge(formatHumanStatus(req.status) || req.status, lcTone);
        lcBadge.dataset.reqStatus = req.status;
        tTop.append(lcBadge);
      }
      if (req.isIsolated) {
        const isoBadge = badge('孤立未连线', 'amber');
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
        idLine.append(mk('span', '内部标识 '), idBadge);
        tdTitle.append(idLine);
      }

      const tdAlloc = mk('td');
      const allocRow = mk('div', null, 'real-repo-chip-row');
      if (req.owner) allocRow.append(badge(`归属：${req.owner}`, 'zinc'));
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
      for (const t of visibleTargets) {
        const targetObj = resolveReqTargetDisplay(t, snap);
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
        const moreBtn = mk('button', targetsExpanded ? '收起关联项' : `+${resolvedTargetsList.length - 2} 项关联`, 'st-btn st-btn-xs');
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
      if ((allocRow.children?.length ?? allocRow.childNodes?.length ?? 0) === 0) allocRow.append(mk('span', '待分配承接下游', 'st-muted-xs'));
      tdAlloc.append(allocRow);

      const tdSat = mk('td');
      const satKey = req.computedSatisfaction || req.satisfaction || req.derivedStatus || 'uncovered';
      const satMeta = SATISFACTION_META[satKey] || { label: req.satisfactionBadge || '待拆解', tone: 'zinc' };
      const satLabel = req.satisfactionBadge || satMeta.label;
      tdSat.append(badge(satLabel, satMeta.tone, { withDot: true }));

      // L2: 宽屏分栏对照模式（.is-compact-compare）下在左表第 1 列保留紧凑关联与缺口速览（零 U+00B7）
      const compactMeta = mk('div', null, 'st-req-compact-link-meta');
      compactMeta.setAttribute('data-testid', `req-compact-link-meta-${reqId}`);
      const hasDownstream = resolvedTargetsList.length > 0;
      const isUncovered = satKey === 'uncovered' || satMeta.tone === 'zinc' || satMeta.tone === 'amber';
      compactMeta.append(
        mk('span', hasDownstream ? `已关联 ${resolvedTargetsList.length} 项下游` : '下游设计 0 项（待补下游设计）', hasDownstream ? '' : 'st-req-compact-gap'),
        mk('span', ' / '),
        mk('span', isUncovered ? `${satLabel}（待补验证）` : `验证进度：${satLabel}`, isUncovered ? 'st-req-compact-gap' : ''),
      );
      tdTitle.append(compactMeta);

      const tdDisp = mk('td');
      const dispKey = req.disposition || 'retained';
      const dispMeta = DISPOSITION_META[dispKey] || { label: dispKey, tone: 'zinc' };
      const dRow = mk('div', null, 'st-graph-controls');
      dRow.append(badge(dispMeta.label, dispMeta.tone));
      if (req.mergedInto) {
        const mKey = String(req.mergedInto).replace(/^requirement:/i, '').trim();
        const mTitle = req.mergedIntoTitle || reqTitleById.get(mKey) || reqTitleById.get(req.mergedInto) || humanizeDocumentBaseTitle('', mKey) || '目标需求';
        const mBadge = badge(`合并至「${mTitle}」`, 'amber');
        mBadge.dataset.mergedInto = String(req.mergedInto);
        mBadge.title = formatEntityHoverTooltip({ title: mTitle, id: String(req.mergedInto) });
        dRow.append(mBadge);
      }
      dRow.append(
        testBtn(isDetailOpen ? '收起详情 ▴' : '详情 ▾', `req-detail-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
          ev?.stopPropagation?.();
          toggleDetail();
        }),
        testBtn(isEditing ? '收起 ▴' : '修改 ▾', `req-disposition-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
          ev?.stopPropagation?.();
          if (rq.editingDispositionId === reqId) {
            rq.editingDispositionId = null;
          } else {
            rq.editingDispositionId = reqId;
            rq.dispositionValue = dispKey;
            rq.dispositionStatus = req.status || '';
            rq.dispositionReason = req.dispositionReason || '';
            rq.dispositionMergeTarget = req.mergedInto || '';
          }
          renderReqRowsInPlace();
        }),
        ...(!isUnconfRepo ? [testBtn(isDecomposeOpen ? '收起拆解 ▴' : '拆解下游 ›', `req-decompose-open-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
          ev?.stopPropagation?.();
          rq.decomposeOpenReqId = rq.decomposeOpenReqId === reqId ? null : reqId;
          remountRequirementsIfActive();
        }, !writable)] : []),
      );
      tdDisp.append(dRow);
      if (req.dispositionReason) tdDisp.append(mk('div', `说明：${req.dispositionReason}`, 'st-muted-xs'));

      tr.addEventListener('click', () => toggleDetail());
      tr.append(tdTitle, tdAlloc, tdSat, tdDisp);
      tbody.append(tr);

      if (isDetailOpen) {
        const detTr = mk('tr', null, 'st-inline-detail-tr');
        const detTd = mk('td');
        detTd.colSpan = 4;
        const detBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
        detBox.setAttribute('data-testid', 'req-inline-detail-panel');
        detBox.dataset.reqId = reqId;
        detBox.append(
          mk('strong', `需求详情：${reqHumanTitle}`, 'st-primary-title'),
          mk('div', req.quote || req.summary || '暂无详细原话描述，可通过下方协作会话补充细化。', 'st-muted-xs'),
        );
        const detLinks = mk('div', null, 'real-repo-chip-row');
        detLinks.append(mk('span', '上下游关联：', 'st-muted-xs'));
        if (resolvedTargetsList.length > 0) {
          for (const t of resolvedTargetsList) {
            const targetObj = resolveReqTargetDisplay(t, snap);
            detLinks.append(badge(`${targetObj.typeLabel}：${targetObj.title}`, 'indigo'));
            if (!isUnconfRepo && targetObj.uid && !String(targetObj.uid).startsWith('requirement:')) {
              detLinks.append(testBtn(
                `编辑 ${targetObj.code || targetObj.title}`,
                `req-target-edit-${targetObj.code || targetObj.uid}`,
                'st-btn st-btn-xs',
                () => {
                  rq.artifactEditOpen = true;
                  rq.editingArtifactTarget = targetObj.uid || targetObj.code || targetObj.path;
                  rq.loadedArtifactEdit = null;
                  rq.artifactEditSaveMsg = null;
                  remountRequirementsIfActive();
                },
              ));
            }
          }
        } else {
          detLinks.append(mk('span', '尚未绑定下游设计或场景节点', 'st-muted-xs'));
        }
        detBox.append(detLinks);

        const isColleagueView = Boolean(
          state?.navState?.entryRole === 'colleague'
          || state?.navState?.previewRole === 'colleague'
          || state?.navState?.consumerLockMode === 'locked_consumer',
        );
        if (!isColleagueView) {
          const allowedLifecycleStatuses = payload?.requirementMeta?.allowedStatuses || ['planned', 'active', 'accepted', 'verified', 'done', 'deprecated'];
          const curStatusVal = rq.statusValueByReqId?.[reqId] || req.status || allowedLifecycleStatuses[0];
          const statusRow = mk('div', null, 'st-graph-controls');
          statusRow.append(mk('span', '生命周期状态：', 'st-muted-xs'));
          const lcSel = mk('select', null, 'st-select');
          lcSel.style.maxWidth = '150px';
          lcSel.setAttribute('data-testid', `req-status-select-${reqId}`);
          for (const sv of allowedLifecycleStatuses) {
            const opt = mk('option', formatHumanStatus(sv) || sv);
            opt.value = sv;
            if (sv === curStatusVal) opt.selected = true;
            lcSel.append(opt);
          }
          lcSel.addEventListener('change', () => {
            rq.statusValueByReqId = rq.statusValueByReqId || {};
            rq.statusValueByReqId[reqId] = lcSel.value;
          });
          const statusSaving = Boolean(rq.statusSavingByReqId?.[reqId]);
          const saveStatusBtn = testBtn(statusSaving ? '流转中…' : '更新状态', `req-status-save-btn-${reqId}`, 'st-btn st-btn-xs', async () => {
            if (typeof apiPost !== 'function' || statusSaving) return;
            const targetStatus = rq.statusValueByReqId?.[reqId] || lcSel.value;
            rq.statusSavingByReqId[reqId] = true;
            renderReqRowsInPlace();
            try {
              const stRes = await apiPost('/api/studio/requirements/status', {
                repo: curRepoId,
                reqId,
                status: targetStatus,
              });
              if (stRes?.code === 'READONLY_HANDOFF_REQUIRED') {
                onToast?.('当前需求台账只读，已生成状态变更转交单', { tone: 'amber' });
              } else {
                delete rq.dataByRepo[curRepoId];
                if (typeof apiJson === 'function') {
                  const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
                  if (fresh) rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, snap);
                } else {
                  triggerLoadRequirements(true);
                }
              await onRefreshRepo?.();
              rq.statusSavingByReqId[reqId] = false;
              remountRequirementsIfActive();
              onToast?.(`已将「${reqHumanTitle}」状态更新为 ${formatHumanStatus(targetStatus) || targetStatus}`, { tone: 'emerald' });
            }
          } catch (err) {
            onToast?.(err?.message || '更新生命周期状态失败', { tone: 'warn' });
          } finally {
            if (rq.statusSavingByReqId[reqId]) {
              rq.statusSavingByReqId[reqId] = false;
              remountRequirementsIfActive();
            }
          }
          }, !writable || statusSaving);
          statusRow.append(lcSel, saveStatusBtn);
          detBox.append(statusRow);

          const detActs = mk('div', null, 'st-graph-controls');
          const reqAnchor = { kind: 'requirement', uid: `requirement:${reqId}`, code: reqId, path: reqSourcePath, title: reqHumanTitle };
          const discussBtn = testBtn('与智能体探讨影响面', 'req-detail-discuss-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenAnchorSession?.({
              anchor: reqAnchor,
              dispatchTier: 'think',
              role: 'clarify',
              title: `需求探讨：${reqHumanTitle}`,
              prompt: `请基于该需求正文与现有设计/契约制品，精炼评估需求「${reqHumanTitle}」的影响面与需要新增或联动的下游制品（如 US / Feature / Scenario / Decision / 契约），先只读分析并在末尾给出 studio-artifact-draft 草案供确认落盘。`,
              autoSend: true,
            });
          });
          discussBtn.setAttribute('data-dispatch', 'think');

          const reviseBtn = testBtn('按意见修改需求正文', 'req-detail-revise-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenAnchorSession?.({
              anchor: reqAnchor,
              dispatchTier: 'exec',
              role: 'revise',
              title: `修订需求：${reqHumanTitle}`,
              prompt: `请帮我修订需求「${reqHumanTitle}」的正文与验收条件，先列明改动要点再受控落盘。`,
              autoSend: false,
            });
          }, !writable);
          reviseBtn.setAttribute('data-dispatch', 'exec');

          const isReqEditOpen = rq.editOpenReqId === reqId;
          const inlineEditBtn = testBtn(
            isReqEditOpen ? '收起需求编辑' : '编辑需求内容与摘要',
            'req-detail-edit-btn',
            `st-btn st-btn-xs${isReqEditOpen ? ' is-active' : ''}`,
            () => {
              rq.editOpenReqId = isReqEditOpen ? null : reqId;
              remountRequirementsIfActive();
            },
          );
          const devGateBlocked = computeActiveReviewGateState(state, snap, curRepoId).blocked;
          const launchDevBtn = testBtn('发起开发会话 ›', 'req-detail-launch-dev-btn', 'st-btn st-btn-xs', () => {
            if (devGateBlocked) { onToast?.('存在未审阅内容，请先完成本轮审阅签收', { tone: 'warn' }); return; }
            opts.onOpenAnchorSession?.({
              anchor: reqAnchor, dispatchTier: 'exec', role: 'build', title: `开发执行：${reqHumanTitle}`,
              prompt: `请基于需求「${reqHumanTitle}」（${reqId}${reqSourcePath ? `，文件：${reqSourcePath}` : ''}）及关联规格/设计推进代码实现与聚焦测试验证。先核对边界与最小改动面，再受控落盘并跑通聚焦测试。`,
              autoSend: false,
            });
          }, !writable || devGateBlocked);
          if (devGateBlocked) launchDevBtn.title = '存在未审阅内容，完成本轮审阅签收后方可发起开发会话';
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
        edHead.append(mk('strong', `正在修改「${reqHumanTitle}」的处置状态`));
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
        reasonInp.placeholder = '填写处置理由…';
        reasonInp.value = rq.dispositionReason || '';
        reasonInp.setAttribute('data-testid', 'req-disposition-reason');
        reasonInp.addEventListener('input', () => { rq.dispositionReason = reasonInp.value; });

        const mergeInp = mk('input', null, 'st-input');
        mergeInp.style.maxWidth = '220px';
        mergeInp.placeholder = '选择或输入合并目标需求…';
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

        const saveDispBtn = testBtn(rq.dispositionSaving ? '保存中…' : '确认更新处置', 'req-disposition-save-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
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
              rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, snap);
            } else {
              triggerLoadRequirements(true);
            }
            onToast?.(`已更新「${reqHumanTitle}」处置状态为 ${DISPOSITION_META[rq.dispositionValue]?.label || rq.dispositionValue}`, { tone: 'emerald' });
          } catch (err) {
            if (err?.code === 'READONLY_HANDOFF_REQUIRED' || err?.payload?.handoffMarkdown) {
              rq.createReadOnlyHandoff = err.payload?.handoffMarkdown || err.payload?.markdown || err.message;
              rq.createFormOpen = true;
              onToast?.('当前需求台账只读，已生成标准化处置转交单', { tone: 'amber' });
            } else {
              onToast?.(err?.message || '更新处置状态失败', { tone: 'warn' });
            }
          } finally {
            rq.dispositionSaving = false;
            remountRequirementsIfActive();
          }
        }, rq.dispositionSaving);

        const cancelDispBtn = testBtn('取消', `req-disposition-cancel-${reqId}`, 'st-btn st-btn-xs', () => {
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
    titleText: activeDrawerKind === 'edit' ? '编辑已有制品' : '新建下游制品与建立关联',
    items,
    rq,
    onClose: () => {
      setActiveStage2Drawer(rq, null);
      remountRequirementsIfActive();
    },
  });
  wrap.append(primaryCanvas);

  // Tier 3: 默认折叠台账统计与源目录详情
  const reqFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  reqFold.setAttribute('data-testid', 'req-diagnostics-fold');
  reqFold.setAttribute('data-preserve-key', 'req-diagnostics-fold');
  reqFold.append(mk('summary', `需求台账分布与源目录明细（总计 ${counts.total} 条 | 已放弃 ${counts.abandoned} 条）`));
  const reqFoldBody = mk('div', null, 'st-page-diagnostics-body');
  reqFoldBody.append(mk(
    'div',
    `保留 ${counts.retained} | 已验证满足 ${counts.verified} | 暂缓 ${counts.deferred} | 已合并 ${counts.merged} | 已放弃 ${counts.abandoned} | 保存位置：${isUnconfRepo ? '本机工作台隔离台账' : '当前项目需求台账'}`,
    'st-muted-xs st-tabular',
  ));
  reqFold.append(reqFoldBody);
  wrap.append(reqFold);
}
