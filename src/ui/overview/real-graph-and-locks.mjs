// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 真实项目工作台子页签：制品依赖图（含未配置目录资产盘点）与代码双锁对齐视图

import { describeDocumentIdentity } from '../../human-semantic-summary.mjs';
import { createDom } from './shared.mjs';

export function renderRealGraphSubTab(doc, state, snap, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const configStatus = snap?.configStatus || 'ok';

  if (configStatus === 'unconfigured') {
    const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
    card.setAttribute('data-testid', 'real-repo-unconfigured-view');
    const ov = snap?.unconfiguredOverview || {};
    const scripts = Array.isArray(ov.scripts) ? ov.scripts : [];
    const spreadsheets = Array.isArray(ov.spreadsheets) ? ov.spreadsheets : [];
    const htmlReports = Array.isArray(ov.htmlReports) ? ov.htmlReports : [];
    const docs = Array.isArray(ov.docs) ? ov.docs : [];
    const totalFiles = Number(ov.totalFiles ?? (scripts.length + spreadsheets.length + htmlReports.length + docs.length)) || 0;

    const head = mk('div', null, 'st-focus-card-head');
    const hLeft = mk('div');
    hLeft.append(
      mk('h2', '本地业务目录真实文件资产盘点', 'st-focus-h3'),
      mk('div', `当前目录为普通业务工作目录（共扫描 ${totalFiles} 份只读资产，绝不改动原文件夹内容）。`, 'st-muted-xs'),
    );
    const enterBtn = testBtn('进入工作台试做 ->', 'real-repo-enter-workbench-btn', 'pill-btn primary', () => {
      if (typeof opts.onEnterWorkbenchFromUnconfigured === 'function') {
        opts.onEnterWorkbenchFromUnconfigured(opts.repo, snap);
      } else if (opts.navState) {
        opts.navState.activeScenario = 'scratch_blank';
        opts.navState.activeScreen = 'project';
        opts.navState.triView = 'wizard';
        opts.navState.densityMode = 'workbench';
        onStateChange();
      }
    });
    head.append(hLeft, enterBtn);
    card.append(head);

    const grid = mk('div', null, 'grid-2 real-repo-asset-grid');
    const renderAssetBucket = (title, items, emptyLabel, tone) => {
      const box = mk('div', null, 'real-repo-asset-box');
      const bHead = mk('div', null, 'st-focus-card-head');
      bHead.append(mk('strong', title), badge(`${items.length} 项`, items.length > 0 ? tone : 'zinc'));
      box.append(bHead);
      if (items.length === 0) {
        box.append(mk('div', emptyLabel, 'st-muted-xs'));
      } else {
        const list = mk('div', null, 'real-repo-file-list');
        for (const it of items.slice(0, 12)) {
          const rawRelPath = typeof it === 'string' ? it : (it.relPath || it.path || it.name || String(it));
          const docIdentity = describeDocumentIdentity(
            rawRelPath,
            typeof it === 'object' ? (it.displayTitle || it.title || '') : '',
          );
          const row = mk('div', null, 'real-repo-file-row');
          row.dataset.filePath = rawRelPath;
          row.title = rawRelPath;
          const nameNode = mk('span', docIdentity.title || rawRelPath, 'st-tabular real-repo-file-name');
          nameNode.title = rawRelPath;
          row.append(nameNode);
          if (docIdentity.kindLabel) {
            row.append(mk('span', docIdentity.kindLabel, 'st-muted-xs'));
          }
          list.append(row);
        }
        if (items.length > 12) {
          list.append(mk('div', `其余 ${items.length - 12} 份文件已索引…`, 'st-muted-xs'));
        }
        box.append(list);
      }
      return box;
    };

    grid.append(
      renderAssetBucket('自动化脚本 (.py / .mjs)', scripts, '暂无脚本文件', 'indigo'),
      renderAssetBucket('数据表格 (.xlsx / .csv)', spreadsheets, '暂无数据表文件', 'emerald'),
      renderAssetBucket('交互看板与报告 (.html)', htmlReports, '暂无 HTML 看板', 'blue'),
      renderAssetBucket('说明与需求文档 (.md / 文档)', docs, '暂无说明文档', 'amber'),
    );
    card.append(grid);
    return card;
  }

  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap?.edges) ? snap.edges : [];
  const archifyCount = Number(snap?.counts?.archifyDiagrams ?? (Array.isArray(snap?.archifyDiagrams) ? snap.archifyDiagrams.length : 0)) || 0;
  const graphMode = state?.graphMode === 'archify' && archifyCount > 0 ? 'archify' : 'dag';

  const layerCounts = new Map();
  for (const n of nodes) {
    const lbl = n.layerLabel || n.layer || n.type || '其他';
    layerCounts.set(lbl, (layerCounts.get(lbl) || 0) + 1);
  }

  const summaryCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  summaryCard.setAttribute('data-testid', 'real-repo-graph-view');
  const head = mk('div', null, 'st-focus-card-head');
  const left = mk('div');
  left.append(
    mk('strong', `制品依赖拓扑 (${snap?.counts?.nodes ?? nodes.length} 节点 | ${snap?.counts?.edges ?? edges.length} 追溯边)`),
    mk('div', '下方已自动展开完整交互式多泳道依赖图谱与 Archify 业务逻辑图，点击任意节点可直接阅读原文。', 'st-muted-xs'),
  );
  const right = mk('div', null, 'st-focus-title-row');
  right.append(
    testBtn(
      `拓扑依赖图 (${snap?.counts?.nodes ?? nodes.length})`,
      'real-repo-graph-mode-dag',
      `pill-btn${graphMode === 'dag' ? ' active' : ''}`,
      () => {
        if (typeof opts.onSwitchGraphMode === 'function') opts.onSwitchGraphMode('dag');
        else if (state) {
          state.graphMode = 'dag';
          onStateChange();
        }
      },
    ),
    testBtn(
      `Archify 架构图 (${archifyCount})`,
      'real-repo-graph-mode-archify',
      `pill-btn${graphMode === 'archify' ? ' active' : ''}`,
      () => {
        if (archifyCount === 0) return;
        if (typeof opts.onSwitchGraphMode === 'function') opts.onSwitchGraphMode('archify');
        else if (state) {
          state.graphMode = 'archify';
          onStateChange();
        }
      },
      archifyCount === 0,
    ),
  );
  head.append(left, right);
  summaryCard.append(head);

  if (layerCounts.size > 0) {
    const layerRow = mk('div', null, 'real-repo-chip-row');
    for (const [layerName, cnt] of [...layerCounts.entries()].slice(0, 8)) {
      layerRow.append(badge(`${layerName} ${cnt}`, 'zinc'));
    }
    summaryCard.append(layerRow);
  }
  return summaryCard;
}

export function renderRealLocksSubTab(doc, snap, alignment, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const root = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  root.setAttribute('data-testid', 'real-repo-locks-view');

  const head = mk('div', null, 'st-focus-card-head');
  const left = mk('div');
  left.append(
    mk('strong', '版本锁状态与仓内代码双锁对齐'),
    mk('div', '下方已自动展开「审阅与对齐」台账，支持核对跨仓绑定、代码实现锁与逐篇人工签收。', 'st-muted-xs'),
  );
  const right = mk('div', null, 'st-focus-title-row');
  right.append(
    testBtn('查看需求与代码对齐台账', 'real-repo-locks-open-align-btn', 'pill-btn outlined', () => {
      opts.onOpenLocksReview?.('alignment');
    }),
    testBtn('按顺序逐篇审阅制品', 'real-repo-locks-open-reader-btn', 'pill-btn primary', () => {
      opts.onOpenLocksReview?.('reader');
    }),
  );
  head.append(left, right);
  root.append(head);

  const grid = mk('div', null, 'grid-2');

  // Card 1: versionLock health
  const vl = snap?.versionLock || {};
  const vlBox = mk('div', null, 'real-repo-asset-box');
  const vlTop = mk('div', null, 'st-focus-card-head');
  vlTop.append(
    mk('strong', '版本锁健康状态'),
    badge(vl.badgeLabel || (vl.present ? '已建版本锁' : '未建版本锁'), vl.badgeTone || (vl.present ? 'emerald' : 'zinc')),
  );
  const vlMetrics = mk('div', null, 'real-repo-chip-row');
  vlMetrics.append(
    badge(`互锁节点 ${vl.codeLocksCount ?? 0} 条`, 'indigo'),
    badge(`锁告警 ${vl.issueCount ?? 0} 项`, (vl.issueCount ?? 0) > 0 ? 'rose' : 'emerald'),
    badge(`可审阅制品 ${snap?.reviewItems?.length ?? snap?.counts?.reviewItems ?? 0} 项`, 'blue'),
  );
  vlBox.append(vlTop, vlMetrics);

  // Card 2: internalCodeLocks
  const ic = alignment?.internalCodeLocks || {};
  const icBox = mk('div', null, 'real-repo-asset-box');
  const icTop = mk('div', null, 'st-focus-card-head');
  const driftCount = (ic.drifts?.length ?? 0) + (ic.unclaimedEntries?.length ?? 0);
  icTop.append(
    mk('strong', '仓内「设计与代码测试」双锁'),
    badge(
      ic.healthy ? '双锁对齐' : (alignment ? `待处理 ${driftCount} 项` : '暂无对齐体检'),
      ic.healthy ? 'emerald' : (driftCount > 0 ? 'amber' : 'zinc'),
    ),
  );
  const icMetrics = mk('div', null, 'real-repo-chip-row');
  icMetrics.append(
    badge(`实现锁 ${ic.implementsCount ?? 0} 条`, (ic.implementsCount ?? 0) > 0 ? 'emerald' : 'zinc'),
    badge(`验证锁 ${ic.verifiesCount ?? 0} 条`, (ic.verifiesCount ?? 0) > 0 ? 'emerald' : 'zinc'),
    badge(`漂移 ${ic.drifts?.length ?? 0} 项`, (ic.drifts?.length ?? 0) > 0 ? 'rose' : 'zinc'),
    badge(`未认领入口 ${ic.unclaimedEntries?.length ?? 0} 个`, (ic.unclaimedEntries?.length ?? 0) > 0 ? 'amber' : 'zinc'),
  );
  icBox.append(icTop, icMetrics);

  grid.append(vlBox, icBox);
  root.append(grid);
  return root;
}
