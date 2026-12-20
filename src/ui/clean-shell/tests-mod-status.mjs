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
// 测试轨道查询解析、测试脚本中文命名与测试台账汇总模型派生

import { normalizeRealTestSuite } from '../overview-ui.mjs';
import {
  ensureCleanShellState,
  formatHumanDurationMs,
  normalizeCleanSliceId,
} from './state-and-tree.mjs';

export function resolveActiveTestStatusQuery(state, curRepoId, lp = null, { useReleaseSelectedTrack = false } = {}) {
  const cleanState = ensureCleanShellState(state);
  const relState = cleanState.release || {};
  const effLp = lp || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const ptr = state?.currentRelease?.pointer || state?.currentRelease?.currentRelease || state?.currentRelease || null;
  const ptrSlices = ptr?.slices || state?.currentRelease?.slices || {};
  const sliceKeys = Object.keys(ptrSlices || {});
  const draftFromWizard = Object.values(state?.navState?.wizardBySlice || {}).find(s => s?.iterationDraft?.status === 'draft');
  const activeDraftSliceId = relState.draftStartedSliceByRepo?.[curRepoId]
    || draftFromWizard?.sliceId
    || (effLp?.activeTrack === 'draft' ? effLp?.activeSliceId : null)
    || null;
  const hasActiveDraft = Boolean(effLp?.activeTrack === 'draft' || activeDraftSliceId);
  const defaultSliceId = activeDraftSliceId
    || effLp?.activeSliceId
    || sliceKeys[0]
    || normalizeCleanSliceId(curRepoId);
  const selectedTrack = useReleaseSelectedTrack
    ? (relState.selectedTrackByRepo?.[curRepoId] || (hasActiveDraft ? 'draft' : 'release'))
    : (hasActiveDraft ? 'draft' : null);
  const querySliceId = selectedTrack === 'draft' ? defaultSliceId : null;
  const statusKey = `${curRepoId}::${selectedTrack || 'release'}::${querySliceId || ''}`;
  const statusUrl = `/api/studio/tests/status?repo=${encodeURIComponent(curRepoId)}${selectedTrack ? `&track=${encodeURIComponent(selectedTrack)}` : ''}${querySliceId ? `&sliceId=${encodeURIComponent(querySliceId)}` : ''}`;
  return { selectedTrack, querySliceId, defaultSliceId, hasActiveDraft, statusKey, statusUrl };
}

export function humanizeTestScriptTitle(filePath, fallbackTitle = '') {
  const base = String(filePath || '').split('/').pop() || '';
  const stem = base
    .replace(/\.test\.(?:mjs|js|ts|py)$/i, '')
    .replace(/\.(?:mjs|js|ts|py)$/i, '');
  const knownMap = [
    [/check-project/i, '项目结构与文档健康核验'],
    [/check-layout/i, '页面版面与排版核验'],
    [/check-stale|stale-limits/i, '过时表述与限制词排查'],
    [/coverage/i, '文档覆盖率与版本锁一致性验证'],
    [/editorial/i, '编辑规范与内容质量核验'],
    [/render-site|site-render|doc-render/i, '文档站渲染与构建验证'],
    [/search-index|search/i, '站内搜索索引验证'],
    [/mermaid|diagram|svg/i, '架构图表与主题适配验证'],
    [/adapter|plugin|manifest/i, '平台适配与清单同步验证'],
    [/smoke/i, '核心主链冒烟验证'],
    [/security|privacy|redact/i, '隐私脱敏与安全边界验证'],
    [/link|anchor|route/i, '站内链接与锚点可达性验证'],
    [/theme|dark|visual|css|style/i, '视觉主题与排版适配验证'],
    [/nav|sidebar|toc|menu/i, '导航目录与层级结构验证'],
    [/asset|media|image|lightbox/i, '图文媒体与灯箱交互验证'],
    [/markdown|md|parse/i, 'Markdown 解析与渲染验证'],
    [/build|pack|dist|release/i, '构建产物与发布打包验证'],
    [/e2e|journey/i, '端到端用户路径回归验证'],
    [/cli/i, '命令行入口与参数验证'],
    [/config/i, '配置解析与契约校验'],
    [/math/i, '核心算术模块验证'],
    [/rule/i, '业务规则校验'],
  ];
  if (fallbackTitle && /[\u4e00-\u9fff]/.test(fallbackTitle)) return fallbackTitle;
  for (const [re, cn] of knownMap) {
    if (re.test(stem)) return cn;
  }
  return fallbackTitle || (stem ? `${stem} 自动化验证` : '自动化验证脚本');
}

export function formatDisambiguatedTestScriptDisplay(tf, allTestFiles = [], fallbackTitle = '') {
  const filePath = String(tf?.path || tf?.name || '').trim();
  const norm = filePath.replace(/\\/g, '/');
  const parts = norm.split('/').filter(Boolean);
  const baseName = parts[parts.length - 1] || norm;
  const dupCount = (Array.isArray(allTestFiles) ? allTestFiles : []).filter(item => {
    const p = String(item?.path || item?.name || '').replace(/\\/g, '/');
    return (p.split('/').pop() || p) === baseName;
  }).length;
  const dirSegs = parts.slice(0, -1).filter(s => s !== 'tests' && s !== 'test' && s !== '__tests__');
  const modulePrefix = dirSegs.length > 0 ? dirSegs.slice(-2).join('/') : (parts.length > 1 ? parts.slice(0, -1).join('/') : '');
  const cnTitle = humanizeTestScriptTitle(filePath, fallbackTitle);
  const isPython = tf?.runtimeKind === 'python' || /\.py$/i.test(baseName);
  if (dupCount > 1 && modulePrefix) {
    return {
      primaryTitle: `${modulePrefix} / ${baseName}`,
      secondaryMeta: tf?.suiteGroup || modulePrefix,
      showBaseNameMeta: false,
    };
  }
  if (isPython && modulePrefix) {
    return {
      primaryTitle: `${modulePrefix} / ${baseName}`,
      secondaryMeta: tf?.suiteGroup || modulePrefix,
      showBaseNameMeta: false,
    };
  }
  return {
    primaryTitle: cnTitle,
    secondaryMeta: tf?.suiteGroup || tf?.moduleArea || (cnTitle !== baseName ? baseName : ''),
    showBaseNameMeta: cnTitle !== baseName,
  };
}

export function deriveTestsStatusModel({
  tsState,
  statusPayload,
  snap,
  curRepoId,
  statusQueryTrack,
}) {
  const activeSnap = snap && snap.repoId === curRepoId ? snap : null;
  const suiteSnap = (activeSnap?.testSuite && (
    activeSnap.testSuite.available
    || activeSnap.testSuite.e2eSpecs?.length
    || activeSnap.testSuite.planCriteria?.length
    || activeSnap.testSuite.runItems?.length
    || activeSnap.testSuite.testFiles?.length
  ))
    ? activeSnap
    : (statusPayload?.testSuite
      ? { testSuite: statusPayload.testSuite, nodes: activeSnap?.nodes || [], edges: activeSnap?.edges || [] }
      : activeSnap);
  const normalizedSuite = normalizeRealTestSuite(suiteSnap);
  const baseTestFiles = (Array.isArray(statusPayload?.testSuite?.testFiles) && statusPayload.testSuite.testFiles.length > 0)
    ? statusPayload.testSuite.testFiles
    : ((Array.isArray(statusPayload?.scripts) && statusPayload.scripts.length > 0)
      ? statusPayload.scripts
      : (normalizedSuite.testFiles.length > 0
        ? normalizedSuite.testFiles
        : (Array.isArray(statusPayload?.discoveredTestFilesDetailed) ? statusPayload.discoveredTestFilesDetailed : [])));
  const testFiles = baseTestFiles;
  const pythonFilesCount = testFiles.filter(f => f?.runtimeKind === 'python' || /\.py$/i.test(String(f?.path || f || ''))).length;
  const isPythonOnlySuite = testFiles.length > 0 && pythonFilesCount === testFiles.length;
  const remoteReceipt = statusPayload?.remoteReceipt || null;

  const latestReceiptStatus = statusPayload?.latestReceipt?.status || statusPayload?.lastRun?.status || null;
  const hasLocalPass = Boolean(statusPayload?.hasValidPassReceipt);
  const isSingleModeOnly = Boolean(statusPayload?.latestReceipt && statusPayload.latestReceipt.mode === 'single' && !hasLocalPass && !statusPayload?.lastPassedReceipt);
  const sftOverall = String(normalizedSuite.summary?.overallStatus || '');
  const sftSuiteCleanPass = Boolean(
    !isSingleModeOnly
    && normalizedSuite.summary.passedCount > 0
    && normalizedSuite.summary.failedCount === 0
    && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(sftOverall),
  );
  const hasLocalSuiteReceipt = Boolean(
    hasLocalPass
    || statusPayload?.lastPassedReceipt
    || (statusPayload?.latestReceipt && statusPayload.latestReceipt.mode !== 'single'),
  );
  const isDirtyAfterSuitePass = Boolean(statusPayload?.dirtySinceLastPass) && hasLocalSuiteReceipt;
  const lastFailed = latestReceiptStatus === 'failed' || normalizedSuite.summary.failedCount > 0 || tsState.runStatus === 'failed';
  const hasPassed = latestReceiptStatus === 'passed' || tsState.runStatus === 'passed';
  const isFullSuiteValidPass = Boolean(
    hasLocalPass
    && !statusPayload?.dirtySinceLastPass
    && !lastFailed,
  );
  const hasHistoricalSftPassOnly = Boolean(
    sftSuiteCleanPass
    && !hasLocalPass
    && !isDirtyAfterSuitePass
    && !lastFailed,
  );
  const isSmokeEmptyExplicit = Boolean(
    statusPayload?.hasSmokeScript !== true
    && normalizedSuite.summary.smokeCaseCount === 0
    && (normalizedSuite.summary.executedTotal > 0 || normalizedSuite.summary.e2eCaseCount > 0),
  );
  const isSmokeAvailable = !isSmokeEmptyExplicit;
  const hasVisualSignoffStale = Boolean(
    statusPayload?.threeTrackSummary?.eligible
    && statusPayload?.threeTrackSummary?.track1?.visualStale,
  );
  const hasRemotePassed = Boolean(isPythonOnlySuite && remoteReceipt && remoteReceipt.status === 'passed' && Number(remoteReceipt.failed || 0) === 0);
  const hasRemoteFailed = Boolean(isPythonOnlySuite && remoteReceipt && (remoteReceipt.status === 'failed' || Number(remoteReceipt.failed || 0) > 0));
  const gateMeta = isDirtyAfterSuitePass
    ? { label: '代码变更后待重跑实测', tone: 'amber' }
    : (lastFailed
      ? { label: '最近实测存在失败', tone: 'rose' }
      : (hasRemoteFailed
        ? { label: '远端实测存在失败项', tone: 'rose' }
        : (isPythonOnlySuite && remoteReceipt?.verifiedIndirect
          ? { label: '远端实测通过（间接证据）', tone: 'indigo' }
          : (hasRemotePassed
            ? { label: '已导入远端测试收据（待对齐提交或全量覆盖）', tone: 'amber' }
            : (isFullSuiteValidPass && hasVisualSignoffStale
              ? { label: '单测已过（版面巡检待重跑）', tone: 'amber' }
              : (isFullSuiteValidPass
                ? { label: '最新整套测试已通过', tone: 'emerald' }
                : (hasHistoricalSftPassOnly
                  ? { label: '已有历史实测收据（本机待复验）', tone: 'indigo' }
                  : (hasPassed
                    ? { label: isSmokeAvailable ? '部分单测已过（整套冒烟待跑）' : '单脚本已过（需跑全量解锁发布）', tone: 'amber' }
                    : { label: '尚未在本机试跑', tone: 'zinc' }))))))));

  const elapsedSecNow = tsState.runStatus === 'running' && tsState.startedAtMs
    ? Math.max(0, Math.floor((Date.now() - tsState.startedAtMs) / 1000))
    : 0;
  const isRunningFull = tsState.runStatus === 'running' && tsState.runningMode === 'full';
  const isRunningSmoke = tsState.runStatus === 'running' && tsState.runningMode === 'smoke';

  const summaryMeta = [
    ...(statusQueryTrack
      ? [{ label: statusQueryTrack === 'draft' ? '当前验证：草稿环境' : '当前验证：正式环境', tone: 'indigo' }]
      : []),
  ];

  const runtimeFallbackReceipt = statusPayload?.latestReceipt || statusPayload?.lastPassedReceipt || statusPayload?.lastRun || null;
  const effectiveRunItems = normalizedSuite.runItems.length > 0
    ? normalizedSuite.runItems
    : (runtimeFallbackReceipt && runtimeFallbackReceipt.status
      ? [{
          id: runtimeFallbackReceipt.receiptId || runtimeFallbackReceipt.jobId || 'runtime-suite-run',
          title: runtimeFallbackReceipt.mode === 'smoke' ? '全仓库冒烟验证套件' : '全仓库完整测试套件',
          verdict: runtimeFallbackReceipt.status === 'passed' ? 'passed' : 'failed',
          passed: runtimeFallbackReceipt.status === 'passed',
          disposition: 'executed',
          reason: `实测运行收据状态：${runtimeFallbackReceipt.status === 'passed' ? '全部通过' : '存在失败'}${testFiles.length > 0 ? `（覆盖 ${testFiles.length} 个验证脚本）` : ''}${runtimeFallbackReceipt.durationMs ? `，耗时 ${formatHumanDurationMs(runtimeFallbackReceipt.durationMs)}` : ''}。`,
        }]
      : []);
  const allSpecCases = normalizedSuite.e2eSpecs.flatMap(s => s.cases || []);
  const isScenarioTraceOnly = normalizedSuite.e2eSpecs.length > 0 && normalizedSuite.e2eSpecs.every(s => s.isScenarioProjection);
  const linkedScenarioCount = allSpecCases.filter(c => Array.isArray(c.linkedTestFiles) && c.linkedTestFiles.length > 0).length;
  const specCoverageClause = normalizedSuite.summary.e2eCaseCount > 0
    ? (isScenarioTraceOnly
      ? `验收场景覆盖 ${linkedScenarioCount} / ${normalizedSuite.summary.e2eCaseCount} 条`
      : `端到端用例 ${normalizedSuite.summary.e2eCaseCount} 条（冒烟 ${normalizedSuite.summary.smokeCaseCount} 条）`)
    : '';
  const testsMetricsSentence = normalizedSuite.summary.executedTotal > 0
    ? `${!hasLocalPass ? '历史归档收据通过（非本轮结论）' : '本轮实测通过'} ${normalizedSuite.summary.passedCount} / ${normalizedSuite.summary.executedTotal}${specCoverageClause ? ` | ${specCoverageClause}` : ''}。`
    : (runtimeFallbackReceipt && runtimeFallbackReceipt.status
      ? `实测脚本通过 ${runtimeFallbackReceipt.status === 'passed' ? Math.max(testFiles.length, 1) : 0} / ${Math.max(testFiles.length, 1)}${specCoverageClause ? ` | ${specCoverageClause}` : `（共 ${Math.max(testFiles.length, 1)} 个验证脚本已核收）`}。`
      : (isPythonOnlySuite
        ? (remoteReceipt?.verifiedIndirect
          ? `远端实测通过 ${remoteReceipt.passed} 项（覆盖全部 ${testFiles.length} 个 Python 脚本，提交一致，间接证据）${specCoverageClause ? ` | ${specCoverageClause}` : ''}。`
          : (remoteReceipt
            ? `已导入远端测试收据：通过 ${remoteReceipt.passed ?? 0} / 失败 ${remoteReceipt.failed ?? 0}（覆盖 ${remoteReceipt.matchedPythonCount ?? 0} / ${testFiles.length} 个脚本${remoteReceipt.staleReason ? `；${remoteReceipt.staleReason}` : ''}）${specCoverageClause ? ` | ${specCoverageClause}` : ''}。`
            : `已发现 ${testFiles.length} 个 Python 测试脚本（待远端工作站执行并导入收据）${specCoverageClause ? ` | ${specCoverageClause}` : ''}。`))
        : `${testFiles.length > 0 ? `共 ${testFiles.length} 个验证脚本待首次运行` : '尚未配置测试脚本'}${specCoverageClause ? ` | ${specCoverageClause}` : ''}。`));

  return {
    normalizedSuite,
    testFiles,
    pythonFilesCount,
    isPythonOnlySuite,
    gateMeta,
    isFullSuiteValidPass,
    hasHistoricalSftPassOnly,
    isSmokeAvailable,
    elapsedSecNow,
    isRunningFull,
    isRunningSmoke,
    summaryMeta,
    effectiveRunItems,
    testsMetricsSentence,
  };
}
