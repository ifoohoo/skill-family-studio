// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU018
// @design design-studio-ui-architecture
// 顶栏独立评审状态胶囊与 Stage 2 评审实时状态条（零新增 SSE，客户端本地秒级计时）

import { t, resolveServerMessage } from '../../i18n.mjs';
const VISIBLE_STATUSES = ['queued', 'running', 'fallback_retrying', 'awaiting_confirmation', 'failed'];
const ACTIVE_TIMER_STATUSES = ['queued', 'running', 'fallback_retrying'];
const STATUS_TONE = {
  queued: 'indigo',
  running: 'indigo',
  fallback_retrying: 'amber',
  awaiting_confirmation: 'emerald',
  failed: 'rose',
};
const STATUS_TITLE = {
  get queued() { return t('requirements.independent_ui_0797'); },
  get running() { return t('requirements.independent_execute'); },
  get fallback_retrying() { return t('requirements.restricted_model'); },
  get awaiting_confirmation() { return t('requirements.independent_archive'); },
  get failed() { return t('requirements.independent_blocked'); },
};
let activePillTimer = null;

function clearActivePillTimer() {
  if (activePillTimer !== null) {
    clearInterval(activePillTimer);
    activePillTimer = null;
  }
}

function mk(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function resolveModelLabel(run) {
  return String(run?.activeModelId || run?.detectedModelId || run?.reviewerModelId || t('requirements.managed_review_model'));
}

function computeElapsedSec(run, nowMs = Date.now()) {
  const ref = run?.startedAt ?? run?.createdAt ?? run?.updatedAt;
  let startMs = Number.NaN;
  if (typeof ref === 'number' && Number.isFinite(ref)) startMs = ref;
  else if (typeof ref === 'string' && ref.trim()) startMs = Date.parse(ref);
  if (!Number.isFinite(startMs)) {
    const fallback = Number(run?.elapsedSec);
    return Number.isFinite(fallback) ? Math.max(0, Math.floor(fallback)) : 0;
  }
  return Math.max(0, Math.floor((nowMs - startMs) / 1000));
}

export function isVisibleReviewRun(run) {
  return Boolean(run && VISIBLE_STATUSES.includes(run.status));
}

export function formatReviewRunPillText(run, nowMs = Date.now()) {
  if (!isVisibleReviewRun(run)) return '';
  const elapsedSec = computeElapsedSec(run, nowMs);
  if (run.status === 'queued' || run.status === 'running') return t('requirements.independent_elapsedsec_s', { elapsed_sec: elapsedSec });
  if (run.status === 'fallback_retrying') return t('requirements.restricted_elapsedsec_s', { elapsed_sec: elapsedSec });
  if (run.status === 'awaiting_confirmation') return t('requirements.independent_archive');
  if (run.status === 'failed') return t('requirements.independent_blocked');
  return '';
}

export function renderTopbarReviewRunPill(doc, slotEl, { run, onOpenReview = null } = {}) {
  clearActivePillTimer();
  if (!slotEl || !doc || !isVisibleReviewRun(run)) {
    slotEl?.replaceChildren?.();
    return null;
  }
  const tone = STATUS_TONE[run.status] || 'indigo';
  const initialText = formatReviewRunPillText(run);
  const btn = mk(doc, 'button', `st-badge st-badge-${tone} is-action-badge`, initialText);
  btn.type = 'button';
  btn.setAttribute('data-testid', 'topbar-review-run-pill');
  btn.style.whiteSpace = 'nowrap';
  btn.dataset.reviewRunStatus = String(run.status);
  btn.title = t('requirements.initialtext_model_resolvemodellabel_run_go_proposal_review', { initial_text: initialText, resolve_model_label: resolveModelLabel(run) });
  btn.addEventListener('click', () => { onOpenReview?.(); });
  slotEl.replaceChildren(btn);

  if (ACTIVE_TIMER_STATUSES.includes(run.status)) {
    activePillTimer = setInterval(() => {
      if (!btn.isConnected) {
        clearActivePillTimer();
        return;
      }
      btn.textContent = formatReviewRunPillText(run, Date.now());
    }, 1000);
  }
  return btn;
}

export function renderStage2ReviewRunLiveStrip(doc, {
  run,
  repoId,
  writable = true,
  apiPost = null,
  onToast = null,
  onUpdated = null,
} = {}) {
  if (!doc || !isVisibleReviewRun(run)) return null;
  const tone = STATUS_TONE[run.status] || 'indigo';
  const stripTone = (run.status === 'failed' || run.status === 'fallback_retrying') ? 'is-warn' : `is-${tone}`;
  const strip = mk(doc, 'div', `st-notice-banner ${stripTone}`);
  strip.setAttribute('data-testid', 'stage2-review-run-live-strip');
  strip.dataset.reviewRunStatus = String(run.status);

  const infoGroup = mk(doc, 'div', 'st-graph-controls');
  infoGroup.append(mk(doc, 'span', `st-badge st-badge-${tone}`, STATUS_TITLE[run.status] || formatReviewRunPillText(run)));

  if (run.mockedForTest === true) {
    const mockBadge = mk(doc, 'span', 'st-badge st-badge-amber', t('requirements.text_ui_0806'));
    mockBadge.setAttribute('data-testid', 'review-run-mocked-tag');
    infoGroup.append(mockBadge);
  }

  const hostLabel = String(run.activeHostId || run.hostId || run.executorHost || '').trim();
  const modelLabel = resolveModelLabel(run);
  infoGroup.append(mk(doc, 'span', '', hostLabel ? t('requirements.execute_host_hostlabel_current_model_modellabel', { host_label: hostLabel, model_label: modelLabel }) : t('requirements.current_model_modellabel', { model_label: modelLabel })));

  if (run.fallbackReason || run.status === 'fallback_retrying') {
    const reasonEl = mk(doc, 'span', 'st-badge st-badge-amber', t('requirements.review_fallback_reason', { reason: run.fallbackReason || t('requirements.review_fallback_reason_default') }));
    reasonEl.setAttribute('data-testid', 'review-run-fallback-reason');
    infoGroup.append(reasonEl);
  }

  if (run.status === 'failed' && (run.errorMessage || run.failureReason || run.message)) {
    const errEl = mk(doc, 'span', '', t('requirements.blocked_reason_run_errormessage_run_failurereason_run_message', { error_message: run.errorMessage || run.failureReason || run.message }));
    errEl.setAttribute('data-testid', 'review-run-error-reason');
    infoGroup.append(errEl);
  }

  strip.append(infoGroup);

  if (writable) {
    const actionsGroup = mk(doc, 'div', 'st-graph-controls');
    const invokeAction = async (btn, url, pendingText, okMessage) => {
      if (typeof apiPost !== 'function' || btn.dataset.inFlight === '1') return;
      btn.dataset.inFlight = '1';
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = pendingText;
      try {
        const res = await apiPost(url, { repoId: repoId || run.repoId || '', runId: run.runId || run.id || '' });
        const nextRun = res && typeof res === 'object' ? (res.run ?? null) : null;
        onToast?.(okMessage, { tone: 'emerald' });
        onUpdated?.(nextRun);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = prevText;
        onToast?.(resolveServerMessage(err, 'requirements.action_failed_retry'), { tone: 'warn' });
      } finally {
        delete btn.dataset.inFlight;
      }
    };

    if (ACTIVE_TIMER_STATUSES.includes(run.status)) {
      const cancelBtn = mk(doc, 'button', 'st-btn st-btn-xs', t('requirements.cancel'));
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('data-testid', 'review-run-cancel-btn');
      cancelBtn.addEventListener('click', () => {
        void invokeAction(cancelBtn, '/api/studio/reviews/runs/cancel', t('requirements.in_progress_cancel'), t('requirements.cancel_current_independent'));
      });
      actionsGroup.append(cancelBtn);
    } else if (run.status === 'awaiting_confirmation') {
      const archiveBtn = mk(doc, 'button', 'st-btn st-btn-xs st-btn-emerald', t('requirements.confirm_archive_receipt'));
      archiveBtn.type = 'button';
      archiveBtn.setAttribute('data-testid', 'review-run-archive-btn');
      archiveBtn.setAttribute('data-action-kind', 'human_approval');
      archiveBtn.addEventListener('click', () => {
        void invokeAction(archiveBtn, '/api/studio/reviews/runs/archive', t('requirements.in_progress_archive'), t('requirements.confirmed_archive_independent_receipt'));
      });
      actionsGroup.append(archiveBtn);
    }

    if (actionsGroup.childNodes.length > 0) strip.append(actionsGroup);
  }

  return strip;
}
