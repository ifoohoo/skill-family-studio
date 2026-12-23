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

import { t, resolveServerMessage } from '../../i18n.mjs';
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
    showStudioToast(resolveServerMessage(res, 'common.switch_failed'), { tone: 'warn' });
    return;
  }
  await flushUiStateSave();
  showStudioToast(t('common.lossless_switch_getartifactkindlabel_nextkind_dialogue_lock_redline_full_keep', { get_artifact_kind_label: getArtifactKindLabel(nextKind) }), { tone: 'emerald' });
  triFocusHooks.renderTriView?.();
}

async function handleDiscardSliceDraft(sliceId) {
  if (!state.navState) return;
  const targetId = sliceId || state.navState.activeWizardSliceId;
  const res = discardSliceDraft(state.navState, targetId, state.baselineSlicesById);
  if (!res.ok) {
    showStudioToast(resolveServerMessage(res, 'common.discard_draft_failed'), { tone: 'warn' });
    return;
  }
  await flushUiStateSave();
  showStudioToast(t('common.reset_res_slice_displayname_targetid_disabled_draft_module_lossless', { display_name: res.slice?.displayName || targetId }), { tone: 'emerald' });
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
      ds.reverifyReason = t('common.upstream_slice_displayname_published_nextver', { display_name: slice.displayName, next_ver: nextVer });
    }
  }
  await flushUiStateSave();
  if (state.navState.dailyRunCursor?.batchProgress?.status === 'running') {
    showStudioToast(t('common.official_enable_nextver_daily_running_in_progress_batch_run_task_lock_legacy_done', { next_ver: nextVer }), { tone: 'emerald' });
  } else {
    showStudioToast(t('common.official_enable_nextver_daily_run_work', { next_ver: nextVer }), { tone: 'emerald' });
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
    const replyText = res.reply || res.assistantMessage || res.output || t('common.done_current');
    const assistantTurn = { id: `a-${Date.now()}`, role: 'assistant', content: replyText, text: replyText, createdAt: new Date().toISOString() };
    state.focusChatMessages = [...state.focusChatMessages, assistantTurn];
    if (activeSlice) activeSlice.chatMessages = [...activeSlice.chatMessages, assistantTurn];
  } catch (err) {
    state.focusError = resolveServerMessage(err?.payload || err, 'common.dialogue_failed');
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
    showStudioToast(t('common.dialogue_failed_keep_input_draft_state_focuserror', { focus_error: state.focusError }), { tone: 'error' });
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
    showStudioToast(t('common.lock_unit_draft_step'), { tone: 'emerald' });
  } catch (err) {
    state.focusError = resolveServerMessage(err?.payload || err, 'common.draft_failed');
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
    draft: { status: 'active', note: t('common.in_progress_full_content') },
    deterministic: { status: 'pending', note: t('common.cells') },
    review: { status: 'pending', note: t('common.independent_review'), reworking: false },
    ready: { status: 'pending', note: t('common.proof') },
  };
  state.focusTheater = initTheater;
  state.focusLiveBroadcast = t('common.in_progress_start_background_managed_double_check_pipeline');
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
                const pipelineErrorPayload = { ...d, error: d.error || d.summary };
                state.focusError = resolveServerMessage(pipelineErrorPayload, 'common.pipeline_check_failed_expand_log_check');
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
                  try { new Notification('Skill Family Studio', { body: d.summary || t('common.current_pipeline_stage_done') }); } catch {}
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
          state.focusTechLogs.push(t('common.reconnect_attempt_maxretries_in_progress_breakpoint_pipeline_event', { attempt: attempt, max_retries: maxRetries }));
          if (state.focusTechLogExpanded) renderFocusView();
        },
        onExhausted: () => {
          if (state.focusRunningStage) {
            state.focusRunningStage = null;
            if (activeSlice) {
              activeSlice.runningStage = null;
              activeSlice.runStatus = 'interrupted';
            }
            state.focusError = t('common.pipeline_connect_interrupt_keep_recent_status');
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
    state.focusError = resolveServerMessage(err?.payload || err, 'common.start_managed_pipeline_failed');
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
