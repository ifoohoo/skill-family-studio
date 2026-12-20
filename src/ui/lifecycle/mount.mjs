// @feature STU004
// @feature STU005
// @feature STU008

/**
 * 技能族全生命周期协同驾驶舱挂载与子视图路由装配器。
 */

import { renderBlueprintCanvasSubView } from '../blueprint-canvas.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderRolloutMatrixSubView } from '../rollout-matrix-ui.mjs';
import { mountTemplateWizardPanel } from '../template-wizard-ui.mjs';
import { renderCatalogSubView } from './catalog-view.mjs';
import { renderContractsSubView, renderRoadmapSubView } from './contracts-and-roadmap.mjs';
import { renderMatrixSubView } from './matrix-view.mjs';
import { createDomHelpers } from './shared.mjs';

export function mountLifecyclePanel(host, {
  data,
  state,
  doc = document,
  writable = true,
  apiJson = null,
  wizardCatalog = null,
  onWizardCreated = null,
  onStateChange = () => {},
  onRefresh = null,
  onSelectRepo = null,
  onOpenDoc = null,
  onOpenWorkbench = null,
  onOpenGuide = null,
} = {}) {
  const { mk, badge } = createDomHelpers(doc);
  preserveScrollAndFocus(host, () => {
    host.replaceChildren();

    if (!data || !data.available) {
      const empty = mk('div', null, 'st-card st-guide-section');
      empty.append(
        mk('h3', '当前项目为独立工作区，未启用跨仓协同总览', 'st-lc-sec-title'),
        mk('p', '跨仓生态横展矩阵仅在多仓组合治理工作区配置后自动启用；常规单项目研发请直接沿「① 构想与对话」至「⑤ 试用与发布」推进。', 'st-muted-xs'),
      );
      if (typeof onOpenWorkbench === 'function') {
        const backBtn = mk('button', '返回当前项目工作台', 'st-btn st-btn-sm');
        backBtn.type = 'button';
        backBtn.setAttribute('data-testid', 'lifecycle-empty-back-btn');
        backBtn.addEventListener('click', () => { onOpenWorkbench(); });
        empty.append(backBtn);
      }
      if (typeof onOpenGuide === 'function') {
        const guideBtn = mk('button', '查看如何启用多仓协同', 'st-btn st-btn-sm');
        guideBtn.type = 'button';
        guideBtn.setAttribute('data-testid', 'lifecycle-empty-guide-btn');
        guideBtn.addEventListener('click', () => { onOpenGuide(); });
        empty.append(guideBtn);
      }
      host.append(empty);
      return;
    }

    if (!state.lcSubView) state.lcSubView = 'matrix';
    if (!state.lcStateMode) state.lcStateMode = 'ideal';

    const kpi = data.kpi || {};
    const docs = data.documents || {};

    // 顶层横幅（主体身份 + 配套架构/路线规格直达阅读按钮 + 实时重测探针）
    const banner = mk('div', null, 'st-card st-lc-hero-banner');
    const bLeft = mk('div');
    const bTitleRow = mk('div', null, 'st-graph-controls');
    bTitleRow.append(
      badge(kpi.subjectKind === 'ecosystem' ? '全生态元平台视角' : '单技能族项目视角', 'indigo'),
      mk('h2', kpi.subjectTitle || data.subject?.title || '技能族全生命周期协同驾驶舱', 'st-lc-hero-title'),
      badge(`修订 ${data.updatedAt || '—'}`, 'zinc'),
    );
    bLeft.append(
      bTitleRow,
      mk('p', data.subject?.parameterizationNote || '基于唯一注册表契约与实时只读机器探针驱动，严守三环边界，支持单技能族项目无缝复用。', 'st-muted-xs'),
    );

    const bRight = mk('div', null, 'st-graph-controls');
    if (docs.architectureDocPath && typeof onOpenDoc === 'function') {
      const archBtn = mk('button', '阅读协同架构总纲', 'st-btn');
      archBtn.type = 'button';
      archBtn.addEventListener('click', () => onOpenDoc(data.hostRepoId, docs.architectureDocPath));
      bRight.append(archBtn);
    }
    if (docs.roadmapSpecPath && typeof onOpenDoc === 'function') {
      const specBtn = mk('button', '阅读迁移路线规格', 'st-btn');
      specBtn.type = 'button';
      specBtn.addEventListener('click', () => onOpenDoc(data.hostRepoId, docs.roadmapSpecPath));
      bRight.append(specBtn);
    }
    if (typeof onOpenWorkbench === 'function') {
      const wbBtn = mk('button', '打开引导向导', 'st-btn');
      wbBtn.type = 'button';
      wbBtn.dataset.action = 'open-guided-workbench';
      wbBtn.addEventListener('click', () => onOpenWorkbench());
      bRight.append(wbBtn);
    }
    if (typeof onRefresh === 'function') {
      const refBtn = mk('button', '重跑实时探针', 'st-btn st-btn-primary');
      refBtn.type = 'button';
      refBtn.addEventListener('click', () => onRefresh(refBtn));
      bRight.append(refBtn);
    }
    banner.append(bLeft, bRight);
    host.append(banner);

    // 顶部 5 项核心 KPI 指标条
    const kpiStrip = mk('div', null, 'st-lc-kpi-strip');
    const addKpi = (label, value, subBadgeText, subTone = 'indigo') => {
      const c = mk('div', null, 'st-card st-lc-kpi-card');
      c.append(
        mk('div', label, 'st-muted-xs'),
        mk('div', value, 'st-lc-kpi-val st-tabular'),
        badge(subBadgeText, subTone),
      );
      kpiStrip.append(c);
    };
    addKpi(
      '建模主体 (subject.title)',
      kpi.subjectTitle || '技能族生态',
      kpi.reusableForSingleFamily ? '支持单技能族参数化复用' : '全域生态模型',
      'indigo',
    );
    addKpi(
      '生命周期主干拓扑',
      `${kpi.phasesCount ?? 8} 大生命周期阶段 × ${kpi.planesCount ?? 4} 横切平面`,
      `含 ${kpi.feedbackLoopsCount ?? 3} 条受控回流闭环`,
      'purple',
    );
    addKpi(
      '内环核心仓就绪 / 实测收据数',
      `${kpi.coreWithReceipt ?? 0}/${kpi.coreTotal ?? 0} 收据 | ${kpi.coreWithLock ?? 0}/${kpi.coreTotal ?? 0} 追溯锁`,
      `高阶需求 ${kpi.portfolioVerifiedSatisfied ?? 0}/${kpi.portfolioAllocatedTotal ?? 0} 已验证满足`,
      'emerald',
    );
    addKpi(
      '实时检出架构风险数',
      `${kpi.activeRiskCount ?? 0} 项活跃风险`,
      `共监控 ${kpi.totalRiskCount ?? 0} 类断代与环路探针`,
      (kpi.activeRiskCount ?? 0) > 0 ? 'rose' : 'emerald',
    );
    addKpi(
      '阶段 0 里程碑达成率',
      `${kpi.stage0Passed ?? 0}/${kpi.stage0Total ?? 0} (${kpi.stage0Percent ?? 0}%)`,
      kpi.stage0Window || '阶段 0 止血与边界锁定',
      (kpi.stage0Percent ?? 0) === 100 ? 'emerald' : 'indigo',
    );
    host.append(kpiStrip);

    // 子视图切换栏
    const subNav = mk('div', null, 'st-card st-lc-subnav');
    const subBtns = mk('div', null, 'st-graph-controls');
    for (const [svKey, svLabel] of [
      ['matrix', '① 阶段 × 三环矩阵'],
      ['rollout', '自举与横展矩阵'],
      ['contracts', '② 契约流与架构体检'],
      ['catalog', '③ 全谱系能力与采用现状'],
      ['roadmap', '④ 迁移路线与架构裁决（现状 → 理想态）'],
      ['blueprint', '⑤ 编排蓝图画布 (M2-1)'],
      ['wizard', '⑥ 模板建项向导 (P1)'],
    ]) {
      const b = mk('button', svLabel, `st-btn${state.lcSubView === svKey ? ' is-active' : ''}`);
      b.type = 'button';
      b.dataset.subview = svKey;
      b.addEventListener('click', () => {
        state.lcSubView = svKey;
        onStateChange();
      });
      subBtns.append(b);
    }
    const rightHint = mk('div', null, 'st-graph-controls');
    if (data.modelSummary) {
      rightHint.append(badge(`${data.modelSummary.id} | ${data.modelSummary.objectsCount} 实体对象`, 'zinc'));
    }
    rightHint.append(badge('100% 零写入只读探针', 'emerald'));
    subNav.append(subBtns, rightHint);
    host.append(subNav);

    const subMount = mk('div', null, 'st-lc-subview-mount');
    const callbacks = { onStateChange, onSelectRepo, onOpenDoc };
    if (state.lcSubView === 'rollout') {
      subMount.append(renderRolloutMatrixSubView(doc, data, state, callbacks));
    } else if (state.lcSubView === 'contracts') {
      subMount.append(renderContractsSubView(doc, data, state, callbacks));
    } else if (state.lcSubView === 'catalog') {
      subMount.append(renderCatalogSubView(doc, data, state, callbacks));
    } else if (state.lcSubView === 'roadmap') {
      subMount.append(renderRoadmapSubView(doc, data, state, callbacks));
    } else if (state.lcSubView === 'blueprint') {
      subMount.append(renderBlueprintCanvasSubView(doc, state, callbacks));
    } else if (state.lcSubView === 'wizard') {
      const wizHost = mk('div');
      mountTemplateWizardPanel(wizHost, {
        catalog: wizardCatalog,
        writable,
        doc,
        apiJson,
        isModal: false,
        onCreated: onWizardCreated,
      });
      subMount.append(wizHost);
    } else {
      subMount.append(renderMatrixSubView(doc, data, state, callbacks));
    }
    host.append(subMount);
  }, { doc });
}
