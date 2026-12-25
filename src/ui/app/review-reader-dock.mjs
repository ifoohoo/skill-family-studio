// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 文档阅读器右侧签收区（人工签收、本地返工清单、委托改稿、批注列表与草稿同步）

import { t, resolveServerMessage } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { isFrontendReviewDecisionStale } from '../clean-shell/shared-dom.mjs';
import { renderStage2ReceiptArchiveCard } from '../clean-shell/stage2-receipt-archive.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { createStatusDotNode } from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  getTargetAnnotations,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  dispatchReturnSampleToAgent,
  normalizeCleanReturnId,
} from './clean-rail-rework.mjs';
import {
  getDraftKey,
  mutateAnnotation,
  submitDecision,
} from './review-reader-core.mjs';

export function buildReaderDock({
  item,
  itemHumanTitle,
  itemAnchor,
  rawTarget,
  eff,
  curDec,
  anns,
  anchorId,
  isColleagueViewer,
  hostContext = 'review',
  getBodyDiv,
}) {
  const dockCol = el('div', null, 'st-reader-dock');

  const draftKey = getDraftKey(item.uid);
  const savedDraft = state.drafts.get(draftKey) || null;
  let pendingAnchorId = anchorId ?? savedDraft?.anchor ?? null;
  let pendingAnchorLabel = '';
  const anchorPillBtn = el('button', '', 'st-anchor-pill');
  anchorPillBtn.type = 'button';
  anchorPillBtn.hidden = true;
  const resolveHeadingLabelByAnchor = idStr => {
    const bodyDivRef = getBodyDiv();
    if (!idStr || !bodyDivRef) return '';
    try {
      const hEl = bodyDivRef.querySelector(`#${CSS.escape(idStr)}`)
        || [...bodyDivRef.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${idStr}`));
      if (!hEl) return '';
      const clone = hEl.cloneNode(true);
      clone.querySelectorAll?.('.st-heading-anchor')?.forEach?.(b => b.remove());
      return String(clone.textContent || '').replace(/\s+/g, ' ').trim();
    } catch {
      return '';
    }
  };
  const syncAnchorPill = () => {
    if (pendingAnchorId && state.writable) {
      const labelTxt = pendingAnchorLabel || resolveHeadingLabelByAnchor(pendingAnchorId) || t('requirements.current');
      anchorPillBtn.textContent = t('requirements.annotation_labeltxt', { label_txt: labelTxt });
      anchorPillBtn.hidden = false;
    } else {
      anchorPillBtn.hidden = true;
    }
  };
  syncAnchorPill();

  const guardErrEl = el('div', '', 'st-guard-error');
  guardErrEl.hidden = true;
  const showDockError = msg => {
    guardErrEl.textContent = msg;
    guardErrEl.hidden = !msg;
  };

  const quickStatusRow = el('div', null, 'st-graph-toolbar');
  const statusGroup = el('div', null, 'st-graph-controls');
  const curNote = curDec?.note || '';
  const isNoteStale = Boolean(
    curNote
    && (
      isFrontendReviewDecisionStale(curDec, item)
      || (curDec?.status === 'approved' && eff !== 'approved')
      || (curDec?.lastCommittedTxnId && eff !== 'approved')
    )
  );
  const noteBaseline = isNoteStale ? '' : curNote;
  const staleNoteHintEl = isNoteStale
    ? el('div', t('requirements.note_change_recheck_curnote', { cur_note: curNote }), 'st-muted-xs')
    : null;
  if (staleNoteHintEl) staleNoteHintEl.setAttribute('data-testid', 'review-stale-note-hint');
  const noteInput = el('input', null, 'st-input');
  noteInput.style.maxWidth = '320px';
  noteInput.placeholder = t('requirements.review_conclusion_note_optional');
  noteInput.value = isNoteStale ? '' : (savedDraft?.note !== undefined ? savedDraft.note : curNote);
  noteInput.disabled = !state.writable;

  const annBox = el('div', null, 'st-ann-box');
  annBox.append(el('div', t('requirements.review_annotation_total_anns_length_items', { length: anns.length }), 'st-muted-xs'));
  const annInput = el('textarea', null, 'st-textarea');
  annInput.rows = 2;
  annInput.style.marginTop = '6px';
  annInput.placeholder = state.writable ? t('requirements.input_docs_change_button_save_annotation') : t('requirements.current_readonly_mode_add_annotation_record_local_rework_item');
  annInput.value = savedDraft?.ann || '';
  annInput.disabled = !state.writable;

  const syncDraftStore = () => {
    if (!draftKey) return;
    const annVal = annInput.value;
    const noteVal = noteInput.value;
    const noteModified = noteVal !== noteBaseline;
    if (annVal.trim() || pendingAnchorId || noteModified) {
      state.drafts.set(draftKey, {
        ann: annVal,
        note: noteModified ? noteVal : undefined,
        anchor: pendingAnchorId,
      });
    } else {
      state.drafts.delete(draftKey);
    }
    const curBtn = document.querySelector(`#st-panel-review .st-review-item-btn[data-uid="${CSS.escape(item.uid)}"]`);
    if (curBtn) {
      let badge = curBtn.querySelector('.st-draft-tag');
      const hasD = Boolean(annVal.trim() || (noteModified && noteVal.trim()));
      if (hasD && !badge) {
        badge = el('span', t('requirements.draft'), 'st-draft-tag');
        curBtn.querySelector('.st-repo-opt-head')?.append(badge);
      } else if (!hasD && badge) {
        badge.remove();
      }
    }
  };

  anchorPillBtn.addEventListener('click', () => {
    pendingAnchorId = null;
    state.selectedAnchor = null;
    syncAnchorPill();
    syncDraftStore();
  });
  annInput.addEventListener('input', syncDraftStore);
  noteInput.addEventListener('input', syncDraftStore);

  const flushPendingDraftIfNeeded = async () => {
    const draft = annInput.value.trim();
    if (!draft) return false;
    const saved = await mutateAnnotation(
      { action: 'create', target: rawTarget, body: draft, ...(pendingAnchorId ? { anchor: pendingAnchorId } : {}) },
      { silentRender: true },
    );
    if (saved) {
      annInput.value = '';
      pendingAnchorId = null;
      state.selectedAnchor = null;
      syncAnchorPill();
      syncDraftStore();
      showStudioToast(t('requirements.auto_save_submit_annotation_draft_update_status'), { tone: 'emerald' });
    }
    return saved;
  };

  const handleStatusCommit = async (stKey, andAdvance = false) => {
    if (!state.writable) {
      showStudioToast(t('requirements.current_places_readonly_mode_readonly_none_write_review_conclusion'), { tone: 'warn' });
      return;
    }
    showDockError('');
    if (stKey === 'changes_requested') {
      const hasUnresolved = getTargetAnnotations(rawTarget).some(a => !a.resolved);
      if (!hasUnresolved && !noteInput.value.trim() && !annInput.value.trim()) {
        showDockError(t('requirements.items_annotation_change_reason_changes_requested'));
        annInput.focus();
        return;
      }
    }
    await flushPendingDraftIfNeeded();
    const undoContext = {
      repoId: state.repoId,
      prevUid: item.uid,
      prevRawTarget: rawTarget,
      prevStatus: curDec.status || 'pending',
      prevNote: curDec.note || '',
      code: item.code || item.uid,
    };
    if (stKey === 'pending') {
      noteInput.value = '';
      state.drafts.delete(draftKey);
      await submitDecision(rawTarget, 'pending', '', false, undoContext);
      return;
    }
    await submitDecision(rawTarget, stKey, noteInput.value, andAdvance, undoContext);
  };

  const manualSignoffGroup = el('div', null, 'st-reader-dock-group');
  manualSignoffGroup.setAttribute('data-testid', 'reader-manual-signoff-group');
  const activeRepoKeyForDock = state.repoId || 'default';
  const openReturnsForDock = (
    Array.isArray(ensureCleanShellState(state).release?.returnSamplesByRepo?.[activeRepoKeyForDock])
      ? ensureCleanShellState(state).release.returnSamplesByRepo[activeRepoKeyForDock]
      : []
  ).filter(r => r && !r.resolved && r.status !== 'resolved' && r.status !== 'cancelled');
  const dockDocAnchor = el('div', null, 'st-reader-dock-doc-anchor');
  dockDocAnchor.setAttribute('data-testid', 'reader-dock-current-doc');
  dockDocAnchor.append(
    el('span', t('requirements.current_doc'), 'st-muted-xs'),
    el('strong', itemHumanTitle, 'st-reader-dock-doc-title'),
  );
  manualSignoffGroup.append(dockDocAnchor);
  const signoffHeadRow = el('div', null, 'st-focus-card-head');
  const signoffLbl = el('div', t('requirements.human_review_conclusion_local_rework_item'), 'st-reader-dock-group-title');
  signoffLbl.title = GLOSSARY['review:statusRules']?.short || '';
  const reworkCountPill = el(
    'button',
    t('requirements.local_rework_list_openreturnsfordock_length', { length: openReturnsForDock.length }),
    `st-btn st-btn-xs ${openReturnsForDock.length > 0 ? 'st-btn-amber' : 'st-btn-ghost st-rework-empty-pill'}`,
  );
  if (openReturnsForDock.length === 0) {
    reworkCountPill.style.borderStyle = 'dashed';
    reworkCountPill.style.opacity = '0.78';
  }
  reworkCountPill.type = 'button';
  reworkCountPill.setAttribute('data-testid', 'reader-local-rework-count');
  reworkCountPill.title = t('requirements.current_project_local_human_rework_return_copy_handoff_places');
  const reworkInlinePanel = el('div', null, 'st-reader-rework-inline-list');
  reworkInlinePanel.hidden = state.writable ? true : openReturnsForDock.length === 0;
  if (openReturnsForDock.length === 0) {
    reworkInlinePanel.append(el('div', t('requirements.current_project_none_places_local_rework_item'), 'st-muted-xs'));
  } else {
    for (const ret of openReturnsForDock) {
      const rId = String(ret.returnId || ret.id || 'RET');
      const rStage = String(ret.targetCat || t('requirements.text_ui_0606')).trim();
      const rDoc = String(ret.sampleId || '').trim();
      const rDesc = String(ret.summary || ret.colleagueNote || t('requirements.upstream_revision')).trim();
      const rItem = el('div', null, 'st-rework-inline-row');
      rItem.setAttribute('data-testid', 'reader-rework-inline-item');
      const metaRow = el('div', null, 'st-rework-inline-meta');
      metaRow.append(el('span', rStage, 'st-badge st-badge-amber'));
      if (rDoc && rDoc !== rStage) {
        metaRow.append(el('span', t('requirements.doc_rdoc', { r_doc: rDoc }), 'st-muted-xs'));
      }
      const bodyEl = el('div', rDesc, 'st-muted-xs');
      const actRow = el('div', null, 'st-rework-inline-actions');
      const rCopy = el('button', t('requirements.copy'), 'st-btn st-btn-xs');
      rCopy.type = 'button';
      rCopy.setAttribute('data-testid', 'reader-rework-copy-btn');
      rCopy.title = t('requirements.copy_local_rework_item_link_doc_human_handoff');
      rCopy.addEventListener('click', async () => {
        const copyPayload = [
          t('requirements.local_rework_item'),
          t('requirements.rstage', { r_stage: rStage }),
          ...(rDoc && rDoc !== rStage ? [t('requirements.link_doc_rdoc', { r_doc: rDoc })] : []),
          t('requirements.rdesc', { r_desc: rDesc }),
        ].join('\n');
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(copyPayload);
          }
          showStudioToast(t('requirements.copied_local_rework_item_paste_handoff'), { tone: 'emerald' });
        } catch {
          showStudioToast(t('requirements.generated_handoff_manual_copy'), { tone: 'amber' });
        }
      });
      const rResolve = el('button', t('requirements.places'), 'st-btn st-btn-xs');
      rResolve.type = 'button';
      rResolve.setAttribute('data-testid', 'reader-rework-resolve-btn');
      rResolve.disabled = appActions.isCleanReadOnlyConsumer();
      rResolve.addEventListener('click', async () => {
        try {
          const res = await apiJsonWithSilentCsrf('/api/studio/return-samples', {
            action: 'resolve',
            repo: state.repoId || undefined,
            returnId: rId,
          });
          if (Array.isArray(res?.returnSamples)) {
            ensureCleanShellState(state).release.returnSamplesByRepo[activeRepoKeyForDock] = res.returnSamples;
          }
          await appActions.silentRefreshRepoAndState({ refresh: true });
          showStudioToast(t('requirements.local_rework_item_places'), { tone: 'emerald' });
        } catch (err) {
          showStudioToast(resolveServerMessage(err, 'requirements.update_rework_status_failed'), { tone: 'warn' });
        }
      });
      if (!appActions.isCleanReadOnlyConsumer() && state.writable && typeof appActions.openAnchorCollaborationSession === 'function') {
        const cleanRetId = normalizeCleanReturnId(rId);
        const rFix = el('button', t('requirements.agent_places'), 'st-btn st-btn-xs');
        rFix.type = 'button';
        rFix.setAttribute('data-testid', `reader-rework-fix-btn-${cleanRetId}`);
        rFix.setAttribute('data-dispatch', 'exec');
        rFix.addEventListener('click', () => {
          dispatchReturnSampleToAgent(ret, { repoId: state.repoId });
        });
        actRow.append(rFix);
      }
      actRow.append(rCopy, rResolve);
      rItem.append(metaRow, bodyEl, actRow);
      reworkInlinePanel.append(rItem);
    }
  }
  reworkCountPill.addEventListener('click', () => {
    reworkInlinePanel.hidden = !reworkInlinePanel.hidden;
  });
  signoffHeadRow.append(signoffLbl, reworkCountPill);
  manualSignoffGroup.append(signoffHeadRow, reworkInlinePanel);
  const signoffLegacySr = el('span', t('requirements.review_signoff'), 'st-sr-only');
  manualSignoffGroup.append(signoffLegacySr);
  const isEmbeddedInGraph = hostContext === 'graph';
  const statusSignoffBtns = [];
  if (state.writable) {
    for (const [stKey, tone, label, btnTitle] of [
      ['approved', 'emerald', t('requirements.approved'), isEmbeddedInGraph ? t('requirements.current_node_approved_item_by_item_signoff_recommended_review') : t('requirements.current_docs_approved_current_doc_signoff_pending_review_doc_body_pass_items')],
      ['reviewing', 'indigo', t('requirements.reviewing'), t('requirements.read_in_progress_annotation_auto_reviewing')],
      ['changes_requested', 'amber', t('requirements.changes_requested'), t('requirements.return_author_annotation_remediation_annotation_note')],
      ['deferred', 'purple', t('requirements.deferred'), t('requirements.round_blocking_places')],
      ['pending', 'zinc', t('requirements.pending_review'), t('requirements.conclusion_note_pending_review_status')],
    ]) {
      const extraCls = stKey === 'approved' ? ' st-btn-approve-doc' : '';
      const b = el('button', null, `st-btn${extraCls}${eff === stKey ? ' is-active' : ''}`);
      b.type = 'button';
      b.title = btnTitle;
      b.disabled = !state.writable;
      b.append(createStatusDotNode(document, tone), el('span', label));
      b.addEventListener('click', () => handleStatusCommit(stKey, false));
      statusGroup.append(b);
      statusSignoffBtns.push(b);
    }
    noteInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') handleStatusCommit(curDec.status || eff, false);
    });
    const signoffHint = el(
      'div',
      isEmbeddedInGraph
        ? t('requirements.button_current_node_rail_pass_items_signoff_pending_review_doc')
        : t('requirements.button_current_docs_pass_items_signoff_auto_pending_review_doc'),
      'st-muted-xs',
    );
    signoffHint.setAttribute('data-testid', 'reader-signoff-scope-hint');
    manualSignoffGroup.append(
      statusGroup,
      signoffHint,
      ...(staleNoteHintEl ? [staleNoteHintEl] : []),
      noteInput,
    );
  } else {
    const roLockNotice = el('div', t('requirements.current_readonly_mode_locked_signoff_annotation_write'), 'st-notice-banner is-info');
    roLockNotice.setAttribute('data-testid', 'reader-readonly-lock-notice');
    manualSignoffGroup.append(roLockNotice, ...(staleNoteHintEl ? [staleNoteHintEl] : []));
  }

  const suppressDuplicateGraphReworkBtn = isEmbeddedInGraph && appActions.isCleanShellActive();
  if (!isColleagueViewer && !suppressDuplicateGraphReworkBtn) {
    const returnUpstreamBtn = el('button', t('requirements.record_local_rework_item'), 'st-btn st-btn-xs st-btn-amber st-reader-return-upstream-btn');
    returnUpstreamBtn.type = 'button';
    returnUpstreamBtn.disabled = false;
    returnUpstreamBtn.setAttribute('data-testid', 'reader-return-upstream-btn');
    returnUpstreamBtn.title = t('requirements.record_workbench_local_rework_list_human_handoff_readonly_mode_record_project_file_suffix');
    returnUpstreamBtn.addEventListener('click', () => {
      const prefillReason = [noteInput.value.trim(), annInput.value.trim()].filter(Boolean).join('；');
      appActions.openCrossRoleReworkDialog({
        defaultStage: 'clarify',
        defaultTargetLabel: itemHumanTitle,
        defaultReason: prefillReason,
      });
    });
    manualSignoffGroup.append(returnUpstreamBtn);
  }
  quickStatusRow.append(manualSignoffGroup);

  if (!isColleagueViewer && state.writable) {
    // P0-4 + B-P1-2: 折叠收纳次级「委托智能体自动改稿」（只读模式下隐藏，避免误导）
    const agentReviseGroup = el('details', null, 'st-reader-dock-group is-agent-group st-inline-files-fold');
    agentReviseGroup.setAttribute('data-testid', 'reader-agent-revise-group');
    agentReviseGroup.append(
      el('summary', t('requirements.agent_auto_optional'), 'st-reader-dock-group-title'),
      el('div', t('requirements.annotation_note_local_agent_auto_change_diff'), 'st-muted-xs'),
    );
    const saveAndReviseBtn = el('button', t('requirements.save_agent_revision'), 'st-btn st-btn-xs');
    saveAndReviseBtn.type = 'button';
    saveAndReviseBtn.disabled = !state.writable;
    saveAndReviseBtn.setAttribute('data-dispatch', 'exec');
    saveAndReviseBtn.setAttribute('data-testid', 'reader-save-and-revise-btn');
    saveAndReviseBtn.title = t('requirements.changes_requested_review_persist_reviews_json_steps_controlled_revision_session');
    saveAndReviseBtn.addEventListener('click', async () => {
      if (!state.writable) {
        showStudioToast(t('requirements.current_places_readonly_mode_readonly_none_save_revision'), { tone: 'warn' });
        return;
      }
      showDockError('');
      const hasUnresolved = getTargetAnnotations(rawTarget).some(a => !a.resolved);
      const pendingNote = noteInput.value.trim();
      const pendingAnn = annInput.value.trim();
      if (!hasUnresolved && !pendingNote && !pendingAnn) {
        showDockError(t('requirements.change_annotation_save_agent_revision'));
        annInput.focus();
        return;
      }
      await handleStatusCommit('changes_requested', false);
      const opinionSummary = [
        pendingNote ? t('requirements.conclusion_note_pendingnote', { pending_note: pendingNote }) : '',
        pendingAnn ? t('requirements.add_annotation_pendingann', { pending_ann: pendingAnn }) : '',
        ...getTargetAnnotations(rawTarget).filter(a => !a.resolved).map(a => t('requirements.annotation_a_body', { body: a.body })),
      ].filter(Boolean).join('\n');
      const revisePath = String(item.path || rawTarget || '').trim();
      const isSourceScriptPath = /\.(?:mjs|cjs|js|jsx|ts|tsx|py|sh|bash|zsh|java|go|rb|rs|c|cc|cpp|h|hpp|cs|php|swift|kt|kts)$/i.test(revisePath);
      const reviseToolProfile = revisePath && !isSourceScriptPath ? 'doc_edit' : undefined;
      void appActions.openAnchorCollaborationSession({
        anchor: itemAnchor,
        dispatchTier: 'exec',
        ...(reviseToolProfile ? { toolProfile: reviseToolProfile } : {}),
        role: 'revise',
        title: t('requirements.review_revision_itemhumantitle', { item_human_title: itemHumanTitle }),
        prompt: t('requirements.reader_revise_prompt', { title: itemHumanTitle, path: item.path || rawTarget, summary: opinionSummary || t('requirements.reader_revise_prompt_default_summary') }),
        reviewTargets: [rawTarget],
        autoSend: true,
      });
    });
    agentReviseGroup.append(saveAndReviseBtn);
    if (!item.isMachineContract && typeof item.path === 'string' && item.path.endsWith('.md') && typeof appActions.openAnchorCollaborationSession === 'function') {
      const polishBtn = el('button', t('requirements.polish'), 'st-btn st-btn-xs');
      polishBtn.type = 'button';
      polishBtn.setAttribute('data-testid', 'reader-humanize-rewrite-btn');
      polishBtn.setAttribute('data-dispatch', 'exec');
      polishBtn.title = t('requirements.polish_flow_row_retained_all_path_id');
      polishBtn.addEventListener('click', () => {
        const relPath = item.path || '';
        void appActions.openAnchorCollaborationSession({
          anchor: itemAnchor,
          dispatchTier: 'exec',
          toolProfile: 'doc_edit',
          role: 'build',
          title: t('requirements.polish_itemhumantitle', { item_human_title: itemHumanTitle }),
          prompt: t('requirements.reader_humanize_prompt', { title: itemHumanTitle, path: relPath }),
          autoSend: false,
        });
      });
      agentReviseGroup.append(polishBtn);
    }
    quickStatusRow.append(agentReviseGroup);
  }

  const addAnnBtn = el('button', t('requirements.add_annotation_auto_reviewing'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
  addAnnBtn.type = 'button';
  addAnnBtn.style.marginTop = '4px';
  addAnnBtn.disabled = !state.writable;
  addAnnBtn.addEventListener('click', async () => {
    if (addAnnBtn.disabled) return;
    showDockError('');
    const val = annInput.value.trim();
    if (!val) {
      showDockError(t('requirements.annotation_submit'));
      annInput.focus();
      return;
    }
    const prevLabel = addAnnBtn.textContent;
    addAnnBtn.disabled = true;
    addAnnBtn.textContent = t('requirements.submit');
    try {
      const ok = await mutateAnnotation({
        action: 'create',
        target: rawTarget,
        body: val,
        ...(pendingAnchorId ? { anchor: pendingAnchorId } : {}),
      }, { silentRender: true });
      if (ok) {
        if (appActions.shouldShowFirstRunOnboarding() && !state.onboardingAutoCollapsed) {
          state.onboardingAutoCollapsed = true;
          appActions.syncFirstRunOnboardingBar();
        }
        annInput.value = '';
        pendingAnchorId = null;
        state.selectedAnchor = null;
        syncAnchorPill();
        syncDraftStore();
        appActions.updateTopbarSummary();
        if (appActions.isCleanShellActive()) appActions.renderCleanRightProgressRail();
        appActions.renderActiveTab();
      }
    } finally {
      if (addAnnBtn.isConnected) {
        addAnnBtn.textContent = prevLabel;
        addAnnBtn.disabled = !state.writable;
      }
    }
  });

  if (anns.length > 0) {
    const annListEl = el('div', null, 'st-ann-list');
    annListEl.setAttribute('data-testid', 'review-annotations-list');
    const orderedAnns = [...anns].reverse();
    for (const a of orderedAnns) {
      const row = el('div', null, `st-ann-item${a.resolved ? ' is-resolved' : ''}`);
      const head = el('div', null, 'st-repo-opt-head');
      const headLeft = el('div', null, 'st-graph-controls');
      headLeft.append(
        createStatusDotNode(document, a.resolved ? 'emerald' : 'indigo'),
        el('span', a.resolved ? t('requirements.text_ui_0651') : t('requirements.text_ui_0652'), 'st-muted-xs'),
      );
      if (a.anchor) {
        const ancBtn = el('button', t('requirements.text_ui_0653'), 'st-ann-anchor-btn');
        ancBtn.type = 'button';
        ancBtn.dataset.savedAnchorId = String(a.anchor);
        ancBtn.addEventListener('click', () => {
          const bodyDivRef = getBodyDiv();
          if (!bodyDivRef) return;
          const targetHeading = bodyDivRef.querySelector(`#${CSS.escape(a.anchor)}`)
            || [...bodyDivRef.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${a.anchor}`));
          if (targetHeading) {
            bodyDivRef.querySelectorAll('.is-anchor-hit').forEach(x => x.classList.remove('is-anchor-hit'));
            targetHeading.classList.add('is-anchor-hit');
            targetHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
        headLeft.append(ancBtn);
      } else {
        headLeft.append(el('span', t('requirements.annotation'), 'st-muted-xs'));
      }
      head.append(
        headLeft,
        state.writable
          ? (() => {
              const g = el('div', null, 'st-graph-controls');
              const tBtn = el('button', a.resolved ? t('requirements.open') : t('requirements.text_ui_0656'), 'st-btn');
              tBtn.type = 'button';
              tBtn.disabled = !state.writable;
              tBtn.addEventListener('click', () => mutateAnnotation({ action: 'toggle', id: a.id }));
              const dBtn = el('button', t('requirements.delete'), 'st-btn');
              dBtn.type = 'button';
              dBtn.disabled = !state.writable;
              dBtn.addEventListener('click', () => mutateAnnotation({ action: 'delete', id: a.id }));
              g.append(tBtn, dBtn);
              return g;
            })()
          : el('span', t('requirements.readonly_view'), 'st-muted-xs'),
      );
      row.append(head, el('div', a.body, ''));
      annListEl.append(row);
    }
    annBox.append(annListEl);
  }
  if (state.writable) {
    annBox.append(anchorPillBtn, annInput, guardErrEl, addAnnBtn);
    dockCol.append(quickStatusRow, annBox);
  } else if (anns.length > 0) {
    dockCol.append(quickStatusRow, annBox);
  } else {
    dockCol.append(quickStatusRow);
  }
  const receiptsCard = renderStage2ReceiptArchiveCard(document, {
    state,
    repoId: state.repoId || '',
    apiJson,
  });
  if (receiptsCard) dockCol.append(receiptsCard);

  return {
    dockCol,
    statusSignoffBtns,
    handleStatusCommit,
    refreshAnchorsAfterDocLoad: () => {
      if (pendingAnchorId) {
        pendingAnchorLabel = resolveHeadingLabelByAnchor(pendingAnchorId);
        syncAnchorPill();
      }
      dockCol.querySelectorAll('.st-ann-anchor-btn[data-saved-anchor-id]').forEach(btn => {
        const resolved = resolveHeadingLabelByAnchor(btn.dataset.savedAnchorId);
        btn.textContent = resolved ? t('requirements.resolved', { resolved: resolved }) : t('requirements.link');
      });
    },
    selectHeadingAnchor: hitAnchorId => {
      if (!state.writable) return;
      pendingAnchorId = hitAnchorId;
      pendingAnchorLabel = resolveHeadingLabelByAnchor(hitAnchorId);
      syncAnchorPill();
      syncDraftStore();
      annInput.focus();
    },
  };
}
