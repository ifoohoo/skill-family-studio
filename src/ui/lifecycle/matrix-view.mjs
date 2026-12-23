// @feature STU004
// @feature STU005
// @feature STU008

import { t } from '../../i18n.mjs';
/**
 * 生命周期八阶段 × 三环泳道矩阵视图与右侧契约/探针明细面板。
 */

import { createStatusBadgeNode, createStatusDotNode } from '../tri-shell-state.mjs';
import { MATURITY_META, ROLE_LABELS, createDomHelpers } from './shared.mjs';

function renderMatrixDetailPanel(doc, data, state, { onSelectRepo }) {
  const { mk, badge, probeLine } = createDomHelpers(doc);
  const phases = data.phases || [];
  const planes = data.crossCuttingPlanes || [];
  const allSwimlaneRepos = [
    ...(data.swimlane?.coreRows || []),
    ...(data.swimlane?.methodRows || []),
  ];
  const repoById = new Map();
  for (const r of data.repositories || []) {
    repoById.set(r.id, r);
    repoById.set(r.name, r);
    repoById.set(r.publicName, r);
  }

  const sel = state.lcSelectedDetail || { kind: 'phase', phaseId: phases[0]?.id || 'P1' };
  const panel = mk('aside', null, 'st-card st-lc-detail-panel');
  panel.dataset.role = 'matrix-detail-panel';

  if (sel.kind === 'plane') {
    const plane = planes.find(p => p.id === sel.planeId) || planes[0];
    if (!plane) return panel;
    const head = mk('div', null, 'st-repo-opt-head');
    const titleWrap = mk('div', null, 'st-graph-controls');
    titleWrap.append(badge(t('release.persistent_p1_p8'), 'indigo'), mk('h3', plane.title, 'st-lc-detail-title'));
    head.append(titleWrap);
    panel.append(head, mk('p', plane.summary, 'st-muted-xs'));

    const metaRow = mk('div', null, 'st-lc-pill-row');
    metaRow.append(mk('span', t('release.text_ui_4513'), 'st-muted-xs'));
    for (const pil of plane.pillars || []) metaRow.append(badge(pil, 'purple'));
    panel.append(metaRow);

    const compareGrid = mk('div', null, 'st-lc-dual-state-grid');
    const idealBox = mk('div', null, 'st-lc-state-box is-ideal');
    idealBox.append(badge(t('release.text_ui_4514'), 'indigo'), mk('p', plane.idealState, ''));
    const curBox = mk('div', null, 'st-lc-state-box is-current');
    curBox.append(badge(t('release.text_ui_4515'), 'amber'), mk('p', plane.currentState, ''));
    compareGrid.append(idealBox, curBox);
    panel.append(compareGrid);

    const probeBox = mk('div', null, 'st-lc-probe-box');
    probeBox.append(mk('strong', t('release.component_probe_verify')));
    for (const ownerKey of plane.ownerRepos || []) {
      const r = repoById.get(ownerKey);
      if (!r) continue;
      const row = mk('div', null, 'st-lc-owner-probe-row');
      const left = mk('div', null, 'st-graph-controls');
      left.append(
        mk('strong', r.publicName),
        badge(r.ringBadge?.label || t('release.core_ring'), r.ringBadge?.tone || 'indigo'),
        badge(`v${r.live?.sourceVersion?.version || '—'}`, 'zinc'),
        badge(t('release.base_r_live_foundation_foundationtrackactual', { foundation_track_actual: r.live?.foundation?.foundationTrackActual || '—' }), r.live?.foundation?.hasLegacy022 ? 'rose' : 'emerald'),
        badge(r.live?.locksAndReceipt?.badgeLabel || t('release.lock'), r.live?.locksAndReceipt?.badgeTone || 'zinc'),
      );
      if (r.studioRepoId && typeof onSelectRepo === 'function') {
        const jb = mk('button', t('release.workbench_open'), 'st-jump-pill');
        jb.type = 'button';
        jb.addEventListener('click', () => onSelectRepo(r.studioRepoId));
        left.append(jb);
      }
      row.append(
        left,
        probeLine(`${r.live?.sourceVersion?.probeSource || ''} | ${r.live?.foundation?.probeSource || ''} | ${r.live?.locksAndReceipt?.probeSource || ''}`),
      );
      probeBox.append(row);
    }
    panel.append(probeBox);
    return panel;
  }

  const phase = phases.find(p => p.id === sel.phaseId) || phases[0];
  if (!phase) return panel;
  const cellRepo = sel.kind === 'cell' ? allSwimlaneRepos.find(r => r.id === sel.repoId) : null;
  const cellData = cellRepo?.phaseCells?.[phase.id] || null;

  const head = mk('div', null, 'st-repo-opt-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    badge(phase.id, 'indigo'),
    mk('h3', cellRepo ? `${phase.title} × ${cellRepo.publicName}` : phase.title, 'st-lc-detail-title'),
  );
  if (cellRepo) {
    titleWrap.append(badge(cellRepo.ringBadge?.label || t('release.core_ring'), cellRepo.ringBadge?.tone || 'indigo'));
    if (cellData) {
      const rm = ROLE_LABELS[cellData.role] || { label: cellData.role, tone: 'zinc' };
      const mm = MATURITY_META[cellData.maturity] || MATURITY_META.planned;
      titleWrap.append(badge(t('release.rm_label', { label: rm.label }), rm.tone), createStatusBadgeNode(doc, mm.label, mm.tone, { withDot: true }));
    }
  }
  const gateBadge = badge(t('release.release_gate_gate_phase_gateauthority', { gate_authority: phase.gateAuthority }), 'amber');
  head.append(titleWrap, gateBadge);
  panel.append(head, mk('p', phase.summary, 'st-muted-xs'));

  if (cellRepo && cellData) {
    const cellDual = mk('div', null, 'st-lc-dual-state-grid');
    const cIdeal = mk('div', null, 'st-lc-state-box is-ideal');
    cIdeal.append(badge(t('release.cellrepo_publicname', { public_name: cellRepo.publicName }), 'indigo'), mk('p', cellData.ideal, ''));
    const cCur = mk('div', null, 'st-lc-state-box is-current');
    cCur.append(badge(t('release.cellrepo_publicname_ui_4522', { public_name: cellRepo.publicName }), cellData.maturity === 'risk_drift' ? 'rose' : 'amber'), mk('p', cellData.current, ''));
    cellDual.append(cIdeal, cCur);
    panel.append(cellDual);
  }

  const phaseDual = mk('div', null, 'st-lc-dual-state-grid');
  const pIdeal = mk('div', null, 'st-lc-state-box is-ideal');
  pIdeal.append(badge(t('release.phase_id_stage_full', { id: phase.id }), 'indigo'), mk('p', phase.idealState, ''));
  const pCur = mk('div', null, 'st-lc-state-box is-current');
  pCur.append(badge(t('release.phase_id_stage_full_ui_4524', { id: phase.id }), 'amber'), mk('p', phase.currentState, ''));
  phaseDual.append(pIdeal, pCur);
  panel.append(phaseDual);

  const ioGrid = mk('div', null, 'st-lc-io-grid');
  const inBox = mk('div', null, 'st-lc-io-card');
  inBox.append(mk('strong', t('release.stage_input_contract_inputcontracts')));
  const inPills = mk('div', null, 'st-lc-pill-row');
  for (const ic of phase.inputContracts || []) inPills.append(badge(ic, 'zinc'));
  inBox.append(inPills);

  const outBox = mk('div', null, 'st-lc-io-card');
  outBox.append(mk('strong', t('release.stage_output_contract_evidence_outputcontracts')));
  const outPills = mk('div', null, 'st-lc-pill-row');
  for (const oc of phase.outputContracts || []) outPills.append(badge(oc, 'emerald'));
  outBox.append(outPills);
  ioGrid.append(inBox, outBox);
  panel.append(ioGrid);

  const capBox = mk('div', null, 'st-lc-io-card');
  capBox.append(mk('strong', t('release.stage_capability_list_phase_capabilities_length_item', { phase: (phase.capabilities || []).length })));
  const capUl = mk('ul', null, 'st-lc-cap-list');
  for (const c of phase.capabilities || []) capUl.append(mk('li', c));
  capBox.append(capUl);
  panel.append(capBox);

  const probeTargets = cellRepo
    ? [cellRepo]
    : (phase.ownerRepos || []).map(k => repoById.get(k)).filter(Boolean);
  if (probeTargets.length > 0) {
    const probeBox = mk('div', null, 'st-lc-probe-box');
    probeBox.append(mk('strong', t('release.stage_repo_probe_source_verify')));
    for (const r of probeTargets) {
      const row = mk('div', null, 'st-lc-owner-probe-row');
      const top = mk('div', null, 'st-graph-controls');
      top.append(
        mk('strong', r.publicName),
        badge(r.ringBadge?.label || t('release.core_ring'), r.ringBadge?.tone || 'indigo'),
        badge(t('release.version_label', { version: r.live?.sourceVersion?.version || t('release.version_not_detected') }), 'zinc'),
        badge(
          t('release.foundation_r_live_foundation_foundationtrackactual_expected_r_expectedfoundationtrack', { foundation_track_actual: r.live?.foundation?.foundationTrackActual || '—', expected_foundation_track: r.expectedFoundationTrack }),
          r.live?.foundation?.hasLegacy022 ? 'rose' : (r.live?.foundation?.alignedWithExpected ? 'emerald' : 'amber'),
        ),
        badge(r.live?.locksAndReceipt?.badgeLabel || t('release.lock'), r.live?.locksAndReceipt?.badgeTone || 'zinc'),
      );
      if (r.live?.git?.latestGitTag) {
        top.append(badge(`Tag ${r.live.git.latestGitTag}${r.live.git.aheadCommits ? ` +${r.live.git.aheadCommits}` : ''}`, 'zinc'));
      }
      if (r.studioRepoId && typeof onSelectRepo === 'function') {
        const jb = mk('button', t('release.switch_r_publicname', { public_name: r.publicName }), 'st-jump-pill');
        jb.type = 'button';
        jb.addEventListener('click', () => onSelectRepo(r.studioRepoId));
        top.append(jb);
      }
      const sourcesJoined = [
        r.live?.sourceVersion?.probeSource,
        r.live?.foundation?.probeSource,
        r.live?.locksAndReceipt?.probeSource,
        r.live?.git?.tagProbeSource,
      ].filter(Boolean).join(' | ');
      row.append(top, probeLine(sourcesJoined));
      probeBox.append(row);
    }
    panel.append(probeBox);
  }
  return panel;
}

export function renderMatrixSubView(doc, data, state, callbacks) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange, onSelectRepo } = callbacks;
  const isIdeal = state.lcStateMode === 'ideal';
  const phases = data.phases || [];
  // 严格边界：仅允许 ring === 'core' 进入主泳道行，ring === 'method' 进入中环折叠聚合行，严禁任何 consumer / retired / external-tool 混入！
  const coreRows = (data.swimlane?.coreRows || (data.repositories || []).filter(r => r.ring === 'core'))
    .filter(r => r && r.ring === 'core');
  const methodRows = (data.swimlane?.methodRows || (data.repositories || []).filter(r => r.ring === 'method'))
    .filter(r => r && r.ring === 'method');
  const excl = data.swimlane?.excludedSummary || { consumerCount: 0, retiredCount: 0, externalToolCount: 0 };

  const wrap = mk('div', null, 'st-lc-section-stack');

  // 顶部显著双态分段切换器：理想态 | 现状
  const toolbar = mk('div', null, 'st-card st-lc-matrix-toolbar');
  const leftBar = mk('div', null, 'st-graph-controls');
  const segWrap = mk('div', null, 'st-lc-state-seg');
  segWrap.setAttribute('role', 'tablist');
  segWrap.setAttribute('aria-label', t('release.view_switch'));
  for (const [modeKey, modeLbl] of [['ideal', t('release.target_blueprint')], ['current', t('release.probe_measured_ui_4534')]]) {
    const b = mk('button', modeLbl, `st-lc-seg-btn${state.lcStateMode === modeKey ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.stateMode = modeKey;
    b.setAttribute('aria-selected', String(state.lcStateMode === modeKey));
    b.addEventListener('click', () => {
      state.lcStateMode = modeKey;
      onStateChange();
    });
    segWrap.append(b);
  }
  leftBar.append(
    segWrap,
    badge(t('release.core_ring_component_corerows_length_count_unit', { length: coreRows.length }), 'indigo'),
    badge(t('release.middle_ring_amr_pluggable_method_methodrows_length_count_unit', { length: methodRows.length }), 'emerald'),
  );

  const rightBar = mk('div', null, 'st-graph-controls');
  rightBar.append(
    mk('span', t('release.stage_lane_cell_expand_contract_details_probe_source'), 'st-muted-xs'),
  );
  toolbar.append(leftBar, rightBar);
  wrap.append(toolbar);

  // 八阶段 × 三环泳道矩阵表
  const matrixCard = mk('div', null, 'st-card st-lc-matrix-card');
  const tblWrap = mk('div', null, 'st-lc-matrix-scroll');
  const tbl = mk('table', null, 'st-lc-matrix-table');
  tbl.dataset.role = 'lifecycle-swimlane-matrix';

  const thead = mk('thead');
  const headTr = mk('tr');
  const cornerTh = mk('th', t('release.boundary_component'), 'st-lc-sticky-col');
  headTr.append(cornerTh);

  const sel = state.lcSelectedDetail || { kind: 'phase', phaseId: phases[0]?.id || 'P1' };
  for (const ph of phases) {
    const th = mk('th', null, `st-lc-phase-th${sel.kind === 'phase' && sel.phaseId === ph.id ? ' is-selected' : ''}`);
    const thBtn = mk('button', null, 'st-lc-phase-hdr-btn');
    thBtn.type = 'button';
    thBtn.dataset.phaseId = ph.id;
    const topLine = mk('div', null, 'st-repo-opt-head');
    topLine.append(badge(ph.id, 'indigo'), mk('span', t('release.ph_capabilities_length_item_capability', { ph: (ph.capabilities || []).length }), 'st-muted-xs'));
    const titleLine = mk('div', ph.shortTitle || ph.title, 'st-lc-phase-short');
    const statePreview = mk(
      'div',
      isIdeal ? ph.idealState : ph.currentState,
      'st-lc-phase-snippet',
    );
    thBtn.append(topLine, titleLine, statePreview);
    thBtn.addEventListener('click', () => {
      state.lcSelectedDetail = { kind: 'phase', phaseId: ph.id };
      onStateChange();
    });
    th.append(thBtn);
    headTr.append(th);
  }
  thead.append(headTr);

  const tbody = mk('tbody');

  const appendRepoRow = (repo, rowKind = 'core') => {
    const tr = mk('tr', null, `st-lc-swimlane-row is-${rowKind}`);
    tr.dataset.swimlaneRing = repo.ring;
    tr.dataset.repoId = repo.id;

    const rowHeadTd = mk('td', null, 'st-lc-sticky-col st-lc-repo-cell');
    const nameRow = mk('div', null, 'st-graph-controls');
    nameRow.append(
      mk('strong', repo.publicName),
      badge(repo.ringBadge?.label || (rowKind === 'core' ? t('release.core_ring') : t('release.pluggable_method')), repo.ringBadge?.tone || (rowKind === 'core' ? 'indigo' : 'emerald')),
    );
    if (repo.studioRepoId && typeof onSelectRepo === 'function') {
      const jumpBtn = mk('button', '↗', 'st-btn st-btn-xs');
      jumpBtn.type = 'button';
      jumpBtn.title = t('release.switch_current_workbench_repo_publicname', { public_name: repo.publicName });
      jumpBtn.addEventListener('click', () => onSelectRepo(repo.studioRepoId));
      nameRow.append(jumpBtn);
    }
    const subRow = mk('div', null, 'st-lc-pill-row');
    subRow.append(mk('span', repo.layer, 'st-muted-xs'));
    if (repo.live?.sourceVersion?.version) {
      subRow.append(badge(`v${repo.live.sourceVersion.version}`, 'zinc'));
    }
    if (!isIdeal && repo.live?.foundation?.hasLegacy022) {
      subRow.append(badge('0.22.0', 'rose'));
    }
    rowHeadTd.append(nameRow, subRow);
    tr.append(rowHeadTd);

    for (const ph of phases) {
      const cell = repo.phaseCells?.[ph.id] || null;
      const isCellSelected = sel.kind === 'cell' && sel.repoId === repo.id && sel.phaseId === ph.id;
      const td = mk('td', null, `st-lc-matrix-td${cell ? ' has-slot' : ' is-empty'}${isCellSelected ? ' is-selected' : ''}`);
      if (!cell) {
        td.append(mk('span', '—', 'st-lc-empty-dash'));
      } else {
        const rm = ROLE_LABELS[cell.role] || { label: cell.role, tone: 'zinc' };
        const mm = MATURITY_META[cell.maturity] || MATURITY_META.planned;
        const cellBtn = mk('button', null, `st-lc-cell-btn tone-${isIdeal ? rm.tone : mm.tone}`);
        cellBtn.type = 'button';
        cellBtn.dataset.cellKey = `${repo.id}:${ph.id}`;
        const cHead = mk('div', null, 'st-repo-opt-head');
        const matSpan = mk('span', null, 'st-lc-cell-maturity');
        if (isIdeal) {
          matSpan.textContent = t('release.target_ui_4542');
        } else {
          matSpan.append(createStatusDotNode(doc, mm.tone), mk('span', mm.label));
        }
        cHead.append(badge(rm.label, rm.tone), matSpan);
        const cText = mk('div', isIdeal ? cell.ideal : cell.current, 'st-lc-cell-text');
        cellBtn.append(cHead, cText);
        cellBtn.addEventListener('click', () => {
          state.lcSelectedDetail = { kind: 'cell', repoId: repo.id, phaseId: ph.id };
          onStateChange();
        });
        td.append(cellBtn);
      }
      tr.append(td);
    }
    tbody.append(tr);
  };

  for (const repo of coreRows) {
    appendRepoRow(repo, 'core');
  }

  // 中环可插拔方法聚合折叠行（AMR 挂载）
  const methodGroupTr = mk('tr', null, 'st-lc-swimlane-row is-method-group');
  methodGroupTr.dataset.swimlaneRing = 'method-group';
  const mgHeadTd = mk('td', null, 'st-lc-sticky-col st-lc-repo-cell');
  const mgBtn = mk(
    'button',
    t('release.state_lcmethodexpanded_middle_ring_pluggable_method_amr_mount_methodrows_length_count_unit', { lc_method_expanded: state.lcMethodExpanded ? '▾' : '▸', length: methodRows.length }),
    'st-lc-method-toggle-btn',
  );
  mgBtn.type = 'button';
  mgBtn.dataset.action = 'toggle-method-ring';
  mgBtn.setAttribute('aria-expanded', String(Boolean(state.lcMethodExpanded)));
  mgBtn.addEventListener('click', () => {
    state.lcMethodExpanded = !state.lcMethodExpanded;
    onStateChange();
  });
  mgHeadTd.append(
    mgBtn,
    mk('div', state.lcMethodExpanded ? t('release.expand_independent_lane_amr_contract_mount') : t('release.expand_view_stage_mount_details'), 'st-muted-xs'),
  );
  methodGroupTr.append(mgHeadTd);

  for (const ph of phases) {
    const activeMethods = methodRows.filter(m => Boolean(m.phaseCells?.[ph.id]));
    const td = mk('td', null, `st-lc-matrix-td${activeMethods.length > 0 ? ' has-slot' : ' is-empty'}`);
    if (activeMethods.length === 0) {
      td.append(mk('span', '—', 'st-lc-empty-dash'));
    } else {
      const slotBtn = mk('button', null, 'st-lc-cell-btn tone-emerald');
      slotBtn.type = 'button';
      slotBtn.append(
        badge(t('release.amr_activemethods_length', { length: activeMethods.length }), 'emerald'),
        mk('div', activeMethods.map(m => m.publicName).join(' | '), 'st-lc-cell-text'),
      );
      slotBtn.addEventListener('click', () => {
        state.lcMethodExpanded = true;
        state.lcSelectedDetail = { kind: 'cell', repoId: activeMethods[0].id, phaseId: ph.id };
        onStateChange();
      });
      td.append(slotBtn);
    }
    methodGroupTr.append(td);
  }
  tbody.append(methodGroupTr);

  if (state.lcMethodExpanded) {
    for (const mRepo of methodRows) {
      appendRepoRow(mRepo, 'method');
    }
  }

  tbl.append(thead, tbody);
  tblWrap.append(tbl);
  matrixCard.append(tblWrap);

  // 底部 4 条横切平面常驻带（贯穿 P1..P8）
  const planesBox = mk('div', null, 'st-lc-planes-section');
  planesBox.append(mk('div', t('release.persistent_p1_item_whole_process_p8_governance'), 'st-lc-subhead'));
  const planesStack = mk('div', null, 'st-lc-planes-stack');
  for (const pl of data.crossCuttingPlanes || []) {
    const isPlSel = sel.kind === 'plane' && sel.planeId === pl.id;
    const band = mk('button', null, `st-lc-plane-band${isPlSel ? ' is-selected' : ''}`);
    band.type = 'button';
    band.dataset.planeId = pl.id;
    const bTop = mk('div', null, 'st-repo-opt-head');
    const bLeft = mk('div', null, 'st-graph-controls');
    bLeft.append(badge(t('release.p1_p8'), 'purple'), mk('strong', pl.title));
    const bRight = mk('div', null, 'st-lc-pill-row');
    for (const p of (pl.pillars || []).slice(0, 4)) bRight.append(badge(p, 'zinc'));
    bTop.append(bLeft, bRight);
    const bBody = mk('div', isIdeal ? pl.idealState : pl.currentState, 'st-lc-plane-desc');
    band.append(bTop, bBody);
    band.addEventListener('click', () => {
      state.lcSelectedDetail = { kind: 'plane', planeId: pl.id };
      onStateChange();
    });
    planesStack.append(band);
  }
  planesBox.append(planesStack);
  matrixCard.append(planesBox);

  // 3 条显式受控回流流程呼出卡（FB-1..FB-3）
  const fbSection = mk('div', null, 'st-lc-planes-section');
  fbSection.append(mk('div', t('release.controlled_process_rail'), 'st-lc-subhead'));
  const fbGrid = mk('div', null, 'st-lc-feedback-grid');
  for (const fb of data.feedbackLoops || []) {
    const card = mk('div', null, 'st-lc-feedback-card');
    const fHead = mk('div', null, 'st-repo-opt-head');
    fHead.append(
      badge(fb.id, 'amber'),
      badge(`${(fb.fromPhases || []).join('/')} ↺ ${(fb.toPhases || []).join('/')}`, 'indigo'),
    );
    card.append(
      fHead,
      mk('strong', fb.title),
      mk('div', t('release.trigger_condition_fb_trigger', { trigger: fb.trigger }), 'st-muted-xs'),
      mk('div', t('release.controlled_fb_action', { action: fb.action }), 'st-muted-xs'),
      mk('div', t('release.rail_fb_guardrail', { guardrail: fb.guardrail }), 'st-lc-guardrail-line'),
    );
    fbGrid.append(card);
  }
  fbSection.append(fbGrid);
  matrixCard.append(fbSection);

  // 紧凑页脚边界摘要条（绝不将下游消费样本渲染为泳道行！）
  const footerStrip = mk('div', null, 'st-lc-boundary-footer');
  footerStrip.dataset.role = 'swimlane-boundary-footer';
  footerStrip.append(
    badge(t('release.lane_boundary_isolated'), 'zinc'),
    mk(
      'span',
      t('release.downstream_sample_total_excl_consumercount_count_unit_repo_total_excl_retiredcount_count_unit_repo_tool_dependency', { consumer_count: excl.consumerCount, retired_count: excl.retiredCount, external_tool_count: excl.externalToolCount }),
      'st-muted-xs',
    ),
  );
  matrixCard.append(footerStrip);

  wrap.append(matrixCard);
  wrap.append(renderMatrixDetailPanel(doc, data, state, { onSelectRepo }));
  return wrap;
}
