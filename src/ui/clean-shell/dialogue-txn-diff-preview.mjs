// @requirement REQ-STUDIO-028
// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// @spec SPEC-STUDIO-20261227
// 事务确认卡内折叠内容级 Diff 预览与原生只读宽屏 <dialog> 查看纯叶子组件（懒加载 GET /api/studio/txn/diff，纯安全 DOM 节点与 textContent）。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';

const OMITTED_REASON_LABELS = {
  get binary_file() { return t('dialogue.file_skipped_diff'); },
  get file_too_large() { return t('dialogue.file_256kb_skipped_row_diff'); },
  get preimage_omitted() { return t('dialogue.txn_expand_diff'); },
  get symlink_skipped() { return t('dialogue.security_skipped_read'); },
  get diff_complexity_exceeded() { return t('dialogue.change_row_ui'); },
};

function appendReadonlyDiffPayload(container, payload, { mk, badge, extraControls = [] }) {
  container.replaceChildren();
  if (!payload || payload.ok === false) {
    container.append(mk('div', resolveServerMessage(payload, 'dialogue.none_load_diff'), 'st-wb-inline-error'));
    return;
  }
  if (payload.discarded) {
    container.append(mk('div', resolveServerMessage(payload, 'dialogue.round_discard_restore'), 'st-muted-xs'));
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
  for (const ctrl of extraControls) {
    if (ctrl) metaRow.append(ctrl);
  }
  if ((metaRow.childNodes?.length || metaRow.children?.length || 0) > 0) container.append(metaRow);

  if (payload.omittedReason) {
    container.append(mk('div', OMITTED_REASON_LABELS[payload.omittedReason] || t('dialogue.skipped_row_diff_payload_omittedreason', { omitted_reason: payload.omittedReason }), 'st-muted-xs'));
    return;
  }

  const lines = Array.isArray(payload.lines) ? payload.lines : [];
  if (lines.length === 0) {
    container.append(mk('div', t('dialogue.none_row_diff'), 'st-muted-xs'));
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
  container.append(pre);
}

export function openReadonlyTxnDiffWideDialog(doc, {
  normalizedPath,
  payload,
  siblingPaths = [],
  onLoadSiblingDiff = null,
} = {}) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  const { mk, badge, testBtn } = createDom(doc);
  const existing = doc.querySelector?.('[data-testid="txn-file-diff-wide-dialog"]');
  if (existing) {
    try { existing.close?.(); } catch {}
    existing.remove?.();
  }

  const dialog = mk('dialog', null, 'st-txn-diff-wide-dialog');
  dialog.setAttribute('data-testid', 'txn-file-diff-wide-dialog');
  dialog.setAttribute('data-diff-file', normalizedPath || '');
  dialog.setAttribute('data-readonly', '1');
  dialog.setAttribute('aria-label', t('dialogue.txn_diff_wide_dialog_aria', { path: normalizedPath || '' }));

  const closeDialog = () => {
    try { dialog.close?.(); } catch {}
    dialog.open = false;
    dialog.removeAttribute?.('open');
    dialog.remove?.();
  };

  let activePath = String(normalizedPath || '').trim();
  const titleEl = mk('strong', activePath, 'st-primary-title');
  const linesHintEl = mk('span', '', 'st-muted-xs st-tabular');
  linesHintEl.setAttribute('data-testid', 'txn-file-diff-wide-lines-hint');

  const head = mk('div', null, 'st-focus-card-head st-txn-diff-wide-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    titleEl,
    badge(t('dialogue.txn_diff_wide_readonly_badge'), 'zinc'),
    linesHintEl,
  );
  const closeBtn = testBtn(t('shell.close'), 'txn-file-diff-wide-close-btn', 'st-btn st-btn-xs', closeDialog);
  head.append(titleWrap, closeBtn);

  const uniqueSiblings = Array.isArray(siblingPaths)
    ? [...new Set(siblingPaths.map(p => String(p || '').trim()).filter(Boolean))]
    : [];
  const switcherBar = uniqueSiblings.length > 1 && typeof onLoadSiblingDiff === 'function'
    ? mk('div', null, 'st-graph-controls st-txn-diff-wide-switcher')
    : null;
  const contentWrap = mk('div', null, 'st-txn-diff-wide-body-wrap');
  const content = mk('div', null, 'st-txn-diff-wide-body');
  content.setAttribute('data-testid', 'txn-file-diff-wide-body');
  const fadeHint = mk('div', null, 'st-txn-diff-wide-fade');
  fadeHint.setAttribute('aria-hidden', 'true');
  contentWrap.append(content, fadeHint);

  const syncScrollHint = nextPayload => {
    const lineCount = Array.isArray(nextPayload?.lines) ? nextPayload.lines.length : 0;
    if (lineCount > 0) {
      linesHintEl.textContent = lineCount > 24
        ? t('dialogue.txn_diff_wide_lines_scroll_hint', { count: lineCount })
        : t('dialogue.txn_diff_wide_lines_count', { count: lineCount });
    } else {
      linesHintEl.textContent = '';
    }
    const isScrollable = lineCount > 24 || (Number(content.scrollHeight) > Number(content.clientHeight) + 8);
    fadeHint.classList?.toggle?.('is-visible', Boolean(isScrollable));
  };

  const renderActivePayload = (pathStr, nextPayload) => {
    activePath = pathStr;
    dialog.setAttribute('data-diff-file', pathStr);
    dialog.setAttribute('aria-label', t('dialogue.txn_diff_wide_dialog_aria', { path: pathStr }));
    titleEl.textContent = pathStr;
    appendReadonlyDiffPayload(content, nextPayload, { mk, badge });
    syncScrollHint(nextPayload);
    if (switcherBar) {
      for (const pill of (switcherBar.querySelectorAll?.('[data-diff-switch-path]') || [])) {
        pill.classList?.toggle?.('is-active', pill.getAttribute('data-diff-switch-path') === pathStr);
      }
    }
  };

  if (switcherBar) {
    let switchSeq = 0;
    switcherBar.setAttribute('data-testid', 'txn-file-diff-wide-switcher');
    for (const sPath of uniqueSiblings) {
      const shortName = sPath.split('/').pop() || sPath;
      const sBtn = testBtn(shortName, null, `st-btn st-btn-xs${sPath === activePath ? ' is-active' : ''}`, async () => {
        if (sPath === activePath) return;
        const mySeq = ++switchSeq;
        content.replaceChildren(mk('div', t('dialogue.in_progress_load_row_diff'), 'st-muted-xs'));
        try {
          const loaded = await onLoadSiblingDiff(sPath);
          if (mySeq !== switchSeq) return;
          renderActivePayload(sPath, loaded);
        } catch (err) {
          if (mySeq !== switchSeq) return;
          content.replaceChildren(mk('div', resolveServerMessage(err, 'dialogue.read_txn_diff_failed'), 'st-wb-inline-error'));
        }
      });
      sBtn.title = sPath;
      sBtn.setAttribute('data-diff-switch-path', sPath);
      switcherBar.append(sBtn);
    }
  }

  content.addEventListener('scroll', () => {
    const remaining = (Number(content.scrollHeight) || 0) - (Number(content.scrollTop) || 0) - (Number(content.clientHeight) || 0);
    fadeHint.classList?.toggle?.('is-visible', remaining > 12);
  });

  renderActivePayload(activePath, payload);
  dialog.append(head, ...(switcherBar ? [switcherBar] : []), contentWrap);
  dialog.addEventListener('cancel', ev => {
    ev?.preventDefault?.();
    closeDialog();
  });
  dialog.addEventListener('keydown', ev => {
    if (ev?.key === 'Escape') {
      ev?.preventDefault?.();
      closeDialog();
    }
  });
  dialog.addEventListener('click', ev => {
    if (ev?.target === dialog) closeDialog();
  });

  (doc.body || doc.documentElement)?.append?.(dialog);
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
    } catch {
      dialog.open = true;
      dialog.setAttribute('open', '');
    }
  } else {
    dialog.open = true;
    dialog.setAttribute('open', '');
  }
  return dialog;
}

export function renderTxnFileDiffDetails(doc, {
  txnId,
  relPath,
  curRepoId,
  apiJson,
  dlg,
  defaultOpen = false,
  siblingPaths = [],
} = {}) {
  const { mk, badge, testBtn } = createDom(doc);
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
    const wideBtn = payload && payload.ok !== false && !payload.discarded
      ? testBtn(
          t('dialogue.txn_diff_wide_btn'),
          'txn-file-diff-wide-btn',
          'st-btn st-btn-xs',
          () => {
            const cached = dlg.txnDiffCache?.[cacheKey] || payload;
            const loadSiblingDiff = async siblingPath => {
              const sibKey = `${effectiveRepo}::${txnId}::${siblingPath}`;
              if (dlg.txnDiffCache?.[sibKey]) return dlg.txnDiffCache[sibKey];
              const repoParam = effectiveRepo ? `repo=${encodeURIComponent(effectiveRepo)}&` : '';
              const sibRes = await apiJson(`/api/studio/txn/diff?${repoParam}txnId=${encodeURIComponent(txnId)}&path=${encodeURIComponent(siblingPath)}`);
              dlg.txnDiffCache[sibKey] = sibRes;
              return sibRes;
            };
            openReadonlyTxnDiffWideDialog(doc, { normalizedPath, payload: cached, siblingPaths, onLoadSiblingDiff: loadSiblingDiff });
          },
        )
      : null;
    appendReadonlyDiffPayload(body, payload, { mk, badge, extraControls: wideBtn ? [wideBtn] : [] });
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
