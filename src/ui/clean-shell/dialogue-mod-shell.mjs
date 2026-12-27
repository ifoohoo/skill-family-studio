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
// 模块 1 构想与对话工作区主装配与状态编排

import { t } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  areModuleExitAssertionsAllPassed,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
} from './shared-dom.mjs';
import {
  CLARIFY_DIM_META,
  ensureCleanShellState,
  formatStudioHostLabel,
  normalizeClarifyDimKey,
  normalizeTreeEntries,
  pickDefaultPreviewPath,
  readClarifyDimensionEntry,
  readDialogueTreePref,
  resolveEnvData,
} from './state-and-tree.mjs';
import {
  renderInlinePreviewDrawer,
  renderPreEntryReadinessCard,
} from './dialogue-readiness-preview.mjs';
import {
  createDialoguePreviewLoaders,
  createStreamTickerController,
  hydrateDialogueRepoData,
  scrollDialogueStreamToBottom,
} from './dialogue-mod-runtime.mjs';
import {
  buildDialogueTreePane,
  renderMentionsListInPlace,
} from './dialogue-mod-tree-and-mentions.mjs';
import { renderDialogueSessionTopbar } from './dialogue-mod-session-topbar.mjs';
import {
  createWorkbenchToolController,
  renderDialogueExclusiveToolDrawer,
  renderDialogueToolPills,
} from './dialogue-mod-tool-drawers.mjs';
import { renderDialogueStreamSection } from './dialogue-mod-stream.mjs';
import {
  renderColdReviewLauncherPanel,
  renderCrossRepoInboxFold,
} from './dialogue-review-and-compact.mjs';
import { renderDialogueComposerAndClarify, resolveClarifyDisplayState } from './dialogue-mod-composer.mjs';
import { createDialogueSseWatchdog } from '../tri-shell-state.mjs';

export function renderDialogueModuleHost(host, opts = {}, { rerenderDialogue }) {
  const {
    doc = document,
    state,
    repoId,
    repo,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onCopyText,
    onRefreshRepo,
    onOpenExecutionDrawer,
    onEnableUiPack,
  } = opts;
  const { mk, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const dlg = cleanState.dialogue;
  const curRepoId = repoId || state.repoId || 'default';
  const curRepoName = repo?.displayName || repo?.name || snap?.repoName || t('dialogue.current_project_ui_1080');
  const liveRef = { updaters: null };

  const hasValidRepo = hasValidSelectedRepo(state, { repoId, repo, snap });
  if (!hasValidRepo) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'dialogue',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }

  hydrateDialogueRepoData({
    doc,
    host,
    state,
    dlg,
    opts,
    curRepoId,
    apiJson,
    liveRef,
    rerenderDialogue,
  });

  const { loadSheetPage, loadFilePreview } = createDialoguePreviewLoaders({
    doc,
    host,
    state,
    dlg,
    snap,
    curRepoId,
    apiJson,
    apiPost,
    liveRef,
    rerenderDialogue,
  });

  const getTreeEntries = () => normalizeTreeEntries(dlg.treeByRepo[curRepoId], snap);
  const treeEntries = getTreeEntries();
  const isUnconfiguredRepo = snap?.configStatus === 'unconfigured';
  if (isUnconfiguredRepo && !dlg.selectedPathByRepo[curRepoId] && !dlg.previewDismissedByRepo[curRepoId] && treeEntries.length > 0) {
    const defPath = pickDefaultPreviewPath(treeEntries);
    dlg.selectedPathByRepo[curRepoId] = defPath;
    dlg.selectedFile = defPath;
    dlg.previewAutoSelectedByRepo[curRepoId] = true;
  }
  const activePreviewPath = dlg.selectedPathByRepo[curRepoId] || '';

  if (activePreviewPath && !dlg.previewCollapsed) {
    loadFilePreview(activePreviewPath, { rerender: true });
  }

  const { computeSelectedSpecs, loadWorkbenchToolData } = createWorkbenchToolController({
    state,
    dlg,
    repo,
    curRepoId,
    curRepoName,
    apiJson,
    apiPost,
    rerenderDialogue,
  });
  if (dlg.activeToolDrawer === 'profiles' && (!state.wbProfilesData || !state.wbProfileComposed)) {
    void loadWorkbenchToolData('profiles');
  } else if (dlg.activeToolDrawer === 'remediation' && !state.wbRemediation) {
    void loadWorkbenchToolData('remediation');
  }

  const refs = {
    composerTa: null,
    mentionsPopover: null,
    toggleTreeBtn: null,
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const isUnconfigured = snap?.configStatus === 'unconfigured';
    const activeClarify = resolveClarifyDisplayState(dlg, curRepoId);
    const clarifyDraft = activeClarify.clarifyState?.clarify
      ?? activeClarify.clarifyDraft
      ?? null;
    const clarifyDims = clarifyDraft?.dimensions || {};
    const lpDlgNodes = opts.lifecycleProgress?.subpathTreesByModule?.dialogue?.nodes
      || state?.snap?.lifecycleProgress?.subpathTreesByModule?.dialogue?.nodes
      || state?.lifecycleProgress?.subpathTreesByModule?.dialogue?.nodes
      || [];
    const lpDimMap = new Map();
    if (Array.isArray(lpDlgNodes)) {
      for (const n of lpDlgNodes) {
        const normKey = normalizeClarifyDimKey(n?.id);
        if (n && normKey) {
          lpDimMap.set(normKey, n);
          lpDimMap.set(String(n.id), n);
        }
      }
    }
    const confirmedDims = lpDimMap.size > 0
      ? CLARIFY_DIM_META.filter(m => {
          const ln = lpDimMap.get(m.id) || lpDimMap.get(m.legacyId);
          return ln?.status === 'completed' || Boolean(ln?.confirmed);
        }).length
      : CLARIFY_DIM_META.filter(m => {
          const d = readClarifyDimensionEntry(clarifyDims, m);
          return d?.status === 'completed' || Boolean(d?.confirmed);
        }).length;

    const pageRoot = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    pageRoot.setAttribute('data-testid', 'clean-panel-dialogue');

    const vwNow = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 0;
    const isToolExclusive = Boolean(dlg.activeToolDrawer);
    const savedTreePref = readDialogueTreePref(dlg);
    const autoExpandConfiguredTree = false;
    const initialTreeCollapsed = isToolExclusive
      ? true
      : (savedTreePref === 'collapsed'
        ? true
        : (savedTreePref === 'open'
            ? false
            : (vwNow > 0 && vwNow < 1024 ? true : !(isUnconfigured || autoExpandConfiguredTree))));

    const reviewItemsHuman = Array.isArray(snap?.reviewItems)
      ? snap.reviewItems.filter(it => it && !it.isMachineContract && it.reviewScope !== 'reference' && it.reviewScope !== 'baseline' && !it.isTestSpec)
      : [];
    const totalHumanReviewDocs = reviewItemsHuman.length;
    const repoDecPrefix = curRepoId ? `repo:${curRepoId}:` : '';
    const decidedReviewDocs = reviewItemsHuman.filter(it => {
      const targetKey = it.target || it.uid || '';
      const qk = targetKey.startsWith('repo:') ? targetKey : `${repoDecPrefix}${targetKey}`;
      const stDec = state?.decisions?.[qk]?.status || state?.decisions?.[targetKey]?.status || 'pending';
      return stDec === 'approved' || stDec === 'deferred';
    }).length;
    const pendingReviewDocs = Math.max(0, totalHumanReviewDocs - decidedReviewDocs);

    const envForUnconf = resolveEnvData(opts, state, dlg);
    const hasOneClickInstallPrimary = Boolean(
      writable
      && !opts.isReadOnlyConsumer
      && envForUnconf?.preEntryReadiness
      && envForUnconf.preEntryReadiness.hasAvailableCli === false,
    );
    const copyBannerVisible = Boolean(
      doc?.getElementById?.('workspaceCopyBanner')
      && !doc.getElementById('workspaceCopyBanner').hidden,
    );
    let unconfPreferCodeBackfill = false;
    if (isUnconfigured) {
      const stackSig = snap?.profileContext?.stackSignals || null;
      const hasCodeForBackfill = Boolean(stackSig?.hasPython || stackSig?.hasJsTs || stackSig?.hasJavaOrGlaf4 || stackSig?.hasWebUi);
      const hasSopDocs = treeEntries.some(e => e?.category === 'docs' && !/^readme\.md$|^agents\.md$|^claude\.md$/i.test(String(e.name || '')));
      const preferCodeBackfill = hasCodeForBackfill && !hasSopDocs;
      unconfPreferCodeBackfill = preferCodeBackfill;
      const initActionObj = {
        label: preferCodeBackfill ? t('dialogue.code') : t('dialogue.doc_requirement'),
        testId: 'page-primary-init-trace-btn',
        accentClass: writable ? 'st-btn-install-cta' : '',
        disabled: !writable,
        ...(!writable ? { title: t('dialogue.current_change_count_readonly_none_write_project_draft') } : {}),
        onClick: () => {
          if (!writable) return;
          opts.onUserBusinessAction?.();
          dlg.activeToolDrawer = preferCodeBackfill ? 'code-backfill' : 'sop-reverse';
          dlg.previewCollapsed = true;
          if (preferCodeBackfill) void loadWorkbenchToolData('code-backfill');
          rerenderDialogue();
        },
      };
      if (!isToolExclusive) {
        pageRoot.append(renderCanonicalPageSummaryStrip(doc, {
          hostEl: host,
          pageId: 'dialogue',
          statusTone: 'amber',
          exitAssertionsPassed: false,
          conclusionText: !writable
            ? t('dialogue.current_change_count_readonly_current_local_dir_file_dialogue_write_draft')
            : (preferCodeBackfill
              ? (copyBannerVisible
                ? t('dialogue.code_dir_code_module_coverage_initialize_project_profile')
                : t('dialogue.code_dir_keep_readonly_code_module_coverage_initialize_project_profile'))
              : (copyBannerVisible
                ? t('dialogue.doc_requirement_trial_readonly')
                : t('dialogue.current_local_business_dir_original_file_keep_readonly_no_change_doc_requirement_trial_readonly'))),
          metaBadges: [],
          ...(hasOneClickInstallPrimary ? { secondaryActions: [initActionObj], primaryAction: null } : { primaryAction: initActionObj }),
        }));
      } else {
        renderCanonicalPageSummaryStrip(doc, {
          hostEl: host,
          pageId: 'dialogue',
          statusTone: 'indigo',
          exitAssertionsPassed: false,
          conclusionText: '',
          primaryAction: null,
        });
      }
    } else {
      const allFourConfirmed = confirmedDims >= 4;
      const dlgExitPassed = !isUnconfigured
        && allFourConfirmed
        && areModuleExitAssertionsAllPassed(state, snap, opts, 'dialogue', true);
      const citeHint = initialTreeCollapsed ? t('dialogue.project_file_select_doc') : t('dialogue.left_file');
      const nextStagePrimary = allFourConfirmed
        ? (pendingReviewDocs > 0
          ? {
              label: t('dialogue.start_doc_count_review_decidedreviewdocs_totalhumanreviewdocs', { decided_review_docs: decidedReviewDocs, total_human_review_docs: totalHumanReviewDocs }),
              testId: 'page-primary-go-requirements-btn',
              onClick: () => {
                ensureCleanShellState(state).requirements.subView = 'review';
                opts.onOpenTab?.('requirements');
              },
            }
          : {
              label: t('dialogue.go_proposal_design'),
              testId: 'page-primary-go-requirements-btn',
              onClick: () => {
                ensureCleanShellState(state).requirements.subView = 'ledger';
                opts.onOpenTab?.('requirements');
              },
            })
        : {
            label: t('dialogue.item_count_ui_1871'),
            testId: 'page-primary-focus-clarify-btn',
            onClick: () => {
              dlg.focusedClarifyDimId = CLARIFY_DIM_META.find(m => {
                const ln = lpDimMap.get(m.id) || lpDimMap.get(m.legacyId);
                const d = readClarifyDimensionEntry(clarifyDims, m);
                const done = ln
                  ? (ln.status === 'completed' || Boolean(ln.confirmed))
                  : (d?.status === 'completed' || Boolean(d?.confirmed));
                return !done;
              })?.id || 'C1';
              rerenderDialogue();
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => {
                  const healthBar = host.querySelector?.('[data-testid="clean-clarify-health-bar"]');
                  healthBar?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                  const focusEl = healthBar?.querySelector?.(`[data-clarify-dim="${dlg.focusedClarifyDimId}"] button`)
                    || host.querySelector?.('[data-testid="clean-acp-composer-input"]');
                  focusEl?.focus?.({ preventScroll: true });
                });
              }
            },
          };
      const matureConclusionText = allFourConfirmed
        ? (pendingReviewDocs > 0
          ? (writable
            ? t('dialogue.baseline_confirmed_4_count_pendingreviewdocs_doc_count_proposal_doc_doc_count_review_go_review', { pending_review_docs: pendingReviewDocs })
            : t('dialogue.baseline_total_totalhumanreviewdocs_doc_count_proposal_doc_current_readonly_doc_count_record_local_rework', { total_human_review_docs: totalHumanReviewDocs }))
          : (writable
            ? t('dialogue.baseline_confirmed_4_count_continue_require_stage')
            : t('dialogue.baseline_confirmed_4_count_current_readonly_stage_proposal_check_item')))
        : (writable
          ? t('dialogue.in_progress_curreponame_acceptance_confirmed_confirmeddims_4_count_input_citehint', { cur_repo_name: curRepoName, confirmed_dims: confirmedDims, cite_hint: citeHint })
          : t('dialogue.current_readonly_confirmed_confirmeddims_4_count_project_file_proposal_doc_record_local', { confirmed_dims: confirmedDims }));
      if (!isToolExclusive) {
        pageRoot.append(renderCanonicalPageSummaryStrip(doc, {
          hostEl: host,
          pageId: 'dialogue',
          statusTone: allFourConfirmed ? 'emerald' : 'indigo',
          exitAssertionsPassed: dlgExitPassed,
          conclusionText: matureConclusionText,
          primaryAction: nextStagePrimary,
        }));
      } else {
        renderCanonicalPageSummaryStrip(doc, {
          hostEl: host,
          pageId: 'dialogue',
          statusTone: 'indigo',
          exitAssertionsPassed: false,
          conclusionText: '',
          primaryAction: null,
        });
      }
    }

    const shell = mk(
      'div',
      null,
      `st-clean-dialogue-grid clean-dialogue-split is-preview-collapsed st-page-primary-canvas${initialTreeCollapsed ? ' is-tree-collapsed' : ''}${isToolExclusive ? ' is-tool-exclusive' : ''}`,
    );
    shell.style.gridTemplateColumns = initialTreeCollapsed ? 'minmax(0, 1fr)' : 'minmax(240px, 276px) minmax(0, 1fr)';

    const { treePane, paintTreeList, applyTreeCollapsedState, getTreeCollapsedNow } = buildDialogueTreePane(doc, {
      dlg,
      curRepoId,
      isUnconfigured,
      initialCollapsed: initialTreeCollapsed,
      shell,
      getTreeEntries,
      refs,
      rerenderDialogue,
    });

    const centerPane = mk('section', null, 'st-card st-clean-center-pane');
    centerPane.setAttribute('data-testid', 'dialogue-center-pane');

    const hasSpreadsheetFiles = getTreeEntries().some(f => /\.(xlsx|xls|csv|tsv)$/i.test(String(f?.relPath || f?.path || f?.name || '')));
    const toolPills = renderDialogueToolPills(doc, {
      dlg,
      opts,
      isUnconfigured,
      isToolExclusive,
      hasSpreadsheetFiles,
      loadWorkbenchToolData,
      rerenderDialogue,
    });

    const preEntryCardEl = renderPreEntryReadinessCard(doc, {
      state,
      dlg,
      opts,
      apiPost,
      onToast,
      onRerender: rerenderDialogue,
    });
    if (!preEntryCardEl.hidden && !isToolExclusive) {
      centerPane.append(preEntryCardEl);
    }

    const isReadinessBannerExpandedNow = Boolean(!preEntryCardEl.hidden && !preEntryCardEl.classList?.contains?.('is-compact'));
    const existingDialogueTurns = Array.isArray(dlg.turnsByRepo?.[curRepoId]) ? dlg.turnsByRepo[curRepoId] : [];
    const autoCollapseUnconfOnChat = Boolean(isUnconfigured && existingDialogueTurns.length > 0 && !dlg.activeToolDrawer && !dlg.unconfGuideUserExpanded);
    const showToolsInline = (isUnconfigured && !autoCollapseUnconfOnChat) && !isToolExclusive;
    if (showToolsInline) {
      const guideBar = mk(
        'div',
        null,
        'st-notice-banner is-info clean-unconf-guide is-slim-unconf',
      );
      guideBar.setAttribute('data-testid', 'dialogue-unconfigured-guide-card');
      guideBar.append(
        mk('strong', t('dialogue.tool_ui_1878'), 'st-slim-unconf-label'),
        toolPills,
      );
      centerPane.append(guideBar);
    }

    if (dlg.activeToolDrawer) {
      centerPane.append(renderDialogueExclusiveToolDrawer(doc, {
        state,
        dlg,
        cleanState,
        curRepoId,
        curRepoName,
        repo,
        snap,
        writable,
        treeEntries,
        toolPills,
        computeSelectedSpecs,
        loadWorkbenchToolData,
        apiJson,
        apiPost,
        onToast,
        onCopyText,
        onRefreshRepo,
        onOpenTab: opts.onOpenTab,
        onOpenExecutionDrawer,
        rerenderDialogue,
      }));
      shell.append(treePane, centerPane);
      pageRoot.append(shell);
      host.append(pageRoot);
      return;
    }

    if (preEntryCardEl.hidden) {
      centerPane.append(preEntryCardEl);
    }

    const buildPreviewDrawerEl = () => {
      const ap = dlg.selectedPathByRepo[curRepoId] || '';
      const matchedEntry = ap
        ? getTreeEntries().find(f => f && (f.relPath === ap || f.path === ap))
        : null;
      const isReadinessBannerExpanded = Boolean(!preEntryCardEl.hidden && !preEntryCardEl.classList?.contains?.('is-compact'));
      return renderInlinePreviewDrawer(doc, {
        state,
        dlg,
        curRepoId,
        activePreviewPath: ap,
        activePreviewTitle: matchedEntry?.title || '',
        suppressAutoPreview: isReadinessBannerExpanded,
        apiPost,
        onEnableUiPack,
        onToast,
        loadFilePreview,
        loadSheetPage,
        getComposerEl: () => refs.composerTa,
        onRerender: rerenderDialogue,
      });
    };
    let previewDrawerRef = buildPreviewDrawerEl();
    centerPane.append(previewDrawerRef);

    liveRef.updaters = {
      isMounted: () => Boolean(shell.isConnected || host?.contains?.(shell)),
      repaintPreview: () => {
        if (!previewDrawerRef?.isConnected && !centerPane.contains?.(previewDrawerRef)) return;
        const nextDrawer = buildPreviewDrawerEl();
        if (typeof previewDrawerRef.replaceWith === 'function') {
          previewDrawerRef.replaceWith(nextDrawer);
        } else if (previewDrawerRef.parentNode?.replaceChild) {
          previewDrawerRef.parentNode.replaceChild(nextDrawer, previewDrawerRef);
        }
        previewDrawerRef = nextDrawer;
      },
      repaintTree: () => {
        const entriesNow = getTreeEntries();
        if (snap?.configStatus === 'unconfigured' && !dlg.selectedPathByRepo[curRepoId] && !dlg.previewDismissedByRepo[curRepoId] && entriesNow.length > 0) {
          const defPath = pickDefaultPreviewPath(entriesNow);
          dlg.selectedPathByRepo[curRepoId] = defPath;
          dlg.selectedFile = defPath;
          dlg.previewAutoSelectedByRepo[curRepoId] = true;
          if (!dlg.previewCollapsed) {
            loadFilePreview(defPath, { rerender: true });
          }
        }
        paintTreeList();
        liveRef.updaters.repaintPreview();
        if (dlg.mentionsOpen) renderMentionsListInPlace(doc, { dlg, refs, getTreeEntries });
      },
    };

    const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || {};
    const envDataNow = resolveEnvData(opts, state, dlg);
    const activeHostId = activeMeta.hostId
      || envDataNow?.effectiveHostId
      || envDataNow?.preferredHostId
      || 'auto';
    const activeHostLabel = formatStudioHostLabel(activeHostId);
    const anchorTitleLabel = activeMeta.anchor?.title
      || activeMeta.title
      || curRepoName;
    const turns = Array.isArray(dlg.turnsByRepo[curRepoId]) ? dlg.turnsByRepo[curRepoId] : [];

    const { chatHead, historyPanel, forkConfirmPanel } = renderDialogueSessionTopbar(doc, {
      state,
      dlg,
      opts,
      curRepoId,
      curRepoName,
      writable,
      activeMeta,
      activeHostId,
      activeHostLabel,
      anchorTitleLabel,
      turns,
      isUnconfigured,
      autoCollapseUnconfOnChat,
      activePreviewPath,
      getTreeEntries,
      getTreeCollapsedNow,
      applyTreeCollapsedState,
      refs,
      apiJson,
      apiPost,
      onToast,
      rerenderDialogue,
    });
    centerPane.append(chatHead);
    if (forkConfirmPanel) centerPane.append(forkConfirmPanel);
    if (historyPanel) centerPane.append(historyPanel);

    const { clearStreamTicker, startStreamTicker } = createStreamTickerController(host, dlg);
    const pendingTxnItems = Array.isArray(dlg.txnsByRepo?.[curRepoId]?.pendingConfirmItems)
      ? dlg.txnsByRepo[curRepoId].pendingConfirmItems
      : [];

    const streamEl = renderDialogueStreamSection(doc, {
      host,
      state,
      dlg,
      opts,
      snap,
      curRepoId,
      curRepoName,
      writable,
      activeHostId,
      turns,
      treeEntries,
      isUnconfigured,
      preferCodeBackfill: unconfPreferCodeBackfill,
      copyBannerVisible,
      isReadinessBannerExpandedNow,
      pendingTxnItems,
      clearStreamTicker,
      startStreamTicker,
      apiJson,
      apiPost,
      onToast,
      onEnableUiPack,
      onOpenExecutionDrawer: opts.onOpenExecutionDrawer,
      rerenderDialogue,
    });
    centerPane.append(streamEl);

    const { triggerSend, nodes: composerAndClarifyNodes } = renderDialogueComposerAndClarify(doc, {
      host,
      state,
      dlg,
      opts,
      curRepoId,
      curRepoName,
      writable,
      activeMeta,
      activeHostId,
      treeEntries,
      getTreeEntries,
      refs,
      streamEl,
      lpDimMap,
      confirmedDims,
      clearStreamTicker,
      startStreamTicker,
      apiJson,
      apiPost,
      onToast,
      rerenderDialogue,
    });
    centerPane.append(...composerAndClarifyNodes);

    shell.append(treePane, centerPane);
    pageRoot.append(shell);

    const toolsFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    toolsFold.setAttribute('data-testid', 'dialogue-tools-fold');
    toolsFold.setAttribute('data-preserve-key', 'dialogue-tools-fold');
    toolsFold.append(mk('summary', hasSpreadsheetFiles ? t('dialogue.import_sheet_redact_tool') : t('dialogue.import_tool')));
    const foldBody = mk('div', null, 'st-page-diagnostics-body');
    if (!showToolsInline) {
      foldBody.append(toolPills);
    }
    const coldReviewPanel = renderColdReviewLauncherPanel(doc, {
      state,
      dlg,
      opts,
      curRepoId,
      writable,
      treeEntries,
      apiPost,
      onToast,
      rerenderDialogue,
    });
    if (coldReviewPanel) foldBody.append(coldReviewPanel);
    const inboxFold = renderCrossRepoInboxFold(doc, {
      state,
      dlg,
      curRepoId,
      writable,
      apiJson,
      apiPost,
      onToast,
      getComposerEl: () => refs.composerTa,
      opts,
    });
    if (inboxFold) foldBody.append(inboxFold);
    foldBody.append(mk(
      'div',
      t('dialogue.current_dir_scan_file_treeentries_length_session_draft_independent_dir_isolate_save', { length: treeEntries.length }),
      'st-muted-xs st-tabular',
    ));
    toolsFold.append(foldBody);
    pageRoot.append(toolsFold);

    host.append(pageRoot);
    if (dlg._forceScrollBottomOnce || dlg.streamingActive) {
      dlg._forceScrollBottomOnce = false;
      scrollDialogueStreamToBottom(host, streamEl, dlg, true);
    }

    const prevWatchdog = dlg._sseWatchdog;
    if (dlg.streamingActive && typeof apiJson === 'function') {
      if (!prevWatchdog || prevWatchdog.repoId !== curRepoId) {
        try { prevWatchdog?.stop?.(); } catch {}
        const nextWatchdog = createDialogueSseWatchdog({
          dlg,
          repoId: curRepoId,
          sessionId: String(dlg.activeSessionId || dlg.activeSessionByRepo?.[curRepoId] || '').trim(),
          apiJson,
          rerenderDialogue,
          onSessionsChanged: opts.onSessionsChanged,
        });
        if (!Number(dlg.lastStreamActivityAt)) nextWatchdog.markActivity();
        nextWatchdog.start();
        dlg._sseWatchdog = nextWatchdog;
      } else {
        prevWatchdog.start?.();
      }
    } else if (prevWatchdog) {
      try { prevWatchdog.stop?.(); } catch {}
      dlg._sseWatchdog = null;
    }

    if (dlg.pendingBackfillDispatch && !dlg.streamingActive) {
      const bfPending = dlg.pendingBackfillDispatch;
      dlg.pendingBackfillDispatch = null;
      if (bfPending.prompt) {
        queueMicrotask(() => {
          void triggerSend(bfPending.prompt, {
            dispatchTier: 'think',
            toolProfile: 'readonly',
            backfillModuleIds: bfPending.moduleIds || [],
            suppressFallbackDraft: true,
            title: bfPending.title || t('dialogue.code_readonly'),
          });
        });
      }
    }

    if (dlg.pendingAnchorDispatch && dlg.pendingAnchorDispatch.repoId === curRepoId) {
      const pending = dlg.pendingAnchorDispatch;
      dlg.pendingAnchorDispatch = null;
      if (pending.isolatedToken && !pending.autoSend) {
        dlg.pendingIsolatedTokenByRepo = dlg.pendingIsolatedTokenByRepo || {};
        dlg.pendingIsolatedTokenByRepo[curRepoId] = pending.isolatedToken;
      }
      if (pending.autoSend && pending.prompt && !dlg.streamingActive) {
        queueMicrotask(() => {
          void triggerSend(pending.prompt, {
            dispatchTier: pending.isolatedToken ? 'think' : (pending.dispatchTier || 'think'),
            ...(pending.isolatedToken ? { toolProfile: 'readonly', isolatedToken: pending.isolatedToken } : (pending.toolProfile ? { toolProfile: pending.toolProfile } : {})),
            role: pending.isolatedToken ? 'review' : pending.role,
            anchor: pending.isolatedToken ? null : pending.anchor,
            title: pending.title,
            reviewTargets: pending.isolatedToken ? [] : pending.reviewTargets,
          });
        });
      }
    }
  }, { doc });
  opts.onAfterModuleRender?.();
}
