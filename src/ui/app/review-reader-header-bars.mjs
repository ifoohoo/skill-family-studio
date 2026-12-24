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
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// 文档阅读器顶部操作栏、独立审阅条、同源契约互跳条与上游绑定胶囊

import { t } from '../../i18n.mjs';
import {
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { renderDocumentIndependentReviewStrip } from './review-receipts-view.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import {
  appActions,
  countRepoProgress,
  el,
  resolveStudioItemByPageId,
  state,
} from './state-and-dom.mjs';
import {
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import { renderStage2ReviewRunLiveStrip } from './review-run-banner.mjs';
import {
  findNextPendingHumanItem,
  focusColdReviewPanel,
  jumpToRepoAndItem,
  resolveCompanionItem,
} from './review-reader-core.mjs';

export function buildReaderTopBars({
  container,
  item,
  options,
  itemHumanTitle,
  itemAnchor,
  rawTarget,
  eff,
  meta,
  anchorId,
  archifyContext,
  isColleagueViewer,
  onRemountReader,
}) {
  const actionBar = el('div', null, 'st-action-bar');
  actionBar.dataset.entityCode = String(item.code || item.uid || '');
  if (item.uid) {
    actionBar.dataset.uid = String(item.uid);
    actionBar.dataset.activeDocumentId = String(item.uid);
  }
  actionBar.title = formatEntityHoverTooltip({
    title: humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || '',
    id: String(item.code || item.uid || ''),
    path: item.path || '',
  });
  const leftInfo = el('div', null, 'st-graph-controls');
  const typeBadge = el('span', item.typeLabel || t('requirements.managed_doc'), 'st-badge st-badge-indigo');
  typeBadge.dataset.entityCode = String(item.code || item.uid || '');
  const fmtBadge = el(
    'span',
    item.formatLabel || (item.isMachineContract ? t('requirements.json_contract') : t('requirements.markdown_reading_copy')),
    `st-badge ${item.isMachineContract ? 'st-badge-amber' : 'st-badge-zinc'}`,
  );
  fmtBadge.title = GLOSSARY[item.isMachineContract ? 'docFmt:json' : 'docFmt:markdown']?.short || '';
  leftInfo.append(
    typeBadge,
    fmtBadge,
    createStatusBadgeNode(document, meta.label, meta.tone),
  );

  const rightBtns = el('div', null, 'st-graph-controls');
  if (!isColleagueViewer) {
    const discussBtn = el('button', t('requirements.text_ui_0664'), 'st-btn st-btn-xs');
    discussBtn.type = 'button';
    discussBtn.disabled = !state.writable;
    discussBtn.title = state.writable
      ? t('requirements.dialogue_readonly_do_not_modify_file')
      : t('requirements.current_places_readonly_mode_readonly_session');
    discussBtn.setAttribute('data-dispatch', 'think');
    discussBtn.setAttribute('data-testid', options.inGraphInspector ? 'graph-node-discuss-btn' : 'reader-discuss-artifact-btn');
    discussBtn.addEventListener('click', () => {
      if (!state.writable) return;
      void appActions.openAnchorCollaborationSession({
        anchor: itemAnchor,
        dispatchTier: 'think',
        role: 'clarify',
        title: t('requirements.itemhumantitle', { item_human_title: itemHumanTitle }),
        prompt: t('requirements.itemhumantitle_downstream_link_boundary_do_not_modify_file', { item_human_title: itemHumanTitle }),
        autoSend: true,
      });
    });
    rightBtns.append(discussBtn);

    if (options.inGraphInspector) {
      const goReviewAnnotateBtn = el('button', t('requirements.go_item_by_item_annotation_revision'), 'st-btn st-btn-xs');
      goReviewAnnotateBtn.type = 'button';
      goReviewAnnotateBtn.setAttribute('data-dispatch', 'exec');
      goReviewAnnotateBtn.setAttribute('data-testid', 'graph-node-revise-btn');
      goReviewAnnotateBtn.addEventListener('click', () => {
        state._reviewUserSelected = true;
        state.selectedUid = item.uid;
        state.selectedAnchor = null;
        ensureCleanShellState(state).requirements.subView = 'review';
        appActions.switchCleanTab('requirements');
        requestAnimationFrame(() => {
          const annTa = document.querySelector(t('requirements.st_ann_box_textarea_placeholder_annotation'));
          if (annTa) {
            annTa.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            annTa.focus?.();
          }
        });
        showStudioToast(t('requirements.switched_item_by_item_review_itemhumantitle_annotation', { item_human_title: itemHumanTitle }), { tone: 'indigo' });
      });
      rightBtns.append(goReviewAnnotateBtn);
      if (state.writable && !item.isMachineContract && typeof item.path === 'string' && item.path.endsWith('.md')) {
        const isReqItem = String(item.uid || '').startsWith('requirement:') || item.type === 'requirement';
        const editDirectBtn = el('button', isReqItem ? t('requirements.requirement_list') : t('requirements.requirement_list_edit_artifact'), 'st-btn st-btn-xs');
        editDirectBtn.type = 'button';
        editDirectBtn.setAttribute('data-testid', 'graph-node-edit-artifact-btn');
        editDirectBtn.addEventListener('click', () => {
          if (isReqItem) {
            appActions.openRequirementDecompose?.(item.code || item.uid);
          } else {
            appActions.openArtifactEditor?.(item.uid || item.code || item.path);
          }
        });
        rightBtns.append(editDirectBtn);
      }
    }
  }
  if (!options.inModal && !options.inGraphInspector && state.writable && !item.isMachineContract) {
    const itemType = String(item.type || '').toLowerCase();
    if (['spec', 'requirement', 'decision', 'design'].includes(itemType) && typeof appActions.openAnchorCollaborationSession === 'function') {
      const curRepoForGate = state.repos.find(r => r.id === state.repoId) || null;
      const revProg = curRepoForGate ? countRepoProgress(curRepoForGate) : { hasUnreviewedBlocking: false, blockingCount: 0 };
      const devBlockedByReview = Boolean(revProg.hasUnreviewedBlocking);
      const devBtn = el('button', t('requirements.develop_session'), 'st-btn st-btn-xs');
      devBtn.type = 'button';
      devBtn.setAttribute('data-testid', 'reader-launch-dev-session-btn');
      devBtn.setAttribute('data-dispatch', 'exec');
      devBtn.disabled = devBlockedByReview;
      devBtn.title = devBlockedByReview
        ? t('requirements.current_revprog_blockingcount_revprog_unresolvedannotations_1_items_round_done_review_signoff_only_after_complete', { blocking_count: revProg.blockingCount || revProg.unresolvedAnnotations || 1 })
        : t('requirements.open_current_spec_requirement_develop_collab_session_structured_confirm_execute');
      devBtn.addEventListener('click', () => {
        if (devBlockedByReview) {
          showStudioToast(t('requirements.unreviewed_done_round_review_signoff_develop_session'), { tone: 'warn' });
          return;
        }
        const code = item.code || item.uid || '';
        const relPath = item.path || '';
        const summaryTxt = item.summary ? t('requirements.n_summary_item_summary', { summary: item.summary }) : '';
        const anchorUid = item.uid || code;
        const anchorObj = {
          kind: itemType === 'requirement' ? 'requirement' : 'artifact',
          uid: anchorUid,
          code,
          path: relPath,
          title: itemHumanTitle,
        };
        const launchSpec = {
          anchor: anchorObj,
          anchorUid,
          dispatchTier: 'exec',
          toolProfile: 'code_and_test',
          role: 'build',
          title: t('requirements.develop_execute_itemhumantitle', { item_human_title: itemHumanTitle }),
          prompt: (relPath
            ? t('requirements.reader_dev_prompt_with_file', { title: itemHumanTitle, code: code, path: relPath, summary: summaryTxt })
            : t('requirements.reader_dev_prompt', { title: itemHumanTitle, code: code, summary: summaryTxt })),
          autoSend: false,
        };
        const cachedSessions = Array.isArray(state.studioSessionsByRepo?.[state.repoId]) ? state.studioSessionsByRepo[state.repoId] : [];
        const completedHistory = cachedSessions.filter(s => {
          if (!s || String(s.anchor?.uid || '') !== anchorUid) return false;
          const st = String(s.status || s.runStatus || '').toLowerCase();
          if (['running', 'queued', 'pending', 'pending_confirm', 'waiting_confirm', 'failed', 'error'].includes(st)) return false;
          const turns = Array.isArray(s.turns) ? s.turns : [];
          if (turns.some(t => t && (t.isStreaming || t.status === 'running' || t.stopReason === 'running'))) return false;
          return st === 'completed' || st === 'done' || st === 'succeeded' || turns.some(t => t && t.role === 'assistant' && !t.isStreaming)
            || (Array.isArray(s.messages) && s.messages.some(m => m && m.role === 'assistant'));
        });
        if (completedHistory.length > 0) {
          const dlg = ensureCleanShellState(state).dialogue;
          dlg.anchorWaveChoice = {
            repoId: state.repoId,
            anchorUid,
            anchor: anchorObj,
            sessions: completedHistory,
            selectedSessionId: completedHistory[0]?.sessionId || null,
            spec: launchSpec,
          };
          onRemountReader?.();
          return;
        }
        void appActions.openAnchorCollaborationSession(launchSpec);
      });
      rightBtns.append(devBtn);
    }
  }
  if (!options.inModal && !options.inGraphInspector && Array.isArray(state.snap?.reviewItems)) {
    const navItems = state.snap.reviewItems.filter(x => x && !x.isMachineContract);
    const curNavIdx = navItems.findIndex(x => x.uid === item.uid);
    if (curNavIdx >= 0 && navItems.length > 1) {
      const prevNavItem = curNavIdx > 0 ? navItems[curNavIdx - 1] : null;
      const nextNavItem = curNavIdx < navItems.length - 1 ? navItems[curNavIdx + 1] : null;
      const navGroup = el('div', null, 'st-graph-controls st-reader-seq-nav');
      navGroup.setAttribute('data-testid', 'reader-seq-nav');
      const prevBtn = el('button', t('requirements.docs'), 'st-btn st-btn-xs');
      prevBtn.type = 'button';
      prevBtn.disabled = !prevNavItem;
      prevBtn.setAttribute('data-testid', 'reader-prev-doc-btn');
      if (prevNavItem) {
        prevBtn.addEventListener('click', () => {
          state._reviewUserSelected = true;
          state.selectedUid = prevNavItem.uid;
          state.activeDocumentId = prevNavItem.uid;
          state.selectedAnchor = null;
          appActions.renderActiveTab();
        });
      }
      const cursorPill = el('span', t('requirements.artifact_curnavidx_1_navitems_length_docs', { cur_nav_idx: curNavIdx + 1, length: navItems.length }), 'st-badge st-badge-zinc st-tabular');
      cursorPill.title = t('requirements.all_artifact_read_round_human_signoff_progress');
      cursorPill.setAttribute('data-testid', 'reader-doc-cursor');
      const nextBtn = el('button', t('requirements.docs_ui_0682'), 'st-btn st-btn-xs');
      nextBtn.type = 'button';
      nextBtn.disabled = !nextNavItem;
      nextBtn.setAttribute('data-testid', 'reader-next-doc-btn');
      if (nextNavItem) {
        nextBtn.addEventListener('click', () => {
          state._reviewUserSelected = true;
          state.selectedUid = nextNavItem.uid;
          state.activeDocumentId = nextNavItem.uid;
          state.selectedAnchor = null;
          appActions.renderActiveTab();
        });
      }
      navGroup.append(prevBtn, cursorPill, nextBtn);
      rightBtns.append(navGroup);
    }
  }
  const reworkEntryBtn = el('button', t('requirements.local_rework_list'), 'st-btn st-btn-xs');
  reworkEntryBtn.type = 'button';
  reworkEntryBtn.setAttribute('data-testid', 'reader-top-rework-btn');
  reworkEntryBtn.title = t('requirements.human_review_conclusion_local_rework_list_return_items_places_entry');
  reworkEntryBtn.addEventListener('click', () => {
    const scope = container || document;
    const pill = scope.querySelector('[data-testid="reader-local-rework-count"]');
    if (!pill) return;
    pill.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pill.click();
  });

  const returnToAuthorBtn = el('button', t('requirements.official_return'), 'st-btn st-btn-xs');
  returnToAuthorBtn.type = 'button';
  returnToAuthorBtn.setAttribute('data-testid', 'reader-return-to-author-btn');
  returnToAuthorBtn.title = t('requirements.items_annotation_change_reason_docs_changes_requested_enter_rework_list');
  returnToAuthorBtn.disabled = !state.writable;

  const globalPendingInfo = findNextPendingHumanItem(null);
  const hasAnyPendingHumanDoc = Boolean(globalPendingInfo.item);
  const nextPendingInfo = findNextPendingHumanItem(item.uid);
  const approvedHasNextPending = eff === 'approved'
    && Boolean(nextPendingInfo.item && nextPendingInfo.item.uid !== item.uid);
  const allApproved = !hasAnyPendingHumanDoc && (globalPendingInfo.allCompleted || eff === 'approved');
  const approveMode = allApproved ? 'all-approved' : (approvedHasNextPending ? 'next-pending' : 'approve');
  const approveLabel = allApproved
    ? t('requirements.all_approved_see_next')
    : (approvedHasNextPending ? t('requirements.approved_see_next_pending') : t('requirements.pass_items'));
  const approveNextBtn = el('button', approveLabel, approveMode === 'approve' ? 'st-btn st-btn-xs st-btn-emerald' : 'st-btn st-btn-xs');
  approveNextBtn.type = 'button';
  approveNextBtn.setAttribute('data-testid', 'reader-approve-next-btn');
  approveNextBtn.setAttribute('data-advance-mode', approveMode);
  approveNextBtn.disabled = !state.writable;

  if (!options.inGraphInspector) rightBtns.append(reworkEntryBtn, returnToAuthorBtn, approveNextBtn);
  actionBar.append(leftInfo, rightBtns);
  container.append(actionBar);

  const cleanDlg = ensureCleanShellState(state).dialogue;
  const waveChoice = cleanDlg?.anchorWaveChoice || null;
  const choiceUid = String(waveChoice?.anchorUid || '').trim();
  const readerUids = [item?.uid, itemAnchor?.uid, itemAnchor?.id].map(v => String(v || '').trim()).filter(Boolean);
  if (waveChoice && (!waveChoice.repoId || waveChoice.repoId === (state.repoId || waveChoice.repoId)) && choiceUid && readerUids.includes(choiceUid)) {
    const choicePanel = el('div', null, 'st-notice-banner is-info st-focus-stack st-anchor-wave-choice-panel');
    choicePanel.setAttribute('data-testid', 'anchor-wave-choice-panel');
    choicePanel.append(
      el('strong', t('orchestration.anchor_wave_choice_title'), 'st-primary-title'),
      el('div', t('orchestration.anchor_wave_choice_hint'), 'st-muted-xs'),
    );
    const choiceRow = el('div', null, 'st-graph-controls');
    const baseSpec = {
      ...(waveChoice.spec || {}),
      repoId: state.repoId || waveChoice.repoId || '',
      anchor: waveChoice.anchor || waveChoice.spec?.anchor || { kind: 'artifact', uid: choiceUid },
      anchorUid: choiceUid,
      dispatchTier: 'exec',
      toolProfile: 'code_and_test',
      autoSend: false,
    };
    const runChoice = nextSpec => {
      cleanDlg.anchorWaveChoice = null;
      onRemountReader?.();
      void appActions.openAnchorCollaborationSession?.(nextSpec);
    };
    const continueBtn = el('button', t('orchestration.continue_existing_session'), 'st-btn st-btn-xs st-btn-emerald');
    continueBtn.type = 'button';
    continueBtn.setAttribute('data-testid', 'anchor-wave-continue-btn');
    continueBtn.addEventListener('click', () => {
      runChoice({
        ...baseSpec,
        forceNew: false,
        skipAnchorChoice: true,
        resumeSessionId: waveChoice.selectedSessionId || waveChoice.sessions?.[0]?.sessionId || null,
      });
    });
    const newWaveBtn = el('button', t('orchestration.new_wave_dev_session'), 'st-btn st-btn-xs');
    newWaveBtn.type = 'button';
    newWaveBtn.setAttribute('data-testid', 'anchor-wave-new-wave-btn');
    newWaveBtn.addEventListener('click', () => {
      runChoice({ ...baseSpec, forceNew: true, skipAnchorChoice: true, resumeSessionId: null });
    });
    const cancelBtn = el('button', t('orchestration.cancel_wave_choice'), 'st-btn st-btn-xs');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-testid', 'anchor-wave-cancel-btn');
    cancelBtn.addEventListener('click', () => {
      cleanDlg.anchorWaveChoice = null;
      onRemountReader?.();
    });
    choiceRow.append(continueBtn, newWaveBtn, cancelBtn);
    choicePanel.append(choiceRow);
    container.append(choicePanel);
  }

  if (!options.inModal && !options.inGraphInspector) {
    const liveStrip = renderStage2ReviewRunLiveStrip(document, {
      run: state.activeReviewRunByRepo?.[state.repoId] || null,
      repoId: state.repoId,
      writable: Boolean(state.writable && !isColleagueViewer),
      apiPost: (u, b) => apiJsonWithSilentCsrf(u, { method: 'POST', body: JSON.stringify(b) }),
      onToast: showStudioToast,
      onUpdated: nextRun => {
        state.activeReviewRunByRepo = state.activeReviewRunByRepo || {};
        state.activeReviewRunByRepo[state.repoId] = nextRun;
        appActions.updateTopbarSummary?.();
        onRemountReader?.(item, options);
      },
    });
    if (liveStrip) container.append(liveStrip);
  }

  if (item.independentReview) {
    const indStrip = renderDocumentIndependentReviewStrip(document, item.independentReview, {
      createBadge: createStatusBadgeNode,
    });
    if (indStrip) container.append(indStrip);
  }

  const activeRepo = Array.isArray(state.repos) ? state.repos.find(r => r && r.id === state.repoId) : null;
  const repoTierNow = String(
    activeRepo?.repoTier
    || activeRepo?.tier
    || activeRepo?.reviewSummary?.repoTier
    || state.snap?.reviewSummary?.repoTier
    || state.lifecycleByRepo?.[state.repoId]?.reviewSummary?.repoTier
    || '',
  ).trim().toLowerCase();
  const isActiveHumanDoc = !item.isMachineContract && !item.isTestSpec
    && item.reviewScope !== 'baseline' && item.reviewScope !== 'reference';
  const revObj = item.independentReview;
  const revMatched = Boolean(
    revObj && revObj.isPassing !== false
    && (String(revObj.status || '').toLowerCase() === 'matched' || String(revObj.hashStatus || '').toLowerCase() === 'matched')
    && (!revObj.hashStatus || String(revObj.hashStatus).toLowerCase() === 'matched')
    && String(revObj.verdict || revObj.decision || '').toUpperCase() === 'PASS'
    && String(revObj.independenceStatus || '').toLowerCase() !== 'same_family_self_review'
    && revObj.independent === true,
  );
  if (repoTierNow === 'support' && isActiveHumanDoc && !revMatched) {
    const missStrip = el('div', null, 'st-contract-pair-bar st-ind-review-strip');
    missStrip.setAttribute('data-testid', 'reader-missing-independent-review-strip');
    const missLeft = el('div', null, 'st-graph-controls');
    missLeft.append(
      createStatusBadgeNode(document, t('requirements.missing_heterogeneous_independent_review_receipt'), 'amber', { withDot: true }),
      el('span', t('requirements.support_repo_human_pass_heterogeneous_independent_review_pass_receipt_unlock_code_test'), 'st-muted-xs'),
    );
    missStrip.append(missLeft);
    const canLaunchCold = Boolean(state.writable && !state.readonly && !state.isReadOnlyConsumer && state.repoAccessRole !== 'colleague');
    if (canLaunchCold) {
      const goBtn = el('button', t('requirements.go_cold_read_review'), 'st-btn st-btn-xs');
      goBtn.type = 'button';
      goBtn.setAttribute('data-testid', 'reader-goto-cold-review-btn');
      goBtn.addEventListener('click', () => {
        const rel = String(item.path || item.relPath || '').trim().replace(/\\/g, '/');
        focusColdReviewPanel({ targetPath: rel, switchToDialogue: true });
      });
      missStrip.append(goBtn);
    }
    container.append(missStrip);
  }

  // 同源 Markdown <-> JSON 数据契约互跳条
  const companion = resolveCompanionItem(item);
  if (companion || item.isMachineContract) {
    const pairBar = el('div', null, 'st-contract-pair-bar');
    const pairLeft = el('div', null, 'st-graph-controls');
    if (companion) {
      const compTitle = humanizeDocumentBaseTitle(companion.path || '', companion.title || '') || companion.title || t('requirements.doc');
      const jumpLabel = item.isMachineContract
        ? t('requirements.switch_markdown_doc_comptitle', { comp_title: compTitle })
        : t('requirements.structured_contract_comptitle', { comp_title: compTitle });
      const jumpBtn = el('button', jumpLabel, 'st-jump-pill');
      jumpBtn.type = 'button';
      jumpBtn.dataset.entityCode = String(companion.code || companion.uid || '');
      jumpBtn.title = formatEntityHoverTooltip({
        title: compTitle,
        id: String(companion.code || companion.uid || ''),
        path: companion.path || '',
      });
      jumpBtn.addEventListener('click', () => {
        state._reviewUserSelected = true;
        state.selectedUid = companion.uid;
        state.selectedAnchor = null;
        appActions.renderActiveTab();
      });
      pairLeft.append(jumpBtn);
    } else if (item.isMachineContract) {
      pairLeft.append(el('span', t('requirements.contract_file_automated_validate_read_column_default_skipped'), 'st-muted-xs'));
    }
    const pairRight = el('div', null, 'st-graph-controls');
    if (item.isMachineContract) {
      const sumBtn = el('button', t('requirements.structured_summary'), `st-btn${state.docViewMode === 'summary' ? ' is-active' : ''}`);
      sumBtn.type = 'button';
      sumBtn.addEventListener('click', () => { state.docViewMode = 'summary'; onRemountReader(item, options); });
      const rawBtn = el('button', t('requirements.original_source'), `st-btn${state.docViewMode === 'raw' ? ' is-active' : ''}`);
      rawBtn.type = 'button';
      rawBtn.addEventListener('click', () => { state.docViewMode = 'raw'; onRemountReader(item, options); });
      pairRight.append(sumBtn, rawBtn);
    }
    pairBar.append(pairLeft, pairRight);
    container.append(pairBar);
  }

  // 若当前制品或当前仓库关联了上游高阶规划来源，按 upstreamUid 去重渲染「上游高阶来源」跨仓回跳条
  const upInfo = state.alignment?.upstreamBindings;
  if (upInfo?.present && Array.isArray(upInfo.bindings) && upInfo.bindings.length > 0) {
    const directMatches = upInfo.bindings.filter(b => b.localUid === item.uid || b.localPath === item.path);
    const candidateBindings = directMatches.length > 0 ? directMatches : upInfo.bindings;
    const seenUpIds = new Set();
    const listToShow = [];
    for (const b of candidateBindings) {
      const dedupeKey = `${b.upstreamRepoId || upInfo.upstreamRepoId || ''}::${b.upstreamUid || b.upstreamCode || ''}`;
      if (!dedupeKey || seenUpIds.has(dedupeKey)) continue;
      seenUpIds.add(dedupeKey);
      listToShow.push(b);
      if (directMatches.length === 0 && listToShow.length >= 3) break;
    }
    const upTitlePrefix = directMatches.length > 0 ? t('requirements.upstream_source') : t('requirements.text_ui_0698');
    const buildUpItemsList = () => {
      const upLeft = el('div', null, 'st-graph-controls');
      if (!(options.inGraphInspector && listToShow.length >= 2)) {
        upLeft.append(el('span', `${upTitlePrefix}：`, 'st-muted-xs'));
      }
      for (const b of listToShow) {
        const cleanUpTitle = humanizeDocumentBaseTitle(b.upstreamPath || '', b.upstreamTitle || '')
          || b.upstreamTitle
          || t('requirements.upstream_item');
        const itemPair = el('span', null, 'st-upstream-binding-pair');
        const pill = el('button', cleanUpTitle, 'st-jump-pill');
        pill.type = 'button';
        pill.dataset.upstreamRepo = String(b.upstreamRepoId || upInfo.upstreamRepoId || '');
        pill.dataset.upstreamCode = String(b.upstreamCode || b.upstreamUid || '');
        pill.title = formatEntityHoverTooltip({
          title: cleanUpTitle,
          id: String(b.upstreamCode || b.upstreamUid || ''),
          path: b.upstreamPath || '',
          extra: b.upstreamSummary || '',
        });
        pill.addEventListener('click', () => jumpToRepoAndItem(b.upstreamRepoId || upInfo.upstreamRepoId, b.upstreamUid, 'review', 'reader'));
        const tone = eff === 'approved' ? (b.health?.tone || 'zinc') : 'zinc';
        const healthLbl = eff === 'approved'
          ? (b.health?.label || t('requirements.text_ui_0550'))
          : t('requirements.link_ui_0700');
        itemPair.append(pill, createStatusBadgeNode(document, healthLbl, tone));
        upLeft.append(itemPair);
      }
      return upLeft;
    };

    if (appActions.isCleanShellActive() || (options.inGraphInspector && listToShow.length >= 2)) {
      const allAligned = eff === 'approved' && listToShow.every(b => b.health?.tone === 'emerald');
      const fold = el('details', null, 'st-upstream-capsule-bar st-upstream-capsule-fold');
      const sum = el('summary', null, 'st-upstream-capsule-summary');
      sum.append(
        el('span', t('requirements.reader_upstream_title_count', { prefix: upTitlePrefix, count: listToShow.length }), 'st-muted-xs'),
        createStatusBadgeNode(document, allAligned ? t('requirements.text_ui_0701') : (eff === 'approved' ? t('requirements.expand') : t('requirements.link_expand')), allAligned ? 'emerald' : 'zinc'),
      );
      fold.append(sum, buildUpItemsList());
      container.append(fold);
    } else {
      const upBar = el('div', null, 'st-upstream-capsule-bar');
      upBar.append(buildUpItemsList());
      container.append(upBar);
    }
  }

  if (archifyContext && Array.isArray(archifyContext.bindings) && archifyContext.bindings.length > 0) {
    const bindBar = el('div', null, 'st-archify-bindings');
    bindBar.append(el('span', t('requirements.graph_node_assoc_note', { label: archifyContext.label || t('requirements.graph_node_default_label') }), 'st-muted-xs'));
    const seenArchKeys = new Set();
    const dedupedArch = [];
    for (const b of archifyContext.bindings) {
      const k = `${b.pageId || ''}::${b.anchor || ''}`;
      if (seenArchKeys.has(k)) continue;
      seenArchKeys.add(k);
      dedupedArch.push(b);
      if (dedupedArch.length >= 8) break;
    }
    for (const b of dedupedArch) {
      const targetItem = resolveStudioItemByPageId(b.pageId);
      const targetHumanTitle = humanizeDocumentBaseTitle(targetItem?.path || '', targetItem?.title || '') || targetItem?.title || t('requirements.link_note');
      const labelTxt = targetHumanTitle;
      const isCur = targetItem?.uid === item.uid && (b.anchor || null) === anchorId;
      const chipBtn = el('button', labelTxt, `st-btn${isCur ? ' is-active' : ''}`);
      chipBtn.type = 'button';
      chipBtn.dataset.entityCode = String(targetItem?.code || b.pageId || '');
      chipBtn.title = formatEntityHoverTooltip({
        title: targetHumanTitle,
        id: String(targetItem?.code || b.pageId || ''),
        path: targetItem?.path || '',
        extra: b.anchor ? t('requirements.b_anchor', { anchor: b.anchor }) : '',
      });
      chipBtn.style.height = '26px';
      chipBtn.style.fontSize = 'var(--fs-12)';
      chipBtn.addEventListener('click', () => {
        if (!targetItem) return;
        state.selectedUid = targetItem.uid;
        state.selectedAnchor = b.anchor || null;
        onRemountReader(targetItem, { ...options, anchorId: state.selectedAnchor, archifyContext });
      });
      bindBar.append(chipBtn);
    }
    container.append(bindBar);
  }

  return { actionBar, approveNextBtn, returnToAuthorBtn };
}
