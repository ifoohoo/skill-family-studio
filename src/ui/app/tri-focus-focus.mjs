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
// 聚焦向导视图与后台双检流水线 SSE 交互逻辑。

import { openDailySkillpackExportModal } from '../daily-run-ui.mjs';
import {
  createInitialFocusState,
  mountFocusStepper,
  mountFocusWizardView,
} from '../focus-wizard-ui.mjs';
import {
  callV1ApiWithFallback,
  computeForwardImpactClosure,
  createResilientEventSource,
  discardSliceDraft,
  getArtifactKindLabel,
  switchSliceKindLossless,
} from '../tri-shell-state.mjs';
import { appActions, state } from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  copyTextToClipboard,
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  applyTheaterMilestoneEvent,
  flushUiStateSave,
  getActiveWizardSlice,
  scheduleUiStateSave,
  triFocusHooks,
} from './tri-focus-state.mjs';
import { renderTriShellTopbar, setSecurityTier } from './tri-focus-topbar.mjs';

async function handleSwitchSliceKind(nextKind) {
  if (!state.navState) return;
  const active = getActiveWizardSlice();
  if (!active) return;
  const res = switchSliceKindLossless(state.navState, active.sliceId, nextKind);
  if (!res.ok) {
    showStudioToast(res.error || '切换形态失败', { tone: 'warn' });
    return;
  }
  await flushUiStateSave();
  showStudioToast(`已无损切换为「${getArtifactKindLabel(nextKind)}」，原对话材料与锁定红线完整保留`, { tone: 'emerald' });
  triFocusHooks.renderTriView?.();
}

async function handleDiscardSliceDraft(sliceId) {
  if (!state.navState) return;
  const targetId = sliceId || state.navState.activeWizardSliceId;
  const res = discardSliceDraft(state.navState, targetId, state.baselineSlicesById);
  if (!res.ok) {
    showStudioToast(res.error || '放弃草稿失败', { tone: 'warn' });
    return;
  }
  await flushUiStateSave();
  showStudioToast(`已重置「${res.slice?.displayName || targetId}」的未启用草稿，其余模块完好无损`, { tone: 'emerald' });
  triFocusHooks.renderTriView?.();
}

async function handlePromoteSliceRelease(slice) {
  if (!state.navState || !slice) return;
  const nextVer = slice.verifiedReleaseId === 'v1.0' ? 'v1.1' : (slice.verifiedReleaseId || 'v1.0');
  const impacted = computeForwardImpactClosure(state.navState.wizardBySlice, [slice.sliceId]);
  await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/releases/promote',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({
        sliceId: slice.sliceId,
        releaseId: nextVer,
        csrfToken: state.csrfToken || null,
      }),
    },
    () => ({ ok: true, releaseId: nextVer }),
  );
  slice.verifiedReleaseId = nextVer;
  slice.contractVersion = (slice.contractVersion || 1) + 1;
  slice.draftDirty = false;
  for (const item of impacted) {
    const ds = state.navState.wizardBySlice[item.sliceId];
    if (ds) {
      ds.needsReverify = true;
      ds.reverifyReason = `上游「${slice.displayName}」已发布 ${nextVer}`;
    }
  }
  await flushUiStateSave();
  if (state.navState.dailyRunCursor?.batchProgress?.status === 'running') {
    showStudioToast(`已正式启用 ${nextVer}！日常运行中正在跑批的任务仍锁定旧版本直到完成`, { tone: 'emerald' });
  } else {
    showStudioToast(`已正式启用 ${nextVer}！随时可去「日常运行」干活`, { tone: 'emerald' });
  }
  triFocusHooks.renderTriView?.();
}

async function handleFocusChat({ message, sampleText }) {
  const activeSlice = getActiveWizardSlice();
  state.focusError = null;
  const userTurn = { id: `u-${Date.now()}`, role: 'user', content: message, text: message, createdAt: new Date().toISOString() };
  state.focusChatMessages = [...(state.focusChatMessages || []), userTurn];
  if (activeSlice) {
    activeSlice.chatMessages = [...(activeSlice.chatMessages || []), userTurn];
    activeSlice.chatInput = '';
    activeSlice.draftDirty = true;
  }
  state.focusChatInput = '';
  state.focusChatBusy = true;
  renderFocusView();
  try {
    const hostId = state.envState?.preferredHostId === 'auto'
      ? state.envState?.effectiveHostId
      : state.envState?.preferredHostId;
    const res = await apiJsonWithSilentCsrf('/api/studio/explore/chat', {
      sessionId: activeSlice?.sessionId || state.focusSessionId,
      message,
      sampleText,
      hostId,
    });
    const replyText = res.reply || res.assistantMessage || res.output || '已完成本轮试做。';
    const assistantTurn = { id: `a-${Date.now()}`, role: 'assistant', content: replyText, text: replyText, createdAt: new Date().toISOString() };
    state.focusChatMessages = [...state.focusChatMessages, assistantTurn];
    if (activeSlice) activeSlice.chatMessages = [...activeSlice.chatMessages, assistantTurn];
  } catch (err) {
    state.focusError = err?.message || '试做对话失败';
    state.focusChatMessages = (state.focusChatMessages || []).filter(t => t.id !== userTurn.id);
    if (activeSlice) {
      activeSlice.chatMessages = (activeSlice.chatMessages || []).filter(t => t.id !== userTurn.id);
    }
    if (!String(state.focusChatInput || '').trim()) {
      state.focusChatInput = message;
    }
    if (activeSlice && !String(activeSlice.chatInput || '').trim()) {
      activeSlice.chatInput = message;
    }
    showStudioToast(`试做对话失败（已保留你的输入草稿）：${state.focusError}`, { tone: 'error' });
  } finally {
    state.focusChatBusy = false;
    renderFocusView();
    scheduleUiStateSave();
  }
}

async function handleFocusDistill({ title }) {
  const activeSlice = getActiveWizardSlice();
  state.focusError = null;
  state.focusDistilling = true;
  renderFocusView();
  try {
    const hostId = state.envState?.preferredHostId === 'auto'
      ? state.envState?.effectiveHostId
      : state.envState?.preferredHostId;
    const res = await apiJsonWithSilentCsrf('/api/studio/explore/distill', {
      sessionId: activeSlice?.sessionId || state.focusSessionId,
      title,
      hostId,
    });
    state.focusDistilled = res;
    if (res.title) state.focusSkillTitle = res.title;
    state.focusStep = 'steps';
    if (activeSlice) {
      activeSlice.distilled = res;
      if (res.title) activeSlice.skillTitle = res.title;
      activeSlice.focusStep = 'steps';
      activeSlice.draftDirty = true;
    }
    const [envRes, fresh] = await Promise.all([
      apiJson('/api/studio/env').catch(() => null),
      apiJson('/api/studio/state?refresh=1').catch(() => null),
    ]);
    if (envRes) {
      state.env = envRes;
      state.envState = envRes;
    }
    if (fresh) await appActions.applyEcosystemUpdate(fresh.ecosystem);
    await flushUiStateSave();
    showStudioToast('已把做法提炼成草稿与步骤流', { tone: 'emerald' });
  } catch (err) {
    state.focusError = err?.message || '提炼草稿失败';
  } finally {
    state.focusDistilling = false;
    renderFocusView();
  }
}

async function handleFocusRunPipeline({ stageId, userDecision, sampleText }) {
  const activeSlice = getActiveWizardSlice();
  state.focusError = null;
  state.focusRunningStage = stageId;
  state.focusTechLogs = [];
  const initTheater = {
    draft: { status: 'active', note: '正在整理内容…' },
    deterministic: { status: 'pending', note: '等待格式核检' },
    review: { status: 'pending', note: '等待独立审阅复核', reworking: false },
    ready: { status: 'pending', note: '等待收齐凭证' },
  };
  state.focusTheater = initTheater;
  state.focusLiveBroadcast = '正在启动后台受管制作与双检流水线…';
  if (activeSlice) {
    activeSlice.runningStage = stageId;
    activeSlice.runStatus = 'running';
    activeSlice.theater = initTheater;
    activeSlice.liveBroadcast = state.focusLiveBroadcast;
  }
  renderFocusView();

  try {
    const hostId = state.envState?.preferredHostId === 'auto'
      ? state.envState?.effectiveHostId
      : state.envState?.preferredHostId;
    const started = await apiJsonWithSilentCsrf('/api/studio/pipeline/run', {
      stageId,
      sliceId: activeSlice?.sliceId || null,
      repo: state.repoId,
      hostId,
      userDecision,
      sampleText,
    });
    state.focusJobId = started.jobId;
    if (activeSlice) activeSlice.jobId = started.jobId;
    const streamUrl = started.streamUrl || `/api/studio/pipeline/stream?jobId=${encodeURIComponent(started.jobId)}`;
    if (typeof EventSource !== 'undefined') {
      if (state._focusSse) { try { state._focusSse.close(); } catch {} }
      const es = createResilientEventSource(streamUrl, {
        terminalEvents: ['done'],
        events: {
          milestone: ev => {
            try {
              const d = JSON.parse(ev.data || '{}');
              applyTheaterMilestoneEvent(d);
              if (activeSlice) {
                activeSlice.theater = state.focusTheater;
                activeSlice.liveBroadcast = state.focusLiveBroadcast;
              }
              renderFocusView();
            } catch {}
          },
          log: ev => {
            try {
              const d = JSON.parse(ev.data || '{}');
              const line = d.text || d.line || d.message || '';
              if (line) state.focusTechLogs.push(line);
              if (activeSlice && line) activeSlice.techLogs = [...(activeSlice.techLogs || []), line];
              if (state.focusTechLogExpanded) renderFocusView();
            } catch {}
          },
          decision_card: ev => {
            try {
              const d = JSON.parse(ev.data || '{}');
              state.focusDecisionCard = d.decisionCard || d;
              state.focusStep = 'decision';
              if (activeSlice) {
                activeSlice.decisionCard = state.focusDecisionCard;
                activeSlice.focusStep = 'decision';
              }
              renderFocusView();
            } catch {}
          },
          verification_card: ev => {
            try {
              const d = JSON.parse(ev.data || '{}');
              state.focusVerificationCard = d.verificationCard || d;
              state.focusStep = 'verify';
              if (activeSlice) {
                activeSlice.verificationCard = state.focusVerificationCard;
                activeSlice.focusStep = 'verify';
              }
              renderFocusView();
            } catch {}
          },
          done: async ev => {
            state._focusSse = null;
            state.focusRunningStage = null;
            if (activeSlice) {
              activeSlice.runningStage = null;
              activeSlice.runStatus = 'idle';
            }
            try {
              const d = JSON.parse(ev.data || '{}');
              if (d.tiles) applyTheaterMilestoneEvent({ tiles: d.tiles, message: d.summary || d.message });
              if (d.status === 'failed' || d.ok === false) {
                state.focusError = d.error || d.summary || '流水线检查未通过，请展开技术日志核对。';
              } else {
                if (d.decisionCard) {
                  state.focusDecisionCard = d.decisionCard;
                  state.focusStep = 'decision';
                  if (activeSlice) {
                    activeSlice.decisionCard = d.decisionCard;
                    activeSlice.focusStep = 'decision';
                  }
                } else if (d.verificationCard) {
                  state.focusVerificationCard = d.verificationCard;
                  state.focusStep = 'verify';
                  if (activeSlice) {
                    activeSlice.verificationCard = d.verificationCard;
                    activeSlice.focusStep = 'verify';
                  }
                } else if (d.result || d.activationResult || stageId === 'activate_or_publish') {
                  state.focusActivationResult = d.result || d.activationResult || d;
                  state.focusStep = 'activate';
                  if (activeSlice) {
                    activeSlice.activationResult = state.focusActivationResult;
                    activeSlice.verifiedReleaseId = activeSlice.verifiedReleaseId || 'v1.0';
                    activeSlice.focusStep = 'activate';
                    activeSlice.draftDirty = false;
                  }
                }
                if (typeof document !== 'undefined' && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                  try { new Notification('Skill Family Studio', { body: d.summary || '当前流水线阶段已完成' }); } catch {}
                }
              }
            } catch {}
            await appActions.selectRepo(state.repoId, { skipRender: true, refresh: true }).catch(() => {});
            await flushUiStateSave();
            renderTriShellTopbar();
            renderFocusView();
          },
        },
        onReconnecting: ({ attempt, maxRetries }) => {
          state.focusTechLogs.push(`[重连 ${attempt}/${maxRetries}] 正在按断点续接流水线事件…`);
          if (state.focusTechLogExpanded) renderFocusView();
        },
        onExhausted: () => {
          if (state.focusRunningStage) {
            state.focusRunningStage = null;
            if (activeSlice) {
              activeSlice.runningStage = null;
              activeSlice.runStatus = 'interrupted';
            }
            state.focusError = '流水线实时连接中断，已保留最近状态。';
          }
          state._focusSse = null;
          renderFocusView();
        },
      });
      state._focusSse = es;
    }
  } catch (err) {
    state.focusRunningStage = null;
    if (activeSlice) {
      activeSlice.runningStage = null;
      activeSlice.runStatus = 'idle';
    }
    state.focusError = err?.message || '启动受管流水线失败';
    renderFocusView();
  }
}

export function renderFocusView() {
  const nav = state.navState;
  const launcherHost = document.getElementById('homeIntentLauncher');
  const wbHost = document.getElementById('v8WorkbenchHost');
  const stepperShell = document.getElementById('v7FocusStepperShell');
  const stepperHost = document.getElementById('st-focus-progress-strip');
  const panelHost = document.getElementById('st-focus-wizard-host') || document.getElementById('st-panel-focus');

  const isLauncher = nav?.activeScreen === 'launcher';
  const isClassicWizard = !isLauncher && (!nav?.activeScenario || nav.activeScenario === 'classic_wizard');

  if (launcherHost) {
    launcherHost.hidden = !isLauncher;
    launcherHost.classList.toggle('hidden', !isLauncher);
    if (isLauncher) appActions.renderHomeIntentLauncher(launcherHost);
    else launcherHost.replaceChildren();
  }
  if (wbHost) {
    const showV8Wb = !isLauncher && !isClassicWizard;
    wbHost.hidden = !showV8Wb;
    wbHost.classList.toggle('hidden', !showV8Wb);
    if (showV8Wb) appActions.renderV8Workbench(wbHost);
    else wbHost.replaceChildren();
  }
  if (stepperShell) {
    stepperShell.hidden = !isClassicWizard;
  }
  if (panelHost && panelHost.id === 'st-focus-wizard-host') {
    panelHost.hidden = !isClassicWizard;
    if (!isClassicWizard) panelHost.replaceChildren();
  }

  if (!isClassicWizard) return;

  if (stepperHost) {
    mountFocusStepper(stepperHost, {
      doc: document,
      state,
      navState: state.navState,
      onSelectStep: nextStep => {
        const s = getActiveWizardSlice();
        if (s) s.focusStep = nextStep;
        state.focusStep = nextStep;
        renderFocusView();
        scheduleUiStateSave();
      },
    });
  }
  if (panelHost) {
    mountFocusWizardView(panelHost, {
      doc: document,
      state,
      navState: state.navState,
      writable: state.writable,
      fetchFn: fetchV1WithCsrf,
      csrfToken: state.csrfToken,
      enableV1SliceActions: true,
      onScheduleSave: scheduleUiStateSave,
      onFlushSave: flushUiStateSave,
      onSwitchTriView: next => triFocusHooks.switchTriViewAndRender?.(next),
      onSwitchSecurityTier: tier => setSecurityTier(tier),
      onSwitchSliceKind: nextKind => handleSwitchSliceKind(nextKind),
      onDiscardSliceDraft: sliceId => handleDiscardSliceDraft(sliceId),
      onPromoteRelease: slice => handlePromoteSliceRelease(slice),
      onOpenExportSkillpack: () => {
        if (state.navState?.dailyRunCursor) state.navState.dailyRunCursor.subView = 'process';
        openDailySkillpackExportModal(state, () => triFocusHooks.switchTriViewAndRender?.('run'));
      },
      onOpenL3Preflight: () => {
        state._overviewExtra = { ...(state._overviewExtra || {}), l3Open: true };
        triFocusHooks.switchTriViewAndRender?.('overview');
      },
      onStateChange: () => {
        renderTriShellTopbar();
        renderFocusView();
        scheduleUiStateSave();
      },
      onSendChat: handleFocusChat,
      onDistillSkill: handleFocusDistill,
      onRunPipeline: handleFocusRunPipeline,
      onCopyText: copyTextToClipboard,
      onSwitchToArchitect: () => { void triFocusHooks.toggleDeveloperDetails?.(true); },
      onResetWizard: () => {
        const active = getActiveWizardSlice();
        if (active) {
          void handleDiscardSliceDraft(active.sliceId);
        } else {
          Object.assign(state, createInitialFocusState());
          renderFocusView();
        }
      },
      onToast: showStudioToast,
    });
  }
}

triFocusHooks.renderFocusView = renderFocusView;
