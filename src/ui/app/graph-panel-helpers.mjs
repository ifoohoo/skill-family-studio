// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 制品图谱节点孤立判定与 SVG 双行截断排版纯辅助函数

import { normalizeCanonicalDirectedEdges } from '../../graph-layout.mjs';

const GRAPH_NO_START_PUNCT = new Set(['、', '，', '。', '：', '；', '！', '？', '）', '】', '」', '』', '》', ']', ')', ',', '.', ':', ';']);
const GRAPH_NO_END_PUNCT = new Set(['（', '【', '「', '『', '《', '(', '[']);
const ISOLATION_TRACKED_TYPES = new Set(['requirement', 'user_story', 'feature', 'scenario', 'decision']);

export function computeGraphNodeRelationSummary(snap, curNode) {
  if (!snap || !curNode?.uid) return { upEdges: [], downEdges: [], bidirectionalCount: 0 };
  const { upDownByUid } = normalizeCanonicalDirectedEdges(snap.nodes || [], snap.edges || [], snap.layers);
  const bucket = upDownByUid.get(curNode.uid);
  return {
    upEdges: bucket?.up || [],
    downEdges: bucket?.down || [],
    bidirectionalCount: bucket?.bidirectionalCount || 0,
  };
}

export function createGraphArrowDefs(svgEl) {
  const defs = svgEl('defs', {});
  const specs = [
    ['st-arrow-default', 'st-edge-arrow-default', 7, 7, 7],
    ['st-arrow-hi', 'st-edge-arrow-hi', 8, 8, 8],
  ];
  for (const [id, cls, w, h, refX] of specs) {
    const marker = svgEl('marker', {
      id,
      viewBox: '0 0 10 10',
      refX,
      refY: 5,
      markerWidth: w,
      markerHeight: h,
      orient: 'auto-start-reverse',
      markerUnits: 'userSpaceOnUse',
    });
    marker.append(svgEl('path', { d: 'M 1 1.5 L 9 5 L 1 8.5 z', class: cls }));
    defs.append(marker);
  }
  return defs;
}

function isGraphAsciiTokenChar(ch) {
  return Boolean(ch && /[A-Za-z0-9._]/.test(ch));
}

export function isGraphNodeIsolated(node, upDeg = null, downDeg = null) {
  if (!node) return false;
  if (node.isIsolated) return true;
  if (!ISOLATION_TRACKED_TYPES.has(node.type)) return false;
  const inCount = upDeg !== null ? upDeg : Number(node.inDegree || 0);
  const outCount = downDeg !== null ? downDeg : Number(node.outDegree || 0);
  return inCount === 0 && outCount === 0;
}

export function splitGraphNodeTwoLines(text, maxLine1, maxLine2) {
  const src = String(text || '').trim();
  if (src.length <= maxLine1) {
    return { singleLine: true, line1: src, line2: '', isTrunc: false };
  }
  let cut = maxLine1;
  if (isGraphAsciiTokenChar(src[cut - 1]) && isGraphAsciiTokenChar(src[cut])) {
    const minBack = Math.max(1, cut - 5);
    for (let k = cut - 1; k >= minBack; k -= 1) {
      const prevCh = src[k - 1];
      if (/\s/.test(prevCh) || prevCh === '-' || prevCh === '/' || !isGraphAsciiTokenChar(prevCh)) {
        cut = k;
        break;
      }
    }
  }
  if (cut < src.length && GRAPH_NO_START_PUNCT.has(src[cut])) {
    if (cut + 1 < src.length && !GRAPH_NO_START_PUNCT.has(src[cut + 1])) {
      cut += 1;
    } else if (cut > 1) {
      cut -= 1;
    }
  }
  if (cut > 1 && GRAPH_NO_END_PUNCT.has(src[cut - 1])) {
    cut -= 1;
  }
  const l1 = src.slice(0, cut).replace(/\s+$/, '');
  const rest = src.slice(cut).replace(/^\s+/, '');
  if (!rest) {
    return { singleLine: true, line1: l1, line2: '', isTrunc: false };
  }
  const isTrunc = rest.length > maxLine2;
  const l2 = isTrunc ? `${rest.slice(0, Math.max(1, maxLine2 - 1)).replace(/\s+$/, '')}…` : rest;
  return { singleLine: false, line1: l1, line2: l2, isTrunc };
}

export const GRAPH_FIT_MIN_ZOOM = 0.65;
export const GRAPH_FIT_MAX_ZOOM = 1;

export function computeGraphFitToViewZoom({
  layoutWidth,
  layoutHeight,
  viewportWidth,
  viewportHeight,
  minZoom = GRAPH_FIT_MIN_ZOOM,
  maxZoom = GRAPH_FIT_MAX_ZOOM,
  padding = 16,
} = {}) {
  const lw = Number(layoutWidth) || 0;
  const lh = Number(layoutHeight) || 0;
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  const floor = Math.max(GRAPH_FIT_MIN_ZOOM, Number(minZoom) || GRAPH_FIT_MIN_ZOOM);
  const ceil = Math.max(floor, Number(maxZoom) || GRAPH_FIT_MAX_ZOOM);
  if (lw <= 0 || lh <= 0 || vw <= 0 || vh <= 0) return ceil;
  const availW = Math.max(120, vw - padding);
  const availH = Math.max(120, vh - padding);
  const rawScale = Math.min(availW / lw, availH / lh, ceil);
  return Number(Math.max(floor, Math.min(ceil, rawScale)).toFixed(2));
}

export function applyGraphAutoFitIfNeeded(state, layout, viewport, zoomBadgeBtn = null) {
  if (!state || !layout || !Array.isArray(layout.nodes) || layout.nodes.length === 0) return false;
  const repoKey = String(state.repoId || '');
  if (state.graphAutoFitRepoId !== repoKey) {
    state.graphAutoFitRepoId = repoKey;
    state.graphUserAdjusted = false;
    state.graphAutoFitApplied = false;
  }
  if (state.graphUserAdjusted || state.graphAutoFitApplied) return false;
  const rawVw = Number(viewport?.clientWidth || 0);
  const rawVh = Number(viewport?.clientHeight || 0);
  const vw = rawVw > 0
    ? rawVw
    : Math.max(360, (typeof window !== 'undefined' ? window.innerWidth : 1280) - (state.fullscreenGraph ? 60 : 540));
  const vh = rawVh > 0
    ? rawVh
    : Math.max(360, (typeof window !== 'undefined' ? window.innerHeight : 900) - 240);
  state.zoom = computeGraphFitToViewZoom({
    layoutWidth: layout.renderWidth || layout.width,
    layoutHeight: layout.height,
    viewportWidth: vw,
    viewportHeight: vh,
  });
  state.panX = 0;
  state.panY = 0;
  if (rawVw > 0 && rawVh > 0) state.graphAutoFitApplied = true;
  if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(state.zoom * 100)}%`;
  return true;
}

export function resolveGraphLayerPendingLabel({ band, layerList = [], snap = null, getEffectiveStatus, t }) {
  const reviewItems = Array.isArray(snap?.reviewItems) ? snap.reviewItems : [];
  const itemByKey = new Map();
  let hasBaselineScope = false;
  for (const it of reviewItems) {
    if (!it || typeof it !== 'object') continue;
    if (it.reviewScope === 'baseline') hasBaselineScope = true;
    const normPath = String(it.path || it.relPath || '').trim().replace(/\\/g, '/');
    if (it.target) itemByKey.set(String(it.target), it);
    if (it.uid) itemByKey.set(String(it.uid), it);
    if (normPath) itemByKey.set(normPath, it);
  }
  let pendingCnt = 0;
  let activePendingCnt = 0;
  let baselinePendingCnt = 0;
  for (const nd of layerList) {
    if (!nd) continue;
    if (getEffectiveStatus(nd.target || nd.uid) !== 'pending') continue;
    pendingCnt += 1;
    const normPath = String(nd.path || '').trim().replace(/\\/g, '/');
    const matched = itemByKey.get(String(nd.target || ''))
      || itemByKey.get(String(nd.uid || ''))
      || (normPath ? itemByKey.get(normPath) : null)
      || null;
    let isActive = false;
    if (matched) {
      isActive = !matched.isMachineContract
        && !matched.isTestSpec
        && matched.reviewScope !== 'reference'
        && matched.reviewScope !== 'baseline';
    } else if (nd.reviewScope) {
      isActive = nd.reviewScope === 'active';
    } else {
      isActive = !hasBaselineScope;
    }
    if (isActive) activePendingCnt += 1;
    else baselinePendingCnt += 1;
  }
  const allPending = layerList.length >= 2 && pendingCnt === layerList.length;
  const dualScope = Boolean(baselinePendingCnt > 0 || (hasBaselineScope && pendingCnt > 0));
  let labelTxt;
  if (allPending) {
    labelTxt = dualScope
      ? t('graph.layer_label_pending_dual_scope', { label: band.label, total: band.total, active: activePendingCnt })
      : t('graph.layer_label_pending', { label: band.label, total: band.total });
  } else if (dualScope) {
    labelTxt = t('graph.layer_label_mixed_dual_scope', { label: band.label, total: band.total, pending: pendingCnt, active: activePendingCnt });
  } else {
    labelTxt = t('graph.layer_label', { label: band.label, total: band.total });
  }
  return {
    allPending,
    dualScope,
    totalPending: pendingCnt,
    activePending: activePendingCnt,
    baselinePending: baselinePendingCnt,
    labelTxt,
  };
}
