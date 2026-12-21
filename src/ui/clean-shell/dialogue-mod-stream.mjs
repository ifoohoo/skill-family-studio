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
// 对话消息流、空态着陆引导、流式增量块、权限授权续跑与待确认事务卡片

import { StreamingBlockRenderer } from '../rich-content-sanitized-mount.mjs';
import { createResilientEventSource } from '../tri-shell-state.mjs';
import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import {
  ensureCleanShellState,
  formatStudioHostLabel,
} from './state-and-tree.mjs';
import { renderTxnDiffCard } from './dialogue-mod-session-topbar.mjs';
import { renderReviewReceiptArchiveCard } from './dialogue-review-and-compact.mjs';
import {
  extractInlineArtifactDraftFromText,
  isPlanRestrictionReply,
  renderDialogueArtifactDraftCard,
  renderPlanRestrictedRecoveryCard,
} from './dialogue-mod-draft-card.mjs';
import { renderRepoBusinessThemeSummary } from './dialogue-mod-theme-summary.mjs';
import { hydrateSessionTurnsFromPayload, resolveEmptyTurnFallback, resolveTurnStatusBadge } from './state-tree-session-packs.mjs';

function formatOtherSessionTitle(pItem) {
  const raw = String(pItem?.sessionTitle || '').trim();
  if (raw && !/^(?:exp|sess|txn|run|turn)-[a-z0-9_-]{6,}$/i.test(raw)) return raw;
  const created = pItem?.createdAt ? new Date(pItem.createdAt) : null;
  if (created && !Number.isNaN(created.getTime())) {
    const pad2 = n => String(n).padStart(2, '0');
    return `历史协作会话（${pad2(created.getMonth() + 1)}-${pad2(created.getDate())} ${pad2(created.getHours())}:${pad2(created.getMinutes())}）`;
  }
  return '历史协作会话';
}

export function renderDialogueStreamSection(doc, {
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
  onOpenTab,
  onEnableUiPack,
  rerenderDialogue,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const openTab = typeof onOpenTab === 'function' ? onOpenTab : opts?.onOpenTab;

  const streamEl = mk('div', null, 'acp-stream clean-dialogue-stream');
  streamEl.setAttribute('data-preserve-scroll', 'clean-dialogue-stream');
  streamEl.addEventListener?.('scroll', () => {
    try {
      const distFromBottom = Number(streamEl.scrollHeight || 0) - Number(streamEl.scrollTop || 0) - Number(streamEl.clientHeight || 0);
      if (distFromBottom > 60) dlg._userScrolledUp = true;
      else if (distFromBottom <= 24) dlg._userScrolledUp = false;
    } catch {}
  });

  const shownTxnIds = new Set();

  if (turns.length === 0) {
    const emptyBox = mk('div', null, `st-card clean-dialogue-empty${isReadinessBannerExpandedNow ? ' is-compact-welcome' : ''}`);
    const allHumanReviewItems = (snap?.reviewItems || []).filter(it => it && !it.isMachineContract && it.reviewScope !== 'reference' && !it.isTestSpec);
    const baselineReviewCount = allHumanReviewItems.filter(it => it.reviewScope === 'baseline').length;
    const referenceSpecCount = (snap?.reviewItems || []).filter(it => it && (it.reviewScope === 'reference' || it.isTestSpec)).length;
    const reviewItemsForLanding = allHumanReviewItems.filter(it => it.reviewScope !== 'baseline');
    const decidedReviewCount = reviewItemsForLanding.filter(it => {
      const tk = String(it.target || it.uid || '').trim();
      const qk = curRepoId && tk && !tk.startsWith('repo:') ? `repo:${curRepoId}:${tk}` : tk;
      const st = opts?.getEffectiveStatus?.(tk, curRepoId)
        || state?.decisions?.[qk]?.status
        || state?.decisions?.[tk]?.status;
      return st === 'approved' || st === 'deferred';
    }).length;
    if (isUnconfigured) {
      emptyBox.append(
        mk('strong', '原文件只读浏览模式'),
        mk(
          'p',
          writable
            ? '您可以直接输入业务目标，或点击「从文档提取需求」先试跑预览；在您明确确认写入前，不会改动原文件夹。'
            : '当前处于只读浏览模式，可浏览目录文件清单与内容，暂不可发起对话或写入草稿。',
          'st-muted-xs',
        ),
      );
    } else if (reviewItemsForLanding.length > 0 && decidedReviewCount < reviewItemsForLanding.length) {
      const catCounts = new Map();
      for (const it of reviewItemsForLanding) {
        const k = it.typeLabel || '方案文档';
        catCounts.set(k, (catCounts.get(k) || 0) + 1);
      }
      const summaryChips = [...catCounts.entries()].map(([k, n]) => `${k} ${n} 篇`).join(' / ');
      const baselineSuffix = baselineReviewCount > 0
        ? `（另有 ${baselineReviewCount} 篇已归档的历史版本文档${referenceSpecCount > 0 ? `，以及 ${referenceSpecCount} 篇测试与接口参考文档` : ''}，无需重复审阅）`
        : '';
      emptyBox.setAttribute('data-testid', 'mature-project-review-landing-card');
      const mHead = mk('div', null, 'st-focus-card-head');
      mHead.append(
        mk('strong', baselineReviewCount > 0
          ? `本轮有 ${reviewItemsForLanding.length} 篇新增/变更方案文档待审阅`
          : `当前项目已有 ${reviewItemsForLanding.length} 篇方案文档待审阅`),
        badge(`已审 ${decidedReviewCount}/${reviewItemsForLanding.length}`, 'indigo'),
      );
      emptyBox.append(
        mHead,
        mk(
          'p',
          writable
            ? `本轮待审范围：${summaryChips}${baselineSuffix}。完成本轮审阅确认后即可进入开发与后续步骤，也可以直接点击下方业务主题，或展开「项目文件」键入 @ 与智能体探讨。`
            : `当前处于只读浏览模式（本轮待审：${summaryChips}${baselineSuffix}）。可逐篇阅读方案并记录修改意见，原项目文件保持只读不做改动。`,
          'st-muted-xs',
        ),
      );
      if (typeof openTab === 'function') {
        const ctaRow = mk('div', null, 'st-graph-controls');
        ctaRow.append(
          testBtn('开始逐篇审阅 ›', 'landing-open-review-btn', 'st-btn st-btn-xs', () => {
            ensureCleanShellState(state).requirements.subView = 'review';
            openTab('requirements');
          }),
          testBtn('查看需求清单', 'landing-open-req-list-btn', 'st-btn st-btn-xs', () => {
            ensureCleanShellState(state).requirements.subView = 'ledger';
            openTab('requirements');
          }),
        );
        emptyBox.append(ctaRow);
      }
    } else if (isReadinessBannerExpandedNow) {
      emptyBox.append(
        mk('strong', `当前项目：${curRepoName}`),
        mk('span', '直接用大白话描述目标或调整建议，也可键入 @ 引用项目文件开始对话。', 'st-muted-xs'),
      );
    } else {
      emptyBox.append(
        mk('strong', `当前项目：${curRepoName}`),
        mk('p', '直接用大白话描述您的目标、方案调整建议或分析问题；也可以点击下方业务主题，或在输入框键入 @ 引用项目资料进入对话。', 'st-muted-xs'),
      );
    }
    if (!isUnconfigured) {
      const themeSummaryEl = renderRepoBusinessThemeSummary(doc, {
        snap,
        curRepoName,
        writable,
        onPickTheme: item => {
          if (!writable || !item?.title) return;
          dlg.composerText = `我想围绕「${item.title}」调整现有方案：`;
          rerenderDialogue();
          const focusComposer = () => {
            const input = doc.querySelector?.('[data-testid="clean-acp-composer-input"]');
            if (input && typeof input.focus === 'function') {
              input.focus();
              if (typeof input.setSelectionRange === 'function') {
                const len = String(input.value || '').length;
                try { input.setSelectionRange(len, len); } catch {}
              }
            }
          };
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusComposer);
          else focusComposer();
        },
      });
      if (themeSummaryEl) emptyBox.append(themeSummaryEl);
    }
    streamEl.append(emptyBox);
  } else {
    const txnCardCtx = { dlg, opts, curRepoId, writable, apiJson, apiPost, onToast, rerenderDialogue };
    turns.forEach((turn, idx) => {
      const msgCard = mk('div', null, `st-focus-subpanel acp-turn is-${turn.role || 'assistant'}`);
      const headRow = mk('div', null, 'st-focus-card-head');
      const turnLeft = mk('div', null, 'st-graph-controls');
      turnLeft.append(mk('strong', turn.role === 'user' ? '我' : '智能体'));
      if (turn.role === 'assistant' && turn.hostId) {
        turnLeft.append(badge(formatStudioHostLabel(turn.hostId), 'indigo'));
      }
      const elapsedSec = turn.isStreaming && turn.startedAt
        ? Math.max(0.3, (Date.now() - turn.startedAt) / 1000).toFixed(1)
        : (turn.thoughtSeconds || '0.4');
      if (turn.role !== 'user') {
        const stBadge = resolveTurnStatusBadge(turn, elapsedSec);
        const stBadgeEl = badge(stBadge.text, stBadge.tone);
        stBadgeEl.setAttribute('data-clean-stream-badge', turn.id);
        headRow.append(turnLeft, stBadgeEl);
      } else {
        headRow.append(turnLeft);
      }
      msgCard.append(headRow);
      if (turn.thought || (turn.role === 'assistant' && turn.isStreaming)) {
        const thDet = mk('details', null, 'clean-thought-fold');
        thDet.setAttribute('data-preserve-key', `thought:${turn.id}`);
        if (turn.isStreaming) {
          thDet.open = true;
        }
        const thSum = mk('summary', turn.isStreaming ? `思考过程 (已耗时 ${elapsedSec}s)` : `思考过程 (${elapsedSec}s)`);
        thSum.setAttribute('data-clean-thought-summary', turn.id);
        thDet.append(thSum);
        const thBody = mk('div', turn.thought || '正在连接执行引擎并实时生成思路摘要…', 'st-muted-xs');
        thBody.setAttribute('data-clean-thought-body', turn.id);
        thDet.append(thBody);
        msgCard.append(thDet);
      }
      const bodyHost = mk('div', null, 'st-md-prose');
      if (turn.role === 'user') {
        bodyHost.textContent = turn.text || '';
      } else {
        let renderer = dlg.turnRenderers.get(turn.id);
        if (!renderer || renderer.container !== bodyHost) {
          renderer = new StreamingBlockRenderer(bodyHost, {
            doc,
            turnId: turn.id,
            scrollContainer: streamEl,
            uiPacks: state.v8?.uiPacks || {},
            onEnablePack: onEnableUiPack,
          });
          dlg.turnRenderers.set(turn.id, renderer);
        }
        if (!turn.isStreaming && !String(turn.text || '').trim()) {
          const fallbackText = resolveEmptyTurnFallback(turn);
          if (fallbackText) turn.text = fallbackText;
        }
        let displayText = turn.text || '';
        if (!turn.isStreaming && (displayText.includes('```studio-artifact-draft') || displayText.includes('```studio-tail'))) {
          displayText = displayText
            .replace(/```(?:studio-artifact-draft|studio-tail)[ \t]*\r?\n[\s\S]*?```[ \t]*\r?\n?/gi, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        }
        renderer.update(displayText, { isFinal: !turn.isStreaming });
      }
      msgCard.append(bodyHost);

      const rawTurnChanges = Array.isArray(turn.changes) && turn.changes.length > 0
        ? turn.changes
        : (Array.isArray(turn.fileDiffs) ? turn.fileDiffs : []);
      if (turn.role === 'assistant' && !turn.isStreaming && rawTurnChanges.length > 0 && turn.txnStatus !== 'no_changes') {
        if (turn.txnId) shownTxnIds.add(turn.txnId);
        const diffEl = renderTxnDiffCard(doc, txnCardCtx, turn.txnId, rawTurnChanges, {
          confirmed: turn.txnStatus === 'confirmed',
          discarded: turn.txnStatus === 'discarded',
          txnStatus: turn.txnStatus,
        });
        if (diffEl) msgCard.append(diffEl);
      } else if (turn.txnId && turn.txnStatus === 'no_changes') {
        shownTxnIds.add(turn.txnId);
      }

      if (turn.role === 'assistant' && !turn.isStreaming) {
        if (!turn.artifactDraft && turn.text) {
          const parsedDraft = extractInlineArtifactDraftFromText(turn.text);
          if (parsedDraft) turn.artifactDraft = parsedDraft;
        }
        if (turn.artifactDraft) {
          const draftCard = renderDialogueArtifactDraftCard(doc, {
            state,
            turn,
            dlg,
            curRepoId,
            writable,
            apiPost,
            onToast,
            opts,
            rerenderDialogue,
          });
          if (draftCard) msgCard.append(draftCard);
        }
        const receiptArchiveCard = renderReviewReceiptArchiveCard(doc, {
          state,
          dlg,
          curRepoId,
          writable,
          activeMeta: dlg.activeSessionMetaByRepo?.[curRepoId] || {},
          apiPost,
          onToast,
          opts,
          rerenderDialogue,
        }, turn);
        if (receiptArchiveCard) msgCard.append(receiptArchiveCard);
        if (isPlanRestrictionReply(turn)) {
          msgCard.append(renderPlanRestrictedRecoveryCard(doc, {
            turn,
            turns,
            idx,
            dlg,
            writable,
            triggerRetryExec: async promptText => {
              await dlg._triggerDialogueSend?.(promptText, { dispatchTier: 'exec', toolProfile: 'doc_edit' });
            },
            rerenderDialogue,
          }));
        }
      }

      if (turn.role === 'assistant' && !turn.isStreaming && turn.stopReason === 'permission_denied') {
        const authCard = mk('div', null, 'st-notice-banner is-warn st-session-auth-card');
        authCard.setAttribute('data-testid', 'session-permission-denied-card');
        const deniedList = Array.isArray(turn.permissionDenials) && turn.permissionDenials.length > 0
          ? turn.permissionDenials.map(d => String(d?.toolName || '受限工具')).filter(Boolean).join('、')
          : '';
        authCard.append(
          mk('span', `该步骤触及只读/沙箱权限边界（permission_denied${deniedList ? `：${deniedList}` : ''}），经您确认后可授权续跑或改问只读分析问题：`),
          (() => {
            const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || {};
            const origToolProfile = turn.toolProfile;
            const reviewGateBlocked = Boolean(
              computeActiveReviewGateState(state, state?.snap || null, curRepoId).blocked,
            );
            const isReadonlyOrMissingProfile = !origToolProfile || origToolProfile === 'readonly';
            const continueProfile = origToolProfile === 'doc_edit'
              ? 'doc_edit'
              : (origToolProfile === 'code_and_test'
                ? 'code_and_test'
                : (reviewGateBlocked ? 'doc_edit' : 'code_and_test'));
            const authBtnLabel = (isReadonlyOrMissingProfile && reviewGateBlocked)
              ? '授权文档修订并续跑'
              : '授权并续跑';
            const authBtn = testBtn(authBtnLabel, 'session-authorize-continue-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
              if (typeof apiPost !== 'function' || !writable || dlg.streamingActive) return;
              dlg.streamingActive = true;
              rerenderDialogue();
              try {
                const cont = await apiPost('/api/studio/sessions/authorize-continue', {
                  repo: curRepoId,
                  sessionId: turn.serverSessionId || dlg.activeSessionId || curRepoId,
                  parentTxnId: turn.txnId || undefined,
                  turnId: turn.runId || turn.turnId,
                  toolProfile: continueProfile,
                  anchor: activeMeta?.anchor,
                  hostId: turn.hostId || activeHostId || 'auto',
                });
                turn.stopReason = 'authorized_continued';
                if (cont?.streamUrl && typeof EventSource !== 'undefined') {
                  const authStreamSeq = (dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1);
                  if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
                  const contNowMs = Date.now();
                  const contTurn = {
                    id: `a-auth-${contNowMs}`,
                    role: 'assistant',
                    thought: '已获用户授权，继续执行受控步骤…',
                    startedAt: contNowMs,
                    thoughtSeconds: '0.3',
                    text: '',
                    toolProfile: continueProfile,
                    runId: cont.runId || null,
                    isStreaming: true,
                    serverSessionId: cont.sessionId || dlg.activeSessionId,
                    hostId: cont.hostId || turn.hostId,
                  };
                  turns.push(contTurn);
                  startStreamTicker(contTurn, authStreamSeq);
                  rerenderDialogue();
                  const es = createResilientEventSource(cont.streamUrl, {
                    events: {
                      thought_delta(ev) {
                        if (dlg.streamSeq !== authStreamSeq) return;
                        try {
                          const d = JSON.parse(ev.data || '{}');
                          contTurn.thought = `${contTurn.thought}${d.delta || ''}`;
                          const thEl = host.querySelector?.(`[data-clean-thought-body="${contTurn.id}"]`);
                          if (thEl) thEl.textContent = contTurn.thought;
                        } catch {}
                      },
                      message_delta(ev) {
                        if (dlg.streamSeq !== authStreamSeq) return;
                        try {
                          const d = JSON.parse(ev.data || '{}');
                          contTurn.text = `${contTurn.text}${d.delta || ''}`;
                          dlg.turnRenderers.get(contTurn.id)?.update(contTurn.text, { isFinal: false });
                        } catch {}
                      },
                      turn_complete(ev) {
                        if (dlg.streamSeq !== authStreamSeq) return;
                        try {
                          const d = JSON.parse(ev.data || '{}');
                          if (d.txnId) contTurn.txnId = d.txnId;
                          if (Array.isArray(d.changes)) contTurn.changes = d.changes;
                          if (d.usage) contTurn.usage = d.usage;
                          if (d.stopReason) contTurn.stopReason = d.stopReason;
                          if (d.artifactDraft) contTurn.artifactDraft = d.artifactDraft;
                          if (Array.isArray(d.permissionDenials)) contTurn.permissionDenials = d.permissionDenials;
                          if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                            const curTxt = String(contTurn.text || '').trim();
                            const nextTxt = d.assistantText.trim();
                            if (!curTxt || (nextTxt.startsWith(curTxt) && nextTxt.length > curTxt.length)) {
                              contTurn.text = nextTxt;
                            }
                          }
                        } catch {}
                        if (!String(contTurn.text || '').trim()) {
                          const fallbackText = resolveEmptyTurnFallback(contTurn);
                          if (fallbackText) contTurn.text = fallbackText;
                        }
                        if (!contTurn.artifactDraft && contTurn.text) {
                          const parsedDraft = extractInlineArtifactDraftFromText(contTurn.text);
                          if (parsedDraft) contTurn.artifactDraft = parsedDraft;
                        }
                        if (dlg.eventSource === es) dlg.eventSource = null;
                        clearStreamTicker();
                        if (contTurn.startedAt) {
                          contTurn.thoughtSeconds = Math.max(0.3, (Date.now() - contTurn.startedAt) / 1000).toFixed(1);
                        }
                        dlg.streamingActive = false;
                        contTurn.isStreaming = false;
                        opts.onSessionsChanged?.();
                        rerenderDialogue();
                      },
                    },
                    onReconnecting({ attempt, maxRetries }) {
                      if (dlg.streamSeq !== authStreamSeq) return;
                      onToast?.(`流式连接暂时中断，正在自动续连（第 ${attempt}/${maxRetries} 次）…`, { tone: 'zinc', durationMs: 2200 });
                    },
                    onReconnected() {
                      if (dlg.streamSeq !== authStreamSeq) return;
                      onToast?.('授权续跑流式连接已恢复', { tone: 'emerald', durationMs: 2000 });
                    },
                    onExhausted() {
                      if (dlg.streamSeq !== authStreamSeq) return;
                      if (dlg.eventSource === es) dlg.eventSource = null;
                      clearStreamTicker();
                      if (contTurn.startedAt) {
                        contTurn.thoughtSeconds = Math.max(0.3, (Date.now() - contTurn.startedAt) / 1000).toFixed(1);
                      }
                      dlg.streamingActive = false;
                      contTurn.isStreaming = false;
                      if (!contTurn.text) contTurn.text = '流式通道多次重连未恢复，已保留既有状态。';
                      onToast?.('流式连接中断且自动续连已达上限，已保留既有内容', { tone: 'warn' });
                      rerenderDialogue();
                    },
                  });
                  dlg.eventSource = es;
                  return;
                }
                dlg.streamingActive = false;
                onToast?.('已授权并续跑完成', { tone: 'emerald' });
                opts.onSessionsChanged?.();
                rerenderDialogue();
              } catch (err) {
                dlg.streamingActive = false;
                onToast?.(err?.message || '授权续跑失败', { tone: 'warn' });
                rerenderDialogue();
              }
            }, !writable || Boolean(dlg.streamingActive));
            authBtn.setAttribute('data-dispatch', 'exec');
            return authBtn;
          })(),
        );
        msgCard.append(authCard);
      }

      if (turn.role === 'assistant' && !turn.isStreaming) {
        const foot = mk('div', null, 'st-focus-title-row');
        const forkTurnBtn = testBtn('从本轮分叉对话', `clean-acp-fork-btn-${idx}`, 'st-btn st-btn-xs', async () => {
          if (typeof apiPost !== 'function') return;
          const forked = await apiPost('/api/studio/sessions/fork', {
            repo: curRepoId,
            sessionId: turn.serverSessionId || dlg.activeSessionId || curRepoId,
            fromTurnIndex: Number.isInteger(turn.serverTurnIndex) ? turn.serverTurnIndex : idx,
          }).catch(() => null);
          if (forked?.sessionId) {
            dlg.activeSessionId = forked.sessionId;
            dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
          }
          opts.onSessionsChanged?.();
          onToast?.('已从当前轮次原地分叉新会话（原记录零修改）', { tone: 'emerald' });
          rerenderDialogue();
        });
        forkTurnBtn.setAttribute('data-dispatch', 'think');
        foot.append(forkTurnBtn);
        msgCard.append(foot);
      }
      streamEl.append(msgCard);
    });
  }

  const pendingCtx = { dlg, opts, curRepoId, writable, apiJson, apiPost, onToast, rerenderDialogue };
  const curSessionId = String(dlg.activeSessionId || dlg.activeSessionByRepo?.[curRepoId] || '').trim();
  const currentSessionPending = [];
  const otherSessionPending = [];
  for (const pItem of pendingTxnItems) {
    if (!pItem?.txnId || shownTxnIds.has(pItem.txnId)) continue;
    if (pItem.sessionId && curSessionId && pItem.sessionId !== curSessionId) otherSessionPending.push(pItem);
    else currentSessionPending.push(pItem);
  }
  const renderPendingTxn = pItem => {
    const pChanges = (pItem.paths || []).map(p => ({ path: p, kind: 'modified', attribution: 'attributed' }));
    return renderTxnDiffCard(doc, pendingCtx, pItem.txnId, pChanges);
  };
  for (const pItem of currentSessionPending) {
    const diffEl = renderPendingTxn(pItem);
    if (diffEl) streamEl.append(diffEl);
  }
  if (otherSessionPending.length > 0) {
    const fold = mk('details', null, 'st-page-diagnostics-fold');
    fold.setAttribute('data-testid', 'other-sessions-pending-confirm-fold');
    fold.setAttribute('data-preserve-key', 'other-sessions-pending-confirm-fold');
    fold.append(mk('summary', `其他会话还有 ${otherSessionPending.length} 项待确认修订（点击展开处理）`));
    const stack = mk('div', null, 'st-wb-section-stack');
    for (const pItem of otherSessionPending) {
      const itemBox = mk('div', null, 'st-focus-stack');
      const titleRow = mk('div', null, 'st-focus-card-head');
      titleRow.append(mk('strong', formatOtherSessionTitle(pItem), 'st-muted-xs'));
      if (pItem.sessionId && typeof apiJson === 'function') {
        titleRow.append(testBtn('切到来源会话', `other-session-jump-btn-${pItem.txnId}`, 'st-btn st-btn-xs', async () => {
          try {
            const detail = await apiJson(`/api/studio/sessions/${encodeURIComponent(pItem.sessionId)}?repo=${encodeURIComponent(curRepoId)}`);
            const sessObj = detail?.session || detail;
            if (!sessObj) return;
            dlg.activeSessionId = pItem.sessionId;
            dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
            dlg.activeSessionByRepo[curRepoId] = pItem.sessionId;
            dlg.turnsByRepo = dlg.turnsByRepo || {};
            dlg.turnsByRepo[curRepoId] = hydrateSessionTurnsFromPayload(sessObj);
            dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
            dlg.activeSessionMetaByRepo[curRepoId] = sessObj;
            rerenderDialogue?.();
          } catch (err) {
            onToast?.(err?.message || '切换来源会话失败', { tone: 'warn' });
          }
        }));
      }
      itemBox.append(titleRow);
      const diffEl = renderPendingTxn(pItem);
      if (diffEl) itemBox.append(diffEl);
      stack.append(itemBox);
    }
    fold.append(stack);
    streamEl.append(fold);
  }

  return streamEl;
}
