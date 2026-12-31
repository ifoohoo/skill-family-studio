// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-029
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 右侧协作栏消息瀑布流与卡片渲染辅助模块（零 innerHTML、零裸中文）

import { t } from '../../i18n.mjs';
import { renderUserMessageBubble } from '../clean-shell/shared-dom.mjs';
import { renderSharedRedactionModalWithBinding } from '../clean-shell/dialogue-clarify-eval-cards.mjs';
import { normalizeSessionSlotId } from '../clean-shell/dialogue-mod-composer-keys.mjs';
import { extractInlineArtifactDraftFromText, renderDialogueArtifactDraftCard } from '../clean-shell/dialogue-mod-draft-card.mjs';
import { renderTxnDiffCard } from '../clean-shell/dialogue-mod-session-topbar.mjs';
import { renderRestoredDerivedFilesBanner, renderRestoredOutOfScopeFilesBanner } from '../clean-shell/restored-derived-banner.mjs';
import { continuePermissionRailStream, renderPermissionInterruptedCard } from '../clean-shell/dialogue-mod-permission.mjs';
import { mergeThoughtDisplay, splitThinkContent } from '../clean-shell/dialogue-think-splitter.mjs';
import { stripArtifactDraftFences } from '../clean-shell/artifact-draft-fence.mjs';
import {
  focusStage2ArchivePanelButton,
  renderReviewReceiptArchiveCard,
} from '../clean-shell/dialogue-review-and-compact.mjs';
import { formatStudioHostLabel } from '../clean-shell/state-and-tree.mjs';
import { StreamingBlockRenderer } from '../rich-content-sanitized-mount.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import { appActions, el, state } from './state-and-dom.mjs';

export function resolveCollabStageLabels(lpOverride = null) {
  const lp = lpOverride || (state.bootLoaded ? appActions.getEffectiveLifecycleProgress?.() : null) || state.lifecycleProgress || null;
  const profileCtx = state?.snap?.profileContext || null;
  const snapStageLabels = profileCtx?.stageLabels || null;
  const isNonSkillProfile = Boolean(
    profileCtx
    && (profileCtx.hasSkillFamilyPack === false
      || profileCtx.exitGatePolicy === 'profile-exit-gates'
      || profileCtx.exitGatePolicy === 'unconfigured'),
  );
  const isExemptBlind = Boolean(lp?.threeTruthGate?.isDeterministicScriptExempt || lp?.threeTruthGate?.isPureDocsExempt);
  const verify = lp?.stageLabels?.verify
    || snapStageLabels?.verify
    || ((isExemptBlind || isNonSkillProfile) ? t('shell.test_verify') : t('shell.test_blind_test'))
    || t('dialogue.test_verify');
  const release = lp?.stageLabels?.release
    || snapStageLabels?.release
    || (isNonSkillProfile ? t('shell.delivery_ready') : t('shell.trial_release'))
    || t('dialogue.trial_release');
  return { verify, release };
}

export const COLLAB_STAGE_TABS = new Set(['requirements', 'graph', 'orchestration', 'tests', 'release']);

export const STAGE_ANCHOR_LABELS = Object.freeze({
  get requirements() { return t('dialogue.proposal_design'); },
  get graph() { return t('dialogue.artifact_graph'); },
  get orchestration() { return t('dialogue.develop_task'); },
  get tests() { return resolveCollabStageLabels().verify; },
  get release() { return resolveCollabStageLabels().release; },
});

export function resolveCollabAnchorTitle(anchor, activeClean) {
  const anchorUid = String(anchor?.uid || '').trim();
  const stageKey = anchorUid === 'stage:tests' ? 'verify' : (anchorUid === 'stage:release' ? 'release' : '');
  if (stageKey) return resolveCollabStageLabels()[stageKey];
  const storedTitle = String(anchor?.title || '').trim();
  if (activeClean === 'release') {
    const legacyReleaseTitles = new Set([
      t('shell.trial_release'),
      t('dialogue.trial_release'),
      t('dialogue.trial_release_ui_0316'),
      t('shell.delivery_ready'),
    ]);
    if (!storedTitle || legacyReleaseTitles.has(storedTitle) || anchorUid.startsWith('stage:')) {
      return resolveCollabStageLabels().release;
    }
  }
  if (activeClean === 'tests') {
    const legacyVerifyTitles = new Set([
      t('shell.test_verify'),
      t('shell.test_blind_test'),
      t('dialogue.test_verify'),
    ]);
    if (!storedTitle || legacyVerifyTitles.has(storedTitle) || anchorUid.startsWith('stage:')) {
      return resolveCollabStageLabels().verify;
    }
  }
  return storedTitle || String(STAGE_ANCHOR_LABELS[activeClean] || t('dialogue.stage_collab')).trim();
}

export const STAGE_QUICK_PROMPTS = Object.freeze({
  requirements: [t('dialogue.current_requirement_item_coverage'), t('dialogue.current_pending_review_doc_change')],
  graph: [t('dialogue.current_artifact_graph_path'), t('dialogue.node_version_lock_check')],
  orchestration: [t('dialogue.current_stage_develop_task_next'), t('dialogue.session_spec_task')],
  tests: [t('dialogue.current_test_not_yet_pass_reason'), t('dialogue.row_verify_coverage_item_count_scenario')],
  release: [t('dialogue.current_delivery_export_verify_item'), t('dialogue.round_change_delivery_summary')],
});

export function buildWaterfallStream(turns, rendererMap, scrollKey, activeClean, onPickQuickPrompt, cardCtx = null, quickPromptItems = null) {
  const stream = el('div', null, 'st-collab-rail-stream');
  stream.tabIndex = 0;
  stream.setAttribute('data-testid', scrollKey);
  stream.setAttribute('data-preserve-scroll', scrollKey);
  if (turns.length === 0) {
    const empty = el('div', null, 'st-collab-empty');
    empty.append(el('span', t('dialogue.collab_rail_current_stage_hint', { stage: STAGE_ANCHOR_LABELS[activeClean] || t('dialogue.collab_rail_stage_fallback') })));
    const chips = el('div', null, 'st-collab-quick-chips');
    const promptItems = Array.isArray(quickPromptItems) && quickPromptItems.length > 0
      ? quickPromptItems
      : (STAGE_QUICK_PROMPTS[activeClean] || STAGE_QUICK_PROMPTS.requirements);
    for (const q of promptItems) {
      const promptText = typeof q === 'string' ? q : String(q?.prompt || '');
      const chip = el('button', promptText, 'st-btn st-btn-xs');
      chip.type = 'button';
      if (q && typeof q === 'object' && q.autoSend === false) {
        chip.setAttribute('data-auto-send', 'false');
        chip.setAttribute('data-dispatch', 'think');
      }
      chip.addEventListener('click', () => onPickQuickPrompt(q));
      chips.append(chip);
    }
    empty.append(chips);
    stream.append(empty);
    return stream;
  }
  for (const turn of turns) {
    const card = el('div', null, `st-collab-turn is-${turn.role || 'assistant'}`);
    const head = el('div', null, 'st-collab-turn-head');
    head.append(el('strong', turn.role === 'user' ? t('dialogue.role_self_label') : t('dialogue.assistant_formatstudiohostlabel_turn_hostid_auto', { format_studio_host_label: formatStudioHostLabel(turn.hostId || 'auto') })));
    if (turn.role !== 'user') {
      head.append(createStatusBadgeNode(document, turn.isStreaming ? t('dialogue.text_ui_0158') : (turn.aborted ? t('dialogue.stop') : t('dialogue.completed')), turn.isStreaming ? 'indigo' : 'zinc'));
    }
    let displayText = String(turn.text || '');
    let inlineThought = '';
    let preparedText = displayText;
    if (turn.role !== 'user') {
      if (!turn.isStreaming && (preparedText.includes('```studio-artifact-draft') || preparedText.includes('```studio-tail'))) {
        preparedText = stripArtifactDraftFences(preparedText, {
          fenceNames: ['studio-artifact-draft', 'studio-tail'],
          collapseNewlines: true,
          trim: true,
        });
      }
      const split = splitThinkContent(preparedText, { streaming: Boolean(turn.isStreaming) });
      displayText = split.visibleText;
      inlineThought = split.thoughtText;
    }
    const thoughtDisplay = mergeThoughtDisplay({
      existingThought: turn.thought,
      inlineThought,
      placeholder: Boolean(turn.thoughtIsPlaceholder),
    });
    if (thoughtDisplay || (turn.role === 'assistant' && turn.isStreaming)) {
      const thDet = el('details', null, 'clean-thought-fold');
      thDet.setAttribute('data-preserve-key', `thought:${turn.id}`);
      if (turn.isStreaming) thDet.open = true;
      const elapsed = turn.isStreaming && turn.startedAt
        ? Math.max(0.3, (Date.now() - turn.startedAt) / 1000).toFixed(1)
        : (turn.thoughtSeconds || '0.4');
      const thSum = el('summary', turn.isStreaming
        ? t('dialogue.elapsed_elapsedsec_s', { elapsed_sec: elapsed })
        : t('dialogue.elapsedsec_s', { elapsed_sec: elapsed }));
      const thBody = el('div', thoughtDisplay || t('dialogue.in_progress_connect_engine_generate_summary'), 'st-muted-xs');
      thBody.setAttribute('data-clean-thought-body', turn.id);
      thDet.append(thSum, thBody);
      card.append(thDet);
    }
    const body = el('div', null, 'st-md-prose');
    if (turn.role === 'user') {
      card.append(head, renderUserMessageBubble(document, turn, turn.text || ''));
    } else {
      let renderer = rendererMap.get(turn.id);
      if (!renderer || renderer.container !== body) {
        renderer = new StreamingBlockRenderer(body, { doc: document, turnId: turn.id, scrollContainer: stream, uiPacks: state.v8?.uiPacks || {}, onEnablePack: id => appActions.handleInstallOrEnablePack?.(id) });
        rendererMap.set(turn.id, renderer);
      }
      renderer.update(displayText, { isFinal: !turn.isStreaming });
      card.append(head, body);
    }
    if (turn.role === 'assistant' && !turn.isStreaming && cardCtx) {
      const rawText = String(turn.text || '');
      if (!turn.artifactDraft && rawText) {
        const parsed = extractInlineArtifactDraftFromText(rawText, { snap: cardCtx.opts?.snap || cardCtx.state?.snap });
        if (parsed) turn.artifactDraft = parsed;
      }
      if (turn.artifactDraft) {
        const draftCard = renderDialogueArtifactDraftCard(document, {
          state: cardCtx.state, turn, dlg: cardCtx.dlg, curRepoId: cardCtx.curRepoId,
          writable: cardCtx.writable, apiPost: cardCtx.apiPost, onToast: cardCtx.onToast,
          opts: cardCtx.opts, rerenderDialogue: cardCtx.rerender,
        });
        if (draftCard) card.append(draftCard);
      }
      const changes = Array.isArray(turn.changes) && turn.changes.length > 0
        ? turn.changes
        : (Array.isArray(turn.fileDiffs) ? turn.fileDiffs : []);
      if (changes.length > 0 && turn.txnStatus !== 'no_changes') {
        const normTxnStatus = String(turn.txnStatus || '').toLowerCase();
        const diffEl = renderTxnDiffCard(document, {
          dlg: cardCtx.dlg, opts: { ...cardCtx.opts, onOpenTab: nextTab => appActions.switchCleanTab?.(nextTab) }, curRepoId: cardCtx.curRepoId,
          writable: cardCtx.writable, apiJson: cardCtx.apiJson, apiPost: cardCtx.apiPost,
          onToast: cardCtx.onToast, rerenderDialogue: cardCtx.rerender,
        }, turn.txnId, changes, {
          confirmed: normTxnStatus === 'confirmed',
          discarded: normTxnStatus === 'discarded' || normTxnStatus === 'rolled_back',
          txnStatus: turn.txnStatus,
          stopReason: turn.stopReason || null,
          aborted: Boolean(turn.aborted),
          versionLockRefreshWarning: turn.versionLockRefreshWarning || null,
          versionLockValidationErrors: Array.isArray(turn.versionLockValidationErrors) ? turn.versionLockValidationErrors : [],
          versionLockErrorCount: Number(turn.versionLockErrorCount) || 0,
          ...(Array.isArray(turn.restoredDerivedFiles) && turn.restoredDerivedFiles.length > 0 ? { restoredDerivedFiles: turn.restoredDerivedFiles } : {}),
        });
        if (diffEl) card.append(diffEl);
      } else if (Array.isArray(turn.restoredDerivedFiles) && turn.restoredDerivedFiles.length > 0) {
        const isAbandoned = ['discarded', 'aborted', 'rolled_back'].includes(String(turn.txnStatus || '').toLowerCase()) || Boolean(turn.aborted);
        const derivedCard = renderRestoredDerivedFilesBanner(document, {
          restoredDerivedFiles: turn.restoredDerivedFiles,
          opts: { ...cardCtx.opts, onOpenTab: nextTab => appActions.switchCleanTab?.(nextTab) },
          isAbandoned,
          asStandaloneCard: true,
        });
        if (derivedCard) card.append(derivedCard);
      }
      if (Array.isArray(turn.restoredOutOfScopeFiles) && turn.restoredOutOfScopeFiles.length > 0 && !(changes.length > 0 && turn.txnStatus !== 'no_changes')) {
        const oosCard = renderRestoredOutOfScopeFilesBanner(document, { restoredOutOfScopeFiles: turn.restoredOutOfScopeFiles, toolProfile: turn.toolProfile || '', opts: { ...cardCtx.opts, onOpenTab: nextTab => appActions.switchCleanTab?.(nextTab) }, asStandaloneCard: true });
        if (oosCard) card.append(oosCard);
      }
      const receiptLocateCard = renderReviewReceiptArchiveCard(document, {
        state: cardCtx.state,
        dlg: cardCtx.dlg,
        curRepoId: cardCtx.curRepoId,
        writable: cardCtx.writable,
        activeMeta: cardCtx.dlg.activeSessionMetaByRepo?.[cardCtx.curRepoId] || {},
        apiPost: null,
        onToast: cardCtx.onToast,
        opts: cardCtx.opts,
        rerenderDialogue: cardCtx.rerender,
        surface: 'collab-rail',
        onLocatePanelArchive: ({ sessionId = '', turnId = '' } = {}) => {
          appActions.toggleCollabRailCollapsed?.(true);
          focusStage2ArchivePanelButton(document, {
            isStage2Active: state.cleanTab === 'requirements',
            sessionId,
            turnId,
            onOpenTab: cardCtx.opts?.onOpenTab || (nextTab => appActions.switchCleanTab?.(nextTab)),
            onToast: cardCtx.onToast,
          });
        },
      }, turn);
      if (receiptLocateCard) card.append(receiptLocateCard);
      const authCard = renderPermissionInterruptedCard(document, {
        state: cardCtx.state, turn, dlg: cardCtx.dlg, curRepoId: cardCtx.curRepoId,
        writable: cardCtx.writable, apiPost: cardCtx.apiPost, onToast: cardCtx.onToast,
        activeHostId: cardCtx.activeHostId, rerender: cardCtx.rerender,
        onContinued: async (cont, { continueProfile }) => continuePermissionRailStream({
          dlg: cardCtx.dlg, curRepoId: cardCtx.curRepoId, cont, continueProfile, originTurn: turn, opts: cardCtx.opts,
          getRenderers: cardCtx.getRenderers, rerender: cardCtx.rerender,
          onSessionsRefresh: cardCtx.onSessionsRefresh,
        }),
      });
      if (authCard) card.append(authCard);
    }
    stream.append(card);
  }
  return stream;
}

export function hydrateCollabRailSessionAndTxns(dlg, curRepoId, { apiJson, hydrateSession, renderRail } = {}) {
  if (!dlg || !curRepoId || typeof apiJson !== 'function') return;
  dlg.txnsByRepo = dlg.txnsByRepo || {};
  dlg._txnsHydratingByRepo = dlg._txnsHydratingByRepo || {};
  const needSession = !dlg.sessionHydratedByRepo[curRepoId] && !dlg.sessionHydratingByRepo[curRepoId];
  const needTxns = !dlg.txnsByRepo[curRepoId] && !dlg._txnsHydratingByRepo[curRepoId];
  if (needTxns) {
    dlg._txnsHydratingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=20`, { cache: 'no-store' })
      .catch(() => null)
      .then(txnsRes => {
        dlg._txnsHydratingByRepo[curRepoId] = false;
        if (txnsRes?.ok !== false && txnsRes) {
          dlg.txnsByRepo[curRepoId] = txnsRes;
          renderRail?.();
        }
      });
  }
  if (needSession) {
    dlg.sessionHydratingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/explore/session?repo=${encodeURIComponent(curRepoId)}`, { cache: 'no-store' })
      .catch(() => null)
      .then(sess => {
        dlg.sessionHydratedByRepo[curRepoId] = true;
        dlg.sessionHydratingByRepo[curRepoId] = false;
        if (sess?.ok && sess.sessionId && !dlg.activeSessionByRepo?.[curRepoId]) {
          hydrateSession?.(curRepoId, { replaceTurns: false })?.then(() => renderRail?.());
        }
      });
  }
}

export function syncCollabRedactionModalOverlay(dlg, curRepoId, activeBucket, {
  onConfirmSend,
  onCancel,
  onToast,
  rerender,
} = {}) {
  if (typeof document === 'undefined' || !document.body) return;
  const existingHost = document.getElementById('cleanCollabRedactionModalHost');
  const modalState = dlg?.redactionModal || null;
  const matchesBucket = Boolean(
    modalState
    && (modalState.boundRepoId ?? null) === (curRepoId ?? null)
    && normalizeSessionSlotId(modalState.boundSessionId) === activeBucket.sessionId,
  );
  if (!matchesBucket) {
    existingHost?.remove?.();
    return;
  }
  const modalEl = renderSharedRedactionModalWithBinding(document, {
    dlg,
    curRepoId,
    onToast,
    rerender,
    onConfirmSend,
    onCancel,
  });
  if (!modalEl) {
    existingHost?.remove?.();
    return;
  }
  const hostEl = existingHost || el('div', null, 'st-collab-redaction-modal-host');
  hostEl.id = 'cleanCollabRedactionModalHost';
  hostEl.replaceChildren(modalEl);
  if (!existingHost) document.body.append(hostEl);
}
