// @requirement REQ-STUDIO-045
// @spec SPEC-STUDIO-20261227-2
// 阶段①收件箱只读多选闭环（最多 10 条）：查重预填草稿（autoSend:false）与零历史只读 review 预评审。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { bindDetailsToggle, createDom } from './shared-dom.mjs';
import {
  formatInboxStatusMeta,
  getInboxDisplayId,
  isPendingInboxStatus,
  truncateInboxTitle,
} from './inbox-display-helpers.mjs';
import { setSessionDraftText } from './dialogue-mod-composer-keys.mjs';
import { launchIndependentColdReadSession } from './dialogue-send-controller.mjs';
import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';

export const MAX_STAGE1_INBOX_ITEMS = 10;

function sanitizeStage1InboxText(raw) {
  const check = inspectClientChatSensitivity(String(raw ?? ''));
  return String(check?.maskedText ?? raw ?? '');
}

function buildStage1InboxItemPlainText(item, index) {
  const title = String(item?.title || getInboxDisplayId(item) || t('requirements.inbox_untitled_item')).trim();
  const summary = String(item?.summary || item?.text || '').trim();
  const body = summary && summary !== title ? `\n${summary}` : '';
  return `${index + 1}. ${title}${body}`;
}

export function renderCrossRepoInboxFold(doc, {
  state,
  dlg = null,
  curRepoId,
  writable,
  apiJson = null,
  apiPost,
  onToast,
  getComposerEl = null,
  opts = null,
}) {
  const isLockedOrColleague = Boolean(
    state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (isLockedOrColleague || !writable || typeof apiPost !== 'function') return null;
  const repos = Array.isArray(state?.repos) ? state.repos : [];
  if (repos.length === 0) return null;
  const { mk, badge, testBtn } = createDom(doc);
  const fold = mk('details', null, 'st-wb-subcard');
  fold.setAttribute('data-testid', 'cross-repo-inbox-fold');
  fold.setAttribute('data-preserve-key', 'cross-repo-inbox-fold');
  fold.append(mk('summary', t('dialogue.cross_repo_inbox_studio_upstream_repo')));

  const body = mk('div', null, 'st-focus-stack');
  const repoSel = mk('select', null, 'st-select');
  repoSel.setAttribute('data-testid', 'cross-repo-inbox-repo-select');
  for (const r of repos) {
    const rid = r.id || r.repoId;
    if (!rid) continue;
    const o = mk('option', rid === curRepoId ? t('dialogue.review_repo_option_current', { name: r.displayName || r.name || rid }) : String(r.displayName || r.name || rid));
    o.value = rid;
    if (rid === curRepoId) o.selected = true;
    repoSel.append(o);
  }
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.setAttribute('data-testid', 'cross-repo-inbox-title-input');
  titleInp.placeholder = t('dialogue.input_requirement_title_workbench_button_upstream');

  const bodyInp = mk('textarea', null, 'st-textarea');
  bodyInp.rows = 2;
  bodyInp.setAttribute('data-testid', 'cross-repo-inbox-body-input');
  bodyInp.placeholder = t('dialogue.description_public_auto_sensitive_intercept');

  const inboxListBox = mk('div', null, 'st-focus-stack');
  inboxListBox.setAttribute('data-testid', 'stage1-inbox-readonly-list');

  const inboxCache = (dlg && (dlg.stage1InboxByRepo ||= {})) || {};
  const inboxLoadState = (dlg && (dlg.stage1InboxLoadingByRepo ||= {})) || {};
  const inboxErrState = (dlg && (dlg.stage1InboxErrorByRepo ||= {})) || {};
  const inboxOpenState = (dlg && (dlg.crossRepoInboxFoldOpenByRepo ||= {})) || {};
  const inboxSelectedState = (dlg && (dlg.stage1InboxSelectedByRepo ||= {})) || {};
  let selectedInboxKeys = new Set(
    (Array.isArray(inboxSelectedState[curRepoId]) ? inboxSelectedState[curRepoId] : [])
      .map(k => String(k || '').trim())
      .filter(Boolean)
      .slice(0, MAX_STAGE1_INBOX_ITEMS),
  );
  let dedupBusy = false;
  let reviewBusy = false;
  let syncStage1ActionButtons = () => {};

  const persistInboxSelection = () => {
    const bounded = [...selectedInboxKeys].slice(0, MAX_STAGE1_INBOX_ITEMS);
    selectedInboxKeys = new Set(bounded);
    inboxSelectedState[curRepoId] = bounded;
    syncStage1ActionButtons();
  };

  const getVisiblePendingInboxItems = () => {
    const cached = inboxCache[curRepoId];
    if (!cached || cached.missing) return [];
    return (Array.isArray(cached.items) ? cached.items : [])
      .filter(it => isPendingInboxStatus(it?.status))
      .slice(0, MAX_STAGE1_INBOX_ITEMS);
  };

  const resolveInboxItemKey = (item, index) => getInboxDisplayId(item) || `stage1-inbox-item-${index}`;
  const getSelectedInboxItems = () => {
    const visible = getVisiblePendingInboxItems();
    return visible.filter((item, index) => selectedInboxKeys.has(resolveInboxItemKey(item, index))).slice(0, MAX_STAGE1_INBOX_ITEMS);
  };

  const paintReadonlyInboxList = () => {
    inboxListBox.replaceChildren();
    inboxListBox.append(mk('div', t('dialogue.stage1_inbox_readonly_heading'), 'st-muted-xs'));
    if (inboxLoadState[curRepoId]) {
      inboxListBox.append(mk('div', t('requirements.inbox_loading'), 'st-muted-xs'));
      return;
    }
    if (inboxErrState[curRepoId]) {
      inboxListBox.append(mk('div', inboxErrState[curRepoId], 'st-wb-inline-error'));
      syncStage1ActionButtons();
      return;
    }
    const cached = inboxCache[curRepoId];
    if (!cached) { syncStage1ActionButtons(); return; }
    if (cached.missing) {
      inboxListBox.append(mk('div', t('requirements.inbox_missing'), 'st-muted-xs'));
      syncStage1ActionButtons();
      return;
    }
    const items = getVisiblePendingInboxItems();
    if (items.length === 0) {
      inboxListBox.append(mk('div', t('requirements.inbox_empty_filtered'), 'st-muted-xs'));
      syncStage1ActionButtons();
      return;
    }
    const availableKeys = new Set(items.map((item, idx) => resolveInboxItemKey(item, idx)));
    const pruned = [...selectedInboxKeys].filter(k => availableKeys.has(k)).slice(0, MAX_STAGE1_INBOX_ITEMS);
    if (pruned.length !== selectedInboxKeys.size) {
      selectedInboxKeys = new Set(pruned);
      inboxSelectedState[curRepoId] = pruned;
    }
    items.forEach((item, index) => {
      const itemKey = resolveInboxItemKey(item, index);
      const displayId = getInboxDisplayId(item);
      const rawTitle = String(item?.title || '').trim() || t('requirements.inbox_untitled_item');
      const trunc = truncateInboxTitle(rawTitle, 72);
      const statusMeta = formatInboxStatusMeta(item?.status);
      const row = mk('div', null, 'list-row');
      row.setAttribute('data-testid', `stage1-inbox-item-${displayId || 'unknown'}`);
      if (displayId) row.setAttribute('data-idea-id', displayId);

      const selectLabel = mk('label', null, 'st-graph-controls');
      selectLabel.setAttribute('data-testid', `stage1-inbox-checkbox-label-${displayId || 'unknown'}`);
      if (displayId) selectLabel.setAttribute('data-idea-id', displayId);
      const checkInput = mk('input');
      checkInput.type = 'checkbox';
      checkInput.value = itemKey;
      checkInput.checked = selectedInboxKeys.has(itemKey);
      checkInput.setAttribute('data-testid', `stage1-inbox-checkbox-${displayId || 'unknown'}`);
      if (displayId) checkInput.setAttribute('data-idea-id', displayId);
      checkInput.setAttribute('aria-label', t('dialogue.stage1_inbox_item_checkbox_aria', { id: displayId || rawTitle }));
      checkInput.addEventListener('change', ev => {
        const checkedNow = Boolean(ev?.target?.checked ?? checkInput.checked);
        if (checkedNow) {
          if (selectedInboxKeys.size >= MAX_STAGE1_INBOX_ITEMS && !selectedInboxKeys.has(itemKey)) {
            checkInput.checked = false;
            onToast?.(t('dialogue.stage1_inbox_max_select_hint', { max: MAX_STAGE1_INBOX_ITEMS }), { tone: 'warn' });
            return;
          }
          selectedInboxKeys.add(itemKey);
        } else {
          selectedInboxKeys.delete(itemKey);
        }
        persistInboxSelection();
      });

      const left = mk('div', null, 'st-focus-stack');
      const titleEl = mk('strong', trunc.text, 'st-primary-title');
      titleEl.title = trunc.fullText;
      const meta = mk('div', null, 'st-graph-controls');
      if (displayId) {
        const idSpan = mk('span', displayId, 'st-muted-xs st-tabular');
        idSpan.setAttribute('data-idea-id', displayId);
        meta.append(idSpan);
      }
      meta.append(badge(statusMeta.label, statusMeta.tone));
      left.append(titleEl, meta);
      selectLabel.append(checkInput, left);

      const bringBtn = testBtn(
        t('dialogue.stage1_inbox_bring_draft_btn'),
        `stage1-inbox-bring-draft-btn-${displayId || 'unknown'}`,
        'st-btn st-btn-xs',
        () => {
          const summaryText = String(item?.summary || '').trim();
          const draftPrompt = sanitizeStage1InboxText(
            summaryText && summaryText !== rawTitle
              ? `${rawTitle}\n${summaryText}`.slice(0, 2000)
              : rawTitle.slice(0, 2000),
          );
          if (dlg) {
            const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
            setSessionDraftText(dlg, curRepoId, curSid, draftPrompt);
            dlg.stage1InboxPrefillByRepo = dlg.stage1InboxPrefillByRepo || {};
            dlg.stage1InboxPrefillByRepo[curRepoId] = { autoSend: false, selectedIds: [displayId].filter(Boolean), draftText: draftPrompt, at: Date.now() };
          }
          const compEl = typeof getComposerEl === 'function'
            ? getComposerEl()
            : doc?.querySelector?.('[data-testid="clean-acp-composer-input"]');
          if (compEl) {
            compEl.value = draftPrompt;
            compEl.focus?.({ preventScroll: true });
          }
          onToast?.(t('dialogue.stage1_inbox_brought_toast'), { tone: 'emerald' });
        },
      );
      bringBtn.setAttribute('data-auto-send', 'false');
      row.append(selectLabel, bringBtn);
      inboxListBox.append(row);
    });
    syncStage1ActionButtons();
  };

  const buildDedupDraftSummary = result => {
    const lines = [t('dialogue.stage1_inbox_dedup_result_heading')];
    const scopes = Array.isArray(result?.searchedScopes) ? result.searchedScopes : [];
    for (const scope of scopes.slice(0, 12)) {
      const scopeLabel = String(scope?.scope || scope?.repoName || scope?.repoId || '').trim();
      lines.push(`- ${t('dialogue.stage1_inbox_dedup_scope_line', { scope: scopeLabel, count: Number(scope?.itemCount) || 0 })}`);
    }
    const candidates = Array.isArray(result?.candidates) ? result.candidates : [];
    if (candidates.length === 0) {
      lines.push(t('dialogue.stage1_inbox_dedup_none'));
    } else {
      candidates.slice(0, 8).forEach((cand, idx) => {
        lines.push(t('dialogue.stage1_inbox_dedup_candidate_line', {
          index: idx + 1,
          title: String(cand?.title || cand?.id || '').trim(),
          repo: String(cand?.repoName || cand?.repoId || '').trim(),
          score: String(cand?.similarityScore ?? ''),
        }));
        const hint = String(cand?.comparison?.differencePrompt || '').trim();
        if (hint) lines.push(t('dialogue.stage1_inbox_dedup_diff_line', { hint: hint }));
      });
    }
    return lines.join('\n');
  };

  const dedupPrefillBtn = testBtn(
    t('dialogue.stage1_inbox_dedup_prefill_btn'),
    'stage1-inbox-dedup-prefill-btn',
    'st-btn st-btn-xs',
    async () => {
      if (dedupBusy || typeof apiPost !== 'function') return;
      const selectedItems = getSelectedInboxItems();
      if (selectedItems.length === 0) {
        onToast?.(t('dialogue.stage1_inbox_need_select_hint'), { tone: 'warn' });
        return;
      }
      dedupBusy = true;
      syncStage1ActionButtons();
      try {
        const rawItemsText = selectedItems.map(buildStage1InboxItemPlainText).join('\n\n');
        const maskedItemsText = sanitizeStage1InboxText(rawItemsText);
        const combinedTitle = sanitizeStage1InboxText(
          selectedItems.map(it => String(it?.title || '').trim()).filter(Boolean).join(' / ').slice(0, 300)
            || t('requirements.inbox_untitled_item'),
        );
        const selectedIds = selectedItems.map(it => getInboxDisplayId(it)).filter(Boolean);
        const res = await apiPost('/api/studio/requirements/dedup-check', {
          repo: curRepoId,
          title: combinedTitle,
          rawQuote: maskedItemsText,
          problemContext: maskedItemsText,
          expectedOutcome: '',
          quote: maskedItemsText,
          context: maskedItemsText,
          outcome: '',
          category: 'business',
          autoSend: false,
          source: 'stage1-inbox',
          selectedIds,
        });
        if (!res || res.ok === false) throw new Error(res?.error || 'dedup_failed');
        const dedupSummary = buildDedupDraftSummary(res);
        const draftText = t('dialogue.stage1_inbox_dedup_draft_template', {
          items: maskedItemsText,
          dedup: dedupSummary,
        });
        if (dlg) {
          const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
          setSessionDraftText(dlg, curRepoId, curSid, draftText);
          dlg.stage1InboxPrefillByRepo = dlg.stage1InboxPrefillByRepo || {};
          dlg.stage1InboxPrefillByRepo[curRepoId] = {
            autoSend: false,
            selectedIds,
            dedupResult: res,
            draftText,
            at: Date.now(),
          };
        }
        const compEl = typeof getComposerEl === 'function'
          ? getComposerEl()
          : doc?.querySelector?.('[data-testid="clean-acp-composer-input"]');
        if (compEl) {
          compEl.value = draftText;
          compEl.focus?.({ preventScroll: true });
        }
        onToast?.(t('dialogue.stage1_inbox_dedup_prefilled_toast'), { tone: 'emerald' });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'dialogue.stage1_inbox_dedup_failed'), { tone: 'warn' });
      } finally {
        dedupBusy = false;
        syncStage1ActionButtons();
      }
    },
  );
  dedupPrefillBtn.setAttribute('data-auto-send', 'false');
  dedupPrefillBtn.title = t('dialogue.stage1_inbox_dedup_prefill_title');

  const readonlyReviewBtn = testBtn(
    t('dialogue.stage1_inbox_readonly_review_btn'),
    'stage1-inbox-readonly-review-btn',
    'st-btn st-btn-xs',
    async () => {
      if (reviewBusy) return;
      const selectedItems = getSelectedInboxItems();
      if (selectedItems.length === 0) {
        onToast?.(t('dialogue.stage1_inbox_need_select_hint'), { tone: 'warn' });
        return;
      }
      reviewBusy = true;
      syncStage1ActionButtons();
      try {
        const rawItemsText = selectedItems.map(buildStage1InboxItemPlainText).join('\n\n');
        const maskedItemsText = sanitizeStage1InboxText(rawItemsText);
        const prompt = t('dialogue.stage1_inbox_readonly_review_prompt', { items: maskedItemsText });
        await launchIndependentColdReadSession({
          state,
          dlg,
          curRepoId,
          prompt,
          sendExtra: {
            dispatchTier: 'think',
            toolProfile: 'readonly',
            role: 'review',
            addDirs: [],
            title: t('dialogue.stage1_inbox_readonly_review_title'),
            sessionId: undefined,
          },
          apiPost,
          apiJson,
          EventSourceCtor: opts?.EventSourceCtor || (typeof EventSource !== 'undefined' ? EventSource : null),
          doc,
          onToast,
          onSessionsChanged: opts?.onSessionsChanged,
          onRefreshEnvAndRail: opts?.onRefreshEnvAndRail,
          onRerender: opts?.onRerender || null,
        });
        onToast?.(t('dialogue.stage1_inbox_readonly_review_started_toast'), { tone: 'emerald' });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'dialogue.stage1_inbox_readonly_review_failed'), { tone: 'warn' });
      } finally {
        reviewBusy = false;
        syncStage1ActionButtons();
      }
    },
  );
  readonlyReviewBtn.setAttribute('data-dispatch', 'think');
  readonlyReviewBtn.title = t('dialogue.stage1_inbox_readonly_review_title');

  const stage1SelectionHint = mk('span', '', 'st-muted-xs');
  stage1SelectionHint.setAttribute('data-testid', 'stage1-inbox-selected-count');
  const actionRow = mk('div', null, 'st-graph-controls');
  actionRow.setAttribute('data-testid', 'stage1-inbox-actions');
  actionRow.append(dedupPrefillBtn, readonlyReviewBtn, stage1SelectionHint);
  syncStage1ActionButtons = () => {
    const count = getSelectedInboxItems().length;
    stage1SelectionHint.textContent = t('dialogue.stage1_inbox_selected_count_hint', { count: count, max: MAX_STAGE1_INBOX_ITEMS });
    dedupPrefillBtn.disabled = count === 0 || dedupBusy;
    readonlyReviewBtn.disabled = count === 0 || reviewBusy;
  };
  syncStage1ActionButtons();

  const loadStage1Inbox = ({ force = false } = {}) => {
    if (typeof apiJson !== 'function' || inboxLoadState[curRepoId]) return;
    if (!force && inboxCache[curRepoId]) {
      paintReadonlyInboxList();
      return;
    }
    inboxLoadState[curRepoId] = true;
    inboxErrState[curRepoId] = null;
    if (fold.open) paintReadonlyInboxList();
    Promise.resolve(apiJson(`/api/studio/inbox/list?repo=${encodeURIComponent(curRepoId)}`, { cache: 'no-store' }))
      .then(res => {
        if (!res || res.ok === false) throw new Error(res?.error || 'inbox_load_failed');
        inboxCache[curRepoId] = {
          items: Array.isArray(res.items) ? res.items : [],
          missing: res.missing === true,
        };
      })
      .catch(err => {
        inboxErrState[curRepoId] = resolveServerMessage(err, 'requirements.inbox_load_failed');
      })
      .finally(() => {
        inboxLoadState[curRepoId] = false;
        if (fold.open) paintReadonlyInboxList();
      });
  };

  const submitBtn = testBtn(t('dialogue.repo_inbox'), 'cross-repo-inbox-submit-btn', 'st-btn st-btn-xs', async () => {
    const title = String(titleInp.value || '').trim();
    if (!title) {
      onToast?.(t('dialogue.inbox_item_title'), { tone: 'warn' });
      return;
    }
    try {
      const targetRepoId = repoSel.value || curRepoId;
      const res = await apiPost('/api/studio/inbox/add', {
        targetRepoId,
        title,
        body: String(bodyInp.value || '').trim(),
        tags: ['studio-feedback'],
        hitlConfirmed: true,
      });
      const rqState = state?._cleanShell?.requirements;
      if (rqState && targetRepoId) {
        rqState.inboxNeedsRefreshByRepo = rqState.inboxNeedsRefreshByRepo || {};
        rqState.inboxNeedsRefreshByRepo[targetRepoId] = true;
        if (rqState.inboxPanelOpenByRepo?.[targetRepoId]) {
          rqState.inboxRefreshByRepo?.[targetRepoId]?.({ force: true });
        }
      }
      if (targetRepoId === curRepoId && fold.open) {
        loadStage1Inbox({ force: true });
      }
      titleInp.value = '';
      bodyInp.value = '';
      onToast?.(t('dialogue.review_inbox_entry_created', { id: res.id || res.entryId || t('dialogue.review_inbox_entry_id_fallback') }), { tone: 'emerald' });
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'dialogue.cross_repo_inbox_failed'), { tone: 'warn' });
    }
  });
  body.append(repoSel, titleInp, bodyInp, submitBtn, actionRow, inboxListBox);
  bindDetailsToggle(fold, {
    getOpen: () => Boolean(inboxOpenState[curRepoId]),
    setOpen: openNow => {
      inboxOpenState[curRepoId] = openNow;
    },
    onOpen: () => {
      loadStage1Inbox({ force: !inboxCache[curRepoId] });
      paintReadonlyInboxList();
    },
    onClose: () => {
      inboxListBox.replaceChildren();
    },
  });
  fold.append(body);
  return fold;
}
