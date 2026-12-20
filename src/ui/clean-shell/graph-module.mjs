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

import { normalizeCanonicalDirectedEdges } from '../../graph-layout.mjs';
import { describeDocumentIdentity, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
  renderStage2InlineSubTabs,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

export function mountCleanGraphModule(host, opts = {}) {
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
    onRefreshRepo,
    onOpenTab,
    onGoDialogueProfiles,
    onStartGuidedReview,
    mountExistingGraphPanel,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  if (!hasValidSelectedRepo(state, { repoId, repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'graph',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const curRepoId = repoId || state?.repoId || 'default';
  const resolveLatestSnap = () => (
    state?.snap && (!repoId || !state.snap.repoId || state.snap.repoId === curRepoId)
      ? state.snap
      : snap
  );
  const activeSnap = resolveLatestSnap();
  const curRepoName = repo?.displayName || repo?.name || activeSnap?.repoName || '当前项目';
  const cleanState = state ? ensureCleanShellState(state) : { graph: { initBusy: false } };
  const graphState = cleanState.graph || (cleanState.graph = { initBusy: false });
  const remountGraphIfActive = (nextOpts = opts) => {
    if ((!state?.cleanTab || state.cleanTab === 'graph') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanGraphModule(host, nextOpts);
    }
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-graph');
    const mountStage2Header = stripEl => {
      const revGate = computeActiveReviewGateState(state, activeSnap, curRepoId);
      const revDecided = (revGate.activeApproved || 0) + (revGate.changesCount || 0) + (revGate.activeDeferred || 0);
      const inlineSubTabs = renderStage2InlineSubTabs(doc, {
        activeTab: 'graph',
        activeSubView: cleanState?.requirements?.subView || 'ledger',
        reviewDecided: revDecided,
        reviewTotal: revGate.activeTotal || 0,
        onSwitchTab: nextTab => {
          if (nextTab && nextTab !== 'graph') onOpenTab?.(nextTab);
        },
        onSwitchSubView: svKey => {
          if (svKey && cleanState?.requirements) cleanState.requirements.subView = svKey;
        },
      });
      const s1Header = mk('div', null, 'st-stage2-s1-header');
      if (stripEl) s1Header.append(stripEl);
      s1Header.append(inlineSubTabs);
      wrap.append(s1Header);
    };

    if (activeSnap?.configStatus === 'unconfigured') {
      const ov = activeSnap?.unconfiguredOverview || {};
      const scripts = Array.isArray(ov.scripts) ? ov.scripts : [];
      const spreadsheets = Array.isArray(ov.spreadsheets) ? ov.spreadsheets : [];
      const htmlReports = Array.isArray(ov.htmlReports) ? ov.htmlReports : [];
      const docs = Array.isArray(ov.docs) ? ov.docs : [];
      const totalFiles = Number(ov.totalFiles ?? (scripts.length + spreadsheets.length + htmlReports.length + docs.length)) || 0;

      // Tier 1: 一键默认初始化 CTA（严守用户需求：unconfigured 不隐藏图谱而是直接引导一键建链）
      mountStage2Header(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'graph',
        statusTone: 'amber',
        exitAssertionsPassed: false,
        conclusionText: `当前目录共扫描到 ${totalFiles} 份业务资产，尚未创建项目追溯配置（artifact-graph.config.yaml）；完成初始化即可自动生成依赖图谱与版本锁。`,
        secondaryActions: [
          {
            label: '自定义初始化配置',
            testId: 'clean-graph-go-dialogue-btn',
            onClick: () => onGoDialogueProfiles?.(),
          },
        ],
        primaryAction: {
          label: graphState.initBusy ? '初始化生成中…' : '一键生成默认追溯配置',
          testId: 'clean-graph-oneclick-init-btn',
          disabled: graphState.initBusy || !writable,
          ...(!writable ? { title: '当前处于只读浏览模式（--readonly），无法初始化追溯配置' } : {}),
          onClick: async () => {
            if (graphState.initBusy || typeof apiPost !== 'function') return;
            graphState.initBusy = true;
            let didRefresh = false;
            remountGraphIfActive();
            try {
              const profRes = typeof apiJson === 'function'
                ? await apiJson(`/api/studio/workbench/profiles?repo=${encodeURIComponent(curRepoId)}`).catch(() => null)
                : null;
              const q1Opts = profRes?.questions?.[0]?.options || [];
              const preferredOpt = q1Opts.find(o => o.recommended) || q1Opts[0] || null;
              const specs = Array.isArray(preferredOpt?.specs) && preferredOpt.specs.length > 0
                ? preferredOpt.specs
                : ['skill-family:L1'];
              const applied = await apiPost('/api/studio/workbench/profiles/apply', {
                repo: curRepoId,
                specs,
                projectId: repo?.name || curRepoId || 'project',
                projectName: curRepoName,
                syncGraphConfig: true,
                hitlConfirmed: true,
              });
              if (cleanState?.requirements?.dataByRepo) delete cleanState.requirements.dataByRepo[curRepoId];
              if (cleanState?.tests) cleanState.tests.needsStatusRefresh = true;
              if (state) {
                state.wbProfilesData = null;
                state.wbProfileComposed = null;
                state.wbRemediation = null;
              }
              onToast?.(
                `已完成建链并切换至受控写入模式${applied?.updatedFiles?.length ? `（${applied.updatedFiles.join('、')}）` : ''}`,
                { tone: 'emerald' },
              );
              await onRefreshRepo?.();
              didRefresh = true;
            } catch (err) {
              onToast?.(err?.message || '自动创建追溯配置失败，可前往构想与对话页手工初始化配置', { tone: 'warn' });
            } finally {
              graphState.initBusy = false;
              const latestSnap = resolveLatestSnap();
              if ((!state?.cleanTab || state.cleanTab === 'graph') && (!didRefresh || latestSnap?.configStatus === 'unconfigured')) {
                remountGraphIfActive({ ...opts, snap: latestSnap });
              }
            }
          },
        },
      }));

      // Tier 2: 4 分类只读资产盘点看板
      const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card st-page-primary-canvas');
      card.setAttribute('data-testid', 'real-repo-unconfigured-view');
      const head = mk('div', null, 'st-focus-card-head');
      const hLeft = mk('div');
      hLeft.append(
        mk('h2', '本地目录资产结构概览（待建链）', 'st-focus-h2'),
        mk('div', `共扫描 ${totalFiles} 份只读资产（原始文件零修改），点击上方主按钮即可生成默认追溯图谱。`, 'st-muted-xs'),
      );
      head.append(hLeft, badge('只读目录盘点', 'emerald'));
      card.append(head);

      const grid = mk('div', null, 'grid-2 real-repo-asset-grid');
      const mkBucket = (title, list, tone) => {
        const b = mk('div', null, 'real-repo-asset-box');
        const bh = mk('div', null, 'st-focus-card-head');
        bh.append(mk('strong', title), badge(`${list.length} 项`, list.length > 0 ? tone : 'zinc'));
        b.append(bh);
        for (const it of list.slice(0, 10)) {
          const p = typeof it === 'string' ? it : (it.relPath || it.path || it.name || String(it));
          const docIdentity = describeDocumentIdentity(p, typeof it === 'object' ? (it.displayTitle || it.title || '') : '');
          const isRowOpen = graphState.expandedUnconfPath === p;
          const rowBtn = mk('button', null, `real-repo-file-row st-clickable-row st-tabular${isRowOpen ? ' is-detail-open' : ''}`);
          rowBtn.type = 'button';
          rowBtn.dataset.filePath = p;
          rowBtn.title = p;
          rowBtn.append(mk('span', docIdentity.title || p, 'st-primary-title'));
          if (docIdentity.kindLabel) {
            rowBtn.append(mk('span', ` ${docIdentity.kindLabel}`, 'st-muted-xs'));
          }
          rowBtn.addEventListener('click', () => {
            graphState.expandedUnconfPath = graphState.expandedUnconfPath === p ? null : p;
            remountGraphIfActive();
          });
          b.append(rowBtn);
          if (isRowOpen) {
            const detailBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
            detailBox.setAttribute('data-testid', 'graph-asset-detail-panel');
            detailBox.append(mk('div', `文件路径：${p}`, 'st-muted-xs'));
            const dActs = mk('div', null, 'st-graph-controls');
            const discBtn = testBtn('对当前节点发起探讨', 'graph-node-discuss-btn', 'st-btn st-btn-xs', () => {
              opts.onOpenAnchorSession?.({
                anchor: { kind: 'artifact', uid: `file:${p}`, path: p, title: docIdentity.title || p },
                dispatchTier: 'think',
                role: 'clarify',
                title: `探讨：${docIdentity.title || p}`,
                prompt: `请阅读并解析文件 @${p} 的业务作用，并建议如何纳入制品图谱。`,
                autoSend: true,
              });
            });
            discBtn.setAttribute('data-dispatch', 'think');
            dActs.append(discBtn);
            detailBox.append(dActs);
            b.append(detailBox);
          }
        }
        if (list.length === 0) b.append(mk('div', '暂无文件', 'st-muted-xs'));
        return b;
      };
      grid.append(
        mkBucket('脚本 (.py / .mjs)', scripts, 'indigo'),
        mkBucket('表格 (.xlsx / .csv)', spreadsheets, 'emerald'),
        mkBucket('看板报告 (.html)', htmlReports, 'blue'),
        mkBucket('文档 (.md)', docs, 'amber'),
      );
      card.append(grid);
      wrap.append(card);

      // Tier 3: 默认折叠诊断明细
      const gUnconfFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      gUnconfFold.setAttribute('data-testid', 'graph-diagnostics-fold');
      gUnconfFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
      gUnconfFold.append(mk('summary', `待建链资产计数详情（总计 ${totalFiles} 份只读资产）`));
      const fBody = mk('div', null, 'st-page-diagnostics-body');
      fBody.append(mk(
        'div',
        `脚本 ${scripts.length} | 表格 ${spreadsheets.length} | HTML 报告 ${htmlReports.length} | 文档 ${docs.length}`,
        'st-muted-xs st-tabular',
      ));
      gUnconfFold.append(fBody);
      wrap.append(gUnconfFold);

      host.append(wrap);
      return;
    }

    const nodeCount = Array.isArray(activeSnap?.nodes) ? activeSnap.nodes.length : 0;
    const edgeCount = Array.isArray(activeSnap?.edges) ? activeSnap.edges.length : 0;
    const archifyCount = Array.isArray(activeSnap?.archifyDiagrams) ? activeSnap.archifyDiagrams.length : 0;
    const vLock = activeSnap?.versionLock || null;
    const lockIssues = Number(vLock?.issueCount || 0);
    const lockStale = Boolean(vLock && (vLock.status === 'stale' || lockIssues > 0));
    const lockLabel = vLock?.present
      ? (lockStale ? `追溯锁有 ${lockIssues} 项待同步` : '追溯锁已对齐')
      : '尚未生成追溯锁';

    if (activeSnap && Array.isArray(activeSnap.nodes) && nodeCount === 0 && archifyCount === 0) {
      mountStage2Header(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'graph',
        statusTone: 'indigo',
        exitAssertionsPassed: false,
        conclusionText: '已创建项目追溯配置底座！当前目录尚未登记结构化需求或设计节点，可前往「需求清单」新增首条需求或从现有文档提取需求以自动生成依赖图谱。',
        secondaryActions: [
          { label: '刷新图谱分析', testId: 'clean-graph-refresh-btn', onClick: () => { void onRefreshRepo?.(); } },
        ],
        primaryAction: {
          label: '前往需求清单 ›',
          testId: 'clean-graph-go-requirements-btn',
          onClick: () => onOpenTab?.('requirements'),
        },
      }));

      const emptyCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card st-page-primary-canvas');
      emptyCard.setAttribute('data-testid', 'real-repo-empty-graph');
      const eHead = mk('div', null, 'st-focus-card-head');
      eHead.append(
        mk('h2', '已创建项目追溯配置底座（待生成节点）', 'st-focus-h2'),
        badge('暂无结构化节点', 'zinc'),
      );
      emptyCard.append(
        eHead,
        mk('p', '已创建项目追溯配置底座！当前目录尚未登记结构化需求或设计节点，可前往「需求清单」新增首条需求或从现有文档提取需求以自动生成依赖图谱。', 'st-muted-xs'),
        (() => {
          const steps = mk('div', null, 'st-focus-stack');
          steps.append(
            mk('div', '1. 点击右上角「前往需求清单 ›」新增首条需求，或切回「① 构想与对话」从现有文档提取需求。', 'st-muted-xs'),
            mk('div', '2. 登记需求、故事或设计说明后，依赖关系图谱与影响高亮将在此处自动呈现。', 'st-muted-xs'),
          );
          const acts = mk('div', null, 'st-graph-controls');
          acts.append(
            testBtn('返回构想与对话提取需求', 'clean-graph-empty-go-dialogue-btn', 'st-btn st-btn-xs', () => onOpenTab?.('dialogue')),
          );
          steps.append(acts);
          return steps;
        })(),
      );
      wrap.append(emptyCard);

      const gEmptyFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      gEmptyFold.setAttribute('data-testid', 'graph-diagnostics-fold');
      gEmptyFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
      gEmptyFold.append(mk('summary', `图谱拓扑基线与版本锁核对明细（0 节点 / ${edgeCount} 边）`));
      const gEmptyBody = mk('div', null, 'st-page-diagnostics-body');
      gEmptyBody.append(mk(
        'div',
        `节点 0 | 关系边 ${edgeCount} | Archify 架构图 0 张 | 版本锁状态：${lockLabel}`,
        'st-muted-xs st-tabular',
      ));
      if (typeof opts.onOpenExecutionDrawer === 'function') {
        const gEmptyActs = mk('div', null, 'st-graph-controls');
        gEmptyActs.append(
          testBtn('校验图谱与链接', 'clean-graph-validate-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenExecutionDrawer({ actionId: 'artifact_validate' });
          }),
          testBtn('刷新追溯版本锁', 'clean-graph-refresh-lock-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenExecutionDrawer({ actionId: 'version_lock_refresh' });
          }, !writable),
        );
        gEmptyBody.append(gEmptyActs);
      }
      gEmptyFold.append(gEmptyBody);
      wrap.append(gEmptyFold);

      host.append(wrap);
      return;
    }

    const isolatedNodesList = Array.isArray(activeSnap?.graphValidation?.isolatedNodes) && activeSnap.graphValidation.isolatedNodes.length > 0
      ? activeSnap.graphValidation.isolatedNodes
      : (Array.isArray(activeSnap?.nodes) ? activeSnap.nodes.filter(n => n?.isIsolated) : []);
    const isolatedCount = Number(activeSnap?.graphValidation?.isolatedCount ?? isolatedNodesList.length);
    const graphErrorCount = Number(activeSnap?.graphValidation?.errorCount || 0);
    const hasTopologyGap = isolatedCount > 0 || graphErrorCount > 0;

    const canonicalGraphInfo = normalizeCanonicalDirectedEdges(
      activeSnap?.nodes || [],
      activeSnap?.edges || [],
      activeSnap?.layers,
    );
    const canonicalEdgeCount = canonicalGraphInfo.canonicalEdges.length;

    // Tier 1: 已建链图谱内联副标题与标签栏操作（全页唯一实心主按钮）
    mountStage2Header(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'graph',
      statusTone: (lockStale || hasTopologyGap) ? 'amber' : (nodeCount > 0 ? 'emerald' : 'zinc'),
      exitAssertionsPassed: !lockStale && !hasTopologyGap && nodeCount > 0 && areModuleExitAssertionsAllPassed(state, activeSnap, opts, 'graph', true),
      conclusionText: hasTopologyGap
        ? `「${curRepoName}」依赖图谱共包含 ${nodeCount} 个制品节点与 ${canonicalEdgeCount} 条上下游关联，发现 ${isolatedCount} 个无上下游连线的孤立节点（${lockLabel}）；请先拆解并补齐追溯边。`
        : `「${curRepoName}」依赖图谱共包含 ${nodeCount} 个制品节点与 ${canonicalEdgeCount} 条上下游关联（${lockLabel}）；点击任意节点可打开正文对照审阅。`,
      secondaryActions: typeof onStartGuidedReview === 'function'
        ? [{ label: '刷新图谱分析', testId: 'clean-graph-refresh-btn', onClick: () => { void onRefreshRepo?.(); } }]
        : [],
      primaryAction: typeof onStartGuidedReview === 'function'
        ? {
            label: '按推荐顺序审阅',
            testId: 'clean-graph-guided-review-btn',
            onClick: () => onStartGuidedReview(),
          }
        : {
            label: '刷新图谱分析',
            testId: 'clean-graph-refresh-btn',
            onClick: () => { void onRefreshRepo?.(); },
          },
    }));

    if (hasTopologyGap) {
      const isoAlert = mk('div', null, 'st-notice-banner is-warn st-graph-isolated-alert');
      isoAlert.setAttribute('data-testid', 'graph-isolated-alert-banner');
      const leftInfo = mk('div', null, 'st-graph-controls');
      leftInfo.append(mk('span', `发现 ${isolatedCount} 个孤立制品尚无上下游连线：`));
      for (const iso of isolatedNodesList.slice(0, 5)) {
        const isoCode = iso.id || iso.code || '';
        const isoHuman = humanizeDocumentBaseTitle(iso.path || '', iso.title || '') || iso.title || '待补链节点';
        const chipBtn = testBtn(isoHuman, `graph-isolated-chip-${isoCode}`, 'st-btn st-btn-xs', () => {
          if (iso.type === 'requirement' && typeof opts.onOpenRequirementDecompose === 'function') {
            opts.onOpenRequirementDecompose(isoCode, false);
          } else if (iso.type !== 'requirement' && typeof opts.onOpenArtifactEditor === 'function') {
            opts.onOpenArtifactEditor(iso.uid || isoCode || iso.path);
          } else if (typeof opts.onOpenRequirementDecompose === 'function') {
            opts.onOpenRequirementDecompose(null, true);
          } else {
            onOpenTab?.('requirements');
          }
        });
        chipBtn.dataset.nodeUid = iso.uid || '';
        chipBtn.dataset.reqId = isoCode;
        chipBtn.title = `${isoHuman} (${isoCode}) | 点击前往阶段②拆解补链`;
        leftInfo.append(chipBtn);
      }
      const firstReqIso = isolatedNodesList.find(n => n.type === 'requirement') || isolatedNodesList[0] || null;
      const gotoBtn = testBtn(
        '去需求清单拆解补链 ›',
        'graph-isolated-goto-decompose-btn',
        'st-btn st-btn-amber st-btn-xs',
        () => {
          if (typeof opts.onOpenRequirementDecompose === 'function') {
            opts.onOpenRequirementDecompose(firstReqIso?.type === 'requirement' ? (firstReqIso.id || firstReqIso.code) : null, firstReqIso?.type !== 'requirement');
          } else {
            onOpenTab?.('requirements');
          }
        },
      );
      isoAlert.append(leftInfo, gotoBtn);
      wrap.append(isoAlert);
    }

    // Tier 2: 托管 #st-panel-graph 主画布
    const graphSlot = mk('div', null, 'clean-graph-slot st-page-primary-canvas');
    wrap.append(graphSlot);

    // Tier 3: 默认折叠图谱拓扑与版本锁基线
    const gFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    gFold.setAttribute('data-testid', 'graph-diagnostics-fold');
    gFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
    gFold.append(mk('summary', `图谱拓扑基线与版本锁核对明细（${nodeCount} 节点 / ${edgeCount} 边${isolatedCount > 0 ? ` / ${isolatedCount} 孤立` : ''}）`));
    const gFoldBody = mk('div', null, 'st-page-diagnostics-body');
    gFoldBody.append(mk(
      'div',
      `节点 ${nodeCount} | 关系边 ${edgeCount} | 孤立节点 ${isolatedCount} | Archify 架构图 ${archifyCount} 张 | 版本锁状态：${lockLabel}`,
      'st-muted-xs st-tabular',
    ));
    if (typeof opts.onOpenExecutionDrawer === 'function') {
      const gFoldActs = mk('div', null, 'st-graph-controls');
      gFoldActs.append(
        testBtn('校验图谱与链接', 'clean-graph-validate-btn', 'st-btn st-btn-xs', () => {
          opts.onOpenExecutionDrawer({ actionId: 'artifact_validate' });
        }),
        testBtn('刷新追溯版本锁', 'clean-graph-refresh-lock-btn', 'st-btn st-btn-xs', () => {
          opts.onOpenExecutionDrawer({ actionId: 'version_lock_refresh' });
        }, !writable),
      );
      gFoldBody.append(gFoldActs);
    }
    gFold.append(gFoldBody);
    wrap.append(gFold);

    host.append(wrap);
    if (typeof mountExistingGraphPanel === 'function') {
      mountExistingGraphPanel(graphSlot);
    }
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 解析当前激活仓库与测试轨道的查询 URL 及缓存键（供 Tests / Release / SSE 刷新共享）
 */
