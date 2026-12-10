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
// 对话会话顶栏、历史会话抽屉与事务修订 Diff 卡片组件

import { humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import {
  extractErrorCodeAndStatus,
  formatStudioHostLabel,
  hydrateSessionTurnsFromPayload,
  resolveEnvData,
  writeDialogueTreePref,
} from './state-and-tree.mjs';

export function renderDialogueSessionTopbar(doc, {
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
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const envDataNow = resolveEnvData(opts, state, dlg);
  const txnStat = dlg.txnStatusByRepo?.[curRepoId] || null;
  const queuedAhead = Number(txnStat?.queuedCount ?? txnStat?.waitingCount ?? 0) || 0;
  const isLeaseBusy = Boolean(txnStat?.locked || txnStat?.activeWriter);
  const lastUsageTurn = [...turns].reverse().find(t => t?.usage);
  const usageObj = lastUsageTurn?.usage || activeMeta.usage || null;
  const totalTokens = usageObj
    ? Number(usageObj.occupancyTokens ?? ((Number(usageObj.inputTokens || 0) + Number(usageObj.outputTokens || 0)) || 0))
    : 0;
  const ratioPct = usageObj?.windowRatioBp ? (Number(usageObj.windowRatioBp) / 100).toFixed(1) : null;
  const hasCompletedAssistantTurn = turns.some(t => t && t.role === 'assistant' && !t.isStreaming);
  const tokenText = totalTokens > 0
    ? `上下文 ${totalTokens.toLocaleString()}${ratioPct ? ` (${ratioPct}%)` : ''}`
    : (dlg.streamingActive ? '上下文统计中…' : (hasCompletedAssistantTurn ? '引擎未上报用量' : '上下文用量待统计'));

  const stageLabel = dlg.streamingActive
    ? (queuedAhead > 0 ? `排队中（前方 ${queuedAhead} 项事务）` : '运行中')
    : (isLeaseBusy ? `写锁占用（排队 ${queuedAhead}）` : '就绪');
  const stageTone = dlg.streamingActive ? 'indigo' : (isLeaseBusy ? 'amber' : 'emerald');

  const chatHead = mk('div', null, 'st-focus-card-head st-session-topbar');
  chatHead.setAttribute('data-testid', 'studio-session-topbar');
  const chatHeadLeft = mk('div', null, 'st-graph-controls');
  const hostRoleBadge = badge('主助手', 'indigo');
  hostRoleBadge.title = `当前执行引擎：${activeHostLabel}（可在左下角执行引擎面板切换）`;
  chatHeadLeft.append(
    mk('strong', isUnconfigured ? '需求梳理对话' : `协作会话 | ${anchorTitleLabel}`, 'st-primary-title'),
    hostRoleBadge,
    badge(stageLabel, stageTone, { withDot: true }),
    (() => {
      const tokEl = badge(tokenText, 'zinc');
      tokEl.setAttribute('data-testid', 'session-topbar-token-count');
      tokEl.className = `${tokEl.className} st-tabular`;
      return tokEl;
    })(),
  );

  const treeCollapsedInitial = getTreeCollapsedNow();
  const toggleTreeBtnRef = testBtn(
    `项目文件 (${getTreeEntries().length})`,
    'dialogue-toggle-file-tree-btn',
    `st-btn st-btn-xs${!treeCollapsedInitial ? ' is-active' : ''}`,
    () => {
      const nextCollapsed = !getTreeCollapsedNow();
      writeDialogueTreePref(dlg, nextCollapsed ? 'collapsed' : 'open');
      applyTreeCollapsedState(nextCollapsed);
    },
  );
  toggleTreeBtnRef.setAttribute('aria-expanded', treeCollapsedInitial ? 'false' : 'true');
  toggleTreeBtnRef.setAttribute('aria-controls', 'dialogue-file-tree');
  refs.toggleTreeBtn = toggleTreeBtnRef;

  const readyCliList = (Array.isArray(envDataNow?.availableHosts) ? envDataNow.availableHosts : [])
    .filter(h => h && (h.available || h.ready));
  const altCliHost = readyCliList.find(h => {
    const hid = h.hostId || h.id;
    return hid && hid !== activeHostId;
  }) || null;

  const handleForkHostClick = async () => {
    if (typeof apiPost !== 'function' || !writable) return;
    const targetHost = altCliHost?.hostId || altCliHost?.id || 'auto';
    const existingSessionId = dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || '';
    const hasPersistedTurns = Boolean(existingSessionId && turns.length > 0);
    if (!hasPersistedTurns) {
      dlg.activeSessionMetaByRepo[curRepoId] = {
        ...activeMeta,
        hostId: targetHost,
        role: 'review',
        title: `独立复核：${anchorTitleLabel}`,
      };
      onToast?.(
        altCliHost
          ? `已切换下一轮会话引擎为 ${formatStudioHostLabel(targetHost)}（独立复核模式）`
          : '已切换为独立复核模式（当前仅 1 个可用 CLI，同模型自审不计独立审阅门禁）',
        { tone: altCliHost ? 'emerald' : 'amber' },
      );
      rerenderDialogue();
      return;
    }
    try {
      const forked = await apiPost('/api/studio/sessions/fork', {
        repo: curRepoId,
        sessionId: existingSessionId,
        hostId: targetHost,
        role: 'review',
        newTitle: `独立复核：${anchorTitleLabel}`,
        anchor: activeMeta.anchor || undefined,
      });
      if (forked?.sessionId) {
        dlg.activeSessionId = forked.sessionId;
        dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
        dlg.activeSessionMetaByRepo[curRepoId] = forked.session || {
          ...activeMeta,
          sessionId: forked.sessionId,
          hostId: targetHost,
          role: 'review',
          title: `独立复核：${anchorTitleLabel}`,
        };
        if (forked.session) {
          dlg.turnsByRepo[curRepoId] = hydrateSessionTurnsFromPayload(forked.session);
        }
      }
      opts.onSessionsChanged?.();
      onToast?.(
        altCliHost
          ? `已派生异构独立复核会话（宿主：${formatStudioHostLabel(targetHost)}）`
          : '已派生新复核分叉会话（当前仅 1 个可用 CLI，同模型自审不计独立审阅门禁）',
        { tone: altCliHost ? 'emerald' : 'amber' },
      );
      rerenderDialogue();
    } catch (err) {
      onToast?.(err?.message || '换宿主分叉失败', { tone: 'warn' });
    }
  };

  const forkHostBtn = testBtn(
    altCliHost ? '切换另一助手独立复核' : '发起独立复核',
    'session-topbar-fork-host-btn',
    'st-btn st-btn-xs',
    handleForkHostClick,
    !writable || Boolean(dlg.streamingActive),
  );
  forkHostBtn.title = altCliHost
    ? `将切换至 ${formatStudioHostLabel(altCliHost.hostId || altCliHost.id)} 进行独立复核`
    : '以独立复核视角开启新会话';
  forkHostBtn.setAttribute('data-dispatch', 'think');

  const repoHistorySessions = Array.isArray(state?.studioSessionsByRepo?.[curRepoId])
    ? state.studioSessionsByRepo[curRepoId]
    : (Array.isArray(state?.studioSessions) ? state.studioSessions.filter(s => !s.repoId || s.repoId === curRepoId) : []);
  const historyBtn = testBtn(
    `历史会话 (${repoHistorySessions.length})`,
    'dialogue-history-sessions-btn',
    `st-btn st-btn-xs${dlg.historyPopoverOpen ? ' is-active' : ''}`,
    async () => {
      dlg.historyPopoverOpen = !dlg.historyPopoverOpen;
      if (dlg.historyPopoverOpen && typeof apiJson === 'function') {
        try {
          const res = await apiJson(`/api/studio/sessions?repo=${encodeURIComponent(curRepoId)}&limit=20`);
          const items = Array.isArray(res?.sessions) ? res.sessions : (Array.isArray(res?.items) ? res.items : []);
          state.studioSessionsByRepo = state.studioSessionsByRepo || {};
          state.studioSessionsByRepo[curRepoId] = items;
        } catch {}
      }
      rerenderDialogue();
    },
  );

  const chatHeadRight = mk('div', null, 'st-graph-controls');
  const newDialogueBtn = testBtn('新建对话', 'dialogue-clear-turns-btn', 'st-btn st-btn-xs', () => {
    if (!writable) return;
    dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
    dlg.streamingActive = false;
    dlg.activeRunId = null;
    dlg.turnsByRepo[curRepoId] = [];
    dlg.activeSessionId = null;
    dlg.activeSessionByRepo[curRepoId] = null;
    dlg.activeSessionMetaByRepo[curRepoId] = { sessionId: null, title: curRepoName, role: 'clarify' };
    dlg.historyPopoverOpen = false;
    rerenderDialogue();
  }, !writable || Boolean(dlg.streamingActive));
  if (!writable) {
    newDialogueBtn.title = '当前为只读浏览模式（--readonly），不可新建对话';
  }
  chatHeadRight.append(
    toggleTreeBtnRef,
    historyBtn,
    forkHostBtn,
    newDialogueBtn,
  );
  if (isUnconfigured && autoCollapseUnconfOnChat) {
    chatHeadRight.append(
      testBtn('起步工具 ▾', 'dialogue-expand-unconf-tools-btn', 'st-btn st-btn-xs', () => {
        dlg.unconfGuideUserExpanded = true;
        rerenderDialogue();
      }),
    );
  }
  if (!activePreviewPath) {
    chatHeadRight.append(
      testBtn(
        Boolean(dlg.previewManualOpen) ? '收起内联预览 ▴' : '展开内联预览 ▾',
        'dialogue-toggle-preview-btn',
        'st-btn st-btn-xs',
        () => {
          dlg.previewManualOpen = !dlg.previewManualOpen;
          rerenderDialogue();
        },
      ),
    );
  }
  chatHead.append(chatHeadLeft, chatHeadRight);

  let historyPanel = null;
  if (dlg.historyPopoverOpen) {
    historyPanel = mk('div', null, 'st-wb-subcard st-focus-stack');
    historyPanel.setAttribute('data-testid', 'dialogue-history-sessions-panel');
    const hHead = mk('div', null, 'st-focus-card-head');
    hHead.append(
      mk('strong', `本仓历史协作会话 (${repoHistorySessions.length} 条)`),
      testBtn('收起', 'dialogue-history-close-btn', 'st-btn st-btn-xs', () => {
        dlg.historyPopoverOpen = false;
        rerenderDialogue();
      }),
    );
    historyPanel.append(hHead);
    if (repoHistorySessions.length === 0) {
      historyPanel.append(mk('div', '当前隔离工作区暂无已保存的历史会话；发送首条消息后将自动持久记录，后续可随时在此切换回看。', 'st-muted-xs'));
    } else {
      const hList = mk('div', null, 'st-focus-stack');
      for (const hs of repoHistorySessions.slice(0, 8)) {
        const sid = hs.sessionId || hs.id;
        const row = mk('div', null, 'list-row');
        const sTitle = String(hs.title || hs.displayTitle || '协作会话').slice(0, 40);
        row.append(
          mk('span', `${sTitle}（${formatStudioHostLabel(hs.hostId || 'auto')}）`, 'st-muted-xs'),
          testBtn(sid === dlg.activeSessionId ? '当前会话' : '切换打开', `dialogue-open-history-${sid}`, 'st-btn st-btn-xs', async () => {
            if (!sid || sid === dlg.activeSessionId || typeof apiJson !== 'function') return;
            try {
              const detail = await apiJson(`/api/studio/sessions/${encodeURIComponent(sid)}?repo=${encodeURIComponent(curRepoId)}`);
              const sessObj = detail?.session || detail;
              if (sessObj) {
                dlg.activeSessionId = sid;
                dlg.activeSessionByRepo[curRepoId] = sid;
                dlg.activeSessionMetaByRepo[curRepoId] = sessObj;
                dlg.turnsByRepo[curRepoId] = hydrateSessionTurnsFromPayload(sessObj);
                dlg.historyPopoverOpen = false;
                rerenderDialogue();
              }
            } catch {
              onToast?.('加载该历史会话失败', { tone: 'warn' });
            }
          }, sid === dlg.activeSessionId),
        );
        hList.append(row);
      }
      historyPanel.append(hList);
    }
  }

  return { chatHead, historyPanel };
}

export function renderTxnDiffCard(doc, {
  dlg,
  opts,
  curRepoId,
  writable,
  apiJson,
  apiPost,
  onToast,
  rerenderDialogue,
}, txnId, changesList, extraMeta = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const safeChanges = Array.isArray(changesList) ? changesList : [];
  if (!txnId && safeChanges.length === 0) return null;
  const diffCard = mk('div', null, 'st-wb-subcard st-txn-diff-card');
  diffCard.setAttribute('data-testid', 'session-txn-diff-card');
  if (txnId) diffCard.setAttribute('data-txn-id', String(txnId));

  const dHead = mk('div', null, 'st-focus-card-head');
  dHead.append(
    mk('strong', `修订变更对比（${safeChanges.length} 处文件）`),
    badge(extraMeta.confirmed ? '已确认采纳' : (extraMeta.discarded ? '已放弃回滚' : '待确认'), extraMeta.confirmed ? 'emerald' : (extraMeta.discarded ? 'zinc' : 'amber'), { withDot: true }),
  );
  diffCard.append(dHead);

  const attributed = safeChanges.filter(c => c && c.attribution !== 'unattributed');
  const unattributed = safeChanges.filter(c => c && c.attribution === 'unattributed');

  const groupByArtifactNode = list => {
    const map = new Map();
    for (const ch of list) {
      const p = String(ch.path || ch.relPath || '').replace(/\\/g, '/');
      const segs = p.split('/').filter(Boolean);
      const groupTitle = segs[0] === 'artifacts'
        ? `制品层：${segs[1] || '通用'}`
        : (['packages', 'skills', 'scripts', 'src'].includes(segs[0]) ? '源码与技能实现' : '业务样表与说明文件');
      if (!map.has(groupTitle)) map.set(groupTitle, []);
      map.get(groupTitle).push(ch);
    }
    return [...map.entries()];
  };

  const renderDiffGroup = (heading, items, tone) => {
    if (items.length === 0) return;
    const gBox = mk('div', null, 'st-txn-diff-group');
    gBox.append(mk('div', `${heading} (${items.length})`, 'st-muted-xs'));
    for (const [nodeGroup, subItems] of groupByArtifactNode(items)) {
      const subLbl = mk('div', null, 'st-focus-title-row');
      subLbl.append(badge(nodeGroup, tone));
      gBox.append(subLbl);
      for (const ch of subItems) {
        const p = String(ch.path || ch.relPath || '未知文件');
        const op = ch.kind === 'created' || ch.op === 'add' ? '新增' : (ch.kind === 'deleted' || ch.op === 'delete' ? '删除' : '修改');
        const row = mk('div', null, 'st-txn-diff-row');
        row.setAttribute('data-diff-path', p);
        row.append(
          badge(op, op === '删除' ? 'rose' : (op === '新增' ? 'emerald' : 'indigo')),
          mk('span', humanizeDocumentBaseTitle(p, '') || p, 'st-primary-title'),
          mk('span', p, 'st-muted-xs'),
        );
        gBox.append(row);
      }
    }
    diffCard.append(gBox);
  };

  renderDiffGroup('智能体写入', attributed, 'indigo');
  renderDiffGroup('归属不明（疑似并发外部改动）', unattributed, 'amber');

  const actionFeedback = txnId ? dlg.txnActionMsgById?.[txnId] : null;
  if (actionFeedback) {
    diffCard.append(mk('div', actionFeedback.message, actionFeedback.isError ? 'st-wb-inline-error' : 'st-muted-xs'));
  }

  if (txnId && !extraMeta.confirmed && !extraMeta.discarded) {
    const dActs = mk('div', null, 'st-graph-controls');
    dActs.append(
      testBtn('确认采纳', `txn-confirm-btn-${txnId}`, 'st-btn st-btn-emerald st-btn-xs', async () => {
        if (typeof apiPost !== 'function' || !writable) return;
        try {
          await apiPost('/api/studio/txn/confirm', {
            repo: curRepoId,
            txnId,
            approveReviews: true,
          });
          dlg.txnActionMsgById[txnId] = { message: '已确认采纳本次修订并解除待确认门禁。', isError: false };
          if (typeof apiJson === 'function') {
            dlg.txnsByRepo[curRepoId] = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => dlg.txnsByRepo[curRepoId]);
          }
          await opts.onRefreshEnvAndRail?.();
          opts.onSessionsChanged?.();
          onToast?.('已确认采纳修订事务', { tone: 'emerald' });
          rerenderDialogue();
        } catch (err) {
          dlg.txnActionMsgById[txnId] = { message: err?.message || '确认采纳失败', isError: true };
          onToast?.(dlg.txnActionMsgById[txnId].message, { tone: 'warn' });
          rerenderDialogue();
        }
      }, !writable),
      testBtn('放弃修订', `txn-discard-btn-${txnId}`, 'st-btn st-btn-xs', async () => {
        if (typeof apiPost !== 'function' || !writable) return;
        try {
          await apiPost('/api/studio/txn/discard', {
            repo: curRepoId,
            txnId,
          });
          dlg.txnActionMsgById[txnId] = { message: '已按前像原子放弃修订并恢复原文件。', isError: false };
          if (typeof apiJson === 'function') {
            dlg.txnsByRepo[curRepoId] = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => dlg.txnsByRepo[curRepoId]);
          }
          await opts.onRefreshEnvAndRail?.();
          opts.onSessionsChanged?.();
          onToast?.('已放弃本次修订', { tone: 'emerald' });
          rerenderDialogue();
        } catch (err) {
          const { status, code } = extractErrorCodeAndStatus(err);
          const isSuperseded = status === 409 || code === 'ROLLBACK_SUPERSEDED';
          const msg = isSuperseded
            ? '目标文件已被后续修订覆盖（409 ROLLBACK_SUPERSEDED），已保护最新改动未被回滚覆盖，请核对最新变更后再处理。'
            : (err?.message || '放弃修订失败');
          dlg.txnActionMsgById[txnId] = { message: msg, isError: true };
          onToast?.(msg, { tone: 'warn' });
          rerenderDialogue();
        }
      }, !writable),
    );
    diffCard.append(dActs);
  }
  return diffCard;
}
