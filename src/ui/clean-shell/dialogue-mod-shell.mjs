// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 模块 1 构想与对话工作区主装配与状态编排

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  areModuleExitAssertionsAllPassed,
  createDom,
  renderCanonicalPageSummaryStrip,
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
import { renderDialogueComposerAndClarify } from './dialogue-mod-composer.mjs';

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
  const curRepoName = repo?.displayName || repo?.name || snap?.repoName || '当前项目';
  const liveRef = { updaters: null };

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
    const clarifyDraft = dlg.clarifyStateByRepo?.[curRepoId]?.clarify
      ?? dlg.clarifyDraftByRepo[curRepoId]
      ?? dlg.clarifyTreeDraft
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

    const hasNoMountedRepos = Array.isArray(state?.repos) && state.repos.length === 0 && !snap?.repoId;
    if (hasNoMountedRepos) {
      renderCanonicalPageSummaryStrip(doc, {
        pageId: 'dialogue',
        statusTone: 'zinc',
        exitAssertionsPassed: false,
        conclusionText: '',
        primaryAction: null,
      });
      const emptyWsCard = mk('section', null, 'st-card st-wb-panel-card');
      emptyWsCard.setAttribute('data-testid', 'clean-empty-workspace-card');
      emptyWsCard.append(
        mk('h2', '当前未打开任何项目目录', 'st-wb-h3'),
        mk('p', '工作台已恢复为空闲状态，原始磁盘文件保持零改动。你可以从模板新建项目，或以只读隔离方式打开本地已有文件夹。', 'st-muted-xs'),
      );
      if (writable) {
        const emptyCtaRow = mk('div', null, 'st-graph-controls');
        emptyCtaRow.append(
          testBtn('＋ 新建项目', 'empty-workspace-new-project-btn', 'st-btn st-btn-install-cta', () => {
            doc?.getElementById?.('newAssistantBtn')?.click?.();
          }),
          testBtn('导入既有目录', 'empty-workspace-import-dir-btn', 'st-btn', () => {
            doc?.getElementById?.('sidebarImportDirBtn')?.click?.();
          }),
        );
        emptyWsCard.append(emptyCtaRow);
      }
      pageRoot.append(emptyWsCard);
      host.append(pageRoot);
      return;
    }

    const vwNow = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 0;
    const hostRectW = Number(host?.getBoundingClientRect?.()?.width) || 0;
    const hostW = hostRectW > 0
      ? hostRectW
      : (vwNow > 0 ? vwNow - 308 : 1200);
    const isToolExclusive = Boolean(dlg.activeToolDrawer);
    const savedTreePref = readDialogueTreePref(dlg);
    const initialTreeCollapsed = isToolExclusive
      ? true
      : (savedTreePref === 'collapsed'
        ? true
        : (savedTreePref === 'open'
            ? false
            : (vwNow > 0 && vwNow < 1024 ? true : !(isUnconfigured || hostW >= 1200 || vwNow >= 1680))));

    const reviewItemsHuman = Array.isArray(snap?.reviewItems)
      ? snap.reviewItems.filter(it => it && !it.isMachineContract)
      : [];
    const totalHumanReviewDocs = reviewItemsHuman.length;
    const repoDecPrefix = curRepoId ? `repo:${curRepoId}:` : '';
    const decidedReviewDocs = reviewItemsHuman.filter(it => {
      const targetKey = it.target || it.uid || '';
      const qk = targetKey.startsWith('repo:') ? targetKey : `${repoDecPrefix}${targetKey}`;
      const stDec = state?.decisions?.[qk]?.status || state?.decisions?.[targetKey]?.status || 'pending';
      return stDec === 'approved' || stDec === 'changes_requested' || stDec === 'deferred';
    }).length;
    const pendingReviewDocs = Math.max(0, totalHumanReviewDocs - decidedReviewDocs);

    const envForUnconf = resolveEnvData(opts, state, dlg);
    const hasOneClickInstallPrimary = Boolean(
      !opts.isReadOnlyConsumer
      && envForUnconf?.preEntryReadiness
      && envForUnconf.preEntryReadiness.hasAvailableCli === false,
    );
    const copyBannerVisible = Boolean(
      doc?.getElementById?.('workspaceCopyBanner')
      && !doc.getElementById('workspaceCopyBanner').hidden,
    );
    if (isUnconfigured) {
      const stackSig = snap?.profileContext?.stackSignals || null;
      const hasCodeForBackfill = Boolean(stackSig?.hasPython || stackSig?.hasJsTs || stackSig?.hasJavaOrGlaf4 || stackSig?.hasWebUi);
      const hasSopDocs = treeEntries.some(e => e?.category === 'docs' && !/^readme\.md$|^agents\.md$|^claude\.md$/i.test(String(e.name || '')));
      const preferCodeBackfill = hasCodeForBackfill && !hasSopDocs;
      const initActionObj = {
        label: preferCodeBackfill ? '从存量代码反推补全' : '从文档提取需求',
        testId: 'page-primary-init-trace-btn',
        accentClass: writable ? 'st-btn-install-cta' : '',
        disabled: !writable,
        ...(!writable ? { title: '当前处于只读浏览模式（--readonly），无法写入项目草稿' } : {}),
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
          pageId: 'dialogue',
          statusTone: 'amber',
          exitAssertionsPassed: false,
          conclusionText: !writable
            ? '当前处于只读浏览模式，可查看当前本地目录文件与结构，暂不可发起对话或写入草稿。'
            : (preferCodeBackfill
              ? '已识别为存量业务代码目录（原目录保持只读）：可先点「从存量代码反推补全」查看模块覆盖，或初始化项目画像建链。'
              : (copyBannerVisible
                ? '原始文件夹保持只读零改动；可直接描述业务目标，或点右上角「从文档提取需求」试跑只读预演。'
                : '当前为本地业务目录（原文件保持只读零改动），可直接描述业务目标，或点右上角「从文档提取需求」试跑只读预演。')),
          metaBadges: [],
          ...(hasOneClickInstallPrimary ? { secondaryActions: [initActionObj], primaryAction: null } : { primaryAction: initActionObj }),
        }));
      } else {
        renderCanonicalPageSummaryStrip(doc, {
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
      const citeHint = initialTreeCollapsed ? '点击「项目文件」选择文档 @引用' : '点击左侧文件 @引用';
      const nextStagePrimary = allFourConfirmed
        ? (pendingReviewDocs > 0
          ? {
              label: `开始逐篇审阅 (${decidedReviewDocs}/${totalHumanReviewDocs}) ›`,
              testId: 'page-primary-go-requirements-btn',
              onClick: () => {
                ensureCleanShellState(state).requirements.subView = 'review';
                opts.onOpenTab?.('requirements');
              },
            }
          : {
              label: '前往 ② 方案设计 ›',
              testId: 'page-primary-go-requirements-btn',
              onClick: () => {
                ensureCleanShellState(state).requirements.subView = 'ledger';
                opts.onOpenTab?.('requirements');
              },
            })
        : {
            label: '定位四维体检条',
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
            ? `前期基线已齐备（已确认 4/4 个维度），尚有 ${pendingReviewDocs} 篇方案文档待逐篇审阅，可直接前往审阅或继续补充说明。`
            : `前期基线已齐备（共 ${totalHumanReviewDocs} 篇核心方案文档），当前为只读浏览模式，可逐篇查阅并记录本地返工清单。`)
          : (writable
            ? `前期基线已齐备（已确认 4/4 个维度），可继续补充业务要求或推进后续阶段。`
            : `前期基线已齐备（已确认 4/4 个维度），当前为只读浏览模式，可查阅各阶段方案与检查项。`))
        : (writable
          ? `正在梳理「${curRepoName}」的目标与验收边界（已确认 ${confirmedDims}/4 个维度），可在下方直接输入诉求或${citeHint}。`
          : `当前为只读浏览模式（已确认 ${confirmedDims}/4 个维度），可查阅项目文件与方案文档并记录本地返工清单。`);
      if (!isToolExclusive) {
        pageRoot.append(renderCanonicalPageSummaryStrip(doc, {
          pageId: 'dialogue',
          statusTone: allFourConfirmed ? 'emerald' : 'indigo',
          exitAssertionsPassed: dlgExitPassed,
          conclusionText: matureConclusionText,
          primaryAction: nextStagePrimary,
        }));
      } else {
        renderCanonicalPageSummaryStrip(doc, {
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
        mk('strong', '快捷工具：', 'st-slim-unconf-label'),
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

    const { chatHead, historyPanel } = renderDialogueSessionTopbar(doc, {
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
      isReadinessBannerExpandedNow,
      pendingTxnItems,
      clearStreamTicker,
      startStreamTicker,
      apiJson,
      apiPost,
      onToast,
      onEnableUiPack,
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
    toolsFold.append(mk('summary', hasSpreadsheetFiles ? '辅助导入、表格脱敏与存量体检工具' : '辅助导入与存量体检工具'));
    const foldBody = mk('div', null, 'st-page-diagnostics-body');
    if (!showToolsInline) {
      foldBody.append(toolPills);
    }
    foldBody.append(mk(
      'div',
      `当前目录扫描文件 ${treeEntries.length} 份 | 会话草稿按工作区独立目录隔离保存`,
      'st-muted-xs st-tabular',
    ));
    toolsFold.append(foldBody);
    pageRoot.append(toolsFold);

    host.append(pageRoot);
    if (dlg._forceScrollBottomOnce || dlg.streamingActive) {
      dlg._forceScrollBottomOnce = false;
      scrollDialogueStreamToBottom(host, streamEl, dlg, true);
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
            title: bfPending.title || '存量代码只读反推补全',
          });
        });
      }
    }

    if (dlg.pendingAnchorDispatch && dlg.pendingAnchorDispatch.repoId === curRepoId) {
      const pending = dlg.pendingAnchorDispatch;
      dlg.pendingAnchorDispatch = null;
      if (pending.autoSend && pending.prompt && !dlg.streamingActive) {
        queueMicrotask(() => {
          void triggerSend(pending.prompt, {
            dispatchTier: pending.dispatchTier || 'think',
            role: pending.role,
            anchor: pending.anchor,
            title: pending.title,
            reviewTargets: pending.reviewTargets,
          });
        });
      }
    }
  }, { doc });
  opts.onAfterModuleRender?.();
}
