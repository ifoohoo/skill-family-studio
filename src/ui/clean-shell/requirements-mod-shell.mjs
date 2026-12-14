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

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderSlicesBoardView } from '../guided-workbench-ui.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import {
  normalizeRequirementsPayload,
  renderRequirementsSummaryStrip,
} from './requirements-mod-shared.mjs';
import { renderRequirementsLedgerSection } from './requirements-mod-ledger.mjs';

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
  const { mk, testBtn } = createDom(doc);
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

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-requirements');

    const payload = rq.dataByRepo[curRepoId] || normalizeRequirementsPayload(null, snap);
    const items = payload.requirements || [];
    const counts = {
      total: items.length,
      verified: items.filter(x => (x.computedSatisfaction || x.satisfaction || x.derivedStatus) === 'verified_satisfied').length,
      retained: items.filter(x => (x.disposition || 'retained') === 'retained').length,
      deferred: items.filter(x => x.disposition === 'deferred').length,
      merged: items.filter(x => x.disposition === 'merged').length,
      abandoned: items.filter(x => x.disposition === 'abandoned').length,
    };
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
    if (stripEl) wrap.append(stripEl);

    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    const hasTopbarStage2Subtabs = Boolean(doc?.querySelector?.('#studioStage2SubBar [data-stage2-sub="review"], #studioModuleTabBar [data-stage2-sub="review"]'));
    if (!hasTopbarStage2Subtabs) {
      const subNav = mk('div', null, 'st-card st-clean-subnav');
      const pills = mk('div', null, 'st-segmented-control');
      for (const [svKey, svLbl, tid] of [
        ['ledger', '需求清单与查重', 'req-subview-ledger'],
        ['slices', '拆分进度与变更影响', 'req-subview-slices'],
        ['review', '逐篇文档审阅', 'req-subview-review'],
      ]) {
        pills.append(
          testBtn(svLbl, tid, `st-seg-btn${rq.subView === svKey ? ' is-active' : ''}`, () => {
            rq.subView = svKey;
            remountRequirementsIfActive();
            const mc = doc?.querySelector?.('#st-main-canvas');
            if (mc) mc.scrollTop = 0;
            opts.onSubViewChange?.(svKey);
          }),
        );
      }
      subNav.append(pills);
      primaryCanvas.append(subNav);
    }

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
      reqRevFold.append(mk('summary', '需求台账来源与写入权限明细'));
      const foldBody = mk('div', null, 'st-page-diagnostics-body');
      foldBody.append(mk(
        'div',
        `台账来源：${payload.ledgerPath || (isUnconfRepo ? '本机隔离台账' : 'artifacts/requirements')} | 写入权限：${payload.readonly || !writable ? '只读' : '可写'}`,
        'st-muted-xs st-tabular',
      ));
      reqRevFold.append(foldBody);
      wrap.append(reqRevFold);

      host.append(wrap);
      if (typeof renderReviewHost === 'function') {
        renderReviewHost(revSlot);
      } else {
        revSlot.append(mk('div', '请在主控制台容器内查看逐篇阅读审阅树。', 'st-muted-xs'));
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
