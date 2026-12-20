// @requirement REQ-STUDIO-028
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// 事务确认卡内折叠内容级 Diff 预览纯叶子组件（懒加载 GET /api/studio/txn/diff，零反向依赖）。

import { createDom } from './shared-dom.mjs';

const OMITTED_REASON_LABELS = {
  binary_file: '二进制文件，已跳过文本对比。',
  file_too_large: '文件超过 256KB 预览上限，已跳过逐行对比。',
  preimage_omitted: '事务前像超出体积上限未落盘，暂不可展开对比。',
  symlink_skipped: '检测到符号链接，安全守卫已跳过读取。',
  diff_complexity_exceeded: '单次修改跨度过大，已省略逐行细节以避免界面卡顿。',
};

export function renderTxnFileDiffDetails(doc, {
  txnId,
  relPath,
  curRepoId,
  apiJson,
  dlg,
} = {}) {
  const { mk, badge } = createDom(doc);
  if (!txnId || typeof apiJson !== 'function') return null;

  const normalizedPath = String(relPath || '').trim();
  if (!normalizedPath || normalizedPath === '未知文件') {
    const emptyHint = mk('div', '暂无可预览的文件改动路径', 'st-muted-xs');
    emptyHint.setAttribute('data-testid', 'txn-file-diff-empty-path');
    return emptyHint;
  }

  const normalizedRepo = String(curRepoId || '').trim();
  const effectiveRepo = normalizedRepo && normalizedRepo !== 'default' ? normalizedRepo : '';

  const details = mk('details', null, 'st-txn-diff-details');
  details.setAttribute('data-testid', 'txn-file-diff-details');
  details.setAttribute('data-diff-file', normalizedPath);

  const summary = mk('summary', '查看改动细节', 'st-muted-xs st-txn-diff-summary');
  const body = mk('div', null, 'st-txn-diff-body');
  details.append(summary, body);

  const cacheKey = `${effectiveRepo}::${txnId}::${normalizedPath}`;
  dlg.txnDiffCache = dlg.txnDiffCache || {};

  const renderDiffPayload = (payload) => {
    body.replaceChildren();
    if (!payload || payload.ok === false) {
      body.append(mk('div', payload?.error || '暂无法加载改动对比。', 'st-wb-inline-error'));
      return;
    }
    if (payload.discarded) {
      body.append(mk('div', payload.message || '本轮改动已放弃还原。', 'st-muted-xs'));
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
      metaRow.append(badge('当前展示本事务前基线与最新磁盘的累计差异', 'amber'));
    }
    if (payload.truncated) {
      metaRow.append(badge('已截断长输出', 'zinc'));
    }
    if (metaRow.childNodes.length > 0) body.append(metaRow);

    if (payload.omittedReason) {
      body.append(mk('div', OMITTED_REASON_LABELS[payload.omittedReason] || `已跳过逐行对比（${payload.omittedReason}）。`, 'st-muted-xs'));
      return;
    }

    const lines = Array.isArray(payload.lines) ? payload.lines : [];
    if (lines.length === 0) {
      body.append(mk('div', '前后文本内容一致，无逐行差异。', 'st-muted-xs'));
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
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return;
    if (!normalizedPath || normalizedPath === '未知文件') {
      loaded = true;
      body.replaceChildren(mk('div', '暂无可预览的文件改动路径', 'st-muted-xs'));
      return;
    }
    if (dlg.txnDiffCache[cacheKey]) {
      loaded = true;
      renderDiffPayload(dlg.txnDiffCache[cacheKey]);
      return;
    }
    body.replaceChildren(mk('div', '正在加载逐行差异…', 'st-muted-xs'));
    try {
      const repoParam = effectiveRepo ? `repo=${encodeURIComponent(effectiveRepo)}&` : '';
      const res = await apiJson(
        `/api/studio/txn/diff?${repoParam}txnId=${encodeURIComponent(txnId)}&path=${encodeURIComponent(normalizedPath)}`,
      );
      dlg.txnDiffCache[cacheKey] = res;
      loaded = true;
      renderDiffPayload(res);
    } catch (err) {
      body.replaceChildren(mk('div', err?.message || '读取事务差异失败。', 'st-wb-inline-error'));
    }
  });

  return details;
}
