// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// @design design-studio-ui-architecture
// CHG-V021-03b：测试任务实时 SSE 流订阅（含 event: heartbeat 阈值同步）与只读轮询降级控制器。

import { t } from '../../i18n.mjs';
import { createResilientEventSource } from '../tri-shell-state.mjs';
import { formatHumanDurationMs } from './state-and-tree.mjs';

export function createTestStreamConnector({
  tsState,
  curRepoId,
  statusQueryTrack,
  statusQuerySliceId,
  statusKey,
  apiJson = null,
  onToast,
  onRefreshRepo,
  fetchTestsStatus,
  remountTestsIfActive,
  appendConsoleLine,
  trackLogProgress,
  clearTestRunTicker,
  syncTestRunLiveBadges,
}) {
  const stopStatusPolling = () => {
    if (tsState.statusPollTimer) {
      clearInterval(tsState.statusPollTimer);
      tsState.statusPollTimer = null;
    }
  };

  const applyTerminalPayload = async ({ doneData = {}, mode = 'smoke', testFile = null }) => {
    clearTestRunTicker();
    stopStatusPolling();
    if (tsState.eventSource) {
      try { tsState.eventSource.close(); } catch {}
      tsState.eventSource = null;
    }
    const receipt = doneData.receipt && typeof doneData.receipt === 'object' ? doneData.receipt : null;
    const rawStatus = String(doneData.status || doneData.runState || receipt?.status || '').trim().toLowerCase();
    const exitCode = Number.isFinite(Number(doneData.exitCode))
      ? Number(doneData.exitCode)
      : (Number.isFinite(Number(receipt?.exitCode)) ? Number(receipt.exitCode) : (rawStatus === 'passed' ? 0 : 1));
    const durationMs = Number(doneData.durationMs ?? receipt?.durationMs) || 0;
    const termReason = doneData.terminationReason || receipt?.terminationReason || null;
    tsState.exitCode = exitCode;
    tsState.durationMs = durationMs;
    tsState.terminationReason = termReason;
    tsState.hangDiagnostics = receipt?.hangDiagnostics || null;
    tsState.conflictActiveJobId = null;
    tsState.runStatus = rawStatus === 'aborted'
      ? 'aborted'
      : (rawStatus === 'passed' && !termReason ? 'passed' : 'failed');
    syncTestRunLiveBadges();
    if (testFile) {
      tsState.singleRunResults[testFile] = { status: tsState.runStatus, exitCode, durationMs };
    }
    const humanDur = formatHumanDurationMs(durationMs);
    const runSourcePrefix = testFile
      ? t('tests.single_script_tests')
      : (mode === 'full' ? t('tests.full_tests') : t('tests.smoke_tests_ui_3240'));
    appendConsoleLine(t('tests.n_done_exit_code_exitcode_duration_humandur_n', { exit_code: exitCode, human_dur: humanDur }));
    delete tsState.statusByKey[statusKey];
    delete tsState.statusByRepo[curRepoId];
    fetchTestsStatus(true);
    await onRefreshRepo?.();
    onToast?.(
      tsState.runStatus === 'passed'
        ? t('tests.runsourceprefix_passed_humandur', { run_source_prefix: runSourcePrefix, human_dur: humanDur })
        : t('tests.runsourceprefix_failed_exit_code_exitcode_duration_humandur', { run_source_prefix: runSourcePrefix, exit_code: exitCode, human_dur: humanDur }),
      { tone: tsState.runStatus === 'passed' ? 'emerald' : 'warn' },
    );
    remountTestsIfActive();
  };

  const pollRunStatusOnce = async ({ jobId, mode, testFile }) => {
    const qs = new URLSearchParams({ repoId: curRepoId, jobId });
    if (statusQueryTrack) qs.set('track', statusQueryTrack);
    if (statusQuerySliceId) qs.set('sliceId', statusQuerySliceId);
    const pollUrl = `/api/studio/tests/runs/status?${qs.toString()}`;
    let data = null;
    try {
      if (typeof apiJson === 'function') {
        data = await apiJson(pollUrl, { cache: 'no-store' });
      } else if (typeof fetch === 'function') {
        const res = await fetch(pollUrl, { cache: 'no-store' });
        if (res.ok) data = await res.json();
      }
    } catch {
      return null;
    }
    if (!data || data.ok !== true) return null;
    if (data.softWarnMs !== undefined) tsState.heartbeatSoftWarnMs = data.softWarnMs;
    if (data.hardIdleKillMs !== undefined) tsState.heartbeatHardIdleKillMs = data.hardIdleKillMs;
    if (data.bootId) tsState.lastBootId = data.bootId;
    if (Number.isFinite(Number(data.stateRev))) tsState.lastStateRev = Number(data.stateRev);
    if (data.terminal === true || (data.runState && data.runState !== 'running')) {
      await applyTerminalPayload({ doneData: data, mode: data.mode || mode, testFile: data.testFile || testFile });
    }
    return data;
  };

  const startStatusPolling = ({ jobId, mode, testFile }) => {
    if (!jobId || tsState.statusPollTimer || typeof setInterval !== 'function') return;
    appendConsoleLine(`\n${t('tests.runner.polling_status_fallback')}\n`);
    void pollRunStatusOnce({ jobId, mode, testFile });
    tsState.statusPollTimer = setInterval(() => {
      if (tsState.runStatus !== 'running' || tsState.activeJobId !== jobId) {
        stopStatusPolling();
        return;
      }
      void pollRunStatusOnce({ jobId, mode, testFile });
    }, 3000);
  };

  const attachToJobStream = ({ jobId, streamUrl = null, mode = 'smoke', testFile = null }) => {
    const resolvedUrl = streamUrl || (jobId ? `/api/studio/tests/stream?jobId=${encodeURIComponent(jobId)}` : null);
    if (!resolvedUrl || typeof EventSource === 'undefined') {
      if (jobId) startStatusPolling({ jobId, mode, testFile });
      return false;
    }
    stopStatusPolling();
    if (tsState.eventSource) {
      try { tsState.eventSource.close(); } catch {}
      tsState.eventSource = null;
    }
    const onDataChunk = ev => {
      tsState.lastOutputAtMs = Date.now();
      try {
        const parsed = JSON.parse(ev.data || '{}');
        const lineText = parsed.text ?? parsed.line ?? parsed.chunk ?? parsed.message;
        const out = typeof lineText === 'string'
          ? (lineText.length > 0 ? (lineText.endsWith('\n') ? lineText : `${lineText}\n`) : '')
          : `${ev.data || ''}\n`;
        if (out) {
          appendConsoleLine(out);
          trackLogProgress(out);
        }
      } catch {
        const out = `${ev.data || ''}\n`;
        appendConsoleLine(out);
        trackLogProgress(out);
      }
    };
    const onStderrChunk = ev => {
      tsState.lastOutputAtMs = Date.now();
      try {
        const parsed = JSON.parse(ev.data || '{}');
        const lineText = parsed.text ?? parsed.line ?? parsed.chunk ?? parsed.message;
        const out = typeof lineText === 'string'
          ? (lineText.length > 0 ? `[stderr] ${lineText.endsWith('\n') ? lineText : `${lineText}\n`}` : '')
          : `[stderr] ${ev.data || ''}\n`;
        if (out) {
          appendConsoleLine(out);
          trackLogProgress(out);
        }
      } catch {
        const out = `[stderr] ${ev.data || ''}\n`;
        appendConsoleLine(out);
        trackLogProgress(out);
      }
    };
    const onHeartbeat = ev => {
      try {
        const hb = JSON.parse(ev.data || '{}');
        tsState.lastHeartbeatAtMs = Date.now();
        if (hb.bootId) tsState.lastBootId = hb.bootId;
        if (Number.isFinite(Number(hb.stateRev))) tsState.lastStateRev = Number(hb.stateRev);
        if (Object.hasOwn(hb, 'softWarnMs')) tsState.heartbeatSoftWarnMs = hb.softWarnMs;
        if (Object.hasOwn(hb, 'hardIdleKillMs')) tsState.heartbeatHardIdleKillMs = hb.hardIdleKillMs;
        syncTestRunLiveBadges();
      } catch {}
    };

    const es = createResilientEventSource(resolvedUrl, {
      terminalEvents: ['done'],
      events: {
        stdout: onDataChunk,
        stderr: onStderrChunk,
        chunk: onDataChunk,
        log: onDataChunk,
        message: onDataChunk,
        heartbeat: onHeartbeat,
        done: async ev => {
          let doneData = {};
          try { doneData = JSON.parse(ev.data || '{}'); } catch {}
          await applyTerminalPayload({ doneData, mode, testFile });
        },
      },
      onReconnecting: ({ attempt, maxRetries }) => {
        appendConsoleLine(t('tests.n_reconnect_attempt_maxretries_in_progress_tests_log_n', { attempt: attempt, max_retries: maxRetries }));
      },
      onExhausted: () => {
        tsState.eventSource = null;
        if (tsState.runStatus === 'running' && jobId) {
          startStatusPolling({ jobId, mode, testFile });
        } else {
          clearTestRunTicker();
          if (tsState.runStatus === 'running') {
            tsState.runStatus = 'failed';
            appendConsoleLine(`\n${t('tests.runner.stream_reconnect_exhausted')}\n`);
          }
          syncTestRunLiveBadges();
          remountTestsIfActive();
        }
      },
    });
    tsState.eventSource = es;
    return true;
  };

  return { attachToJobStream, pollRunStatusOnce, stopStatusPolling };
}
