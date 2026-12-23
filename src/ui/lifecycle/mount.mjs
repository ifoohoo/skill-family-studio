// @feature STU004
// @feature STU005
// @feature STU008

import { t } from '../../i18n.mjs';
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
        mk('h3', t('release.current_project_independent_workspace_disabled_cross_repo_collab_overview'), 'st-lc-sec-title'),
        mk('p', t('release.cross_repo_expansion_matrix_multi_repo_group_governance_workspace_config_auto_enable_single_project_concept_dialogue'), 'st-muted-xs'),
      );
      if (typeof onOpenWorkbench === 'function') {
        const backBtn = mk('button', t('release.back_current_project_workbench'), 'st-btn st-btn-sm');
        backBtn.type = 'button';
        backBtn.setAttribute('data-testid', 'lifecycle-empty-back-btn');
        backBtn.addEventListener('click', () => { onOpenWorkbench(); });
        empty.append(backBtn);
      }
      if (typeof onOpenGuide === 'function') {
        const guideBtn = mk('button', t('release.view_example_enable_multi_repo_collab'), 'st-btn st-btn-sm');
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
      badge(kpi.subjectKind === 'ecosystem' ? t('release.ecosystem_view') : t('release.single_skill_family_project_view'), 'indigo'),
      mk('h2', kpi.subjectTitle || data.subject?.title || t('release.skill_family_collab'), 'st-lc-hero-title'),
      badge(t('release.revise_data_updatedat', { updated_at: data.updatedAt || '—' }), 'zinc'),
    );
    bLeft.append(
      bTitleRow,
      mk('p', data.subject?.parameterizationNote || t('release.register_contract_readonly_probe_driver_boundary_support_single_skill_family_project_none'), 'st-muted-xs'),
    );

    const bRight = mk('div', null, 'st-graph-controls');
    if (docs.architectureDocPath && typeof onOpenDoc === 'function') {
      const archBtn = mk('button', t('release.read_collab_architecture'), 'st-btn');
      archBtn.type = 'button';
      archBtn.addEventListener('click', () => onOpenDoc(data.hostRepoId, docs.architectureDocPath));
      bRight.append(archBtn);
    }
    if (docs.roadmapSpecPath && typeof onOpenDoc === 'function') {
      const specBtn = mk('button', t('release.read_spec'), 'st-btn');
      specBtn.type = 'button';
      specBtn.addEventListener('click', () => onOpenDoc(data.hostRepoId, docs.roadmapSpecPath));
      bRight.append(specBtn);
    }
    if (typeof onOpenWorkbench === 'function') {
      const wbBtn = mk('button', t('release.open_guided_wizard'), 'st-btn');
      wbBtn.type = 'button';
      wbBtn.dataset.action = 'open-guided-workbench';
      wbBtn.addEventListener('click', () => onOpenWorkbench());
      bRight.append(wbBtn);
    }
    if (typeof onRefresh === 'function') {
      const refBtn = mk('button', t('release.rerun_probe'), 'st-btn st-btn-primary');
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
      t('release.subject_title'),
      kpi.subjectTitle || t('release.skill_family'),
      kpi.reusableForSingleFamily ? t('release.support_single_skill_family_param') : t('release.model'),
      'indigo',
    );
    addKpi(
      t('release.topology'),
      t('release.kpi_phasescount_8_stage_kpi_planescount_4', { phases_count: kpi.phasesCount ?? 8, planes_count: kpi.planesCount ?? 4 }),
      t('release.kpi_feedbackloopscount_3_entry_controlled_process', { feedback_loops_count: kpi.feedbackLoopsCount ?? 3 }),
      'purple',
    );
    addKpi(
      t('release.core_ring_repo_ready_measured_receipt'),
      t('release.kpi_corewithreceipt_0_kpi_coretotal_0_receipt_kpi_corewithlock_0_kpi_coretotal_0_trace_lock', { core_with_receipt: kpi.coreWithReceipt ?? 0, core_total: kpi.coreTotal ?? 0, core_with_lock: kpi.coreWithLock ?? 0, core_total_2: kpi.coreTotal ?? 0 }),
      t('release.requirement_kpi_portfolioverifiedsatisfied_0_kpi_portfolioallocatedtotal_0_verified_satisfied', { portfolio_verified_satisfied: kpi.portfolioVerifiedSatisfied ?? 0, portfolio_allocated_total: kpi.portfolioAllocatedTotal ?? 0 }),
      'emerald',
    );
    addKpi(
      t('release.architecture'),
      t('release.kpi_activeriskcount_0_item_active', { active_risk_count: kpi.activeRiskCount ?? 0 }),
      t('release.total_monitor_kpi_totalriskcount_0_probe', { total_risk_count: kpi.totalRiskCount ?? 0 }),
      (kpi.activeRiskCount ?? 0) > 0 ? 'rose' : 'emerald',
    );
    addKpi(
      t('release.stage_0_milestone'),
      `${kpi.stage0Passed ?? 0}/${kpi.stage0Total ?? 0} (${kpi.stage0Percent ?? 0}%)`,
      kpi.stage0Window || t('release.stage_0_boundary_lock'),
      (kpi.stage0Percent ?? 0) === 100 ? 'emerald' : 'indigo',
    );
    host.append(kpiStrip);

    // 子视图切换栏
    const subNav = mk('div', null, 'st-card st-lc-subnav');
    const subBtns = mk('div', null, 'st-graph-controls');
    for (const [svKey, svLabel] of [
      ['matrix', t('release.stage_matrix')],
      ['rollout', t('release.expansion_matrix')],
      ['contracts', t('release.contract_architecture')],
      ['catalog', t('release.capability')],
      ['roadmap', t('release.architecture_ui_4587')],
      ['blueprint', t('release.workflow_blueprint_canvas_m2_1')],
      ['wizard', t('release.template_item_wizard_p1')],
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
      rightHint.append(badge(t('release.data_modelsummary_id_data_modelsummary_objectscount', { id: data.modelSummary.id, objects_count: data.modelSummary.objectsCount }), 'zinc'));
    }
    rightHint.append(badge(t('release.x_100_write_readonly_probe'), 'emerald'));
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
