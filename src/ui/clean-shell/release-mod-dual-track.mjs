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
// 双轨演进与草稿门禁工作台：轨道切换、草稿演进、样本退回单导入与待修队列

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  formatEntityHoverTooltip,
  humanizeReleaseLabel,
} from '../../human-semantic-summary.mjs';

export function renderReleaseDualTrackCard({
  mk,
  badge,
  testBtn,
  state,
  relState,
  testsState,
  curRepoId,
  defaultSliceId,
  selectedTrack,
  hasActiveDraft,
  ptr,
  ptrSlices,
  writable,
  apiJson,
  apiPost,
  onToast,
  opts,
  remountReleaseIfActive,
  handleStartDraft,
  handlePromoteDraft,
}) {
  const dtCard = mk('section', null, 'st-card st-wb-panel-card');
  dtCard.setAttribute('data-testid', 'clean-dual-track-card');

  const dtHead = mk('div', null, 'st-focus-card-head');
  const dtLeft = mk('div', null, 'st-graph-controls');
  dtLeft.append(
    mk('strong', t('release.dual_track_draft_gate_workbench')),
    badge(hasActiveDraft ? t('release.isolated_evolve_draft') : t('release.online_running'), hasActiveDraft ? 'indigo' : 'emerald', { withDot: true }),
  );

  const switcher = mk('div', null, 'track-switcher');
  switcher.setAttribute('data-testid', 'clean-release-track-switcher');
  const relBtn = testBtn(
    t('release.online_release'),
    'clean-release-track-release-btn',
    `track-seg${selectedTrack === 'release' ? ' active' : ''}`,
    () => {
      relState.selectedTrackByRepo[curRepoId] = 'release';
      testsState.needsStatusRefresh = true;
      remountReleaseIfActive();
    },
  );
  const draftBtn = testBtn(
    t('release.isolated_edit_draft'),
    'clean-release-track-draft-btn',
    `track-seg draft${selectedTrack === 'draft' ? ' active' : ''}`,
    () => {
      relState.selectedTrackByRepo[curRepoId] = 'draft';
      testsState.needsStatusRefresh = true;
      remountReleaseIfActive();
    },
  );
  switcher.append(relBtn, draftBtn);
  dtHead.append(dtLeft, switcher);
  dtCard.append(dtHead);

  const evalSummary = relState.draftEvalByRepo[curRepoId];
  const baseRelId = ptrSlices[defaultSliceId]?.verifiedReleaseId || ptr?.releaseId || ptr?.verifiedReleaseId || null;
  const humanRelVer = baseRelId
    ? humanizeReleaseLabel(baseRelId).replace(/\s*正式版$/, '')
    : 'v1.0';
  const trackSummaryText = selectedTrack === 'draft'
    ? t('release.current_track_isolated_edit_draft_online_baseline_humanrelver', { human_rel_ver: humanRelVer })
    : t('release.current_track_online_release_humanrelver', { human_rel_ver: humanRelVer });
  const trackInfoEl = mk('div', trackSummaryText, 'st-muted-xs st-tabular');
  trackInfoEl.dataset.sliceId = defaultSliceId;
  if (baseRelId) trackInfoEl.dataset.releaseId = baseRelId;
  trackInfoEl.title = formatEntityHoverTooltip({
    title: trackSummaryText,
    id: baseRelId || defaultSliceId,
  });
  dtCard.append(trackInfoEl);

  if (relState.draftError) {
    dtCard.append(mk('div', relState.draftError, 'st-wb-inline-error'));
  }
  if (evalSummary) {
    dtCard.append(mk(
      'div',
      evalSummary.evalPassed
        ? t('release.server_draft_gate_verify_passed_promote_release')
        : t('release.draft_eval_fail_tip', { reason: (evalSummary.reasons || []).join('；') || resolveServerMessage(evalSummary, 'release.draft_eval_fail_default') }),
      evalSummary.evalPassed ? 'st-notice-banner is-info' : 'st-notice-banner is-warn',
    ));
  }

  const dtActions = mk('div', null, 'st-graph-controls');
  dtActions.append(
    testBtn(
      relState.draftBusy ? t('release.handle') : t('release.iteration_draft'),
      'clean-start-draft-btn',
      'st-btn st-btn-xs',
      () => { void handleStartDraft(); },
      relState.draftBusy || !writable,
    ),
    testBtn(
      t('release.discard_current_draft'),
      'clean-discard-draft-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
        relState.draftBusy = true;
        relState.draftError = null;
        remountReleaseIfActive();
        try {
          await apiPost('/api/studio/releases/discard-draft', {
            repo: curRepoId,
            sliceId: defaultSliceId,
          });
          delete relState.draftStartedSliceByRepo[curRepoId];
          delete relState.draftEvalByRepo[curRepoId];
          relState.selectedTrackByRepo[curRepoId] = 'release';
          testsState.needsStatusRefresh = true;
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
          relState.draftBusy = false;
          remountReleaseIfActive();
          onToast?.(t('release.discarded_isolated_draft_online_stable_track'), { tone: 'emerald' });
        } catch (err) {
          relState.draftError = resolveServerMessage(err, 'release.discard_draft_failed');
          onToast?.(relState.draftError, { tone: 'warn' });
        } finally {
          if (relState.draftBusy) {
            relState.draftBusy = false;
            remountReleaseIfActive();
          }
        }
      },
      relState.draftBusy || !writable,
    ),
    testBtn(
      t('release.run_draft_verify_gate'),
      'clean-evaluate-draft-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
        relState.draftBusy = true;
        relState.draftError = null;
        remountReleaseIfActive();
        try {
          const res = await apiPost('/api/studio/releases/evaluate-draft', {
            repo: curRepoId,
            sliceId: defaultSliceId,
          });
          relState.draftEvalByRepo[curRepoId] = res;
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
          relState.draftBusy = false;
          remountReleaseIfActive();
          onToast?.(res?.evalPassed ? t('release.draft_server_verify_passed') : t('release.draft_not_yet_server_verify_gate'), { tone: res?.evalPassed ? 'emerald' : 'warn' });
        } catch (err) {
          relState.draftError = resolveServerMessage(err, 'release.run_draft_verify_failed');
          onToast?.(relState.draftError, { tone: 'warn' });
        } finally {
          if (relState.draftBusy) {
            relState.draftBusy = false;
            remountReleaseIfActive();
          }
        }
      },
      relState.draftBusy || !writable,
    ),
    testBtn(
      t('release.promote_draft_release'),
      'clean-promote-draft-btn',
      'st-btn st-btn-emerald st-btn-xs',
      () => { void handlePromoteDraft(); },
      relState.draftBusy || !writable,
    ),
    testBtn(
      t('release.import_sample_return_order'),
      'clean-import-feedback-btn',
      'st-btn st-btn-xs',
      () => {
        relState.feedbackImportOpen = !relState.feedbackImportOpen;
        if (relState.feedbackImportOpen && !relState.feedbackReturnId) {
          relState.feedbackReturnId = `#RET-${new Date().toISOString().slice(0, 7).replace('-', '')}-01`;
        }
        remountReleaseIfActive();
      },
      !writable,
    ),
  );
  dtCard.append(dtActions);

  if (relState.feedbackImportOpen) {
    const fbForm = mk('div', null, 'st-wb-subcard st-req-form-card');
    fbForm.setAttribute('data-testid', 'clean-feedback-import-form');

    const retInp = mk('input', null, 'st-input');
    retInp.placeholder = t('release.return_order_id_ret_202607_01');
    retInp.value = relState.feedbackReturnId || '';
    retInp.setAttribute('data-testid', 'clean-feedback-returnid-input');
    retInp.addEventListener('input', () => { relState.feedbackReturnId = retInp.value; });

    const smpInp = mk('input', null, 'st-input');
    smpInp.placeholder = t('release.sample_ticket_id_08503');
    smpInp.value = relState.feedbackSampleId || '';
    smpInp.setAttribute('data-testid', 'clean-feedback-sampleid-input');
    smpInp.addEventListener('input', () => { relState.feedbackSampleId = smpInp.value; });

    const catInp = mk('input', null, 'st-input');
    catInp.placeholder = t('release.expected_fix_category_disposition');
    catInp.value = relState.feedbackTargetCat || '';
    catInp.setAttribute('data-testid', 'clean-feedback-targetcat-input');
    catInp.addEventListener('input', () => { relState.feedbackTargetCat = catInp.value; });

    const reasonInp = mk('input', null, 'st-input');
    reasonInp.placeholder = t('release.colleague_return_note_misjudge_reason');
    reasonInp.value = relState.feedbackReason || '';
    reasonInp.setAttribute('data-testid', 'clean-feedback-reason-input');
    reasonInp.addEventListener('input', () => { relState.feedbackReason = reasonInp.value; });

    const fbGrid = mk('div', null, 'grid-2');
    fbGrid.append(retInp, smpInp, catInp, reasonInp);
    fbForm.append(fbGrid);

    const fbActs = mk('div', null, 'st-graph-controls');
    fbActs.append(
      testBtn(
        relState.feedbackBusy ? t('release.import') : t('release.confirm_import_sample_return_order'),
        'clean-feedback-submit-btn',
        'st-btn st-btn-emerald st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || relState.feedbackBusy || !writable) return;
          relState.feedbackBusy = true;
          remountReleaseIfActive();
          try {
            await apiPost('/api/studio/return-samples', {
              action: 'submit',
              repo: curRepoId,
              sourceSliceId: defaultSliceId,
              returnId: String(retInp.value ?? relState.feedbackReturnId ?? '').trim() || undefined,
              sampleId: String(smpInp.value ?? relState.feedbackSampleId ?? '').trim() || undefined,
              targetCat: String(catInp.value ?? relState.feedbackTargetCat ?? '').trim(),
              summary: String(reasonInp.value ?? relState.feedbackReason ?? '').trim() || t('release.import_colleague_ret_return_pending_fix_sample'),
            });
            relState.feedbackImportOpen = false;
            if (relState.returnSamplesByRepo) delete relState.returnSamplesByRepo[curRepoId];
            await opts.onRefreshRelease?.();
            await opts.onRefreshEnvAndRail?.();
            onToast?.(t('release.imported_local_rework_order_right_rail_progress_synced_pending_fix'), { tone: 'amber' });
          } catch (err) {
            onToast?.(resolveServerMessage(err, 'release.import_local_rework_order_failed'), { tone: 'warn' });
          } finally {
            relState.feedbackBusy = false;
            remountReleaseIfActive();
          }
        },
        relState.feedbackBusy || !writable,
      ),
      testBtn(t('common.action.cancel'), 'clean-feedback-cancel-btn', 'st-btn st-btn-xs', () => {
        relState.feedbackImportOpen = false;
        remountReleaseIfActive();
      }),
    );
    fbForm.append(fbActs);
    dtCard.append(fbForm);
  }

  relState.returnSamplesByRepo = relState.returnSamplesByRepo || {};
  relState.returnSamplesLoadingByRepo = relState.returnSamplesLoadingByRepo || {};
  if (!Object.hasOwn(relState.returnSamplesByRepo, curRepoId) && !relState.returnSamplesLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
    relState.returnSamplesLoadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/return-samples?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        relState.returnSamplesByRepo[curRepoId] = Array.isArray(res?.returnSamples)
          ? res.returnSamples
          : (Array.isArray(res?.samples) ? res.samples : []);
      })
      .catch(() => {
        relState.returnSamplesByRepo[curRepoId] = [];
      })
      .finally(() => {
        relState.returnSamplesLoadingByRepo[curRepoId] = false;
        if (!state?.cleanTab || state.cleanTab === 'release') {
          remountReleaseIfActive();
        }
      });
  }
  const cachedReturnSamples = Array.isArray(relState.returnSamplesByRepo[curRepoId])
    ? relState.returnSamplesByRepo[curRepoId]
    : (Array.isArray(state?.returnSamples) ? state.returnSamples : []);
  const openReturnSamples = cachedReturnSamples.filter(s => s && !s.resolved && s.status !== 'resolved' && s.status !== 'cancelled');
  const isColleagueView = Boolean(
    state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (!isColleagueView) {
    const retQueueCard = mk('div', null, 'st-wb-subcard st-return-samples-queue');
    retQueueCard.setAttribute('data-testid', 'clean-return-samples-queue-card');
    const rqHead = mk('div', null, 'st-focus-card-head');
    rqHead.append(
      mk('strong', t('release.colleague_return_sample_pending_fix_queue_openreturnsamples_length', { length: openReturnSamples.length })),
      badge(openReturnSamples.length > 0 ? t('release.openreturnsamples_length_item_pending_fix', { length: openReturnSamples.length }) : t('release.queue_clear'), openReturnSamples.length > 0 ? 'amber' : 'emerald', { withDot: true }),
    );
    retQueueCard.append(rqHead);
    if (openReturnSamples.length === 0) {
      retQueueCard.append(mk('div', t('release.none_colleague_return_pending_fix_sample_feedback_import_sample_return_order'), 'st-muted-xs'));
    } else {
      const rqList = mk('div', null, 'st-focus-stack');
      for (const ret of openReturnSamples) {
        const retId = String(ret.returnId || ret.receiptId || ret.id || 'RET-01');
        const smpId = String(ret.sampleId || t('release.sample'));
        const row = mk('div', null, 'list-row st-return-sample-row');
        row.setAttribute('data-return-id', retId);
        const left = mk('div', null, 'st-focus-stack');
        const tLine = mk('div', null, 'st-graph-controls');
        tLine.append(
          badge(retId, 'amber'),
          mk('strong', t('release.return_sample_row_title', { sample: smpId, summary: ret.summary || ret.colleagueNote || t('release.return_sample_colleague_marked') }), 'st-primary-title'),
        );
        left.append(tLine);
        if (ret.targetCat || ret.oldCat) {
          left.append(mk('div', t('release.return_sample_judgement_transition', { old_cat: ret.oldCat || t('release.return_sample_old_cat_unknown'), target_cat: ret.targetCat || t('release.return_sample_target_cat_pending') }), 'st-muted-xs'));
        }
        const right = mk('div', null, 'st-graph-controls');
        const fixBtn = testBtn(t('release.return_sample_fix'), `return-sample-fix-btn-${retId}`, 'st-btn st-btn-xs', () => {
          opts.onOpenAnchorSession?.({
            anchor: { kind: 'return_sample', uid: `return_sample:${retId}`, code: retId, title: t('release.return_sample_retid', { ret_id: retId }) },
            dispatchTier: 'exec',
            role: 'revise',
            title: t('release.fix_return_sample_retid', { ret_id: retId }),
            prompt: t('release.return_sample_fix_prompt', { return_id: retId, sample_id: smpId, reason: ret.summary || ret.colleagueNote || t('release.return_sample_reason_misjudged'), target_cat: ret.targetCat || t('release.return_sample_target_cat_pending_verify') }),
            autoSend: true,
          });
        }, !writable);
        fixBtn.setAttribute('data-dispatch', 'exec');
        const copyRetBtn = testBtn(t('release.copy'), `return-sample-copy-btn-${retId}`, 'st-btn st-btn-xs', async () => {
          const copyText = [
            t('release.local_rework_order_retid', { ret_id: retId }),
            t('release.return_sample_copy_target', { target_cat: ret.targetCat || t('release.return_sample_target_cat_pending') }),
            t('release.linked_doc_smpid', { smp_id: smpId }),
            t('release.return_sample_copy_problem', { problem: ret.summary || ret.colleagueNote || t('release.return_sample_problem_pending_fix') }),
          ].join('\n');
          try {
            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(copyText);
            }
            onToast?.(t('release.copied_local_rework_order_content_paste_to_handoff'), { tone: 'emerald' });
          } catch {
            onToast?.(t('release.generated_handoff_text_manual_copy'), { tone: 'amber' });
          }
        });
        const resolveBtn = testBtn(t('release.mark_resolved'), `return-sample-resolve-btn-${retId}`, 'st-btn st-btn-xs', async () => {
          if (typeof apiPost !== 'function' || isColleagueView) return;
          try {
            await apiPost('/api/studio/return-samples', {
              action: 'resolve',
              repo: curRepoId,
              returnId: retId,
            });
            delete relState.returnSamplesByRepo[curRepoId];
            await opts.onRefreshRelease?.();
            await opts.onRefreshEnvAndRail?.();
            onToast?.(t('release.local_rework_order_retid_mark_resolved', { ret_id: retId }), { tone: 'emerald' });
            remountReleaseIfActive();
          } catch (err) {
            onToast?.(resolveServerMessage(err, 'release.update_rework_status_failed'), { tone: 'warn' });
          }
        }, isColleagueView);
        right.append(copyRetBtn, fixBtn, resolveBtn);
        row.append(left, right);
        rqList.append(row);
      }
      retQueueCard.append(rqList);
    }
    dtCard.append(retQueueCard);
  }

  return dtCard;
}
