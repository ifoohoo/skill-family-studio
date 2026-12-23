// @feature STU004
// @feature STU005
// @feature STU008

import { t } from '../../i18n.mjs';
/**
 * 生命周期契约流、架构风险体检、分阶段迁移路线与核心架构裁决子视图。
 */

import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import { FLOW_STATUS_META, createDomHelpers } from './shared.mjs';

export function renderContractsSubView(doc, data, state, callbacks) {
  const { mk, badge, probeLine } = createDomHelpers(doc);
  const { onStateChange, onSelectRepo } = callbacks;
  const wrap = mk('div', null, 'st-lc-section-stack');

  // 1. 实时架构风险与断代漂移体检卡片
  const riskCard = mk('div', null, 'st-card st-guide-section');
  const riskHead = mk('div', null, 'st-repo-opt-head');
  const activeRisks = (data.architecturalRisks || []).filter(r => r.detected);
  riskHead.append(
    mk('h3', t('release.architecture_drift'), 'st-lc-sec-title'),
    createStatusBadgeNode(
      doc,
      activeRisks.length > 0 ? t('release.activerisks_length_item_active', { length: activeRisks.length }) : t('release.x_0_item_active'),
      activeRisks.length > 0 ? 'rose' : 'emerald',
      { withDot: true },
    ),
  );
  riskCard.append(riskHead, mk('p', t('release.conclusion_server_readonly_probe_scan_repo_config_version_define'), 'st-muted-xs'));

  const riskGrid = mk('div', null, 'st-lc-risk-grid');
  for (const risk of data.architecturalRisks || []) {
    const box = mk('div', null, `st-lc-risk-card${risk.detected ? ' is-detected' : ' is-resolved'}`);
    const top = mk('div', null, 'st-repo-opt-head');
    const left = mk('div', null, 'st-graph-controls');
    left.append(
      createStatusBadgeNode(doc, risk.liveBadgeLabel, risk.liveBadgeTone, { withDot: true }),
      badge(t('release.probe_risk_probekind', { probe_kind: risk.probeKind }), 'zinc'),
    );
    const stageJump = mk('button', t('release.stage_risk_targetstageid', { target_stage_id: risk.targetStageId }), 'st-jump-pill');
    stageJump.type = 'button';
    stageJump.addEventListener('click', () => {
      state.lcSubView = 'roadmap';
      onStateChange();
    });
    top.append(left, stageJump);

    const repoPills = mk('div', null, 'st-lc-pill-row');
    repoPills.append(mk('span', t('release.component'), 'st-muted-xs'));
    for (const ar of risk.affectedRepos || []) {
      const matched = (data.repositories || []).find(r => r.id === ar || r.name === ar || r.publicName === ar);
      if (matched?.studioRepoId && typeof onSelectRepo === 'function') {
        const b = mk('button', `↗ ${matched.publicName}`, 'st-jump-pill');
        b.type = 'button';
        b.addEventListener('click', () => onSelectRepo(matched.studioRepoId));
        repoPills.append(b);
      } else {
        repoPills.append(badge(matched?.publicName || ar, 'zinc'));
      }
    }

    const liveBox = mk('div', null, 'st-lc-probe-box');
    liveBox.append(
      mk('div', t('release.probe_measured_risk_liveevidence', { live_evidence: risk.liveEvidence }), 'st-lc-live-evidence'),
      probeLine(risk.probeSource),
    );

    box.append(
      top,
      mk('h4', risk.title, 'st-lc-card-h4'),
      repoPills,
      mk('div', t('release.gap_risk_currentgap', { current_gap: risk.currentGap }), 'st-muted-xs'),
      mk('div', t('release.target_risk_remediationtarget', { remediation_target: risk.remediationTarget }), 'st-lc-ideal-target-line'),
      liveBox,
    );
    riskGrid.append(box);
  }
  riskCard.append(riskGrid);
  wrap.append(riskCard);

  // 2. 有向契约流与控制边
  const flowCard = mk('div', null, 'st-card st-guide-section');
  const flowHead = mk('div', null, 'st-repo-opt-head');
  flowHead.append(
    mk('h3', t('release.component_contract_gate'), 'st-lc-sec-title'),
    badge(t('release.total_data_contractflows_length_entry_contract', { data: (data.contractFlows || []).length }), 'indigo'),
  );
  flowCard.append(flowHead, mk('p', t('release.explicit_downstream_single_contract_gate_boundary_highlight_version'), 'st-muted-xs'));

  const flowStack = mk('div', null, 'st-lc-flow-stack');
  for (const cf of data.contractFlows || []) {
    const fm = FLOW_STATUS_META[cf.status] || FLOW_STATUS_META.active;
    const isCycle = cf.direction === 'cycle_to_sever' || cf.status === 'risk_cycle';
    const row = mk('div', null, `st-lc-flow-card${isCycle ? ' is-cycle' : ''}`);
    const top = mk('div', null, 'st-repo-opt-head');
    const route = mk('div', null, 'st-lc-flow-route');
    route.append(
      badge(cf.fromRepo, 'indigo'),
      mk('span', isCycle ? " " + t('release.text_ui_4491') + " " : ' ──▶ ', 'st-lc-flow-arrow'),
      mk('strong', cf.contractName),
      mk('code', cf.protocolOrSchema, 'st-inline-code'),
      mk('span', ' ──▶ ', 'st-lc-flow-arrow'),
      badge(cf.toRepo, isCycle ? 'rose' : 'emerald'),
    );
    const rightMeta = mk('div', null, 'st-graph-controls');
    for (const p of cf.phases || []) rightMeta.append(badge(p, 'zinc'));
    rightMeta.append(badge(fm.label, fm.tone));
    top.append(route, rightMeta);

    const dual = mk('div', null, 'st-lc-dual-state-grid');
    const idBox = mk('div', null, 'st-lc-state-box is-ideal');
    idBox.append(badge(t('release.text_ui_4492'), 'indigo'), mk('p', cf.idealFlow, ''));
    const curBox = mk('div', null, 'st-lc-state-box is-current');
    curBox.append(badge(t('release.text_ui_4493'), isCycle ? 'rose' : 'amber'), mk('p', cf.currentFlow, ''));
    dual.append(idBox, curBox);

    row.append(top, dual);
    flowStack.append(row);
  }
  flowCard.append(flowStack);
  wrap.append(flowCard);

  // 3. 跨组件关键机制职责切分约定
  const divCard = mk('div', null, 'st-card st-guide-section');
  divCard.append(
    mk('h3', t('release.component_round'), 'st-lc-sec-title'),
    mk('p', t('release.leak_guard_scan_collab_fabrication_cross_repo_place_lock_redline'), 'st-muted-xs'),
  );
  const divStack = mk('div', null, 'st-lc-section-stack');
  for (const dl of data.divisionOfLabor || []) {
    const box = mk('div', null, 'st-lc-div-card');
    box.append(mk('h4', dl.topic, 'st-lc-card-h4'), mk('p', t('release.dl_rule', { rule: dl.rule }), 'st-muted-xs'));
    const partGrid = mk('div', null, 'st-lc-part-grid');
    for (const pt of dl.participants || []) {
      const pc = mk('div', null, 'st-lc-part-item');
      pc.append(
        badge(pt.repoId, 'indigo'),
        mk('div', t('release.pt_duty', { duty: pt.duty }), 'st-lc-part-duty'),
        mk('div', t('release.boundary_redline_pt_boundary', { boundary: pt.boundary }), 'st-muted-xs'),
      );
      partGrid.append(pc);
    }
    box.append(partGrid);
    divStack.append(box);
  }
  divCard.append(divStack);
  wrap.append(divCard);

  return wrap;
}

export function renderRoadmapSubView(doc, data, state, callbacks) {
  const { mk, badge, probeLine } = createDomHelpers(doc);
  const { onSelectRepo } = callbacks;
  const wrap = mk('div', null, 'st-lc-section-stack');

  // 1. 四阶段迁移路线（现状 → 理想态）
  const rmCard = mk('div', null, 'st-card st-guide-section');
  rmCard.append(
    mk('h3', t('release.stage_0_stage_3'), 'st-lc-sec-title'),
    mk('p', t('release.item_milestone_binding_probe_verify_status_probecheck_low_level_code_contract_doc_auto'), 'st-muted-xs'),
  );

  const stageStack = mk('div', null, 'st-lc-section-stack');
  for (const stg of data.roadmap || []) {
    const box = mk('div', null, 'st-lc-stage-card');
    box.dataset.stageId = stg.id;
    const sHead = mk('div', null, 'st-repo-opt-head');
    const sLeft = mk('div', null, 'st-graph-controls');
    sLeft.append(
      badge(stg.id.toUpperCase(), 'indigo'),
      badge(stg.window, 'purple'),
      mk('h4', stg.title, 'st-lc-card-h4'),
    );
    const sTone = stg.completionPercent === 100 ? 'emerald' : (stg.passedCount > 0 ? 'indigo' : 'zinc');
    sHead.append(
      sLeft,
      badge(t('release.probe_stg_passedcount_stg_totalcount_stg_completionpercent', { passed_count: stg.passedCount, total_count: stg.totalCount, completion_percent: stg.completionPercent }), sTone),
    );
    box.append(sHead, mk('p', t('release.stage_stg_theme', { theme: stg.theme }), 'st-muted-xs'));

    const msGrid = mk('div', null, 'st-lc-ms-grid');
    for (const ms of stg.milestones || []) {
      const mc = mk('div', null, `st-lc-ms-card is-${ms.liveStatus || 'planned'}`);
      mc.dataset.milestoneId = ms.id;
      const mTop = mk('div', null, 'st-repo-opt-head');
      mTop.append(
        mk('code', ms.id, 'st-inline-code'),
        badge(ms.liveBadgeLabel || t('release.text_ui_4503'), ms.liveBadgeTone || 'zinc'),
      );

      const ownerRow = mk('div', null, 'st-lc-pill-row');
      for (const ow of ms.ownerRepos || []) {
        const matched = (data.repositories || []).find(r => r.id === ow || r.name === ow || r.publicName === ow);
        if (matched?.studioRepoId && typeof onSelectRepo === 'function') {
          const jb = mk('button', `↗ ${matched.publicName}`, 'st-jump-pill');
          jb.type = 'button';
          jb.addEventListener('click', () => onSelectRepo(matched.studioRepoId));
          ownerRow.append(jb);
        } else {
          ownerRow.append(badge(matched?.publicName || ow, 'zinc'));
        }
      }

      const dual = mk('div', null, 'st-lc-dual-state-grid');
      const curB = mk('div', null, 'st-lc-state-box is-current');
      curB.append(badge(t('release.gap'), 'amber'), mk('p', ms.currentGap, ''));
      const idB = mk('div', null, 'st-lc-state-box is-ideal');
      idB.append(badge(t('release.target'), 'indigo'), mk('p', ms.idealTarget, ''));
      dual.append(curB, idB);

      const pFoot = mk('div', null, 'st-lc-probe-box');
      pFoot.append(
        mk('div', t('release.probe_measured_ms_probecheck_ms_livedetail', { probe_check: ms.probeCheck, live_detail: ms.liveDetail || '' }), 'st-lc-live-evidence'),
        probeLine(ms.probeSource),
      );

      mc.append(mTop, mk('strong', ms.title), ownerRow, dual, pFoot);
      msGrid.append(mc);
    }
    box.append(msGrid);
    stageStack.append(box);
  }
  rmCard.append(stageStack);
  wrap.append(rmCard);

  // 2. 已审阅锁定核心架构裁决
  const adrCard = mk('div', null, 'st-card st-guide-section');
  adrCard.append(
    mk('h3', t('release.reviewed_lock_architecture_data_architecturedecisions_length_item', { data: (data.architectureDecisions || []).length }), 'st-lc-sec-title'),
    mk('p', t('release.execute_driver_boundary_stage_lock'), 'st-muted-xs'),
  );
  const adrGrid = mk('div', null, 'st-lc-risk-grid');
  for (const adr of data.architectureDecisions || []) {
    const ac = mk('div', null, 'st-lc-adr-card');
    const aTop = mk('div', null, 'st-repo-opt-head');
    aTop.append(
      badge(adr.id, 'indigo'),
      badge(t('release.locked_adr_decidedat', { decided_at: adr.decidedAt }), 'emerald'),
    );
    const impRow = mk('div', null, 'st-lc-pill-row');
    impRow.append(mk('span', t('release.impact_scope'), 'st-muted-xs'));
    for (const ir of adr.impactedRepos || []) impRow.append(badge(ir, 'zinc'));
    ac.append(
      aTop,
      mk('h4', adr.title, 'st-lc-card-h4'),
      mk('p', adr.summary, ''),
      mk('div', t('release.basis_adr_rationale', { rationale: adr.rationale }), 'st-muted-xs'),
      impRow,
    );
    adrGrid.append(ac);
  }
  adrCard.append(adrGrid);
  wrap.append(adrCard);

  return wrap;
}
