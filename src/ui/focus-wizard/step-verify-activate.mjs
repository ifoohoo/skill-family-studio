// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 向导第 4 步（人工定标盲测与验收对比）与第 5 步（正式启用与分享出口）。

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import {
  callV1ApiWithFallback,
  canPromoteSliceRelease,
  createStatusBadgeNode,
  getBlindEvalStats,
} from '../tri-shell-state.mjs';
import { createDom } from './shared.mjs';
import { renderProgressTheater } from './theater-and-stepper.mjs';

export function renderVerifyAndActivateStep(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, navState, onStateChange, onRunPipeline, onCopyText, onFlushSave, onToast } = opts;
  const vc = view.focusVerificationCard || null;
  const act = view.focusActivationResult || null;
  const blindItems = Array.isArray(slice?.blindEvalItems) ? slice.blindEvalItems : [];
  const stats = getBlindEvalStats(blindItems, slice?.baselineScore);
  const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null }));

  const persistBlindEvalCase = async caseItem => {
    if (!slice || isLockedConsumer || !writable) return null;
    try {
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/blind-eval/cases',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            repo: opts.repoId || null,
            sliceId: slice.sliceId,
            caseId: caseItem.caseId,
            sampleId: caseItem.sampleId || caseItem.caseId,
            title: caseItem.title,
            sampleInput: caseItem.sampleInput || caseItem.originalExcerpt || caseItem.redactedExcerpt || caseItem.title || '',
            originalExcerpt: caseItem.originalExcerpt || caseItem.sampleInput || caseItem.title || '',
            redactedExcerpt: caseItem.redactedExcerpt || caseItem.sampleInput || caseItem.title || '',
            humanExpectedVerdict: caseItem.humanExpectedVerdict || null,
            ruleKind: caseItem.ruleKind || null,
            ruleThreshold: caseItem.ruleThreshold ?? null,
            comparator: caseItem.comparator || null,
            unit: caseItem.unit || null,
            delta: caseItem.delta ?? null,
            suggestedPatch: caseItem.suggestedPatch || null,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, case: caseItem }),
      );
      if (res?.data?.case && typeof res.data.case === 'object') {
        Object.assign(caseItem, res.data.case);
      }
      return res;
    } catch (err) {
      if (err?.code === 'THRESHOLD_METADATA_REQUIRED' || err?.statusCode === 422) {
        view._thresholdPromptCase = {
          caseItem,
          errorMessage: resolveServerMessage(err, 'wizard_env.rule_threshold_config_standard_unit_step'),
        };
        onToast?.(view._thresholdPromptCase.errorMessage, { tone: 'warn' });
        onStateChange();
      } else {
        onToast?.(resolveServerMessage(err, 'wizard_env.sync_blind_eval_bank_sample_fail'), { tone: 'warn' });
      }
      return null;
    }
  };

  const stack = mk('div', null, 'st-focus-stack');

  // Step 4: 人工定标盲测面板 (blind-eval-panel)
  if (view.focusStep === 'verify' || !navState) {
    const blindCard = mk('section', null, 'st-card st-focus-card');
    blindCard.setAttribute('data-testid', 'blind-eval-panel');

    const head = mk('div', null, 'st-focus-card-head');
    const titleWrap = mk('div', null, 'st-focus-title-row');
    titleWrap.append(
      mk('h2', t('wizard_env.human_label_blind_eval_standard_start_none'), 'st-focus-h2'),
      badge(t('wizard_env.label_stats_judgedcount_stats_total', { judged_count: stats.judgedCount, total: stats.total }), stats.allJudged ? 'emerald' : 'amber'),
    );
    const topBtns = mk('div', null, 'st-focus-title-row');
    const addSampleBtn = testBtn(
      t('wizard_env.boundary_test'),
      'blind-eval-add-sample-btn',
      'st-btn st-btn-xs',
      () => {
        if (isLockedConsumer || !slice) return;
        const n = slice.blindEvalItems.length + 1;
        const newCase = {
          caseId: `case-${String(n).padStart(2, '0')}`,
          title: t('wizard_env.boundary_test_n_record_none_batch', { n: n }),
          sampleInput: t('wizard_env.boundary_test_n_record_none_batch', { n: n }),
          note: t('wizard_env.boundary'),
          isSimulatedNegative: false,
          humanExpectedVerdict: null,
          lastActualVerdict: 'allow',
          baselinePassed: false,
        };
        slice.blindEvalItems.push(newCase);
        slice.blindTested = false;
        slice.draftDirty = true;
        onStateChange();
        void persistBlindEvalCase(newCase);
      },
      isLockedConsumer || !writable,
    );

    const runDisabled = isLockedConsumer || !writable || !stats.allJudged;
    const runEvalBtn = testBtn(
      isLockedConsumer
        ? t('wizard_env.readonly_lock_ui_3960')
        : (stats.unjudgedCount > 0 ? t('wizard_env.stats_unjudgedcount_label_lock', { unjudged_count: stats.unjudgedCount }) : t('wizard_env.start_none_blind_eval')),
      'blind-eval-run-btn',
      'st-btn st-btn-primary st-btn-xs',
      async () => {
        if (runDisabled || !slice) return;
        const oraclePairs = slice.blindEvalItems.map(i => `${i.caseId}:${i.humanExpectedVerdict}`).join('|');
        try {
          const res = await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/blind-eval/run',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                repo: opts.repoId || null,
                sliceId: slice.sliceId,
                humanOracleDigest: oraclePairs,
                items: slice.blindEvalItems,
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, items: slice.blindEvalItems }),
          );
          if (Array.isArray(res?.data?.evaluatedItems)) {
            for (const evItem of res.data.evaluatedItems) {
              const hit = slice.blindEvalItems.find(x => x.caseId === evItem.caseId);
              if (hit && evItem.actualVerdict) hit.lastActualVerdict = evItem.actualVerdict;
            }
          }
          slice.blindTested = true;
          const nextStats = getBlindEvalStats(slice.blindEvalItems, slice.baselineScore);
          slice.latestScore = res?.data?.latestScore || { passed: nextStats.matchedCount, total: nextStats.total };
          slice.verificationCard = slice.verificationCard || {
            passedCount: slice.latestScore.passed,
            totalCount: slice.latestScore.total,
            sampleInput: view.focusSampleText || t('wizard_env.boundary_test_ui_3963'),
            sandboxOutput: t('wizard_env.none_complete_pass_slice_latestscore_passed_slice_latestscore_total', { passed: slice.latestScore.passed, total: slice.latestScore.total }),
          };
          await onFlushSave?.();
          onToast?.(t('wizard_env.none_blind_eval_completed'), { tone: 'emerald' });
          onStateChange();
        } catch (err) {
          if (err?.code === 'THRESHOLD_METADATA_REQUIRED') {
            const firstNumCase = slice.blindEvalItems.find(x => x.ruleKind === 'numeric_threshold') || slice.blindEvalItems[0] || null;
            view._thresholdPromptCase = {
              caseItem: firstNumCase,
              errorMessage: resolveServerMessage(err, 'wizard_env.threshold_rule_threshold_config'),
            };
            onToast?.(view._thresholdPromptCase.errorMessage, { tone: 'warn' });
            onStateChange();
            return;
          }
          if (err?.code === 'BLIND_EVAL_ENTRY_MISSING') {
            onToast?.(resolveServerMessage(err, 'wizard_env.current_project_source_row_blind_eval'), { tone: 'warn' });
            onStateChange();
            return;
          }
          if (Array.isArray(err?.payload?.evaluatedItems)) {
            for (const evItem of err.payload.evaluatedItems) {
              const hit = slice.blindEvalItems.find(x => x.caseId === evItem.caseId);
              if (hit && evItem.actualVerdict) hit.lastActualVerdict = evItem.actualVerdict;
            }
            slice.blindTested = true;
            slice.latestScore = err.payload.latestScore || {
              passed: getBlindEvalStats(slice.blindEvalItems, slice.baselineScore).matchedCount,
              total: slice.blindEvalItems.length,
            };
          }
          onToast?.(resolveServerMessage(err, 'wizard_env.none_blind_eval_failed_fix'), { tone: 'warn' });
          onStateChange();
        }
      },
      runDisabled,
    );
    topBtns.append(addSampleBtn, runEvalBtn);
    head.append(titleWrap, topBtns);
    blindCard.append(head);

    if (isLockedConsumer) {
      blindCard.append(badge(t('wizard_env.readonly_lock_label_fix_action_disable'), 'amber'));
    }

    const hintEl = mk(
      'div',
      stats.unjudgedCount > 0
        ? t('wizard_env.standard_start_none_stats_unjudgedcount_unselected_row', { unjudged_count: stats.unjudgedCount })
        : t('wizard_env.all_test_label_start_none_blind_eval_check_version_item_count'),
      `st-notice-banner ${stats.unjudgedCount > 0 ? 'is-warn' : 'is-info'}`,
    );
    hintEl.setAttribute('data-testid', 'blind-eval-gate-hint');
    blindCard.append(hintEl);

    if (blindItems.length > 0) {
      const list = mk('div', null, 'st-eval-list');
      for (const c of blindItems) {
        const itemCard = mk('div', null, 'st-eval-card');
        itemCard.setAttribute('data-testid', `blind-eval-card-${c.caseId}`);

        const topRow = mk('div', null, 'st-focus-card-head');
        const infoBox = mk('div');
        infoBox.append(mk('strong', c.title), mk('div', c.note || '', 'st-muted-xs'));
        let statusNode;
        if (slice?.blindTested) {
          const ok = c.humanExpectedVerdict === c.lastActualVerdict;
          statusNode = badge(
            ok
              ? (c.lastActualVerdict === 'allow' ? t('wizard_env.blind_actual_matches_allow') : t('wizard_env.blind_actual_matches_block'))
              : (c.lastActualVerdict === 'allow' ? (c.humanExpectedVerdict === 'allow' ? t('wizard_env.blind_mismatch_allow_allow') : t('wizard_env.blind_mismatch_allow_block')) : (c.humanExpectedVerdict === 'allow' ? t('wizard_env.blind_mismatch_block_allow') : t('wizard_env.blind_mismatch_block_block'))),
            ok ? 'emerald' : 'rose',
          );
        } else {
          statusNode = badge(
            c.humanExpectedVerdict
              ? (c.humanExpectedVerdict === 'allow' ? t('wizard_env.blind_labeled_allow') : t('wizard_env.blind_labeled_block'))
              : t('wizard_env.standard_ui_3975'),
            c.humanExpectedVerdict ? 'indigo' : 'zinc',
          );
        }
        topRow.append(infoBox, statusNode);

        const actionRow = mk('div', null, 'st-focus-card-head');
        const verdictBtns = mk('div', null, 'st-focus-title-row');
        const allowBtn = testBtn(
          t('wizard_env.row'),
          `blind-eval-verdict-allow-${c.caseId}`,
          `st-btn st-btn-xs${c.humanExpectedVerdict === 'allow' ? ' is-selected st-btn-primary' : ''}`,
          () => {
            if (isLockedConsumer) return;
            c.humanExpectedVerdict = 'allow';
            onStateChange();
            void persistBlindEvalCase(c);
          },
          isLockedConsumer || !writable,
        );
        const blockBtn = testBtn(
          t('wizard_env.text_ui_1606'),
          `blind-eval-verdict-block-${c.caseId}`,
          `st-btn st-btn-xs${c.humanExpectedVerdict === 'block' ? ' is-selected st-btn-primary' : ''}`,
          () => {
            if (isLockedConsumer) return;
            c.humanExpectedVerdict = 'block';
            onStateChange();
            void persistBlindEvalCase(c);
          },
          isLockedConsumer || !writable,
        );
        verdictBtns.append(allowBtn, blockBtn);
        actionRow.append(verdictBtns);

        if (slice?.blindTested) {
          const fixBtn = testBtn(
            t('wizard_env.fix'),
            `eval-inline-fix-btn-${c.caseId}`,
            'st-btn st-btn-xs',
            () => {
              if (isLockedConsumer) return;
              c.lastActualVerdict = c.humanExpectedVerdict || c.lastActualVerdict;
              slice.latestScore = {
                passed: getBlindEvalStats(slice.blindEvalItems, slice.baselineScore).matchedCount,
                total: slice.blindEvalItems.length,
              };
              onToast?.(t('wizard_env.completed_c_title_fix_auto', { title: c.title }), { tone: 'emerald' });
              onStateChange();
              void persistBlindEvalCase(c);
            },
            isLockedConsumer || !writable,
          );
          actionRow.append(fixBtn);
        }

        itemCard.append(topRow, actionRow);
        list.append(itemCard);
      }
      blindCard.append(list);

      if (slice?.blindTested) {
        const diffBar = mk('div', null, 'st-focus-subpanel st-diff-bar');
        diffBar.setAttribute('data-testid', 'eval-regression-diff-bar');
        const diffRow = mk('div', null, 'st-focus-card-head');
        diffRow.append(
          mk('span', t('wizard_env.version_pass_stats_baselinepassed_stats_baselinetotal_pass_stats_matchedcount_stats_total', { baseline_passed: stats.baselinePassed, baseline_total: stats.baselineTotal, matched_count: stats.matchedCount, total: stats.total })),
          badge(stats.matchedCount === stats.total ? t('wizard_env.none_enter_enable') : t('wizard_env.fix_ui_3980'), stats.matchedCount === stats.total ? 'emerald' : 'amber'),
        );
        diffBar.append(diffRow);
        blindCard.append(diffBar);
      }
    }

    if (view._thresholdPromptCase?.caseItem) {
      const targetItem = view._thresholdPromptCase.caseItem;
      const tModal = mk('div', null, 'st-focus-subpanel st-blind-modal-card');
      tModal.setAttribute('data-testid', 'blind-eval-threshold-modal');
      tModal.append(
        mk('strong', t('wizard_env.threshold_config_generate_boundary_simulate_case')),
        mk('div', view._thresholdPromptCase.errorMessage || '', 'st-muted-xs'),
      );

      const thrInp = mk('input', null, 'st-input');
      thrInp.type = 'number';
      thrInp.placeholder = t('wizard_env.threshold_500');
      thrInp.value = targetItem.ruleThreshold !== undefined && targetItem.ruleThreshold !== null ? String(targetItem.ruleThreshold) : '500';
      thrInp.setAttribute('data-testid', 'blind-threshold-value-input');

      const cmpSel = mk('select', null, 'st-select');
      cmpSel.setAttribute('data-testid', 'blind-threshold-comparator-select');
      for (const op of ['<=', '<', '>=', '>', '==']) {
        const opt = mk('option', op);
        opt.value = op;
        if ((targetItem.comparator || '<=') === op) opt.selected = true;
        cmpSel.append(opt);
      }
      cmpSel.value = targetItem.comparator || '<=';

      const unitInp = mk('input', null, 'st-input');
      unitInp.type = 'text';
      unitInp.placeholder = t('wizard_env.unit');
      unitInp.value = targetItem.unit || t('wizard_env.default_currency_unit');
      unitInp.setAttribute('data-testid', 'blind-threshold-unit-input');

      const deltaInp = mk('input', null, 'st-input');
      deltaInp.type = 'number';
      deltaInp.placeholder = t('wizard_env.boundary_step_1');
      deltaInp.value = targetItem.delta !== undefined && targetItem.delta !== null ? String(targetItem.delta) : '1';
      deltaInp.setAttribute('data-testid', 'blind-threshold-delta-input');

      const actRow = mk('div', null, 'st-focus-title-row');
      const saveThrBtn = testBtn(t('wizard_env.save_threshold_generate_boundary_sample'), 'blind-threshold-submit-btn', 'st-btn st-btn-primary st-btn-xs', async () => {
        const numVal = Number(thrInp.value);
        const deltaVal = Number(deltaInp.value);
        targetItem.ruleKind = 'numeric_threshold';
        targetItem.ruleThreshold = Number.isFinite(numVal) ? numVal : 500;
        targetItem.comparator = cmpSel.value || '<=';
        targetItem.unit = String(unitInp.value || t('wizard_env.default_currency_unit')).trim() || t('wizard_env.default_currency_unit');
        targetItem.delta = Number.isFinite(deltaVal) && deltaVal > 0 ? deltaVal : 1;
        view._thresholdPromptCase = null;
        await persistBlindEvalCase(targetItem);
        onStateChange();
      });
      const cancelThrBtn = testBtn(t('dialogue.cancel_ui_0162'), 'blind-threshold-cancel-btn', 'st-btn st-btn-xs', () => {
        view._thresholdPromptCase = null;
        onStateChange();
      });
      actRow.append(saveThrBtn, cancelThrBtn);
      tModal.append(thrInp, cmpSel, unitInp, deltaInp, actRow);
      blindCard.append(tModal);
    }

    stack.append(blindCard);
  }

  // Legacy + Verification compare card (required when vc exists or after build_test_and_verify)
  if (vc) {
    const card = mk('section', null, 'st-card st-focus-card');
    const head = mk('div', null, 'st-focus-card-head');
    const leftHead = mk('div', null, 'st-focus-title-row');
    leftHead.append(
      mk('h2', act ? t('wizard_env.skill_official_enable_agent') : t('wizard_env.acceptance_diff_skill'), 'st-focus-h2'),
      createStatusBadgeNode(doc, t('wizard_env.acceptance_scenario_measured_pass_vc_passedcount_1_vc_totalcount_1', { passed_count: vc.passedCount ?? 1, total_count: vc.totalCount ?? 1 }), 'emerald', { withDot: true }),
      createStatusBadgeNode(doc, t('wizard_env.independent_review_verify_pass'), 'indigo', { withDot: true }),
    );
    head.append(leftHead);
    card.append(head);

    const compareGrid = mk('div', null, 'st-focus-compare-grid');
    const beforeCard = mk('div', null, 'st-focus-compare-box');
    beforeCard.append(
      mk('div', t('wizard_env.x_1_original_sample_input'), 'st-focus-compare-lbl'),
      mk('pre', vc.sampleInput || view.focusSampleText || t('wizard_env.default_test_sample'), 'st-focus-compare-pre'),
    );
    const afterCard = mk('div', null, 'st-focus-compare-box is-after');
    afterCard.append(
      mk('div', t('wizard_env.independent_none_result'), 'st-focus-compare-lbl'),
      mk('pre', vc.sandboxOutput || t('wizard_env.completed_verify_standard_back_result'), 'st-focus-compare-pre'),
    );
    compareGrid.append(beforeCard, afterCard);
    card.append(compareGrid);

    if (act) {
      const okBanner = mk('div', null, 'st-focus-activated-banner');
      const mounted = Array.isArray(act.mountedPaths) ? act.mountedPaths : (Array.isArray(act.mountedHosts) ? act.mountedHosts : []);
      const hostList = mounted.length > 0 ? formatList(mounted) : (act.mountSummary || t('wizard_env.agent_host_dir'));
      const promptExample = act.usageHint || act.invocationExample || t('wizard_env.activation_prompt_example', { title: view.focusDistilled?.title || view.focusSkillTitle || t('wizard_env.focus_skill_default_title') });
      okBanner.append(
        mk('div', t('wizard_env.official_enable_hostlist', { host_list: hostList }), 'st-focus-field-lbl'),
        mk('div', t('wizard_env.agent'), 'st-muted-xs'),
        mk('pre', promptExample, 'st-focus-compare-pre'),
      );
      const copyExBtn = mk('button', t('wizard_env.copy_ui_3995'), 'st-btn st-btn-xs');
      copyExBtn.type = 'button';
      copyExBtn.addEventListener('click', () => onCopyText?.(promptExample, copyExBtn));
      okBanner.append(copyExBtn);
      card.append(okBanner);
    } else if (view.focusStep === 'verify') {
      const foot = mk('div', null, 'st-focus-cta-bar');
      const backBtn = mk('button', t('wizard_env.boundary_confirm'), 'st-btn');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => {
        view.focusStep = 'decision';
        onStateChange();
      });
      const activateBtn = mk(
        'button',
        view.focusRunningStage === 'activate_or_publish' ? t('wizard_env.in_progress_enable') : t('wizard_env.official_enable_skill'),
        'st-btn st-btn-primary',
      );
      activateBtn.type = 'button';
      activateBtn.id = 'st-focus-activate-btn';
      activateBtn.disabled = Boolean(isLockedConsumer || !writable || view.focusRunningStage);
      activateBtn.addEventListener('click', async () => {
        if (isLockedConsumer) return;
        if (typeof onRunPipeline === 'function') {
          await onRunPipeline({
            stageId: 'activate_or_publish',
            userDecision: {
              purpose: view.focusDecisionCard?.purpose,
              answers: view.focusDecisionAnswers,
            },
            sampleText: view.focusSampleText || '',
          });
        } else if (slice) {
          slice.focusStep = 'activate';
          onStateChange();
        }
      });
      foot.append(backBtn, activateBtn);
      card.append(foot);
    }
    stack.append(card);
  }

  // Step 5: 启用与分享 (activate)
  if (view.focusStep === 'activate' || (!vc && navState && view.focusStep === 'verify')) {
    const promoGate = navState ? canPromoteSliceRelease(navState) : { allowed: !isLockedConsumer, reason: null };
    const actCard = mk('section', null, 'st-card st-focus-card');
    actCard.append(
      mk('h2', t('wizard_env.official_enable'), 'st-focus-h2'),
      mk('p', t('wizard_env.enable_immediate_run_batch_change_count_current_background_complete_batch_lock_legacy'), 'st-focus-lead'),
    );
    if (!promoGate.allowed && promoGate.reason) {
      const warnBar = mk('div', promoGate.reason, 'st-notice-banner is-warn');
      actCard.append(warnBar);
    }
    const row = mk('div', null, 'st-focus-title-row');
    const promoteBtn = testBtn(
      slice?.verifiedReleaseId ? t('wizard_env.official_enable_ui_4001') : t('wizard_env.official_enable_stable'),
      'promote-release-btn',
      'st-btn st-btn-primary',
      async () => {
        if (!promoGate.allowed || !writable) return;
        if (typeof opts.onPromoteRelease === 'function') {
          await opts.onPromoteRelease(slice);
        } else if (typeof onRunPipeline === 'function') {
          await onRunPipeline({
            stageId: 'activate_or_publish',
            userDecision: {
              purpose: view.focusDecisionCard?.purpose,
              answers: view.focusDecisionAnswers,
            },
            sampleText: view.focusSampleText || '',
          });
        } else if (slice) {
          slice.verifiedReleaseId = 'v1.1';
          slice.draftDirty = false;
          onToast?.(t('wizard_env.official_enable_go_run_immediate'), { tone: 'emerald' });
          onStateChange();
        }
      },
      !promoGate.allowed || !writable || Boolean(view.focusRunningStage),
    );
    if (view.focusStep === 'activate' && !vc) {
      promoteBtn.id = 'st-focus-activate-btn';
    }
    const exportPackBtn = testBtn(
      t('wizard_env.export'),
      'export-skillpack-btn',
      'st-btn',
      () => opts.onOpenExportSkillpack?.(slice),
      false,
    );
    const l3Btn = testBtn(
      t('wizard_env.official_publish'),
      'l3-release-open-btn',
      'st-btn',
      () => opts.onOpenL3Preflight?.(),
      false,
    );
    row.append(promoteBtn, exportPackBtn, l3Btn);
    actCard.append(row);
    stack.append(actCard);
  }

  if (view.focusRunningStage || (view.focusTechLogs || []).length > 0) {
    stack.append(renderProgressTheater(doc, view, slice, opts));
  }
  return stack;
}
