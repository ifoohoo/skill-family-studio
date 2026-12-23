// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 向导顶部步骤条（mountFocusStepper）与四格透明进度剧场（renderProgressTheater）。

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  V1_WIZARD_STEPS,
  callV1ApiWithFallback,
  createStatusDotNode,
} from '../tri-shell-state.mjs';
import {
  FOCUS_THEATER_TILES,
  FOCUS_WIZARD_STEPS,
  createDom,
  resolveSliceViewModel,
  stepOrderIndex,
} from './shared.mjs';

export function mountFocusStepper(host, opts = {}) {
  if (!host) return;
  const { doc = document, state = {}, navState = null, onSelectStep = null } = opts;
  const { mk } = createDom(doc);
  host.replaceChildren();

  const { view } = resolveSliceViewModel(state, navState);
  const steps = V1_WIZARD_STEPS.length ? V1_WIZARD_STEPS : FOCUS_WIZARD_STEPS;
  const currentIdx = stepOrderIndex(view.focusStep || 'chat');

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const isCurrent = i === currentIdx;
    const isDone = i < currentIdx || (step.id === 'activate' && Boolean(view.focusActivationResult || view.verifiedReleaseId));
    const item = mk(
      'button',
      null,
      `st-focus-step-pill${isCurrent ? ' is-current' : ''}${isDone ? ' is-done' : ''}`,
    );
    item.type = 'button';
    item.dataset.focusStep = step.id;
    item.setAttribute('aria-current', isCurrent ? 'step' : 'false');
    const canJump = typeof onSelectStep === 'function' && (
      navState
      || step.id === 'chat'
      || (step.id === 'steps' && Boolean(view.focusDistilled))
      || (step.id === 'decision' && Boolean(view.focusDecisionCard))
      || ((step.id === 'verify' || step.id === 'activate') && Boolean(view.focusVerificationCard || view.blindEvalItems?.length))
    );
    item.disabled = !canJump && !isCurrent;
    item.append(
      mk('span', isDone && !isCurrent ? '✓' : step.num, 'st-focus-step-num'),
      mk('span', step.label, 'st-focus-step-lbl'),
    );
    if (canJump) {
      item.addEventListener('click', () => onSelectStep(step.id));
    }
    host.append(item);
    if (i < steps.length - 1) {
      host.append(mk('span', '›', 'st-focus-step-sep'));
    }
  }
}

export function renderProgressTheater(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, onStateChange, onScheduleSave, onFlushSave, onToast } = opts;
  const card = mk('section', null, 'st-card st-focus-theater-card');
  card.id = 'st-focus-theater';
  card.setAttribute('data-testid', 'progress-theater');

  const runStatus = slice?.runStatus || (view.focusRunningStage ? 'running' : 'idle');
  const isRunning = runStatus === 'running' || Boolean(view.focusRunningStage);
  const isPausing = runStatus === 'pausing';
  const isPaused = runStatus === 'paused';

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-focus-title-row');
  const statusLabel = isPausing
    ? t('wizard_env.in_progress_security')
    : (isPaused
      ? t('wizard_env.security_pause_pending_fill')
      : (isRunning ? t('wizard_env.auto_in_progress') : t('wizard_env.prepare_ready_ui_4047')));
  titleWrap.append(
    mk('h3', t('wizard_env.progress'), 'st-focus-h3'),
    badge(statusLabel, isPaused ? 'amber' : (isRunning ? 'indigo' : 'emerald')),
  );

  const ctrlWrap = mk('div', null, 'st-focus-title-row');
  const pauseBtn = testBtn(
    isPausing ? t('wizard_env.in_progress_security') : t('wizard_env.pause_supplement_note'),
    'theater-pause-btn',
    'st-btn st-btn-rose st-btn-xs',
    async () => {
      if (isLockedConsumer || !writable || isPausing) return;
      if (slice) slice.runStatus = 'pausing';
      view.focusLiveBroadcast = t('wizard_env.in_progress_security_stop_background_change_count_save_checkpoint');
      onStateChange();
      try {
        const res = await callV1ApiWithFallback(
          opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null })),
          '/api/studio/pipeline/pause',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId: slice?.sliceId || 'primary-slice',
              jobId: view.focusJobId || null,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({
            ok: true,
            status: 'paused',
            checkpointCard: {
              stageId: view.focusRunningStage || 'reverse_and_contract',
              capturedAt: new Date().toISOString(),
              summary: t('wizard_env.retained_checkpoint_batch_baseline_pending_fill'),
            },
          }),
        );
        if (slice) {
          slice.runStatus = 'paused';
          slice.runningStage = null;
          slice.lastCheckpointCard = res.data?.checkpointCard || {
            stageId: 'reverse_and_contract',
            capturedAt: new Date().toISOString(),
            summary: t('wizard_env.security_retained_checkpoint'),
          };
          slice.draftDirty = true;
        }
        view.focusRunningStage = null;
        view.focusLiveBroadcast = t('wizard_env.security_reclaim_all_subprocess_input_supplement_note_continue');
        await onFlushSave?.();
        onToast?.(t('wizard_env.security_retained_checkpoint_ui_4054'), { tone: 'emerald' });
        onStateChange();
      } catch (err) {
        if (slice) slice.runStatus = 'idle';
        onToast?.(resolveServerMessage(err, 'wizard_env.pause_fail'), { tone: 'warn' });
        onStateChange();
      }
    },
    isLockedConsumer || !writable || isPausing,
  );
  ctrlWrap.append(pauseBtn);
  head.append(titleWrap, ctrlWrap);
  card.append(head);

  const tilesGrid = mk('div', null, 'st-focus-theater-grid');
  const theater = view.focusTheater || {};
  for (const tileDef of FOCUS_THEATER_TILES) {
    const info = theater[tileDef.id] || { status: 'pending', note: tileDef.desc };
    const status = isPaused && tileDef.id === 'review' ? 'reworking' : (info.status || 'pending');
    const isRework = Boolean(info.reworking) || status === 'reworking';
    const tile = mk('div', null, `st-focus-tile is-${status}`);
    tile.dataset.theaterTile = tileDef.id;
    const tileTitle = tileDef.id === 'review' && isRework
      ? t('wizard_env.tiledef_title_pending_fill_review', { title: tileDef.title })
      : tileDef.title;
    const statusTone = status === 'passed'
      ? 'emerald'
      : (status === 'failed'
        ? 'rose'
        : (isRework ? 'amber' : (status === 'active' ? 'indigo' : 'zinc')));
    const statusLabelTxt = status === 'passed'
      ? t('dialogue.approved')
      : (status === 'failed'
        ? t('wizard_env.failed')
        : (isRework ? (isPaused ? t('wizard_env.paused') : t('wizard_env.auto_ui_4058')) : (status === 'active' ? t('wizard_env.in_progress') : t('wizard_env.text_ui_2058'))));

    const top = mk('div', null, 'st-focus-tile-top');
    const titleSpan = mk('span', null, 'st-focus-tile-title');
    titleSpan.append(createStatusDotNode(doc, statusTone), mk('span', ` ${tileTitle}`));
    top.append(titleSpan, mk('span', statusLabelTxt, 'st-focus-tile-badge'));
    tile.append(top, mk('div', info.note || tileDef.desc, 'st-muted-xs'));
    tilesGrid.append(tile);
  }
  card.append(tilesGrid);

  const broadcast = mk('div', view.focusLiveBroadcast || t('wizard_env.in_progress_prepare_next'), 'st-focus-broadcast');
  broadcast.id = 'st-focus-live-broadcast';
  card.append(broadcast);

  if (isPaused) {
    const cp = slice?.lastCheckpointCard || {};
    const cpCard = mk('div', null, 'st-focus-checkpoint-card');
    cpCard.setAttribute('data-testid', 'theater-checkpoint-card');
    cpCard.append(
      mk('div', t('wizard_env.theater_paused_checkpoint', { summary: cp.summary || t('wizard_env.theater_paused_summary_fallback') }), 'st-focus-field-lbl'),
    );
    const resumeTa = mk('textarea', null, 'st-textarea');
    resumeTa.rows = 2;
    resumeTa.setAttribute('data-testid', 'theater-resume-input');
    resumeTa.value = slice?.pauseSupplementDraft || '';
    resumeTa.disabled = Boolean(isLockedConsumer || !writable);
    resumeTa.placeholder = isLockedConsumer
      ? t('wizard_env.readonly_lock_submit_supplement_note')
      : t('wizard_env.input_supplement_note_1_2');
    resumeTa.addEventListener('input', () => {
      if (slice) {
        slice.pauseSupplementDraft = resumeTa.value;
        slice.draftDirty = true;
      }
      onScheduleSave?.();
    });
    const resumeBtn = testBtn(
      t('wizard_env.supplement_note_continue'),
      'theater-resume-submit-btn',
      'st-btn st-btn-primary st-btn-xs',
      async () => {
        if (isLockedConsumer || !writable) return;
        const draft = String(slice?.pauseSupplementDraft || '').trim();
        try {
          await callV1ApiWithFallback(
            opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null })),
            '/api/studio/pipeline/resume',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                sliceId: slice?.sliceId || 'primary-slice',
                supplementText: draft,
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, resumed: true }),
          );
          if (slice) {
            if (draft) {
              slice.chatMessages = [
                ...(slice.chatMessages || []),
                { id: `msg-${Date.now()}`, role: 'user', text: t('wizard_env.supplement_note_draft', { draft: draft }), createdAt: new Date().toISOString() },
              ];
            }
            slice.runStatus = 'idle';
            slice.focusStep = 'decision';
            slice.draftDirty = true;
          }
          await onFlushSave?.();
          onToast?.(t('wizard_env.supplement_note_complete_enter_boundary_confirm'), { tone: 'emerald' });
          onStateChange();
        } catch (err) {
          onToast?.(resolveServerMessage(err, 'wizard_env.restore_run_fail'), { tone: 'warn' });
        }
      },
      isLockedConsumer || !writable,
    );
    const btnRow = mk('div', null, 'st-focus-cta-bar');
    btnRow.append(mk('span', t('wizard_env.pause_lock_retained'), 'st-muted-xs'), resumeBtn);
    cpCard.append(resumeTa, btnRow);
    card.append(cpCard);
  }

  const techWrap = mk('div', null, 'st-focus-tech-collapse');
  const toggleBtn = mk(
    'button',
    view.focusTechLogExpanded ? t('wizard_env.collapse_run') : t('wizard_env.expand_run'),
    'st-btn st-btn-xs',
  );
  toggleBtn.type = 'button';
  toggleBtn.id = 'st-focus-tech-log-toggle';
  toggleBtn.setAttribute('aria-expanded', String(Boolean(view.focusTechLogExpanded)));
  toggleBtn.addEventListener('click', () => {
    view.focusTechLogExpanded = !view.focusTechLogExpanded;
    onStateChange();
  });
  techWrap.append(toggleBtn);

  if (view.focusTechLogExpanded) {
    const logs = Array.isArray(view.focusTechLogs) ? view.focusTechLogs : [];
    const pre = mk('pre', logs.length > 0 ? logs.join('\n') : t('wizard_env.none_low_level_record'), 'st-focus-tech-pre');
    pre.id = 'st-focus-tech-log-body';
    techWrap.append(pre);
  }
  card.append(techWrap);
  return card;
}
