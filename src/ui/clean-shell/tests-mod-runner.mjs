// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-025
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU026
// @scenario S-027
// @scenario S-031
// @design design-studio-ui-architecture
// 测试流式执行控制器、实测工具栏与人类可读结构化测试结果面板（含可折叠原始日志）

import { describeDocumentIdentity, formatEntityHoverTooltip } from '../../human-semantic-summary.mjs';
import { createResilientEventSource } from '../tri-shell-state.mjs';
import { formatHumanDurationMs } from './state-and-tree.mjs';
import { renderRemoteOnlyExecToolbar } from './profile-verify-facets.mjs';
import { humanizeTestScriptTitle } from './tests-mod-status.mjs';
import { parseTestRunOutput } from './tests-tap-parser.mjs';

function buildStructuredConclusionText({ parsed, tsState, elapsedSecNow }) {
  const sum = parsed.summary;
  const exitText = `退出码 ${tsState.exitCode ?? (tsState.runStatus === 'passed' ? 0 : 1)}`;
  const durMs = Number.isFinite(Number(tsState.durationMs)) && Number(tsState.durationMs) > 0
    ? Number(tsState.durationMs)
    : sum.durationMs;
  const durStr = durMs !== null && durMs !== undefined ? formatHumanDurationMs(durMs) : '';

  if (tsState.runStatus === 'running') {
    const prog = sum.total > 0
      ? `已完成 ${sum.total} 项（通过 ${sum.passed}${sum.failed > 0 ? `，失败 ${sum.failed}` : ''}${sum.skipped > 0 ? `，跳过 ${sum.skipped}` : ''}）`
      : '正在等待测试输出首条结果';
    const curHint = parsed.currentSubtest ? ` | 当前执行：${parsed.currentSubtest}` : '';
    return `正在执行测试（已用时 ${elapsedSecNow} 秒）：${prog}${curHint}`;
  }
  if (tsState.runStatus === 'aborted') {
    return `测试运行已手动中止（已收集 ${sum.total} 项结果${durStr ? `，耗时 ${durStr}` : ''}）。`;
  }
  if (tsState.runStatus === 'failed') {
    if (sum.total > 0) {
      return `结论：共 ${sum.total} 项测试，其中 ${Math.max(sum.failed, 1)} 项未通过、${sum.passed} 项通过${sum.skipped > 0 ? `、${sum.skipped} 项跳过` : ''}（${exitText}${durStr ? ` | 耗时 ${durStr}` : ''}）。`;
    }
    return `结论：测试脚本执行失败（${exitText}${durStr ? ` | 耗时 ${durStr}` : ''}），请查看下方异常诊断或原始日志。`;
  }
  if (sum.total > 0) {
    if (sum.skipped > 0) {
      return `结论：共运行 ${sum.total} 项测试，通过 ${sum.passed} 项，按条件跳过 ${sum.skipped} 项（${exitText}${durStr ? ` | 耗时 ${durStr}` : ''}）。`;
    }
    return `结论：全部 ${sum.total} 项测试均已通过（${exitText}${durStr ? ` | 耗时 ${durStr}` : ''}）。`;
  }
  return `结论：测试运行已完成（${exitText}${durStr ? ` | 耗时 ${durStr}` : ''}）。`;
}

export function renderParsedTestResultsContent({
  mk,
  badge,
  tsState,
  elapsedSecNow = 0,
}) {
  const frag = [];
  const parsed = parseTestRunOutput(tsState.consoleLogs, {
    runStatus: tsState.runStatus,
    exitCode: tsState.exitCode,
    durationMs: tsState.durationMs,
    runningMode: tsState.runningMode,
    testFile: tsState.runningTestFile,
  });

  // 1. 结论句与计数胶囊条
  const summaryBox = mk('div', null, 'st-tests-result-summary');
  summaryBox.setAttribute('data-testid', 'tests-result-summary');
  const conclusionEl = mk('div', buildStructuredConclusionText({ parsed, tsState, elapsedSecNow }), 'st-tests-conclusion-text');
  conclusionEl.setAttribute('data-testid', 'tests-conclusion-text');
  summaryBox.append(conclusionEl);

  const pills = mk('div', null, 'st-graph-controls st-tests-summary-pills');
  const sum = parsed.summary;
  if (sum.total > 0 || tsState.runStatus !== 'running') {
    pills.append(badge(`总计 ${sum.total} 项`, 'zinc'));
    pills.append(badge(`通过 ${sum.passed}`, sum.passed > 0 ? 'emerald' : 'zinc', { withDot: sum.passed > 0 }));
    if (sum.failed > 0 || tsState.runStatus === 'failed') {
      pills.append(badge(`失败 ${sum.failed}`, 'rose', { withDot: true }));
    }
    if (sum.skipped > 0) {
      pills.append(badge(`跳过 ${sum.skipped}`, 'amber', { withDot: true }));
    }
  }
  const durMs = Number.isFinite(Number(tsState.durationMs)) && Number(tsState.durationMs) > 0
    ? Number(tsState.durationMs)
    : sum.durationMs;
  if (durMs !== null && durMs !== undefined) {
    pills.append(badge(`耗时 ${formatHumanDurationMs(durMs)}`, 'indigo'));
  }
  summaryBox.append(pills);
  frag.push(summaryBox);

  // 2. 失败用例与错误高亮诊断区
  if (parsed.failedItems.length > 0 || (tsState.runStatus === 'failed' && parsed.stderrHighlights.length > 0)) {
    const failCard = mk('div', null, 'st-tests-failure-highlights');
    failCard.setAttribute('data-testid', 'tests-failure-highlights');
    failCard.append(mk('div', '失败项与异常诊断', 'st-tests-failure-head'));
    for (const fi of parsed.failedItems) {
      const fRow = mk('div', null, 'st-tests-failure-item');
      const fTitle = fi.suiteName ? `${fi.suiteName} / ${fi.title}` : fi.title;
      fRow.append(mk('div', fTitle, 'st-test-case-title'));
      const detailParts = [];
      if (fi.errorCode) detailParts.push(`错误码：${fi.errorCode}`);
      if (fi.expected !== undefined || fi.actual !== undefined) {
        const expText = fi.expected !== undefined ? String(fi.expected).trim() : '';
        const actText = fi.actual !== undefined ? String(fi.actual).trim() : '';
        if (expText !== '' || actText !== '') {
          detailParts.push(`期望 ${expText || '(未提供)'}，实际 ${actText || '(未提供)'}`);
        }
      }
      if (fi.errorSummary) detailParts.push(fi.errorSummary);
      else if (fi.stackTop) detailParts.push(fi.stackTop);
      if (detailParts.length > 0) {
        fRow.append(mk('div', detailParts.join(' | '), 'st-muted-xs st-tests-error-detail'));
      }
      failCard.append(fRow);
    }
    if (parsed.failedItems.length === 0 && parsed.stderrHighlights.length > 0) {
      failCard.append(mk('div', parsed.stderrHighlights.join('\n'), 'st-muted-xs st-tests-error-detail'));
    }
    frag.push(failCard);
  }

  // 3. 逐项可读测试列表
  const listHost = mk('div', null, 'st-tests-parsed-list');
  listHost.setAttribute('data-testid', 'tests-parsed-items-list');
  if (parsed.items.length > 0) {
    const distinctSuites = new Set(parsed.items.map(it => it.suiteName).filter(Boolean));
    const showSuiteContext = distinctSuites.size > 1;
    for (const item of parsed.items) {
      const row = mk('div', null, `list-row st-test-result-row is-${item.status}`);
      row.setAttribute('data-testid', `tests-result-item-${item.status}`);
      const left = mk('div', null, 'st-tests-item-main');
      const titleLine = mk('div', null, 'st-tests-case-title-line');
      const statusLabel = item.status === 'passed'
        ? '通过'
        : (item.status === 'failed' ? '失败' : (item.status === 'todo' ? '待办' : '跳过'));
      const statusTone = item.status === 'passed'
        ? 'emerald'
        : (item.status === 'failed' ? 'rose' : 'amber');
      titleLine.append(
        badge(statusLabel, statusTone, { withDot: true }),
        mk('span', item.title, 'st-test-case-title'),
      );
      left.append(titleLine);
      if (showSuiteContext && item.suiteName) {
        left.append(mk('div', `所属分组：${item.suiteName}`, 'st-muted-xs'));
      }
      if (item.status === 'skipped' && item.skipReason) {
        left.append(mk('div', `跳过说明：${item.skipReason}`, 'st-muted-xs'));
      }
      if (item.status === 'failed' && item.errorSummary) {
        left.append(mk('div', item.errorSummary.split('\n')[0], 'st-muted-xs st-tests-error-detail'));
      }
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      if (item.durationMs !== null && item.durationMs !== undefined) {
        right.append(mk('span', formatHumanDurationMs(item.durationMs), 'st-muted-xs st-tabular'));
      }
      row.append(left, right);
      listHost.append(row);
    }
  } else if (tsState.runStatus === 'running') {
    const waitMsg = parsed.latestLine
      ? `正在运行测试脚本，当前输出：${parsed.latestLine.slice(0, 140)}`
      : '正在启动并运行测试脚本，用例结果将在此实时更新…';
    listHost.append(mk('div', waitMsg, 'st-muted-xs st-tests-live-placeholder'));
  } else {
    listHost.append(mk(
      'div',
      `该脚本未输出标准用例逐条记录（共采集 ${parsed.rawLineCount} 行原始输出），请按需展开下方「查看原始终端日志」核对详情。`,
      'st-muted-xs st-tests-live-placeholder',
    ));
  }
  frag.push(listHost);
  if (parsed.items.length > 5) {
    const hint = mk('div', `共 ${parsed.items.length} 条结果，可在上方列表内向下滚动查看其余条目`, 'st-tests-scroll-hint');
    hint.setAttribute('data-testid', 'tests-parsed-scroll-hint');
    frag.push(hint);
  }
  return { frag, parsed };
}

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
  let rawLogSummaryRef = null;
  let rawLogFoldRef = null;
  let resultsBodyRef = null;
  let lastParsedSnapshot = null;
  let liveRefreshTimer = null;

  const computeElapsedSec = () => (
    tsState.startedAtMs ? Math.max(0, Math.floor((Date.now() - tsState.startedAtMs) / 1000)) : 0
  );

  const refreshLiveConclusionTextOnly = elapsedSec => {
    const conclusionNode = resultsBodyRef?.querySelector?.('[data-testid="tests-conclusion-text"]')
      || doc?.querySelector?.('[data-testid="tests-conclusion-text"]');
    if (!conclusionNode) return;
    const parsedSnapshot = lastParsedSnapshot || parseTestRunOutput(tsState.consoleLogs, {
      runStatus: tsState.runStatus,
      exitCode: tsState.exitCode,
      durationMs: tsState.durationMs,
      runningMode: tsState.runningMode,
      testFile: tsState.runningTestFile,
    });
    lastParsedSnapshot = parsedSnapshot;
    conclusionNode.textContent = buildStructuredConclusionText({
      parsed: parsedSnapshot,
      tsState,
      elapsedSecNow: elapsedSec,
    });
  };

  const syncTestRunLiveBadges = (elapsedSecOverride = null, { syncConclusion = true } = {}) => {
    const elapsedSec = Number.isFinite(elapsedSecOverride) ? elapsedSecOverride : computeElapsedSec();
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
    if (syncConclusion && tsState.runStatus === 'running') {
      refreshLiveConclusionTextOnly(elapsedSec);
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

  const refreshStructuredResultsInPlace = () => {
    if (!resultsBodyRef) return;
    const elapsedSec = computeElapsedSec();
    const { frag, parsed } = renderParsedTestResultsContent({
      mk,
      badge,
      tsState,
      elapsedSecNow: elapsedSec,
    });
    lastParsedSnapshot = parsed;
    resultsBodyRef.replaceChildren(...frag);
    if (rawLogSummaryRef) {
      rawLogSummaryRef.textContent = `查看原始终端日志（共 ${parsed.rawLineCount} 行）`;
    }
    if (tsState.runStatus === 'running') {
      syncTestRunLiveBadges(elapsedSec, { syncConclusion: false });
    }
  };

  const scheduleStructuredRefresh = (immediate = false) => {
    if (immediate) {
      if (liveRefreshTimer) {
        clearTimeout(liveRefreshTimer);
        liveRefreshTimer = null;
      }
      refreshStructuredResultsInPlace();
      return;
    }
    if (liveRefreshTimer) return;
    liveRefreshTimer = setTimeout(() => {
      liveRefreshTimer = null;
      refreshStructuredResultsInPlace();
    }, 100);
  };

  const appendConsoleLine = text => {
    const raw = String(text ?? '');
    if (!raw) return;
    const withNl = raw.endsWith('\n') ? raw : `${raw}\n`;
    tsState.consoleLogs.push(withNl);
    if (consoleBodyRef) {
      consoleBodyRef.textContent = tsState.consoleLogs.join('');
      if (rawLogFoldRef?.open && typeof consoleBodyRef.scrollHeight === 'number') {
        consoleBodyRef.scrollTop = consoleBodyRef.scrollHeight;
      }
    }
    const hasStructuralMarker = /(?:^|\n)\s*(?:ok|not ok)\s+\d+|#\s*(?:Subtest|tests|pass|fail)|\[完成\]|\[stderr\]/i.test(withNl);
    scheduleStructuredRefresh(hasStructuralMarker);
  };

  const clearTestRunTicker = () => {
    if (tsState.runTimer) {
      clearInterval(tsState.runTimer);
      tsState.runTimer = null;
    }
    if (liveRefreshTimer) {
      clearTimeout(liveRefreshTimer);
      liveRefreshTimer = null;
    }
  };

  const trackLogProgress = text => {
    const lines = String(text || '').split(/\r?\n/);
    for (const ln of lines) {
      const t = ln.trim();
      if (!t) continue;
      if (/^(?:ok\s+\d+|✔|✓|PASS\b)/i.test(t) && !/#\s*(?:SKIP|TODO)\b/i.test(t)) {
        tsState.progressPassedCount = (tsState.progressPassedCount || 0) + 1;
      }
      if (/^(?:not ok\s+\d+|✖|✗|FAIL\b)/i.test(t)) {
        tsState.progressFailedCount = (tsState.progressFailedCount || 0) + 1;
      }
      if (/\.test\.(?:mjs|js|ts)\b/.test(t)) {
        tsState.progressScriptCount = (tsState.progressScriptCount || 0) + 1;
      }
    }
    syncTestRunLiveBadges();
  };

  const startTestRun = async ({ mode, testFile = null }) => {
    if (!writable || tsState.runStatus === 'running') return;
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
    tsState.rawLogOpen = false;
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
        const toolbarEl = doc?.querySelector?.('[data-testid="tests-action-toolbar"]');
        const rect = consoleEl?.getBoundingClientRect?.();
        const tRect = toolbarEl?.getBoundingClientRect?.();
        const winH = doc?.defaultView?.innerHeight || 800;
        if (!consoleEl || !rect || rect.top <= winH - 120) return;
        const scrollHost = doc?.getElementById?.('st-main-canvas');
        if (scrollHost && typeof scrollHost.scrollTop === 'number' && tRect) {
          const hostTop = scrollHost.getBoundingClientRect?.()?.top ?? 0;
          const maxSafeScroll = Math.max(0, Math.floor(tRect.top - hostTop - 12));
          const wantScroll = Math.max(0, Math.ceil(rect.top - (winH - 220)));
          const delta = Math.min(wantScroll, maxSafeScroll);
          if (delta > 0) {
            if (typeof scrollHost.scrollBy === 'function') {
              scrollHost.scrollBy({ top: delta, behavior: 'smooth' });
            } else {
              scrollHost.scrollTop += delta;
            }
          }
        } else if (!tRect || tRect.top >= 120) {
          (toolbarEl || consoleEl).scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }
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
      if (testFile) {
        tsState.singleRunResults[testFile] = {
          status: tsState.runStatus,
          exitCode: code,
          durationMs: tsState.durationMs,
        };
      }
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

  const renderExecToolbarAndConsole = (root, { isSmokeAvailable, isRemoteOnlySuite = false, elapsedSecNow, isRunningFull, isRunningSmoke, renderCustomToolbar = null }) => {
    if (isRemoteOnlySuite) {
      const { execBar, roleGuide } = renderRemoteOnlyExecToolbar({
        mk,
        testBtn,
        testFilesCount: testFiles.length,
        isRunning: tsState.runStatus === 'running',
        writable,
        onJumpToRemoteImport: () => {
          tsState.remoteImportOpen = true;
          tsState.remoteImportError = null;
          remountTestsIfActive();
          const targetEl = doc?.querySelector?.('[data-testid="tests-remote-receipt-card"]');
          if (targetEl && typeof targetEl.scrollIntoView === 'function') {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        },
      });
      root.append(execBar, roleGuide);
    } else {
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
      title: writable
        ? '运行全部自动化测试脚本；全部通过后才可解锁正式发布'
        : '当前处于只读浏览模式，无法启动全量测试',
      onClick: () => { void startTestRun({ mode: 'full' }); },
    };

    const testsSecondary = [
      {
        label: tsState.sampleTrialOpen ? '收起最小样例试跑' : '最小样例试跑',
        testId: 'tests-run-sample-trial-btn',
        className: `st-btn${tsState.sampleTrialOpen ? ' is-active' : ''}`,
        disabled: tsState.runStatus === 'running' || !writable,
        title: writable
          ? '不改动项目文件，用最小真实输入试跑一遍产出预览'
          : '当前处于只读浏览模式，无法启动最小样例试跑',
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

    const buildExecActionBtn = spec => {
      const cls = spec.accentClass ? `st-btn st-btn-xs ${spec.accentClass}` : (spec.className || 'st-btn st-btn-xs');
      const b = testBtn(spec.label, spec.testId || null, cls, spec.onClick, Boolean(spec.disabled));
      if (spec.title) b.title = spec.title;
      return b;
    };
    const actionButtonEls = [
      ...testsSecondary.map(buildExecActionBtn),
      buildExecActionBtn(isSmokeAvailable ? smokeActionSpec : fullActionSpec),
    ];
    if (typeof renderCustomToolbar === 'function') {
      root.append(renderCustomToolbar(actionButtonEls));
    } else {
      const execBar = mk('div', null, 'st-card st-tests-exec-toolbar');
      execBar.setAttribute('data-testid', 'tests-action-toolbar');
      const execBarLeft = mk('div', null, 'st-focus-title-row');
      execBarLeft.append(
        mk('strong', '本机实测执行台'),
        mk('span', testFiles.length > 0 ? `全量覆盖 ${testFiles.length} 个脚本（运行期间可随时中止）` : '暂未扫描到可执行测试脚本', 'st-muted-xs'),
      );
      const execBarBtns = mk('div', null, 'st-graph-controls');
      for (const btnEl of actionButtonEls) execBarBtns.append(btnEl);
      execBar.append(execBarLeft, execBarBtns);
      const roleGuide = mk(
        'div',
        isSmokeAvailable
          ? '分工说明：「运行冒烟集」适合改动后快速复核；「运行全量测试」跑完所有脚本以解锁发布；「最小样例试跑」先看最小真实样本产出；下方列表可单脚本试跑。'
          : '分工说明：「运行全量测试」会跑完所有脚本以解锁发布（本项目无独立冒烟集）；「最小样例试跑」先看真实输入产出预览；下方列表支持单脚本抽测。',
        'st-tests-role-guide',
      );
      roleGuide.setAttribute('data-testid', 'tests-action-role-guide');
      root.append(execBar, roleGuide);
    }
    }

    const showConsole = tsState.runStatus !== 'idle' || tsState.consoleLogs.length > 0;
    const consoleCard = mk('section', null, 'st-card st-wb-panel-card st-tests-result-card');
    consoleCard.setAttribute('data-testid', 'tests-live-console');
    consoleCard.hidden = !showConsole;
    if (showConsole) {
      const cHead = mk('div', null, 'st-focus-card-head');
      const statusBadge = tsState.runStatus === 'running'
        ? badge(`执行中 ${elapsedSecNow}s`, 'indigo', { withDot: true })
        : (tsState.runStatus === 'passed'
          ? badge(`已通过（${formatHumanDurationMs(tsState.durationMs || 0)}）`, 'emerald', { withDot: true })
          : (tsState.runStatus === 'failed'
            ? badge(`未通过（退出码 ${tsState.exitCode ?? '?'}）`, 'rose', { withDot: true })
            : badge('已中止', 'zinc', { withDot: true })));
      statusBadge.setAttribute('data-testid', 'tests-live-status-badge');

      const singleTitle = tsState.runningTestFile
        ? (() => {
            const idInfo = describeDocumentIdentity(tsState.runningTestFile, '');
            const baseName = String(tsState.runningTestFile || '').split('/').pop() || tsState.runningTestFile;
            const customFallback = idInfo.title && idInfo.title !== tsState.runningTestFile && idInfo.title !== baseName
              ? idInfo.title
              : '';
            return humanizeTestScriptTitle(tsState.runningTestFile, customFallback);
          })()
        : '';
      const consoleHeading = tsState.runningMode === 'single' && singleTitle
        ? `单脚本实测结果：${singleTitle}`
        : (tsState.runningMode === 'smoke'
          ? '冒烟测试实测结果'
          : (tsState.runningMode === 'full' ? '全量测试实测结果' : '本机实测结果'));
      const headingEl = mk('strong', consoleHeading);
      if (tsState.runningTestFile) {
        consoleCard.dataset.filePath = tsState.runningTestFile;
        headingEl.title = formatEntityHoverTooltip({ title: singleTitle || consoleHeading, path: tsState.runningTestFile });
      }

      cHead.append(
        headingEl,
        (() => {
          const g = mk('div', null, 'st-graph-controls');
          g.append(
            statusBadge,
            (() => {
              const rerunBtn = testBtn('重新运行', 'tests-console-rerun-btn', 'st-btn st-btn-xs', () => {
                void startTestRun({
                  mode: tsState.runningMode || 'smoke',
                  testFile: tsState.runningTestFile || null,
                });
              }, tsState.runStatus === 'running' || !writable);
              if (!writable) rerunBtn.title = '当前处于只读浏览模式，不可重新运行测试';
              return rerunBtn;
            })(),
            testBtn('清空输出', 'tests-console-clear-btn', 'st-btn st-btn-xs', () => {
              tsState.consoleLogs = [];
              tsState.rawLogOpen = false;
              remountTestsIfActive();
            }, tsState.runStatus === 'running'),
            testBtn('收起结果', 'tests-console-close-btn', 'st-btn st-btn-xs', () => {
              tsState.consoleLogs = [];
              tsState.runStatus = 'idle';
              tsState.rawLogOpen = false;
              remountTestsIfActive();
            }, tsState.runStatus === 'running'),
          );
          return g;
        })(),
      );

      const resultsHost = mk('div', null, 'st-tests-results-body');
      resultsHost.setAttribute('data-testid', 'tests-results-body');
      const { frag, parsed } = renderParsedTestResultsContent({
        mk,
        badge,
        tsState,
        elapsedSecNow,
      });
      lastParsedSnapshot = parsed;
      resultsHost.append(...frag);
      resultsBodyRef = resultsHost;

      const rawFold = mk('details', null, 'st-tests-raw-log-fold');
      rawFold.setAttribute('data-testid', 'tests-raw-log-fold');
      rawFold.setAttribute('data-preserve-key', 'tests-raw-log-fold');
      rawFold.open = Boolean(tsState.rawLogOpen);
      const rawSummary = mk('summary', `查看原始终端日志（共 ${parsed.rawLineCount} 行）`);
      rawSummary.setAttribute('data-testid', 'tests-raw-log-summary');
      rawFold.addEventListener('toggle', () => {
        tsState.rawLogOpen = Boolean(rawFold.open);
        if (rawFold.open && consoleBodyRef && typeof consoleBodyRef.scrollHeight === 'number') {
          consoleBodyRef.scrollTop = consoleBodyRef.scrollHeight;
        }
      });
      const pre = mk('pre', tsState.consoleLogs.join(''), 'st-exec-log clean-tests-console-body');
      pre.setAttribute('data-preserve-scroll', 'tests-live-console');
      consoleBodyRef = pre;
      rawLogSummaryRef = rawSummary;
      rawLogFoldRef = rawFold;
      rawFold.append(rawSummary, pre);

      consoleCard.append(cHead, resultsHost, rawFold);
    } else {
      consoleBodyRef = null;
      rawLogSummaryRef = null;
      rawLogFoldRef = null;
      resultsBodyRef = null;
    }
    root.append(consoleCard);
  };

  return { startTestRun, renderExecToolbarAndConsole };
}
