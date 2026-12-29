// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 阶段⑤交付前待结项需求池条目折叠卡片：复用官方 /api/studio/inbox/resolve 支持单条与批量结项。

import { resolveServerMessage, t } from '../../i18n.mjs';
import { getInboxDisplayId, isPendingInboxStatus, truncateInboxTitle } from './inbox-display-helpers.mjs';
import { bindDetailsToggle, createDom } from './shared-dom.mjs';

export function renderStage5InboxResolveCard(doc, {
  state,
  relState,
  curRepoId,
  writable = true,
  isReadOnlyConsumer = false,
  apiJson = null,
  apiPost = null,
  onToast = null,
} = {}) {
  if (!doc || isReadOnlyConsumer || !curRepoId) return null;
  if (
    state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer'
  ) {
    return null;
  }
  const { mk, badge, testBtn } = createDom(doc);
  relState.stage5InboxByRepo = relState.stage5InboxByRepo || {};
  relState.stage5InboxOpenByRepo = relState.stage5InboxOpenByRepo || {};
  relState.stage5InboxSelectedByRepo = relState.stage5InboxSelectedByRepo || {};
  relState.stage5InboxLoadingByRepo = relState.stage5InboxLoadingByRepo || {};
  relState.stage5InboxBusyByRepo = relState.stage5InboxBusyByRepo || {};
  relState.stage5InboxErrorByRepo = relState.stage5InboxErrorByRepo || {};
  relState.stage5InboxNoteByRepo = relState.stage5InboxNoteByRepo || {};

  const fold = mk('details', null, 'st-card st-wb-subcard st-stage5-inbox-resolve-card');
  fold.setAttribute('data-testid', 'stage5-inbox-resolve-card');
  fold.setAttribute('data-preserve-key', 'stage5-inbox-resolve-card');
  const getPendingItems = () => {
    const bucket = relState.stage5InboxByRepo[curRepoId];
    const items = Array.isArray(bucket?.items) ? bucket.items : [];
    return items.filter(it => isPendingInboxStatus(it?.status));
  };
  const formatTitle = () => {
    if (!relState.stage5InboxByRepo[curRepoId]) return t('release.stage5_inbox_resolve_title');
    return t('release.stage5_inbox_resolve_title_count', { count: getPendingItems().length });
  };
  const summaryEl = mk('summary', formatTitle());
  fold.append(summaryEl);
  const body = mk('div', null, 'st-focus-stack');
  fold.append(body);

  const syncSummary = () => { summaryEl.textContent = formatTitle(); };

  const loadInbox = ({ force = false } = {}) => {
    if (typeof apiJson !== 'function' || relState.stage5InboxLoadingByRepo[curRepoId]) return;
    if (!force && relState.stage5InboxByRepo[curRepoId]) return;
    relState.stage5InboxLoadingByRepo[curRepoId] = true;
    relState.stage5InboxErrorByRepo[curRepoId] = null;
    if (fold.open) paint();
    Promise.resolve(apiJson(`/api/studio/inbox/list?repo=${encodeURIComponent(curRepoId)}`, { cache: 'no-store' }))
      .then(res => {
        if (!res || res.ok === false) throw new Error(res?.error || 'inbox_load_failed');
        relState.stage5InboxByRepo[curRepoId] = { items: Array.isArray(res.items) ? res.items : [], missing: res.missing === true };
      })
      .catch(err => {
        relState.stage5InboxErrorByRepo[curRepoId] = resolveServerMessage(err, 'requirements.inbox_load_failed');
      })
      .finally(() => {
        relState.stage5InboxLoadingByRepo[curRepoId] = false;
        syncSummary();
        if (fold.open) paint();
      });
  };

  const resolveIds = async ids => {
    if (!writable || typeof apiPost !== 'function' || !Array.isArray(ids) || ids.length === 0) return;
    if (relState.stage5InboxBusyByRepo[curRepoId]) return;
    relState.stage5InboxBusyByRepo[curRepoId] = true;
    paint();
    try {
      const note = String(relState.stage5InboxNoteByRepo[curRepoId] || '').trim() || t('requirements.inbox_resolve_default_note');
      const res = await apiPost('/api/studio/inbox/resolve', { repoId: curRepoId, ideaIds: ids, status: 'resolved', note });
      if (!res || res.ok === false) throw new Error(res?.error || 'inbox_resolve_failed');
      const sel = relState.stage5InboxSelectedByRepo[curRepoId];
      if (sel instanceof Set) {
        for (const id of ids) sel.delete(id);
      }
      onToast?.(
        ids.length === 1
          ? t('requirements.inbox_resolve_done', { id: ids[0] })
          : t('release.stage5_inbox_resolve_batch_done', { count: res.count || ids.length }),
        { tone: 'emerald' },
      );
      relState.stage5InboxBusyByRepo[curRepoId] = false;
      loadInbox({ force: true });
    } catch (err) {
      relState.stage5InboxBusyByRepo[curRepoId] = false;
      const msg = resolveServerMessage(err, 'requirements.inbox_action_failed');
      onToast?.(t('requirements.inbox_action_failed', { message: msg }), { tone: 'warn' });
      paint();
    }
  };

  const paint = () => {
    syncSummary();
    body.replaceChildren();
    body.append(mk('div', t('release.stage5_inbox_resolve_hint'), 'st-muted-xs'));
    if (relState.stage5InboxLoadingByRepo[curRepoId]) {
      body.append(mk('div', t('release.stage5_inbox_resolve_loading'), 'st-muted-xs'));
      return;
    }
    if (relState.stage5InboxErrorByRepo[curRepoId]) {
      body.append(mk('div', relState.stage5InboxErrorByRepo[curRepoId], 'st-wb-inline-error'));
      return;
    }
    const pending = getPendingItems();
    if (pending.length === 0) {
      body.append(mk('div', t('release.stage5_inbox_resolve_empty'), 'st-muted-xs'));
      return;
    }
    if (!(relState.stage5InboxSelectedByRepo[curRepoId] instanceof Set)) {
      relState.stage5InboxSelectedByRepo[curRepoId] = new Set();
    }
    const selectedSet = relState.stage5InboxSelectedByRepo[curRepoId];
    const busy = Boolean(relState.stage5InboxBusyByRepo[curRepoId]);
    const ctrlRow = mk('div', null, 'st-graph-controls');
    const selectAllLbl = mk('label', null, 'st-wb-check-label');
    const selectAllCb = mk('input');
    selectAllCb.type = 'checkbox';
    selectAllCb.disabled = !writable || busy;
    selectAllCb.checked = pending.every(it => selectedSet.has(String(it.id || '')));
    selectAllCb.setAttribute('data-testid', 'stage5-inbox-select-all');
    selectAllCb.addEventListener('change', () => {
      if (selectAllCb.checked) pending.forEach(it => { if (it?.id) selectedSet.add(String(it.id)); });
      else selectedSet.clear();
      paint();
    });
    selectAllLbl.append(selectAllCb, mk('span', t('release.stage5_inbox_resolve_select_all'), 'st-muted-xs'));
    const noteInp = mk('input', null, 'st-input');
    noteInp.type = 'text';
    noteInp.placeholder = t('release.stage5_inbox_resolve_note_placeholder');
    noteInp.value = String(relState.stage5InboxNoteByRepo[curRepoId] || '');
    noteInp.disabled = !writable || busy;
    noteInp.addEventListener('input', () => { relState.stage5InboxNoteByRepo[curRepoId] = noteInp.value; });
    const batchBtn = testBtn(
      t('release.stage5_inbox_resolve_batch_btn', { count: selectedSet.size }),
      'stage5-inbox-resolve-batch-btn',
      'st-btn st-btn-xs',
      () => void resolveIds([...selectedSet]),
      !writable || busy || selectedSet.size === 0 || typeof apiPost !== 'function',
    );
    ctrlRow.append(selectAllLbl, noteInp, batchBtn);
    body.append(ctrlRow);

    const list = mk('div', null, 'st-focus-stack');
    list.setAttribute('data-testid', 'stage5-inbox-resolve-list');
    for (const item of pending) {
      const id = String(item?.id || '').trim();
      const displayId = getInboxDisplayId(item);
      const row = mk('div', null, 'st-wb-subcard st-graph-controls');
      row.setAttribute('data-testid', `stage5-inbox-item-${id || 'unknown'}`);
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = selectedSet.has(id);
      cb.disabled = !writable || busy || !id;
      cb.setAttribute('data-testid', `stage5-inbox-check-${id}`);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedSet.add(id);
        else selectedSet.delete(id);
        paint();
      });
      const titleTrunc = truncateInboxTitle(String(item?.title || id), 64);
      const singleBtn = testBtn(
        t('release.stage5_inbox_resolve_single_btn'),
        `stage5-inbox-resolve-btn-${id}`,
        'st-btn st-btn-xs',
        () => void resolveIds([id]),
        !writable || busy || !id || typeof apiPost !== 'function',
      );
      row.append(cb, badge(displayId || id, 'amber'), mk('span', titleTrunc.text, 'st-muted-xs'), singleBtn);
      list.append(row);
    }
    body.append(list);
  };

  bindDetailsToggle(fold, {
    getOpen: () => Boolean(relState.stage5InboxOpenByRepo[curRepoId]),
    setOpen: openNow => { relState.stage5InboxOpenByRepo[curRepoId] = openNow; },
    onOpen: ({ initial }) => {
      loadInbox({ force: !initial && !relState.stage5InboxByRepo[curRepoId] });
      paint();
    },
    onClose: () => { body.replaceChildren(); },
  });
  return fold;
}
