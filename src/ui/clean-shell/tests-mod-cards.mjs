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
// 测试工作台主区卡片：最小样例试跑面板、首屏脚本与收据摘要卡、业务场景剧本清单卡

import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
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
import { humanizeTestScriptTitle } from './tests-mod-status.mjs';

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
        tsState.trialError = (status === 503 || code === 'NO_AVAILABLE_HOST')
          ? '当前未检测到可用的本机智能体 CLI（503 NO_AVAILABLE_HOST），请先安装并登录受支持的本机 CLI（Claude Code、Codex、Kimi Code 或 DeepSeek Harness）后再启动试跑。'
          : (err?.message || '最小样例试跑失败');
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
    mk('strong', `待跑验证脚本 (${testFiles.length} 个) 与历史收据摘要 (${effectiveRunItems.length} 条)`),
    badge(
      normalizedSuite.summary.executedTotal > 0
        ? `历史通过 ${normalizedSuite.summary.passedCount}/${normalizedSuite.summary.executedTotal}${normalizedSuite.summary.skippedCount > 0 ? ` | 跳过 ${normalizedSuite.summary.skippedCount}` : ''}`
        : `${testFiles.length} 个脚本就绪`,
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
      const tfIdentity = describeDocumentIdentity(filePath, tf.displayTitle || tf.title || '');
      const cnTitle = humanizeTestScriptTitle(filePath, tfIdentity.title !== tf.name ? tfIdentity.title : '');
      const baseName = filePath.split('/').pop() || filePath;
      const row = mk('div', null, 'list-row');
      row.title = formatEntityHoverTooltip({ title: cnTitle, path: filePath });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', cnTitle, 'st-primary-title'),
        ...(cnTitle !== baseName ? [mk('span', baseName, 'st-muted-xs')] : []),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      const singleRes = tsState.singleRunResults[filePath] || statusPayload?.scriptStatuses?.[filePath] || null;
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
      row.append(left, right);
      quickList.append(row);
    });
    primacyCard.append(quickList);
  }
  return primacyCard;
}

export function renderTestsE2eSpecsCard({
  mk,
  badge,
  testBtn,
  state,
  tsState,
  normalizedSuite,
  writable,
  onOpenArtifactDoc,
  opts,
}) {
  const e2eCard = mk('section', null, `st-card real-repo-panel-card${normalizedSuite.summary.e2eCaseCount === 0 ? ' is-compact-empty-card' : ''}`);
  e2eCard.setAttribute('data-testid', 'real-repo-e2e-specs-card');
  const e2eHead = mk('div', null, 'st-focus-card-head');
  e2eHead.append(mk('strong', `业务场景剧本清单 (${normalizedSuite.summary.e2eCaseCount} 条场景)`));
  const e2eFilterInp = mk('input', null, 'st-input');
  e2eFilterInp.type = 'search';
  e2eFilterInp.style.maxWidth = '240px';
  e2eFilterInp.placeholder = '按场景名称或关键词过滤…';
  e2eFilterInp.value = tsState.e2eFilterQuery || '';
  e2eFilterInp.hidden = Number(normalizedSuite.summary.e2eCaseCount || 0) === 0 && !tsState.e2eFilterQuery;
  e2eFilterInp.setAttribute('data-testid', 'tests-e2e-filter-input');
  e2eFilterInp.setAttribute('data-preserve-focus', 'tests-e2e-filter-input');
  e2eHead.append(e2eFilterInp);
  e2eCard.append(e2eHead);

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
      flatCases.push({
        id: rawId,
        displayCode,
        title: sanitizeRealInspectorCopy(cleanCaseTitle, state.navState),
        isSmoke: String(c.tier || '').toLowerCase() === 'smoke',
        specTitle: cleanSpecName,
        specPath: sp.path || '',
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
      extra: `场景标识：${caseKey}`,
    });
    const left = mk('div', null, 'st-focus-title-row');
    left.append(mk('span', c.title, 'st-primary-title'));
    if (c.isColliding && c.disambigSuffix) {
      const disHint = mk('span', `（${c.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      left.append(disHint);
    }
    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    right.append(
      badge(c.isSmoke ? '冒烟集' : '全量回归', c.isSmoke ? 'emerald' : 'zinc'),
      mk('span', isExpanded ? '▴' : '▾', 'st-muted-xs'),
    );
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
        mk('div', `所属验证规格：${c.specTitle || '端到端验证规格'} | 层次：${c.isSmoke ? '冒烟集' : '全量回归'}`, 'st-muted-xs'),
      );
      const isColleagueView = Boolean(
        state?.navState?.entryRole === 'colleague'
        || state?.navState?.previewRole === 'colleague'
        || state?.navState?.consumerLockMode === 'locked_consumer',
      );
      const acts = mk('div', null, 'st-graph-controls');
      if (c.specPath) {
        acts.append(testBtn('打开规格原文', `e2e-case-open-spec-${caseKey}`, 'st-btn st-btn-xs', () => {
          onOpenArtifactDoc?.({ path: c.specPath, title: c.specTitle });
        }));
      }
      if (!isColleagueView) {
        const caseAnchor = { kind: 'test', uid: `test:${caseKey}`, code: caseKey, path: c.specPath || '', title: c.title };
        const analyzeBtn = testBtn('与智能体分析失败原因', 'e2e-case-analyze-btn', 'st-btn st-btn-xs', () => {
          if (!writable) return;
          opts.onOpenAnchorSession?.({
            anchor: caseAnchor,
            dispatchTier: 'think',
            role: 'clarify',
            title: `测试分析：${c.title}`,
            prompt: `请分析场景剧本「${c.title}」（所属规格：${c.specTitle || c.specPath || 'E2E 规格'}）的覆盖边界与潜在失败根因，先只读诊断。`,
            autoSend: true,
          });
        }, !writable);
        if (!writable) analyzeBtn.title = '当前处于只读浏览模式，不可发起智能体分析会话';
        analyzeBtn.setAttribute('data-dispatch', 'think');

        const repairBtn = testBtn('补修此验证用例', 'e2e-case-repair-btn', 'st-btn st-btn-xs', () => {
          opts.onOpenAnchorSession?.({
            anchor: caseAnchor,
            dispatchTier: 'exec',
            role: 'revise',
            title: `补修用例：${c.title}`,
            prompt: `请补修或强化场景剧本「${c.title}」（规格文件：${c.specPath || 'E2E 规格'}）对应的自动化测试并运行验证。`,
            autoSend: false,
          });
        }, !writable);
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
      ? flatCases.filter(c => `${c.displayCode || ''} ${c.id} ${c.title} ${c.specTitle}`.toLowerCase().includes(q))
      : flatCases;
    if (flatCases.length === 0) {
      e2eListHost.append(mk('div', '当前仓库暂无结构化场景剧本记录。', 'st-muted-xs'));
    } else if (filteredCases.length === 0) {
      e2eListHost.append(mk('div', '没有匹配当前搜索关键词的场景剧本。', 'st-muted-xs'));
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
