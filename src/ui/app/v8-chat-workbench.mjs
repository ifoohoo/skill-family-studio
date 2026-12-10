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
// V8 深度双栏工作台主视图：交接核对卡、会话消息流与 @ 文件引用。

import { StreamingBlockRenderer } from '../rich-content-sanitized-mount.mjs';
import {
  callV1ApiWithFallback,
  normalizeAgentHost,
} from '../tri-shell-state.mjs';
import { appActions, el, state } from './state-and-dom.mjs';
import { fetchV1WithCsrf, showStudioToast } from './api-and-feedback.mjs';
import { renderRightPaneCanvas } from './v8-chat-right-pane.mjs';
import { sendAcpChatMessage } from './v8-chat-stream.mjs';

export function renderV8Workbench(host) {
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  const scKey = appActions.getScenarioKey();
  const asset = appActions.getActiveAsset();
  const isPublishedTrack = (scKey === 'itsm' || scKey === 'travel') && asset?.activeTrack === 'published';

  // 在更新 #v8WorkbenchHost 前采集已有 #acpStreamContainer.scrollTop（误差 <= 2px）
  const prevStream = document.getElementById('acpStreamContainer');
  const prevScrollTop = prevStream ? prevStream.scrollTop : 0;

  host.replaceChildren();
  const outer = el('div', null, 'bezel-outer');
  outer.setAttribute('data-testid', 'deep-workbench-three-pane');

  const grid = el('div', null, `two-pane-grid${nav.rightCanvasOpen === false ? ' is-right-collapsed' : ''}`);
  const centerPane = el('section', null, 'pane-col bezel-inner');
  centerPane.setAttribute('data-testid', 'workbench-center-pane');

  // Optional handoff 4-card bench
  if (v8.handoffData && !v8.handoffIncorporated) {
    const hd = v8.handoffData;
    const rc = hd.reconciliationCards || null;
    const hostDisplay = normalizeAgentHost(hd.sourceHost || hd.fromHost);
    const handoffIdVal = hd.handoffId || hd.id;
    const bench = el('div', null, 'inline-context-card');
    bench.setAttribute('data-testid', 'handoff-four-card-bench');
    const bHead = el('div', null, 'st-focus-card-head');
    bHead.append(
      el('strong', `外部宿主交接核对卡 (${hostDisplay})`),
      (() => {
        const tg = el('button', v8.handoffExpanded ? '收起核对明细 ▴' : '展开核对脚本分拣与表结构 ▾', 'pill-btn outlined');
        tg.type = 'button';
        tg.setAttribute('data-testid', 'back-to-handoff-bench-btn');
        tg.addEventListener('click', () => { v8.handoffExpanded = !v8.handoffExpanded; appActions.renderTriView(); });
        return tg;
      })(),
    );
    bench.append(bHead);
    if (v8.handoffExpanded) {
      const cGrid = el('div', null, 'grid-2');
      const pCard = rc?.primaryVsDraftCard;
      const sCard = rc?.sheetHealthAndSurrogateCard;
      const dCard = rc?.deliveryAnchorsCard;
      const rCard = rc?.redlineLocksCard;
      const fmtScriptLabel = s => (typeof s === 'string' ? s : (s?.relPath || s?.name || s?.label || ''));
      const primaryScriptNames = (pCard?.primaryScripts || []).map(fmtScriptLabel).filter(Boolean);
      const draftScriptList = pCard?.draftScripts || pCard?.draftOrLegacyScripts || [];
      const pBody = pCard
        ? `主干：${primaryScriptNames.slice(0, 3).join('、') || pCard.summary || '已提取主干管线'}${draftScriptList.length ? ` | 隔离旧版：${draftScriptList.length} 份` : ''}`
        : '已从原生会话日志提取最近阶段边界';
      const wbList = Array.isArray(sCard?.workbooks) ? sCard.workbooks : [];
      const wbCount = Number.isFinite(sCard?.workbooksDetected) ? sCard.workbooksDetected : wbList.length;
      const wbNames = wbList.slice(0, 2).map(w => w?.fileName || w?.relPath).filter(Boolean).join('、');
      const sBody = sCard
        ? (sCard.summary || `${wbCount} 份数据表${wbNames ? `（${wbNames}）` : ''} | ${sCard.hasSensitiveWorkbooks ? '已识别敏感列并准备脱敏替身' : '脱敏替身与零消耗探针已就绪'}`)
        : '21,328 行 × 69 列（按流式分页读取）';
      const firstAnchor = (dCard?.anchors || [])[0];
      const dAnchorPath = dCard?.primaryDeliverablePath || firstAnchor?.relPath || firstAnchor?.path || '';
      const dBody = dCard
        ? `锚定交付物：${dAnchorPath || '部门核对工具 + 永久回归样本集'}`
        : '部门核对工具 + 永久回归样本集';
      const rBody = rCard
        ? `已锁定 ${(rCard.redlines || []).length} 条红线（${(rCard.redlines || []).slice(0, 2).map(x => x.text || x).join('；') || '不得跳过人工核验与底价脱敏'}）`
        : '不得跳过人工核验与底价脱敏边界';
      for (const [cid, title, body] of [
        ['handoff-card-pipeline', '① 流水线与交接来源', pBody],
        ['handoff-card-sheet-probe', '② 宽表与样本结构', sBody],
        ['handoff-card-deliverable', '③ 目标交付形态', dBody],
        ['handoff-card-redlines', '④ 已带入红线清单', rBody],
      ]) {
        const co = el('div', null, 'bezel-outer');
        const ci = el('div', null, 'bezel-inner');
        ci.setAttribute('data-testid', cid);
        ci.append(el('strong', title), el('div', body, 'st-muted-xs'));
        co.append(ci);
        cGrid.append(co);
      }
      bench.append(cGrid);
    }
    const bFoot = el('div', null, 'st-focus-title-row');
    const incBtn = el('button', '确认接入设置', 'pill-btn primary');
    incBtn.type = 'button';
    incBtn.setAttribute('data-testid', 'handoff-incorporate-btn');
    incBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/handoff/incorporate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ handoffId: handoffIdVal, csrfToken: state.csrfToken || null }),
        },
        () => ({ ok: true, handoffStatus: 'incorporated' }),
      );
      v8.handoffIncorporated = true;
      showStudioToast('已完成外部助手交接导入，当前对话与画布无缝衔接', { tone: 'emerald' });
      appActions.renderTriView();
    });
    bFoot.append(incBtn);
    bench.append(bFoot);
    centerPane.append(bench);
  }

  // Situation A/B clean readiness notice (no fake user bubble!)
  if (isPublishedTrack) {
    centerPane.append(el('div', `当前浏览线上正式版 ${asset.publishedVersion} 只读快照；切回「迭代工作台」即可安全修订。`, 'slim-banner badge-green'));
  } else if (asset?.draftBaselineReadyNote && (scKey === 'itsm' || scKey === 'travel')) {
    centerPane.append(el('div', asset.draftBaselineReadyNote, 'slim-banner badge-blue'));
  }

  // Center pane header with abort button (hidden in idle!)
  const headBar = el('div', null, 'st-focus-card-head');
  headBar.append(el('strong', appActions.v8Plain(scKey === 'code_review' ? '智能协助对话（代码安全审查）' : '智能协助对话与修订')));
  const abortBtn = el('button', '停止生成', 'pill-btn badge-red');
  abortBtn.type = 'button';
  abortBtn.id = 'acpAbortBtn';
  abortBtn.setAttribute('data-testid', 'acp-abort-btn');
  abortBtn.hidden = !v8.acpStreamingActive;
  abortBtn.disabled = !v8.acpStreamingActive;
  if (!v8.acpStreamingActive) abortBtn.classList.add('hidden');
  abortBtn.addEventListener('click', async () => {
    v8.acpStreamingActive = false;
    if (v8.acpPendingSendPromise) {
      await v8.acpPendingSendPromise.catch(() => null);
    }
    if (v8.acpEventSource) {
      try { v8.acpEventSource.close(); } catch {}
      v8.acpEventSource = null;
    }
    await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/explore/abort',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ sessionId: v8.acpActiveSessionId || scKey, runId: v8.acpActiveRunId, csrfToken: state.csrfToken || null }),
      },
      () => ({ ok: true, aborted: true, processGroupQuiescent: true }),
    );
    appActions.renderTriView();
  });
  headBar.append(abortBtn);
  centerPane.append(headBar);

  // Scrollable stream container
  const streamBox = el('div', null, 'acp-stream');
  streamBox.id = 'acpStreamContainer';
  streamBox.setAttribute('data-testid', 'acp-stream-container');
  v8.activeStreamContainerEl = streamBox;

  const turns = appActions.getScenarioTurns(scKey);
  let assistantSeq = 0;
  turns.forEach((turn, idx) => {
    const msgCard = el('div', null, `acp-msg${turn.role === 'user' ? ' is-user' : ''}`);
    msgCard.setAttribute('data-turn-id', turn.id);
    if (turn.role === 'user') {
      msgCard.append(el('strong', '您的要求'), el('div', turn.text || ''));
    } else {
      const assistantIdx = assistantSeq;
      assistantSeq += 1;
      const fold = el('details', null, 'st-thought-fold');
      const thoughtBody = el('div', turn.thought || '');
      thoughtBody.setAttribute('data-turn-thought-body', turn.id);
      fold.append(el('summary', `已思考 ${turn.thoughtSeconds || '0.5'}s`), thoughtBody);
      if (!turn.thought) fold.classList.add('hidden');
      msgCard.append(fold);

      const tRow = el('div', null, 'st-focus-title-row');
      tRow.setAttribute('data-turn-tools', turn.id);
      if (Array.isArray(turn.tools) && turn.tools.length > 0) {
        for (const tl of turn.tools) {
          tRow.append(el('span', `${tl.name} (${tl.target}) | ${tl.status}`, 'st-tool-pill'));
        }
      }
      msgCard.append(tRow);

      const mdHost = el('div', null, 'st-acp-md-body');
      let renderer = v8.turnRenderers.get(turn.id);
      if (!renderer || renderer.container !== mdHost) {
        renderer = new StreamingBlockRenderer(mdHost, {
          doc: document,
          turnId: turn.id,
          scrollContainer: streamBox,
          uiPacks: v8.uiPacks,
          onEnablePack: packId => appActions.handleInstallOrEnablePack(packId),
        });
        v8.turnRenderers.set(turn.id, renderer);
      } else {
        renderer.setUiPacks(v8.uiPacks);
      }
      renderer.update(turn.text || '', { isFinal: !turn.isStreaming });
      msgCard.append(mdHost);

      const footRow = el('div', null, 'st-focus-title-row');
      footRow.setAttribute('data-turn-foot', turn.id);
      if (Array.isArray(turn.diffs)) {
        for (const df of turn.diffs) {
          const dChip = el('button', null, 'diff-chip tabular');
          dChip.type = 'button';
          dChip.setAttribute('data-testid', `acp-diff-chip-${df.fileId}`);
          dChip.append(
            el('span', `建议补丁: ${df.file}`),
            el('span', `+${df.added}`, 'diff-chip-add'),
            el('span', `-${df.removed}`, 'diff-chip-del'),
          );
          dChip.addEventListener('click', () => {
            nav.rightTab = 'diff';
            nav.rightCanvasOpen = true;
            appActions.renderTriView();
          });
          footRow.append(dChip);
        }
      }
      const forkBtn = el('button', '撤回本轮重跑', 'pill-btn');
      forkBtn.type = 'button';
      forkBtn.setAttribute('data-testid', `acp-fork-btn-${assistantIdx}`);
      forkBtn.addEventListener('click', async () => {
        const targetSess = turn.serverSessionId || v8.acpActiveSessionId || scKey;
        const targetTurnIdx = Number.isInteger(turn.serverTurnIndex) ? turn.serverTurnIndex : assistantIdx;
        await callV1ApiWithFallback(
          fetchV1WithCsrf,
          '/api/studio/explore/fork',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({ sessionId: targetSess, fromTurnIndex: targetTurnIdx, csrfToken: state.csrfToken || null }),
          },
          () => ({ ok: true, forkedAtTurnIndex: targetTurnIdx }),
        );
        showStudioToast(`已从第 ${assistantIdx + 1} 轮原地分叉新会话（原历史零修改）`, { tone: 'emerald' });
      });
      footRow.append(forkBtn);
      msgCard.append(footRow);
      void idx;
    }
    streamBox.append(msgCard);
  });

  centerPane.append(streamBox);

  // @ mentions popover (persistent host updated in place so composer never loses focus)
  const mentionsHost = el('div');
  mentionsHost.id = 'acpMentionsPopoverHost';
  centerPane.append(mentionsHost);

  const compWrap = el('div', null, 'st-focus-chat-input-row');
  const compTa = el('textarea', null, 'launcher-textarea');
  compTa.id = 'acpComposerInput';
  compTa.setAttribute('data-testid', 'acp-composer-input');
  compTa.placeholder = isPublishedTrack ? '线上正式版只读保护中，切至迭代工作台后可补充规则…' : '补充规则或输入 @ 引用受管文件…';
  compTa.value = v8.acpComposerText || '';
  compTa.disabled = isPublishedTrack;

  const syncLegacyMentionsInPlace = () => {
    mentionsHost.replaceChildren();
    if (!v8.acpMentionsOpen) return;
    const mPop = el('div', null, 'mentions-pop');
    mPop.setAttribute('data-testid', 'acp-mentions-popover');
    for (const m of v8.acpMentionsList) {
      const mb = el('button', `${m.label} (${m.badge})`, 'st-focus-adv-item');
      mb.type = 'button';
      mb.addEventListener('click', () => {
        const nextVal = `${compTa.value || v8.acpComposerText || ''}@${m.relPath} `;
        v8.acpComposerText = nextVal;
        compTa.value = nextVal;
        v8.acpMentionsOpen = false;
        syncLegacyMentionsInPlace();
        try { compTa.focus({ preventScroll: true }); } catch {}
      });
      mPop.append(mb);
    }
    mentionsHost.append(mPop);
  };
  syncLegacyMentionsInPlace();

  compTa.addEventListener('input', async () => {
    v8.acpComposerText = compTa.value;
    if (compTa.value.endsWith('@')) {
      const mRes = await callV1ApiWithFallback(
        fetchV1WithCsrf,
        `/api/studio/explore/mentions?q=${encodeURIComponent('')}`,
        { method: 'GET' },
        () => ({ ok: true, items: v8.acpMentionsList }),
      ).catch(() => null);
      if (Array.isArray(mRes?.data?.items)) v8.acpMentionsList = mRes.data.items;
      v8.acpMentionsOpen = true;
      syncLegacyMentionsInPlace();
    } else if (v8.acpMentionsOpen && !compTa.value.includes('@')) {
      v8.acpMentionsOpen = false;
      syncLegacyMentionsInPlace();
    }
  });

  const sendBtn = el('button', '发送', 'pill-btn primary');
  sendBtn.type = 'button';
  sendBtn.id = 'acpSendBtn';
  sendBtn.setAttribute('data-testid', 'acp-send-btn');
  sendBtn.disabled = isPublishedTrack;
  sendBtn.addEventListener('click', () => { void sendAcpChatMessage(); });
  compWrap.append(compTa, sendBtn);
  centerPane.append(compWrap);

  grid.append(centerPane);
  if (nav.rightCanvasOpen !== false) {
    renderRightPaneCanvas(grid);
  }
  outer.append(grid);
  host.append(outer);

  if (prevScrollTop > 0) {
    const restoreScroll = () => { streamBox.scrollTop = prevScrollTop; };
    restoreScroll();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreScroll);
  }
}
