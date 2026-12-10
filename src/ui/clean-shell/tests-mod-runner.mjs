// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 测试流式执行控制器、实测工具栏与实时流式终端视图

import { createResilientEventSource } from '../tri-shell-state.mjs';
import { formatHumanDurationMs } from './state-and-tree.mjs';

export function createTestsRunnerController({
  doc,
  mk,
  badge,
  testBtn,
  state,
  tsState,
  curRepoId,
  statusQueryTrack,
  statusQuerySliceId,
  statusKey,
  testFiles,
  writable,
  apiPost,
  onToast,
  onRefreshRepo,
  onLoadTrials,
  fetchTestsStatus,
  remountTestsIfActive,
  opts,
}) {
  let consoleBodyRef = null;
  const appendConsoleLine = text => {
    const raw = String(text ?? '');
    if (!raw) return;
    const withNl = raw.endsWith('\n') ? raw : `${raw}\n`;
    tsState.consoleLogs.push(withNl);
    if (consoleBodyRef) {
      consoleBodyRef.textContent = tsState.consoleLogs.join('');
      if (typeof consoleBodyRef.scrollHeight === 'number') {
        consoleBodyRef.scrollTop = consoleBodyRef.scrollHeight;
      }
    }
  };

  const clearTestRunTicker = () => {
    if (tsState.runTimer) {
      clearInterval(tsState.runTimer);
      tsState.runTimer = null;
    }
  };

  const syncTestRunLiveBadges = () => {
    const elapsedSec = tsState.startedAtMs ? Math.max(0, Math.floor((Date.now() - tsState.startedAtMs) / 1000)) : 0;
    const passedHits = tsState.progressPassedCount || 0;
    const failedHits = tsState.progressFailedCount || 0;
    const scriptHits = tsState.progressScriptCount || 0;
    const totalScripts = testFiles.length;
    const liveStatusEl = doc?.querySelector?.('[data-testid="tests-live-status-badge"]');
    if (liveStatusEl && tsState.runStatus === 'running') {
      const progParts = [`执行中 ${elapsedSec}s`];
      if (scriptHits > 0 && totalScripts > 0 && tsState.runningMode !== 'single') {
        progParts.push(`脚本 ${Math.min(scriptHits, totalScripts)}/${totalScripts}`);
      }
      if (passedHits > 0 || failedHits > 0) {
        progParts.push(`通过 ${passedHits}${failedHits > 0 ? ` / 失败 ${failedHits}` : ''}`);
      }
      liveStatusEl.textContent = progParts.join(' | ');
    }
    const triggerTestId = tsState.runningMode === 'full'
      ? 'tests-run-full-btn'
      : (tsState.runningMode === 'smoke' ? 'tests-run-smoke-btn' : null);
    if (triggerTestId && tsState.runStatus === 'running') {
      const btnEl = doc?.querySelector?.(`[data-testid="${triggerTestId}"]`);
      if (btnEl) {
        btnEl.textContent = tsState.runningMode === 'full'
          ? `全量测试运行中 (${elapsedSec}s)…`
          : `冒烟测试运行中 (${elapsedSec}s)…`;
      }
    }
    opts.onBackgroundTestStateChange?.({
      running: tsState.runStatus === 'running',
      mode: tsState.runningMode,
      elapsedSec,
      repoId: curRepoId,
      passedHits,
      scriptHits,
      totalScripts,
    });
  };

  const trackLogProgress = text => {
    const lines = String(text || '').split(/\r?\n/);
    for (const ln of lines) {
      const t = ln.trim();
      if (!t) continue;
      if (/^(?:ok\s+\d+|✔|✓|PASS\b)/i.test(t)) tsState.progressPassedCount = (tsState.progressPassedCount || 0) + 1;
      if (/^(?:not ok\s+\d+|✖|✗|FAIL\b)/i.test(t)) tsState.progressFailedCount = (tsState.progressFailedCount || 0) + 1;
      if (/\.test\.(?:mjs|js|ts)\b/.test(t)) tsState.progressScriptCount = (tsState.progressScriptCount || 0) + 1;
    }
    syncTestRunLiveBadges();
  };

  const startTestRun = async ({ mode, testFile = null }) => {
    if (tsState.runStatus === 'running') return;
    opts.onUserBusinessAction?.();
    clearTestRunTicker();
    if (tsState.eventSource) { try { tsState.eventSource.close(); } catch {} tsState.eventSource = null; }
    tsState.runStatus = 'running';
    tsState.runningMode = mode;
    tsState.runningTestFile = testFile;
    tsState.startedAtMs = Date.now();
    tsState.progressPassedCount = 0;
    tsState.progressFailedCount = 0;
    tsState.progressScriptCount = 0;
    tsState.exitCode = null;
    tsState.durationMs = null;
    const modeLabel = mode === 'single' ? '单脚本试跑' : (mode === 'smoke' ? '冒烟测试集' : '全量回归集');
    const scriptHint = mode === 'single'
      ? (testFile ? ` | 文件：${testFile}` : '')
      : (testFiles.length > 0 ? ` | 预计覆盖 ${testFiles.length} 个测试脚本` : '');
    tsState.consoleLogs = [`正在启动测试运行（${modeLabel}${scriptHint}）…\n`];
    if (typeof setInterval === 'function') {
      tsState.runTimer = setInterval(() => {
        if (tsState.runStatus !== 'running') {
          clearTestRunTicker();
          return;
        }
        syncTestRunLiveBadges();
      }, 1000);
    }
    syncTestRunLiveBadges();
    remountTestsIfActive();
    const scrollConsoleIntoView = () => {
      try {
        const consoleEl = doc?.querySelector?.('[data-testid="tests-live-console"]');
        consoleEl?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } catch {}
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(scrollConsoleIntoView));
    } else {
      scrollConsoleIntoView();
    }

    try {
      if (typeof apiPost !== 'function') throw new Error('测试运行 API 未挂载');
      const started = await apiPost('/api/studio/tests/run', {
        repo: curRepoId,
        mode,
        ...(testFile ? { testFile } : {}),
        ...(statusQueryTrack ? { track: statusQueryTrack, sliceId: statusQuerySliceId } : {}),
      });
      tsState.activeJobId = started?.jobId || null;
      const streamUrl = started?.streamUrl
        || (started?.jobId ? `/api/studio/tests/stream?jobId=${encodeURIComponent(started.jobId)}` : null);

      if (streamUrl && typeof EventSource !== 'undefined') {
        const onDataChunk = ev => {
          try {
            const parsed = JSON.parse(ev.data || '{}');
            const lineText = parsed.text ?? parsed.line ?? parsed.chunk ?? parsed.message;
            if (typeof lineText === 'string') {
              if (lineText.length > 0) {
                const out = lineText.endsWith('\n') ? lineText : `${lineText}\n`;
                appendConsoleLine(out);
                trackLogProgress(out);
              }
            } else {
              const out = `${ev.data || ''}\n`;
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
          try {
            const parsed = JSON.parse(ev.data || '{}');
            const lineText = parsed.text ?? parsed.line ?? parsed.chunk ?? parsed.message;
            if (typeof lineText === 'string') {
              if (lineText.length > 0) {
                const out = `[stderr] ${lineText.endsWith('\n') ? lineText : `${lineText}\n`}`;
                appendConsoleLine(out);
                trackLogProgress(out);
              }
            } else {
              const out = `[stderr] ${ev.data || ''}\n`;
              appendConsoleLine(out);
              trackLogProgress(out);
            }
          } catch {
            const out = `[stderr] ${ev.data || ''}\n`;
            appendConsoleLine(out);
            trackLogProgress(out);
          }
        };
        const es = createResilientEventSource(streamUrl, {
          terminalEvents: ['done'],
          events: {
            stdout: onDataChunk,
            stderr: onStderrChunk,
            chunk: onDataChunk,
            log: onDataChunk,
            message: onDataChunk,
            done: async ev => {
              clearTestRunTicker();
              tsState.eventSource = null;
              let doneData = {};
              try { doneData = JSON.parse(ev.data || '{}'); } catch {}
              const exitCode = Number.isFinite(Number(doneData.exitCode)) ? Number(doneData.exitCode) : (doneData.ok === false ? 1 : 0);
              const durationMs = Number(doneData.durationMs) || 0;
              tsState.exitCode = exitCode;
              tsState.durationMs = durationMs;
              tsState.runStatus = exitCode === 0 ? 'passed' : 'failed';
              syncTestRunLiveBadges();
              if (testFile) {
                tsState.singleRunResults[testFile] = { status: tsState.runStatus, exitCode, durationMs };
              }
              const humanDur = formatHumanDurationMs(durationMs);
              const runSourcePrefix = testFile ? '单脚本测试' : (mode === 'full' ? '全量测试' : '冒烟测试');
              appendConsoleLine(`\n[完成] 退出码 ${exitCode} | 耗时 ${humanDur}\n`);
              delete tsState.statusByKey[statusKey];
              delete tsState.statusByRepo[curRepoId];
              fetchTestsStatus(true);
              await onRefreshRepo?.();
              onToast?.(
                exitCode === 0
                  ? `${runSourcePrefix}通过（${humanDur}）`
                  : `${runSourcePrefix}未通过（退出码 ${exitCode}，耗时 ${humanDur}）`,
                { tone: exitCode === 0 ? 'emerald' : 'warn' },
              );
              remountTestsIfActive();
            },
          },
          onReconnecting: ({ attempt, maxRetries }) => {
            appendConsoleLine(`\n[断线重连 ${attempt}/${maxRetries}] 正在按断点续接测试日志…\n`);
          },
          onExhausted: () => {
            clearTestRunTicker();
            tsState.eventSource = null;
            if (tsState.runStatus === 'running') {
              tsState.runStatus = 'failed';
              appendConsoleLine('\n[连接中断] 流式日志重连次数已达上限，已保留已收日志。\n');
            }
            syncTestRunLiveBadges();
            remountTestsIfActive();
          },
        });
        tsState.eventSource = es;
        return;
      }

      clearTestRunTicker();
      const code = Number.isFinite(Number(started?.exitCode)) ? Number(started.exitCode) : (started?.ok === false ? 1 : 0);
      tsState.exitCode = code;
      tsState.durationMs = Number(started?.durationMs) || 0;
      tsState.runStatus = code === 0 ? 'passed' : 'failed';
      syncTestRunLiveBadges();
      if (started?.output) appendConsoleLine(started.output);
      delete tsState.statusByKey[statusKey];
      delete tsState.statusByRepo[curRepoId];
      fetchTestsStatus(true);
      await onRefreshRepo?.();
      remountTestsIfActive();
    } catch (err) {
      clearTestRunTicker();
      tsState.runStatus = 'failed';
      syncTestRunLiveBadges();
      appendConsoleLine(`\n[错误] ${err?.message || '启动测试失败'}\n`);
      onToast?.(err?.message || '启动测试失败', { tone: 'warn' });
      remountTestsIfActive();
    }
  };

  const renderExecToolbarAndConsole = (root, { isSmokeAvailable, elapsedSecNow, isRunningFull, isRunningSmoke }) => {
    const smokeActionSpec = {
      label: isRunningSmoke ? `冒烟测试运行中 (${elapsedSecNow}s)…` : '运行冒烟集',
      testId: 'tests-run-smoke-btn',
      ...(isSmokeAvailable
        ? { accentClass: isRunningSmoke ? 'st-btn is-loading' : 'st-btn-install-cta' }
        : { className: `st-btn${isRunningSmoke ? ' is-loading' : ''}` }),
      disabled: !isSmokeAvailable || tsState.runStatus === 'running' || !writable,
      ...(!isSmokeAvailable ? { title: '当前项目暂无独立冒烟用例（冒烟 0 条），请直接运行全量测试' } : {}),
      onClick: () => { void startTestRun({ mode: 'smoke' }); },
    };
    const fullActionSpec = {
      label: isRunningFull ? `全量测试运行中 (${elapsedSecNow}s)…` : '运行全量测试',
      testId: 'tests-run-full-btn',
      ...(!isSmokeAvailable
        ? { accentClass: isRunningFull ? 'st-btn is-loading' : 'st-btn-install-cta' }
        : { className: `st-btn${isRunningFull ? ' is-loading' : ''}` }),
      disabled: tsState.runStatus === 'running' || !writable,
      onClick: () => { void startTestRun({ mode: 'full' }); },
    };

    const testsSecondary = [
      {
        label: tsState.sampleTrialOpen ? '收起最小样例试跑' : '最小样例试跑',
        testId: 'tests-run-sample-trial-btn',
        className: `st-btn${tsState.sampleTrialOpen ? ' is-active' : ''}`,
        disabled: tsState.runStatus === 'running' || !writable,
        ...(!writable ? { title: '当前处于只读浏览模式，无法启动最小样例试跑' } : {}),
        onClick: () => {
          if (!writable) return;
          tsState.sampleTrialOpen = !tsState.sampleTrialOpen;
          if (tsState.sampleTrialOpen && !state.trials && typeof onLoadTrials === 'function') {
            void Promise.resolve(onLoadTrials()).finally(() => {
              if ((!state.cleanTab || state.cleanTab === 'tests') && (!state.repoId || state.repoId === curRepoId)) {
                remountTestsIfActive();
              }
            });
          }
          remountTestsIfActive();
        },
      },
      isSmokeAvailable ? fullActionSpec : smokeActionSpec,
    ];
    if (tsState.runStatus === 'running') {
      testsSecondary.push({
        label: '停止运行',
        testId: 'tests-abort-run-btn',
        className: 'st-btn st-btn-amber',
        onClick: async () => {
          clearTestRunTicker();
          if (tsState.eventSource) { try { tsState.eventSource.close(); } catch {} tsState.eventSource = null; }
          tsState.runStatus = 'aborted';
          syncTestRunLiveBadges();
          if (typeof apiPost === 'function' && tsState.activeJobId) {
            await apiPost('/api/studio/tests/abort', { repo: curRepoId, jobId: tsState.activeJobId }).catch(() => null);
          }
          appendConsoleLine('\n[已停止] 测试运行已手动中止。\n');
          remountTestsIfActive();
        },
      });
    }

    const execBar = mk('div', null, 'st-card st-tests-exec-toolbar');
    execBar.setAttribute('data-testid', 'tests-action-toolbar');
    const execBarLeft = mk('div', null, 'st-focus-title-row');
    execBarLeft.append(
      mk('strong', '本机实测执行台'),
      mk('span', testFiles.length > 0 ? `全量覆盖 ${testFiles.length} 个脚本（运行期间可随时中止）` : '暂未扫描到可执行测试脚本', 'st-muted-xs'),
    );
    const execBarBtns = mk('div', null, 'st-graph-controls');
    const buildExecActionBtn = spec => {
      const cls = spec.accentClass ? `st-btn st-btn-xs ${spec.accentClass}` : (spec.className || 'st-btn st-btn-xs');
      const b = testBtn(spec.label, spec.testId || null, cls, spec.onClick, Boolean(spec.disabled));
      if (spec.title) b.title = spec.title;
      return b;
    };
    for (const secAct of testsSecondary) execBarBtns.append(buildExecActionBtn(secAct));
    execBarBtns.append(buildExecActionBtn(isSmokeAvailable ? smokeActionSpec : fullActionSpec));
    execBar.append(execBarLeft, execBarBtns);
    root.append(execBar);

    const showConsole = tsState.runStatus !== 'idle' || tsState.consoleLogs.length > 0;
    const consoleCard = mk('section', null, 'st-card st-wb-panel-card');
    consoleCard.setAttribute('data-testid', 'tests-live-console');
    consoleCard.hidden = !showConsole;
    if (showConsole) {
      const cHead = mk('div', null, 'st-focus-card-head');
      const statusBadge = tsState.runStatus === 'running'
        ? badge(`执行中 ${elapsedSecNow}s`, 'indigo', { withDot: true })
        : (tsState.runStatus === 'passed'
          ? badge(`已通过（${formatHumanDurationMs(tsState.durationMs || 0)}）`, 'emerald', { withDot: true })
          : (tsState.runStatus === 'failed'
            ? badge(`失败（退出码 ${tsState.exitCode ?? '?'}）`, 'rose', { withDot: true })
            : badge('已中止', 'zinc', { withDot: true })));
      statusBadge.setAttribute('data-testid', 'tests-live-status-badge');
      cHead.append(
        mk('strong', `实时流式测试终端${tsState.runningTestFile ? ` | ${tsState.runningTestFile}` : ''}`),
        (() => {
          const g = mk('div', null, 'st-graph-controls');
          g.append(
            statusBadge,
            testBtn('重新运行', 'tests-console-rerun-btn', 'st-btn st-btn-xs', () => {
              void startTestRun({
                mode: tsState.runningMode || 'smoke',
                testFile: tsState.runningTestFile || null,
              });
            }, tsState.runStatus === 'running'),
            testBtn('清空输出', 'tests-console-clear-btn', 'st-btn st-btn-xs', () => {
              tsState.consoleLogs = [];
              remountTestsIfActive();
            }, tsState.runStatus === 'running'),
            testBtn('收起终端', 'tests-console-close-btn', 'st-btn st-btn-xs', () => {
              tsState.consoleLogs = [];
              tsState.runStatus = 'idle';
              remountTestsIfActive();
            }, tsState.runStatus === 'running'),
          );
          return g;
        })(),
      );
      const pre = mk('pre', tsState.consoleLogs.join(''), 'st-exec-log clean-tests-console-body');
      pre.setAttribute('data-preserve-scroll', 'tests-live-console');
      consoleBodyRef = pre;
      consoleCard.append(cHead, pre);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          try { pre.scrollTop = pre.scrollHeight; } catch {}
        });
      }
    }
    root.append(consoleCard);
  };

  return { startTestRun, renderExecToolbarAndConsole };
}
