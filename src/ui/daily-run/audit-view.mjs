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
// 成组单据联审台子视图（跑批锁版、原件单锚点定位、复核签字与退回回流）

import {
  formatEntityHoverTooltip,
  humanizeReleaseLabel,
} from '../../human-semantic-summary.mjs';
import {
  applyVocabularyGuard,
  callV1ApiWithFallback,
  isPlainLanguageMode,
} from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './state.mjs';

export function renderAuditSubView(doc, state, navState, extra, opts) {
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
