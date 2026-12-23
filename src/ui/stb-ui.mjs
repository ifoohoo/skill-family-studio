// @feature STU003
// @feature STU008
// @scenario S-013

import { t, formatList } from '../i18n.mjs';
import {
  formatEntityHoverTooltip,
  humanizeSessionDuty,
  summarizePathsByCapability,
} from '../human-semantic-summary.mjs';
import {
  createStatusBadgeNode,
  createStatusDotNode,
} from './tri-shell-state.mjs';

function domEl(doc, tag, text, cls) {
  const node = doc.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function formatBpPercent(bp) {
  if (typeof bp !== 'number' || !Number.isFinite(bp)) return t('orchestration.observability_null');
  return `${(bp / 100).toFixed(2)}% (${bp} Bp)`;
}

function shortHex(hex, len = 16) {
  if (typeof hex !== 'string' || !hex) return '—';
  return hex.length > len ? `${hex.slice(0, len)}…` : hex;
}

export function mountStbReconciliationPanel(host, {
  stbData,
  state,
  doc = document,
  writable = true,
  onSelectEntry,
  onRunLiveDemo,
}) {
  host.replaceChildren();
  const root = domEl(doc, 'section', null, 'st-stb-panel');

  if (!stbData || !Array.isArray(stbData.entries) || stbData.entries.length === 0) {
    const emptyCard = domEl(doc, 'div', null, 'st-card st-stb-empty');
    emptyCard.append(
      domEl(doc, 'h3', t('orchestration.not_yet_sessiontracebundle_session_traceability'), 'st-stb-title'),
      domEl(doc, 'p', t('orchestration.passed_controlled_none_agent_dialogue_trace_skill_failure_auditor_execute_fabrication_reconcile'), 'st-muted-xs'),
    );
    if (stbData?.driverAvailable && writable) {
      const btn = domEl(doc, 'button', t('orchestration.fabrication_intercept_human_confirm'), 'st-btn st-btn-primary');
      btn.type = 'button';
      btn.addEventListener('click', () => onRunLiveDemo?.('fabricated', btn));
      emptyCard.append(btn);
    }
    root.append(emptyCard);
    host.append(root);
    return;
  }

  const entries = stbData.entries;
  if (!state.rtSelectedStbId || !entries.some(e => e.id === state.rtSelectedStbId)) {
    const firstRed = entries.find(e => e.suspectedFabrication);
    state.rtSelectedStbId = (firstRed || entries[0]).id;
  }
  const active = entries.find(e => e.id === state.rtSelectedStbId) || entries[0];
  const kpi = stbData.kpi || {};
  const validSealCount = entries.filter(e => e.sealValid).length;

  // 1. 顶部全宽 KPI 与受控实跑动作栏
  const topCard = domEl(doc, 'div', null, 'st-card st-stb-kpi-card');
  const kpiHead = domEl(doc, 'div', null, 'st-stb-head-row');
  const titleWrap = domEl(doc, 'div', null, 'st-stb-title-wrap');
  titleWrap.append(
    domEl(doc, 'h3', t('orchestration.session_trace_anticounterfeit_verify_sessiontracebundle'), 'st-stb-title'),
    domEl(
      doc,
      'span',
      t('orchestration.execution_driver_fabrication_done_cells_skill_failure_auditor_reconcile_conclusion_studio'),
      'st-muted-xs',
    ),
  );

  const actionWrap = domEl(doc, 'div', null, 'st-graph-controls');
  if (stbData.driverAvailable) {
    const cleanBtn = domEl(doc, 'button', t('orchestration.passed_trace'), 'st-btn');
    cleanBtn.type = 'button';
    cleanBtn.disabled = !writable;
    cleanBtn.addEventListener('click', () => onRunLiveDemo?.('clean', cleanBtn));

    const fabBtn = domEl(doc, 'button', t('orchestration.fabrication_intercept'), 'st-btn st-btn-primary');
    fabBtn.type = 'button';
    fabBtn.disabled = !writable;
    fabBtn.addEventListener('click', () => onRunLiveDemo?.('fabricated', fabBtn));

    actionWrap.append(cleanBtn, fabBtn);
  }
  kpiHead.append(titleWrap, actionWrap);

  const kpiStrip = domEl(doc, 'div', null, 'st-stb-kpi-grid');
  for (const [label, val, tone] of [
    [t('orchestration.trace'), t('orchestration.stb.count_copies', { count: kpi.totalBundles ?? entries.length }), 'indigo'],
    [t('orchestration.fabrication_done'), t('orchestration.stb.count_copies', { count: kpi.redCardCount ?? 0 }), (kpi.redCardCount ?? 0) > 0 ? 'rose' : 'emerald'],
    [t('orchestration.x_40_context_round'), t('orchestration.stb.count_turns', { count: kpi.contextWarnCount ?? 0 }), (kpi.contextWarnCount ?? 0) > 0 ? 'amber' : 'emerald'],
    [t('orchestration.state_event_envelope'), t('orchestration.kpi_boundcount_0_copies_bound_validsealcount_copies_seal', { bound_count: kpi.boundCount ?? 0, valid_seal_count: validSealCount }), 'zinc'],
  ]) {
    const box = domEl(doc, 'div', null, `st-stb-kpi-item is-${tone}`);
    box.append(
      domEl(doc, 'div', label, 'st-muted-xs'),
      domEl(doc, 'div', val, 'st-stb-kpi-val'),
    );
    kpiStrip.append(box);
  }

  // 轨迹切换胶囊条
  const selectorRow = domEl(doc, 'div', null, 'st-stb-selector-row');
  selectorRow.append(domEl(doc, 'span', t('orchestration.select_trace'), 'st-muted-xs'));
  for (const item of entries) {
    const isCleanPass = Boolean(item.integrityValid && item.verdict === 'PASS' && !item.suspectedFabrication);
    const tag = item.suspectedFabrication
      ? t('orchestration.intercept_ui_4933')
      : (isCleanPass ? t('orchestration.reconcile_passed') : t('orchestration.restricted_verify'));
    const btn = domEl(
      doc,
      'button',
      null,
      `st-btn${item.id === active.id ? ' is-active' : ''}`,
    );
    btn.type = 'button';
    btn.dataset.bundleId = String(item.bundleId || item.id || '');
    btn.title = formatEntityHoverTooltip({
      title: t('orchestration.tag_trace_record', { tag: tag }),
      id: String(item.bundleId || item.id || ''),
    });
    btn.append(
      createStatusDotNode(doc, item.suspectedFabrication ? 'rose' : (isCleanPass ? 'emerald' : 'amber')),
      domEl(doc, 'span', t('orchestration.tag_trace_item_sessioncount_items_session', { tag: tag, session_count: item.sessionCount })),
    );
    btn.addEventListener('click', () => {
      state.rtSelectedStbId = item.id;
      onSelectEntry?.(item.id);
    });
    selectorRow.append(btn);
  }

  topCard.append(kpiHead, kpiStrip, selectorRow);
  root.append(topCard);

  // 2. 三态结论横幅（硬闸红牌 / 完整密封与对账通过 / 受限核验、发现风险或密封异常）
  const report = active.reconciliationReport;
  const pc = active.professionalConclusion;
  const providerTag = `${pc?.provider?.id || 'skill-failure-auditor'}@${pc?.provider?.version || 'unknown'}`;

  if (active.suspectedFabrication && report) {
    const redCard = domEl(doc, 'div', null, 'st-card st-stb-redcard');
    redCard.dataset.testid = 'stb-red-card';
    const rcHeader = domEl(doc, 'div', null, 'st-stb-redcard-head');
    rcHeader.append(
      createStatusBadgeNode(doc, t('orchestration.fabrication_done_suspected_fabrication'), 'rose', { withDot: true }),
      domEl(doc, 'span', t('orchestration.providertag', { provider_tag: providerTag }), 'st-badge st-badge-rose'),
      domEl(doc, 'span', t('orchestration.trace_seal_summary_sha256_shorthex_active_bundledigestsha256_20', { short_hex: shortHex(active.bundleDigestSha256, 20) }), 'st-badge st-badge-zinc'),
      domEl(doc, 'span', t('orchestration.conclusion_binding_revision_shorthex_pc_subject_revision_27', { short_hex: shortHex(pc?.subject?.revision || '', 27) }), 'st-badge st-badge-indigo'),
    );
    redCard.append(rcHeader);

    const summaryP = domEl(
      doc,
      'p',
      pc?.outcome?.summary || t('orchestration.model_done_claim_tool_exit_code_file_trigger_blocked'),
      'st-stb-redcard-summary',
    );
    redCard.append(summaryP);

    if (Array.isArray(report.redCardReasons) && report.redCardReasons.length > 0) {
      const reasonList = domEl(doc, 'ul', null, 'st-stb-reason-list');
      for (const reason of report.redCardReasons) {
        reasonList.append(domEl(doc, 'li', reason));
      }
      redCard.append(reasonList);
    }

    if (Array.isArray(report.findings) && report.findings.length > 0) {
      const fmRow = domEl(doc, 'div', null, 'st-stb-fm-row');
      for (const f of report.findings) {
        const pill = domEl(
          doc,
          'span',
          `${f.ruleId} [${f.severity}]：${f.summary || f.message || ''}`,
          f.severity === 'critical' || f.severity === 'high' ? 'st-badge st-badge-rose' : 'st-badge st-badge-amber',
        );
        fmRow.append(pill);
      }
      redCard.append(fmRow);
    }
    root.append(redCard);
  } else if (active.integrityValid && active.verdict === 'PASS') {
    const passCard = domEl(doc, 'div', null, 'st-card st-stb-passcard');
    passCard.dataset.testid = 'stb-pass-card';
    passCard.append(
      createStatusDotNode(doc, 'emerald'),
      domEl(doc, 'strong', t('orchestration.sfa_fabrication_reconcile_passed_pass_providertag', { provider_tag: providerTag })),
      domEl(
        doc,
        'span',
        t('orchestration.all_active_claimcount_items_claim_tool_exit_code_file_hash_seal_summary_sha256_shorthex_active', { claim_count: active.claimCount, short_hex: shortHex(active.bundleDigestSha256, 20) }),
      ),
    );
    root.append(passCard);
  } else {
    const warnCard = domEl(doc, 'div', null, 'st-card st-stb-warncard');
    warnCard.dataset.testid = 'stb-warn-card';
    const warnHeader = domEl(doc, 'div', null, 'st-stb-redcard-head');
    warnHeader.append(
      createStatusBadgeNode(doc, t('orchestration.restricted_verify_governance_seal_active_verdict', { verdict: active.verdict }), 'amber', { withDot: true }),
      domEl(doc, 'span', t('orchestration.providertag', { provider_tag: providerTag }), 'st-badge st-badge-amber'),
      domEl(
        doc,
        'span',
        active.sealValid ? t('orchestration.seal_sha256_shorthex_active_bundledigestsha256_16', { short_hex: shortHex(active.bundleDigestSha256, 16) }) : t('orchestration.seal_validate_failed'),
        active.sealValid ? 'st-badge st-badge-zinc' : 'st-badge st-badge-rose',
      ),
    );
    warnCard.append(
      warnHeader,
      domEl(
        doc,
        'p',
        pc?.outcome?.summary || t('orchestration.trace_observability_field_fabrication_governance_not_yet_done_reconcile_binding_release_gate'),
        'st-muted-xs',
      ),
    );
    if (Array.isArray(report?.limitations) && report.limitations.length > 0) {
      const limList = domEl(doc, 'ul', null, 'st-stb-reason-list');
      for (const lim of report.limitations) {
        limList.append(domEl(doc, 'li', lim));
      }
      warnCard.append(limList);
    }
    if (Array.isArray(report?.findings) && report.findings.length > 0) {
      const fmRow = domEl(doc, 'div', null, 'st-stb-fm-row');
      for (const f of report.findings) {
        fmRow.append(
          domEl(doc, 'span', `${f.ruleId} [${f.severity}]：${f.summary || ''}`, 'st-badge st-badge-amber'),
        );
      }
      warnCard.append(fmRow);
    }
    root.append(warnCard);
  }

  // 3. 双栏全宽明细：左栏「多会话层级与 40% 上下文水位时间线」+ 右栏「声明对账表与客观工具/写集证据」
  const detailGrid = domEl(doc, 'div', null, 'st-stb-detail-grid');

  // 左栏：多会话树与逐轮上下文占用率进度条
  const sessionCol = domEl(doc, 'div', null, 'st-card st-stb-col');
  sessionCol.append(
    domEl(doc, 'h4', t('orchestration.session_topology_round_context_watermark_active_sessioncount_session_40_00', { session_count: active.sessionCount }), 'st-stb-subtitle'),
  );
  for (const sess of active.bundle?.sessions || []) {
    const sessBox = domEl(doc, 'div', null, 'st-stb-session-box');
    sessBox.dataset.sessionId = String(sess.sessionId || '');
    const sessHumanTitle = humanizeSessionDuty(sess.duty || sess.role || '', sess.sessionId || '', {
      isParent: !sess.parentSessionId,
    });
    sessBox.title = formatEntityHoverTooltip({
      title: sessHumanTitle,
      id: String(sess.sessionId || ''),
      extra: sess.role ? t('orchestration.role_sess_role', { role: sess.role }) : '',
    });
    const sessHead = domEl(doc, 'div', null, 'st-stb-session-head');
    sessHead.append(
      domEl(doc, 'strong', sessHumanTitle),
      domEl(doc, 'span', sess.parentSessionId ? t('orchestration.agent') : t('orchestration.lead_session_ui_4952'), 'st-badge st-badge-indigo'),
      domEl(doc, 'span', t('orchestration.stb.host_label', { host: sess.host?.id || t('orchestration.stb.host_local') }), 'st-badge st-badge-zinc'),
      domEl(doc, 'span', t('orchestration.stb.observability_label', { level: sess.observability?.tier || t('orchestration.stb.observability_standard') }), 'st-badge st-badge-emerald'),
    );
    if (sess.duty && sess.duty !== sessHumanTitle) {
      sessBox.append(sessHead, domEl(doc, 'div', sess.duty, 'st-muted-xs'));
    } else {
      sessBox.append(sessHead);
    }

    const warnBp = sess.appliedContextPolicy?.warnRatioBp ?? 4000;
    for (const turn of sess.turns || []) {
      const ratioBp = turn.windowRatioBp;
      const isOverWarn = typeof ratioBp === 'number' && ratioBp >= warnBp;
      const turnRow = domEl(doc, 'div', null, `st-stb-turn-row${isOverWarn ? ' is-warn' : ''}`);
      const turnTop = domEl(doc, 'div', null, 'st-stb-turn-top');
      turnTop.append(
        domEl(doc, 'span', t('orchestration.turn_turnindex_round_turn_occupancytokens_null_sess_model_contextwindowtokens', { turn_index: turn.turnIndex, occupancy_tokens: turn.occupancyTokens ?? 'null', context_window_tokens: sess.model?.contextWindowTokens ?? '—' })),
        domEl(
          doc,
          'span',
          isOverWarn ? t('orchestration.x_40_threshold_formatbppercent_ratiobp', { format_bp_percent: formatBpPercent(ratioBp) }) : t('orchestration.watermark_formatbppercent_ratiobp', { format_bp_percent: formatBpPercent(ratioBp) }),
          isOverWarn ? 'st-badge st-badge-amber' : 'st-badge st-badge-emerald',
        ),
      );
      const barTrack = domEl(doc, 'div', null, 'st-stb-bar-track');
      const barFill = domEl(doc, 'div', null, `st-stb-bar-fill${isOverWarn ? ' is-warn' : ''}`);
      const pct = typeof ratioBp === 'number' ? Math.min(100, Math.max(1, ratioBp / 100)) : 0;
      barFill.style.width = `${pct}%`;
      const warnMarker = domEl(doc, 'div', null, 'st-stb-bar-marker');
      warnMarker.style.left = `${Math.min(100, warnBp / 100)}%`;
      barTrack.append(barFill, warnMarker);
      turnRow.append(turnTop, barTrack);
      sessBox.append(turnRow);
    }

    const writes = sess.writeScope?.observedWrites || [];
    if (writes.length > 0) {
      const writeSummary = summarizePathsByCapability(writes.map(w => w.path), { verb: t('orchestration.change_ui_4958') })
        || t('orchestration.change_writes_length_places_file', { length: writes.length });
      const writeFold = domEl(doc, 'details', null, 'st-inline-files-fold');
      writeFold.append(
        domEl(doc, 'summary', writeSummary),
        domEl(doc, 'div', formatList(writes.map(w => (w.op
          ? t('orchestration.stb.write_line', { op: w.op, path: w.path })
          : t('orchestration.stb.write_line_update', { path: w.path })))), 'st-muted-xs'),
      );
      sessBox.append(writeFold);
    }
    sessionCol.append(sessBox);
  }

  // 右栏：关键声明逐项对账表 + 工具调用退出码实录
  const claimCol = domEl(doc, 'div', null, 'st-card st-stb-col');
  claimCol.append(domEl(doc, 'h4', t('orchestration.model_done_claim_run_evidence_items_reconcile'), 'st-stb-subtitle'));

  const reconciliations = report?.claimReconciliations || [];
  if (reconciliations.length > 0) {
    const tbl = domEl(doc, 'table', null, 'st-stb-table');
    const thead = domEl(doc, 'thead');
    const hr = domEl(doc, 'tr');
    for (const h of [t('orchestration.claim_id_session'), t('orchestration.claim'), t('orchestration.reconcile_status'), t('orchestration.verify_trigger_rule')]) {
      hr.append(domEl(doc, 'th', h));
    }
    thead.append(hr);
    const tbody = domEl(doc, 'tbody');
    for (const rec of reconciliations) {
      const tr = domEl(doc, 'tr');
      tr.append(
        domEl(doc, 'td', `${rec.claimId} (${rec.sessionId})`),
        domEl(doc, 'td', rec.claimType),
      );
      const statusTd = domEl(doc, 'td');
      const isOk = rec.status === 'verified';
      const isUnverifiable = rec.status === 'unverifiable';
      statusTd.append(
        createStatusBadgeNode(
          doc,
          isOk ? t('orchestration.text_ui_4966') : (isUnverifiable ? t('orchestration.evidence') : rec.status),
          isOk ? 'emerald' : (isUnverifiable ? 'amber' : 'rose'),
          { withDot: true },
        ),
      );
      tr.append(statusTd);
      const rulesTxt = Array.isArray(rec.triggeredRules) && rec.triggeredRules.length > 0
        ? ` [${rec.triggeredRules.join(', ')}] `
        : ' ';
      tr.append(domEl(doc, 'td', `${rec.reason}${rulesTxt}`));
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    claimCol.append(tbl);
  } else {
    claimCol.append(domEl(doc, 'p', t('orchestration.trace_none_done_claim'), 'st-muted-xs'));
  }

  claimCol.append(domEl(doc, 'h4', t('orchestration.tool_exit_code'), 'st-stb-subtitle'));
  const toolCalls = active.bundle?.toolCalls || [];
  if (toolCalls.length === 0) {
    claimCol.append(domEl(doc, 'p', t('orchestration.trace_none_tool_record'), 'st-muted-xs'));
  } else {
    const tcTbl = domEl(doc, 'table', null, 'st-stb-table');
    const tcHead = domEl(doc, 'thead');
    const tcHr = domEl(doc, 'tr');
    for (const h of [t('orchestration.id'), t('orchestration.tool'), t('orchestration.redact_command'), t('orchestration.exit_code_status')]) {
      tcHr.append(domEl(doc, 'th', h));
    }
    tcHead.append(tcHr);
    const tcBody = domEl(doc, 'tbody');
    for (const tc of toolCalls) {
      const tr = domEl(doc, 'tr');
      tr.append(
        domEl(doc, 'td', tc.callId),
        domEl(doc, 'td', `${tc.toolName} (${tc.category})`),
        domEl(doc, 'td', tc.sanitizedCommandOrTarget || '—'),
      );
      const exitTd = domEl(doc, 'td');
      const exitOk = tc.status === 'succeeded' && tc.exitCode === 0;
      const exitAbsent = tc.status === 'succeeded' && tc.exitCode === null;
      exitTd.append(
        domEl(
          doc,
          'span',
          `exit=${tc.exitCode ?? 'absent'} (${tc.status})`,
          exitOk ? 'st-badge st-badge-emerald' : (exitAbsent ? 'st-badge st-badge-amber' : 'st-badge st-badge-rose'),
        ),
      );
      tr.append(exitTd);
      tcBody.append(tr);
    }
    tcTbl.append(tcHead, tcBody);
    claimCol.append(tcTbl);
  }

  detailGrid.append(sessionCol, claimCol);
  root.append(detailGrid);
  host.append(root);
}

export function mountSampleTrialPanel(host, {
  trialsData,
  state,
  doc = document,
  writable = true,
  onRunTrial,
  onOpenStbTrace,
} = {}) {
  host.replaceChildren();
  const root = domEl(doc, 'section', null, 'st-stb-panel');
  root.dataset.testid = 'studio-sample-trial-panel';

  const presets = Array.isArray(trialsData?.presets) ? trialsData.presets : [];
  const repoSkills = Array.isArray(trialsData?.repoSkills) ? trialsData.repoSkills : [];
  const recentTrials = Array.isArray(trialsData?.recentTrials) ? trialsData.recentTrials : [];

  if (!state.rtTrialPresetId || !presets.some(p => p.id === state.rtTrialPresetId)) {
    state.rtTrialPresetId = presets[0]?.id || 'domain-triage-and-validate';
  }
  const activePreset = presets.find(p => p.id === state.rtTrialPresetId) || presets[0] || null;
  if (state.rtTrialPrompt === undefined || state.rtTrialPrompt === null) {
    state.rtTrialPrompt = activePreset?.defaultPrompt || '';
  }
  if (!state.rtSelectedTrialId && recentTrials.length > 0) {
    state.rtSelectedTrialId = recentTrials[0].trialId;
  }
  const activeTrial = recentTrials.find(trialItem => trialItem.trialId === state.rtSelectedTrialId) || recentTrials[0] || null;

  const topBanner = domEl(doc, 'div', null, 'st-card st-stb-kpi-card');
  const headRow = domEl(doc, 'div', null, 'st-stb-head-row');
  const titleWrap = domEl(doc, 'div', null, 'st-stb-title-wrap');
  titleWrap.append(
    domEl(doc, 'h3', t('orchestration.controlled_isolated_minimal_sample_trial'), 'st-stb-title'),
    domEl(
      doc,
      'span',
      t('orchestration.dir_execute_sample_input_auto_hash_linkage_fabrication_reconcile'),
      'st-muted-xs',
    ),
  );
  const statusBadges = domEl(doc, 'div', null, 'st-graph-controls');
  statusBadges.append(
    createStatusBadgeNode(
      doc,
      trialsData?.driverAvailable ? t('orchestration.execute_ready') : t('orchestration.execute'),
      trialsData?.driverAvailable ? 'emerald' : 'amber',
      { withDot: true },
    ),
    createStatusBadgeNode(
      doc,
      trialsData?.sfaAvailable ? t('orchestration.fabrication_reconcile_connect') : t('orchestration.independent_env_trace_seal'),
      trialsData?.sfaAvailable ? 'indigo' : 'zinc',
      { withDot: true },
    ),
  );
  headRow.append(titleWrap, statusBadges);
  topBanner.append(headRow);
  root.append(topBanner);

  const mainGrid = domEl(doc, 'div', null, 'st-stb-detail-grid');
  const configCol = domEl(doc, 'div', null, 'st-card st-stb-col');
  const resultCol = domEl(doc, 'div', null, 'st-card st-stb-col');

  configCol.append(domEl(doc, 'h4', t('orchestration.select_trial_preset_skill'), 'st-stb-subtitle'));
  const presetStack = domEl(doc, 'div', null, 'st-wizard-tpl-list');
  for (const p of presets) {
    const isSel = p.id === state.rtTrialPresetId;
    const card = domEl(doc, 'button', null, `st-wizard-tpl-card${isSel ? ' is-selected' : ''}`);
    card.type = 'button';
    card.dataset.trialPreset = p.id;
    const cTop = domEl(doc, 'div', null, 'st-repo-opt-head');
    cTop.append(
      domEl(doc, 'strong', p.title),
      domEl(doc, 'span', p.badge, p.mode === 'fabricated_guard' ? 'st-badge st-badge-rose' : 'st-badge st-badge-emerald'),
    );
    card.append(cTop, domEl(doc, 'div', p.summary, 'st-muted-xs'));
    card.addEventListener('click', () => {
      state.rtTrialPresetId = p.id;
      state.rtTrialPrompt = p.defaultPrompt;
      mountSampleTrialPanel(host, { trialsData, state, doc, writable, onRunTrial, onOpenStbTrace });
    });
    presetStack.append(card);
  }
  configCol.append(presetStack);

  const subjField = domEl(doc, 'label', null, 'st-field');
  subjField.append(domEl(doc, 'span', t('orchestration.binding_trial_skill_optional_repo_skill'), 'st-field-label'));
  const subjSel = domEl(doc, 'select', null, 'st-input');
  subjSel.dataset.testid = 'trial-subject-select';
  const defOpt = domEl(doc, 'option', t('orchestration.default_sample_auto_isolated_execute'));
  defOpt.value = '';
  subjSel.append(defOpt);
  for (const sk of repoSkills) {
    const opt = domEl(doc, 'option', t('orchestration.sk_skillname_sk_reponame', { skill_name: sk.skillName, repo_name: sk.repoName }));
    opt.value = sk.id;
    if (state.rtTrialSubjectId === sk.id) opt.selected = true;
    subjSel.append(opt);
  }
  subjSel.addEventListener('change', () => {
    state.rtTrialSubjectId = subjSel.value;
  });
  subjField.append(subjSel);

  const promptField = domEl(doc, 'label', null, 'st-field');
  promptField.append(domEl(doc, 'span', t('orchestration.minimal_sample_task_input_isolated'), 'st-field-label'));
  const promptArea = domEl(doc, 'textarea', null, 'st-textarea');
  promptArea.rows = 3;
  promptArea.value = state.rtTrialPrompt || '';
  promptArea.disabled = !writable;
  promptArea.dataset.testid = 'trial-prompt-input';
  promptArea.addEventListener('input', () => {
    state.rtTrialPrompt = promptArea.value;
  });
  promptField.append(promptArea);

  const hitlLabel = domEl(doc, 'label', null, 'st-wizard-check-row');
  const hitlCb = domEl(doc, 'input');
  hitlCb.type = 'checkbox';
  hitlCb.checked = Boolean(state.rtTrialHitlChecked);
  hitlCb.disabled = !writable || !trialsData?.driverAvailable;
  hitlCb.dataset.testid = 'trial-hitl-checkbox';
  const runBtn = domEl(doc, 'button', t('orchestration.isolated_start_minimal_sample_trial'), 'st-btn st-btn-primary');
  runBtn.type = 'button';
  runBtn.disabled = !writable || !trialsData?.driverAvailable || !state.rtTrialHitlChecked;
  runBtn.dataset.testid = 'trial-run-btn';

  hitlCb.addEventListener('change', () => {
    state.rtTrialHitlChecked = hitlCb.checked;
    runBtn.disabled = !writable || !trialsData?.driverAvailable || !state.rtTrialHitlChecked;
  });
  hitlLabel.append(
    hitlCb,
    domEl(doc, 'span', t('orchestration.human_confirm_local_none_dir_start_controlled_session_record_trace')),
  );

  runBtn.addEventListener('click', () => {
    onRunTrial?.({
      presetId: state.rtTrialPresetId,
      subjectId: state.rtTrialSubjectId || '',
      promptText: state.rtTrialPrompt || '',
    }, runBtn);
  });

  const btnRow = domEl(doc, 'div', null, 'st-graph-controls');
  btnRow.append(runBtn);
  configCol.append(subjField, promptField, hitlLabel, btnRow);

  resultCol.append(domEl(doc, 'h4', t('orchestration.trial_evidence_seal_total_recenttrials_length_items_record', { length: recentTrials.length }), 'st-stb-subtitle'));
  if (!activeTrial) {
    resultCol.append(
      domEl(
        doc,
        'p',
        t('orchestration.current_workspace_none_minimal_sample_trial_record_left_isolated_start_minimal_sample_trial_file_exit_code'),
        'st-muted-xs',
      ),
    );
  } else {
    if (recentTrials.length > 1) {
      const histRow = domEl(doc, 'div', null, 'st-stb-selector-row');
      for (const item of recentTrials.slice(0, 6)) {
        const tag = item.suspectedFabrication ? t('orchestration.text_ui_4989') : (item.verdict === 'PASS' ? t('orchestration.passed') : t('orchestration.text_ui_4990'));
        const b = domEl(
          doc,
          'button',
          null,
          `st-btn st-btn-xs${item.trialId === activeTrial.trialId ? ' is-active' : ''}`,
        );
        b.type = 'button';
        b.append(
          createStatusDotNode(doc, item.suspectedFabrication ? 'rose' : (item.verdict === 'PASS' ? 'emerald' : 'amber')),
          domEl(doc, 'span', `${tag} | ${item.presetId}`),
        );
        b.addEventListener('click', () => {
          state.rtSelectedTrialId = item.trialId;
          mountSampleTrialPanel(host, { trialsData, state, doc, writable, onRunTrial, onOpenStbTrace });
        });
        histRow.append(b);
      }
      resultCol.append(histRow);
    }

    const verdictCard = domEl(
      doc,
      'div',
      null,
      activeTrial.suspectedFabrication
        ? 'st-card st-stb-redcard'
        : (activeTrial.verdict === 'PASS' ? 'st-card st-stb-passcard' : 'st-card st-stb-warncard'),
    );
    verdictCard.dataset.testid = 'trial-verdict-banner';
    const vTop = domEl(doc, 'div', null, 'st-stb-redcard-head');
    vTop.append(
      createStatusBadgeNode(
        doc,
        activeTrial.suspectedFabrication
          ? t('orchestration.fabrication_done_suspected_fabrication_ui_4991')
          : (activeTrial.verdict === 'PASS' ? t('orchestration.trial_reconcile_passed_pass') : t('orchestration.seal_done_status_activetrial_verdict', { verdict: activeTrial.verdict })),
        activeTrial.suspectedFabrication ? 'rose' : (activeTrial.verdict === 'PASS' ? 'emerald' : 'amber'),
        { withDot: true },
      ),
      domEl(doc, 'span', t('orchestration.activetrial_subjectid', { subject_id: activeTrial.subjectId }), 'st-badge st-badge-indigo'),
      domEl(doc, 'span', t('orchestration.watermark_formatbppercent_activetrial_maxwindowratiobp', { format_bp_percent: formatBpPercent(activeTrial.maxWindowRatioBp) }), 'st-badge st-badge-zinc'),
    );
    verdictCard.append(
      vTop,
      domEl(
        doc,
        'div',
        t('orchestration.trace_summary_sha256_shorthex_activetrial_bundledigestsha256_20_status_shorthex_activetrial_staterecorddigest_16', { short_hex: shortHex(activeTrial.bundleDigestSha256, 20), short_hex_2: shortHex(activeTrial.stateRecordDigest || '', 16) }),
        'st-muted-xs st-tabular',
      ),
    );
    if (activeTrial.stbEntryId && typeof onOpenStbTrace === 'function') {
      const jumpBtn = domEl(doc, 'button', t('orchestration.view_full_session_claim_evidence'), 'st-btn st-btn-xs');
      jumpBtn.type = 'button';
      jumpBtn.dataset.testid = 'trial-jump-stb-btn';
      jumpBtn.style.marginTop = '8px';
      jumpBtn.addEventListener('click', () => onOpenStbTrace(activeTrial.stbEntryId));
      verdictCard.append(jumpBtn);
    }
    resultCol.append(verdictCard);

    resultCol.append(domEl(doc, 'h4', t('orchestration.isolated_file'), 'st-stb-subtitle'));
    const files = activeTrial.observedFiles || [];
    if (files.length === 0) {
      resultCol.append(domEl(doc, 'p', t('orchestration.trial_workspace_file_write'), 'st-muted-xs'));
    } else {
      const ul = domEl(doc, 'ul', null, 'st-stb-reason-list');
      for (const f of files) {
        ul.append(domEl(doc, 'li', `${f.op}: ${f.path} (sha256:${shortHex(f.afterSha256 || '', 16)})`, 'st-tabular'));
      }
      resultCol.append(ul);
    }

    resultCol.append(domEl(doc, 'h4', t('orchestration.tool_exit_code_ui_5000'), 'st-stb-subtitle'));
    const tcs = activeTrial.toolCalls || [];
    if (tcs.length > 0) {
      const tbl = domEl(doc, 'table', null, 'st-stb-table');
      const tbody = domEl(doc, 'tbody');
      for (const tc of tcs) {
        const tr = domEl(doc, 'tr');
        tr.append(
          domEl(doc, 'td', tc.callId, 'st-tabular'),
          domEl(doc, 'td', `${tc.toolName} | ${tc.target}`),
          domEl(doc, 'td', `exit=${tc.exitCode ?? 'absent'} (${tc.status})`, 'st-tabular'),
        );
        tbody.append(tr);
      }
      tbl.append(tbody);
      resultCol.append(tbl);
    }
  }

  mainGrid.append(configCol, resultCol);
  root.append(mainGrid);
  host.append(root);
}
