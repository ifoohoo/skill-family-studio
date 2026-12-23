// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 槽位 3「全局总览」主画布挂载入口（双游标隔离、组合看板、传递闭包卡片与开发者详情）

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  callV1ApiWithFallback,
  computeForwardImpactClosure,
  computeUpstreamClosure,
  getArtifactKindLabel,
  inspectSliceInOverview,
} from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './shared.mjs';
import {
  computeTaskFleetBlockers,
  ensureOverviewExtra,
} from './task-fleet-state.mjs';
import { renderTaskFleetDualPane } from './task-fleet-pane.mjs';
import { renderCustomizePipelineModal } from './pipeline-modal.mjs';
import { renderRealProjectInspector } from './real-inspector.mjs';

const DEMO_ONLY_SCENARIOS = new Set(['studio', 'code_review', 'itsm', 'itsm_revision', 'travel', 'scratch_quote', 'scratch_blank']);

/**
 * 挂载槽位 3「全局总览」主画布，严格保持与向导游标的双游标物理隔离，并无损收纳或连接原有工程详情区。
 */
export function mountOverviewPanel(host, opts = {}) {
  if (!host) return;
  const sc = opts?.navState?.activeScenario || '';
  const hasRealContext = Boolean(opts?.repo || opts?.snap);
  const isRealEnv = sc === 'real_project'
    || (opts?.isDemoMode === false && !DEMO_ONLY_SCENARIOS.has(sc))
    || (hasRealContext && opts?.isDemoMode !== true && !DEMO_ONLY_SCENARIOS.has(sc));
  if (isRealEnv) {
    if (hasRealContext) {
      renderRealProjectInspector(opts.doc || document, host, opts);
      return;
    }
    const emptyDoc = opts.doc || document;
    const { mk } = createDom(emptyDoc);
    const emptyRoot = mk('div', null, 'st-overview-shell');
    emptyRoot.setAttribute('data-testid', 'real-project-empty-overview');
    const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
    card.append(
      mk('h2', t('orchestration.current_open_local_project_dir'), 'st-focus-h2'),
      mk('div', t('orchestration.current_workspace_total_0_items_task_0_items_link_session_left_open_import_local_project'), 'st-muted-xs'),
    );
    emptyRoot.append(card);
    preserveScrollAndFocus(host, () => { host.replaceChildren(emptyRoot); }, { doc: emptyDoc });
    return;
  }
  const {
    doc = document,
    state = {},
    navState = null,
    onStateChange = () => {},
    onEditSliceInWizard = null,
    onToggleDevDetails = null,
    onSelectDevTab = null,
    devPanelHostNode = null,
    skipDevDetailsCard = false,
    showCascadeBannerInOverview = true,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const extra = ensureOverviewExtra(state, navState, opts);
  const fleetBlockers = computeTaskFleetBlockers(extra.taskFleet);

  const safeNav = navState;
  const slicesById = safeNav?.wizardBySlice || {};
  const visibleSlices = Object.values(slicesById).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const inspectedId = safeNav?.overviewCursor?.inspectedSliceId || visibleSlices[0]?.sliceId || null;

  const upstreamIds = new Set(inspectedId ? computeUpstreamClosure(slicesById, inspectedId) : []);
  const downstreamIds = new Set(inspectedId ? computeForwardImpactClosure(slicesById, [inspectedId]).map(i => i.sliceId) : []);
  const reverifySlices = visibleSlices.filter(s => s.needsReverify);

  const overviewRoot = mk('div', null, 'st-overview-shell');

  if (showCascadeBannerInOverview && reverifySlices.length > 0) {
    const cascadeBar = mk('div', null, 'st-notice-banner is-warn');
    cascadeBar.setAttribute('data-testid', 'cascade-reverify-banner');
    cascadeBar.append(
      mk('span', t('orchestration.overview.reverify_banner', {
        count: reverifySlices.length,
        modules: formatList(reverifySlices.map(s => s.displayName)),
      })),
      (() => {
        const clearBtn = mk('button', t('orchestration.completed_all'), 'st-btn st-btn-xs');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', async () => {
          for (const s of reverifySlices) s.needsReverify = false;
          await opts.onFlushSave?.();
          opts.onToast?.(t('orchestration.all_downstream_module_completed_recheck'), { tone: 'emerald' });
          onStateChange();
        });
        return clearBtn;
      })(),
    );
    overviewRoot.append(cascadeBar);
  }

  // Header controls
  const headBar = mk('div', null, 'st-focus-subbar');
  const titleLeft = mk('div');
  titleLeft.append(
    mk('h1', t('orchestration.global_module_overview_dependency_impact'), 'st-focus-h2'),
    mk('div', t('orchestration.module_card_view_downstream_impact_interrupt_rule_wizard_in_progress_edit_draft'), 'st-muted-xs'),
  );
  const headActions = mk('div', null, 'st-focus-title-row');
  headActions.append(
    testBtn(t('orchestration.custom'), 'overview-customize-pipeline-btn', 'st-btn st-btn-xs', () => {
      extra.customizeModalOpen = true;
      onStateChange();
    }),
    testBtn(t('orchestration.official_publish_gate'), 'l3-release-open-btn', `st-btn st-btn-xs${extra.l3Open ? ' st-btn-primary' : ''}`, async () => {
      if (fleetBlockers.releaseBlocked) return;
      extra.l3Open = !extra.l3Open;
      onStateChange();
      if (extra.l3Open && !extra.l3Result) {
        const res = await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/release/preflight',
          { method: 'GET' },
          () => ({
            ok: true,
            signingReady: true,
            cleanroomOk: true,
            summary: t('orchestration.config_full_privacy_verify_passed_items_internal_step'),
          }),
        );
        extra.l3Result = res.data;
        onStateChange();
      }
    }, fleetBlockers.releaseBlocked),
  );
  headBar.append(titleLeft, headActions);
  overviewRoot.append(headBar);

  if (opts.showTaskFleetDualPane !== false) {
    overviewRoot.append(renderTaskFleetDualPane(doc, state, safeNav, extra, opts, onStateChange));
  }

  if (extra.l3Open) {
    const preflightBar = mk('div', null, 'st-notice-banner is-info');
    preflightBar.setAttribute('data-testid', 'l3-release-preflight-bar');
    if (extra.l3Result) preflightBar.dataset.preflightLoaded = '1';
    preflightBar.append(
      mk('span', t('orchestration.overview.release_preflight', {
        summary: extra.l3Result?.summary || t('orchestration.overview.release_preflight_ready'),
      })),
      testBtn(t('orchestration.local'), 'l3-release-dry-run-btn', 'st-btn st-btn-primary st-btn-xs', async () => {
        try {
          await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/release/dry-run',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                tier: extra.l3Result?.tier || 'L1',
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, themesPreviewed: ['light', 'dark'] }),
          );
          opts.onToast?.(t('orchestration.completed_local_note_preview_remote_write'), { tone: 'emerald' });
        } catch (err) {
          opts.onToast?.(resolveServerMessage(err, 'orchestration.intercept'), { tone: 'warn' });
        }
      }),
    );
    overviewRoot.append(preflightBar);
  }

  // Portfolio readonly summary table
  const portfolioCard = mk('section', null, 'st-card st-focus-card');
  const pHead = mk('div', null, 'st-focus-card-head');
  pHead.append(mk('strong', t('orchestration.readonly_board')), badge(t('orchestration.readonly_summary_auto'), 'zinc'));
  portfolioCard.append(pHead);

  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const hRow = mk('tr');
  for (const h of [t('orchestration.module_name'), t('orchestration.text_ui_4621'), t('orchestration.current_online_version'), t('orchestration.upstream_dependency'), t('orchestration.status')]) hRow.append(mk('th', h));
  thead.append(hRow);
  const tbody = mk('tbody');
  for (const s of visibleSlices) {
    const tr = mk('tr');
    const depsText = (s.dependsOnSliceIds || []).length > 0
      ? formatList(s.dependsOnSliceIds.map(id => slicesById[id]?.displayName || id))
      : t('orchestration.none_upstream_dependency');
    const stateLabel = s.needsReverify
      ? t('orchestration.recheck')
      : (s.runStatus === 'paused' ? t('orchestration.paused_pending_fill') : (s.draftDirty ? t('orchestration.draft_disabled') : t('orchestration.ready')));
    const stateTone = s.needsReverify ? 'amber' : (s.runStatus === 'paused' ? 'indigo' : (s.draftDirty ? 'zinc' : 'emerald'));
    const tdState = mk('td');
    tdState.append(badge(stateLabel, stateTone, { withDot: true }));
    tr.append(
      mk('td', s.displayName),
      mk('td', getArtifactKindLabel(s.artifactKind)),
      mk('td', s.verifiedReleaseId || t('orchestration.disabled')),
      mk('td', depsText),
      tdState,
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  portfolioCard.append(tbl);
  overviewRoot.append(portfolioCard);

  // Module bento cards with transitive dependency closure highlights
  const cardsSection = mk('section', null, 'st-card st-focus-card');
  const cHead = mk('div', null, 'st-focus-card-head');
  const legend = mk('div', null, 'st-focus-title-row');
  legend.append(
    badge(t('orchestration.module_dependency_upstream'), 'indigo'),
    badge(t('orchestration.module_impact_all_downstream'), 'amber'),
  );
  cHead.append(mk('strong', t('orchestration.module_card_view_dependency_wizard_draft')), legend);
  cardsSection.append(cHead);

  const grid = mk('div', null, 'st-overview-bento-grid');
  for (const s of visibleSlices) {
    const isInspected = s.sliceId === inspectedId;
    const isUp = upstreamIds.has(s.sliceId);
    const isDown = downstreamIds.has(s.sliceId);
    const relCls = isInspected ? ' is-inspected' : (isUp ? ' is-upstream-hi' : (isDown ? ' is-downstream-hi' : ''));

    const card = mk('div', null, `st-overview-slice-card${relCls}`);
    card.setAttribute('data-testid', `overview-slice-card-${s.sliceId}`);
    card.addEventListener('click', () => {
      // 只改浏览游标 overviewCursor，严禁改动 activeWizardSliceId
      if (safeNav) inspectSliceInOverview(safeNav, s.sliceId);
      onStateChange();
    });

    const cardTop = mk('div', null, 'st-focus-card-head');
    cardTop.append(
      mk('strong', s.displayName),
      badge(
        isInspected ? t('orchestration.in_progress_overview_view') : (isUp ? t('orchestration.dependency_upstream') : (isDown ? t('orchestration.impact_downstream') : (s.needsReverify ? t('orchestration.text_ui_1218') : t('orchestration.text_ui_4636')))),
        isInspected ? 'zinc' : (isUp ? 'indigo' : (isDown || s.needsReverify ? 'amber' : 'emerald')),
      ),
    );
    const metaLine = mk('div', t('orchestration.overview.slice_meta', {
      kind: getArtifactKindLabel(s.artifactKind),
      release: s.verifiedReleaseId || t('orchestration.overview.release_not_enabled'),
    }), 'st-muted-xs');
    const statusBadge = badge(s.needsReverify ? t('orchestration.recheck') : (s.draftDirty ? t('orchestration.disabled_draft') : t('orchestration.baseline')), s.needsReverify ? 'amber' : 'emerald', { withDot: true });

    const cardFoot = mk('div', null, 'st-focus-title-row');
    const editBtn = testBtn(t('orchestration.wizard_continue_edit'), 'overview-edit-in-wizard-btn', 'st-btn st-btn-xs', ev => {
      ev?.stopPropagation?.();
      if (typeof onEditSliceInWizard === 'function') {
        onEditSliceInWizard(s.sliceId);
      } else if (safeNav) {
        safeNav.activeWizardSliceId = s.sliceId;
        safeNav.triView = 'wizard';
        onStateChange();
      }
    });
    cardFoot.append(editBtn);

    card.append(cardTop, metaLine, statusBadge, cardFoot);
    grid.append(card);
  }
  cardsSection.append(grid);
  overviewRoot.append(cardsSection);

  // Secondary collapsible 开发者详情 (mounts legacy panels cleanly)
  if (!skipDevDetailsCard) {
    const devCard = mk('section', null, 'st-card st-focus-card');
    const devHeader = mk('div', null, 'st-focus-card-head');
    const devInfo = mk('div');
    devInfo.append(
      mk('strong', t('orchestration.dev_details')),
      mk('span', ` ${t('orchestration.overview.developer_details_hint')}`, 'st-muted-xs'),
    );
    const isDevExpanded = Boolean(safeNav?.developerDetailsExpanded);
    const toggleBtn = testBtn(
      isDevExpanded ? t('orchestration.collapse_dev_details') : t('orchestration.expand_dev_details'),
      'overview-dev-details-toggle',
      'st-btn st-btn-xs',
      () => {
        if (typeof onToggleDevDetails === 'function') {
          onToggleDevDetails();
        } else if (safeNav) {
          safeNav.developerDetailsExpanded = !safeNav.developerDetailsExpanded;
          onStateChange();
        }
      },
    );
    toggleBtn.id = 'overviewDevDetailsToggle';
    toggleBtn.setAttribute('aria-expanded', String(isDevExpanded));
    devHeader.append(devInfo, toggleBtn);
    devCard.append(devHeader);

    if (devPanelHostNode) {
      devPanelHostNode.hidden = !isDevExpanded;
      devPanelHostNode.setAttribute('data-testid', 'overview-dev-details-panel');
      devCard.append(devPanelHostNode);
    } else {
      const devPanel = mk('div', null, 'st-overview-dev-panel');
      devPanel.id = 'overviewDevDetailsPanel';
      devPanel.setAttribute('data-testid', 'overview-dev-details-panel');
      devPanel.hidden = !isDevExpanded;

      const devTabs = mk('div', null, 'st-focus-title-row');
      const activeDevTab = safeNav?.overviewCursor?.devDetailsActiveTab || 'workbench';
      for (const [tabId, lbl] of [
        ['workbench', t('orchestration.guided_wizard')],
        ['lifecycle', t('orchestration.full_lifecycle_collab')],
        ['review', t('orchestration.review_and_align')],
        ['graph', t('orchestration.artifact_graph')],
        ['runtime', t('orchestration.runtime_monitor')],
        ['guide', t('orchestration.user_manual')],
      ]) {
        const tb = mk('button', lbl, `st-btn st-btn-xs${activeDevTab === tabId ? ' is-active st-btn-primary' : ''}`);
        tb.type = 'button';
        tb.dataset.tab = tabId;
        tb.addEventListener('click', () => {
          if (typeof onSelectDevTab === 'function') onSelectDevTab(tabId);
          else if (safeNav?.overviewCursor) {
            safeNav.overviewCursor.devDetailsActiveTab = tabId;
            onStateChange();
          }
        });
        devTabs.append(tb);
      }
      const diagNote = mk('div', t('orchestration.readonly_diagnostic_summary_lock_restart_status_save_local_independent_managed_dir'), 'st-muted-xs');
      devPanel.append(devTabs, diagNote);
      devCard.append(devPanel);
    }

    overviewRoot.append(devCard);
  }

  const modalNode = renderCustomizePipelineModal(doc, safeNav, extra, opts);
  if (modalNode) overviewRoot.append(modalNode);

  preserveScrollAndFocus(host, () => {
    host.replaceChildren(overviewRoot);
  }, { doc });
}
