// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// 需求台账新建条目与提交前查重比对表单组件

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { bindDetailsToggle, createDom } from './shared-dom.mjs';
import {
  formatInboxStatusMeta,
  getInboxDisplayId,
  isPendingInboxStatus,
  truncateInboxTitle,
} from './inbox-display-helpers.mjs';
import { normalizeRequirementsPayload } from './requirements-mod-shared.mjs';
import { setActiveStage2Drawer } from './requirements-mod-drawer-host.mjs';
import { ensureSilentCsrfToken } from '../app/api-and-feedback.mjs';
import { state as appState } from '../app/state-and-dom.mjs';

export function renderRequirementsInboxPanel(doc, {
  state,
  rq,
  curRepoId,
  writable,
  apiJson,
  apiPost = null,
  onToast,
  remountRequirementsIfActive,
}) {
  const isLockedOrColleague = Boolean(
    state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (isLockedOrColleague) return null;
  const { mk, badge, testBtn } = createDom(doc);
  rq.inboxByRepo = rq.inboxByRepo || {};
  rq.inboxLoadingByRepo = rq.inboxLoadingByRepo || {};
  rq.inboxFilterByRepo = rq.inboxFilterByRepo || {};
  rq.inboxErrorByRepo = rq.inboxErrorByRepo || {};
  rq.inboxPanelOpenByRepo = rq.inboxPanelOpenByRepo || {};
  rq.inboxNeedsRefreshByRepo = rq.inboxNeedsRefreshByRepo || {};
  rq.inboxRefreshByRepo = rq.inboxRefreshByRepo || {};
  const fold = mk('details', null, 'st-card st-wb-subcard st-req-inbox-panel');
  fold.setAttribute('data-testid', 'req-inbox-panel');
  fold.setAttribute('data-preserve-key', 'req-inbox-panel');
  const formatSummaryTitle = () => (rq.inboxByRepo[curRepoId]
    ? t('requirements.inbox_panel_title_count', { count: Array.isArray(rq.inboxByRepo[curRepoId].items) ? rq.inboxByRepo[curRepoId].items.length : 0 })
    : t('requirements.inbox_panel_title'));
  const summaryEl = mk('summary', formatSummaryTitle());
  fold.append(summaryEl);
  const body = mk('div', null, 'st-focus-stack');
  const syncSummaryText = () => {
    summaryEl.textContent = formatSummaryTitle();
  };
  const loadInbox = ({ force = false } = {}) => {
    if (rq.inboxLoadingByRepo[curRepoId]) return;
    if (!force && rq.inboxByRepo[curRepoId] && !rq.inboxNeedsRefreshByRepo[curRepoId]) return;
    if (typeof apiJson !== 'function') return;
    rq.inboxNeedsRefreshByRepo[curRepoId] = false;
    rq.inboxLoadingByRepo[curRepoId] = true;
    rq.inboxErrorByRepo[curRepoId] = null;
    if (fold.open) buildBodyContent();
    Promise.resolve(apiJson(`/api/studio/inbox/list?repo=${encodeURIComponent(curRepoId)}`, { cache: 'no-store' }))
      .then(res => {
        if (!res || res.ok === false) throw new Error(res?.error || 'inbox_load_failed');
        rq.inboxByRepo[curRepoId] = {
          items: Array.isArray(res.items) ? res.items : [],
          missing: res.missing === true,
        };
        rq.inboxErrorByRepo[curRepoId] = null;
      })
      .catch(err => {
        rq.inboxErrorByRepo[curRepoId] = resolveServerMessage(err, 'requirements.inbox_load_failed');
      })
      .finally(() => {
        rq.inboxLoadingByRepo[curRepoId] = false;
        syncSummaryText();
        if (fold.open) buildBodyContent();
      });
  };
  rq.inboxRefreshByRepo[curRepoId] = ({ force = true } = {}) => loadInbox({ force });
  const buildBodyContent = () => {
    const inboxState = rq.inboxByRepo[curRepoId] || null;
    syncSummaryText();
    body.replaceChildren();
    body.append(mk('div', t('requirements.inbox_panel_hint'), 'st-muted-xs'));
    const filterRow = mk('div', null, 'st-graph-controls');
    filterRow.append(mk('span', t('requirements.inbox_filter_label'), 'st-muted-xs'));
    const filterSel = mk('select', null, 'st-select');
    filterSel.setAttribute('data-testid', 'req-inbox-filter');
    for (const [val, label] of [
      ['captured', t('requirements.inbox_filter_captured')],
      ['all', t('requirements.inbox_filter_all')],
    ]) {
      const opt = mk('option', label);
      opt.value = val;
      if ((rq.inboxFilterByRepo[curRepoId] || 'captured') === val) opt.selected = true;
      filterSel.append(opt);
    }
    filterSel.value = rq.inboxFilterByRepo[curRepoId] || 'captured';
    filterSel.addEventListener('change', () => {
      rq.inboxFilterByRepo[curRepoId] = filterSel.value;
      buildBodyContent();
    });
    filterRow.append(filterSel);
    body.append(filterRow);
    if (rq.inboxLoadingByRepo[curRepoId]) {
      body.append(mk('div', t('requirements.inbox_loading'), 'st-muted-xs'));
      return;
    }
    if (rq.inboxErrorByRepo[curRepoId]) {
      body.append(mk('div', rq.inboxErrorByRepo[curRepoId], 'st-wb-inline-error'));
      return;
    }
    if (!inboxState) return;
    if (inboxState.missing) {
      body.append(mk('div', t('requirements.inbox_missing'), 'st-muted-xs'));
      return;
    }
    const filter = rq.inboxFilterByRepo[curRepoId] || 'captured';
    const itemsAll = Array.isArray(inboxState.items) ? inboxState.items : [];
    const items = filter === 'all'
      ? itemsAll
      : itemsAll.filter(it => isPendingInboxStatus(it?.status));
    if (items.length === 0) {
      body.append(mk('div', t('requirements.inbox_empty_filtered'), 'st-muted-xs'));
      return;
    }
    const listBox = mk('div', null, 'st-focus-stack');
    listBox.setAttribute('data-testid', 'req-inbox-list');
    for (const item of items) {
      const itemId = String(item?.id || '');
      const displayId = getInboxDisplayId(item);
      const itemBox = mk('div', null, 'st-wb-subcard st-focus-stack');
      itemBox.setAttribute('data-testid', `req-inbox-item-${itemId || 'unknown'}`);
      if (displayId) itemBox.setAttribute('data-idea-id', displayId);
      const head = mk('div', null, 'st-focus-card-head');
      const statusMeta = formatInboxStatusMeta(item?.status);
      const rawTitle = String(item?.title || '').trim() || t('requirements.inbox_untitled_item');
      const titleTrunc = truncateInboxTitle(rawTitle, 72);
      const titleEl = mk('strong', titleTrunc.text, 'st-primary-title');
      titleEl.title = titleTrunc.fullText;
      head.append(
        titleEl,
        badge(statusMeta.label, statusMeta.tone),
      );
      itemBox.append(head);
      if (item?.summary) {
        const summaryTrunc = truncateInboxTitle(String(item.summary), 600);
        const summaryEl = mk('div', summaryTrunc.text, 'st-muted-xs');
        if (summaryTrunc.truncated) summaryEl.title = summaryTrunc.fullText;
        itemBox.append(summaryEl);
      }
      const metaRow = mk('div', null, 'st-graph-controls');
      if (displayId) {
        const idEl = mk('span', displayId, 'st-muted-xs st-tabular');
        idEl.setAttribute('data-idea-id', displayId);
        metaRow.append(idEl);
      }
      if (item?.source) metaRow.append(mk('span', t('requirements.inbox_source_label', { source: String(item.source).slice(0, 120) }), 'st-muted-xs'));
      if (item?.capturedAt) metaRow.append(mk('span', t('requirements.inbox_captured_at_label', { captured_at: String(item.capturedAt).slice(0, 64) }), 'st-muted-xs'));
      metaRow.append(testBtn(
        t('requirements.inbox_prefill_btn'),
        `req-inbox-prefill-btn-${itemId}`,
        'st-btn st-btn-xs',
        () => {
          if (!writable) return;
          rq.draftForm = {
            ...(rq.draftForm || {}),
            title: String(item?.title || itemId || '').slice(0, 120),
            quote: String(item?.summary || item?.title || '').slice(0, 2000),
            context: String(item?.summary || item?.title || '').slice(0, 2000),
            outcome: '',
            pendingQuestions: '',
            category: 'business',
            status: '',
            customId: '',
          };
          rq.createFormOpen = true;
          rq.createFormPrefilled = true;
          rq.dedupResult = null;
          rq.createError = null;
          rq.createReadOnlyHandoff = null;
          setActiveStage2Drawer(rq, null);
          onToast?.(t('requirements.inbox_prefill_done'), { tone: 'emerald' });
          remountRequirementsIfActive?.();
        },
        !writable,
      ));
      if (writable && typeof apiPost === 'function' && isPendingInboxStatus(item?.status) && itemId) {
        rq.inboxBusyById = rq.inboxBusyById || {};
        const busyKey = `${curRepoId}:${itemId}`;
        const itemBusy = Boolean(rq.inboxBusyById[busyKey]);
        const runInboxItemAction = async (kind) => {
          if (rq.inboxBusyById[busyKey]) return;
          rq.inboxBusyById[busyKey] = true;
          if (fold.open) buildBodyContent();
          try {
            const url = kind === 'resolve' ? '/api/studio/inbox/resolve' : '/api/studio/inbox/reject';
            const body = kind === 'resolve'
              ? { repoId: curRepoId, ideaIds: [itemId], status: 'resolved', note: t('requirements.inbox_resolve_default_note') }
              : { repoId: curRepoId, ideaId: itemId, note: t('requirements.inbox_reject_default_note') };
            const res = await apiPost(url, body);
            if (!res || res.ok === false) throw new Error(res?.error || (kind === 'resolve' ? 'inbox_resolve_failed' : 'inbox_reject_failed'));
            onToast?.(
              kind === 'resolve'
                ? t('requirements.inbox_resolve_done', { id: displayId || itemId })
                : t('requirements.inbox_reject_done', { id: displayId || itemId }),
              { tone: 'emerald' },
            );
            loadInbox({ force: true });
          } catch (err) {
            const msg = resolveServerMessage(err, 'requirements.inbox_action_failed');
            onToast?.(t('requirements.inbox_action_failed', { message: msg }), { tone: 'warn' });
          } finally {
            rq.inboxBusyById[busyKey] = false;
            if (fold.open) buildBodyContent();
          }
        };
        metaRow.append(
          testBtn(t('requirements.inbox_resolve_btn'), `req-inbox-resolve-btn-${itemId}`, 'st-btn st-btn-xs', () => { void runInboxItemAction('resolve'); }, itemBusy),
          testBtn(t('requirements.inbox_reject_btn'), `req-inbox-reject-btn-${itemId}`, 'st-btn st-btn-xs', () => { void runInboxItemAction('reject'); }, itemBusy),
        );
      }
      itemBox.append(metaRow);
      listBox.append(itemBox);
    }
    body.append(listBox);
  };
  bindDetailsToggle(fold, {
    getOpen: () => Boolean(rq.inboxPanelOpenByRepo[curRepoId]),
    setOpen: openNow => {
      rq.inboxPanelOpenByRepo[curRepoId] = openNow;
    },
    onOpen: ({ initial }) => {
      loadInbox({ force: !initial || Boolean(rq.inboxNeedsRefreshByRepo[curRepoId]) });
      buildBodyContent();
    },
    onClose: () => {
      body.replaceChildren();
    },
  });
  fold.append(body);
  return fold;
}

export function renderRequirementsCreateForm(doc, {
  rq,
  payload = null,
  curRepoId,
  snap = null,
  writable,
  isUnconfRepo,
  apiJson = null,
  apiPost,
  onToast,
  onCopyText,
  onRefreshRepo,
  triggerLoadRequirements,
  remountRequirementsIfActive,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const refreshCsrfAfterError = async err => {
    const status = Number(err?.status || err?.statusCode || err?.payload?.status || 0);
    const msg = String(err?.message || '');
    const isNetworkError = !status || /network|failed to fetch|load failed/i.test(msg);
    if (status !== 403 && !isNetworkError) return;
    try {
      const fresh = await ensureSilentCsrfToken(true);
      if (fresh && appState && typeof appState === 'object') appState.csrfToken = fresh;
    } catch {}
  };
  const formCard = mk('section', null, 'st-card st-wb-panel-card st-req-form-card');
  formCard.setAttribute('data-testid', 'req-create-form');
  const writeDestLabel = !writable
    ? t('requirements.readonly_mode_generate_markdown_file_suffix')
    : (isUnconfRepo
      ? t('requirements.save_local_workbench_isolated_ledger_dir_keep_readonly')
      : t('requirements.save_current_project_requirement_ledger'));
  const formHead = mk('div', null, 'st-focus-card-head');
  formHead.append(
    mk('h3', t('requirements.add_requirement_item_switch_tab_draft_auto_retained'), 'st-wb-h3'),
    badge(writeDestLabel, isUnconfRepo || !writable ? 'amber' : 'emerald'),
  );
  formCard.append(formHead);

  const catRow = mk('div', null, 'st-graph-controls');
  catRow.append(mk('span', t('requirements.text_ui_2637'), 'st-muted-xs'));
  const catSeg = mk('div', null, 'st-segmented-control');
  for (const [cKey, cLbl] of [['business', t('requirements.scenario_ui_2638')], ['technical', t('requirements.engineering_capability')], ['hybrid', t('requirements.text_ui_2640')]]) {
    const cb = mk('button', cLbl, `st-seg-btn${rq.draftForm.category === cKey ? ' is-active' : ''}`);
    cb.type = 'button';
    cb.setAttribute('data-req-category', cKey);
    cb.addEventListener('click', () => {
      rq.draftForm.category = cKey;
      remountRequirementsIfActive();
    });
    catSeg.append(cb);
  }
  catRow.append(catSeg);

  const mkField = (labelTxt, testId, val, multiline = false, ph = '') => {
    const box = mk('label', null, 'st-field');
    box.append(mk('span', labelTxt, 'st-field-label'));
    const inp = mk(multiline ? 'textarea' : 'input', null, multiline ? 'st-textarea' : 'st-input');
    if (multiline) inp.rows = 2;
    inp.value = val || '';
    inp.placeholder = ph;
    inp.setAttribute('data-testid', testId);
    inp.setAttribute('data-preserve-focus', testId);
    box.append(inp);
    return { box, inp };
  };

  const fTitle = mkField(t('requirements.requirement_title'), 'req-input-title', rq.draftForm.title, false, t('requirements.ticket_export'));
  fTitle.inp.addEventListener('input', () => { rq.draftForm.title = fTitle.inp.value; });

  const fQ = mkField(t('requirements.pending_confirm_items_boundary'), 'req-input-questions', rq.draftForm.pendingQuestions, false, t('requirements.none_pending_confirm_items_leave_blank'));
  fQ.inp.addEventListener('input', () => { rq.draftForm.pendingQuestions = fQ.inp.value; });

  const fQuote = mkField(t('requirements.user_quote'), 'req-input-quote', rq.draftForm.quote, true, t('requirements.retained_quote_compact'));
  fQuote.inp.addEventListener('input', () => { rq.draftForm.quote = fQuote.inp.value; });

  const fCtx = mkField(t('requirements.places_ui_2647'), 'req-input-context', rq.draftForm.context, true, t('requirements.current_action_pre_items'));
  fCtx.inp.addEventListener('input', () => { rq.draftForm.context = fCtx.inp.value; });

  const fOut = mkField(t('requirements.result_delivery'), 'req-input-outcome', rq.draftForm.outcome, true, t('requirements.done_user_acceptance_result'));
  fOut.inp.addEventListener('input', () => { rq.draftForm.outcome = fOut.inp.value; });

  const reqMeta = payload?.requirementMeta || null;
  const allowedStatuses = Array.isArray(reqMeta?.allowedStatuses) && reqMeta.allowedStatuses.length > 0
    ? reqMeta.allowedStatuses
    : ['planned', 'active', 'accepted', 'verified', 'done', 'deprecated'];
  const hadExplicitStatus = Boolean(String(rq.draftForm.status || '').trim());
  const effectiveStatus = rq.draftForm.status && allowedStatuses.includes(rq.draftForm.status)
    ? rq.draftForm.status
    : (reqMeta?.defaultStatus && allowedStatuses.includes(reqMeta.defaultStatus)
      ? reqMeta.defaultStatus
      : allowedStatuses[0]);
  rq.draftForm.status = effectiveStatus;

  const metaRow = mk('div', null, 'grid-2');
  const statusBox = mk('label', null, 'st-field');
  statusBox.append(mk('span', t('requirements.status_ui_2651'), 'st-field-label'));
  const statusSel = mk('select', null, 'st-select');
  statusSel.setAttribute('data-testid', 'req-input-status');
  for (const stVal of allowedStatuses) {
    const opt = mk('option', formatHumanStatus(stVal) || stVal);
    opt.value = stVal;
    if (stVal === effectiveStatus) opt.selected = true;
    statusSel.append(opt);
  }
  statusSel.addEventListener('change', () => {
    rq.draftForm.status = statusSel.value;
  });
  statusBox.append(statusSel);

  const customIdHint = reqMeta?.nextAutoId
    ? t('requirements.leave_blank_auto_reqmeta_nextautoid', { next_auto_id: reqMeta.nextAutoId })
    : t('requirements.leave_blank_id_rule_auto');
  const fCustomId = mkField(t('requirements.requirement_id_leave_blank_auto'), 'req-input-custom-id', rq.draftForm.customId, false, customIdHint);
  fCustomId.inp.addEventListener('input', () => { rq.draftForm.customId = fCustomId.inp.value; });
  metaRow.append(statusBox, fCustomId.box);

  formCard.append(fTitle.box, fQuote.box);
  const moreDetails = mk('details', null, 'st-details-box st-req-more-fields');
  moreDetails.setAttribute('data-testid', 'req-form-more-details');
  moreDetails.setAttribute('data-preserve-key', 'req-form-more-details');
  moreDetails.open = Boolean(
    rq.createFormPrefilled
    || hadExplicitStatus
    || String(rq.draftForm.pendingQuestions || '').trim()
    || String(rq.draftForm.context || '').trim()
    || String(rq.draftForm.outcome || '').trim()
    || String(rq.draftForm.customId || '').trim(),
  );
  moreDetails.append(mk('summary', t('requirements.more_fields_fold')), catRow, fQ.box, fCtx.box, fOut.box, metaRow);

  if (reqMeta?.nextAutoId || reqMeta?.idPattern) {
    const ruleDet = mk('details', null, 'st-page-diagnostics-fold');
    ruleDet.setAttribute('data-testid', 'req-id-rule-preview');
    ruleDet.setAttribute('data-preserve-key', 'req-id-rule-preview');
    ruleDet.append(mk(
      'summary',
      reqMeta?.nextAutoId
        ? t('requirements.auto_id_preview_reqmeta_nextautoid_leave_blank_auto_rule', { next_auto_id: reqMeta.nextAutoId })
        : t('requirements.id_rule_auto_id_note_leave_blank_auto_rule'),
    ));
    const rBody = mk('div', null, 'st-page-diagnostics-body');
    rBody.append(
      mk('div', (reqMeta?.idPattern
        ? t('requirements.req_id_next_with_pattern', { next: reqMeta?.nextAutoId || t('requirements.req_id_auto_assign'), pattern: reqMeta.idPattern })
        : t('requirements.req_id_next', { next: reqMeta?.nextAutoId || t('requirements.req_id_auto_assign') })), 'st-muted-xs st-tabular'),
    );
    ruleDet.append(rBody);
    moreDetails.append(ruleDet);
  }
  formCard.append(moreDetails);

  const hasCheckedDedup = Boolean(rq.dedupResult);
  const actBar = mk('div', null, 'st-wb-action-bar');
  actBar.append(
    testBtn(
      rq.dedupLoading ? t('requirements.text_ui_2658') : t('requirements.steps_submit_current_link_project'),
      'req-dedup-check-btn',
      'st-btn',
      async () => {
        if (typeof apiPost !== 'function') return;
        rq.dedupLoading = true;
        rq.createError = null;
        remountRequirementsIfActive();
        try {
          const dedupRes = await apiPost('/api/studio/requirements/dedup-check', {
            repo: curRepoId,
            title: rq.draftForm.title,
            rawQuote: rq.draftForm.quote,
            problemContext: rq.draftForm.context,
            expectedOutcome: rq.draftForm.outcome,
            quote: rq.draftForm.quote,
            context: rq.draftForm.context,
            outcome: rq.draftForm.outcome,
            category: rq.draftForm.category,
          });
          if (dedupRes?.ok === false) {
            rq.createError = resolveServerMessage(dedupRes, 'requirements.failed_ui_2660');
            await refreshCsrfAfterError(dedupRes);
          } else {
            rq.dedupResult = dedupRes;
          }
        } catch (err) {
          rq.createError = resolveServerMessage(err, 'requirements.failed_ui_2660');
          await refreshCsrfAfterError(err);
        } finally {
          rq.dedupLoading = false;
          remountRequirementsIfActive();
        }
      },
      rq.dedupLoading,
    ),
    testBtn(
      rq.createSaving ? t('requirements.persist_save') : t('requirements.steps_persist_save_requirement'),
      'req-create-submit-btn',
      hasCheckedDedup ? 'st-btn st-btn-emerald' : 'st-btn',
      async () => {
        if (!rq.draftForm.title.trim()) {
          rq.createError = t('requirements.requirement_title_ui_2663');
          remountRequirementsIfActive();
          return;
        }
        if (typeof apiPost !== 'function') return;
        rq.createSaving = true;
        rq.createError = null;
        rq.createReadOnlyHandoff = null;
        remountRequirementsIfActive();
        try {
          const res = await apiPost('/api/studio/requirements/create', {
            repo: curRepoId,
            title: rq.draftForm.title.trim(),
            rawQuote: rq.draftForm.quote.trim(),
            problemContext: rq.draftForm.context.trim(),
            expectedOutcome: rq.draftForm.outcome.trim(),
            openQuestions: rq.draftForm.pendingQuestions.trim(),
            demandKind: rq.draftForm.category,
            status: rq.draftForm.status || undefined,
            customId: rq.draftForm.customId?.trim() || undefined,
            quote: rq.draftForm.quote.trim(),
            context: rq.draftForm.context.trim(),
            outcome: rq.draftForm.outcome.trim(),
            pendingQuestions: rq.draftForm.pendingQuestions.trim(),
            category: rq.draftForm.category,
          });
          if (res?.ok === false) {
            const failErr = Object.assign(new Error(resolveServerMessage(res, 'requirements.save_requirement_failed')), { status: Number(res?.status || res?.statusCode || 0), payload: res });
            throw failErr;
          }
          if (res?.code === 'READONLY_HANDOFF_REQUIRED' || res?.readOnlyHandoff || res?.handoffMarkdown) {
            rq.createReadOnlyHandoff = res.handoffMarkdown || res.readOnlyHandoff || res.markdown || JSON.stringify(res, null, 2);
            onToast?.(t('requirements.current_requirement_ledger_readonly_generated_standard'), { tone: 'amber' });
          } else {
            const createdId = res?.created?.id || res?.id || res?.requirement?.id || null;
            const createdItem = res?.created || res?.requirement || (createdId ? {
              id: createdId,
              title: rq.draftForm.title.trim(),
              quote: rq.draftForm.quote.trim(),
              status: rq.draftForm.status || 'active',
            } : null);
            const wantContinueDownstream = Boolean(
              rq.createThenOpenDownstream
              && createdId
              && !isUnconfRepo
              && writable
              && creatableDownstreamTypes.length > 0,
            );
            rq.createFormOpen = false;
            rq.highlightedReqId = createdId;
            rq.draftForm = { title: '', quote: '', context: '', outcome: '', pendingQuestions: '', category: 'business', status: '', customId: '' };
            rq.createFormPrefilled = false;
            rq.dedupResult = null;
            if (wantContinueDownstream) {
              // 乐观合并新需求并 await 水合最新清单，确保下游抽屉打开时新 REQ-xxx 立即可见且已勾选
              const prevData = rq.dataByRepo[curRepoId];
              if (prevData && createdItem && Array.isArray(prevData.requirements)) {
                prevData.requirements = [createdItem, ...prevData.requirements.filter(it => (it.id || it.reqId) !== createdId)];
              }
              if (typeof apiJson === 'function') {
                const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
                if (fresh) rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, snap);
              } else {
                delete rq.dataByRepo[curRepoId];
                triggerLoadRequirements(true);
              }
              await onRefreshRepo?.();
              const preferredType = ['spec', 'user_story', 'feature', 'decision']
                .find(t => creatableDownstreamTypes.includes(t)) || creatableDownstreamTypes[0];
              rq.downstreamForm = {
                ...(rq.downstreamForm || {}),
                type: preferredType,
                parentReqId: createdId,
                parentReqIds: [createdId],
                title: '',
                summary: '',
                content: '',
              };
              rq.downstreamPreview = null;
              rq.downstreamError = null;
              setActiveStage2Drawer(rq, 'create', 'stage2-open-downstream-btn');
              onToast?.(t('requirements.saved_requirement_createdid_open_downstream_artifact_drawer_auto_link', { created_id: createdId }), { tone: 'emerald' });
            } else {
              delete rq.dataByRepo[curRepoId];
              triggerLoadRequirements(true);
              await onRefreshRepo?.();
              onToast?.(t('requirements.saved_requirement_createdid', { created_id: createdId ? ` ${createdId}` : '' }), { tone: 'emerald' });
            }
          }
        } catch (err) {
          if (err?.code === 'READONLY_HANDOFF_REQUIRED' || err?.payload?.handoffMarkdown) {
            rq.createReadOnlyHandoff = err.payload?.handoffMarkdown || err.payload?.markdown || err.message;
            onToast?.(t('requirements.current_requirement_ledger_readonly_generated_standard'), { tone: 'amber' });
          } else {
            rq.createError = resolveServerMessage(err, 'requirements.save_requirement_failed');
            await refreshCsrfAfterError(err);
          }
        } finally {
          rq.createSaving = false;
          remountRequirementsIfActive();
        }
      },
      rq.createSaving,
    ),
  );
  const creatableDownstreamTypes = Array.isArray(payload?.artifactMeta?.creatableTypes)
    ? payload.artifactMeta.creatableTypes
      .map(t => (typeof t === 'string' ? t : t?.type))
      .filter(t => t && t !== 'requirement')
    : (Array.isArray(snap?.profileContext?.enabledTypes)
      ? snap.profileContext.enabledTypes.filter(t => !['requirement', 'implementation', 'test', 'agent_skill'].includes(t))
      : []);
  if (!isUnconfRepo && writable && creatableDownstreamTypes.length > 0) {
    const contLbl = mk('label', null, 'st-wb-check-label');
    const contCb = mk('input');
    contCb.type = 'checkbox';
    contCb.checked = Boolean(rq.createThenOpenDownstream);
    contCb.setAttribute('data-testid', 'req-create-then-downstream-checkbox');
    contCb.addEventListener('change', () => { rq.createThenOpenDownstream = contCb.checked; });
    contLbl.append(contCb, mk('span', t('requirements.save_immediate_downstream_artifact')));
    actBar.append(contLbl);
  }
  formCard.append(actBar);

  if (rq.createError) formCard.append(mk('div', rq.createError, 'st-wb-inline-error'));

  if (rq.dedupResult) {
    const dBox = mk('div', null, 'st-wb-subcard');
    dBox.setAttribute('data-testid', 'req-dedup-results');
    const scopes = rq.dedupResult.searchedScopes || [];
    const matches = rq.dedupResult.matches || rq.dedupResult.candidates || rq.dedupResult.similar || [];
    const dHead = mk('div', null, 'st-focus-card-head');
    dHead.append(
      mk('strong', t('requirements.result_matches_length_items_reference', { length: matches.length })),
      badge(t('requirements.human_check_auto'), 'amber'),
    );
    dBox.append(dHead);
    if (matches.length === 0) {
      dBox.append(mk('div', t('requirements.requirement_persist_save'), 'st-muted-xs'));
    } else {
      for (const m of matches) {
        const mRow = mk('div', null, 'real-repo-receipt-row');
        if (m.id) mRow.dataset.reqId = String(m.id);
        const mHumanTitle = humanizeDocumentBaseTitle('', m.title || '') || m.title || m.id || t('requirements.requirement_ui_2672');
        mRow.title = formatEntityHoverTooltip({ title: mHumanTitle, id: m.id || '' });
        const titleWithSim = typeof m.similarityScore === 'number' ? t('requirements.dedup_title_similarity', { title: mHumanTitle, percent: Math.round(m.similarityScore * 100) }) : mHumanTitle;
        const cmp = m.comparison || {};
        const diffText = cmp.differencePrompt
          || m.diffSummary
          || [cmp.triggerAndRoleHint, m.role, m.trigger, m.outcome].filter(Boolean).join(' | ')
          || cmp.existingSummary
          || m.summary
          || '';
        mRow.append(
          mk('strong', titleWithSim, 'st-primary-title'),
          ...(cmp.triggerAndRoleHint ? [mk('div', cmp.triggerAndRoleHint, 'st-muted-xs')] : []),
          mk('div', t('requirements.role_trigger_result_diff_difftext', { diff_text: diffText }), 'st-muted-xs'),
        );
        dBox.append(mRow);
      }
    }
    if (scopes.length > 0) {
      const sFold = mk('details', null, 'clean-thought-fold');
      sFold.setAttribute('data-preserve-key', 'req-dedup-scopes');
      sFold.append(mk('summary', t('requirements.scope_total_scan_scopes_length_places_requirement_dir_expand', { length: scopes.length })));
      const sRow = mk('div', null, 'real-repo-chip-row');
      for (const sc of scopes) {
        const scopeLbl = typeof sc === 'string'
          ? sc
          : t('requirements.dedup_scope_line', { repo: sc?.repoName || sc?.repoId || t('requirements.dedup_scope_fallback_repo'), scope: sc?.scope || '', count: sc?.itemCount ?? 0 });
        sRow.append(badge(scopeLbl, 'zinc'));
      }
      sFold.append(sRow);
      dBox.append(sFold);
    }
    formCard.append(dBox);
  }

  if (rq.createReadOnlyHandoff) {
    const roBox = mk('div', null, 'st-wb-subcard');
    roBox.setAttribute('data-testid', 'req-readonly-handoff-box');
    roBox.append(
      mk('strong', t('requirements.requirement_ledger_readonly_constraint_copy_standard_submit_upstream_repo')),
      (() => {
        const ta = mk('textarea', null, 'st-textarea');
        ta.readOnly = true;
        ta.rows = 6;
        ta.value = rq.createReadOnlyHandoff;
        return ta;
      })(),
      testBtn(t('requirements.copy_markdown'), 'req-copy-handoff-btn', 'st-btn st-btn-xs', ev => {
        onCopyText?.(rq.createReadOnlyHandoff, ev?.currentTarget || ev?.target || null);
      }),
    );
    formCard.append(roBox);
  }

  return formCard;
}
