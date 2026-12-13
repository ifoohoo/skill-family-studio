// @feature STU001

export const DEFAULT_LAYERS = Object.freeze([
  { id: 'requirements', order: 0, label: '需求与规格' },
  { id: 'product', order: 1, label: '产品与故事' },
  { id: 'domain', order: 2, label: '领域与决策' },
  { id: 'architecture', order: 3, label: '架构与契约' },
  { id: 'scenarios', order: 4, label: '场景剧本' },
  { id: 'verification', order: 5, label: '测试与验证' },
]);

const CANONICAL_LAYER_ORDER = Object.freeze({
  requirements: 0,
  requirement: 0,
  prd: 0,
  product: 1,
  domain: 2,
  decision: 2,
  architecture: 3,
  design: 3,
  scenarios: 4,
  scenario: 4,
  verification: 5,
  implementation: 5,
});

const CANONICAL_TYPE_RANK = Object.freeze({
  prd: 0,
  requirement: 1,
  spec: 2,
  user_story: 10,
  story: 10,
  feature: 11,
  domain_model: 20,
  decision: 21,
  design: 30,
  api_contract: 31,
  ui_contract: 32,
  scenario: 40,
  implementation: 50,
  test: 51,
  e2e_test: 52,
});

export function getCanonicalNodeHierarchyKey(node, layerOrderMap = null) {
  const layerKey = String(node?.layer || '').toLowerCase();
  const layerOrder = layerOrderMap && layerOrderMap.has(node?.layer)
    ? layerOrderMap.get(node.layer)
    : (CANONICAL_LAYER_ORDER[layerKey] ?? 3);
  const typeRank = CANONICAL_TYPE_RANK[String(node?.type || '').toLowerCase()] ?? (layerOrder * 10 + 5);
  return { layerOrder, typeRank };
}

/**
 * 唯一规范有向边归并纯函数：
 * 1. 先按物理泳道 layerOrder 由上层指向下层（严禁下层倒指上层）；
 * 2. 同泳道内按与物理泳道严格自洽的 CANONICAL_TYPE_RANK 定向；
 * 3. 同泳道同类型双向互引时确定性合并并标注 bidirectional: true。
 */
export function normalizeCanonicalDirectedEdges(nodes = [], rawEdges = [], layers = DEFAULT_LAYERS) {
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(rawEdges) ? rawEdges : [];
  const layerOrderMap = new Map((Array.isArray(layers) && layers.length ? layers : DEFAULT_LAYERS).map(l => [l.id, l.order]));
  const nodeByUid = new Map(nodeList.map(nd => [nd.uid, nd]));
  const mergedByPair = new Map();
  let validRawCount = 0;

  for (const e of edgeList) {
    if (!e || !e.from || !e.to || e.from === e.to) continue;
    const nFrom = nodeByUid.get(e.from);
    const nTo = nodeByUid.get(e.to);
    if (!nFrom || !nTo) continue;
    validRawCount += 1;

    const kFrom = getCanonicalNodeHierarchyKey(nFrom, layerOrderMap);
    const kTo = getCanonicalNodeHierarchyKey(nTo, layerOrderMap);
    let fromUid = e.from;
    let toUid = e.to;
    if (kFrom.layerOrder !== kTo.layerOrder) {
      if (kFrom.layerOrder > kTo.layerOrder) { fromUid = e.to; toUid = e.from; }
    } else if (kFrom.typeRank !== kTo.typeRank) {
      if (kFrom.typeRank > kTo.typeRank) { fromUid = e.to; toUid = e.from; }
    } else {
      const revKey = `${e.to}→${e.from}`;
      if (mergedByPair.has(revKey)) {
        const existing = mergedByPair.get(revKey);
        existing.bidirectional = true;
        existing.rawCount += 1;
        continue;
      }
    }

    const pairKey = `${fromUid}→${toUid}`;
    if (mergedByPair.has(pairKey)) {
      const existing = mergedByPair.get(pairKey);
      if (existing.rawDirections && !existing.rawDirections.has(`${e.from}→${e.to}`)) {
        existing.bidirectional = true;
      }
      existing.rawDirections.add(`${e.from}→${e.to}`);
      existing.rawCount += 1;
    } else {
      mergedByPair.set(pairKey, {
        ...e,
        from: fromUid,
        to: toUid,
        bidirectional: false,
        rawCount: 1,
        rawDirections: new Set([`${e.from}→${e.to}`]),
      });
    }
  }

  const canonicalEdges = [...mergedByPair.values()].map(item => {
    const { rawDirections: _unused, ...clean } = item;
    return clean;
  });

  const upDownByUid = new Map();
  const ensureBucket = uid => {
    if (!upDownByUid.has(uid)) upDownByUid.set(uid, { up: [], down: [], bidirectionalCount: 0 });
    return upDownByUid.get(uid);
  };
  for (const ce of canonicalEdges) {
    const srcB = ensureBucket(ce.from);
    const dstB = ensureBucket(ce.to);
    srcB.down.push(ce.to);
    dstB.up.push(ce.from);
    if (ce.bidirectional) {
      srcB.bidirectionalCount += 1;
      dstB.bidirectionalCount += 1;
    }
  }

  return {
    canonicalEdges,
    rawEdgeCount: validRawCount,
    upDownByUid,
  };
}

export function computeEdgePath(src, dst) {
  if (!src || !dst) return '';
  const sameRow = Math.abs(src.y - dst.y) < 12;
  if (sameRow) {
    const colDist = Math.abs((src.colIndex ?? 0) - (dst.colIndex ?? 0));
    if (colDist <= 1 && Math.abs(src.x - dst.x) > 10) {
      const leftToRight = src.x < dst.x;
      const x1 = leftToRight ? src.x + src.w : src.x;
      const x2 = leftToRight ? dst.x : dst.x + dst.w;
      const y = Math.round(src.y + src.h / 2);
      return `M ${x1} ${y} L ${x2} ${y}`;
    }
    const x1 = src.x + src.w / 2;
    const y1 = src.y + src.h;
    const x2 = dst.x + dst.w / 2;
    const y2 = dst.y + dst.h;
    const arc = Math.min(12, Math.max(8, Math.abs(x2 - x1) * 0.03));
    return `M ${x1} ${y1} C ${x1} ${y1 + arc}, ${x2} ${y2 + arc}, ${x2} ${y2}`;
  }
  const downward = dst.y >= src.y;
  const x1 = src.x + src.w / 2;
  const y1 = downward ? src.y + src.h : src.y;
  const x2 = dst.x + dst.w / 2;
  const y2 = downward ? dst.y : dst.y + dst.h;
  const dy = Math.max(24, Math.abs(y2 - y1) * 0.42);
  return `M ${x1} ${y1} C ${x1} ${y1 + (downward ? dy : -dy)}, ${x2} ${y2 + (downward ? -dy : dy)}, ${x2} ${y2}`;
}

/**
 * 响应式宽屏自适应 + 同层多行自动折行（Wrap Grid）DAG 布局引擎。
 * 保证在 1920px、2560px（2K）与 3440px（21:9 带鱼屏）自动铺满容器宽度：
 * 多节点层自动折成多行网格并均匀铺满横向视口，少节点层适度放宽卡片并居中排布（避免孤岛撕裂），
 * 同时确保有效字号始终不低于可读阈值（>= 11px）。
 */
export function computeAdaptiveGraphLayout(
  snapshot,
  {
    containerWidth = 1600,
    fitWidth = true,
    wrapGrid = true,
    scopeMode = 'design',
    focusMode = 'all',
    selectedUid = null,
    baseFontPx = 12.5,
    minReadableFontPx = 11,
  } = {},
) {
  const allNodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
  const allEdges = Array.isArray(snapshot?.edges) ? snapshot.edges : [];
  const layerDefs = Array.isArray(snapshot?.layers) && snapshot.layers.length ? snapshot.layers : DEFAULT_LAYERS;

  const hasDesign = allNodes.some(n => n.isDesignNode !== false);
  const baseNodes = scopeMode === 'design' && hasDesign
    ? allNodes.filter(n => n.isDesignNode !== false || n.uid === selectedUid)
    : allNodes;

  const baseSet = new Set(baseNodes.map(n => n.uid));
  let activeSet = baseSet;
  if (focusMode === 'subgraph' && selectedUid && baseSet.has(selectedUid)) {
    const sub = new Set([selectedUid]);
    for (let hop = 0; hop < 2; hop += 1) {
      const frontier = [...sub];
      for (const e of allEdges) {
        if (frontier.includes(e.from) && baseSet.has(e.to)) sub.add(e.to);
        if (frontier.includes(e.to) && baseSet.has(e.from)) sub.add(e.from);
      }
    }
    activeSet = sub;
  }

  const buckets = new Map(layerDefs.map(l => [l.id, { ...l, nodes: [] }]));
  for (const nd of baseNodes) {
    if (!activeSet.has(nd.uid)) continue;
    const key = buckets.has(nd.layer) ? nd.layer : layerDefs[0].id;
    buckets.get(key).nodes.push(nd);
  }
  const activeLayers = [...buckets.values()]
    .filter(b => b.nodes.length > 0)
    .sort((a, b) => a.order - b.order);

  const safeContainerW = Math.max(360, Math.round(Number(containerWidth) || 1600));
  const isCompactContainer = safeContainerW < 560;
  const padX = isCompactContainer ? 12 : 24;
  const padY = 20;
  const bandPadX = isCompactContainer ? 10 : 16;
  const bandHeadH = 46;
  const bandPadBottom = 16;
  const bandGapY = 30;
  const isUltrawide = safeContainerW >= 3000;
  const is2K = safeContainerW >= 2200;
  const minCardW = isUltrawide ? 260 : 240;
  const maxCardW = isUltrawide ? 460 : (is2K ? 420 : 380);
  const cardH = 68;
  const gapX = is2K ? 26 : (isCompactContainer ? 18 : 24);
  const gapY = 14;

  const innerAvailW = Math.max(isCompactContainer ? 200 : minCardW, safeContainerW - padX * 2 - bandPadX * 2);
  const maxColsPerRow = isCompactContainer
    ? 1
    : (wrapGrid
      ? Math.max(1, Math.floor((innerAvailW + gapX) / (minCardW + gapX)))
      : Math.max(1, ...activeLayers.map(l => l.nodes.length)));

  const bands = [];
  const positionedNodes = [];
  const posByUid = new Map();
  let cursorY = padY;
  let naturalMaxW = safeContainerW;
  let wrappedLayerCount = 0;

  for (const layer of activeLayers) {
    const sorted = [...layer.nodes].sort((a, b) => {
      const degDiff = ((b.inDegree ?? 0) + (b.outDegree ?? 0)) - ((a.inDegree ?? 0) + (a.outDegree ?? 0));
      if (degDiff !== 0) return degDiff;
      return String(a.code ?? a.uid).localeCompare(String(b.code ?? b.uid), 'zh-CN', { numeric: true });
    });

    const cols = wrapGrid ? Math.min(sorted.length, maxColsPerRow) : sorted.length;
    const rows = Math.max(1, Math.ceil(sorted.length / cols));
    if (rows > 1) wrappedLayerCount += 1;

    let cardW = minCardW;
    let startX = padX + bandPadX;
    let stepX = minCardW + gapX;

    if (wrapGrid && fitWidth) {
      cardW = Math.min(
        innerAvailW,
        Math.max(minCardW, Math.min(maxCardW, Math.floor((innerAvailW - (cols - 1) * gapX) / cols))),
      );
      const occupiedW = cols * cardW + (cols - 1) * gapX;
      const leftover = Math.max(0, innerAvailW - occupiedW);
      if (cols === 1) {
        startX = padX + bandPadX + Math.round(leftover / 2);
        stepX = cardW + gapX;
      } else {
        const maxComfortableGap = 56;
        const rawExtra = Math.floor(leftover / (cols - 1));
        const extraGap = sorted.length >= maxColsPerRow
          ? rawExtra
          : Math.min(maxComfortableGap - gapX, rawExtra);
        stepX = cardW + gapX + Math.max(0, extraGap);
        const totalSpan = cardW + (cols - 1) * stepX;
        startX = padX + bandPadX + Math.max(0, Math.round((innerAvailW - totalSpan) / 2));
      }
    } else if (!wrapGrid) {
      const rowNeedW = padX * 2 + bandPadX * 2 + cols * minCardW + Math.max(0, cols - 1) * gapX;
      naturalMaxW = Math.max(naturalMaxW, rowNeedW);
      if (fitWidth && rowNeedW <= safeContainerW) {
        cardW = Math.max(minCardW, Math.min(maxCardW, Math.floor((innerAvailW - Math.max(0, cols - 1) * gapX) / Math.max(1, cols))));
        stepX = cardW + gapX;
      }
    }

    const canonicalForLayer = normalizeCanonicalDirectedEdges(baseNodes, allEdges, layerDefs);
    const sameRowJumpRows = new Set();
    const rowByUid = new Map();
    sorted.forEach((nd, idx) => {
      rowByUid.set(nd.uid, { row: Math.floor(idx / cols), col: idx % cols });
    });
    for (const ce of canonicalForLayer.canonicalEdges) {
      const a = rowByUid.get(ce.from);
      const b = rowByUid.get(ce.to);
      if (a && b && a.row === b.row && Math.abs(a.col - b.col) > 1) {
        sameRowJumpRows.add(a.row);
      }
    }
    const rowOffsets = [];
    let accRowY = 0;
    for (let r = 0; r < rows; r += 1) {
      rowOffsets.push(accRowY);
      const extraChannel = sameRowJumpRows.has(r) ? 16 : 0;
      accRowY += cardH + (r < rows - 1 ? gapY + extraChannel : extraChannel);
    }

    sorted.forEach((nd, idx) => {
      const rowIndex = Math.floor(idx / cols);
      const colIndex = idx % cols;
      const x = startX + colIndex * stepX;
      const y = cursorY + bandHeadH + rowOffsets[rowIndex];
      const item = { ...nd, x, y, w: cardW, h: cardH, rowIndex, colIndex };
      positionedNodes.push(item);
      posByUid.set(nd.uid, item);
    });

    const bandH = bandHeadH + accRowY + bandPadBottom;
    const bandW = (wrapGrid ? safeContainerW : Math.max(safeContainerW, naturalMaxW)) - padX * 2;
    bands.push({
      id: layer.id,
      label: layer.label,
      total: sorted.length,
      cols,
      rows,
      x: padX,
      y: cursorY,
      w: bandW,
      h: bandH,
    });
    cursorY += bandH + bandGapY;
  }

  const viewBoxWidth = wrapGrid ? safeContainerW : naturalMaxW;
  const viewBoxHeight = Math.max(240, cursorY - (bands.length ? bandGapY : 0) + padY);
  let renderWidth = viewBoxWidth;
  let effectiveFontPx = baseFontPx;
  let autoWrapRecommended = false;

  if (!wrapGrid && fitWidth && viewBoxWidth > safeContainerW) {
    const candidateScale = safeContainerW / viewBoxWidth;
    if (baseFontPx * candidateScale >= minReadableFontPx) {
      renderWidth = safeContainerW;
      effectiveFontPx = Number((baseFontPx * candidateScale).toFixed(2));
    } else {
      const minScale = minReadableFontPx / baseFontPx;
      renderWidth = Math.ceil(viewBoxWidth * minScale);
      effectiveFontPx = minReadableFontPx;
      autoWrapRecommended = true;
    }
  } else if (fitWidth) {
    renderWidth = safeContainerW;
  }

  const { canonicalEdges, rawEdgeCount, upDownByUid } = normalizeCanonicalDirectedEdges(positionedNodes, allEdges, layerDefs);
  const edges = canonicalEdges
    .map(e => {
      const src = posByUid.get(e.from);
      const dst = posByUid.get(e.to);
      if (!src || !dst || src.uid === dst.uid) return null;
      return { ...e, src, dst, path: computeEdgePath(src, dst) };
    })
    .filter(Boolean);

  return {
    width: viewBoxWidth,
    height: viewBoxHeight,
    renderWidth,
    containerWidth: safeContainerW,
    fitWidth,
    wrapGrid,
    maxColsPerRow,
    wrappedLayerCount,
    effectiveFontPx,
    minReadableFontPx,
    hasHorizontalOverflow: renderWidth > safeContainerW,
    autoWrapRecommended,
    bands,
    columns: bands,
    nodes: positionedNodes,
    edges,
    rawEdgeCount,
    upDownByUid,
  };
}

export function pickDefaultArtifactNode(nodes = []) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  const INACTIVE_RE = /^(?:deprecated|superseded|abandoned|rejected|archived|retired|history|obsolete|done)$/i;
  const ACTIVE_RE = /^(?:active|accepted|approved|current|implemented|verified|released|captured|open)$/i;
  const TYPE_TIER = {
    user_story: 100,
    story: 100,
    lifecycle: 98,
    prd: 96,
    requirement: 94,
    spec: 90,
    scenario: 84,
    feature: 78,
    domain_model: 72,
    decision: 68,
    design: 64,
  };
  const humanDesignPool = nodes.filter(n => n.isDesignNode !== false && !n.isMachineContract);
  const designPool = humanDesignPool.length > 0 ? humanDesignPool : nodes.filter(n => n.isDesignNode !== false);
  const pool = designPool.length > 0 ? designPool : nodes;
  const score = nd => {
    const s = String(nd.status ?? '').trim();
    const stScore = INACTIVE_RE.test(s) ? -200 : (ACTIVE_RE.test(s) ? 30 : 10);
    const tier = TYPE_TIER[nd.type] ?? (nd.isDesignNode !== false ? 50 : 10);
    const rootBonus = /^(?:[A-Z]+-)?(?:PRD|REQ|R|OVERVIEW|MAIN)[-_]?0*1$/i.test(String(nd.code ?? ''))
      || /总纲|总体|全景|架构|overview/i.test(String(nd.title ?? '')) ? 8 : 0;
    return stScore + tier + rootBonus;
  };
  return [...pool].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return ((b.inDegree ?? 0) + (b.outDegree ?? 0)) - ((a.inDegree ?? 0) + (a.outDegree ?? 0));
  })[0] ?? null;
}
