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
    ? '正在安全停机…'
    : (isPaused
      ? '已安全暂停等待补充'
      : (isRunning ? '自动制作与把关进行中' : '四格进展准备就绪'));
  titleWrap.append(
    mk('h3', '四格透明进度剧场', 'st-focus-h3'),
    badge(statusLabel, isPaused ? 'amber' : (isRunning ? 'indigo' : 'emerald')),
  );

  const ctrlWrap = mk('div', null, 'st-focus-title-row');
  const pauseBtn = testBtn(
    isPausing ? '正在安全停机…' : '暂停并补充说明',
    'theater-pause-btn',
    'st-btn st-btn-rose st-btn-xs',
    async () => {
      if (isLockedConsumer || !writable || isPausing) return;
      if (slice) slice.runStatus = 'pausing';
      view.focusLiveBroadcast = '正在安全停止后台处理并保存最近检查点…';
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
              summary: '专家把关已保留检查点：识别出特批或跨地区折算口径待补充明确。',
            },
          }),
        );
        if (slice) {
          slice.runStatus = 'paused';
          slice.runningStage = null;
          slice.lastCheckpointCard = res.data?.checkpointCard || {
            stageId: 'reverse_and_contract',
            capturedAt: new Date().toISOString(),
            summary: '已安全停机并保留最近检查点。',
          };
          slice.draftDirty = true;
        }
        view.focusRunningStage = null;
        view.focusLiveBroadcast = '已安全停机并回收全部子进程，请在下方输入补充说明后继续。';
        await onFlushSave?.();
        onToast?.('已安全停机并保留最近检查点', { tone: 'emerald' });
        onStateChange();
      } catch (err) {
        if (slice) slice.runStatus = 'idle';
        onToast?.(err?.message || '暂停失败', { tone: 'warn' });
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
      ? `${tileDef.title}（等待补充/复核中）`
      : tileDef.title;
    const statusTone = status === 'passed'
      ? 'emerald'
      : (status === 'failed'
        ? 'rose'
        : (isRework ? 'amber' : (status === 'active' ? 'indigo' : 'zinc')));
    const statusLabelTxt = status === 'passed'
      ? '已通过'
      : (status === 'failed'
        ? '未通过'
        : (isRework ? (isPaused ? '已暂停保点' : '自动修补中…') : (status === 'active' ? '进行中' : '排队中')));

    const top = mk('div', null, 'st-focus-tile-top');
    const titleSpan = mk('span', null, 'st-focus-tile-title');
    titleSpan.append(createStatusDotNode(doc, statusTone), mk('span', ` ${tileTitle}`));
    top.append(titleSpan, mk('span', statusLabelTxt, 'st-focus-tile-badge'));
    tile.append(top, mk('div', info.note || tileDef.desc, 'st-muted-xs'));
    tilesGrid.append(tile);
  }
  card.append(tilesGrid);

  const broadcast = mk('div', view.focusLiveBroadcast || '正在准备下一步工作…', 'st-focus-broadcast');
  broadcast.id = 'st-focus-live-broadcast';
  card.append(broadcast);

  if (isPaused) {
    const cp = slice?.lastCheckpointCard || {};
    const cpCard = mk('div', null, 'st-focus-checkpoint-card');
    cpCard.setAttribute('data-testid', 'theater-checkpoint-card');
    cpCard.append(
      mk('div', `已暂停并保留检查点：${cp.summary || '已识别需要补充确认的业务口径。'}`, 'st-focus-field-lbl'),
    );
    const resumeTa = mk('textarea', null, 'st-textarea');
    resumeTa.rows = 2;
    resumeTa.setAttribute('data-testid', 'theater-resume-input');
    resumeTa.value = slice?.pauseSupplementDraft || '';
    resumeTa.disabled = Boolean(isLockedConsumer || !writable);
    resumeTa.placeholder = isLockedConsumer
      ? '只读锁定包不可提交补充说明'
      : '输入补充说明，例如：“港澳地区按境内一线城市 1.2 倍计算”…';
    resumeTa.addEventListener('input', () => {
      if (slice) {
        slice.pauseSupplementDraft = resumeTa.value;
        slice.draftDirty = true;
      }
      onScheduleSave?.();
    });
    const resumeBtn = testBtn(
      '带着补充说明继续',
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
                { id: `msg-${Date.now()}`, role: 'user', text: `补充说明：${draft}`, createdAt: new Date().toISOString() },
              ];
            }
            slice.runStatus = 'idle';
            slice.focusStep = 'decision';
            slice.draftDirty = true;
          }
          await onFlushSave?.();
          onToast?.('已带着补充说明完成衔接，进入人话拍板', { tone: 'emerald' });
          onStateChange();
        } catch (err) {
          onToast?.(err?.message || '恢复运行失败', { tone: 'warn' });
        }
      },
      isLockedConsumer || !writable,
    );
    const btnRow = mk('div', null, 'st-focus-cta-bar');
    btnRow.append(mk('span', '上次暂停的现场与手改锁定均完整保留', 'st-muted-xs'), resumeBtn);
    cpCard.append(resumeTa, btnRow);
    card.append(cpCard);
  }

  const techWrap = mk('div', null, 'st-focus-tech-collapse');
  const toggleBtn = mk(
    'button',
    view.focusTechLogExpanded ? '收起技术运行日志 ▴' : '展开技术运行日志 ▾',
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
    const pre = mk('pre', logs.length > 0 ? logs.join('\n') : '暂无底层输出记录。', 'st-focus-tech-pre');
    pre.id = 'st-focus-tech-log-body';
    techWrap.append(pre);
  }
  card.append(techWrap);
  return card;
}
