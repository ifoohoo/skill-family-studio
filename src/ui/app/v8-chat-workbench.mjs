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

import { t, formatList } from '../../i18n.mjs';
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
      el('strong', t('dialogue.host_handoff_check_hostdisplay', { host_display: hostDisplay })),
      (() => {
        const tg = el('button', v8.handoffExpanded ? t('dialogue.collapse_check') : t('dialogue.expand_check_script'), 'pill-btn outlined');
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
        ? (draftScriptList.length ? t('dialogue.workbench_pipeline_with_isolated', { sources: formatList(primaryScriptNames.slice(0, 3)) || pCard.summary || t('dialogue.workbench_pipeline_fallback'), count: draftScriptList.length }) : t('dialogue.workbench_pipeline_base', { sources: formatList(primaryScriptNames.slice(0, 3)) || pCard.summary || t('dialogue.workbench_pipeline_fallback') }))
        : t('dialogue.session_stage_boundary');
      const wbList = Array.isArray(sCard?.workbooks) ? sCard.workbooks : [];
      const wbCount = Number.isFinite(sCard?.workbooksDetected) ? sCard.workbooksDetected : wbList.length;
      const wbNames = formatList(wbList.slice(0, 2).map(w => w?.fileName || w?.relPath).filter(Boolean));
      const sBody = sCard
        ? (sCard.summary || (sCard.hasSensitiveWorkbooks ? (wbNames ? t('dialogue.workbench_sheet_summary_with_names_sensitive', { count: wbCount, names: wbNames }) : t('dialogue.workbench_sheet_summary_sensitive', { count: wbCount })) : (wbNames ? t('dialogue.workbench_sheet_summary_with_names_ready', { count: wbCount, names: wbNames }) : t('dialogue.workbench_sheet_summary_ready', { count: wbCount }))))
        : t('dialogue.x_21_328_row_69_column_read');
      const firstAnchor = (dCard?.anchors || [])[0];
      const dAnchorPath = dCard?.primaryDeliverablePath || firstAnchor?.relPath || firstAnchor?.path || '';
      const dBody = dCard
        ? t('dialogue.workbench_deliverable_anchor', { path: dAnchorPath || t('dialogue.check_tool_regression_sample') })
        : t('dialogue.check_tool_regression_sample');
      const rBody = rCard
        ? t('dialogue.workbench_redlines_locked', { count: (rCard.redlines || []).length, items: (rCard.redlines || []).slice(0, 2).map(x => x.text || x).join('；') || t('dialogue.workbench_redlines_fallback') })
        : t('dialogue.skipped_human_verify_redact_boundary');
      for (const [cid, title, body] of [
        ['handoff-card-pipeline', t('dialogue.pipeline_handoff_source'), pBody],
        ['handoff-card-sheet-probe', t('dialogue.wide_grid_sample'), sBody],
        ['handoff-card-deliverable', t('dialogue.delivery'), dBody],
        ['handoff-card-redlines', t('dialogue.list'), rBody],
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
    const incBtn = el('button', t('dialogue.confirm_mount_settings'), 'pill-btn primary');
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
      showStudioToast(t('dialogue.completed_assistant_handoff_import_current_dialogue_canvas_none'), { tone: 'emerald' });
      appActions.renderTriView();
    });
    bFoot.append(incBtn);
    bench.append(bFoot);
    centerPane.append(bench);
  }

  // Situation A/B clean readiness notice (no fake user bubble!)
  if (isPublishedTrack) {
    centerPane.append(el('div', t('dialogue.current_online_stable_asset_publishedversion_readonly_iteration_workbench_security_revision', { published_version: asset.publishedVersion }), 'slim-banner badge-green'));
  } else if (asset?.draftBaselineReadyNote && (scKey === 'itsm' || scKey === 'travel')) {
    centerPane.append(el('div', asset.draftBaselineReadyNote, 'slim-banner badge-blue'));
  }

  // Center pane header with abort button (hidden in idle!)
  const headBar = el('div', null, 'st-focus-card-head');
  headBar.append(el('strong', appActions.v8Plain(scKey === 'code_review' ? t('dialogue.dialogue_code_security_audit') : t('dialogue.dialogue_revision'))));
  const abortBtn = el('button', t('dialogue.stop_generate'), 'pill-btn badge-red');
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
      msgCard.append(el('strong', t('dialogue.require')), el('div', turn.text || ''));
    } else {
      const assistantIdx = assistantSeq;
      assistantSeq += 1;
      const fold = el('details', null, 'st-thought-fold');
      const thoughtBody = el('div', turn.thought || '');
      thoughtBody.setAttribute('data-turn-thought-body', turn.id);
      fold.append(el('summary', t('dialogue.turn_thoughtseconds_0_5_s', { thought_seconds: turn.thoughtSeconds || '0.5' })), thoughtBody);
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
            el('span', t('dialogue.df_file', { file: df.file })),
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
      const forkBtn = el('button', t('dialogue.round'), 'pill-btn');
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
        showStudioToast(t('dialogue.assistantidx_1_round_session_history_change', { assistant_idx: assistantIdx + 1 }), { tone: 'emerald' });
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
  compTa.placeholder = isPublishedTrack ? t('dialogue.online_stable_readonly_protect_iteration_workbench_supplement_rule') : t('dialogue.supplement_rule_input_managed_file');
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

  const sendBtn = el('button', t('dialogue.send_ui_0170'), 'pill-btn primary');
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
