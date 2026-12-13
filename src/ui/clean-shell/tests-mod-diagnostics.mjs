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
// 测试模块 Tier 3 诊断折叠区：测试脚本列表、准出准则对照收据与会话轨迹防伪核验

import {
  describeDocumentIdentity,
  formatEntityHoverTooltip,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import {
  classifyRunItemOutcome,
  sanitizeRealInspectorCopy,
} from '../overview-ui.mjs';
import { mountStbReconciliationPanel } from '../stb-ui.mjs';
import {
  formatHumanDurationMs,
  summarizeShortCriterionTitle,
} from './state-and-tree.mjs';
import { formatDisambiguatedTestScriptDisplay } from './tests-mod-status.mjs';

export function renderTestsDiagnosticsFold({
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
  specLinksRow,
  writable,
  startTestRun,
  onOpenExecutionDrawer,
  onLoadStb,
  remountTestsIfActive,
}) {
  const diagFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  diagFold.setAttribute('data-testid', 'tests-diagnostics-fold');
  diagFold.setAttribute('data-preserve-key', 'tests-diagnostics-fold');
  diagFold.append(mk(
    'summary',
    `底层测试脚本 (${testFiles.length} 个)、执行收据 (${effectiveRunItems.length} 条) 与会话轨迹防伪核验`,
  ));
  const diagBody = mk('div', null, 'st-wb-section-stack st-page-diagnostics-body');

  const lockVerifyBar = mk('div', null, 'st-focus-card-head');
  lockVerifyBar.append(
    mk('span', `准出验收准则 ${normalizedSuite.planCriteria.length} 条 | 版本锁核对`, 'st-muted-xs'),
    testBtn('核验测试计划锁', 'tests-validate-plan-btn', 'st-btn st-btn-xs', () => {
      onOpenExecutionDrawer?.({ actionId: 'sft_validate_plan' });
    }),
  );
  diagBody.append(lockVerifyBar);
  if (statusPayload?.threeTrackSummary?.eligible) {
    const tt = statusPayload.threeTrackSummary;
    const uiHashShort = tt.currentUiSourceDigest ? tt.currentUiSourceDigest.slice(0, 12) : '无';
    const shotHashShort = tt.currentSignoffScreenshotsDigest ? tt.currentSignoffScreenshotsDigest.slice(0, 12) : '无';
    const ttDiag = mk('div', null, 'st-muted-xs');
    ttDiag.setAttribute('data-testid', 'tests-three-track-diagnostics');
    ttDiag.textContent = `三轨底层定位：版面巡检收据 .runs/release-testing/visual-signoff-receipt.json | 复核结论仓外存储 runtimeDir/three-track | UI 源码指纹 ${uiHashShort} | 实拍截图指纹 ${shotHashShort}`;
    diagBody.append(ttDiag);
  }
  if ((specLinksRow?.children?.length ?? specLinksRow?.childNodes?.length ?? 0) > 0) {
    const specLinksBar = mk('div', null, 'st-focus-card-head');
    specLinksBar.append(mk('span', '验证规格原文文档', 'st-muted-xs'), specLinksRow);
    diagBody.append(specLinksBar);
  }

  const scriptsCard = mk('section', null, 'st-card real-repo-panel-card');
  scriptsCard.setAttribute('data-testid', 'real-repo-test-files-card');
  scriptsCard.append(mk('strong', `仓库可执行测试脚本列表 (${testFiles.length} 个脚本 | 点击右侧按钮立即运行)`));
  if (testFiles.length === 0) {
    scriptsCard.append(mk('div', '未扫描到关联测试脚本文件。', 'st-muted-xs'));
  } else {
    const fList = mk('div', null, 'real-repo-case-list clean-test-scripts-scroll');
    fList.setAttribute('data-preserve-scroll', 'clean-test-scripts-scroll');
    testFiles.forEach((tf, idx) => {
      const filePath = tf.path || tf.name || '';
      const isPythonFile = tf.runtimeKind === 'python' || /\.py$/i.test(filePath);
      const tfIdentity = describeDocumentIdentity(filePath, tf.displayTitle || tf.title || '');
      const baseName = filePath.split('/').pop() || tf.name || filePath;
      const disp = formatDisambiguatedTestScriptDisplay(tf, testFiles, tfIdentity.title && tfIdentity.title !== baseName ? tfIdentity.title : '');
      const tfLabel = disp.showBaseNameMeta ? `${disp.primaryTitle}（${baseName}）` : disp.primaryTitle;
      const row = mk('div', null, 'list-row');
      row.dataset.filePath = filePath;
      row.title = formatEntityHoverTooltip({ title: disp.primaryTitle, path: filePath });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', tfLabel, 'st-primary-title'),
        ...(isPythonFile ? [badge('Python', 'zinc')] : []),
        mk('span', disp.secondaryMeta || tf.suiteGroup || tf.moduleArea || tfIdentity.moduleArea || '自动化验证脚本', 'st-muted-xs'),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      const vc = Number(tf.verifiersCount) || 0;
      if (isPythonFile) {
        const rr = statusPayload?.remoteReceipt || null;
        right.append(
          badge(rr?.verifiedIndirect ? '远端实测通过' : '待远端执行', rr?.verifiedIndirect ? 'indigo' : 'zinc'),
          badge(`验证锁 ${vc} 条`, vc > 0 ? 'emerald' : 'zinc'),
        );
        const pyBtn = testBtn('仅远端执行', `tests-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {}, true);
        pyBtn.title = 'Python 测试需在远端工作站或隔离环境执行并导入收据，本机 Studio 已禁用直接拉起';
        right.append(pyBtn);
      } else {
        const isThisRunning = tsState.runStatus === 'running' && tsState.runningMode === 'single' && tsState.runningTestFile === filePath;
        const singleRes = tsState.singleRunResults[filePath] || statusPayload?.scriptStatuses?.[filePath] || null;
        if (isThisRunning) {
          right.append(badge('运行中…', 'indigo', { withDot: true }));
        } else if (singleRes) {
          right.append(badge(
            singleRes.status === 'passed' ? `通过（${formatHumanDurationMs(singleRes.durationMs)}）` : `失败（${singleRes.exitCode}）`,
            singleRes.status === 'passed' ? 'emerald' : 'rose',
            { withDot: true },
          ));
        }
        right.append(
          badge(`验证锁 ${vc} 条`, vc > 0 ? 'emerald' : 'zinc'),
          testBtn('单脚本试跑', `tests-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {
            void startTestRun({ mode: 'single', testFile: filePath });
          }, tsState.runStatus === 'running' || !filePath || !writable),
        );
      }
      row.append(left, right);
      fList.append(row);
    });
    scriptsCard.append(fList);
  }
  diagBody.append(scriptsCard);

  const recCard = mk('section', null, 'st-card real-repo-panel-card');
  recCard.setAttribute('data-testid', 'real-repo-run-receipts-card');
  recCard.append(mk('strong', `准出验收准则与实测执行收据对照 (${effectiveRunItems.length} 条收据 / ${normalizedSuite.planCriteria.length} 条准则)`));
  const normForDedup = s => String(s || '')
    .replace(/按范围显式跳过/g, '按范围跳过')
    .replace(/显式跳过/g, '已跳过')
    .replace(/[。；;，,\s]+/g, '')
    .trim();
  const runsByReqId = new Map();
  const matchedRunSet = new Set();
  for (const r of effectiveRunItems) {
    if (r?.requirementId) {
      if (!runsByReqId.has(r.requirementId)) runsByReqId.set(r.requirementId, []);
      runsByReqId.get(r.requirementId).push(r);
    }
  }
  const pairList = mk('div', null, 'st-criteria-receipt-list');
  const hdrRow = mk('div', null, 'st-criteria-receipt-head');
  hdrRow.append(
    mk('div', '准出验收准则', 'sidebar-section-lbl'),
    mk('div', '对应实测执行收据', 'sidebar-section-lbl'),
  );
  pairList.append(hdrRow);
  const buildReceiptCell = (r, fallbackCritTitle = '') => {
    const cell = mk('div', null, 'st-criteria-receipt-cell');
    if (!r) {
      cell.append(
        badge('尚无实测收据', 'zinc'),
        mk('div', '运行上方冒烟或全量测试后将自动关联本条准则收据。', 'st-muted-xs'),
      );
      return cell;
    }
    const outcome = classifyRunItemOutcome(r);
    const cleanReason = r.reason ? sanitizeRealInspectorCopy(r.reason, state.navState).replace(/按范围显式跳过/g, '按范围跳过').replace(/显式跳过/g, '已跳过') : '';
    const rawTitle = r.displayTitle || r.title || (cleanReason && /[\u4e00-\u9fff]/.test(cleanReason) ? cleanReason.split(/[。；;\n]/)[0].trim() : '') || fallbackCritTitle || '实测验收条目';
    const humanTitle = sanitizeRealInspectorCopy(rawTitle, state.navState);
    const shortRunTitle = summarizeShortCriterionTitle(humanTitle, 88);
    cell.dataset.runId = r.id || '';
    if (r.requirementId) cell.dataset.reqId = r.requirementId;
    cell.title = formatEntityHoverTooltip({
      title: humanTitle,
      id: [r.id, r.requirementId].filter(Boolean).join(' / '),
    });
    const rTop = mk('div', null, 'st-focus-card-head');
    rTop.append(
      mk('span', shortRunTitle, 'st-criteria-receipt-summary'),
      badge(outcome.label, outcome.tone, { withDot: true }),
    );
    cell.append(rTop);
    if (cleanReason && normForDedup(cleanReason) !== normForDedup(humanTitle) && normForDedup(cleanReason) !== normForDedup(fallbackCritTitle)) {
      cell.append(mk('div', cleanReason, 'st-muted-xs'));
    }
    return cell;
  };

  if (normalizedSuite.planCriteria.length === 0 && effectiveRunItems.length === 0) {
    pairList.append(mk('div', '暂无结构化验收准则与实测运行收据，点击上方「运行冒烟集」或「运行全量测试」生成真实记录。', 'st-muted-xs'));
  } else {
    for (const p of normalizedSuite.planCriteria) {
      const critFull = sanitizeRealInspectorCopy(
        p.displayTitle || stripLeadingMachineIdPrefix(p.description || '') || p.description || '行为验收准则',
        state.navState,
      );
      const critShort = summarizeShortCriterionTitle(critFull, 88);
      const matchedRuns = runsByReqId.get(p.id) || [];
      const matchedRun = matchedRuns[0] || null;
      if (matchedRun) matchedRunSet.add(matchedRun);

      const row = mk('div', null, 'real-repo-receipt-row st-criteria-receipt-row');
      row.dataset.criteriaId = p.id || '';
      const critCell = mk('div', null, 'st-criteria-receipt-cell');
      critCell.title = formatEntityHoverTooltip({ title: critFull, id: p.id || '' });
      const cTop = mk('div', null, 'st-focus-card-head');
      cTop.append(
        mk('strong', critShort, 'st-primary-title'),
        badge(p.requireDirectBehavior ? '端到端行为验证' : '常规覆盖', p.requireDirectBehavior ? 'indigo' : 'zinc'),
      );
      critCell.append(cTop);
      if (critFull.length > critShort.length + 2) {
        critCell.append(mk('div', critFull, 'st-muted-xs'));
      }
      row.append(critCell, buildReceiptCell(matchedRun, critFull));
      pairList.append(row);
    }
    const unmatchedRuns = effectiveRunItems.filter(r => !matchedRunSet.has(r));
    for (const r of unmatchedRuns) {
      const row = mk('div', null, 'real-repo-receipt-row st-criteria-receipt-row');
      const leftCell = mk('div', null, 'st-criteria-receipt-cell');
      const label = sanitizeRealInspectorCopy(r.displayTitle || r.title || '独立实测套件收据', state.navState);
      leftCell.append(
        mk('strong', summarizeShortCriterionTitle(label, 88), 'st-primary-title'),
        mk('div', r.requirementId ? `关联准则：${r.requirementId}` : '套件级实测执行记录', 'st-muted-xs'),
      );
      row.append(leftCell, buildReceiptCell(r, label));
      pairList.append(row);
    }
  }
  recCard.append(pairList);
  diagBody.append(recCard);

  const stbFold = mk('details', null, 'st-card real-repo-panel-card');
  stbFold.setAttribute('data-testid', 'tests-stb-reconciliation-fold');
  stbFold.setAttribute('data-preserve-key', 'tests-stb-fold');
  stbFold.open = Boolean(tsState.stbOpen);
  stbFold.append(mk('summary', '会话轨迹防伪核验（展开核验实测轨迹与独立证据签名）'));
  const stbBody = mk('div');
  stbFold.addEventListener('toggle', () => {
    tsState.stbOpen = stbFold.open;
    if (stbFold.open && !state.stb) {
      void onLoadStb?.().then(() => remountTestsIfActive());
    }
  });
  if (tsState.stbOpen) {
    mountStbReconciliationPanel(stbBody, {
      doc,
      state,
      stbData: state.stb,
      selectedStbId: state.rtSelectedStbId,
      onSelectStb: id => {
        state.rtSelectedStbId = id;
        remountTestsIfActive();
      },
      onOpenSampleTrial: () => {
        tsState.sampleTrialOpen = true;
        remountTestsIfActive();
      },
    });
  }
  stbFold.append(stbBody);
  diagBody.append(stbFold);

  diagFold.append(diagBody);
  return diagFold;
}
