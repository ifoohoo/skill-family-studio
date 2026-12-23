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
// 右侧进展导航栏目标聚光定位、子路径跳转与条款标签格式化

import { t } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  showStudioToast,
} from './api-and-feedback.mjs';

let railSpotlightTimer = null;
let railSpotlightEls = [];

export function spotlightElement(targetEl, { focusTarget = null, openDetails = true, extraTargets = [], noScroll = false } = {}) {
  if (typeof document === 'undefined') return;
  if (railSpotlightTimer) {
    clearTimeout(railSpotlightTimer);
    railSpotlightTimer = null;
  }
  for (const prev of railSpotlightEls) {
    prev?.classList?.remove('is-rail-spotlight');
  }
  railSpotlightEls = [];

  const targets = [targetEl, ...(Array.isArray(extraTargets) ? extraTargets : [])].filter(Boolean);
  if (targets.length === 0) return;

  if (openDetails) {
    for (const target of targets) {
      let p = target;
      while (p) {
        if (p.tagName === 'DETAILS' && !p.open) p.open = true;
        p = p.parentElement;
      }
    }
  }
  if (!noScroll) {
    targets[0].scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }
  for (const target of targets) {
    target.classList?.remove('is-rail-spotlight');
    void target.offsetWidth;
    target.classList?.add('is-rail-spotlight');
  }
  railSpotlightEls = targets;
  railSpotlightTimer = setTimeout(() => {
    for (const target of railSpotlightEls) {
      target?.classList?.remove('is-rail-spotlight');
    }
    railSpotlightEls = [];
    railSpotlightTimer = null;
  }, 1800);
  if (focusTarget) {
    try {
      focusTarget.focus?.({ preventScroll: true });
    } catch {
      focusTarget.focus?.();
    }
  }
}

export function resolveActiveMicroSubpathId(activeClean) {
  if (!state._activeSubpathByModule || typeof state._activeSubpathByModule !== 'object') {
    state._activeSubpathByModule = {};
  }
  if (activeClean === 'requirements') {
    const sub = ensureCleanShellState(state).requirements?.subView || 'ledger';
    if (sub === 'slices') return 'req_slice_split';
    if (sub === 'review') return 'req_review_mark';
    return 'req_intake_dedup';
  }
  if (activeClean === 'graph') {
    if (state._activeSubpathByModule.graph) return state._activeSubpathByModule.graph;
    return state.graphMode === 'archify' ? 'graph_archify' : 'graph_topology';
  }
  if (activeClean === 'orchestration') {
    if (state._activeSubpathByModule.orchestration) return state._activeSubpathByModule.orchestration;
    return ensureCleanShellState(state).orchestration?.subView === 'runtime' ? 'orch_orphan_recover' : 'orch_spec_split';
  }
  return state._activeSubpathByModule[activeClean] || null;
}

function syncMicroSubpathSelectionDom(moduleId, nodeId) {
  if (typeof document === 'undefined') return;
  const microWrap = document.querySelector('[data-testid="clean-micro-subpath-tree"]');
  if (!microWrap) return;
  const expectedTestId = (moduleId === 'dialogue' && /^[CD][1-4]$/.test(String(nodeId || '')))
    ? `clarify-dim-${nodeId}`
    : `micro-subpath-node-${nodeId}`;
  for (const btn of microWrap.querySelectorAll('.st-clean-rail-node')) {
    const isMatch = btn.getAttribute('data-testid') === expectedTestId;
    btn.classList.toggle('is-active', isMatch);
    const head = btn.querySelector('.st-clean-rail-node-head');
    if (head) {
      const existingPill = head.querySelector('.st-clean-rail-here-pill');
      if (isMatch && moduleId !== 'dialogue') {
        if (!existingPill) head.append(el('span', t('dialogue.current'), 'st-clean-rail-here-pill st-sr-only'));
      } else if (existingPill) {
        existingPill.remove();
      }
    }
  }
}

export function triggerInitTraceConfigGuide() {
  if (typeof document === 'undefined') return;
  if (state.cleanTab === 'graph') {
    const graphBtn = document.querySelector('[data-testid="clean-graph-oneclick-init-btn"]');
    if (graphBtn) {
      spotlightElement(graphBtn, { focusTarget: graphBtn });
      return;
    }
  }
  const dlg = ensureCleanShellState(state).dialogue;
  dlg.activeToolDrawer = 'profiles';
  appActions.switchCleanTab('dialogue');
  requestAnimationFrame(() => {
    const target = document.querySelector('.clean-tool-drawer') || document.querySelector('[data-testid="dialogue-unconfigured-guide-card"]');
    spotlightElement(target);
  });
}

export function navigateToSubpathTarget(moduleId, nodeId) {
  if (typeof document === 'undefined') return;
  const mod = moduleId || state.cleanTab || 'dialogue';
  if (!state._activeSubpathByModule || typeof state._activeSubpathByModule !== 'object') {
    state._activeSubpathByModule = {};
  }
  state._activeSubpathByModule[mod] = nodeId;
  if (mod === 'dialogue' && !/^[CD][1-4]$/.test(String(nodeId || ''))) {
    ensureCleanShellState(state).dialogue.focusedClarifyDimId = null;
  }
  syncMicroSubpathSelectionDom(mod, nodeId);
  if (nodeId === 'init_trace_config') {
    triggerInitTraceConfigGuide();
    return;
  }
  if (mod === 'dialogue') {
    const dlg = ensureCleanShellState(state).dialogue;
    if (nodeId === 'env_readiness') {
      if (!dlg.readinessExpanded) {
        dlg.readinessExpanded = true;
        appActions.renderCleanShell();
      }
      requestAnimationFrame(() => {
        const card = document.querySelector('[data-testid="clean-preentry-readiness-card"]');
        const focusTarget = document.querySelector('[data-testid="clean-preferred-host-select"], [data-testid="clean-recheck-agents-btn"]');
        spotlightElement(card, { focusTarget });
      });
      return;
    }
    if (/^[CD][1-4]$/.test(String(nodeId || ''))) {
      const canonicalDimId = String(nodeId).replace(/^D/i, 'C');
      const curRepoKey = state.repoId || 'default';
      const treeEntries = Array.isArray(dlg.treeByRepo?.[curRepoKey]?.entries)
        ? dlg.treeByRepo[curRepoKey].entries
        : (Array.isArray(dlg.treeByRepo?.[curRepoKey]) ? dlg.treeByRepo[curRepoKey] : []);
      const docEntry = treeEntries.find(e => e && !e.isDir && e.type !== 'dir' && (e.relPath === dlg.selectedPathByRepo?.[curRepoKey] || e.path === dlg.selectedPathByRepo?.[curRepoKey]))
        || treeEntries.find(e => e && !e.isDir && e.type !== 'dir' && /\.(md|txt|markdown|docx|pdf|xlsx|csv)$/i.test(String(e.relPath || e.path || e.name || '')))
        || null;
      const docRefPath = docEntry ? String(docEntry.relPath || docEntry.path || docEntry.name || '').trim() : '';
      const docRefTitle = docEntry ? String(docEntry.title || docEntry.name || docRefPath).trim() : '';
      const docCtxPrefix = docRefPath
        ? (docRefTitle && docRefTitle !== docRefPath ? t('dialogue.rail_nav_doc_ref_with_title', { path: docRefPath, title: docRefTitle }) : t('dialogue.rail_nav_doc_ref', { path: docRefPath }))
        : t('dialogue.current_project');
      const dimGuidePrompts = {
        C1: {
          title: t('dialogue.tool_scope'),
          prompt: t('dialogue.docctxprefix_confirm_tool_scope_input', { doc_ctx_prefix: docCtxPrefix }),
        },
        C2: {
          title: t('dialogue.reference'),
          prompt: t('dialogue.docctxprefix_confirm_reference_flow_draft_sheet', { doc_ctx_prefix: docCtxPrefix }),
        },
        C3: {
          title: t('dialogue.complete_standard'),
          prompt: t('dialogue.docctxprefix_confirm_complete_standard_colleague_standard_acceptance_pass', { doc_ctx_prefix: docCtxPrefix }),
        },
        C4: {
          title: t('dialogue.action_ui_0215'),
          prompt: t('dialogue.docctxprefix_confirm_action_change_count', { doc_ctx_prefix: docCtxPrefix }),
        },
      };
      const guideInfo = dimGuidePrompts[canonicalDimId] || {
        title: canonicalDimId,
        prompt: t('dialogue.docctxprefix_confirm_scope_acceptance_criteria', { doc_ctx_prefix: docCtxPrefix }),
      };
      dlg.focusedClarifyDimId = canonicalDimId;
      if (dlg.activeToolDrawer) {
        dlg.activeToolDrawer = null;
        appActions.renderCleanShell();
      }
      const focusClarifyTargets = () => {
        document.querySelectorAll('[data-clarify-dim].is-focused').forEach(x => x.classList.remove('is-focused'));
        const dimEl = document.querySelector(`[data-clarify-dim="${canonicalDimId}"]`)
          || document.querySelector(`[data-clarify-dim="${nodeId}"]`);
        if (dimEl) dimEl.classList.add('is-focused');
        const composerEl = document.querySelector('[data-testid="clean-acp-composer-input"], [data-testid="clean-dialogue-composer-input"]');
        if (composerEl) {
          if (!String(composerEl.value || '').trim()) {
            composerEl.value = guideInfo.prompt;
            dlg.composerText = guideInfo.prompt;
            composerEl.dispatchEvent(new Event('input', { bubbles: true }));
          }
          composerEl.placeholder = t('dialogue.in_progress_guideinfo_title_change_guide_send_baseline', { title: guideInfo.title });
          composerEl.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          composerEl.focus?.();
        }
        const healthBarEl = document.querySelector('[data-testid="clean-clarify-health-bar"]');
        spotlightElement(composerEl || dimEl || healthBarEl, {
          focusTarget: composerEl || dimEl?.querySelector('button') || undefined,
          extraTargets: dimEl && composerEl ? [dimEl] : [],
        });
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusClarifyTargets);
      else focusClarifyTargets();
      showStudioToast(t('dialogue.guideinfo_title_guide_input_send_description', { title: guideInfo.title }), { tone: 'indigo', durationMs: 3200 });
      return;
    }
  }
  if (mod === 'requirements') {
    const rq = ensureCleanShellState(state).requirements;
    const curRepoKey = state.repoId || 'default';
    const resetMainCanvasScroll = () => {
      const mc = document.querySelector('#st-main-canvas');
      if (mc) mc.scrollTop = 0;
    };
    if (nodeId === 'req_intake_dedup') {
      const cached = rq.dataByRepo?.[curRepoKey] || null;
      const snapReqs = (state.snap?.nodes || []).filter(n => n.type === 'requirement');
      const hasItems = Boolean((cached?.requirements?.length || 0) > 0 || (cached?.items?.length || 0) > 0 || snapReqs.length > 0);
      rq.subView = 'ledger';
      if (!hasItems) rq.createFormOpen = true;
      appActions.renderCleanShell();
      resetMainCanvasScroll();
      requestAnimationFrame(() => {
        resetMainCanvasScroll();
        const target = hasItems
          ? document.querySelector('[data-testid="req-ledger-table"]')
          : document.querySelector('[data-testid="req-create-form"], [data-testid="req-ledger-table"]');
        spotlightElement(target);
      });
      return;
    }
    if (nodeId === 'req_slice_split') {
      rq.subView = 'slices';
      appActions.renderCleanShell();
      resetMainCanvasScroll();
      requestAnimationFrame(() => {
        resetMainCanvasScroll();
        spotlightElement(document.querySelector('[data-role="slices-board-table"], [data-testid="clean-panel-requirements"]'), { noScroll: true });
      });
      return;
    }
    if (nodeId === 'req_review_mark') {
      rq.subView = 'review';
      appActions.renderCleanShell();
      resetMainCanvasScroll();
      requestAnimationFrame(() => {
        resetMainCanvasScroll();
        spotlightElement(document.querySelector('#st-panel-review, .clean-req-review-slot'), { noScroll: true });
      });
      return;
    }
  }
  if (mod === 'graph') {
    if (nodeId === 'graph_topology') {
      state.graphMode = 'dag';
      appActions.renderCleanShell();
      requestAnimationFrame(() => {
        const target = document.querySelector('#st-panel-graph .st-graph-canvas-wrap, #st-panel-graph svg, #st-panel-graph, [data-testid="real-repo-unconfigured-view"]');
        spotlightElement(target, { noScroll: true });
      });
      return;
    }
    if (nodeId === 'graph_archify') {
      const hasArchify = (state.snap?.archifyDiagrams || []).length > 0;
      if (hasArchify) {
        state.graphMode = 'archify';
        appActions.renderCleanShell();
        requestAnimationFrame(() => {
          const target = document.querySelector('.st-archify-stage, [data-testid="st-graph-mode-archify"], #st-panel-graph');
          spotlightElement(target, { focusTarget: document.querySelector('[data-testid="st-graph-mode-archify"]'), noScroll: true });
        });
      } else {
        requestAnimationFrame(() => {
          const initBtn = document.querySelector('[data-testid="clean-graph-oneclick-init-btn"]');
          const target = initBtn || document.querySelector('#st-panel-graph .st-graph-canvas-wrap, #st-panel-graph, [data-testid="real-repo-unconfigured-view"]');
          spotlightElement(target, { focusTarget: initBtn || undefined, noScroll: true });
        });
        showStudioToast(t('dialogue.current_repo_not_yet_generate_archify_current_artifact_graph'), { tone: 'indigo' });
      }
      return;
    }
    if (nodeId === 'graph_version_lock') {
      const diagFold = document.querySelector('[data-testid="graph-diagnostics-fold"]');
      if (diagFold) diagFold.open = true;
      const lockBtn = document.querySelector('[data-testid="clean-graph-refresh-lock-btn"]');
      const valBtn = document.querySelector('[data-testid="clean-graph-validate-btn"]');
      const insp = document.querySelector('#st-panel-graph .st-graph-inspector') || document.querySelector('#st-panel-graph');
      const lockPair = document.querySelector('#st-lock-pair, #st-repo-lock-badge');
      spotlightElement(lockBtn || diagFold || lockPair || insp, {
        focusTarget: lockBtn || valBtn || undefined,
        extraTargets: [valBtn, lockPair].filter(Boolean),
        noScroll: true,
      });
      return;
    }
  }
  if (mod === 'tests') {
    if (nodeId === 'tests_suite_run') {
      spotlightElement(document.querySelector('[data-testid="tests-action-toolbar"]'));
      return;
    }
    if (nodeId === 'blind_eval_calibrate') {
      const card = document.querySelector('[data-testid="clean-blind-eval-card"]');
      const focusTarget = document.querySelector('[data-testid="clean-blind-sample-input"]');
      spotlightElement(card, { focusTarget });
      return;
    }
    if (nodeId === 'tests_blind_sandbox') {
      const blindCard = document.querySelector('[data-testid="clean-blind-eval-card"]');
      const stbFold = document.querySelector('[data-testid="tests-stb-reconciliation-fold"]');
      if (stbFold) {
        ensureCleanShellState(state).tests.stbOpen = true;
        stbFold.open = true;
        appActions.renderCleanShell();
        if (!state.stb) {
          void apiJson('/api/studio/stb').then(d => {
            state.stb = d;
            if (state.cleanTab === 'tests') appActions.renderCleanShell();
          }).catch(() => null);
        }
        requestAnimationFrame(() => {
          spotlightElement(document.querySelector('[data-testid="clean-blind-eval-card"], [data-testid="tests-stb-reconciliation-fold"], [data-testid="tests-run-sample-trial-btn"]'));
        });
      } else {
        spotlightElement(blindCard || document.querySelector('[data-testid="tests-run-sample-trial-btn"]'));
      }
      return;
    }
    if (nodeId === 'tests_dirty_zero') {
      spotlightElement(document.querySelector('[data-testid="real-repo-run-receipts-card"]'));
      return;
    }
  }
  if (mod === 'orchestration') {
    const orchState = ensureCleanShellState(state).orchestration;
    if (nodeId === 'orch_spec_split') {
      orchState.subView = 'topology';
      appActions.renderCleanShell();
      requestAnimationFrame(() => {
        spotlightElement(document.querySelector('[data-testid="real-repo-orchestration-view"]'));
      });
      return;
    }
    if (nodeId === 'orch_session_bind') {
      orchState.subView = 'topology';
      appActions.renderCleanShell();
      requestAnimationFrame(() => {
        const boundCard = document.querySelector('[data-testid^="real-orch-session-"]');
        if (boundCard) {
          spotlightElement(boundCard);
          return;
        }
        const pool = document.querySelector('[data-testid="real-repo-unbound-pool"]');
        if (pool) {
          pool.open = true;
          spotlightElement(pool, { focusTarget: pool.querySelector('summary') });
          showStudioToast(t('dialogue.current_none_task_session_expand_explore_session'), { tone: 'indigo' });
          return;
        }
        spotlightElement(document.querySelector('[data-testid="real-repo-orch-sessions"], [data-testid="real-repo-orchestration-view"]'));
        showStudioToast(t('dialogue.current_repo_none_row_session_concept_dialogue_agent_task'), { tone: 'indigo' });
      });
      return;
    }
    if (nodeId === 'orch_orphan_recover') {
      orchState.subView = 'topology';
      appActions.renderCleanShell();
      requestAnimationFrame(() => {
        const pool = document.querySelector('[data-testid="real-repo-unbound-pool"]');
        if (pool) {
          pool.open = true;
          spotlightElement(pool);
        } else {
          orchState.subView = 'runtime';
          appActions.renderCleanShell();
          requestAnimationFrame(() => {
            spotlightElement(document.querySelector('#st-panel-runtime, .clean-orch-runtime-slot'));
          });
        }
      });
      return;
    }
  }
  if (mod === 'release') {
    if (nodeId === 'release_live_verify') {
      spotlightElement(document.querySelector('.clean-daily-run-slot, [data-testid="clean-release-empty-guide"], [data-testid="clean-consumer-pending-release"]'));
      return;
    }
    if (nodeId === 'release_draft_track') {
      spotlightElement(document.querySelector('[data-testid="clean-dual-track-card"], [data-testid="clean-l3-preflight-card"], [data-testid="clean-release-empty-guide"]'));
      return;
    }
    if (nodeId === 'release_gate_review') {
      appActions.switchCleanTab('requirements');
      return;
    }
    if (nodeId === 'release_gate_tests' || nodeId === 'release_gate_blind_eval') {
      appActions.switchCleanTab('tests');
      return;
    }
    if (nodeId === 'release_pack_export') {
      const gateCard = document.querySelector('[data-testid="release-dirty-test-blocker"]')
        || document.querySelector('[data-testid="release-three-truth-blocker"]')
        || document.querySelector('[data-testid="clean-l3-preflight-card"]')
        || document.querySelector('[data-testid="clean-skillpack-card"]')
        || document.querySelector('[data-testid="clean-consumer-pending-release"]');
      const focusTarget = document.querySelector('[data-testid="page-primary-release-go-tests-btn"]')
        || document.querySelector('[data-testid="clean-l3-promote-btn"]:not([disabled])')
        || document.querySelector('[data-testid="clean-l3-dry-run-btn"]');
      if (gateCard) {
        spotlightElement(gateCard, { focusTarget: focusTarget || undefined });
      }
      showStudioToast(t('dialogue.release_verify_confirm_review_all_pass_independent_blind_eval_pass'), { tone: 'indigo' });
      return;
    }
  }
  if (mod === 'lifecycle') {
    const sv = nodeId === 'lifecycle_risk_zero' ? 'contracts' : 'rollout';
    const subBtn = document.querySelector(`#st-panel-lifecycle [data-subview="${sv}"]`);
    if (subBtn) subBtn.click();
    else {
      state.lcSubView = sv;
      void appActions.renderLifecyclePanel({ forceRefresh: false });
    }
    requestAnimationFrame(() => {
      spotlightElement(document.querySelector('#st-panel-lifecycle .st-lc-subview-mount, #st-panel-lifecycle'));
    });
  }
}

export function formatAssertionNodeLabel(activeClean, node, fbTrees) {
  if ((activeClean === 'tests' || activeClean === 'release') && node?.label) {
    return node.label;
  }
  const fbMod = fbTrees?.[activeClean];
  const fbNode = fbMod?.nodes?.find?.(x => x.id === node.id);
  if (fbNode?.label && activeClean !== 'dialogue' && activeClean !== 'guide') {
    return fbNode.label;
  }
  return node.label || node.id;
}
