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
// 测试工作台主区卡片：最小样例试跑面板、首屏脚本与收据摘要卡、验收场景覆盖追踪与端到端用例卡

import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import { buildE2eCaseFailureSnippet } from './tests-mod-bugfix.mjs';
import {
  classifyRunItemOutcome,
  sanitizeRealInspectorCopy,
} from '../overview-ui.mjs';
import { mountSampleTrialPanel } from '../stb-ui.mjs';
import { formatTestCaseDisplayId } from '../tri-shell-state.mjs';
import {
  extractErrorCodeAndStatus,
  formatHumanDurationMs,
} from './state-and-tree.mjs';
import { formatDisambiguatedTestScriptDisplay, humanizeTestScriptTitle } from './tests-mod-status.mjs';

export function renderTestsSampleTrialSection({
  doc,
  mk,
  state,
  tsState,
  writable,
  opts,
  onLoadTrials,
  onToast,
  remountTestsIfActive,
}) {
  const trialWrap = mk('div', null, 'st-focus-stack');
  if (tsState.trialError) {
    const errBanner = mk('div', tsState.trialError, 'st-notice-banner is-warn');
    errBanner.setAttribute('data-testid', 'tests-trial-error-banner');
    if (tsState.trialErrorDetail) errBanner.title = `错误码：${tsState.trialErrorDetail}`;
    trialWrap.append(errBanner);
  }
  const trialHost = mk('div');
  mountSampleTrialPanel(trialHost, {
    doc,
    state,
    trialsData: state.trials,
    writable,
    onRunTrial: async (spec, triggerBtn) => {
      if (typeof opts.onRunTrial !== 'function' || tsState.trialRunning) return;
      tsState.trialRunning = true;
      tsState.trialError = null;
      tsState.trialErrorDetail = '';
      remountTestsIfActive();
      try {
        const res = await opts.onRunTrial({ ...spec, hitlConfirmed: true }, triggerBtn);
        if (res?.trial?.trialId) state.rtSelectedTrialId = res.trial.trialId;
        if (res?.stbEntry?.id) state.rtSelectedStbId = res.stbEntry.id;
        if (typeof onLoadTrials === 'function') {
          await Promise.resolve(onLoadTrials()).catch(() => null);
        }
        onToast?.('最小样例沙箱试跑已完成', { tone: 'emerald' });
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        const noAvailableHost = status === 503 || code === 'NO_AVAILABLE_HOST';
        tsState.trialError = noAvailableHost
          ? '当前未检测到可用的本机执行引擎，请先安装并登录 Claude Code、Codex、Kimi Code 或 DeepSeek Harness 后再启动试跑。'
          : (err?.message || '最小样例试跑失败');
        tsState.trialErrorDetail = noAvailableHost
          ? `HTTP ${status || 503}${code ? ` ${code}` : ''}`
          : '';
        onToast?.(tsState.trialError, { tone: 'warn' });
      } finally {
        tsState.trialRunning = false;
        remountTestsIfActive();
      }
    },
    onOpenStbTrace: () => {
      tsState.stbOpen = true;
      remountTestsIfActive();
    },
  });
  trialWrap.append(trialHost);
  return trialWrap;
}

export function renderTestsPrimacyScriptsCard({
  doc,
  mk,
  badge,
  testBtn,
  state,
  tsState,
  statusPayload,
  normalizedSuite,
  testFiles,
  effectiveRunItems,
  isFullSuiteValidPass,
  hasHistoricalSftPassOnly,
  writable,
  startTestRun,
}) {
  const primacyCard = mk('section', null, 'st-card real-repo-panel-card');
  primacyCard.setAttribute('data-testid', 'tests-primacy-scripts-summary-card');
  const pHead = mk('div', null, 'st-focus-card-head');
  const pHeadLeft = mk('div', null, 'st-graph-controls');
  pHeadLeft.append(
    mk('strong', `本轮待跑验证脚本 (${testFiles.length} 个) 与历史已归档收据 (${effectiveRunItems.length} 条，仅作追溯)`),
    badge(
      normalizedSuite.summary.executedTotal > 0
        ? `历史基线通过 ${normalizedSuite.summary.passedCount}/${normalizedSuite.summary.executedTotal}（非本轮）${normalizedSuite.summary.skippedCount > 0 ? ` | 跳过 ${normalizedSuite.summary.skippedCount}` : ''}`
        : (testFiles.every(f => f?.runtimeKind === 'python' || /\.py$/i.test(String(f?.path || f || '')))
          ? `已纳管 ${testFiles.length} 个远端脚本`
          : `${testFiles.length} 个脚本就绪`),
      normalizedSuite.summary.failedCount > 0 ? 'rose' : (normalizedSuite.summary.skippedCount > 0 ? 'amber' : 'indigo'),
      { withDot: true },
    ),
  );
  const expandAllBtn = testBtn(`展开全部 ${testFiles.length} 个脚本与收据明细`, 'tests-primacy-expand-all-btn', 'st-btn st-btn-xs', () => {
    const fold = doc?.querySelector?.('[data-testid="tests-diagnostics-fold"]');
    if (fold) {
      fold.open = true;
      fold.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  });
  pHead.append(pHeadLeft, expandAllBtn);
  primacyCard.append(pHead);

  if (effectiveRunItems.length > 0) {
    const skippedItems = effectiveRunItems.filter(r => classifyRunItemOutcome(r).tone === 'amber' || String(r.disposition || '').includes('skip'));
    const failedItems = effectiveRunItems.filter(r => classifyRunItemOutcome(r).tone === 'rose');
    const passedItems = effectiveRunItems.filter(r => classifyRunItemOutcome(r).tone === 'emerald');
    const recSummaryParts = [`已核收 ${effectiveRunItems.length} 条收据：通过 ${passedItems.length} 条`];
    if (skippedItems.length > 0) {
      const rawSkipReason = sanitizeRealInspectorCopy(skippedItems[0]?.reason || skippedItems[0]?.title || '按范围跳过', state.navState).trim();
      const skipReason = rawSkipReason.length > 72
        ? `${rawSkipReason.slice(0, 72).replace(/[，、；：,\s（(]+$/, '')}…`
        : rawSkipReason;
      recSummaryParts.push(`按范围跳过 ${skippedItems.length} 条（${skipReason}）`);
    }
    if (failedItems.length > 0) recSummaryParts.push(`失败 ${failedItems.length} 条`);
    primacyCard.append(mk('div', recSummaryParts.join(' | '), 'st-muted-xs'));
  }

  if (testFiles.length > 0) {
    const quickList = mk('div', null, 'real-repo-case-list st-primacy-scripts-list');
    testFiles.slice(0, 4).forEach((tf, idx) => {
      const filePath = tf.path || tf.name || '';
      const isPythonFile = tf.runtimeKind === 'python' || /\.py$/i.test(filePath);
      const tfIdentity = describeDocumentIdentity(filePath, tf.displayTitle || tf.title || '');
      const baseName = filePath.split('/').pop() || filePath;
      const disp = formatDisambiguatedTestScriptDisplay(tf, testFiles, tfIdentity.title !== tf.name ? tfIdentity.title : '');
      const row = mk('div', null, 'list-row');
      row.title = formatEntityHoverTooltip({ title: disp.primaryTitle, path: filePath });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', disp.primaryTitle, 'st-primary-title'),
        ...(isPythonFile ? [badge('Python', 'zinc')] : []),
        ...(disp.showBaseNameMeta ? [mk('span', baseName, 'st-muted-xs')] : []),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      const singleRes = tsState.singleRunResults[filePath] || statusPayload?.scriptStatuses?.[filePath] || null;
      if (isPythonFile) {
        const rr = statusPayload?.remoteReceipt || null;
        if (rr?.verifiedIndirect) {
          right.append(badge('远端实测通过（间接证据）', 'indigo', { withDot: true }));
        } else {
          right.append(badge('待远端执行', 'zinc'));
        }
        const pyBtn = testBtn('仅远端执行', `tests-primacy-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {}, true);
        pyBtn.title = 'Python 测试需在远端工作站或隔离环境执行并导入收据，本机 Studio 已禁用直接拉起';
        right.append(pyBtn);
      } else {
        if (tsState.runStatus === 'running' && tsState.runningMode === 'single' && tsState.runningTestFile === filePath) {
          right.append(badge('运行中…', 'indigo', { withDot: true }));
        } else if (singleRes) {
          right.append(badge(
            singleRes.status === 'passed' ? `通过（${formatHumanDurationMs(singleRes.durationMs)}）` : `失败（${singleRes.exitCode}）`,
            singleRes.status === 'passed' ? 'emerald' : 'rose',
            { withDot: true },
          ));
        } else if (isFullSuiteValidPass) {
          right.append(badge('全量已过', 'emerald', { withDot: true }));
        } else if (hasHistoricalSftPassOnly) {
          right.append(badge('历史已过（待本机复验）', 'zinc'));
        } else {
          right.append(badge('待本机运行', 'zinc'));
        }
        right.append(
          testBtn('单脚本试跑', `tests-primacy-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {
            void startTestRun({ mode: 'single', testFile: filePath });
          }, tsState.runStatus === 'running' || !filePath || !writable),
        );
      }
      row.append(left, right);
      quickList.append(row);
    });
    primacyCard.append(quickList);
  }
  return primacyCard;
}

function resolveScriptHumanTitle(filePath) {
  const idInfo = describeDocumentIdentity(filePath, '');
  const baseName = String(filePath || '').split('/').pop() || filePath;
  return humanizeTestScriptTitle(filePath, idInfo.title && idInfo.title !== baseName ? idInfo.title : '');
}

function resolveCaseVerificationState({
  linkedTestFiles,
  tsState,
  statusPayload,
  isFullSuiteValidPass,
  hasHistoricalSftPassOnly,
}) {
  if (!Array.isArray(linkedTestFiles) || linkedTestFiles.length === 0) {
    return {
      kind: 'unlinked',
      label: '未绑验证脚本',
      tone: 'amber',
      primaryScript: null,
      scriptItems: [],
    };
  }
  const scriptItems = linkedTestFiles.map(fp => {
    const isRunningThis = tsState.runStatus === 'running' && tsState.runningMode === 'single' && tsState.runningTestFile === fp;
    const runRes = tsState.singleRunResults?.[fp] || statusPayload?.scriptStatuses?.[fp] || null;
    const priorPassed = Boolean((runRes && runRes.status === 'passed') || (!runRes && isFullSuiteValidPass));
    let status = 'pending';
    let statusText = '待试跑';
    if (isRunningThis) {
      status = 'running';
      statusText = priorPassed ? '重跑中（上轮已过）' : '运行中';
    } else if (runRes) {
      status = runRes.status === 'passed' ? 'passed' : 'failed';
      statusText = runRes.status === 'passed'
        ? `已过（${formatHumanDurationMs(runRes.durationMs)}）`
        : `失败（退出码 ${runRes.exitCode ?? 1}）`;
    } else if (isFullSuiteValidPass) {
      status = 'passed';
      statusText = '整套已过';
    } else if (hasHistoricalSftPassOnly) {
      status = 'historical';
      statusText = '历史已过';
    }
    return {
      path: fp,
      title: resolveScriptHumanTitle(fp),
      status,
      statusText,
      wasPassed: priorPassed,
    };
  });

  const runningOne = scriptItems.find(s => s.status === 'running');
  if (runningOne) {
    const allRunningOrPassed = scriptItems.every(s => s.status === 'passed' || (s.status === 'running' && s.wasPassed));
    return {
      kind: 'running',
      wasPassed: allRunningOrPassed,
      label: allRunningOrPassed ? '关联脚本试跑中（上轮已过）' : '关联脚本试跑中…',
      tone: 'indigo',
      primaryScript: runningOne.path,
      scriptItems,
    };
  }
  const failedOne = scriptItems.find(s => s.status === 'failed');
  if (failedOne) {
    return { kind: 'failed', label: '关联脚本失败', tone: 'rose', primaryScript: failedOne.path, scriptItems };
  }
  const allPassed = scriptItems.every(s => s.status === 'passed');
  if (allPassed) {
    const passedLabel = scriptItems.length === 1 && scriptItems[0].statusText.startsWith('已过')
      ? `实测${scriptItems[0].statusText}`
      : '本机实测已过';
    return { kind: 'passed', label: passedLabel, tone: 'emerald', primaryScript: scriptItems[0].path, scriptItems };
  }
  if (scriptItems.some(s => s.status === 'historical')) {
    return {
      kind: 'historical',
      label: `已绑 ${scriptItems.length} 个脚本（历史已过）`,
      tone: 'indigo',
      primaryScript: scriptItems[0].path,
      scriptItems,
    };
  }
  return {
    kind: 'linked',
    label: `已绑 ${scriptItems.length} 个脚本（待试跑）`,
    tone: 'zinc',
    primaryScript: scriptItems[0].path,
    scriptItems,
  };
}

export function renderTestsE2eSpecsCard({
  mk,
  badge,
  testBtn,
  state,
  tsState,
  statusPayload = null,
  normalizedSuite,
  isFullSuiteValidPass = false,
  hasHistoricalSftPassOnly = false,
  writable,
  onOpenArtifactDoc,
  startTestRun = null,
  opts,
}) {
  const isScenarioTraceMode = Boolean(
    normalizedSuite.e2eSpecs.length > 0
    && normalizedSuite.e2eSpecs.every(sp => sp?.isScenarioProjection),
  );

  const specLinksRow = mk('div', null, 'st-graph-controls');
  const specBtnDisambig = computeDisambiguatedLabels(normalizedSuite.e2eSpecs, {
    getTitle: sp => humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || '验证规格说明',
    getId: sp => sp.specId || sp.uid || '',
    getContextHint: sp => extractPathDisambiguator(sp.path || '', sp.specId || ''),
  });
  normalizedSuite.e2eSpecs.forEach((sp, spIdx) => {
    if (sp.path || sp.uid) {
      const dSpec = specBtnDisambig[spIdx];
      const specBtnLabel = dSpec?.fullLabel || humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || '查看规格原文';
      const btn = testBtn(
        specBtnLabel,
        `clean-tests-open-spec-${sp.specId || sp.uid}`,
        'st-btn st-btn-xs',
        () => { onOpenArtifactDoc?.({ path: sp.path, uid: sp.uid, code: sp.specId, title: sp.title }); },
      );
      btn.dataset.specId = String(sp.specId || sp.uid || '');
      btn.title = formatEntityHoverTooltip({
        title: dSpec?.title || sp.title || '',
        id: sp.specId || sp.uid || '',
        path: sp.path || '',
      });
      specLinksRow.append(btn);
    }
  });

  const flatCases = [];
  for (const sp of normalizedSuite.e2eSpecs) {
    const cleanSpecName = humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || sp.specId || '';
    for (const c of sp.cases || []) {
      const cleanCaseTitle = stripLeadingMachineIdPrefix(
        String(c.title || c.id || '')
          .replace(/^\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*[:：-]?\s*/i, '')
          .replace(/\s*\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*$/i, '')
          .trim(),
      ) || c.id;
      const rawId = c.id || 'TC';
      const displayCode = formatTestCaseDisplayId(sp, rawId);
      const linkedTestFiles = Array.isArray(c.linkedTestFiles) ? c.linkedTestFiles : [];
      const verMeta = resolveCaseVerificationState({
        linkedTestFiles,
        tsState,
        statusPayload,
        isFullSuiteValidPass,
        hasHistoricalSftPassOnly,
      });
      flatCases.push({
        id: rawId,
        displayCode,
        title: sanitizeRealInspectorCopy(cleanCaseTitle, state.navState),
        isSmoke: String(c.tier || '').toLowerCase() === 'smoke',
        isScenarioOrigin: Boolean(sp.isScenarioProjection || String(c.tier || '') === 'scenario_trace'),
        specTitle: cleanSpecName,
        specPath: c.specPath || sp.path || '',
        linkedTestFiles,
        coverageLinkKind: c.coverageLinkKind || (linkedTestFiles.length > 0 ? 'direct' : 'unlinked'),
        verMeta,
      });
    }
  }
  const flatCasesDisambig = computeDisambiguatedLabels(flatCases, {
    getTitle: c => c.title,
    getId: c => c.displayCode || c.id,
    getContextHint: c => c.specTitle,
  });
  flatCases.forEach((c, idx) => {
    c.isColliding = Boolean(flatCasesDisambig[idx]?.isColliding);
    c.disambigSuffix = flatCasesDisambig[idx]?.disambigSuffix || '';
  });

  const e2eCard = mk('section', null, `st-card real-repo-panel-card${flatCases.length === 0 ? ' is-compact-empty-card' : ''}`);
  e2eCard.setAttribute('data-testid', 'real-repo-e2e-specs-card');
  const e2eHead = mk('div', null, 'st-focus-card-head');
  const e2eHeadLeft = mk('div', null, 'st-graph-controls');
  if (isScenarioTraceMode) {
    const unlinkedCount = flatCases.filter(c => c.verMeta.kind === 'unlinked').length;
    const failedCount = flatCases.filter(c => c.verMeta.kind === 'failed').length;
    const runningCount = flatCases.filter(c => c.verMeta.kind === 'running').length;
    const passedCount = flatCases.filter(c => c.verMeta.kind === 'passed' || (c.verMeta.kind === 'running' && c.verMeta.wasPassed)).length;
    const linkedCount = flatCases.length - unlinkedCount;
    e2eHeadLeft.append(mk('strong', `验收场景覆盖追踪 (${flatCases.length} 条，源自阶段②)`));
    if (failedCount > 0) {
      e2eHeadLeft.append(badge(`关联脚本失败 ${failedCount}/${flatCases.length}`, 'rose', { withDot: true }));
    } else if (unlinkedCount > 0) {
      e2eHeadLeft.append(badge(`未绑脚本 ${unlinkedCount}/${flatCases.length}`, 'amber', { withDot: true }));
    } else if (passedCount === flatCases.length && flatCases.length > 0) {
      if (runningCount > 0) {
        e2eHeadLeft.append(badge(
          isFullSuiteValidPass
            ? `实测全过 ${passedCount}/${flatCases.length}（试跑中）`
            : `关联脚本已过 ${passedCount}/${flatCases.length}（试跑中）`,
          'indigo',
          { withDot: true },
        ));
      } else {
        e2eHeadLeft.append(badge(
          isFullSuiteValidPass
            ? `实测全过 ${passedCount}/${flatCases.length}`
            : `关联脚本已过 ${passedCount}/${flatCases.length}（待全量）`,
          isFullSuiteValidPass ? 'emerald' : 'amber',
          { withDot: true },
        ));
      }
    } else if (runningCount > 0) {
      e2eHeadLeft.append(badge(
        passedCount > 0
          ? `关联脚本试跑中（已过 ${passedCount}/${flatCases.length}）`
          : `关联脚本试跑中（共 ${linkedCount}/${flatCases.length}）`,
        'indigo',
        { withDot: true },
      ));
    } else if (hasHistoricalSftPassOnly) {
      e2eHeadLeft.append(badge(`已绑脚本 ${linkedCount}/${flatCases.length}（历史已过）`, 'indigo', { withDot: true }));
    } else {
      e2eHeadLeft.append(badge(`已绑验证脚本 ${linkedCount}/${flatCases.length}`, 'zinc'));
    }
  } else {
    e2eHeadLeft.append(mk('strong', `端到端验收用例 (${flatCases.length} 条)`));
    if (normalizedSuite.summary.smokeCaseCount > 0) {
      e2eHeadLeft.append(badge(`冒烟 ${normalizedSuite.summary.smokeCaseCount} / 全量 ${flatCases.length}`, 'indigo'));
    }
  }

  const e2eFilterInp = mk('input', null, 'st-input');
  e2eFilterInp.type = 'search';
  e2eFilterInp.style.maxWidth = '240px';
  e2eFilterInp.placeholder = '按场景、用例或脚本关键词过滤…';
  e2eFilterInp.value = tsState.e2eFilterQuery || '';
  e2eFilterInp.hidden = flatCases.length === 0 && !tsState.e2eFilterQuery;
  e2eFilterInp.setAttribute('data-testid', 'tests-e2e-filter-input');
  e2eFilterInp.setAttribute('data-preserve-focus', 'tests-e2e-filter-input');
  e2eHead.append(e2eHeadLeft, e2eFilterInp);
  e2eCard.append(e2eHead);

  if (flatCases.length > 0) {
    const guideText = isScenarioTraceMode
      ? '以下场景来自「② 方案设计」已冻结剧本，本区核对它们是否已绑定上方验证脚本并完成实测（配合下方「人工定标盲测台」共同把关）；点开条目可直跑关联脚本或补写用例。'
      : '对照阶段④端到端验证规格核验冒烟与全量覆盖范围；点开任意用例可查看关联脚本、运行单脚本或发起智能体分析与补修。';
    const guideStrip = mk('div', guideText, 'st-muted-xs st-tests-guidance-strip');
    guideStrip.setAttribute('data-testid', 'tests-scenario-guidance-strip');
    e2eCard.append(guideStrip);
  }

  const e2eListHost = mk('div', null, 'st-wb-section-stack');

  const renderCaseRow = c => {
    const caseKey = c.displayCode || c.id;
    const isExpanded = tsState.expandedCaseId === caseKey;
    const itemWrap = mk('div', null, 'st-case-item-wrap');
    const row = mk('div', null, `list-row st-clickable-row${isExpanded ? ' is-detail-open' : ''}`);
    row.dataset.caseId = caseKey;
    row.dataset.rawCaseId = c.id;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    row.title = formatEntityHoverTooltip({
      title: c.title,
      id: caseKey,
      path: c.specPath || '',
      extra: c.linkedTestFiles.length > 0
        ? `关联脚本：${c.linkedTestFiles.join('、')}`
        : `标识：${caseKey}`,
    });

    const left = mk('div', null, 'st-tests-case-main');
    const titleRow = mk('div', null, 'st-focus-title-row');
    const normTitle = String(c.title || '').trim();
    const startsWithCaseKey = Boolean(
      caseKey
      && (normTitle.toLowerCase().startsWith(String(caseKey).toLowerCase())
        || (c.id && normTitle.toLowerCase().startsWith(String(c.id).trim().toLowerCase()))),
    );
    // 仅对业务场景（S-01 等）保留前置编号徽章；E2E 内部用例编号（TC-001 / TC-J-001 等）移入悬停提示与展开详情，避免主视觉裸露（G17）
    const isInternalTestCaseCode = /^TC-(?:[A-Z]+-)?\d+/i.test(String(caseKey || ''));
    if (caseKey && !startsWithCaseKey && !isInternalTestCaseCode) {
      const codeBadge = badge(caseKey, 'zinc');
      codeBadge.className = `${codeBadge.className} st-case-code-badge st-tabular`.trim();
      codeBadge.setAttribute('data-testid', `e2e-case-code-badge-${caseKey}`);
      titleRow.append(codeBadge);
    }
    titleRow.append(mk('span', c.title, 'st-primary-title'));
    if (c.isColliding && c.disambigSuffix) {
      const disHint = mk('span', `（${c.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      titleRow.append(disHint);
    }
    left.append(titleRow);
    if (c.verMeta.scriptItems.length > 0) {
      const firstScriptTitle = c.verMeta.scriptItems[0].title;
      const scriptHint = c.verMeta.scriptItems.length > 1
        ? `关联验证脚本：${firstScriptTitle} 等 ${c.verMeta.scriptItems.length} 个`
        : `关联验证脚本：${firstScriptTitle}`;
      left.append(mk('div', scriptHint, 'st-muted-xs'));
    }

    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    if (c.isScenarioOrigin) {
      right.append(badge(c.verMeta.label, c.verMeta.tone, { withDot: true }));
    } else {
      right.append(badge(c.isSmoke ? '冒烟集' : '全量回归', c.isSmoke ? 'emerald' : 'zinc'));
      if (c.verMeta.scriptItems.length > 0) {
        right.append(badge(c.verMeta.label, c.verMeta.tone, { withDot: true }));
      }
    }
    right.append(mk('span', isExpanded ? '收起 ▴' : '查看操作 ▾', 'st-muted-xs st-row-expand-hint'));
    row.append(left, right);
    row.addEventListener('click', () => {
      tsState.expandedCaseId = tsState.expandedCaseId === caseKey ? null : caseKey;
      renderE2eCasesInPlace();
    });
    itemWrap.append(row);

    if (isExpanded) {
      const detBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
      detBox.setAttribute('data-testid', 'e2e-case-detail-panel');
      detBox.dataset.caseId = caseKey;
      detBox.append(
        mk(
          'div',
          c.isScenarioOrigin
            ? '来源定位：出自「② 方案设计」已冻结业务场景剧本（本页仅追踪验证覆盖与实测状态，不重复审阅需求内容）'
            : `所属验证规格：${c.specTitle || '端到端验证规格'} | 验证分层：${c.isSmoke ? '冒烟集' : '全量回归'}`,
          'st-muted-xs',
        ),
      );
      const linkedBox = mk(
        'div',
        c.verMeta.scriptItems.length > 0
          ? `上方脚本联动：${c.verMeta.scriptItems.map(s => `${s.title}（${s.statusText}）`).join('、')}`
          : '覆盖缺口提醒：暂未扫描到绑定此条目的自动化验证脚本，建议先补写测试覆盖。',
        'st-muted-xs',
      );
      linkedBox.setAttribute('data-testid', 'e2e-case-linked-scripts');
      detBox.append(
        linkedBox,
        mk('div', '下方盲测分工：自动化脚本验证功能与流程回归；涉及模型边界判断时，请在「人工定标盲测台」补充样本做无小抄核验。', 'st-muted-xs'),
      );

      const isColleagueView = Boolean(
        state?.navState?.entryRole === 'colleague'
        || state?.navState?.previewRole === 'colleague'
        || state?.navState?.consumerLockMode === 'locked_consumer',
      );
      const acts = mk('div', null, 'st-graph-controls');
      if (c.verMeta.scriptItems.length > 0 && typeof startTestRun === 'function') {
        const scriptsToExpose = c.verMeta.scriptItems.slice(0, 3);
        scriptsToExpose.forEach((scriptItem, sIdx) => {
          const btnId = sIdx === 0
            ? `e2e-case-run-script-btn-${caseKey}`
            : `e2e-case-run-script-btn-${caseKey}-${sIdx}`;
          const btnLabel = scriptsToExpose.length === 1
            ? '试跑关联脚本'
            : `试跑：${scriptItem.title}`;
          const runBtn = testBtn(
            btnLabel,
            btnId,
            'st-btn st-btn-xs',
            () => { void startTestRun({ mode: 'single', testFile: scriptItem.path }); },
            tsState.runStatus === 'running' || !writable,
          );
          runBtn.title = formatEntityHoverTooltip({ title: scriptItem.title, path: scriptItem.path });
          acts.append(runBtn);
        });
      }
      if (c.specPath) {
        acts.append(
          testBtn(
            c.isScenarioOrigin ? '查看阶段②场景原文' : '打开规格原文',
            `e2e-case-open-spec-${caseKey}`,
            'st-btn st-btn-xs',
            () => { onOpenArtifactDoc?.({ path: c.specPath, title: c.specTitle }); },
          ),
        );
      }
      if (!isColleagueView) {
        const caseAnchor = { kind: 'test', uid: `test:${caseKey}`, code: caseKey, path: c.specPath || '', title: c.title };
        const repoKeyNow = state?.repoId || '';
        const failureSnippet = buildE2eCaseFailureSnippet(tsState?.lastParsedResultByRepo?.[repoKeyNow], c);
        const analyzeLabel = c.verMeta.kind === 'failed'
          ? '与智能体分析失败原因'
          : (c.verMeta.kind === 'unlinked' ? '与智能体分析覆盖缺口' : '与智能体核对覆盖边界');
        const analyzeBtn = testBtn(analyzeLabel, 'e2e-case-analyze-btn', 'st-btn st-btn-xs', () => {
          if (!writable) return;
          opts.onOpenAnchorSession?.({
            anchor: caseAnchor,
            dispatchTier: 'think',
            role: 'clarify',
            title: `覆盖分析：${c.title}`,
            prompt: `请分析「${c.title}」（来源：${c.specTitle || c.specPath || '验收规格'}，当前关联脚本：${c.linkedTestFiles.join('、') || '暂无'}）的验证覆盖边界与潜在失败根因，先只读诊断。${failureSnippet}`,
            autoSend: true,
          });
        }, !writable);
        if (!writable) analyzeBtn.title = '当前处于只读浏览模式，不可发起智能体分析会话';
        analyzeBtn.setAttribute('data-dispatch', 'think');

        const repairLabel = c.verMeta.kind === 'unlinked'
          ? '为该场景补写验证脚本'
          : (c.verMeta.kind === 'failed' ? '补修此验证脚本' : '补强此场景验证用例');
        const repairBtn = testBtn(repairLabel, 'e2e-case-repair-btn', 'st-btn st-btn-xs', () => {
          if (!writable) return;
          opts.onOpenAnchorSession?.({
            anchor: caseAnchor,
            dispatchTier: 'exec',
            toolProfile: 'code_and_test',
            role: 'revise',
            title: `补写/完善验证：${c.title}`,
            prompt: `请为「${c.title}」（来源：${c.specPath || '验收规格'}，关联脚本：${c.linkedTestFiles.join('、') || '待新建'}）补写或完善对应的自动化测试并运行验证。${failureSnippet}`,
            autoSend: false,
          });
        }, !writable);
        if (!writable) repairBtn.title = '当前处于只读浏览模式，不可发起补写或修复会话';
        repairBtn.setAttribute('data-dispatch', 'exec');

        acts.append(analyzeBtn, repairBtn);
      }
      detBox.append(acts);
      itemWrap.append(detBox);
    }
    return itemWrap;
  };

  function renderE2eCasesInPlace() {
    e2eListHost.replaceChildren();
    const q = String(tsState.e2eFilterQuery || '').trim().toLowerCase();
    const filteredCases = q
      ? flatCases.filter(c => {
          const scriptText = c.verMeta.scriptItems.map(s => `${s.title} ${s.path}`).join(' ');
          return `${c.displayCode || ''} ${c.id} ${c.title} ${c.specTitle} ${scriptText}`.toLowerCase().includes(q);
        })
      : flatCases;
    if (flatCases.length === 0) {
      e2eListHost.append(mk('div', '当前仓库暂无端到端验证用例或阶段②验收场景记录。', 'st-muted-xs'));
    } else if (filteredCases.length === 0) {
      e2eListHost.append(mk('div', '没有匹配当前筛选关键词的验收场景或用例。', 'st-muted-xs'));
    } else if (filteredCases.length > 6 && isScenarioTraceMode) {
      const traceBuckets = [
        { baseTitle: '关联脚本失败（需优先排查）', items: [] },
        { baseTitle: '未绑验证脚本（待补自动化覆盖）', items: [] },
        { baseTitle: '已绑验证脚本（持续回归追踪）', items: [] },
      ];
      for (const c of filteredCases) {
        if (c.verMeta.kind === 'failed') traceBuckets[0].items.push(c);
        else if (c.verMeta.kind === 'unlinked') traceBuckets[1].items.push(c);
        else traceBuckets[2].items.push(c);
      }
      const cnNums = ['一、', '二、', '三、'];
      let visGroupIdx = 0;
      for (const bk of traceBuckets) {
        if (bk.items.length === 0) continue;
        const grp = mk('div', null, 'st-e2e-group-box');
        const gHead = mk('div', null, 'st-e2e-group-title');
        gHead.append(mk('strong', `${cnNums[visGroupIdx] || ''}${bk.baseTitle}`), mk('span', `${bk.items.length} 条`, 'st-muted-xs st-tabular'));
        visGroupIdx += 1;
        grp.append(gHead);
        for (const c of bk.items) grp.append(renderCaseRow(c));
        e2eListHost.append(grp);
      }
    } else if (filteredCases.length > 6) {
      const buckets = [
        { baseTitle: '首次接入、引擎配置与隐私保护', items: [] },
        { baseTitle: '需求梳理、图谱追溯与任务协同', items: [] },
        { baseTitle: '隔离试跑、盲测定标与安全发布', items: [] },
      ];
      for (const c of filteredCases) {
        const hay = `${c.id} ${c.title} ${c.specTitle}`;
        if (/(?:首次|接入|冷启动|导览|向导|新建|导入|引擎|密钥|防泄密|脱敏|隐私|J1|J3|TC-001|TC-002|TC-003|TC-011|TC-013)/i.test(hay)) {
          buckets[0].items.push(c);
        } else if (/(?:需求|查重|图谱|拓扑|切片|审阅|澄清|编排|会话|任务|指纹|J2|J5|J6|J8|TC-004|TC-006|TC-007|TC-008|TC-009|TC-012|TC-015|TC-016|TC-018)/i.test(hay)) {
          buckets[1].items.push(c);
        } else {
          buckets[2].items.push(c);
        }
      }
      const cnNums = ['一、', '二、', '三、', '四、'];
      let visGroupIdx = 0;
      for (const bk of buckets) {
        if (bk.items.length === 0) continue;
        const grp = mk('div', null, 'st-e2e-group-box');
        const gHead = mk('div', null, 'st-e2e-group-title');
        gHead.append(mk('strong', `${cnNums[visGroupIdx] || ''}${bk.baseTitle}`), mk('span', `${bk.items.length} 条`, 'st-muted-xs st-tabular'));
        visGroupIdx += 1;
        grp.append(gHead);
        for (const c of bk.items) grp.append(renderCaseRow(c));
        e2eListHost.append(grp);
      }
    } else {
      const flatList = mk('div', null, 'real-repo-case-list');
      for (const c of filteredCases) flatList.append(renderCaseRow(c));
      e2eListHost.append(flatList);
    }
  }

  e2eFilterInp.addEventListener('input', () => {
    tsState.e2eFilterQuery = e2eFilterInp.value;
    renderE2eCasesInPlace();
  });
  renderE2eCasesInPlace();
  e2eCard.append(e2eListHost);
  return { e2eCard, specLinksRow };
}
