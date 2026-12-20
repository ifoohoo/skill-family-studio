// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU018
// @design design-studio-ui-architecture
// 顶栏独立评审状态胶囊与 Stage 2 评审实时状态条（零新增 SSE，客户端本地秒级计时）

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
  queued: '独立评审排队中',
  running: '独立评审执行中',
  fallback_retrying: '额度受限已切备选模型',
  awaiting_confirmation: '独立评审待归档',
  failed: '独立评审受阻',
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
  return String(run?.activeModelId || run?.detectedModelId || run?.reviewerModelId || '受管审阅模型');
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
  if (run.status === 'queued' || run.status === 'running') return `独立评审中 ${elapsedSec}s`;
  if (run.status === 'fallback_retrying') return `额度受限已切备选 ${elapsedSec}s`;
  if (run.status === 'awaiting_confirmation') return '独立评审待归档';
  if (run.status === 'failed') return '独立评审受阻';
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
  btn.title = `${initialText} | 模型：${resolveModelLabel(run)} | 点击前往方案审阅`;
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
    const mockBadge = mk(doc, 'span', 'st-badge st-badge-amber', '[沙箱模拟]');
    mockBadge.setAttribute('data-testid', 'review-run-mocked-tag');
    infoGroup.append(mockBadge);
  }

  const hostLabel = String(run.activeHostId || run.hostId || run.executorHost || '').trim();
  const modelLabel = resolveModelLabel(run);
  infoGroup.append(mk(doc, 'span', '', hostLabel ? `执行宿主：${hostLabel} | 当前模型：${modelLabel}` : `当前模型：${modelLabel}`));

  if (run.fallbackReason || run.status === 'fallback_retrying') {
    const reasonEl = mk(doc, 'span', 'st-badge st-badge-amber', `切换原因：${run.fallbackReason || '主模型额度受限，已自动切换备选模型继续评审'}`);
    reasonEl.setAttribute('data-testid', 'review-run-fallback-reason');
    infoGroup.append(reasonEl);
  }

  if (run.status === 'failed' && (run.errorMessage || run.failureReason || run.message)) {
    const errEl = mk(doc, 'span', '', `受阻原因：${run.errorMessage || run.failureReason || run.message}`);
    errEl.setAttribute('data-testid', 'review-run-error-reason');
    infoGroup.append(errEl);
  }

  strip.append(infoGroup);

  if (writable) {
    const actionsGroup = mk(doc, 'div', 'st-graph-controls');
    const invokeAction = async (btn, url, pendingText, okMessage) => {
      if (typeof apiPost !== 'function') return;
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
        onToast?.(err?.message || '操作失败，请稍后重试', { tone: 'warn' });
      }
    };

    if (ACTIVE_TIMER_STATUSES.includes(run.status)) {
      const cancelBtn = mk(doc, 'button', 'st-btn st-btn-xs', '取消评审');
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('data-testid', 'review-run-cancel-btn');
      cancelBtn.addEventListener('click', () => {
        void invokeAction(cancelBtn, '/api/studio/reviews/runs/cancel', '正在取消…', '已取消当前独立评审');
      });
      actionsGroup.append(cancelBtn);
    } else if (run.status === 'awaiting_confirmation') {
      const archiveBtn = mk(doc, 'button', 'st-btn st-btn-xs st-btn-emerald', '确认归档评审收据');
      archiveBtn.type = 'button';
      archiveBtn.setAttribute('data-testid', 'review-run-archive-btn');
      archiveBtn.addEventListener('click', () => {
        void invokeAction(archiveBtn, '/api/studio/reviews/runs/archive', '正在归档…', '已确认归档独立评审收据');
      });
      actionsGroup.append(archiveBtn);
    }

    if (actionsGroup.childNodes.length > 0) strip.append(actionsGroup);
  }

  return strip;
}
