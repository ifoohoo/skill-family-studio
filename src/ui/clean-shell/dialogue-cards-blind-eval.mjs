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
// 人工定标盲测台与数值门槛元数据补录弹窗组件

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  formatEntityHoverTooltip,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { extractErrorCodeAndStatus } from './state-and-tree.mjs';

export function renderBlindEvalCard(doc, { state, dlg, opts, curRepoId, writable, apiJson, apiPost, onToast, onRerender }) {
  const { mk, badge, testBtn } = createDom(doc);
  const be = dlg.blindEval;
  const activeTrack = opts.lifecycleProgress?.activeTrack || state?.lifecycleProgress?.activeTrack || 'release';
  const activeSliceId = activeTrack === 'draft'
    ? (opts.lifecycleProgress?.activeSliceId || state?.lifecycleProgress?.activeSliceId || 'primary-slice')
    : null;

  be.entryMissingByRepo = be.entryMissingByRepo || {};
  be.entryPathByRepo = be.entryPathByRepo || {};
  const needEvalLoad = !Object.hasOwn(be.casesByRepo, curRepoId) || !Object.hasOwn(be.entryMissingByRepo, curRepoId);
  if (needEvalLoad) {
    if (!Object.hasOwn(be.casesByRepo, curRepoId) && Array.isArray(state?.evalVaultCases) && state.evalVaultCases.length > 0) {
      be.casesByRepo[curRepoId] = state.evalVaultCases;
      be.digestByRepo[curRepoId] = state.evalVaultHumanOracleDigest || null;
    }
    if (!be.loadingByRepo[curRepoId] && typeof apiJson === 'function') {
      const hadCases = Object.hasOwn(be.casesByRepo, curRepoId);
      const prevEntryMissing = Boolean(be.entryMissingByRepo[curRepoId]);
      const prevCasesLen = Array.isArray(be.casesByRepo[curRepoId]) ? be.casesByRepo[curRepoId].length : 0;
      let shouldRerender = false;
      be.loadingByRepo[curRepoId] = true;
      void apiJson(`/api/studio/state?repo=${encodeURIComponent(curRepoId)}&module=tests`)
        .then(stRes => {
          const nextCases = Array.isArray(stRes?.evalVaultCases) ? stRes.evalVaultCases : [];
          const nextMissing = Boolean(stRes?.blindEvalEntryMissing);
          be.casesByRepo[curRepoId] = nextCases;
          be.digestByRepo[curRepoId] = stRes?.evalVaultHumanOracleDigest || null;
          be.entryMissingByRepo[curRepoId] = nextMissing;
          be.entryPathByRepo[curRepoId] = stRes?.blindEvalEntryPath || null;
          if (state && Array.isArray(stRes?.evalVaultCases)) {
            state.evalVaultCases = stRes.evalVaultCases;
          }
          shouldRerender = !hadCases || nextCases.length !== prevCasesLen || nextMissing !== prevEntryMissing;
        })
        .catch(() => {
          if (!Object.hasOwn(be.casesByRepo, curRepoId)) {
            be.casesByRepo[curRepoId] = Array.isArray(state?.evalVaultCases) ? state.evalVaultCases : [];
            shouldRerender = true;
          }
          if (!Object.hasOwn(be.entryMissingByRepo, curRepoId)) {
            be.entryMissingByRepo[curRepoId] = false;
          }
        })
        .finally(() => {
          be.loadingByRepo[curRepoId] = false;
          if (shouldRerender && (state?.cleanTab === 'tests' || state?.cleanTab === 'dialogue') && state?.repoId === curRepoId) onRerender();
        });
    }
  }
  const isEntryMissing = Boolean(be.entryMissingByRepo[curRepoId]);

  const cases = Array.isArray(be.casesByRepo[curRepoId])
    ? be.casesByRepo[curRepoId]
    : (Array.isArray(state?.evalVaultCases) ? state.evalVaultCases : []);
  const lastRun = be.lastRunByRepo[curRepoId] || null;
  const calibratedCount = cases.filter(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block').length;
  const lpForBlind = opts.lifecycleProgress || state?.lifecycleProgress || state?.snap?.lifecycleProgress || null;
  const ttForBlind = lpForBlind?.threeTruthGate || null;
  const isBlindEvalExempt = Boolean(
    ttForBlind?.isDeterministicScriptExempt === true
    || ttForBlind?.isPureDocsExempt === true,
  );
  const repoDisplayCtx = `${state?.snap?.repoName || ''} ${curRepoId || ''}`;
  const isRiskControlDomain = /(?:报销|风控|审批|合规|合同|限额|expense|risk|policy|audit|compliance|rule)/i.test(repoDisplayCtx);
  const verdictLabels = isRiskControlDomain
    ? { block: t('dialogue.text_ui_1606'), allow: t('dialogue.row_ui_1607'), blockShort: t('dialogue.text_ui_1608'), allowShort: t('dialogue.row_ui_1609'), blockPast: t('dialogue.text_ui_1610'), allowPast: t('dialogue.row_ui_1611') }
    : { block: t('dialogue.error'), allow: t('dialogue.pass'), blockShort: t('dialogue.error_ui_1614'), allowShort: t('dialogue.pass_ui_1615'), blockPast: t('dialogue.error_ui_1616'), allowPast: t('dialogue.pass_ui_1617') };

  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'clean-blind-eval-card');

  if (isBlindEvalExempt && cases.length === 0 && !be.manualExpanded) {
    const exemptHead = mk('div', null, 'st-focus-card-head');
    const exemptLeft = mk('div', null, 'st-graph-controls');
    exemptLeft.append(
      mk('strong', t('dialogue.independent_blind_eval_verify_current_project_model_blind_eval')),
      badge(t('dialogue.sample_calibrate'), 'zinc'),
      badge(
        ttForBlind?.isPureDocsExempt
          ? t('dialogue.doc_project')
          : (ttForBlind?.truth2TestsOk ? t('dialogue.test_coverage') : t('dialogue.test_pass_auto')),
        ttForBlind?.truth2TestsOk || ttForBlind?.isPureDocsExempt ? 'emerald' : 'zinc',
        { withDot: true },
      ),
    );
    exemptHead.append(
      exemptLeft,
      testBtn(t('dialogue.expand_blind_eval'), 'clean-blind-expand-exempt-btn', 'st-btn st-btn-xs', () => {
        be.manualExpanded = true;
        onRerender();
      }),
    );
    card.append(
      exemptHead,
      mk(
        'div',
        ttForBlind?.isPureDocsExempt
          ? t('dialogue.current_project_doc_delivery_item_model_blind_eval_calibrate_expand')
          : t('dialogue.current_project_tool_model_acceptance_test_coverage_calibrate_expand'),
        'st-muted-xs',
      ),
    );
    return card;
  }

  const head = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div', null, 'st-graph-controls');
  hLeft.append(
    mk('strong', t('dialogue.human_calibrate_blind_eval')),
    badge(t('dialogue.sample_calibrate'), 'zinc'),
    badge(t('dialogue.calibrate_calibratedcount_cases_length', { calibrated_count: calibratedCount, length: cases.length }), cases.length > 0 && calibratedCount === cases.length ? 'emerald' : 'amber', { withDot: true }),
  );
  const runBtn = testBtn(
    be.busy ? t('dialogue.blind_eval_running') : t('dialogue.run_independent_blind_eval'),
    'clean-blind-run-btn',
    'st-btn st-btn-xs',
    async () => {
      if (typeof apiPost !== 'function' || be.busy || !writable) return;
      be.busy = true;
      be.error = null;
      onRerender();
      let shouldRefresh = false;
      let runToast = null;
      try {
        const res = await apiPost('/api/studio/blind-eval/run', {
          repo: curRepoId,
          ...(activeSliceId ? { sliceId: activeSliceId } : {}),
          ...(be.digestByRepo[curRepoId] ? { humanOracleDigest: be.digestByRepo[curRepoId] } : {}),
        });
        be.lastRunByRepo[curRepoId] = res;
        be.entryMissingByRepo[curRepoId] = false;
        shouldRefresh = true;
        runToast = {
          msg: res?.passed
            ? t('dialogue.blind_eval_all_pass_res_latestscore_passed_0_res_latestscore_total_cases_length', { passed: res?.latestScore?.passed ?? 0, total: res?.latestScore?.total ?? cases.length })
            : t('dialogue.blind_eval_item'),
          tone: res?.passed ? 'emerald' : 'warn',
        };
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        if (code === 'THRESHOLD_METADATA_REQUIRED') {
          const missId = err?.payload?.caseIds?.[0] || null;
          const targetCase = (missId && cases.find(c => c.caseId === missId))
            || cases.find(c => c.ruleKind === 'numeric_threshold')
            || cases[0]
            || null;
          dlg.thresholdModal = {
            caseId: targetCase?.caseId || missId || null,
            caseItem: targetCase,
            sampleInput: targetCase?.sampleInput || targetCase?.redactedExcerpt || be.sampleInput || '',
            errorMessage: resolveServerMessage(err, 'dialogue.threshold_config_standard'),
            ruleThreshold: targetCase?.ruleThreshold !== undefined && targetCase?.ruleThreshold !== null ? String(targetCase.ruleThreshold) : '500',
            comparator: targetCase?.comparator || '<=',
            unit: targetCase?.unit || t('dialogue.default_currency_unit'),
            delta: targetCase?.delta !== undefined && targetCase?.delta !== null ? String(targetCase.delta) : '1',
          };
          onToast?.(dlg.thresholdModal.errorMessage, { tone: 'warn' });
        } else if (code === 'BLIND_EVAL_ENTRY_MISSING') {
          be.entryMissingByRepo[curRepoId] = true;
          be.error = null;
          onToast?.(t('dialogue.blind_eval_entry_missing_toast'), { tone: 'warn' });
        } else {
          if (err?.payload?.evaluatedItems) be.lastRunByRepo[curRepoId] = err.payload;
          be.error = resolveServerMessage(err, 'dialogue.run_blind_eval_failed');
          onToast?.(be.error, { tone: 'warn' });
        }
      } finally {
        be.busy = false;
        onRerender();
      }
      if (runToast) onToast?.(runToast.msg, { tone: runToast.tone });
      if (shouldRefresh) {
        const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
        await refreshRail?.();
      }
    },
    be.busy || !writable || cases.length === 0,
  );
  runBtn.title = cases.length === 0 ? t('dialogue.x_1_item_count_blind_eval_sample_run') : t('dialogue.run_independent_blind_eval_model_standard');
  head.append(hLeft, runBtn);
  card.append(head);

  // Add case bar
  const addBar = mk('div', null, 'st-graph-controls');
  const sampleInp = mk('input', null, 'st-input');
  sampleInp.type = 'text';
  sampleInp.style.flex = '1 1 240px';
  sampleInp.placeholder = t('dialogue.input_blind_eval_sample_redact_scenario');
  sampleInp.value = be.sampleInput || '';
  sampleInp.disabled = !writable || be.busy;
  sampleInp.setAttribute('data-testid', 'clean-blind-sample-input');
  sampleInp.setAttribute('data-preserve-focus', 'clean-blind-sample-input');
  sampleInp.addEventListener('input', () => { be.sampleInput = sampleInp.value; });

  const verdictSel = mk('select', null, 'st-select');
  verdictSel.setAttribute('aria-label', t('dialogue.blind_eval_sample'));
  verdictSel.style.maxWidth = '148px';
  verdictSel.disabled = !writable || be.busy;
  for (const [vVal, vLbl] of [['block', verdictLabels.block], ['allow', verdictLabels.allow]]) {
    const o = mk('option', vLbl);
    o.value = vVal;
    if ((be.verdict || 'block') === vVal) o.selected = true;
    verdictSel.append(o);
  }
  verdictSel.value = be.verdict || 'block';
  verdictSel.addEventListener('change', () => { be.verdict = verdictSel.value; });

  const numLbl = mk('label', null, 'st-wb-check-label');
  const numChk = mk('input');
  numChk.type = 'checkbox';
  numChk.checked = Boolean(be.isNumericRule);
  numChk.disabled = !writable || be.busy;
  numChk.addEventListener('change', () => { be.isNumericRule = numChk.checked; });
  numLbl.append(numChk, mk('span', isRiskControlDomain ? t('dialogue.threshold') : t('dialogue.item_count')));

  const addBtn = testBtn(
    t('dialogue.calibrate_case'),
    'clean-blind-add-case-btn',
    'st-btn st-btn-xs',
    async () => {
      if (typeof apiPost !== 'function' || be.busy || !writable) return;
      const sampleText = String(sampleInp.value ?? be.sampleInput ?? '').trim();
      if (!sampleText && !be.isNumericRule) {
        be.error = t('dialogue.input_blind_eval_sample');
        onRerender();
        return;
      }
      if (be.isNumericRule) {
        dlg.thresholdModal = {
          caseId: null,
          caseItem: null,
          sampleInput: sampleText,
          errorMessage: t('dialogue.threshold_config_save'),
          ruleThreshold: '500',
          comparator: '<=',
          unit: t('dialogue.default_currency_unit'),
          delta: '1',
        };
        onRerender();
        return;
      }
      be.busy = true;
      be.error = null;
      onRerender();
      let shouldRefresh = false;
      try {
        const res = await apiPost('/api/studio/blind-eval/cases', {
          repo: curRepoId,
          ...(activeSliceId ? { sliceId: activeSliceId } : {}),
          title: be.title || sampleText.slice(0, 48) || t('dialogue.test_sample'),
          sampleInput: sampleText,
          originalExcerpt: sampleText,
          redactedExcerpt: sampleText,
          humanExpectedVerdict: be.verdict || 'block',
          ...(be.isNumericRule ? { ruleKind: 'numeric_threshold' } : {}),
        });
        if (Array.isArray(res?.blindEvalItems)) {
          be.casesByRepo[curRepoId] = res.blindEvalItems;
          if (state) state.evalVaultCases = res.blindEvalItems;
        } else if (res?.record) {
          const nextList = [...cases, res.record];
          be.casesByRepo[curRepoId] = nextList;
          if (state) state.evalVaultCases = nextList;
        }
        if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
        be.sampleInput = '';
        sampleInp.value = '';
        shouldRefresh = true;
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        if (code === 'THRESHOLD_METADATA_REQUIRED') {
          dlg.thresholdModal = {
            caseId: null,
            caseItem: null,
            sampleInput: sampleText,
            errorMessage: resolveServerMessage(err, 'dialogue.threshold_config_save'),
            ruleThreshold: '500',
            comparator: '<=',
            unit: t('dialogue.default_currency_unit'),
            delta: '1',
          };
        } else if (code === 'BLIND_EVAL_ENTRY_MISSING') {
          be.entryMissingByRepo[curRepoId] = true;
          be.error = null;
          onToast?.(t('dialogue.blind_eval_entry_missing_toast'), { tone: 'warn' });
        } else {
          be.error = resolveServerMessage(err, 'dialogue.blind_eval_case_failed');
          onToast?.(be.error, { tone: 'warn' });
        }
      } finally {
        be.busy = false;
        onRerender();
      }
      if (shouldRefresh) {
        onToast?.(t('dialogue.sample_blind_eval_bank'), { tone: 'emerald' });
        const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
        await refreshRail?.();
      }
    },
    be.busy || !writable,
  );
  addBar.append(sampleInp, verdictSel, numLbl, addBtn);
  card.append(addBar);

  if (isEntryMissing) {
    const entryGuide = mk('div', null, 'st-notice-banner is-warn st-blind-entry-guide');
    entryGuide.setAttribute('data-testid', 'blind-eval-entry-missing-guide');
    entryGuide.append(
      mk('strong', t('dialogue.blind_eval_entry_missing_title')),
      mk('div', t('dialogue.blind_eval_entry_missing_detail')),
    );
    card.append(entryGuide);
  }

  if (be.error) {
    card.append(mk('div', be.error, 'st-wb-inline-error'));
  }

  if (cases.length === 0) {
    card.append(mk('div', t('dialogue.current_bank_none_blind_eval_sample_input_scenario_calibrate_case'), 'st-muted-xs'));
  } else {
    const list = mk('div', null, 'st-eval-list');
    const blindDisambig = computeDisambiguatedLabels(cases, {
      getTitle: c => stripLeadingMachineIdPrefix(c.title || c.sampleInput || c.redactedExcerpt || '') || t('dialogue.calibrate_sample'),
      getId: c => c.caseId || c.id || '',
      getContextHint: (_, idx) => t('dialogue.sample_idx_1', { idx: idx + 1 }),
    });
    cases.forEach((c, cIdx) => {
      const cid = c.caseId || c.id || '';
      const dBlind = blindDisambig[cIdx];
      const sampleTitle = dBlind?.title || stripLeadingMachineIdPrefix(c.title || c.sampleInput || c.redactedExcerpt || '') || t('dialogue.calibrate_sample');
      const row = mk('div', null, 'list-row');
      row.dataset.caseId = cid;
      row.title = formatEntityHoverTooltip({
        title: sampleTitle,
        id: cid,
        extra: cid ? t('dialogue.sample_cid', { cid: cid }) : '',
      });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(mk('span', sampleTitle, 'st-primary-title'));
      if (dBlind?.isColliding && dBlind.disambigSuffix) {
        const disHint = mk('span', `（${dBlind.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        left.append(disHint);
      }
      const right = mk('div', null, 'st-graph-controls');
      const evHit = Array.isArray(lastRun?.evaluatedItems)
        ? lastRun.evaluatedItems.find(x => x.caseId === cid)
        : null;
      if (evHit) {
        const ok = evHit.actualVerdict === c.humanExpectedVerdict;
        const vZh = evHit.actualVerdict === 'block' ? verdictLabels.blockPast : (evHit.actualVerdict === 'allow' ? verdictLabels.allowPast : evHit.actualVerdict);
        right.append(badge(ok ? t('dialogue.pass_vzh', { v_zh: vZh }) : t('dialogue.vzh', { v_zh: vZh }), ok ? 'emerald' : 'rose', { withDot: true }));
      } else {
        right.append(badge(
          c.humanExpectedVerdict ? t('dialogue.calibrate_c_humanexpectedverdict_allow_verdictlabels_allowshort_verdictlabels_blockshort', { human_expected_verdict: c.humanExpectedVerdict === 'allow' ? verdictLabels.allowShort : verdictLabels.blockShort }) : t('dialogue.calibrate'),
          c.humanExpectedVerdict ? 'indigo' : 'amber',
          { withDot: true },
        ));
      }
      const verdictSeg = mk('div', null, 'st-segmented-control');
      for (const [vKey, vLabel] of [['allow', verdictLabels.allowShort], ['block', verdictLabels.blockShort]]) {
        const vb = testBtn(
          vLabel,
          `clean-blind-verdict-${vKey}-${cid}`,
          `st-seg-btn${c.humanExpectedVerdict === vKey ? ' is-active' : ''}`,
          async () => {
            if (typeof apiPost !== 'function' || !writable || be.busy) return;
            be.busy = true;
            onRerender();
            let shouldRefresh = false;
            try {
              const res = await apiPost('/api/studio/blind-eval/cases', {
                repo: curRepoId,
                ...(activeSliceId ? { sliceId: activeSliceId } : {}),
                caseId: cid,
                humanExpectedVerdict: vKey,
              });
              if (Array.isArray(res?.blindEvalItems)) {
                be.casesByRepo[curRepoId] = res.blindEvalItems;
                if (state) state.evalVaultCases = res.blindEvalItems;
              } else {
                c.humanExpectedVerdict = vKey;
              }
              if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
              shouldRefresh = true;
            } catch (err) {
              onToast?.(resolveServerMessage(err, 'dialogue.update_calibrate_conclusion_failed'), { tone: 'warn' });
            } finally {
              be.busy = false;
              onRerender();
            }
            if (shouldRefresh) {
              const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
              await refreshRail?.();
            }
          },
          !writable || be.busy,
        );
        verdictSeg.append(vb);
      }
      right.append(verdictSeg);
      row.append(left, right);
      list.append(row);
    });
    card.append(list);
  }

  if (lastRun?.latestScore) {
    card.append(mk(
      'div',
      t('dialogue.blind_eval_pass_lastrun_latestscore_passed_0_lastrun_latestscore_total_cases_length', { passed: lastRun.latestScore.passed ?? 0, total: lastRun.latestScore.total ?? cases.length }),
      'st-muted-xs st-tabular',
    ));
  }

  // In-place modal strictly reserved for THRESHOLD_METADATA_REQUIRED
  if (dlg.thresholdModal) {
    const tm = dlg.thresholdModal;
    const tModal = mk('div', null, 'st-wb-subcard st-blind-modal-card');
    tModal.setAttribute('data-testid', 'clean-threshold-prompt-modal');
    tModal.append(
      mk('strong', t('dialogue.threshold_generate_case')),
      mk('div', tm.errorMessage || '', 'st-notice-banner is-warn'),
    );

    const thrInp = mk('input', null, 'st-input');
    thrInp.type = 'number';
    thrInp.placeholder = t('dialogue.threshold_500');
    thrInp.value = String(tm.ruleThreshold ?? '500');
    thrInp.setAttribute('data-testid', 'clean-threshold-value-input');
    thrInp.addEventListener('input', () => { tm.ruleThreshold = thrInp.value; });

    const cmpSel = mk('select', null, 'st-select');
    cmpSel.setAttribute('data-testid', 'clean-threshold-comparator-select');
    for (const op of ['<=', '<', '>=', '>', '==']) {
      const opt = mk('option', op);
      opt.value = op;
      if ((tm.comparator || '<=') === op) opt.selected = true;
      cmpSel.append(opt);
    }
    cmpSel.value = tm.comparator || '<=';
    cmpSel.addEventListener('change', () => { tm.comparator = cmpSel.value; });

    const unitInp = mk('input', null, 'st-input');
    unitInp.type = 'text';
    unitInp.placeholder = t('dialogue.text_ui_1658');
    unitInp.value = String(tm.unit || t('dialogue.default_currency_unit'));
    unitInp.setAttribute('data-testid', 'clean-threshold-unit-input');
    unitInp.addEventListener('input', () => { tm.unit = unitInp.value; });

    const deltaInp = mk('input', null, 'st-input');
    deltaInp.type = 'number';
    deltaInp.placeholder = t('dialogue.x_1');
    deltaInp.value = String(tm.delta ?? '1');
    deltaInp.setAttribute('data-testid', 'clean-threshold-delta-input');
    deltaInp.addEventListener('input', () => { tm.delta = deltaInp.value; });

    const mGrid = mk('div', null, 'grid-2');
    mGrid.append(thrInp, cmpSel, unitInp, deltaInp);
    tModal.append(mGrid);

    const mActs = mk('div', null, 'st-graph-controls');
    mActs.append(
      testBtn(t('dialogue.save_threshold_config'), 'clean-threshold-submit-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
        if (typeof apiPost !== 'function') return;
        const numVal = Number(thrInp.value ?? tm.ruleThreshold);
        const deltaVal = Number(deltaInp.value ?? tm.delta);
        try {
          const res = await apiPost('/api/studio/blind-eval/cases', {
            repo: curRepoId,
            ...(activeSliceId ? { sliceId: activeSliceId } : {}),
            ...(tm.caseId ? { caseId: tm.caseId } : {}),
            ...(tm.sampleInput ? { sampleInput: tm.sampleInput, originalExcerpt: tm.sampleInput, redactedExcerpt: tm.sampleInput } : {}),
            humanExpectedVerdict: tm.caseItem?.humanExpectedVerdict || be.verdict || 'block',
            ruleKind: 'numeric_threshold',
            ruleThreshold: Number.isFinite(numVal) ? numVal : 500,
            comparator: cmpSel.value || tm.comparator || '<=',
            unit: String(unitInp.value || tm.unit || t('dialogue.default_currency_unit')).trim() || t('dialogue.default_currency_unit'),
            delta: Number.isFinite(deltaVal) && deltaVal > 0 ? deltaVal : 1,
          });
          if (Array.isArray(res?.blindEvalItems)) {
            be.casesByRepo[curRepoId] = res.blindEvalItems;
            if (state) state.evalVaultCases = res.blindEvalItems;
          }
          if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
          dlg.thresholdModal = null;
          onRerender();
          onToast?.(t('dialogue.threshold_run_blind_eval'), { tone: 'emerald' });
          const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
          await refreshRail?.();
        } catch (err) {
          onToast?.(resolveServerMessage(err, 'dialogue.save_threshold_failed'), { tone: 'warn' });
          onRerender();
        }
      }),
      testBtn(t('dialogue.cancel'), 'clean-threshold-cancel-btn', 'st-btn st-btn-xs', () => {
        dlg.thresholdModal = null;
        onRerender();
      }),
    );
    tModal.append(mActs);
    card.append(tModal);
  }

  return card;
}
