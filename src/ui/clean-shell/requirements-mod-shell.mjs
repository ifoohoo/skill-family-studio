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
import {
  rememberStage2TabSelection,
  resolveRepoStage2SubView,
} from './stage2-tab-memory.mjs';
import { ensureCleanShellState, syncRepoRequirementCountFromPayload } from './state-and-tree.mjs';
import { syncStage2ReviewTallyStripInDom } from './stage2-tally-sync.mjs';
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

function resolvePromptRepo(stateObj, repoId) {
  const repos = Array.isArray(stateObj?.repos) ? stateObj.repos : [];
  return repos.find(r => r && String(r.id) === String(repoId)) || null;
}

export function resolveStage2RequirementTotal(stateObj, repoId) {
  const rid = String(repoId || stateObj?.repoId || '').trim();
  const payload = stateObj?._cleanShell?.requirements?.dataByRepo?.[rid];
  if (payload && Array.isArray(payload.requirements)) return payload.requirements.length;
  const snap = stateObj?.snap || {};
  if (Array.isArray(snap.requirements)) return snap.requirements.length;
  const reqNodes = Array.isArray(snap.nodes) ? snap.nodes.filter(n => n && n.type === 'requirement') : [];
  if (reqNodes.length > 0) return reqNodes.length;
  const repo = resolvePromptRepo(stateObj, rid);
  const rc = Number(repo?.requirementCount);
  return Number.isFinite(rc) ? rc : 0;
}

function resolvePromptProfileLabel(stateObj, repo) {
  const snap = stateObj?.snap || {};
  const profileContext = snap.profileContext || stateObj?.repoData?.profileContext || repo?.profileContext || stateObj?.profileContext || null;
  const declaredSpecs = [
    ...(Array.isArray(profileContext?.declaredSpecs) ? profileContext.declaredSpecs : []),
    ...(Array.isArray(repo?.declaredSpecs) ? repo.declaredSpecs : []),
  ].map(String).filter(Boolean);
  const stackSignals = profileContext?.stackSignals || repo?.stackSignals || snap?.stackSignals || null;
  const languages = Array.isArray(stackSignals?.languages)
    ? stackSignals.languages.map(String).filter(Boolean)
    : (Array.isArray(repo?.languages) ? repo.languages.map(String).filter(Boolean) : []);
  const explicit = String(repo?.profileLabel || repo?.profileName || repo?.profile || repo?.stack || repo?.repoKind || '').trim();
  if (explicit) return explicit;
  if (declaredSpecs.length > 0) return [...new Set(declaredSpecs)].join(' + ');
  if (languages.length > 0) return languages.join(' / ');
  if (profileContext && profileContext.hasSkillFamilyPack === true) return t('dialogue.stage2_empty_profile_skill_family');
  return t('dialogue.stage2_empty_profile_general_engineering');
}

function resolveStage1Summary(dlg, stateObj, repo, repoId) {
  const candidates = [];
  const clarify = dlg?.clarifyDraftByRepo?.[repoId] || dlg?.clarifyTreeDraft || dlg?.clarifyStateByRepo?.[repoId]?.clarify || null;
  if (clarify && typeof clarify === 'object') {
    if (typeof clarify.summary === 'string') candidates.push(clarify.summary);
    const dims = clarify.dimensions && typeof clarify.dimensions === 'object' ? clarify.dimensions : {};
    for (const dim of Object.values(dims)) {
      if (!dim || typeof dim !== 'object') continue;
      const txt = dim.conclusion || dim.summary || dim.answer || dim.text || '';
      if (typeof txt === 'string' && txt.trim()) candidates.push(txt);
    }
  }
  const meta = dlg?.activeSessionMetaByRepo?.[repoId] || null;
  if (typeof meta?.title === 'string' && meta.title.trim()) candidates.push(meta.title);
  if (typeof meta?.anchor?.title === 'string' && meta.anchor.title.trim()) candidates.push(meta.anchor.title);
  const turns = Array.isArray(dlg?.turnsByRepo?.[repoId]) ? dlg.turnsByRepo[repoId] : [];
  for (let idx = turns.length - 1; idx >= 0; idx -= 1) {
    const txt = String(turns[idx]?.text || turns[idx]?.thought || '').replace(/\s+/g, ' ').trim();
    if (txt) { candidates.push(txt); break; }
  }
  const snap = stateObj?.snap || {};
  const repoSummary = repo?.summary || repo?.description || snap.summary || snap.description || '';
  if (typeof repoSummary === 'string' && repoSummary.trim()) candidates.push(repoSummary);
  const picked = candidates.map(item => String(item || '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
  return picked.length > 64 ? `${picked.slice(0, 64)}...` : picked;
}

export function deriveStage2EmptyQuickPrompts({ state: stateObj = state, dlg = null, repoId = null } = {}) {
  const activeState = stateObj || {};
  const rid = String(repoId || activeState.repoId || '').trim();
  if (!rid) return null;
  if (resolveStage2RequirementTotal(activeState, rid) > 0) return null;
  const repo = resolvePromptRepo(activeState, rid);
  const snap = activeState.snap || {};
  const projectName = String(repo?.displayName || repo?.name || snap.repoName || snap.projectName || rid).trim();
  const profileLabel = resolvePromptProfileLabel(activeState, repo);
  const dialogueState = dlg || activeState._cleanShell?.dialogue || null;
  const stage1Summary = resolveStage1Summary(dialogueState, activeState, repo, rid);
  const params = { project_name: projectName, profile_label: profileLabel, stage1_summary: stage1Summary };
  const first = stage1Summary
    ? t('dialogue.stage2_empty_quick_prompt_with_summary', params)
    : t('dialogue.stage2_empty_quick_prompt_without_summary', params);
  const second = stage1Summary
    ? t('dialogue.stage2_empty_quick_prompt_priority_with_summary', params)
    : t('dialogue.stage2_empty_quick_prompt_priority_without_summary', params);
  return [
    { prompt: first, autoSend: false },
    { prompt: second, autoSend: false },
  ];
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
  const activeSubView = resolveRepoStage2SubView(rq, curRepoId);
  const remountRequirementsIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'requirements') && (!state?.repoId || state.repoId === curRepoId)) {
      remountRequirements();
    }
  };

  const triggerLoadRequirements = (force = false) => {
    const isStale = Boolean(rq.staleByRepo?.[curRepoId]);
    const effectiveForce = Boolean(force || isStale);
    if (!effectiveForce && (Object.hasOwn(rq.dataByRepo, curRepoId) || rq.loadingByRepo[curRepoId])) return;
    if (rq.loadingByRepo[curRepoId] && !effectiveForce) return;
    if (rq.loadingByRepo[curRepoId] && rq._loadingForcedByRepo?.[curRepoId]) return;
    if (typeof apiJson !== 'function') return;
    if (effectiveForce && state.docCache && typeof state.docCache.clear === 'function') state.docCache.clear();
    rq._loadingForcedByRepo = rq._loadingForcedByRepo || {};
    rq._loadingForcedByRepo[curRepoId] = effectiveForce;
    if (effectiveForce) delete rq.staleByRepo[curRepoId];
    rq.loadingByRepo[curRepoId] = true;
    const reqUrl = `/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}${effectiveForce ? '&refresh=1' : ''}`;
    void Promise.all([
      apiJson(reqUrl, { cache: 'no-store' }),
      effectiveForce && typeof onRefreshRepo === 'function' ? Promise.resolve(onRefreshRepo()).catch(() => null) : Promise.resolve(null),
    ])
      .then(([res]) => {
        if (res && res.ok === false) {
          if (!Object.hasOwn(rq.dataByRepo, curRepoId)) rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(null, state.snap || snap);
          return;
        }
        const latestSnap = state.snap || snap;
        const normalized = normalizeRequirementsPayload(res, latestSnap);
        rq.dataByRepo[curRepoId] = normalized;
        if (syncRepoRequirementCountFromPayload(state, curRepoId, normalized) !== null) {
          appActions?.renderV8Sidebar?.();
        }
      })
      .catch(() => {
        if (!Object.hasOwn(rq.dataByRepo, curRepoId)) {
          rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(null, state.snap || snap);
        }
      })
      .finally(() => {
        rq.loadingByRepo[curRepoId] = false;
        if (rq._loadingForcedByRepo) delete rq._loadingForcedByRepo[curRepoId];
        if (state.cleanTab === 'requirements' && state.repoId === curRepoId && resolveRepoStage2SubView(rq, curRepoId) === 'ledger') {
          remountRequirementsIfActive();
        }
      });
  };

  if (activeSubView === 'ledger') {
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
        if (state.cleanTab === 'requirements' && state.repoId === curRepoId && resolveRepoStage2SubView(rq, curRepoId) === 'slices') {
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
    syncStage2ReviewTallyStripInDom(doc, computeActiveReviewGateState(state, state.snap || snap, state.repoId || curRepoId || 'default'));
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
      activeSubView,
      reviewDecided: revDecided,
      reviewTotal: revGate.activeTotal || 0,
      reviewBaselineTotal: revGate.baselineTotal || 0,
      reviewReferenceTotal: revGate.referenceTotal || 0,
      reviewHumanDecided: revGate.humanDecided ?? 0,
      reviewHumanPending: revGate.humanPending ?? 0,
      reviewMissingIndependentReceiptCount: revGate.missingIndependentReceiptCount || 0,
      onSwitchTab: nextTab => {
        if (nextTab === 'graph') {
          rememberStage2TabSelection(rq, curRepoId, { cleanTab: 'graph', subView: activeSubView });
        }
        if (typeof opts.onOpenTab === 'function') opts.onOpenTab(nextTab);
        else appActions?.switchCleanTab?.(nextTab);
      },
      onSwitchSubView: svKey => {
        if (!svKey) return;
        rememberStage2TabSelection(rq, curRepoId, { cleanTab: 'requirements', subView: svKey });
        if (svKey === 'review') state._reviewUserSelected = false;
        remountRequirementsIfActive();
        const mc = doc?.querySelector?.('#st-main-canvas');
        if (mc) mc.scrollTop = 0;
        opts.onSubViewChange?.(svKey);
      },
    });
    const inlineSubTabsTally = inlineSubTabs?.__stage2ReviewTallyStrip || null;
    const s1Header = mk('div', null, `st-stage2-s1-header${stripEl ? '' : ' is-subtabs-only'}`);
    if (stripEl) s1Header.append(stripEl);
    s1Header.append(inlineSubTabs);
    if (inlineSubTabsTally) s1Header.append(inlineSubTabsTally);
    wrap.append(s1Header);

    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    if (activeSubView === 'slices') {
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

    if (activeSubView === 'review') {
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
