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
// 模块 2 需求清单与方案设计主视图装配与子页签路由

import { t } from '../../i18n.mjs';
import { appActions } from '../app/state-and-dom.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderSlicesBoardView } from '../guided-workbench-ui.mjs';
import {
  computeActiveReviewGateState,
  createDom,
  hasValidSelectedRepo,
  renderEmptyNoRepoPlaceholder,
  renderStage2InlineSubTabs,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import {
  normalizeRequirementsPayload,
  renderRequirementsSummaryStrip,
} from './requirements-mod-shared.mjs';
import { renderRequirementsLedgerSection } from './requirements-mod-ledger.mjs';

function computeRequirementsCounts(items) {
  return {
    total: items.length,
    verified: items.filter(x => (x.computedSatisfaction || x.satisfaction || x.derivedStatus) === 'verified_satisfied').length,
    retained: items.filter(x => (x.disposition || 'retained') === 'retained').length,
    deferred: items.filter(x => x.disposition === 'deferred').length,
    merged: items.filter(x => x.disposition === 'merged').length,
    abandoned: items.filter(x => x.disposition === 'abandoned').length,
  };
}

export function refreshRequirementsSummaryStripIfActive(ctx) {
  if (!ctx || !ctx.state || ctx.state.cleanTab !== 'requirements') return null;
  const {
    doc = document,
    state,
    opts,
    rq,
    curRepoId,
    writable = true,
    snap,
    triggerLoadRequirements,
    remountRequirementsIfActive,
  } = ctx;
  const latestRepoId = state.repoId || curRepoId || 'default';
  const latestSnap = state.snap || snap;
  const latestWritable = typeof state.writable === 'boolean' ? state.writable : writable;
  const payload = rq.dataByRepo[latestRepoId] || normalizeRequirementsPayload(null, latestSnap);
  const items = payload.requirements || [];
  const counts = computeRequirementsCounts(items);
  const isUnconfRepo = latestSnap?.configStatus === 'unconfigured';
  return renderRequirementsSummaryStrip(doc, {
    state,
    snap: latestSnap,
    opts: { ...opts, snap: latestSnap, repoId: latestRepoId, writable: latestWritable },
    rq,
    curRepoId: latestRepoId,
    writable: latestWritable,
    isUnconfRepo,
    counts,
    triggerLoadRequirements,
    remountRequirementsIfActive,
  });
}

export function renderRequirementsModuleHost(host, opts = {}, { remountRequirements }) {
  const {
    doc = document,
    state,
    repoId,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onCopyText,
    onRefreshRepo,
    onOpenExecutionDrawer,
    renderReviewHost,
  } = opts;
  const { mk } = createDom(doc);
  if (!hasValidSelectedRepo(state, { repoId, repo: opts.repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'requirements',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const cleanState = ensureCleanShellState(state);
  const rq = cleanState.requirements;
  const curRepoId = repoId || state.repoId || 'default';
  const remountRequirementsIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'requirements') && (!state?.repoId || state.repoId === curRepoId)) {
      remountRequirements();
    }
  };

  const triggerLoadRequirements = (force = false) => {
    if (!force && (Object.hasOwn(rq.dataByRepo, curRepoId) || rq.loadingByRepo[curRepoId])) return;
    if (typeof apiJson !== 'function') return;
    rq.loadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(res, snap);
      })
      .catch(() => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(null, snap);
      })
      .finally(() => {
        rq.loadingByRepo[curRepoId] = false;
        if (state.cleanTab === 'requirements' && state.repoId === curRepoId && rq.subView === 'ledger') {
          remountRequirementsIfActive();
        }
      });
  };

  if (rq.subView === 'ledger') {
    triggerLoadRequirements(false);
  }
  if (!state.wbSlicesBoard && !rq._slicesLoading && typeof apiJson === 'function' && snap?.configStatus !== 'unconfigured') {
    rq._slicesLoading = true;
    const forceSlicesRefresh = Boolean(rq._slicesForceRefresh);
    rq._slicesForceRefresh = false;
    const slicesQs = `repo=${encodeURIComponent(curRepoId)}${forceSlicesRefresh ? '&refresh=1' : ''}`;
    void apiJson(`/api/studio/workbench/slices-board?${slicesQs}`)
      .then(res => { state.wbSlicesBoard = res || { slices: [], triage: {} }; })
      .catch(() => { state.wbSlicesBoard = { slices: [], triage: {} }; })
      .finally(() => {
        rq._slicesLoading = false;
        opts.onRefreshRail?.();
        if (state.cleanTab === 'requirements' && state.repoId === curRepoId && rq.subView === 'slices') {
          remountRequirementsIfActive();
        }
      });
  }

  let activeStripEl = null;
  const stripCtx = {
    doc,
    state,
    opts,
    rq,
    curRepoId,
    writable,
    snap,
    triggerLoadRequirements,
    remountRequirementsIfActive,
  };
  const refreshStrip = () => {
    const nextStripEl = refreshRequirementsSummaryStripIfActive(stripCtx);
    if (nextStripEl && activeStripEl?.parentNode) {
      activeStripEl.replaceWith(nextStripEl);
      activeStripEl = nextStripEl;
    } else if (!nextStripEl && activeStripEl?.parentNode) {
      activeStripEl.remove();
      activeStripEl = null;
    }
    return nextStripEl;
  };
  if (appActions && typeof appActions === 'object') {
    appActions.refreshCleanRequirementsSummaryStrip = refreshStrip;
  }
  if (opts.appActions && typeof opts.appActions === 'object') {
    opts.appActions.refreshCleanRequirementsSummaryStrip = refreshStrip;
  }

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-requirements');

    const payload = rq.dataByRepo[curRepoId] || normalizeRequirementsPayload(null, snap);
    const items = payload.requirements || [];
    const counts = computeRequirementsCounts(items);
    const isUnconfRepo = snap?.configStatus === 'unconfigured';

    const stripEl = renderRequirementsSummaryStrip(doc, {
      state,
      snap,
      opts,
      rq,
      curRepoId,
      writable,
      isUnconfRepo,
      counts,
      triggerLoadRequirements,
      remountRequirementsIfActive,
    });
    activeStripEl = stripEl || null;
    const revGate = computeActiveReviewGateState(state, snap, curRepoId);
    const revDecided = revGate.humanDecided ?? ((revGate.activeApproved || 0) + (revGate.changesCount || 0) + (revGate.activeDeferred || 0));
    const inlineSubTabs = renderStage2InlineSubTabs(doc, {
      activeTab: 'requirements',
      activeSubView: rq.subView || 'ledger',
      reviewDecided: revDecided,
      reviewTotal: revGate.activeTotal || 0,
      reviewHumanDecided: revGate.humanDecided ?? 0,
      reviewHumanPending: revGate.humanPending ?? 0,
      reviewMissingIndependentReceiptCount: revGate.missingIndependentReceiptCount || 0,
      onSwitchTab: nextTab => {
        if (typeof opts.onOpenTab === 'function') opts.onOpenTab(nextTab);
        else appActions?.switchCleanTab?.(nextTab);
      },
      onSwitchSubView: svKey => {
        if (!svKey) return;
        rq.subView = svKey;
        remountRequirementsIfActive();
        const mc = doc?.querySelector?.('#st-main-canvas');
        if (mc) mc.scrollTop = 0;
        opts.onSubViewChange?.(svKey);
      },
    });
    const s1Header = mk('div', null, `st-stage2-s1-header${stripEl ? '' : ' is-subtabs-only'}`);
    if (stripEl) s1Header.append(stripEl);
    s1Header.append(inlineSubTabs);
    wrap.append(s1Header);

    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    if (rq.subView === 'slices') {
      const slicesHost = mk('div');
      slicesHost.append(renderSlicesBoardView(doc, state, {
        repoId: curRepoId,
        snap,
        writable,
        apiJson,
        onStateChange: () => remountRequirementsIfActive(),
        onOpenExecutionDrawer,
        onToast,
      }));
      primaryCanvas.append(slicesHost);
      wrap.append(primaryCanvas);
      host.append(wrap);
      return;
    }

    if (rq.subView === 'review') {
      const revSlot = mk('div', null, 'clean-req-review-slot');
      primaryCanvas.append(revSlot);
      wrap.append(primaryCanvas);

      const reqRevFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      reqRevFold.setAttribute('data-testid', 'req-diagnostics-fold');
      reqRevFold.setAttribute('data-preserve-key', 'req-diagnostics-fold');
      reqRevFold.append(mk('summary', t('requirements.requirement_ledger_source_write_permission')));
      const foldBody = mk('div', null, 'st-page-diagnostics-body');
      foldBody.append(mk(
        'div',
        t('requirements.ledger_source_permission_line', { source: payload.ledgerPath || (isUnconfRepo ? t('requirements.ledger_source_isolated') : 'artifacts/requirements'), permission: (payload.readonly || !writable) ? t('requirements.ledger_source_readonly') : t('requirements.ledger_source_writable') }),
        'st-muted-xs st-tabular',
      ));
      reqRevFold.append(foldBody);
      wrap.append(reqRevFold);

      host.append(wrap);
      if (typeof renderReviewHost === 'function') {
        renderReviewHost(revSlot);
      } else {
        revSlot.append(mk('div', t('requirements.master_container_item_by_item_read_review'), 'st-muted-xs'));
      }
      return;
    }

    renderRequirementsLedgerSection(doc, {
      state,
      opts,
      rq,
      curRepoId,
      snap,
      writable,
      isUnconfRepo,
      payload,
      items,
      counts,
      apiJson,
      apiPost,
      onToast,
      onCopyText,
      onRefreshRepo,
      triggerLoadRequirements,
      remountRequirementsIfActive,
      primaryCanvas,
      wrap,
    });

    host.append(wrap);
  }, { doc });
  opts.onAfterModuleRender?.();
}
