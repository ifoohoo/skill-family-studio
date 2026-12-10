// @feature STU004
// @feature STU005
// @feature STU008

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
    mk('h3', '一、架构体检：实时检出结构风险与断代漂移', 'st-lc-sec-title'),
    createStatusBadgeNode(
      doc,
      activeRisks.length > 0 ? `实时检出 ${activeRisks.length} 项活跃风险` : '0 项活跃风险',
      activeRisks.length > 0 ? 'rose' : 'emerald',
      { withDot: true },
    ),
  );
  riskCard.append(riskHead, mk('p', '以下结论 100% 由服务端实时只读探针扫描各仓库配置、版本钉扎与方法定义动态计算：', 'st-muted-xs'));

  const riskGrid = mk('div', null, 'st-lc-risk-grid');
  for (const risk of data.architecturalRisks || []) {
    const box = mk('div', null, `st-lc-risk-card${risk.detected ? ' is-detected' : ' is-resolved'}`);
    const top = mk('div', null, 'st-repo-opt-head');
    const left = mk('div', null, 'st-graph-controls');
    left.append(
      createStatusBadgeNode(doc, risk.liveBadgeLabel, risk.liveBadgeTone, { withDot: true }),
      badge(`探针：${risk.probeKind}`, 'zinc'),
    );
    const stageJump = mk('button', `收敛阶段：${risk.targetStageId}`, 'st-jump-pill');
    stageJump.type = 'button';
    stageJump.addEventListener('click', () => {
      state.lcSubView = 'roadmap';
      onStateChange();
    });
    top.append(left, stageJump);

    const repoPills = mk('div', null, 'st-lc-pill-row');
    repoPills.append(mk('span', '涉及组件：', 'st-muted-xs'));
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
      mk('div', `机器探针实测：${risk.liveEvidence}`, 'st-lc-live-evidence'),
      probeLine(risk.probeSource),
    );

    box.append(
      top,
      mk('h4', risk.title, 'st-lc-card-h4'),
      repoPills,
      mk('div', `现状缺口：${risk.currentGap}`, 'st-muted-xs'),
      mk('div', `理想态收敛目标：${risk.remediationTarget}`, 'st-lc-ideal-target-line'),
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
    mk('h3', '二、组件间有向契约流与控制门禁', 'st-lc-sec-title'),
    badge(`共 ${(data.contractFlows || []).length} 条核心契约边`, 'indigo'),
  );
  flowCard.append(flowHead, mk('p', '明确上下游单向契约载荷与门禁边界，重点高亮待剪断的反向调用环路与版本断代边：', 'st-muted-xs'));

  const flowStack = mk('div', null, 'st-lc-flow-stack');
  for (const cf of data.contractFlows || []) {
    const fm = FLOW_STATUS_META[cf.status] || FLOW_STATUS_META.active;
    const isCycle = cf.direction === 'cycle_to_sever' || cf.status === 'risk_cycle';
    const row = mk('div', null, `st-lc-flow-card${isCycle ? ' is-cycle' : ''}`);
    const top = mk('div', null, 'st-repo-opt-head');
    const route = mk('div', null, 'st-lc-flow-route');
    route.append(
      badge(cf.fromRepo, 'indigo'),
      mk('span', isCycle ? ' ⇄ [待剪断环路] ' : ' ──▶ ', 'st-lc-flow-arrow'),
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
    idBox.append(badge('理想态流向', 'indigo'), mk('p', cf.idealFlow, ''));
    const curBox = mk('div', null, 'st-lc-state-box is-current');
    curBox.append(badge('现状流向', isCycle ? 'rose' : 'amber'), mk('p', cf.currentFlow, ''));
    dual.append(idBox, curBox);

    row.append(top, dual);
    flowStack.append(row);
  }
  flowCard.append(flowStack);
  wrap.append(flowCard);

  // 3. 跨组件关键机制职责切分约定
  const divCard = mk('div', null, 'st-card st-guide-section');
  divCard.append(
    mk('h3', '三、跨组件重叠机制唯一权威切分（防重复造轮）', 'st-lc-sec-title'),
    mk('p', '针对防泄漏扫描三方协同与反伪造双核判定等跨仓衔接处，锁定唯一职责归属与越界红线：', 'st-muted-xs'),
  );
  const divStack = mk('div', null, 'st-lc-section-stack');
  for (const dl of data.divisionOfLabor || []) {
    const box = mk('div', null, 'st-lc-div-card');
    box.append(mk('h4', dl.topic, 'st-lc-card-h4'), mk('p', `总则：${dl.rule}`, 'st-muted-xs'));
    const partGrid = mk('div', null, 'st-lc-part-grid');
    for (const pt of dl.participants || []) {
      const pc = mk('div', null, 'st-lc-part-item');
      pc.append(
        badge(pt.repoId, 'indigo'),
        mk('div', `权威职责：${pt.duty}`, 'st-lc-part-duty'),
        mk('div', `边界红线：${pt.boundary}`, 'st-muted-xs'),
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
    mk('h3', '一、分阶段迁移路线（现状 → 理想态，Stage 0 至 Stage 3）', 'st-lc-sec-title'),
    mk('p', '每项里程碑均绑定实时机器探针核验状态（probeCheck），随底层代码、契约与文档站点落地自动点亮：', 'st-muted-xs'),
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
      badge(`探针达成 ${stg.passedCount}/${stg.totalCount} (${stg.completionPercent}%)`, sTone),
    );
    box.append(sHead, mk('p', `阶段主旨：${stg.theme}`, 'st-muted-xs'));

    const msGrid = mk('div', null, 'st-lc-ms-grid');
    for (const ms of stg.milestones || []) {
      const mc = mk('div', null, `st-lc-ms-card is-${ms.liveStatus || 'planned'}`);
      mc.dataset.milestoneId = ms.id;
      const mTop = mk('div', null, 'st-repo-opt-head');
      mTop.append(
        mk('code', ms.id, 'st-inline-code'),
        badge(ms.liveBadgeLabel || '⏳ 待建设', ms.liveBadgeTone || 'zinc'),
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
      curB.append(badge('现状缺口', 'amber'), mk('p', ms.currentGap, ''));
      const idB = mk('div', null, 'st-lc-state-box is-ideal');
      idB.append(badge('理想态目标', 'indigo'), mk('p', ms.idealTarget, ''));
      dual.append(curB, idB);

      const pFoot = mk('div', null, 'st-lc-probe-box');
      pFoot.append(
        mk('div', `探针实测 (${ms.probeCheck})：${ms.liveDetail || ''}`, 'st-lc-live-evidence'),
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
    mk('h3', `二、已审阅锁定的核心架构裁决 (${(data.architectureDecisions || []).length} 项)`, 'st-lc-sec-title'),
    mk('p', '围绕执行驱动接缝、三环边界、双支柱客观计分卡与分阶段落地的权威锁定裁决：', 'st-muted-xs'),
  );
  const adrGrid = mk('div', null, 'st-lc-risk-grid');
  for (const adr of data.architectureDecisions || []) {
    const ac = mk('div', null, 'st-lc-adr-card');
    const aTop = mk('div', null, 'st-repo-opt-head');
    aTop.append(
      badge(adr.id, 'indigo'),
      badge(`已锁定 (${adr.decidedAt})`, 'emerald'),
    );
    const impRow = mk('div', null, 'st-lc-pill-row');
    impRow.append(mk('span', '影响范围：', 'st-muted-xs'));
    for (const ir of adr.impactedRepos || []) impRow.append(badge(ir, 'zinc'));
    ac.append(
      aTop,
      mk('h4', adr.title, 'st-lc-card-h4'),
      mk('p', adr.summary, ''),
      mk('div', `裁决依据：${adr.rationale}`, 'st-muted-xs'),
      impRow,
    );
    adrGrid.append(ac);
  }
  adrCard.append(adrGrid);
  wrap.append(adrCard);

  return wrap;
}
