// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-04 阶段⑤过期 pending_confirm 预览影响数量与二次确认批量清理入口

import { t, resolveServerMessage } from '../../i18n.mjs';

function defaultMk(doc) {
  return (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
}

function defaultTestBtn(mk) {
  return (label, testId, cls, onClick, disabled = false) => {
    const btn = mk('button', label, cls || 'st-btn');
    btn.type = 'button';
    if (testId) btn.setAttribute('data-testid', testId);
    btn.disabled = Boolean(disabled);
    if (typeof onClick === 'function') btn.addEventListener('click', onClick);
    return btn;
  };
}

function getCleanupState(relState, state, repoId) {
  const bucket = relState && typeof relState === 'object'
    ? (relState.stage5CleanupByRepo = relState.stage5CleanupByRepo || {})
    : null;
  if (bucket) {
    if (!bucket[repoId]) {
      bucket[repoId] = { loading: false, applying: false, preview: null, confirmed: false, error: null, done: null };
    }
    return bucket[repoId];
  }
  if (state && typeof state === 'object') {
    state._stage5CleanupByRepo = state._stage5CleanupByRepo || {};
    if (!state._stage5CleanupByRepo[repoId]) {
      state._stage5CleanupByRepo[repoId] = { loading: false, applying: false, preview: null, confirmed: false, error: null, done: null };
    }
    return state._stage5CleanupByRepo[repoId];
  }
  return { loading: false, applying: false, preview: null, confirmed: false, error: null, done: null };
}

export function renderStage5PendingCleanupCard({
  doc = null,
  mk = null,
  badge = null,
  testBtn = null,
  curRepoId = '',
  writable = true,
  apiPost = null,
  relState = null,
  state = null,
  onToast = null,
  onRefresh = null,
} = {}) {
  if (!mk && doc) mk = defaultMk(doc);
  if (!mk) return null;
  if (!testBtn) testBtn = defaultTestBtn(mk);
  const container = mk('section', null, 'st-wb-subcard st-stage5-pending-cleanup');
  container.setAttribute('data-testid', 'stage5-pending-cleanup-card');
  const cs = getCleanupState(relState, state, curRepoId);

  const paint = () => {
    container.replaceChildren();
    const head = mk('div', null, 'st-focus-card-head');
    const statusText = cs.applying
      ? t('common.v018_stage5_pending_cleanup_preview_loading')
      : (cs.loading ? t('common.v018_stage5_pending_cleanup_preview_loading') : '');
    head.append(
      mk('strong', t('common.v018_stage5_pending_cleanup_preview')),
      ...(statusText ? [mk('span', statusText, 'st-muted-xs')] : []),
    );
    container.append(head);

    const previewBtn = testBtn(
      t('common.v018_stage5_pending_cleanup_preview'),
      'stage5-pending-cleanup-preview-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || !writable || cs.loading || cs.applying) return;
        cs.loading = true;
        cs.error = null;
        cs.done = null;
        cs.preview = null;
        cs.confirmed = false;
        paint();
        try {
          const res = await apiPost('/api/studio/txns/prune-stale', { repo: curRepoId, dryRun: true });
          cs.preview = res || {};
          cs.error = null;
        } catch (err) {
          const msg = resolveServerMessage(err, '') || (err?.message || '');
          cs.preview = null;
          cs.error = t('common.v018_stage5_pending_cleanup_failed', { message: msg });
          onToast?.(cs.error, { tone: 'warn' });
        } finally {
          cs.loading = false;
          paint();
        }
      },
      !writable || cs.loading || cs.applying || typeof apiPost !== 'function',
    );
    container.append(previewBtn);

    if (cs.error) {
      const errEl = mk('div', cs.error, 'st-notice-banner is-danger');
      errEl.setAttribute('data-testid', 'stage5-pending-cleanup-error');
      errEl.setAttribute('role', 'alert');
      container.append(errEl);
    }
    if (cs.done) {
      const doneEl = mk('div', t('common.v018_stage5_pending_cleanup_done', { count: cs.done.count }), 'st-muted-xs');
      doneEl.setAttribute('data-testid', 'stage5-pending-cleanup-done');
      container.append(doneEl);
      const nextStepEl = mk('div', t('common.v020_stage5_pending_cleanup_next_step'), 'st-notice-banner is-info');
      nextStepEl.setAttribute('data-testid', 'stage5-pending-cleanup-next-step');
      nextStepEl.setAttribute('role', 'status');
      container.append(nextStepEl);
    }

    if (!cs.preview || typeof cs.preview !== 'object') return;
    const preview = cs.preview;
    const staleList = Array.isArray(preview.stale) ? preview.stale : [];
    const count = Number(preview.affectedCount ?? preview.staleCount ?? staleList.length) || 0;
    const active = Number(preview.activeCount ?? 0) || 0;
    const summaryEl = mk('div', t('common.v018_stage5_pending_cleanup_preview_summary', { count: count, active: active }), 'st-muted-xs');
    summaryEl.setAttribute('data-testid', 'stage5-pending-cleanup-preview-summary');
    container.append(summaryEl);
    if (count === 0) {
      const noneEl = mk('div', t('common.v018_stage5_pending_cleanup_none'), 'st-muted-xs');
      noneEl.setAttribute('data-testid', 'stage5-pending-cleanup-none');
      container.append(noneEl);
      return;
    }

    const list = mk('div', null, 'st-focus-stack');
    list.setAttribute('data-testid', 'stage5-pending-cleanup-list');
    for (const item of staleList) {
      const txnId = String(item?.txnId || '');
      const paths = Array.isArray(item?.paths) ? item.paths.join(', ') : '';
      list.append(mk('div', `${txnId} ${paths}`.trim(), 'st-muted-xs st-tabular'));
    }
    container.append(list);

    const checkLabel = mk('label', null, 'st-graph-controls');
    const checkInput = mk('input');
    checkInput.type = 'checkbox';
    checkInput.checked = Boolean(cs.confirmed);
    checkInput.setAttribute('data-testid', 'stage5-pending-cleanup-confirm-checkbox');
    checkInput.addEventListener('change', ev => {
      const targetChecked = ev?.target && 'checked' in ev.target ? ev.target.checked : checkInput.checked;
      cs.confirmed = Boolean(targetChecked);
      paint();
    });
    checkLabel.append(checkInput, mk('span', t('common.v018_stage5_pending_cleanup_confirm_label'), 'st-muted-xs'));
    container.append(checkLabel);

    const previewDigest = typeof preview.previewDigest === 'string' ? preview.previewDigest.trim() : '';
    const applyBtn = testBtn(
      t('common.v018_stage5_pending_cleanup_apply', { count: count }),
      'stage5-pending-cleanup-apply-btn',
      'st-btn st-btn-xs st-btn-emerald',
      async () => {
        if (typeof apiPost !== 'function' || !writable || cs.applying) return;
        if (!cs.confirmed || !previewDigest) {
          const msg = t('common.v018_stage5_pending_cleanup_requires_confirm');
          cs.error = msg;
          onToast?.(msg, { tone: 'warn' });
          paint();
          return;
        }
        cs.applying = true;
        cs.error = null;
        cs.done = null;
        paint();
        try {
          const res = await apiPost('/api/studio/txns/prune-stale', {
            repo: curRepoId,
            dryRun: false,
            hitlConfirmed: true,
            previewDigest,
          });
          const prunedCount = Number(res?.prunedCount ?? res?.affectedCount ?? 0) || 0;
          cs.preview = null;
          cs.confirmed = false;
          cs.done = { count: prunedCount };
          cs.applying = false;
          onToast?.(t('common.v018_stage5_pending_cleanup_done', { count: prunedCount }), { tone: 'emerald' });
          paint();
          try {
            await Promise.resolve(onRefresh?.());
          } catch (refreshErr) {
            const msg = resolveServerMessage(refreshErr, '') || (refreshErr?.message || '');
            cs.error = t('common.v018_stage5_pending_cleanup_failed', { message: msg });
            onToast?.(cs.error, { tone: 'warn' });
          }
        } catch (err) {
          const msg = resolveServerMessage(err, '') || (err?.message || '');
          cs.error = t('common.v018_stage5_pending_cleanup_failed', { message: msg });
          cs.preview = null;
          cs.confirmed = false;
          onToast?.(cs.error, { tone: 'warn' });
        } finally {
          cs.applying = false;
          paint();
        }
      },
      !writable || !cs.confirmed || cs.applying || !previewDigest,
    );
    applyBtn.setAttribute('data-dispatch', 'exec');
    container.append(applyBtn);
  };

  paint();
  return container;
}
