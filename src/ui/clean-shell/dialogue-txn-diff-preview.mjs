// @requirement REQ-STUDIO-028
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// 事务确认卡内折叠内容级 Diff 预览纯叶子组件（懒加载 GET /api/studio/txn/diff，零反向依赖）。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';

const OMITTED_REASON_LABELS = {
  get binary_file() { return t('dialogue.file_skipped_diff'); },
  get file_too_large() { return t('dialogue.file_256kb_skipped_row_diff'); },
  get preimage_omitted() { return t('dialogue.txn_expand_diff'); },
  get symlink_skipped() { return t('dialogue.security_skipped_read'); },
  get diff_complexity_exceeded() { return t('dialogue.change_row_ui'); },
};
export function renderTxnFileDiffDetails(doc, {
  txnId,
  relPath,
  curRepoId,
  apiJson,
  dlg,
  defaultOpen = false,
} = {}) {
  const { mk, badge } = createDom(doc);
  if (!txnId || typeof apiJson !== 'function') return null;

  const normalizedPath = String(relPath || '').trim();
  if (!normalizedPath || normalizedPath === t('dialogue.file')) {
    const emptyHint = mk('div', t('dialogue.none_file_path'), 'st-muted-xs');
    emptyHint.setAttribute('data-testid', 'txn-file-diff-empty-path');
    return emptyHint;
  }

  const normalizedRepo = String(curRepoId || '').trim();
  const effectiveRepo = normalizedRepo && normalizedRepo !== 'default' ? normalizedRepo : '';

  const details = mk('details', null, 'st-txn-diff-details');
  details.setAttribute('data-testid', 'txn-file-diff-details');
  details.setAttribute('data-diff-file', normalizedPath);

  const summary = mk('summary', t('dialogue.text_ui_2166'), 'st-muted-xs st-txn-diff-summary');
  const body = mk('div', null, 'st-txn-diff-body');
  details.append(summary, body);

  const cacheKey = `${effectiveRepo}::${txnId}::${normalizedPath}`;
  dlg.txnDiffCache = dlg.txnDiffCache || {};

  const renderDiffPayload = (payload) => {
    body.replaceChildren();
    if (!payload || payload.ok === false) {
      body.append(mk('div', resolveServerMessage(payload, 'dialogue.none_load_diff'), 'st-wb-inline-error'));
      return;
    }
    if (payload.discarded) {
      body.append(mk('div', resolveServerMessage(payload, 'dialogue.round_discard_restore'), 'st-muted-xs'));
      return;
    }

    const metaRow = mk('div', null, 'st-graph-controls');
    if (Number(payload.addedLines || 0) > 0 || Number(payload.removedLines || 0) > 0) {
      metaRow.append(
        badge(`+${Number(payload.addedLines || 0)}`, 'emerald'),
        badge(`-${Number(payload.removedLines || 0)}`, 'rose'),
      );
    }
    if (payload.superseded) {
      metaRow.append(badge(t('dialogue.current_txn_baseline_disk_diff'), 'amber'));
    }
    if (payload.truncated) {
      metaRow.append(badge(t('dialogue.text_ui_2170'), 'zinc'));
    }
    if ((metaRow.childNodes?.length || metaRow.children?.length || 0) > 0) body.append(metaRow);

    if (payload.omittedReason) {
      body.append(mk('div', OMITTED_REASON_LABELS[payload.omittedReason] || t('dialogue.skipped_row_diff_payload_omittedreason', { omitted_reason: payload.omittedReason }), 'st-muted-xs'));
      return;
    }

    const lines = Array.isArray(payload.lines) ? payload.lines : [];
    if (lines.length === 0) {
      body.append(mk('div', t('dialogue.none_row_diff'), 'st-muted-xs'));
      return;
    }

    const pre = mk('pre', null, 'st-txn-diff-code st-tabular');
    for (const line of lines) {
      const row = mk('div', null, `st-txn-diff-line is-${line.type || 'ctx'}`);
      const prefix = line.type === 'add' ? '+' : (line.type === 'del' ? '-' : (line.type === 'sep' ? '...' : ' '));
      const oldNo = line.oldLine ? String(line.oldLine).padStart(4, ' ') : '    ';
      const newNo = line.newLine ? String(line.newLine).padStart(4, ' ') : '    ';
      row.textContent = line.type === 'sep'
        ? '        ...'
        : `${oldNo} ${newNo} ${prefix} ${line.text ?? ''}`;
      pre.append(row);
    }
    body.append(pre);
  };

  let loaded = false;
  let loading = false;
  const loadDiffIfNeeded = async () => {
    if (!details.open || loaded || loading) return;
    if (!normalizedPath || normalizedPath === t('dialogue.file')) {
      loaded = true;
      body.replaceChildren(mk('div', t('dialogue.none_file_path'), 'st-muted-xs'));
      return;
    }
    if (dlg.txnDiffCache[cacheKey]) {
      loaded = true;
      renderDiffPayload(dlg.txnDiffCache[cacheKey]);
      return;
    }
    loading = true;
    body.replaceChildren(mk('div', t('dialogue.in_progress_load_row_diff'), 'st-muted-xs'));
    try {
      const repoParam = effectiveRepo ? `repo=${encodeURIComponent(effectiveRepo)}&` : '';
      const res = await apiJson(
        `/api/studio/txn/diff?${repoParam}txnId=${encodeURIComponent(txnId)}&path=${encodeURIComponent(normalizedPath)}`,
      );
      dlg.txnDiffCache[cacheKey] = res;
      loaded = true;
      renderDiffPayload(res);
    } catch (err) {
      body.replaceChildren(mk('div', resolveServerMessage(err, 'dialogue.read_txn_diff_failed'), 'st-wb-inline-error'));
    } finally {
      loading = false;
    }
  };

  details.addEventListener('toggle', () => {
    void loadDiffIfNeeded();
  });

  if (defaultOpen) {
    details.open = true;
    if (typeof details.setAttribute === 'function') details.setAttribute('open', '');
    void loadDiffIfNeeded();
  }

  return details;
}
