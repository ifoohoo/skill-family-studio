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

import { t } from '../../i18n.mjs';
import { computeAdaptiveGraphLayout } from '../../graph-layout.mjs';
import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import {
  STATUS_META,
  appActions,
  el,
  getEffectiveStatus,
  resolveStudioItemByPageId,
  runtimeRefs,
  state,
} from './state-and-dom.mjs';
import { showStudioToast } from './api-and-feedback.mjs';
import {
  applyGraphAutoFitIfNeeded,
  computeGraphNodeRelationSummary,
  createGraphArrowDefs,
  isGraphNodeIsolated,
  resolveGraphLayerPendingLabel,
  splitGraphNodeTwoLines,
} from './graph-panel-helpers.mjs';
let graphResizeObserver = null;
let graphResizeRafId = 0;
export function renderGraphPanel() {
  const host = document.getElementById('st-panel-graph');
  if (!host) return;
  const curTheme = document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
  const curArchFig = state.graphMode === 'archify' ? (state.snap?.archifyDiagrams || [])[state.archifyIdx] : null;
  const desiredArchifySrc = curArchFig ? `/api/studio/archify/${encodeURIComponent(state.repoId)}/${curArchFig.htmlPath}?theme=${encodeURIComponent(curTheme)}&embed=1` : '';
  const archifyRenderKey = curArchFig ? [desiredArchifySrc, state.selectedUid || '', state.fullscreenGraph ? '1' : '0', state.archifyZoom || 1].join('|') : '';
  if (curArchFig && host.__archifyRenderKey === archifyRenderKey && typeof host.querySelector === 'function' && host.querySelector('.st-archify-frame')) return;
  const prevArchifyFrame = curArchFig && typeof host.querySelector === 'function' ? host.querySelector('.st-archify-frame') : null;
  const prevArchifySrc = prevArchifyFrame?.getAttribute?.('data-archify-src') || prevArchifyFrame?.getAttribute?.('src') || '';
  host.replaceChildren();
  if (runtimeRefs.graphAbortCtrl) { runtimeRefs.graphAbortCtrl.abort(); runtimeRefs.graphAbortCtrl = null; }
  if (graphResizeRafId) { cancelAnimationFrame(graphResizeRafId); graphResizeRafId = 0; }
  if (graphResizeObserver) { graphResizeObserver.disconnect(); graphResizeObserver = null; }
  if (state.repos.length === 0) {
    const empty = el('div', null, 'st-card st-guide-section');
    empty.append(
      el('h3', t('graph.current_workspace_managed_repo'), ''),
      el('p', t('graph.artifact_graph_config_yaml_skill_family_dir_start_button_add_local_project_repo'), 'st-muted-xs'),
    );
    empty.firstChild.style.marginTop = '0';
    const addBtn = el('button', t('graph.add_local_project'), 'st-btn st-btn-primary');
    addBtn.type = 'button';
    addBtn.disabled = !state.writable;
    addBtn.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
    empty.append(addBtn);
    host.append(empty);
    return;
  }
  if (!state.snap) { host.append(el('p', t('graph.in_progress_load_repo_artifact_graph'), 'st-muted-xs')); return; }
  const split = el('div', null, `st-graph-split${state.fullscreenGraph ? ' is-fullscreen' : ''}`);
  const leftCard = el('div', null, 'st-card st-graph-canvas-wrap');
  const toolbar = el('div', null, 'st-graph-toolbar');
  const syncArchifyDefaultDoc = fig => {
    state.archifySelectedNode = null;
    state.selectedAnchor = null;
    if (fig?.docPageId) {
      const docItem = resolveStudioItemByPageId(fig.docPageId);
      if (docItem) state.selectedUid = docItem.uid;
    }
  };
  const modeControls = el('div', null, 'st-graph-controls');
  if ((state.snap.archifyDiagrams || []).length > 0) {
    const dagBtn = el('button', t('graph.artifact_dependency_graph_state_snap_nodes_length', { length: state.snap.nodes.length }), `st-btn${state.graphMode === 'dag' ? ' is-active' : ''}`);
    dagBtn.type = 'button';
    dagBtn.title = GLOSSARY.graphVsArchify?.short || '';
    dagBtn.addEventListener('click', () => {
      state.graphMode = 'dag';
      state.archifySelectedNode = null;
      state.selectedAnchor = null;
      renderGraphPanel();
    });
    const archBtn = el('button', t('graph.archify_state_snap_archifydiagrams_length', { length: state.snap.archifyDiagrams.length }), `st-btn${state.graphMode === 'archify' ? ' is-active' : ''}`);
    archBtn.type = 'button';
    archBtn.title = GLOSSARY.graphVsArchify?.short || '';
    archBtn.addEventListener('click', () => {
      state.graphMode = 'archify';
      syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
      renderGraphPanel();
    });
    modeControls.append(dagBtn, archBtn);
  }
  if (!appActions.isCleanShellActive()) {
    const guidedBtn = el('button', t('graph.start_recommended_review'), 'st-btn st-btn-primary');
    guidedBtn.type = 'button';
    guidedBtn.addEventListener('click', appActions.startGuidedReview);
    modeControls.append(guidedBtn);
  }
  const rightCard = el('aside', null, 'st-card st-graph-inspector');
  const floatBar = el('div', null, 'st-archify-float-bar');
  floatBar.hidden = true;
  let fsBtnRef = null;
  let zoomBadgeBtn = null;
  let svgRef = null;
  let currentLayout = null;
  let applyArchifyZoom = () => {};
  const canvasControls = el('div', null, 'st-graph-controls');
  let paintSvgCanvas = () => {};
  const locatorBar = el('div', null, 'st-graph-locator-bar');
  const locatorLeft = el('div', null, 'st-graph-controls');
  const locatorRight = el('div', null, 'st-graph-controls');
  locatorBar.append(locatorLeft, locatorRight);
  const updateLocatorBar = () => {
    locatorLeft.replaceChildren();
    locatorRight.replaceChildren();
    const curNode = (state.snap.nodes || []).find(n => n.uid === state.selectedUid) || null;
    if (!curNode) {
      const nonDagItem = (state.snap.reviewItems || []).find(i => i.uid === state.selectedUid);
      if (nonDagItem) {
        locatorLeft.append(
          el('span', t('graph.current'), 'st-muted-xs'),
          el('span', t('graph.graph'), 'st-badge st-badge-zinc'),
          el('strong', nonDagItem.title || nonDagItem.code || nonDagItem.uid),
          el('span', t('graph.nondagitem_code_nondagitem_uid_continue_read_signoff', { code: nonDagItem.code || nonDagItem.uid }), 'st-muted-xs'),
        );
      } else {
        locatorLeft.append(el('span', t('graph.current_graph_node_downstream_body_node_keep'), 'st-muted-xs'));
      }
      if (state.fullscreenGraph) {
        const openSide = el('button', t('graph.exit_body'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
        openSide.type = 'button';
        openSide.addEventListener('click', () => {
          state.fullscreenGraph = false;
          split.classList.remove('is-fullscreen');
          if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = t('graph.canvas'); }
          updateLocatorBar();
        });
        locatorRight.append(openSide);
      }
      return;
    }
    const { upEdges, downEdges, bidirectionalCount } = computeGraphNodeRelationSummary(state.snap, curNode);
    const layerBadge = el('span', curNode.layerLabel || curNode.layer, 'st-badge st-badge-indigo');
    layerBadge.title = GLOSSARY[`layer:${curNode.layer}`]?.short || '';
    const nodeHumanTitle = humanizeDocumentBaseTitle(curNode.path || '', curNode.title || '') || curNode.title || t('graph.graph_node');
    locatorLeft.dataset.nodeCode = String(curNode.code || '');
    locatorLeft.dataset.uid = String(curNode.uid || '');
    const curTitleEl = el('strong', nodeHumanTitle, 'st-primary-title');
    if (curNode.code) curTitleEl.dataset.nodeCode = curNode.code;
    curTitleEl.title = formatEntityHoverTooltip({
      title: nodeHumanTitle,
      id: curNode.code || curNode.uid || '',
      path: curNode.path || '',
    });
    const isZeroEdgeNode = isGraphNodeIsolated(curNode, upEdges.length, downEdges.length);
    locatorLeft.append(
      el('span', t('graph.current'), 'st-muted-xs'),
      layerBadge,
      curTitleEl,
      el('span', bidirectionalCount > 0 ? t('graph.edges_summary_bidirectional', { up: upEdges.length, down: downEdges.length }) : t('graph.edges_summary', { up: upEdges.length, down: downEdges.length }), 'st-graph-rel-count st-chip st-reader-dock-group-title st-tabular'),
    );
    if (isZeroEdgeNode) {
      const isoBadge = el('span', t('graph.current_node_none_downstream'), 'st-badge st-badge-amber');
      isoBadge.setAttribute('data-testid', 'graph-locator-isolated-badge');
      locatorLeft.append(isoBadge);
      if (typeof appActions.openRequirementDecompose === 'function') {
        const decJump = el('button', t('graph.text'), 'st-btn st-btn-amber st-btn-xs');
        decJump.type = 'button';
        decJump.setAttribute('data-testid', 'graph-locator-decompose-btn');
        decJump.addEventListener('click', () => {
          appActions.openRequirementDecompose(
            curNode.type === 'requirement' ? (curNode.code || curNode.uid) : null,
            curNode.type !== 'requirement',
          );
        });
        locatorRight.append(decJump);
      }
    } else if (state.focusSubgraph && upEdges.length === 0 && downEdges.length === 0) {
      locatorLeft.append(el('span', t('graph.current_node_none_downstream'), 'st-badge st-badge-amber'));
    }
    const EDGE_KIND_LABELS_ZH = {
      implements: t('graph.implements'),
      verifies: t('graph.verify_coverage'),
      covers: t('graph.scenario_coverage'),
      'derives-from': t('graph.text_ui_0374'),
    };
    const neighborEdges = [...upEdges, ...downEdges];
    const edgeKinds = [...new Set(neighborEdges.map(e => e.kind))].slice(0, 3);
    for (const ek of edgeKinds) {
      if (['implements', 'verifies', 'covers', 'derives-from'].includes(ek)) {
        const sampleEdge = neighborEdges.find(e => e.kind === ek);
        const humanEdgeKind = (sampleEdge?.kindLabel && sampleEdge.kindLabel !== ek)
          ? sampleEdge.kindLabel
          : (EDGE_KIND_LABELS_ZH[ek] || ek);
        const edgeBadge = el('span', humanEdgeKind, 'st-badge st-badge-zinc');
        edgeBadge.dataset.edgeKind = ek;
        edgeBadge.title = GLOSSARY[`edge:${ek}`]?.short || ek;
        locatorLeft.append(edgeBadge);
      }
    }
    if (state.fullscreenGraph) {
      const openSide = el('button', t('graph.exit_body'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
      openSide.type = 'button';
      openSide.addEventListener('click', () => {
        state.fullscreenGraph = false;
        split.classList.remove('is-fullscreen');
        if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = t('graph.canvas'); }
        updateLocatorBar();
      });
      locatorRight.append(openSide);
    }
  };

  if (state.graphMode === 'archify' && !(state.snap.archifyDiagrams || []).length) {
    state.graphMode = 'dag';
  }
  if (state.graphMode === 'dag') {
    const mkCtrl = (label, active, onClick) => {
      const b = el('button', label, `st-btn${active ? ' is-active' : ''}`);
      b.type = 'button';
      b.addEventListener('click', onClick);
      return b;
    };
    const applyZoomInPlace = () => {
      if (svgRef && currentLayout) {
        svgRef.style.width = `${Math.round(currentLayout.renderWidth * state.zoom)}px`;
        svgRef.style.height = `${Math.round(currentLayout.height * state.zoom)}px`;
      }
      if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(state.zoom * 100)}%`;
    };

    const subBtn = mkCtrl(t('graph.downstream_link'), state.focusSubgraph, () => {
      state.focusSubgraph = !state.focusSubgraph;
      subBtn.classList.toggle('is-active', state.focusSubgraph);
      updateLocatorBar();
      paintSvgCanvas();
    });
    subBtn.title = GLOSSARY.subgraphOnly?.short || '';
    const zoomOutBtn = mkCtrl('－', false, () => {
      state.graphUserAdjusted = true; state.zoom = Math.max(0.4, Number((state.zoom - 0.15).toFixed(2)));
      applyZoomInPlace();
    });
    zoomBadgeBtn = el('span', `${Math.round(state.zoom * 100)}%`, 'st-zoom-readout');
    const zoomInBtn = mkCtrl('＋', false, () => {
      state.graphUserAdjusted = true; state.zoom = Math.min(2.4, Number((state.zoom + 0.15).toFixed(2)));
      applyZoomInPlace();
    });
    const resetBtn = mkCtrl(t('graph.text_ui_0376'), false, () => {
      state.graphUserAdjusted = true; state.zoom = 1; state.panX = 0; state.panY = 0; state.focusSubgraph = false;
      subBtn.classList.remove('is-active');
      applyZoomInPlace();
      updateLocatorBar();
      paintSvgCanvas();
    });
    fsBtnRef = mkCtrl(state.fullscreenGraph ? t('graph.exit') : t('graph.canvas'), state.fullscreenGraph, () => {
      state.fullscreenGraph = !state.fullscreenGraph;
      split.classList.toggle('is-fullscreen', state.fullscreenGraph);
      fsBtnRef.classList.toggle('is-active', state.fullscreenGraph);
      fsBtnRef.textContent = state.fullscreenGraph ? t('graph.exit') : t('graph.canvas');
      updateLocatorBar();
    });
    canvasControls.append(
      subBtn,
      zoomOutBtn, zoomBadgeBtn, zoomInBtn, resetBtn, fsBtnRef,
    );
  } else {
    const totalArch = state.snap.archifyDiagrams.length;
    const curFig = state.snap.archifyDiagrams[state.archifyIdx];
    const docMatch = curFig?.docPageId ? resolveStudioItemByPageId(curFig.docPageId) : null;
    if (totalArch > 1) {
      const prevArch = el('button', t('graph.charts'), 'st-btn');
      prevArch.type = 'button';
      prevArch.addEventListener('click', () => {
        state.archifyIdx = (state.archifyIdx - 1 + totalArch) % totalArch;
        syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
        renderGraphPanel();
      });
      const sel = el('select', null, 'st-select');
      sel.style.width = 'auto';
      state.snap.archifyDiagrams.forEach((d, idx) => {
        const opt = el('option', `${idx + 1}. ${d.title}`);
        opt.value = String(idx);
        if (idx === state.archifyIdx) opt.selected = true;
        sel.append(opt);
      });
      sel.addEventListener('change', () => {
        state.archifyIdx = Number(sel.value) || 0;
        syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
        renderGraphPanel();
      });
      const nextArch = el('button', t('graph.charts_ui_0379'), 'st-btn');
      nextArch.type = 'button';
      nextArch.addEventListener('click', () => {
        state.archifyIdx = (state.archifyIdx + 1) % totalArch;
        syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
        renderGraphPanel();
      });
      canvasControls.append(prevArch, sel, nextArch);
    } else if (curFig) {
      canvasControls.append(el('span', t('graph.current_curfig_title', { title: curFig.title }), 'st-badge st-badge-indigo'));
    }
    if (docMatch) {
      const docHuman = humanizeDocumentBaseTitle(docMatch.path || '', docMatch.title || '') || docMatch.title || t('graph.link_note');
      const docBadge = el('span', t('graph.link_body_dochuman', { doc_human: docHuman }), 'st-badge st-badge-zinc');
      if (docMatch.code) docBadge.dataset.nodeCode = docMatch.code;
      docBadge.title = formatEntityHoverTooltip({
        title: docHuman,
        id: docMatch.code || docMatch.uid || '',
        path: docMatch.path || '',
      });
      canvasControls.append(docBadge);
    }
    const archOutBtn = el('button', '－', 'st-btn');
    archOutBtn.type = 'button';
    archOutBtn.title = t('graph.text_ui_0383');
    archOutBtn.addEventListener('click', () => {
      state.archifyZoom = Math.max(0.5, Number((state.archifyZoom - 0.15).toFixed(2)));
      applyArchifyZoom();
    });
    zoomBadgeBtn = el('span', `${Math.round(state.archifyZoom * 100)}%`, 'st-zoom-readout');
    const archInBtn = el('button', '＋', 'st-btn');
    archInBtn.type = 'button';
    archInBtn.title = t('graph.text_ui_0384');
    archInBtn.addEventListener('click', () => {
      state.archifyZoom = Math.min(2.0, Number((state.archifyZoom + 0.15).toFixed(2)));
      applyArchifyZoom();
    });
    const archResetBtn = el('button', '1:1', 'st-btn');
    archResetBtn.type = 'button';
    archResetBtn.title = t('graph.restore_100_original');
    archResetBtn.addEventListener('click', () => {
      state.archifyZoom = 1;
      applyArchifyZoom();
    });
    fsBtnRef = el('button', state.fullscreenGraph ? t('graph.exit') : t('graph.canvas'), `st-btn${state.fullscreenGraph ? ' is-active' : ''}`);
    fsBtnRef.type = 'button';
    fsBtnRef.addEventListener('click', () => {
      state.fullscreenGraph = !state.fullscreenGraph;
      split.classList.toggle('is-fullscreen', state.fullscreenGraph);
      fsBtnRef.classList.toggle('is-active', state.fullscreenGraph);
      fsBtnRef.textContent = state.fullscreenGraph ? t('graph.exit') : t('graph.canvas');
      if (!state.fullscreenGraph) floatBar.hidden = true;
      applyArchifyZoom();
    });
    canvasControls.append(archOutBtn, zoomBadgeBtn, archInBtn, archResetBtn, fsBtnRef);
  }
  toolbar.append(modeControls, canvasControls);
  leftCard.append(toolbar);
  if (state.graphMode === 'dag') leftCard.append(locatorBar);

  if (state.graphMode === 'archify' && state.snap.archifyDiagrams[state.archifyIdx]) {
    const fig = state.snap.archifyDiagrams[state.archifyIdx];
    const stage = el('div', null, 'st-archify-stage');
    const zoomWrap = el('div', null, 'st-archify-zoom-wrap');
    const iframe = prevArchifyFrame && prevArchifySrc === desiredArchifySrc ? prevArchifyFrame : el('iframe', null, 'st-archify-frame');
    if (prevArchifySrc !== desiredArchifySrc) {
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.title = fig.title;
      iframe.setAttribute('data-archify-src', desiredArchifySrc);
      if (iframe.getAttribute?.('src') !== desiredArchifySrc) iframe.src = desiredArchifySrc;
    }

    applyArchifyZoom = () => {
      const z = Math.max(0.5, Math.min(2.0, Number(state.archifyZoom) || 1));
      if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(z * 100)}%`;
      const baseH = Math.max(580, (window.innerHeight || 900) - (state.fullscreenGraph ? 124 : 142));
      if (Math.abs(z - 1) < 0.01) {
        zoomWrap.style.width = '100%';
        zoomWrap.style.height = `${baseH}px`;
        iframe.style.width = '100%';
        iframe.style.height = `${baseH}px`;
        iframe.style.transform = 'none';
      } else if (z < 1) {
        zoomWrap.style.width = '100%';
        zoomWrap.style.height = `${baseH}px`;
        iframe.style.width = `${(100 / z).toFixed(2)}%`;
        iframe.style.height = `${Math.round(baseH / z)}px`;
        iframe.style.transformOrigin = '0 0';
        iframe.style.transform = `scale(${z})`;
      } else {
        zoomWrap.style.width = `${Math.round(100 * z)}%`;
        zoomWrap.style.height = `${Math.round(baseH * z)}px`;
        iframe.style.width = '100%';
        iframe.style.height = `${baseH}px`;
        iframe.style.transformOrigin = '0 0';
        iframe.style.transform = `scale(${z})`;
      }
      try {
        iframe.contentWindow?.postMessage({ __studioArchifyHost: true, type: 'set-zoom', zoom: 1 }, '*');
      } catch {}
    };
    iframe.addEventListener('load', () => applyArchifyZoom());
    stage.addEventListener('wheel', ev => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        state.archifyZoom = Math.min(2.0, Math.max(0.5, Number((state.archifyZoom + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
        applyArchifyZoom();
      }
    }, { passive: false });

    const bindArchifyNodeSelection = (nodeId, nodeLabel) => {
      if (!nodeId) return;
      const allBindings = Array.isArray(fig.bindings) ? fig.bindings : [];
      const matched = allBindings.filter(b => b.nodeId === nodeId);
      const primary = matched.find(b => b.pageId === fig.docPageId) || matched[0] || (fig.docPageId ? { pageId: fig.docPageId, anchor: null } : null);
      const targetItem = resolveStudioItemByPageId(primary?.pageId || fig.docPageId);
      if (!targetItem) {
        showStudioToast(t('graph.node_nodelabel_nodeid_none_body_doc', { node_label: nodeLabel || nodeId }), { tone: 'warn', durationMs: 3500 });
        return;
      }
      state.archifySelectedNode = { nodeId, label: nodeLabel || nodeId, bindings: matched };
      state.selectedUid = targetItem.uid;
      state.selectedAnchor = primary?.anchor || null;
      appActions.mountDocumentReader(rightCard, targetItem, {
        anchorId: state.selectedAnchor,
        archifyContext: state.archifySelectedNode,
        inGraphInspector: true,
      });
      if (state.fullscreenGraph) {
        floatBar.replaceChildren();
        floatBar.append(
          el('span', primary?.anchor ? t('graph.node_selected_locate_with_anchor', { label: nodeLabel || nodeId, target: targetItem.code || targetItem.title, anchor: primary.anchor, count: matched.length }) : t('graph.node_selected_locate', { label: nodeLabel || nodeId, target: targetItem.code || targetItem.title, count: matched.length })),
          (() => {
            const openBtn = el('button', t('graph.exit_body'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
            openBtn.type = 'button';
            openBtn.style.height = '26px';
            openBtn.addEventListener('click', () => {
              state.fullscreenGraph = false;
              split.classList.remove('is-fullscreen');
              if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = t('graph.canvas'); }
              floatBar.hidden = true;
            });
            return openBtn;
          })(),
        );
        floatBar.hidden = false;
      }
    };

    runtimeRefs.graphAbortCtrl = new AbortController();
    window.addEventListener('message', ev => {
      if (ev.source !== iframe.contentWindow) return;
      const msg = ev.data;
      if (!msg || msg.__studioArchify !== true) return;
      if (msg.type === 'node-click' && msg.nodeId) {
        bindArchifyNodeSelection(String(msg.nodeId), String(msg.label || msg.nodeId));
      } else if (msg.type === 'focus-search') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
      } else if (msg.type === 'escape' && state.fullscreenGraph) {
        state.fullscreenGraph = false;
        split.classList.remove('is-fullscreen');
        if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = t('graph.canvas'); }
        floatBar.hidden = true;
      }
    }, { signal: runtimeRefs.graphAbortCtrl.signal });

    zoomWrap.append(iframe);
    stage.append(floatBar, zoomWrap);
    applyArchifyZoom();
    leftCard.append(stage);
  } else {
    const viewport = el('div', null, 'st-graph-viewport st-graph-svg-stage');
    viewport.id = 'st-graph-viewport';
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'st-graph-svg');
    svgRef = svg;
    viewport.append(svg);
    const scrollHint = el('div', t('graph.more_graph_card_canvas'), 'st-graph-scroll-hint');
    scrollHint.setAttribute('data-testid', 'graph-viewport-scroll-hint');
    leftCard.append(viewport, scrollHint);
    const syncGraphScrollHint = () => {
      const hasOverflow = viewport.scrollHeight > viewport.clientHeight + 8;
      const atBottom = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 8;
      scrollHint.classList.toggle('is-visible', hasOverflow && !atBottom && !state.fullscreenGraph);
    };
    viewport.addEventListener('scroll', syncGraphScrollHint, { passive: true });

    const updateSelectionInPlace = () => {
      svg.querySelectorAll('.st-node-group').forEach(g => {
        g.classList.toggle('is-selected', g.dataset.uid === state.selectedUid);
      });
      svg.querySelectorAll('.st-edge-path').forEach(p => {
        const hi = Boolean(state.selectedUid && (p.dataset.from === state.selectedUid || p.dataset.to === state.selectedUid));
        p.classList.toggle('is-hi', hi);
      });
      updateLocatorBar();
      const nextItem = (state.snap.reviewItems || []).find(i => i.uid === state.selectedUid)
        || (state.snap.nodes || []).find(n => n.uid === state.selectedUid) || null;
      appActions.mountDocumentReader(rightCard, nextItem, { inGraphInspector: true });
    };

    paintSvgCanvas = () => {
      const prevTop = viewport.scrollTop;
      const prevLeft = viewport.scrollLeft;
      const cw = Math.max(360, viewport.clientWidth || window.innerWidth - (state.fullscreenGraph ? 60 : 540));
      const layout = computeAdaptiveGraphLayout(state.snap, {
        containerWidth: cw,
        fitWidth: true,
        wrapGrid: true,
        focusMode: state.focusSubgraph ? 'subgraph' : 'all',
        selectedUid: state.selectedUid,
      });
      currentLayout = layout;
      applyGraphAutoFitIfNeeded(state, layout, viewport, zoomBadgeBtn);
      svg.replaceChildren();
      svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
      svg.style.width = `${Math.round(layout.renderWidth * state.zoom)}px`;
      svg.style.height = `${Math.round(layout.height * state.zoom)}px`;
      svg.style.transform = `translate(${state.panX}px, ${state.panY}px)`;

      const svgEl = (tag, attrs) => {
        const n = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        return n;
      };
      svg.append(createGraphArrowDefs(svgEl));
      for (const b of layout.bands) {
        svg.append(svgEl('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 10, class: 'st-lane-rect' }));
      }
      for (const e of layout.edges) {
        const hasSel = Boolean(state.selectedUid);
        const hi = hasSel && (e.from === state.selectedUid || e.to === state.selectedUid);
        const pEl = svgEl('path', {
          d: e.path,
          class: `st-edge-path${hi ? ' is-hi' : (hasSel ? ' is-muted' : '')}`,
          'marker-end': hi ? 'url(#st-arrow-hi)' : 'url(#st-arrow-default)',
        });
        pEl.dataset.from = e.from;
        pEl.dataset.to = e.to;
        if (e.bidirectional) pEl.dataset.bidirectional = '1';
        svg.append(pEl);
      }
      const nodesByLayer = new Map();
      for (const nd of layout.nodes) {
        const lk = nd.layer || '__all__';
        if (!nodesByLayer.has(lk)) nodesByLayer.set(lk, []);
        nodesByLayer.get(lk).push(nd);
      }
      const bandByLayer = new Map();
      const uniformPendingLayers = new Set();
      const uniformTypeByLayer = new Map();
      for (const b of layout.bands) {
        bandByLayer.set(b.id, b);
        const layerList = nodesByLayer.get(b.id) || [];
        const layerPending = resolveGraphLayerPendingLabel({ band: b, layerList, snap: state.snap, getEffectiveStatus, t });
        if (layerPending.allPending) uniformPendingLayers.add(b.id);
        const distinctTypes = new Set(layerList.map(n => String(n.typeLabel || '').trim()).filter(Boolean));
        if (layerList.length >= 2 && distinctTypes.size === 1) uniformTypeByLayer.set(b.id, [...distinctTypes][0]);
        const labelTxt = layerPending.labelTxt;
        const pillW = Math.min(b.w - 24, Math.max(132, Math.round(labelTxt.length * 12.2 + 24)));
        const pillG = svgEl('g', { class: 'st-lane-header-group', 'data-testid': `graph-lane-header-${b.id}`, 'data-layer-total-pending': String(layerPending.totalPending), 'data-layer-active-pending': String(layerPending.activePending), 'data-layer-baseline-pending': String(layerPending.baselinePending) });
        pillG.append(svgEl('rect', { x: b.x + 12, y: b.y + 9, width: pillW, height: 25, rx: 12.5, class: 'st-lane-pill' }));
        const lt = svgEl('text', { x: b.x + 24, y: b.y + 26, class: 'st-lane-title' });
        lt.textContent = labelTxt;
        pillG.append(lt);
        svg.append(pillG);
      }
      const svgNodeDisambigByUid = new Map();
      for (const layerNodes of nodesByLayer.values()) {
        const layerDisambig = computeDisambiguatedLabels(layerNodes, {
          getTitle: n => humanizeDocumentBaseTitle(n.path || '', n.title || '') || n.title || t('graph.graph_node'),
          getId: n => n.code || n.uid,
          getContextHint: n => extractPathDisambiguator(n.path || '', n.code),
        });
        layerNodes.forEach((n, idx) => {
          svgNodeDisambigByUid.set(n.uid, layerDisambig[idx]);
        });
      }

      for (const nd of layout.nodes) {
        const isIsolatedNode = isGraphNodeIsolated(nd);
        const eff = getEffectiveStatus(nd.target || nd.uid);
        const sm = STATUS_META[eff] || STATUS_META.pending;
        const dNode = svgNodeDisambigByUid.get(nd.uid);
        const ndHumanTitle = dNode?.title || humanizeDocumentBaseTitle(nd.path || '', nd.title || '') || nd.title || t('graph.graph_node');
        const ndFullTitle = dNode?.fullLabel || ndHumanTitle;
        const parentBand = bandByLayer.get(nd.layer) || null;
        const isUniformPending = false;
        const g = svgEl('g', {
          class: `st-node-group${nd.uid === state.selectedUid ? ' is-selected' : ''}${isIsolatedNode ? ' is-isolated' : ''}`,
          role: 'button',
          tabindex: '0',
        });
        g.dataset.uid = nd.uid;
        if (nd.code) g.dataset.nodeCode = nd.code;
        if (isIsolatedNode) g.dataset.isolated = '1';
        if (dNode?.isColliding) g.dataset.disambig = '1';
        const fullHoverText = formatEntityHoverTooltip({
          title: `${ndHumanTitle}${nd.code ? ` (${nd.code})` : ''}`,
          id: nd.code || nd.uid || '',
          path: nd.path || '',
        });
        const svgTitleEl = svgEl('title', {});
        svgTitleEl.textContent = fullHoverText;
        g.append(
          svgTitleEl,
          svgEl('rect', { x: nd.x, y: nd.y, width: nd.w, height: nd.h, rx: 6, class: 'st-node-rect' }),
        );
        const statusReservePx = isIsolatedNode ? 92 : (isUniformPending ? 22 : 76);
        const charsLine1 = Math.max(9, Math.floor((nd.w - statusReservePx - 16) / 13));
        const charsLine2 = Math.max(11, Math.floor((nd.w - 22) / 13));
        const tTxt = svgEl('text', { x: nd.x + 10, y: nd.y + 20, class: 'st-node-title' });
        const splitTitle = splitGraphNodeTwoLines(ndFullTitle, charsLine1, charsLine2);
        if (splitTitle.singleLine) {
          tTxt.textContent = splitTitle.line1;
        } else {
          if (splitTitle.isTrunc) {
            g.setAttribute('data-overflow-tooltip', fullHoverText);
          }
          const ts1 = svgEl('tspan', { x: nd.x + 10, y: nd.y + 19 });
          ts1.textContent = splitTitle.line1;
          const ts2 = svgEl('tspan', { x: nd.x + 10, y: nd.y + 35 });
          ts2.textContent = splitTitle.line2;
          tTxt.append(ts1, ts2);
        }
        const sTxt = svgEl('text', {
          x: nd.x + nd.w - 10,
          y: nd.y + 19,
          'text-anchor': 'end',
          fill: isIsolatedNode ? 'var(--st-amber-fg)' : sm.color,
          class: 'st-node-status',
        });
        sTxt.textContent = isIsolatedNode
          ? t('graph.isolated_pending_fill')
          : (isUniformPending ? sm.dot : `${sm.dot} ${sm.label}`);
        g.append(tTxt, sTxt);

        const rawTypeLine = String(nd.typeLabel || '').trim();
        const bandLbl = String(parentBand?.label || '').trim();
        const isDuplicateBandType = !rawTypeLine
          || rawTypeLine === bandLbl
          || (bandLbl && bandLbl.includes(rawTypeLine))
          || uniformTypeByLayer.get(nd.layer) === rawTypeLine;
        const showCardCode = Boolean(nd.code && !ndFullTitle.includes(nd.code));
        const bottomMeta = [showCardCode ? nd.code : '', isDuplicateBandType ? '' : rawTypeLine].filter(Boolean).join(' | ');
        if (bottomMeta) {
          const cTxt = svgEl('text', { x: nd.x + 10, y: nd.y + 56, class: 'st-node-code' });
          const maxCodeChars = Math.max(12, Math.floor((nd.w - 20) / 8));
          cTxt.textContent = bottomMeta.length > maxCodeChars ? `${bottomMeta.slice(0, maxCodeChars - 1)}…` : bottomMeta;
          g.append(cTxt);
        }
        const selectCurrentNode = () => {
          state.selectedUid = nd.uid;
          if (state.focusSubgraph) {
            paintSvgCanvas();
            updateSelectionInPlace();
          } else {
            // 原地高亮连线与更新阅读器，全图坐标与滚动条 100% 恒定不动且不强退全屏
            updateSelectionInPlace();
          }
        };
        g.addEventListener('click', ev => {
          ev.stopPropagation();
          selectCurrentNode();
        });
        g.addEventListener('keydown', ev => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            ev.stopPropagation();
            selectCurrentNode();
          }
        });
        svg.append(g);
      }
      viewport.scrollTop = prevTop;
      viewport.scrollLeft = prevLeft;
      syncGraphScrollHint();
    };

    viewport.addEventListener('wheel', ev => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        state.graphUserAdjusted = true; state.zoom = Math.min(2.4, Math.max(0.4, Number((state.zoom + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
        if (svgRef && currentLayout) {
          svgRef.style.width = `${Math.round(currentLayout.renderWidth * state.zoom)}px`;
          svgRef.style.height = `${Math.round(currentLayout.height * state.zoom)}px`;
        }
        if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(state.zoom * 100)}%`;
      }
    }, { passive: false });

    let dragging = false, sx = 0, sy = 0;
    runtimeRefs.graphAbortCtrl = new AbortController();
    viewport.addEventListener('mousedown', ev => {
      if (ev.target.closest('.st-node-group')) return;
      dragging = true; sx = ev.clientX - state.panX; sy = ev.clientY - state.panY;
      viewport.classList.add('is-panning');
    });
    window.addEventListener('mousemove', ev => {
      if (!dragging) return;
      state.graphUserAdjusted = true; state.panX = ev.clientX - sx; state.panY = ev.clientY - sy;
      svg.style.transform = `translate(${state.panX}px, ${state.panY}px)`;
    }, { signal: runtimeRefs.graphAbortCtrl.signal });
    window.addEventListener('mouseup', () => {
      dragging = false;
      viewport.classList.remove('is-panning');
    }, { signal: runtimeRefs.graphAbortCtrl.signal });

    graphResizeObserver = new ResizeObserver(() => {
      if (graphResizeRafId) cancelAnimationFrame(graphResizeRafId);
      graphResizeRafId = requestAnimationFrame(() => {
        graphResizeRafId = 0;
        paintSvgCanvas();
      });
    });
    graphResizeObserver.observe(viewport);
    graphResizeRafId = requestAnimationFrame(() => {
      graphResizeRafId = 0;
      paintSvgCanvas();
    });
    updateLocatorBar();
  }

  const activeItem = (state.snap.reviewItems || []).find(i => i.uid === state.selectedUid)
    || (state.snap.nodes || []).find(n => n.uid === state.selectedUid) || null;
  appActions.mountDocumentReader(rightCard, activeItem, { inGraphInspector: true });

  if (!state.fullscreenGraph) {
    let savedPct = 66;
    try {
      const rawPct = Number(typeof localStorage !== 'undefined' ? localStorage.getItem('studio.graph.splitPct') : 66);
      if (Number.isFinite(rawPct) && rawPct >= 34 && rawPct <= 66) savedPct = rawPct;
    } catch {}
    split.classList.add('has-resizer');
    split.style.setProperty('--graph-left-pct', `${savedPct}%`);
    const resizer = el('div', null, 'st-graph-resizer');
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', t('graph.graph_canvas_doc_reading'));
    resizer.setAttribute('aria-valuemin', '34');
    resizer.setAttribute('aria-valuemax', '66');
    resizer.setAttribute('aria-valuenow', String(savedPct));
    resizer.tabIndex = 0;
    const applySplitPct = nextPct => {
      const clamped = Math.max(34, Math.min(66, Math.round(nextPct * 10) / 10));
      split.style.setProperty('--graph-left-pct', `${clamped}%`);
      resizer.setAttribute('aria-valuenow', String(clamped));
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('studio.graph.splitPct', String(clamped));
      } catch {}
    };
    resizer.addEventListener('pointerdown', ev => {
      ev.preventDefault();
      resizer.setPointerCapture?.(ev.pointerId);
      const onMove = moveEv => {
        const rect = split.getBoundingClientRect();
        if (!rect || rect.width < 740) return;
        const minPct = (360 / rect.width) * 100;
        const maxPct = 100 - minPct;
        const raw = ((moveEv.clientX - rect.left) / rect.width) * 100;
        applySplitPct(Math.max(minPct, Math.min(maxPct, raw)));
      };
      const onUp = () => {
        resizer.removeEventListener('pointermove', onMove);
        resizer.removeEventListener('pointerup', onUp);
        resizer.removeEventListener('pointercancel', onUp);
      };
      resizer.addEventListener('pointermove', onMove);
      resizer.addEventListener('pointerup', onUp);
      resizer.addEventListener('pointercancel', onUp);
    });
    resizer.addEventListener('keydown', ev => {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        const cur = Number.parseFloat(split.style.getPropertyValue('--graph-left-pct')) || 66;
        applySplitPct(cur + (ev.key === 'ArrowRight' ? 3 : -3));
      }
    });
    split.append(leftCard, resizer, rightCard);
  } else {
    split.append(leftCard, rightCard);
  }
  host.append(split);
  if (archifyRenderKey) host.__archifyRenderKey = archifyRenderKey; else delete host.__archifyRenderKey;
}
