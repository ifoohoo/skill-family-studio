// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 真实项目工作台子页签：测试套件归一化与测试用例/实测执行收据面板

import { t } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import { formatTestCaseDisplayId } from '../tri-shell-state.mjs';
import {
  classifyRunItemOutcome,
  createDom,
  sanitizeRealInspectorCopy,
} from './shared.mjs';

export function normalizeRealTestSuite(snap) {
  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap?.edges) ? snap.edges : [];
  const ts = snap?.testSuite;

  if (ts && typeof ts === 'object' && (
    ts.available
    || (Array.isArray(ts.e2eSpecs) && ts.e2eSpecs.length > 0)
    || (Array.isArray(ts.planCriteria) && ts.planCriteria.length > 0)
    || (Array.isArray(ts.runItems) && ts.runItems.length > 0)
    || (Array.isArray(ts.testFiles) && ts.testFiles.length > 0)
  )) {
    const e2eSpecs = Array.isArray(ts.e2eSpecs) ? ts.e2eSpecs : [];
    const planCriteria = Array.isArray(ts.planCriteria) ? ts.planCriteria : [];
    const runItems = Array.isArray(ts.runItems) ? ts.runItems : [];
    const testFiles = Array.isArray(ts.testFiles) ? ts.testFiles : [];
    const rawSum = ts.summary || {};
    const computedCases = e2eSpecs.reduce((acc, sp) => acc + (Array.isArray(sp.cases) ? sp.cases.length : 0), 0);
    const computedSmoke = e2eSpecs.reduce(
      (acc, sp) => acc + (Array.isArray(sp.cases) ? sp.cases.filter(c => c.tier === 'smoke').length : 0),
      0,
    );
    const scenarioProjectionOnly = Boolean(
      rawSum.scenarioProjectionOnly ?? (e2eSpecs.length > 0 && e2eSpecs.every(s => s.isScenarioProjection)),
    );
    const coveredScenarioCount = Number(
      rawSum.coveredScenarioCount ?? e2eSpecs.reduce(
        (acc, sp) => acc + (Array.isArray(sp.cases) ? sp.cases.filter(c => Array.isArray(c.linkedTestFiles) && c.linkedTestFiles.length > 0).length : 0),
        0,
      ),
    ) || 0;
    return {
      available: ts.available !== false,
      fromFallback: false,
      e2eSpecs,
      planCriteria,
      runItems,
      testFiles,
      summary: {
        e2eCaseCount: Number(rawSum.e2eCaseCount ?? computedCases) || 0,
        smokeCaseCount: Number(rawSum.smokeCaseCount ?? computedSmoke) || 0,
        scenarioProjectionOnly,
        coveredScenarioCount,
        acceptanceCount: Number(rawSum.acceptanceCount ?? planCriteria.length) || 0,
        executedTotal: Number(rawSum.executedTotal ?? runItems.length) || 0,
        passedCount: Number(rawSum.passedCount ?? runItems.filter(r => classifyRunItemOutcome(r).kind === 'passed').length) || 0,
        skippedCount: Number(rawSum.skippedCount ?? runItems.filter(r => classifyRunItemOutcome(r).kind === 'skipped').length) || 0,
        failedCount: Number(rawSum.failedCount ?? runItems.filter(r => classifyRunItemOutcome(r).kind === 'failed').length) || 0,
        testFileCount: Number(rawSum.testFileCount ?? testFiles.length) || 0,
        overallVerdict: rawSum.overallVerdict || (runItems.length > 0 ? t('tests.record_measured') : t('tests.measured')),
      },
    };
  }

  // Fallback: derive basic E2E specs & test scripts from snapshot.nodes + snapshot.edges
  const e2eNodes = nodes.filter(n => n.type === 'e2e_test');
  const scenarioNodes = e2eNodes.length === 0 ? nodes.filter(n => n.type === 'scenario') : [];
  const testNodes = nodes.filter(n => n.type === 'test');
  const nodePathByUid = new Map(nodes.filter(n => n?.uid && n?.path).map(n => [n.uid, n.path]));
  const verifiesByTarget = new Map();
  const featuresCoveringScenario = new Map();
  const isFallbackTestPath = p => {
    const clean = String(p || '').replace(/\\/g, '/');
    if (/(?:^|\/)(?:__init__|conftest)\.py$/i.test(clean)) return false;
    return /(?:^|\/)(?:test|tests|__tests__)\/.+\.(?:test|spec)\.(?:mjs|cjs|js|ts)$|(?:^|\/)(?:test|tests)\/.+_test\.py$|(?:^|\/)test_[^/]+\.py$|\.(?:test|spec)\.(?:mjs|cjs|js|ts)$/i.test(clean);
  };
  for (const e of edges) {
    if (!e) continue;
    if (e.kind === 'verifies' && e.to) {
      const p = e.sourcePath || nodePathByUid.get(e.from) || '';
      if (!isFallbackTestPath(p)) continue;
      if (!verifiesByTarget.has(e.to)) verifiesByTarget.set(e.to, new Set());
      verifiesByTarget.get(e.to).add(p);
    } else if (
      (e.kind === 'covers' || e.kind === 'references')
      && String(e.from || '').startsWith('feature:')
      && String(e.to || '').startsWith('scenario:')
    ) {
      if (!featuresCoveringScenario.has(e.to)) featuresCoveringScenario.set(e.to, new Set());
      featuresCoveringScenario.get(e.to).add(e.from);
    }
  }
  const resolveFallbackScenarioLinks = scenarioUid => {
    const direct = [...(verifiesByTarget.get(scenarioUid) || [])].sort();
    if (direct.length > 0) return { linkedTestFiles: direct, coverageLinkKind: 'direct' };
    const viaSet = new Set();
    for (const fUid of (featuresCoveringScenario.get(scenarioUid) || [])) {
      for (const tp of (verifiesByTarget.get(fUid) || [])) viaSet.add(tp);
    }
    const via = [...viaSet].sort();
    if (via.length > 0) return { linkedTestFiles: via, coverageLinkKind: 'via_feature' };
    return { linkedTestFiles: [], coverageLinkKind: 'unlinked' };
  };
  const e2eSpecs = e2eNodes.length > 0
    ? e2eNodes.map(n => ({
        specId: n.code || n.uid,
        uid: n.uid,
        title: n.title || n.code || n.uid,
        path: n.path || '',
        cases: (Array.isArray(n.cases) ? n.cases : []).map(c => {
          const cid = c.uid || `e2e_test:${n.code || n.uid}:${c.id}`;
          const linked = [...(verifiesByTarget.get(cid) || [])].sort();
          return { ...c, linkedTestFiles: linked, coverageLinkKind: linked.length > 0 ? 'direct' : 'unlinked' };
        }),
      }))
    : (scenarioNodes.length > 0
      ? [{
          specId: 'scenario-scripts',
          uid: scenarioNodes[0].uid || 'scenario-scripts',
          title: t('tests.phase_acceptance_scenario_coverage_trace'),
          path: scenarioNodes[0].path || '',
          isScenarioProjection: true,
          cases: scenarioNodes.map(n => {
            const { linkedTestFiles, coverageLinkKind } = resolveFallbackScenarioLinks(n.uid);
            return {
              id: n.code || n.uid,
              title: n.title || n.code || n.uid,
              tier: 'scenario_trace',
              specPath: n.path || '',
              uid: n.uid || '',
              linkedTestFiles,
              coverageLinkKind,
            };
          }),
        }]
      : []);
  const testFiles = testNodes.map(n => {
    const verifiersCount = edges.filter(e => e.from === n.uid && e.kind === 'verifies').length;
    return {
      uid: n.uid,
      path: n.path || n.code || n.uid,
      name: n.title || n.code || n.path || n.uid,
      verifiersCount,
    };
  });
  const e2eCaseCount = e2eSpecs.reduce((acc, s) => acc + (s.cases.length || 1), 0);
  const scenarioProjectionOnly = Boolean(e2eSpecs.length > 0 && e2eSpecs.every(s => s.isScenarioProjection));
  const coveredScenarioCount = e2eSpecs.reduce(
    (acc, sp) => acc + (Array.isArray(sp.cases) ? sp.cases.filter(c => Array.isArray(c.linkedTestFiles) && c.linkedTestFiles.length > 0).length : 0),
    0,
  );
  return {
    available: e2eSpecs.length > 0 || testFiles.length > 0,
    fromFallback: true,
    e2eSpecs,
    planCriteria: [],
    runItems: [],
    testFiles,
    summary: {
      e2eCaseCount,
      smokeCaseCount: 0,
      scenarioProjectionOnly,
      coveredScenarioCount,
      acceptanceCount: 0,
      executedTotal: 0,
      passedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      testFileCount: testFiles.length,
      overallVerdict: e2eSpecs.length > 0 || testFiles.length > 0 ? t('tests.graph_ready') : t('tests.none_tests'),
    },
  };
}

export function renderRealTestsSubTab(doc, snap, navState, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const ts = normalizeRealTestSuite(snap);
  const root = mk('section', null, 'st-focus-stack real-repo-tests-wrap');
  root.setAttribute('data-testid', 'real-repo-tests-view');

  // Top status banner
  const banner = mk('div', null, 'st-card st-focus-card real-repo-panel-card');
  banner.setAttribute('data-testid', 'real-repo-tests-banner');
  const bHead = mk('div', null, 'st-focus-card-head');
  const vStr = sanitizeRealInspectorCopy(ts.summary.overallVerdict || t('tests.verify_ui_4749'), navState);
  const vTone = ts.summary.failedCount > 0 ? 'rose' : (ts.summary.passedCount > 0 ? 'emerald' : 'indigo');
  const bLeft = mk('div', null, 'st-focus-title-row');
  bLeft.append(
    mk('strong', t('tests.measured_trial_measured_execute_receipt')),
    badge(vStr, vTone),
    ...(ts.fromFallback ? [badge(t('tests.graph_node'), 'zinc')] : []),
  );
  banner.append(bHead);
  bHead.append(bLeft);

  const metricsRow = mk('div', null, 'real-repo-chip-row');
  metricsRow.append(
    badge(t('tests.acceptance_criteria_ts_summary_acceptancecount', { acceptance_count: ts.summary.acceptanceCount }), 'zinc'),
    badge(t('tests.measured_passed_ts_summary_passedcount_ts_summary_executedtotal', { passed_count: ts.summary.passedCount, executed_total: ts.summary.executedTotal }), ts.summary.passedCount > 0 ? 'emerald' : 'zinc'),
    badge(t('tests.skipped_ts_summary_skippedcount', { skipped_count: ts.summary.skippedCount }), ts.summary.skippedCount > 0 ? 'amber' : 'zinc'),
    badge(t('tests.failed_ts_summary_failedcount', { failed_count: ts.summary.failedCount }), ts.summary.failedCount > 0 ? 'rose' : 'zinc'),
    badge(
      ts.summary.scenarioProjectionOnly
        ? t('tests.acceptance_scenario_coverage_ts_summary_coveredscenariocount_0_ts_summary_e2ecasecount', { covered_scenario_count: ts.summary.coveredScenarioCount ?? 0, e2e_case_count: ts.summary.e2eCaseCount })
        : t('tests.e2e_case_ts_summary_e2ecasecount_smoke_ts_summary_smokecasecount', { e2e_case_count: ts.summary.e2eCaseCount, smoke_case_count: ts.summary.smokeCaseCount }),
      'indigo',
    ),
    badge(t('tests.tests_script_ts_summary_testfilecount', { test_file_count: ts.summary.testFileCount }), 'blue'),
  );
  banner.append(metricsRow);
  root.append(banner);

  // Card 1: E2E Specs & Cases
  const e2eCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  e2eCard.setAttribute('data-testid', 'real-repo-e2e-specs-card');
  const e2eHead = mk('div', null, 'st-focus-card-head');
  e2eHead.append(mk(
    'strong',
    ts.summary.scenarioProjectionOnly
      ? t('tests.phase_acceptance_scenario_coverage_trace_ts_summary_e2ecasecount_items_scenario', { e2e_case_count: ts.summary.e2eCaseCount })
      : t('tests.e2e_spec_case_list_ts_e2especs_length_copies_spec_ts_summary_e2ecasecount_items_case', { length: ts.e2eSpecs.length, e2e_case_count: ts.summary.e2eCaseCount }),
  ));
  e2eCard.append(e2eHead);

  if (ts.e2eSpecs.length === 0) {
    e2eCard.append(mk('div', t('tests.current_repo_none_structured_e2e_spec_record'), 'st-muted-xs'));
  } else {
    for (const sp of ts.e2eSpecs) {
      const spBox = mk('div', null, 'real-repo-spec-box');
      const specHumanTitle = sanitizeRealInspectorCopy(
        humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || sp.specId,
        navState,
      );
      spBox.dataset.specId = sp.specId || '';
      if (sp.path) spBox.dataset.filePath = sp.path;
      spBox.title = formatEntityHoverTooltip({
        title: specHumanTitle,
        id: sp.specId || '',
        path: sp.path || '',
      });
      const spHead = mk('div', null, 'st-focus-card-head');
      const spTitle = mk('div', null, 'st-focus-title-row');
      spTitle.append(
        mk('strong', specHumanTitle, 'st-primary-title'),
      );
      spHead.append(spTitle);
      if (sp.path || sp.uid) {
        spHead.append(
          testBtn(t('tests.view_spec'), `real-repo-open-spec-btn-${sp.specId || sp.uid || 'doc'}`, 'st-btn st-btn-xs', () => {
            opts.onOpenArtifactDoc?.({ path: sp.path, uid: sp.uid, code: sp.specId, title: sp.title });
          }),
        );
      }
      spBox.append(spHead);

      const cases = Array.isArray(sp.cases) ? sp.cases : [];
      if (cases.length > 0) {
        const cList = mk('div', null, 'real-repo-case-list');
        const cleanedCaseItems = cases.map(c => {
          const cleanCaseTitle = stripLeadingMachineIdPrefix(
            String(c.title || c.id || '')
              .replace(/^\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*[:：-]?\s*/i, '')
              .replace(/\s*\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*$/i, '')
              .trim(),
          ) || c.id;
          return {
            raw: c,
            cleanCaseTitle,
            displayId: formatTestCaseDisplayId(sp, c.id),
          };
        });
        const caseDisambig = computeDisambiguatedLabels(cleanedCaseItems, {
          getTitle: x => x.cleanCaseTitle,
          getId: x => x.displayId,
          getContextHint: x => x.raw.line ? t('tests.x_raw_line_row', { line: x.raw.line }) : '',
        });
        cleanedCaseItems.forEach((entry, cIdx) => {
          const { raw: c, cleanCaseTitle, displayId } = entry;
          const dLbl = caseDisambig[cIdx];
          const cRow = mk('div', null, 'list-row');
          cRow.dataset.caseId = displayId;
          cRow.dataset.rawCaseId = c.id || '';
          cRow.title = formatEntityHoverTooltip({
            title: cleanCaseTitle,
            id: displayId,
            path: sp.path ? `${sp.path}${c.line ? `:${c.line}` : ''}` : '',
          });
          const cLeft = mk('div', null, 'st-focus-title-row');
          const isSmoke = String(c.tier || '').toLowerCase() === 'smoke';
          cLeft.append(mk('span', sanitizeRealInspectorCopy(cleanCaseTitle, navState), 'st-primary-title'));
          if (dLbl?.isColliding && dLbl.disambigSuffix) {
            const disEl = mk('span', `（${dLbl.disambigSuffix}）`, 'st-disambig-hint');
            disEl.dataset.disambig = '1';
            cLeft.append(disEl);
          }
          const cRight = mk('div', null, 'st-focus-title-row');
          if (sp.isScenarioProjection) {
            const linkedCount = Array.isArray(c.linkedTestFiles) ? c.linkedTestFiles.length : 0;
            cRight.append(badge(linkedCount > 0 ? t('tests.bound_linkedcount_items_script', { linked_count: linkedCount }) : t('tests.unbound_verify_script'), linkedCount > 0 ? 'emerald' : 'amber'));
          } else {
            cRight.append(
              badge(isSmoke ? t('tests.smoke') : t('tests.full_regression'), isSmoke ? 'emerald' : 'indigo'),
            );
          }
          cRow.append(cLeft, cRight);
          cList.append(cRow);
        });
        spBox.append(cList);
      }
      e2eCard.append(spBox);
    }
  }
  root.append(e2eCard);

  // Card 2: Test Plan Criteria & Real Execution Receipts
  const recCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  recCard.setAttribute('data-testid', 'real-repo-run-receipts-card');
  recCard.append(mk('strong', t('tests.tests_measured_execute_receipt_ts_runitems_length_items_measured_ts_plancriteria_length_items', { length: ts.runItems.length, length_2: ts.planCriteria.length })));

  const criteriaById = new Map(ts.planCriteria.map(p => [p.id, p]));
  const recGrid = mk('div', null, 'grid-2');
  const runsCol = mk('div', null, 'st-focus-stack');
  runsCol.append(mk('div', t('tests.measured_execute_receipt_ui_4765'), 'sidebar-section-lbl'));
  if (ts.runItems.length === 0) {
    runsCol.append(mk('div', t('tests.current_repo_none_record_measured_execute_item'), 'st-muted-xs'));
  } else {
    for (const r of ts.runItems) {
      const rCard = mk('div', null, 'real-repo-receipt-row');
      const rTop = mk('div', null, 'st-focus-card-head');
      const outcome = classifyRunItemOutcome(r);
      const matchedCrit = r.requirementId ? criteriaById.get(r.requirementId) : null;
      const cleanReason = r.reason ? sanitizeRealInspectorCopy(r.reason, navState).replace(/按范围显式跳过/g, t('tests.skipped_by_scope')).replace(/显式跳过/g, t('tests.skipped')) : '';
      const reasonHeading = cleanReason && /[\u4e00-\u9fff]/.test(cleanReason)
        ? cleanReason.split(/[。；;\n]/)[0].trim()
        : '';
      const humanTitle = sanitizeRealInspectorCopy(
        matchedCrit?.displayTitle || matchedCrit?.title || matchedCrit?.description || r.displayTitle || r.title || reasonHeading || t('tests.measured_acceptance_item'),
        navState,
      );
      rCard.dataset.runId = r.id || '';
      if (r.requirementId) rCard.dataset.reqId = r.requirementId;
      rCard.title = formatEntityHoverTooltip({
        title: humanTitle,
        id: [r.id, r.requirementId].filter(Boolean).join(' / '),
      });
      const rHeadLeft = mk('div', null, 'st-focus-title-row');
      rHeadLeft.append(
        mk('strong', humanTitle, 'st-primary-title'),
      );
      rTop.append(
        rHeadLeft,
        badge(outcome.label, outcome.tone, { withDot: true }),
      );
      rCard.append(rTop);
      if (cleanReason && cleanReason !== humanTitle) rCard.append(mk('div', cleanReason, 'st-muted-xs'));
      runsCol.append(rCard);
    }
  }

  const planCol = mk('div', null, 'st-focus-stack');
  planCol.append(mk('div', t('tests.tests_acceptance'), 'sidebar-section-lbl'));
  if (ts.planCriteria.length === 0) {
    planCol.append(mk('div', t('tests.current_repo_none_structured_tests_item'), 'st-muted-xs'));
  } else {
    for (const p of ts.planCriteria) {
      const pCard = mk('div', null, 'real-repo-receipt-row');
      const critTitle = sanitizeRealInspectorCopy(
        p.displayTitle || stripLeadingMachineIdPrefix(p.description || '') || p.description || t('tests.row_acceptance'),
        navState,
      );
      pCard.dataset.criteriaId = p.id || '';
      pCard.title = formatEntityHoverTooltip({
        title: critTitle,
        id: p.id || '',
      });
      const pTop = mk('div', null, 'st-focus-card-head');
      pTop.append(
        mk('strong', critTitle, 'st-primary-title'),
        badge(p.requireDirectBehavior ? t('tests.require_direct_behavior_verify') : t('tests.coverage'), p.requireDirectBehavior ? 'indigo' : 'zinc'),
      );
      pCard.append(pTop);
      planCol.append(pCard);
    }
  }
  recGrid.append(runsCol, planCol);
  recCard.append(recGrid);
  root.append(recCard);

  // Card 3: Automated Test Files & Verifies Locks
  const filesCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  filesCard.setAttribute('data-testid', 'real-repo-test-files-card');
  filesCard.append(mk('strong', t('tests.repo_tests_script_verify_lock_list_ts_testfiles_length_items_script', { length: ts.testFiles.length })));
  if (ts.testFiles.length === 0) {
    filesCard.append(mk('div', t('tests.scan_link_tests_script_file'), 'st-muted-xs'));
  } else {
    const fList = mk('div', null, 'real-repo-case-list');
    for (const tf of ts.testFiles) {
      const row = mk('div', null, 'list-row');
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', tf.name || tf.path),
        ...(tf.path && tf.path !== tf.name ? [mk('span', tf.path, 'st-muted-xs st-tabular')] : []),
      );
      const right = mk('div', null, 'st-focus-title-row');
      const vc = Number(tf.verifiersCount) || 0;
      right.append(badge(t('tests.verify_lock_vc_items', { vc: vc }), vc > 0 ? 'emerald' : 'zinc'));
      row.append(left, right);
      fList.append(row);
    }
    filesCard.append(fList);
  }
  root.append(filesCard);
  return root;
}
