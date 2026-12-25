// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-04 阶段②右侧抽屉收据归档列表、详情与门禁自动刷新

import { t, resolveServerMessage } from '../../i18n.mjs';

function createNode(doc, tag, text, cls) {
  const node = doc.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function getRefreshState(state) {
  if (!state || typeof state !== 'object') return { status: 'idle', error: null };
  if (!state._stage2ReceiptRefresh || typeof state._stage2ReceiptRefresh !== 'object') {
    state._stage2ReceiptRefresh = { status: 'idle', error: null, updatedAt: null };
  }
  return state._stage2ReceiptRefresh;
}

export async function refreshStage2GateAfterReceiptChange({
  state,
  repoId = null,
  apiJson,
  onRefreshGate = null,
} = {}) {
  const refreshState = getRefreshState(state);
  refreshState.status = 'loading';
  refreshState.error = null;
  const rid = String(repoId || state?.repoId || '').trim();
  try {
    if (typeof apiJson !== 'function') throw new Error('API_JSON_UNAVAILABLE');
    if (!rid) throw new Error('REPO_SCOPE_REQUIRED');
    const res = await apiJson(`/api/studio/repo?repo=${encodeURIComponent(rid)}&module=requirements&refresh=1`);
    if (!res || res.ok === false) throw new Error(res?.error || 'REFRESH_FAILED');
    if (res.snapshot && state && typeof state === 'object') state.snap = res.snapshot;
    refreshState.status = 'success';
    refreshState.error = null;
    refreshState.updatedAt = Date.now();
    try { await Promise.resolve(onRefreshGate?.(res)); } catch {}
    return { ok: true, snapshot: res.snapshot || state?.snap || null };
  } catch (err) {
    refreshState.status = 'failed';
    refreshState.error = resolveServerMessage(err, '') || (err?.message || '');
    refreshState.updatedAt = Date.now();
    return { ok: false, error: refreshState.error };
  }
}

export function renderStage2ReceiptArchiveCard(doc, {
  state,
  repoId = null,
  apiJson = null,
  onRefreshGate = null,
} = {}) {
  if (!doc) return null;
  const container = createNode(doc, 'section', null, 'st-reader-dock-group st-stage2-receipt-archive');
  container.setAttribute('data-testid', 'stage2-receipt-archive');
  const refreshState = getRefreshState(state);

  const paint = () => {
    container.replaceChildren();
    const receiptSummary = state?.snap?.independentReviewSummary || null;
    const receipts = Array.isArray(receiptSummary?.receipts) ? receiptSummary.receipts : [];
    const head = createNode(doc, 'div', null, 'st-focus-card-head');
    head.append(createNode(doc, 'strong', t('common.v018_stage2_receipt_archive_title'), 'st-reader-dock-group-title'));
    container.append(head);

    if (refreshState.status === 'loading') {
      const loadingEl = createNode(doc, 'div', t('common.v018_stage2_receipt_refreshing'), 'st-muted-xs');
      loadingEl.setAttribute('data-testid', 'stage2-receipt-refresh-loading');
      container.append(loadingEl);
      return;
    }
    if (refreshState.status === 'failed') {
      const failEl = createNode(
        doc,
        'div',
        t('common.v018_stage2_receipt_refresh_failed', { message: refreshState.error || '' }),
        'st-notice-banner is-danger',
      );
      failEl.setAttribute('data-testid', 'stage2-receipt-refresh-error');
      failEl.setAttribute('role', 'alert');
      container.append(failEl);
      return;
    }
    if (receipts.length === 0) {
      const emptyEl = createNode(doc, 'div', t('common.v018_stage2_receipt_archive_empty'), 'st-muted-xs');
      emptyEl.setAttribute('data-testid', 'stage2-receipt-empty');
      container.append(emptyEl);
      return;
    }
    const listFold = createNode(doc, 'details', null, 'st-ind-review-details');
    listFold.setAttribute('data-testid', 'stage2-receipt-archive-fold');
    listFold.append(createNode(doc, 'summary', `${t('common.v018_stage2_receipt_archive_title')} (${receipts.length})`));
    const list = createNode(doc, 'div', null, 'st-focus-stack');
    list.setAttribute('data-testid', 'stage2-receipt-list');
    for (const receipt of receipts) {
      const item = createNode(doc, 'div', null, 'st-wb-subcard st-focus-stack');
      item.setAttribute('data-testid', 'stage2-receipt-item');
      const reviewFile = String(receipt?.reviewFile || receipt?.fileName || '');
      const fileName = String(receipt?.fileName || reviewFile.split('/').pop() || 'review.json');
      item.setAttribute('data-review-file', reviewFile);
      const decision = String(receipt?.decision || receipt?.verdict || receipt?.status || '-');
      const hashStatus = String(receipt?.hashStatus || receipt?.status || '-');
      const row = createNode(doc, 'div', null, 'st-graph-controls');
      row.append(
        createNode(doc, 'strong', fileName, 'st-muted-xs st-tabular'),
        createNode(doc, 'span', `${t('common.v018_stage2_receipt_decision')}: ${decision}`, 'st-muted-xs'),
        createNode(doc, 'span', `${t('common.v018_stage2_receipt_status')}: ${hashStatus}`, 'st-muted-xs'),
      );
      item.append(row);

      const detail = doc.createElement('details');
      detail.className = 'st-ind-review-details';
      detail.setAttribute('data-testid', 'stage2-receipt-detail');
      const detailSummary = doc.createElement('summary');
      detailSummary.textContent = t('common.v018_stage2_receipt_detail');
      const detailBody = createNode(doc, 'div', null, 'st-muted-xs st-focus-stack');
      const reviewer = String(receipt?.reviewer || '-');
      detailBody.append(
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_file')}: ${reviewFile || fileName}`, 'st-tabular'),
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_decision')}: ${decision}`),
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_reviewer')}: ${reviewer}`),
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_status')}: ${hashStatus}`),
      );
      const targets = Array.isArray(receipt?.targets) ? receipt.targets : [];
      if (targets.length > 0) {
        for (const target of targets) {
          detailBody.append(createNode(
            doc,
            'div',
            `${String(target?.path || '')} [${String(target?.status || '-')}]`,
            'st-tabular',
          ));
        }
      }
      if (receipt?.summary) {
        detailBody.append(createNode(doc, 'div', String(receipt.summary)));
      }
      detail.append(detailSummary, detailBody);
      item.append(detail);
      list.append(item);
    }
    listFold.append(list);
    container.append(listFold);
  };

  paint();
  return container;
}
