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

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

export function formatWebUsabilityDecisionBadge(decision) {
  switch (decision) {
    case 'ALLOW':
      return { label: t('tests.release_gate_allow'), tone: 'emerald' };
    case 'PASS_WITH_WAIVER':
      return { label: t('tests.false_positive_waiver_release_gate_pass_with_waiver'), tone: 'indigo' };
    case 'SKIPPED_NOT_EVALUATED':
      return { label: t('tests.release_gate_skipped_not_evaluated'), tone: 'amber' };
    case 'ALLOW_ADVISORY':
      return { label: t('tests.advisory_mode_advisory'), tone: 'zinc' };
    case 'ALLOW_OFF':
      return { label: t('tests.gate_close_off'), tone: 'zinc' };
    case 'JOURNEY_MISSING':
      return { label: t('tests.path_journey_missing'), tone: 'amber' };
    case 'CONFIG_ERROR':
      return { label: t('tests.config_error_config_error'), tone: 'rose' };
    case 'NOT_RUN':
      return { label: t('tests.not_yet_run_blindwalk'), tone: 'amber' };
    case 'NOT_APPLICABLE_STAGE':
      return { label: t('tests.current_phase'), tone: 'zinc' };
    default:
      return { label: t('tests.blocked_decision_blocked', { decision: decision || 'BLOCKED' }), tone: 'rose' };
  }
}

function invalidateRepoWebUsabilityCache(wuState, curRepoId) {
  const prefix = `${curRepoId || 'default'}::`;
  for (const key of Object.keys(wuState?.statusByKey || {})) {
    if (key.startsWith(prefix)) {
      delete wuState.statusByKey[key];
    }
  }
}

export function ensureWebUsabilityStatusLoaded(state, curRepoId, stageId, apiJson, onLoaded, { force = false } = {}) {
  const cleanState = ensureCleanShellState(state);
  const wuState = cleanState.webUsability;
  const cacheKey = `${curRepoId || 'default'}::${stageId || 'default'}`;
  const cached = wuState.statusByKey[cacheKey] ?? null;
  if (!force && Object.hasOwn(wuState.statusByKey, cacheKey)) {
    return cached;
  }
  if (typeof apiJson !== 'function' || (!force && wuState.loadingByKey[cacheKey])) {
    return cached;
  }
  wuState.loadingByKey[cacheKey] = true;
  const qs = `repo=${encodeURIComponent(curRepoId || '')}${stageId ? `&stage=${encodeURIComponent(stageId)}` : ''}`;
  void apiJson(`/api/studio/web-usability/status?${qs}`)
    .then(res => {
      wuState.statusByKey[cacheKey] = res || { ok: true, enabled: false };
    })
    .catch(() => {
      wuState.statusByKey[cacheKey] = { ok: true, enabled: false };
    })
    .finally(() => {
      wuState.loadingByKey[cacheKey] = false;
      if (typeof onLoaded === 'function') onLoaded();
    });
  return cached;
}

/**
 * 只读 Web 体验盲测面板（条件显隐铁律：无 web-usability.json 即 status.enabled !== true 时返回 null，零 DOM 渲染）。
 */
export function renderWebUsabilityPanel(doc, {
  stageId = 'build_test_and_verify',
  curRepoId = 'default',
  writable = true,
  state,
  apiJson,
  apiPost,
  onToast,
  onRemount,
  onRefreshLifecycle,
} = {}) {
  const wuStatus = ensureWebUsabilityStatusLoaded(state, curRepoId, stageId, apiJson, onRemount);
  // 条件显隐铁律：无 web-usability.json 或未激活时完全不渲染卡片、按钮与门禁行
  if (!wuStatus || wuStatus.enabled !== true) {
    return null;
  }
  // 当无配置错误且项目配置了指定阶段，且当前阶段不在 stages[] 中时，仅在对应阶段渲染
  if (
    wuStatus.errorCode !== 'CONFIG_ERROR'
    && Array.isArray(wuStatus.stages)
    && wuStatus.stages.length > 0
    && stageId
    && !wuStatus.stages.includes(stageId)
  ) {
    return null;
  }

  const { mk, badge, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const wuState = cleanState.webUsability;
  const cacheKey = `${curRepoId || 'default'}::${stageId || 'default'}`;

  const refreshStatus = () => {
    invalidateRepoWebUsabilityCache(wuState, curRepoId);
    ensureWebUsabilityStatusLoaded(state, curRepoId, stageId, apiJson, onRemount, { force: true });
    onRemount?.();
  };

  const card = mk('section', null, 'st-card st-wb-panel-card st-web-usability-card');
  card.setAttribute('data-testid', 'web-usability-panel');
  card.setAttribute('data-stage-id', stageId);

  const head = mk('div', null, 'st-focus-card-head');
  const headLeft = mk('div', null, 'st-graph-controls');
  const decBadge = formatWebUsabilityDecisionBadge(wuStatus.stageDecision);
  const modeLabel = wuStatus.gateMode === 'required-p0'
    ? t('tests.required_p0')
    : (wuStatus.gateMode === 'off' ? t('tests.close_off') : t('tests.advisory_mode_advisory_ui_3396'));
  headLeft.append(
    mk('strong', t('tests.web_blindwalk_readonly')),
    badge(decBadge.label, decBadge.tone, { withDot: true }),
    badge(modeLabel, wuStatus.gateMode === 'required-p0' ? 'indigo' : 'zinc'),
  );
  const headRight = mk('div', null, 'st-graph-controls');
  headRight.append(testBtn(t('tests.refresh_status'), 'web-usability-refresh-btn', 'st-btn st-btn-xs', refreshStatus));
  head.append(headLeft, headRight);
  card.append(head);

  if (wuStatus.errorCode === 'CONFIG_ERROR' || wuStatus.configError) {
    const errBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    errBox.setAttribute('data-testid', 'web-usability-config-error');
    errBox.append(mk('strong', t('tests.web_usability_json_config_validate_failed_config_error')));
    errBox.append(mk('div', wuStatus.configError || formatList(wuStatus.reasons || []), 'st-muted-xs'));
    card.append(errBox);
    return card;
  }

  if (wuStatus.stageDecision === 'SKIPPED_NOT_EVALUATED' || wuStatus.displayBanner === t('tests.release_gate')) {
    const skipBanner = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    skipBanner.setAttribute('data-testid', 'web-usability-skipped-banner');
    skipBanner.append(
      mk('strong', t('tests.release_gate_skipped_not_evaluated_ui_3400')),
      mk('div', t('tests.current_phase_passed_env_blocked_skipped_register_release_gate_done_blindwalk_env'), 'st-muted-xs'),
    );
    card.append(skipBanner);
  }

  if (wuStatus.evidenceStale) {
    const staleBanner = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    staleBanner.setAttribute('data-testid', 'web-usability-stale-banner');
    staleBanner.append(
      mk('strong', t('tests.evidence')),
      mk('div', t('tests.source_claim_freeze_path_blindwalk_change_inputsdigest_advisory_rerun_run_blindwalk'), 'st-muted-xs'),
    );
    card.append(staleBanner);
  }

  // 首次运行前的数据外发合规勾选确认
  const ackRow = mk('label', null, 'st-wb-check-label st-web-usability-ack-row');
  const ackCb = mk('input');
  ackCb.type = 'checkbox';
  ackCb.checked = Boolean(wuState.ackByRepo[curRepoId]);
  ackCb.setAttribute('data-testid', 'web-usability-egress-ack');
  ackCb.addEventListener('change', () => {
    wuState.ackByRepo[curRepoId] = ackCb.checked;
    onRemount?.();
  });
  ackRow.append(
    ackCb,
    mk('span', wuStatus.dataEgressNotice || t('tests.frame_send_current_host_model_confirm_fixture_redact')),
  );
  card.append(ackRow);

  // V2.2 §3.1 prepareCommand 原样展示与 OS 沙箱风险声明（首次运行或 web-usability.json 摘要变更时须显式确认）
  wuState.prepareCmdAckDigestByRepo ??= {};
  const targetsWithPrepare = (wuStatus.targets || []).filter(prepTarget => prepTarget?.hasPrepareCommand && prepTarget?.prepareCommand);
  if (targetsWithPrepare.length > 0) {
    const prepBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    prepBox.setAttribute('data-testid', 'web-usability-prepare-command-box');
    prepBox.append(
      mk('strong', t('tests.project_command_confirm_project_script_os')),
      mk('div', wuStatus.prepareCommandSandboxNotice || t('tests.project_script_os_run_web_usability_json_summary_change_check_execute_command_confirm'), 'st-muted-xs'),
    );
    for (const prepTarget of targetsWithPrepare) {
      const pc = prepTarget.prepareCommand;
      prepBox.append(mk(
        'pre',
        `${pc.displayCommand}\n(cwd: ${pc.cwd || '.'}, timeoutMs: ${pc.timeoutMs})`,
        'st-code-block',
      ));
    }
    const alreadyServerAcked = !wuStatus.prepareCommandAckRequired;
    const localAcked = Boolean(wuStatus.configSha256 && wuState.prepareCmdAckDigestByRepo[curRepoId] === wuStatus.configSha256);
    if (alreadyServerAcked) {
      prepBox.append(mk('div', t('tests.current_config_summary_string_wustatus_configsha256_slice_0_12_command_confirmed_web_usability_json', { wu_status: String(wuStatus.configSha256 || '').slice(0, 12) }), 'st-muted-xs'));
    } else {
      const prepAckLbl = mk('label', null, 'st-wb-check-label');
      const prepAckCb = mk('input');
      prepAckCb.type = 'checkbox';
      prepAckCb.checked = localAcked;
      prepAckCb.setAttribute('data-testid', 'web-usability-prepare-cmd-ack');
      prepAckCb.addEventListener('change', () => {
        wuState.prepareCmdAckDigestByRepo[curRepoId] = prepAckCb.checked ? wuStatus.configSha256 : null;
        onRemount?.();
      });
      prepAckLbl.append(
        prepAckCb,
        mk('span', t('tests.check_execute_command_project_script_os_confirm_run')),
      );
      prepBox.append(prepAckLbl);
    }
    card.append(prepBox);
  }

  if (wuState.errorByRepo[curRepoId]) {
    card.append(mk('div', wuState.errorByRepo[curRepoId], 'st-wb-inline-error'));
  }

  for (const target of wuStatus.targets || []) {
    for (const scenario of target.scenarios || []) {
      for (const goal of scenario.goals || []) {
        const goalKey = `${curRepoId}::${target.id}::${scenario.id}::${goal.id}`;
        const goalBox = mk('div', null, 'st-wb-subcard st-web-usability-goal-box');
        goalBox.setAttribute('data-testid', `web-usability-goal-${target.id}-${goal.id}`);

        const gHead = mk('div', null, 'st-focus-card-head');
        const gHeadLeft = mk('div', null, 'st-graph-controls');
        const gDec = formatWebUsabilityDecisionBadge(goal.stageDecision);
        gHeadLeft.append(
          mk('strong', `${target.title || target.id} / ${scenario.title || scenario.id}`),
          badge(gDec.label, gDec.tone, { withDot: true }),
        );
        if (goal.evidenceStale) {
          gHeadLeft.append(badge(t('tests.evidence'), 'amber'));
        }
        const isRunning = Boolean(wuState.runningByKey[goalKey]);
        const runBtn = testBtn(
          isRunning ? t('tests.in_progress_run_l_c_blindwalk') : t('tests.run_blindwalk_l_c'),
          'web-usability-run-btn',
          'st-btn st-btn-xs st-btn-primary',
          async () => {
            if (!wuState.ackByRepo[curRepoId]) {
              const msg = t('tests.outbound_confirm_frame_send_current_host_model_confirm_fixture_redact');
              wuState.errorByRepo[curRepoId] = msg;
              onToast?.(msg, { tone: 'warn' });
              onRemount?.();
              return;
            }
            if (target.prepareCommandAckRequired && wuState.prepareCmdAckDigestByRepo?.[curRepoId] !== wuStatus.configSha256) {
              const msg = t('tests.claim_preparecommand_check_command_project_script_os_confirm');
              wuState.errorByRepo[curRepoId] = msg;
              onToast?.(msg, { tone: 'warn' });
              onRemount?.();
              return;
            }
            if (typeof apiPost !== 'function') return;
            wuState.runningByKey[goalKey] = true;
            wuState.errorByRepo[curRepoId] = null;
            onRemount?.();
            try {
              const runRes = await apiPost('/api/studio/web-usability/run', {
                repo: curRepoId,
                targetId: target.id,
                scenarioId: scenario.id,
                goalId: goal.id,
                stage: stageId,
                ackDataEgress: true,
                ...(target.hasPrepareCommand && wuState.prepareCmdAckDigestByRepo?.[curRepoId] === wuStatus.configSha256
                  ? { ackPrepareCommandDigest: wuStatus.configSha256 }
                  : {}),
              });
              invalidateRepoWebUsabilityCache(wuState, curRepoId);
              if (runRes?.status) {
                wuState.statusByKey[cacheKey] = runRes.status;
              }
              onToast?.(resolveServerMessage(runRes, 'tests.web_blindwalk_completed'), {
                tone: runRes?.blocked ? 'amber' : 'emerald',
              });
              await onRefreshLifecycle?.();
            } catch (err) {
              wuState.errorByRepo[curRepoId] = resolveServerMessage(err, 'tests.run_web_blindwalk_failed');
              onToast?.(wuState.errorByRepo[curRepoId], { tone: 'warn' });
            } finally {
              wuState.runningByKey[goalKey] = false;
              onRemount?.();
            }
          },
          !writable || isRunning || !goal.journeyPresent,
        );
        gHead.append(gHeadLeft, runBtn);
        goalBox.append(gHead);
        goalBox.append(mk('div', t('tests.task_goal_text', { text: goal.text }), 'st-muted-xs'));

        if (!goal.journeyPresent) {
          const missBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
          missBox.setAttribute('data-testid', 'web-usability-journey-missing');
          missBox.append(
            mk('strong', t('tests.path_journey_missing_ui_3416')),
            mk('div', goal.humanHint || t('tests.freeze_path_goal_journeypath_run_blindwalk_run_draft_journey_done_preview_confirm', { journey_path: goal.journeyPath }), 'st-muted-xs'),
          );
          goalBox.append(missBox);
          card.append(goalBox);
          continue;
        }

        if (goal.journeyDrifted) {
          const driftBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
          driftBox.setAttribute('data-testid', 'web-usability-journey-drift');
          driftBox.append(
            mk('strong', t('tests.page_drift_journey_drift')),
            mk('div', goal.driftMessage || t('tests.path_step_none_locate_rerun_freeze_path'), 'st-muted-xs'),
          );
          goalBox.append(driftBox);
        }

        const lr = goal.latestRun;
        if (lr) {
          const metaLine = [
            t('tests.run_lr_gateoutcome', { gate_outcome: lr.gateOutcome }),
            t('tests.isolated_mode_lr_isolationlevel_lr_fsisolation', { isolation_level: lr.isolationLevel, fs_isolation: lr.fsIsolation }),
            t('tests.lr_blindwalksummary_completedhops_0_lr_blindwalksummary_totalhops_0', { completed_hops: lr.blindwalkSummary?.completedHops ?? 0, total_hops: lr.blindwalkSummary?.totalHops ?? 0 }),
            t('tests.receipt_summary_string_lr_receiptsha256_slice_0_12', { lr: String(lr.receiptSha256 || '').slice(0, 12) }),
          ].join(' | ');
          goalBox.append(mk('div', metaLine, 'st-muted-xs st-tabular'));

          // 三栏大白话结论
          const threeCols = mk('div', null, 'st-wb-three-cols st-web-usability-three-cols');
          threeCols.setAttribute('data-testid', 'web-usability-three-columns');
          const colDefs = [
            ['P0', t('tests.action_p0'), 'rose'],
            ['P1', t('tests.p1'), 'amber'],
            ['P2', t('tests.ui_p2'), 'zinc'],
          ];
          for (const [sevKey, colTitle, colTone] of colDefs) {
            const colItems = lr.threeColumns?.[sevKey]?.items || [];
            const colEl = mk('div', null, 'st-wb-subcard st-web-usability-col');
            colEl.setAttribute('data-testid', `web-usability-col-${sevKey.toLowerCase()}`);
            const cHead = mk('div', null, 'st-focus-card-head');
            cHead.append(mk('strong', colTitle), badge(t('tests.web_usability.count_items', { count: colItems.length }), colItems.length > 0 ? colTone : 'zinc'));
            colEl.append(cHead);
            if (colItems.length === 0) {
              colEl.append(mk('div', t('tests.round'), 'st-muted-xs'));
            } else {
              for (const item of colItems) {
                const itemEl = mk('div', null, 'st-wb-story-item');
                itemEl.append(
                  mk('strong', t('tests.item_id_item_hop_item_symptom', { id: item.id, hop: item.hop, symptom: item.symptom })),
                  mk('div', t('tests.evidence_item_evidence', { evidence: item.evidence }), 'st-muted-xs'),
                );
                if (item.latestDisposition) {
                  const dLbl = item.latestDisposition.status === 'false-positive-waived'
                    ? t('tests.false_positive_waiver_false_positive_waived')
                    : t('tests.rerun_fixed_pending_rerun_blocked_rerun_receipt');
                  itemEl.append(
                    badge(dLbl, item.latestDisposition.status === 'false-positive-waived' ? 'indigo' : 'amber'),
                    mk('div', t('tests.web_usability.disposition_reason', {
                      reason: item.latestDisposition.reason,
                      approver: item.latestDisposition.approver,
                      author_self: item.latestDisposition.approverIsAuthor ? t('tests.web_usability.yes') : t('tests.web_usability.no'),
                    }), 'st-muted-xs'),
                  );
                }

                // P0 逐条处置表单
                if (sevKey === 'P0' && writable) {
                  const dKey = `${lr.runId}::${item.id}`;
                  wuState.disposeDraftByKey[dKey] ??= {
                    status: 'fixed-pending-rerun',
                    reason: '',
                    approver: '',
                    approverIsAuthor: false,
                    busy: false,
                  };
                  const draft = wuState.disposeDraftByKey[dKey];
                  const form = mk('div', null, 'st-web-usability-form');
                  form.setAttribute('data-testid', `web-usability-dispose-form-${item.id}`);

                  const stSel = mk('select', null, 'st-select');
                  for (const [val, txt] of [
                    ['fixed-pending-rerun', t('tests.change_rerun_fixed_pending_rerun_blocked')],
                    ['false-positive-waived', t('tests.confirm_false_positive_waiver_false_positive_waived')],
                  ]) {
                    const opt = mk('option', txt);
                    opt.value = val;
                    if (draft.status === val) opt.selected = true;
                    stSel.append(opt);
                  }
                  stSel.addEventListener('change', () => { draft.status = stSel.value; });

                  const reasonInp = mk('input', null, 'st-input');
                  reasonInp.type = 'text';
                  reasonInp.placeholder = t('tests.disposition_reason_required');
                  reasonInp.value = draft.reason;
                  reasonInp.addEventListener('input', () => { draft.reason = reasonInp.value; });

                  const approverInp = mk('input', null, 'st-input');
                  approverInp.type = 'text';
                  approverInp.placeholder = t('tests.approval_required');
                  approverInp.value = draft.approver;
                  approverInp.addEventListener('input', () => { draft.approver = approverInp.value; });

                  const authorLbl = mk('label', null, 'st-wb-check-label');
                  const authorCb = mk('input');
                  authorCb.type = 'checkbox';
                  authorCb.checked = Boolean(draft.approverIsAuthor);
                  authorCb.addEventListener('change', () => { draft.approverIsAuthor = authorCb.checked; });
                  authorLbl.append(authorCb, mk('span', t('tests.approval_author_approverisauthor')));

                  const submitDispBtn = testBtn(
                    draft.busy ? t('tests.submit') : t('tests.submit_p0_disposition_record'),
                    `web-usability-dispose-submit-${item.id}`,
                    'st-btn st-btn-xs',
                    async () => {
                      if (typeof apiPost !== 'function') return;
                      draft.busy = true;
                      onRemount?.();
                      try {
                        const res = await apiPost('/api/studio/web-usability/dispose', {
                          repo: curRepoId,
                          runId: lr.runId,
                          findingId: item.id,
                          status: draft.status,
                          reason: draft.reason,
                          approver: draft.approver,
                          approverIsAuthor: Boolean(draft.approverIsAuthor),
                          stage: stageId,
                        });
                        invalidateRepoWebUsabilityCache(wuState, curRepoId);
                        if (res?.status) wuState.statusByKey[cacheKey] = res.status;
                        onToast?.(t('tests.web_usability.disposition_recorded', { id: item.id, decision: res?.stageDecision || t('tests.web_usability.updated') }), { tone: 'emerald' });
                        await onRefreshLifecycle?.();
                      } catch (err) {
                        onToast?.(resolveServerMessage(err, 'tests.submit_p0_disposition_failed'), { tone: 'warn' });
                      } finally {
                        draft.busy = false;
                        onRemount?.();
                      }
                    },
                    Boolean(draft.busy),
                  );
                  form.append(stSel, reasonInp, approverInp, authorLbl, submitDispBtn);
                  itemEl.append(form);
                }
                colEl.append(itemEl);
              }
            }
            threeCols.append(colEl);
          }
          goalBox.append(threeCols);

          // 环境受阻跳过表单（仅 ENV_NOT_RUN / ENV_BLOCKED 时显示）
          if (goal.canSkipEnvironment && writable) {
            const sKey = `${lr.runId}::skip`;
            wuState.skipDraftByKey[sKey] ??= {
              reason: '',
              approver: '',
              approverIsAuthor: false,
              busy: false,
            };
            const sDraft = wuState.skipDraftByKey[sKey];
            const skipForm = mk('div', null, 'st-web-usability-form st-web-usability-skip-form');
            skipForm.setAttribute('data-testid', 'web-usability-skip-form');
            skipForm.append(
              mk('strong', t('tests.env_blocked_skipped_register_current_run_status_lr_gateoutcome', { gate_outcome: lr.gateOutcome })),
              mk('div', t('tests.env_blocked_env_not_run_env_blocked_register_skipped_release_gate'), 'st-muted-xs'),
            );
            const sReason = mk('input', null, 'st-input');
            sReason.type = 'text';
            sReason.placeholder = t('tests.env_blocked_skipped_reason_required');
            sReason.value = sDraft.reason;
            sReason.addEventListener('input', () => { sDraft.reason = sReason.value; });

            const sApprover = mk('input', null, 'st-input');
            sApprover.type = 'text';
            sApprover.placeholder = t('tests.approval_required');
            sApprover.value = sDraft.approver;
            sApprover.addEventListener('input', () => { sDraft.approver = sApprover.value; });

            const sAuthorLbl = mk('label', null, 'st-wb-check-label');
            const sAuthorCb = mk('input');
            sAuthorCb.type = 'checkbox';
            sAuthorCb.checked = Boolean(sDraft.approverIsAuthor);
            sAuthorCb.addEventListener('change', () => { sDraft.approverIsAuthor = sAuthorCb.checked; });
            sAuthorLbl.append(sAuthorCb, mk('span', t('tests.approval_author_approverisauthor')));

            const submitSkipBtn = testBtn(
              sDraft.busy ? t('tests.register') : t('tests.register_env_blocked_skipped_release_gate'),
              'web-usability-skip-submit-btn',
              'st-btn st-btn-xs',
              async () => {
                if (typeof apiPost !== 'function') return;
                sDraft.busy = true;
                onRemount?.();
                try {
                  const res = await apiPost('/api/studio/web-usability/skip', {
                    repo: curRepoId,
                    runId: lr.runId,
                    reason: sDraft.reason,
                    approver: sDraft.approver,
                    approverIsAuthor: Boolean(sDraft.approverIsAuthor),
                    stage: stageId,
                  });
                  invalidateRepoWebUsabilityCache(wuState, curRepoId);
                  if (res?.status) wuState.statusByKey[cacheKey] = res.status;
                  onToast?.(t('tests.register_env_blocked_skipped_release_gate_ui_3446'), { tone: 'amber' });
                  await onRefreshLifecycle?.();
                } catch (err) {
                  onToast?.(resolveServerMessage(err, 'tests.register_env_skipped_failed'), { tone: 'warn' });
                } finally {
                  sDraft.busy = false;
                  onRemount?.();
                }
              },
              Boolean(sDraft.busy),
            );
            skipForm.append(sReason, sApprover, sAuthorLbl, submitSkipBtn);
            goalBox.append(skipForm);
          }
        } else {
          goalBox.append(mk('div', goal.humanHint || t('tests.none_blindwalk_receipt_outbound_confirm_run_blindwalk'), 'st-muted-xs'));
        }

        card.append(goalBox);
      }
    }
  }

  return card;
}
