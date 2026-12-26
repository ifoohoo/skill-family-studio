// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// @design design-studio-ui-architecture
// CHG-V021-03b：阶段④测试终端内轻量可观测渲染（静默提示、可读终止原因、作者视角脱敏进程诊断折叠区与 409 一键附着条）。

import { t } from '../../i18n.mjs';

const TERMINATION_REASON_KEYS = Object.freeze({
  exit_pipe_hang: 'tests.runner.term_reason_exit_pipe_hang',
  wall_timeout: 'tests.runner.term_reason_wall_timeout',
  idle_timeout: 'tests.runner.term_reason_idle_timeout',
  aborted: 'tests.runner.term_reason_aborted',
  spawn_error: 'tests.runner.term_reason_spawn_error',
});

export function formatTerminationReasonText(reason) {
  const key = TERMINATION_REASON_KEYS[String(reason || '').trim()];
  return key ? t(key) : '';
}

/**
 * 仅在既有 tests-live-console 容器内渲染轻量可观测元素，空闲态零输出、零外层卡片、零视觉漂移。
 */
export function renderTestConsoleDiagnostics({
  mk,
  badge,
  testBtn,
  tsState,
  isAuthorView = true,
  onAttachActiveRun = null,
}) {
  const nodes = [];

  // 1. 409 TEST_RUN_ALREADY_ACTIVE 冲突提示条与一键附着按钮（热区 >= 44x44px，绝不使用 .st-btn-primary）
  const conflictJobId = typeof tsState?.conflictActiveJobId === 'string' && tsState.conflictActiveJobId.trim()
    ? tsState.conflictActiveJobId.trim()
    : '';
  if (conflictJobId && tsState?.runStatus !== 'running') {
    const bar = mk('div', null, 'st-tests-result-summary');
    bar.setAttribute('data-testid', 'tests-conflict-attach-banner');
    bar.style.display = 'flex';
    bar.style.flexWrap = 'wrap';
    bar.style.alignItems = 'center';
    bar.style.justifyContent = 'space-between';
    bar.style.gap = '10px';
    const msg = mk('span', t('tests.runner.conflict_already_running'), 'st-muted-xs');
    const attachBtn = testBtn(
      t('tests.runner.attach_active_run_btn'),
      'tests-attach-active-run-btn',
      'st-btn st-btn-sm',
      () => { onAttachActiveRun?.(conflictJobId); },
      false,
    );
    attachBtn.style.minHeight = '44px';
    attachBtn.style.minWidth = '44px';
    bar.append(msg, attachBtn);
    nodes.push(bar);
  }

  // 2. 运行期静默提醒：阈值严格由服务端心跳下发的 softWarnMs / hardIdleKillMs 派生，前端零硬编码
  if (tsState?.runStatus === 'running') {
    const softMs = Number(tsState.heartbeatSoftWarnMs);
    const hardMs = Number(tsState.heartbeatHardIdleKillMs);
    const refAt = Number(tsState.lastOutputAtMs || tsState.startedAtMs || 0);
    if (Number.isFinite(softMs) && softMs > 0 && refAt > 0) {
      const silentMs = Math.max(0, Date.now() - refAt);
      if (silentMs >= softMs) {
        const silentSec = Math.floor(silentMs / 1000);
        const softSec = Math.max(1, Math.round(softMs / 1000));
        const text = Number.isFinite(hardMs) && hardMs > 0
          ? t('tests.runner.soft_idle_warn_with_hard', {
              silent_sec: silentSec,
              soft_sec: softSec,
              hard_sec: Math.max(1, Math.round(hardMs / 1000)),
            })
          : t('tests.runner.soft_idle_warn_only', {
              silent_sec: silentSec,
              soft_sec: softSec,
            });
        const warnEl = mk('div', text, 'st-muted-xs');
        warnEl.setAttribute('data-testid', 'tests-soft-idle-hint');
        nodes.push(warnEl);
      }
    }
  }

  // 3. 终态可读终止原因提示
  if (tsState?.runStatus !== 'running' && tsState?.terminationReason) {
    const reasonText = formatTerminationReasonText(tsState.terminationReason);
    if (reasonText) {
      const box = mk('div', null, 'st-tests-result-summary');
      box.setAttribute('data-testid', 'tests-termination-reason-banner');
      box.append(badge(reasonText, tsState.terminationReason === 'aborted' ? 'zinc' : 'amber', { withDot: true }));
      nodes.push(box);
    }
  }

  // 4. 作者视角可折叠脱敏进程诊断摘要（colleague / locked_consumer 绝不渲染）
  const diag = tsState?.hangDiagnostics;
  if (isAuthorView && diag && typeof diag === 'object') {
    const fold = mk('details', null, 'st-tests-raw-log-fold');
    fold.setAttribute('data-testid', 'tests-hang-diagnostics-fold');
    const procs = Array.isArray(diag.processes) ? diag.processes : [];
    const summaryText = t('tests.runner.hang_diag_fold_title', { count: Number(diag.processCount ?? procs.length) || 0 });
    const summaryEl = mk('summary', summaryText);
    summaryEl.setAttribute('data-testid', 'tests-hang-diagnostics-summary');
    const body = mk('div', null, 'st-muted-xs');
    body.style.overflowX = 'auto';
    body.style.maxWidth = '100%';
    body.style.paddingTop = '6px';
    if (!diag.supported) {
      body.append(mk('div', t('tests.runner.hang_diag_unsupported', { reason: String(diag.reason || '-') }), 'st-muted-xs'));
    } else {
      if (diag.summary) body.append(mk('div', String(diag.summary), 'st-muted-xs'));
      if (diag.terminationNote) body.append(mk('div', String(diag.terminationNote), 'st-muted-xs'));
      if (procs.length === 0) {
        body.append(mk('div', t('tests.runner.hang_diag_empty'), 'st-muted-xs'));
      } else {
        for (const p of procs.slice(0, 16)) {
          body.append(mk('div', String(p?.summary || p?.comm || '-'), 'st-muted-xs st-tabular'));
        }
      }
    }
    fold.append(summaryEl, body);
    nodes.push(fold);
  }

  return nodes;
}
