// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 4 物理隔离盲测（mkdtemp 零先验体验/文档可用性走查）启动与 sft-runs.json 结构化归档折叠卡片。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';

export function renderIsolatedBlindwalkCard(doc, {
  state,
  tsState,
  curRepoId,
  writable,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  apiPost,
  onToast,
  onRefreshRepo,
  remountTestsIfActive,
}) {
  if (!writable || typeof apiPost !== 'function') return null;
  const { mk, badge, testBtn } = createDom(doc);
  const gateTip = t('tests.isolated_blindwalk.review_gate_blocked', {
    count: reviewGateCount || t('tests.isolated_blindwalk.review_pending'),
  });

  const fold = mk('details', null, 'st-card st-page-diagnostics-fold');
  fold.setAttribute('data-testid', 'tests-isolated-blindwalk-fold');
  fold.setAttribute('data-preserve-key', 'tests-isolated-blindwalk-fold');
  fold.append(mk('summary', t('tests.isolated_blindwalk_doc_walkthrough_mkdtemp')));

  const body = mk('div', null, 'st-page-diagnostics-body st-focus-stack');
  body.append(mk(
    'div',
    t('tests.repo_independent_dir_note_entry_isolated_source_design_start_readonly_review_session_done_walkthrough'),
    'st-muted-xs',
  ));

  const modeRow = mk('div', null, 'st-graph-controls');
  const modeSel = mk('select', null, 'st-select');
  modeSel.setAttribute('data-testid', 'isolated-blindwalk-mode-select');
  for (const [val, txt] of [
    ['blindwalk', t('tests.apply_blindwalk')],
    ['doc-usability', t('tests.doc_blindwalk_doc_usability')],
  ]) {
    const o = mk('option', txt);
    o.value = val;
    if ((tsState.isolatedMode || 'blindwalk') === val) o.selected = true;
    modeSel.append(o);
  }
  modeSel.addEventListener('change', () => {
    tsState.isolatedMode = modeSel.value;
  });

  const targetInp = mk('input', null, 'st-input');
  targetInp.type = 'text';
  targetInp.setAttribute('data-testid', 'isolated-blindwalk-target-input');
  targetInp.placeholder = t('tests.optional_local_url_http_127_0_1_4173');
  targetInp.value = tsState.isolatedTargetUrl || '';
  targetInp.addEventListener('input', () => {
    tsState.isolatedTargetUrl = targetInp.value;
  });

  const launchBtn = testBtn(t('tests.start_isolated_walkthrough_session'), 'tests-start-isolated-blindwalk-btn', 'st-btn st-btn-xs', async () => {
    try {
      const res = await apiPost('/api/studio/blindwalk/start-isolated', {
        repo: curRepoId,
        mode: modeSel.value || 'blindwalk',
        targetUrl: String(targetInp.value || '').trim() || null,
      });
      if (!res?.ok || !res.isolatedToken) {
        onToast?.(resolveServerMessage(res, 'tests.isolated_walkthrough_failed'), { tone: 'warn' });
        return;
      }
      tsState.lastIsolatedRun = res;
      const isDocUsability = res.mode === 'doc_usability' || res.mode === 'doc-usability';
      const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
      if (typeof targetWin?.dispatchEvent === 'function') {
        const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
        if (typeof EvCtor === 'function') {
          targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
            detail: {
              forceNew: true,
              dispatchTier: 'think',
              toolProfile: 'readonly',
              role: 'review',
              isolatedToken: res.isolatedToken,
              isolatedMode: res.mode,
              prompt: res.prompt,
              title: t('tests.isolated_blindwalk.title_with_mode', {
                mode: isDocUsability
                  ? t('tests.isolated_blindwalk.mode_doc_usability')
                  : t('tests.isolated_blindwalk.mode_zero_prior'),
              }),
              autoSend: false,
            },
          }));
        }
      }
      onToast?.(t('tests.isolated_blindwalk_hint_dialogue_confirm_send'), { tone: 'emerald' });
      remountTestsIfActive?.();
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'tests.start_isolated_blindwalk_failed'), { tone: 'warn' });
    }
  }, reviewGateBlocked);
  launchBtn.setAttribute('data-dispatch', 'think');
  if (reviewGateBlocked) launchBtn.title = gateTip;

  modeRow.append(modeSel, launchBtn);
  body.append(modeRow, targetInp);

  // 归档本次盲测结论到 artifacts/tests/sft-runs.json（强绑定服务端 isolatedToken + sessionId + runId，无默认 PASS 兜底）
  const recWrap = mk('div', null, 'st-wb-subcard st-focus-stack');
  recWrap.title = t('tests.hub.report_diagnostic_files_title');
  recWrap.append(mk('strong', t('tests.archive_walkthrough_conclusion_measured_ledger_sft_runs_json')));
  const recRow = mk('div', null, 'st-graph-controls');
  const verdictSel = mk('select', null, 'st-select');
  verdictSel.setAttribute('data-testid', 'isolated-blindwalk-verdict-select');
  for (const [v, l] of [
    ['', t('tests.isolated_blindwalk.select_verdict_required')],
    ['PASS', t('tests.passed_pass')],
    ['CONDITIONAL_PASS', t('tests.isolated_blindwalk.verdict_conditional_pass')],
    ['INCONCLUSIVE', t('tests.isolated_blindwalk.verdict_inconclusive')],
    ['FAIL', t('tests.blocked_items_fail')],
  ]) {
    const o = mk('option', l);
    o.value = v;
    verdictSel.append(o);
  }
  const openCountInp = mk('input', null, 'st-input');
  openCountInp.type = 'number';
  openCountInp.min = '0';
  openCountInp.value = '0';
  openCountInp.setAttribute('data-testid', 'isolated-blindwalk-open-count');
  openCountInp.placeholder = t('tests.blocked');

  const summaryInp = mk('input', null, 'st-input');
  summaryInp.type = 'text';
  summaryInp.setAttribute('data-testid', 'isolated-blindwalk-summary-input');
  summaryInp.placeholder = t('tests.record_isolated_walkthrough_conclusion');

  const hitlLabel = mk('label', null, 'st-wb-check-label st-touch-target-44 st-muted-xs');
  const hitlChk = mk('input', null, '');
  hitlChk.type = 'checkbox';
  hitlChk.checked = false;
  hitlChk.setAttribute('data-testid', 'isolated-blindwalk-hitl-checkbox');
  hitlLabel.append(hitlChk, ` ${t('tests.isolated_blindwalk.hitl_confirm_label')}`);

  const recordBtn = testBtn(t('tests.write_measured_ledger'), 'tests-record-isolated-blindwalk-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
    const activeToken = String(tsState.lastIsolatedRun?.isolatedToken || '').trim();
    const dlgBindings = state?._cleanShell?.dialogue?.isolatedRunBindingByToken || {};
    const binding = (activeToken && dlgBindings[activeToken]) || tsState.lastIsolatedBinding || null;
    const boundSessionId = String(binding?.sessionId || '').trim();
    const boundRunId = String(binding?.runId || '').trim();
    const chosenVerdict = String(verdictSel.value || '').trim();
    if (!activeToken || !boundSessionId || !boundRunId) {
      onToast?.(t('tests.isolated_blindwalk.require_active_run'), { tone: 'warn' });
      return;
    }
    if (!chosenVerdict) {
      onToast?.(t('tests.isolated_blindwalk.require_verdict'), { tone: 'warn' });
      return;
    }
    if (!hitlChk.checked) {
      onToast?.(t('tests.isolated_blindwalk.require_hitl_confirm'), { tone: 'warn' });
      return;
    }
    try {
      const res = await apiPost('/api/studio/blindwalk/record-run', {
        repo: curRepoId,
        isolatedToken: activeToken,
        sessionId: boundSessionId,
        runId: boundRunId,
        verdict: chosenVerdict,
        p0Count: Number.parseInt(openCountInp.value || '0', 10) || 0,
        summary: String(summaryInp.value || '').trim(),
        hitlConfirmed: true,
      });
      tsState.lastIsolatedArchive = res;
      hitlChk.checked = false;
      await onRefreshRepo?.();
      onToast?.(t('tests.isolated_blindwalk_conclusion_res_entry_verdict_verdictsel_value_archive_sft_runs_json', { verdict: res.entry?.verdict || chosenVerdict }), { tone: 'emerald' });
      remountTestsIfActive?.();
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'tests.archive_isolated_blindwalk_conclusion_failed'), { tone: 'warn' });
    }
  }, reviewGateBlocked);
  if (reviewGateBlocked) recordBtn.title = gateTip;
  recRow.append(verdictSel, openCountInp, recordBtn);
  recWrap.append(summaryInp, hitlLabel, recRow);
  if (tsState.lastIsolatedArchive?.entry) {
    recWrap.append(badge(t('tests.latest_archive_tsstate_lastisolatedarchive_entry_verdict_tsstate_lastisolatedarchive_entry_mode', { verdict: tsState.lastIsolatedArchive.entry.verdict, mode: tsState.lastIsolatedArchive.entry.mode }), tsState.lastIsolatedArchive.entry.verdict === 'PASS' ? 'emerald' : 'amber'));
  }
  body.append(recWrap);
  fold.append(body);
  return fold;
}
