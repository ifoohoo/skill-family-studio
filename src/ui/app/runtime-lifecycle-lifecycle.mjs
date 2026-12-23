// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 全周期协同矩阵、引导向导工作台、执行抽屉与开发者页签调度。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  mountExecutionDrawer,
  mountGuidedWorkbenchPanel,
} from '../guided-workbench-ui.mjs';
import { ALLOWED_DRAWER_ACTION_IDS } from '../guided-workbench/execution-drawer.mjs';
import { mountLifecyclePanel } from '../lifecycle-ui.mjs';
import { appActions, el, state } from './state-and-dom.mjs';
import {
  apiJson,
  copyTextToClipboard,
  showStudioToast,
} from './api-and-feedback.mjs';
import { renderRuntimePanel } from './runtime-lifecycle-runtime.mjs';

let lifecycleLoadSeq = 0;

export async function renderLifecyclePanel({ forceRefresh = false } = {}) {
  const host = document.getElementById('st-panel-lifecycle');
  if (!host) return;
  const mySeq = ++lifecycleLoadSeq;
  if (!state.lifecycleData) {
    host.replaceChildren(el('p', t('common.in_progress_execute_ecosystem_readonly_probe_version_git_tag_foundation_track_sha_256_receipt_milestone'), 'st-muted-xs'));
  }
  if (forceRefresh || !state.lifecycleData) {
    try {
      const lcParams = new URLSearchParams();
      if (state.repoId) lcParams.set('repo', state.repoId);
      if (forceRefresh) lcParams.set('refresh', '1');
      const qs = lcParams.toString() ? `?${lcParams.toString()}` : '';
      const [lcRes, wizCat] = await Promise.all([
        apiJson(`/api/studio/lifecycle${qs}`),
        state.wizardCatalog ? Promise.resolve(state.wizardCatalog) : apiJson('/api/studio/wizard/catalog').catch(() => null),
      ]);
      if (mySeq !== lifecycleLoadSeq) return;
      state.lifecycleData = lcRes;
      if (wizCat) state.wizardCatalog = wizCat;
      if (lcRes.available) {
        state.lifecycleSummary = {
          available: true,
          ownedByCurrentRepo: Boolean(lcRes.ownedByCurrentRepo ?? state.lifecycleSummary?.ownedByCurrentRepo),
          hostRepoId: lcRes.hostRepoId,
          subject: lcRes.subject,
          ringByRepoName: lcRes.ringByRepoName || {},
        };
        appActions.syncLifecycleTabVisibility();
      } else {
        appActions.syncRepoLifecycleOwnership(state.repoId, Boolean(lcRes.ownedByCurrentRepo));
      }
    } catch (err) {
      if (mySeq !== lifecycleLoadSeq) return;
      host.replaceChildren(el('p', t('common.load_full_lifecycle_collab_probe_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), 'st-muted-xs'));
      return;
    }
  }

  let wizardCatalogFetchPending = false;
  const paint = () => {
    if (state.lcSubView === 'wizard' && !state.wizardCatalog && !wizardCatalogFetchPending) {
      wizardCatalogFetchPending = true;
      apiJson('/api/studio/wizard/catalog')
        .then(cat => {
          if (cat) {
            state.wizardCatalog = cat;
            if (mySeq === lifecycleLoadSeq) paint();
          }
        })
        .catch(() => {})
        .finally(() => { wizardCatalogFetchPending = false; });
    }
    mountLifecyclePanel(host, {
      data: state.lifecycleData,
      state,
      doc: document,
      writable: state.writable,
      apiJson,
      wizardCatalog: state.wizardCatalog,
      onWizardCreated: async created => {
        if (created?.ecosystem) {
          await appActions.applyEcosystemUpdate(created.ecosystem, created.addedRepoId);
        }
        showStudioToast(t('common.passed_template_wizard_create_project_created_project_projectname_created_project_projectid', { project_name: created?.project?.projectName || created?.project?.projectId || '' }), { tone: 'emerald' });
        if (created?.addedRepoId) appActions.switchTab('graph');
      },
      onStateChange: paint,
      onRefresh: async btn => {
        if (btn) { btn.disabled = true; btn.textContent = t('common.probe_scan'); }
        await renderLifecyclePanel({ forceRefresh: true });
        showStudioToast(t('common.done_full_lifecycle_readonly_probe'), { tone: 'emerald' });
      },
      onSelectRepo: async nextRepoId => {
        if (!nextRepoId) return;
        await appActions.selectRepo(nextRepoId, { skipRender: true });
        const hitRepo = state.repos.find(r => r.id === nextRepoId);
        showStudioToast(t('common.switched_current_repo_hitrepo_displayname_hitrepo_name_nextrepoid_in_progress_open_review_and_align_view', { display_name: hitRepo?.displayName || hitRepo?.name || nextRepoId }), { tone: 'emerald' });
        appActions.switchTab('review');
      },
      onOpenDoc: async (hostRepoId, docPath) => {
        const targetRepoId = hostRepoId || state.repoId;
        if (targetRepoId && targetRepoId !== state.repoId) {
          await appActions.selectRepo(targetRepoId, { skipRender: true });
        }
        const clean = String(docPath || '').trim();
        const items = [...(state.snap?.reviewItems || []), ...(state.snap?.nodes || [])];
        const hit = items.find(i => i.path === clean || i.uid === clean);
        if (hit) {
          state.selectedUid = hit.uid;
          state.selectedAnchor = null;
          state.reviewMode = 'reader';
          appActions.switchTab('review');
        } else {
          showStudioToast(t('common.hint_workspace_review_dir_view_clean', { clean: clean }), { tone: 'emerald' });
          state.reviewMode = 'reader';
          appActions.switchTab('review');
        }
      },
      onOpenWorkbench: () => appActions.switchTab('workbench'),
      onOpenGuide: () => appActions.switchCleanTab('guide'),
    });
  };
  paint();
}

let workbenchLoadSeq = 0;

function computeSelectedProfileSpecs() {
  const q1 = state.wbProfilesData?.questions?.[0]?.options?.find(o => o.id === state.wbProfileKind);
  const q2Opts = state.wbProfilesData?.questions?.[1]?.options || [];
  const specs = [...(q1?.specs || ['skill-family:L2', 'software-engineering:web'])];
  for (const extraId of state.wbProfileExtras || []) {
    const eo = q2Opts.find(o => o.id === extraId);
    for (const sp of eo?.addSpecs || []) specs.push(sp);
  }
  return [...new Set(specs)];
}

export function renderExecDrawer() {
  const drawerHost = document.getElementById('st-exec-drawer');
  if (!drawerHost) return;
  mountExecutionDrawer(drawerHost, {
    doc: document,
    state,
    repoId: state.repoId,
    writable: state.writable,
    apiJson,
    onStateChange: renderExecDrawer,
    onCopyText: copyTextToClipboard,
    onToast: showStudioToast,
    onClose: async (meta = {}) => {
      if (meta?.inFlightPromise) {
        await meta.inFlightPromise.catch(() => null);
        return;
      }
      if (meta?.skipRefresh) return;
      await appActions.silentRefreshRepoAndState({ refresh: true });
      if (!appActions.isCleanShellActive()) {
        await renderWorkbenchPanel({ forceRefresh: true });
      }
    },
    onRefreshRepo: async () => {
      await appActions.silentRefreshRepoAndState({ refresh: true });
      if (!appActions.isCleanShellActive()) {
        await renderWorkbenchPanel({ forceRefresh: true });
      }
    },
  });
}

export function openExecDrawer({ actionId = 'artifact_validate', idePrompt = '', sliceCode = null, colId = null } = {}) {
  const requestedActionId = actionId === undefined || actionId === null || actionId === '' ? 'artifact_validate' : String(actionId);
  const actionKnown = ALLOWED_DRAWER_ACTION_IDS.includes(requestedActionId);
  const effectiveActionId = actionKnown ? requestedActionId : 'artifact_validate';
  if (!actionKnown) {
    showStudioToast(t('requirements.unknown_exec_action_fallback', { action_id: requestedActionId }), { tone: 'warn' });
  }
  state.execActionFallbackFrom = actionKnown ? null : requestedActionId;
  state.execDrawerOpen = true;
  if (effectiveActionId && effectiveActionId !== state.execActionId && state.execStatus !== 'running') {
    state.execDeterministic = null;
    state.execIndependentReview = null;
    state.execLogs = [];
  }
  if (effectiveActionId) state.execActionId = effectiveActionId;
  state.execSliceCode = sliceCode || null;
  state.execColId = colId || null;
  state.execIdePrompt = idePrompt || '';
  state.execHitl = false;
  if (state.execStatus !== 'running') {
    state.execStatus = 'idle';
    state.execRemoveOrphans = false;
    state.execRunId = null;
  }
  renderExecDrawer();
}

async function renderWorkbenchPanel({ forceRefresh = false } = {}) {
  const host = document.getElementById('st-panel-workbench');
  if (!host) return;
  const mySeq = ++workbenchLoadSeq;
  const repoParam = state.repoId ? `?repo=${encodeURIComponent(state.repoId)}${forceRefresh ? '&refresh=1' : ''}` : '';

  const composeProfile = async () => {
    try {
      const curRepo = state.repos.find(r => r.id === state.repoId);
      const specs = computeSelectedProfileSpecs();
      const composed = await apiJson('/api/studio/workbench/profiles/compose', {
        method: 'POST',
        body: JSON.stringify({
          specs,
          projectId: curRepo?.name || state.repoId || 'my-project',
          projectName: curRepo?.displayName || curRepo?.name || t('common.project'),
        }),
      });
      state.wbProfileComposed = composed;
    } catch (err) {
      state.wbProfileComposed = { error: resolveServerMessage(err?.payload || err, 'common.group_profile_failed') };
    }
    paint();
  };

  const paint = () => {
    mountGuidedWorkbenchPanel(host, {
      doc: document,
      state,
      repoId: state.repoId,
      repoName: state.repos.find(r => r.id === state.repoId)?.displayName || state.repoId,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      onStateChange: paint,
      onComposeProfile: composeProfile,
      onCopyText: copyTextToClipboard,
      onToast: showStudioToast,
      onOpenExecutionDrawer: spec => openExecDrawer(spec),
      onRefreshWorkbench: () => renderWorkbenchPanel({ forceRefresh: true }),
      onRefreshRepo: async () => {
        await appActions.selectRepo(state.repoId, { skipRender: true, refresh: true });
        await renderWorkbenchPanel({ forceRefresh: true });
      },
    });
  };

  paint();

  if (forceRefresh || state.wbLoadedRepoId !== state.repoId || !state.wbProfilesData || !state.wbRemediation || !state.wbSlicesBoard) {
    try {
      const [profilesRes, remRes, slicesRes] = await Promise.all([
        apiJson(`/api/studio/workbench/profiles${repoParam}`),
        apiJson(`/api/studio/workbench/remediation${repoParam}`),
        apiJson(`/api/studio/workbench/slices-board${repoParam}`),
      ]);
      if (mySeq !== workbenchLoadSeq) return;
      state.wbProfilesData = profilesRes;
      state.wbRemediation = remRes;
      state.wbSlicesBoard = slicesRes;
      state.wbLoadedRepoId = state.repoId;
      if (!state.wbProfileComposed) {
        await composeProfile();
        return;
      }
      paint();
    } catch (err) {
      if (mySeq !== workbenchLoadSeq) return;
      showStudioToast(t('common.load_guided_wizard_data_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), { tone: 'warn' });
    }
  }
}

export function renderActiveTab() {
  const mc = typeof document !== 'undefined' ? document.getElementById('st-main-canvas') : null;
  preserveScrollAndFocus(mc, () => {
    if (state.tab === 'workbench') renderWorkbenchPanel({ forceRefresh: false });
    else if (state.tab === 'lifecycle') renderLifecyclePanel({ forceRefresh: false });
    else if (state.tab === 'guide') appActions.renderGuidePanel();
    else if (state.tab === 'graph') appActions.renderGraphPanel();
    else if (state.tab === 'review') appActions.renderReviewPanel();
    else if (state.tab === 'runtime') renderRuntimePanel({ forceRefresh: !state.runtime || state.runtimeRepoId !== state.repoId });
  });
}
