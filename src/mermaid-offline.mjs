// @requirement REQ-STUDIO-024
// @feature STU025
// @scenario S-030

const escapeXml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[ch]));

export function normalizeMermaidBreaks(rawLabel) {
  return String(rawLabel ?? '')
    .replace(/&lt;br\s*\/?&gt;/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .replace(/^["']|["']$/g, '');
}

export function formatMermaidSingleLine(rawLabel) {
  return normalizeMermaidBreaks(rawLabel)
    .split('\n')
    .map(part => part.trim())
    .filter(Boolean)
    .join(' / ');
}

export function estimateTextWidthPx(text, fontSize = 12) {
  let width = 0;
  for (const ch of String(text ?? '')) {
    if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) {
      width += fontSize * 1.02;
    } else if (/[il1.,:;!|'` ]/.test(ch)) {
      width += fontSize * 0.42;
    } else if (/[A-ZWM@]/.test(ch)) {
      width += fontSize * 0.72;
    } else {
      width += fontSize * 0.6;
    }
  }
  return width;
}

export function splitMermaidLabelLines(rawLabel, { maxLinePx = 228, fontSize = 12, maxLines = 3 } = {}) {
  const normalized = normalizeMermaidBreaks(rawLabel);
  const explicitLines = normalized
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean);
  if (explicitLines.length === 0) return [String(rawLabel ?? '').trim() || '节点'];

  const out = [];
  for (const seg of explicitLines) {
    if (estimateTextWidthPx(seg, fontSize) <= maxLinePx) {
      out.push(seg);
      continue;
    }
    let cur = '';
    for (const ch of seg) {
      const next = cur + ch;
      if (cur && estimateTextWidthPx(next, fontSize) > maxLinePx) {
        out.push(cur.trim());
        cur = ch === ' ' ? '' : ch;
      } else {
        cur = next;
      }
    }
    if (cur.trim()) out.push(cur.trim());
  }
  if (out.length <= maxLines) return out;
  const kept = out.slice(0, maxLines);
  const last = kept[maxLines - 1];
  kept[maxLines - 1] = last.endsWith('…') ? last : `${last.slice(0, Math.max(1, last.length - 1))}…`;
  return kept;
}

function rectsOverlap(a, b, pad = 4) {
  return !(
    a.x2 + pad <= b.x1
    || a.x1 >= b.x2 + pad
    || a.y2 + pad <= b.y1
    || a.y1 >= b.y2 + pad
  );
}

export function renderMermaidOffline(rawLines) {
  const cleanLines = rawLines.map(l => String(l ?? '').trim()).filter(l => l && !l.startsWith('%%'));
  const first = cleanLines[0] || '';
  const kindLabel = /^(?:flowchart|graph)\b/i.test(first) ? '流程图'
    : /^sequenceDiagram\b/i.test(first) ? '时序图'
      : /^stateDiagram(?:-v2)?\b/i.test(first) ? '状态流转图'
        : /^classDiagram\b/i.test(first) ? '类图'
          : /^erDiagram\b/i.test(first) ? '实体关系图' : '结构图';

  const nodeLabels = new Map();
  const nodeOrder = [];
  const ensureNode = (id, label) => {
    if (!id) return '';
    if (!nodeLabels.has(id)) {
      nodeLabels.set(id, label || id);
      nodeOrder.push(id);
    } else if (label && label !== id && nodeLabels.get(id) === id) {
      nodeLabels.set(id, label);
    }
    return id;
  };
  const regNode = token => {
    const t = String(token ?? '').trim();
    if (!t) return '';
    if (t === '[*]') return ensureNode('__start_end__', '起点 / 终点');
    const m = /^([A-Za-z0-9_.-]+)\s*(?:\["([^"]+)"\]|\[([^\]]+)\]|\("([^"]+)"\)|\(([^)]+)\)|\{([^}]+)\})?$/.exec(t);
    if (!m) {
      const clean = t.replace(/^["']|["']$/g, '');
      return ensureNode(clean, clean);
    }
    const id = m[1];
    const lbl = (m[2] || m[3] || m[4] || m[5] || m[6] || '').trim().replace(/^["']|["']$/g, '');
    return ensureNode(id, lbl || id);
  };

  const steps = [];
  for (const line of cleanLines.slice(1)) {
    if (/^(?:subgraph|end|direction|style|classDef|class|click|participant|actor)\b/i.test(line)) {
      const pMatch = /^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(line);
      if (pMatch) ensureNode(pMatch[1], (pMatch[2] || pMatch[1]).trim());
      continue;
    }
    const stateDesc = /^([A-Za-z0-9_.-]+)\s*:\s*([^>-].*)$/.exec(line);
    if (stateDesc && !line.includes('-->')) {
      ensureNode(stateDesc[1], stateDesc[2].trim());
      continue;
    }
    const seq = /^([^\s:-]+)\s*(?:-+>>?|--+>>?|\.+>>?|-+\))\s*([^\s:]+)\s*:\s*(.+)$/.exec(line);
    if (seq) { steps.push({ from: regNode(seq[1]), to: regNode(seq[2]), rel: seq[3].trim() }); continue; }
    const pipe = /^(.+?)\s*(?:--+>|==+>|\.-+>|<--+>)\s*\|([^|]+)\|\s*(.+)$/.exec(line);
    if (pipe) { steps.push({ from: regNode(pipe[1]), to: regNode(pipe[3]), rel: pipe[2].trim() }); continue; }
    const plain = /^(.+?)\s*(?:--+>|==+>|\.-+>|<--+>)\s*(.+?)(?:\s*:\s*(.+))?$/.exec(line);
    if (plain) { steps.push({ from: regNode(plain[1]), to: regNode(plain[2]), rel: (plain[3] || '').trim() }); continue; }
  }

  let svgHtml = '';
  if (nodeOrder.length > 0 && steps.length > 0) {
    const inDeg = new Map(nodeOrder.map(id => [id, 0]));
    const adj = new Map(nodeOrder.map(id => [id, []]));
    for (const s of steps) {
      if (s.from !== s.to) {
        adj.get(s.from)?.push(s.to);
        inDeg.set(s.to, (inDeg.get(s.to) || 0) + 1);
      }
    }
    const remDeg = new Map(inDeg);
    const kahnQueue = nodeOrder.filter(id => (remDeg.get(id) || 0) === 0);
    const topoOrder = [];
    let kHead = 0;
    while (kHead < kahnQueue.length) {
      const cur = kahnQueue[kHead++];
      topoOrder.push(cur);
      for (const nxt of adj.get(cur) || []) {
        const nextDeg = (remDeg.get(nxt) || 0) - 1;
        remDeg.set(nxt, nextDeg);
        if (nextDeg === 0) kahnQueue.push(nxt);
      }
    }
    const depth = new Map(nodeOrder.map(id => [id, 0]));
    for (const cur of topoOrder) {
      const d = depth.get(cur) || 0;
      const nextD = Math.min(10, d + 1);
      for (const nxt of adj.get(cur) || []) {
        if ((depth.get(nxt) || 0) < nextD) {
          depth.set(nxt, nextD);
        }
      }
    }
    // 对含环未入 topoOrder 的节点，保留最短 BFS 深度避免无限递增
    const topoSet = new Set(topoOrder);
    if (topoSet.size < nodeOrder.length) {
      const cycVisited = new Set(topoOrder);
      const cycQueue = [...topoOrder];
      if (cycQueue.length === 0 && nodeOrder.length > 0) {
        cycQueue.push(nodeOrder[0]);
        cycVisited.add(nodeOrder[0]);
      }
      let cHead = 0;
      while (cHead < cycQueue.length) {
        const cur = cycQueue[cHead++];
        const d = depth.get(cur) || 0;
        for (const nxt of adj.get(cur) || []) {
          if (!cycVisited.has(nxt) && d < 10) {
            cycVisited.add(nxt);
            depth.set(nxt, d + 1);
            cycQueue.push(nxt);
          }
        }
      }
    }

    const cols = new Map();
    for (const id of nodeOrder) {
      const c = depth.get(id) || 0;
      if (!cols.has(c)) cols.set(c, []);
      cols.get(c).push(id);
    }
    const colKeys = [...cols.keys()].sort((a, b) => a - b);

    const wrappedById = new Map();
    let maxNodeLinePx = 120;
    for (const id of nodeOrder) {
      const lines = splitMermaidLabelLines(nodeLabels.get(id) || id, { maxLinePx: 236, fontSize: 12, maxLines: 3 });
      wrappedById.set(id, lines);
      for (const ln of lines) {
        maxNodeLinePx = Math.max(maxNodeLinePx, estimateTextWidthPx(ln, 12));
      }
    }
    const edgeTexts = steps.slice(0, 40).map(s => formatMermaidSingleLine(s.rel));
    const maxEdgeLabelPx = edgeTexts.reduce((mx, txt) => Math.max(mx, estimateTextWidthPx(txt, 10.5)), 0);

    const boxW = Math.min(280, Math.max(180, Math.ceil(maxNodeLinePx) + 32));
    const colGap = Math.max(76, Math.min(188, Math.ceil(maxEdgeLabelPx) + 36));
    const rowGap = 28;
    const padX = 24;
    const padY = 24;

    const nodeMetaById = new Map();
    const colHeights = new Map();
    let maxColHeight = 0;
    for (const ck of colKeys) {
      const arr = cols.get(ck);
      let ch = 0;
      arr.forEach((id, idx) => {
        const lines = wrappedById.get(id) || [id];
        const h = Math.max(46, lines.length * 16 + 22);
        nodeMetaById.set(id, { lines, h });
        ch += h + (idx > 0 ? rowGap : 0);
      });
      colHeights.set(ck, ch);
      maxColHeight = Math.max(maxColHeight, ch);
    }

    let totalW = padX * 2 + colKeys.length * boxW + Math.max(0, colKeys.length - 1) * colGap;
    let totalH = padY * 2 + Math.max(60, maxColHeight);
    const pos = new Map();
    colKeys.forEach((ck, ci) => {
      const arr = cols.get(ck);
      const colSpanH = colHeights.get(ck) || 0;
      let cursorY = padY + Math.round((totalH - padY * 2 - colSpanH) / 2);
      for (const id of arr) {
        const meta = nodeMetaById.get(id);
        pos.set(id, {
          x: padX + ci * (boxW + colGap),
          y: cursorY,
          w: boxW,
          h: meta.h,
          lines: meta.lines,
        });
        cursorY += meta.h + rowGap;
      }
    });

    const nodeBoxes = [...pos.values()].map(p => ({
      x1: p.x,
      y1: p.y,
      x2: p.x + p.w,
      y2: p.y + p.h,
    }));
    const placedLabels = [];
    const arrowId = `mmd-arrow-${rawLines.length}-${nodeOrder.length}`;
    const edgePaths = [];
    const edgeLabels = [];

    for (const s of steps.slice(0, 40)) {
      const p1 = pos.get(s.from);
      const p2 = pos.get(s.to);
      if (!p1 || !p2) continue;
      let pathD = '';
      let lx = 0;
      let ly = 0;
      if (s.from === s.to || (p1.x === p2.x && p1.y === p2.y)) {
        const cx = p1.x + p1.w / 2;
        const cy = p1.y;
        pathD = `M ${cx - 18} ${cy} C ${cx - 18} ${cy - 28}, ${cx + 18} ${cy - 28}, ${cx + 18} ${cy}`;
        lx = cx;
        ly = Math.max(14, cy - 22);
      } else if (p2.x > p1.x) {
        const x1 = p1.x + p1.w;
        const y1 = p1.y + p1.h / 2;
        const x2 = p2.x;
        const y2 = p2.y + p2.h / 2;
        const mx = (x1 + x2) / 2;
        pathD = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
        lx = mx;
        ly = (y1 + y2) / 2;
      } else if (p1.x === p2.x) {
        const goDown = p2.y > p1.y;
        const verticalSpan = Math.abs(p2.y - p1.y);
        const isAdjacentSameCol = goDown && verticalSpan <= p1.h + rowGap + 4;
        if (isAdjacentSameCol) {
          const cx = p1.x + p1.w / 2;
          const y1 = p1.y + p1.h;
          const y2 = p2.y;
          pathD = `M ${cx} ${y1} L ${cx} ${y2}`;
          lx = cx;
          ly = (y1 + y2) / 2;
        } else {
          const sideX = p1.x + p1.w + 34;
          const x1 = p1.x + p1.w;
          const y1 = p1.y + p1.h / 2;
          const x2 = p2.x + p2.w;
          const y2 = p2.y + p2.h / 2;
          if (sideX + 16 > totalW) totalW = Math.ceil(sideX + 16);
          pathD = `M ${x1} ${y1} C ${sideX} ${y1}, ${sideX} ${y2}, ${x2} ${y2}`;
          lx = sideX + 8;
          ly = (y1 + y2) / 2;
        }
      } else {
        const x1 = p1.x + p1.w / 2;
        const y1 = p1.y + p1.h;
        const x2 = p2.x + p2.w / 2;
        const y2 = p2.y + p2.h;
        const bow = Math.max(y1, y2) + 28;
        if (bow + 20 > totalH) totalH = bow + 20;
        pathD = `M ${x1} ${y1} C ${x1} ${bow}, ${x2} ${bow}, ${x2} ${y2}`;
        lx = (x1 + x2) / 2;
        ly = bow - 6;
      }
      edgePaths.push(`<path d="${pathD}" fill="none" stroke="var(--st-accent)" stroke-width="1.6" stroke-opacity="0.82" marker-end="url(#${arrowId})" />`);

      const relSingle = formatMermaidSingleLine(s.rel);
      if (relSingle) {
        const relLabel = relSingle.length > 28 ? `${relSingle.slice(0, 27)}…` : relSingle;
        const lw = Math.max(40, Math.ceil(estimateTextWidthPx(relLabel, 10.5)) + 14);
        const lh = 18;
        let resolvedY = Math.max(lh / 2 + 4, ly);
        for (const dy of [0, -18, 18, -36, 36]) {
          const candY = resolvedY + dy;
          if (candY - lh / 2 < 4) continue;
          const candRect = { x1: lx - lw / 2, y1: candY - lh / 2, x2: lx + lw / 2, y2: candY + lh / 2 };
          const collides = nodeBoxes.some(nb => rectsOverlap(candRect, nb, 2))
            || placedLabels.some(lb => rectsOverlap(candRect, lb, 3));
          if (!collides) {
            resolvedY = candY;
            break;
          }
        }
        const desiredLeft = Math.max(4, lx - lw / 2);
        if (desiredLeft + lw + 6 > totalW) {
          totalW = Math.ceil(desiredLeft + lw + 6);
        }
        const finalRect = {
          x1: desiredLeft,
          y1: resolvedY - lh / 2,
          x2: desiredLeft + lw,
          y2: resolvedY + lh / 2,
        };
        if (finalRect.y2 + 6 > totalH) totalH = Math.ceil(finalRect.y2 + 6);
        placedLabels.push(finalRect);
        const rx = finalRect.x1;
        const ry = finalRect.y1;
        const cxText = rx + lw / 2;
        edgeLabels.push(
          `<g class="st-mermaid-edge-label"><rect x="${rx}" y="${ry}" width="${lw}" height="${lh}" rx="4" fill="var(--st-surface)" fill-opacity="0.94" stroke="var(--st-border)" stroke-width="0.8" /><text x="${cxText}" y="${ry + 13}" text-anchor="middle" fill="var(--st-fg-sec)" font-size="10.5">${escapeXml(relLabel)}</text></g>`,
        );
      }
    }

    const nodeParts = [];
    for (const id of nodeOrder) {
      const p = pos.get(id);
      const lines = p.lines;
      const lineStep = 16;
      const firstLineY = Math.round(p.y + (p.h - (lines.length - 1) * lineStep) / 2 + 4);
      const cx = p.x + p.w / 2;
      const tspans = lines
        .map((ln, idx) => `<tspan x="${cx}" y="${firstLineY + idx * lineStep}">${escapeXml(ln)}</tspan>`)
        .join('');
      nodeParts.push(
        `<g><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8" fill="var(--st-surface)" stroke="var(--st-border-strong)" stroke-width="1.4" /><text x="${cx}" y="${firstLineY}" text-anchor="middle" fill="var(--st-fg)" font-size="12" font-weight="600">${tspans}</text></g>`,
      );
    }
    svgHtml = `<div class="st-mermaid-svg-wrap"><svg class="st-mermaid-svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="${escapeXml(kindLabel)}"><defs><marker id="${arrowId}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--st-accent)" /></marker></defs>${edgePaths.join('')}${nodeParts.join('')}${edgeLabels.join('')}</svg></div>`;
  }

  const stepsHtml = steps.length
    ? `<ol class="st-mermaid-steps">${steps.slice(0, 40).map(s => `<li><span class="st-chip">${escapeXml(formatMermaidSingleLine(nodeLabels.get(s.from) || s.from))}</span><span class="st-mermaid-rel">${escapeXml(formatMermaidSingleLine(s.rel) || '→')}</span><span class="st-chip">${escapeXml(formatMermaidSingleLine(nodeLabels.get(s.to) || s.to))}</span></li>`).join('')}</ol>`
    : '';
  const codeHtml = `<pre class="st-code-block" data-lang="mermaid"><code>${rawLines.map(escapeXml).join('\n')}</code></pre>`;
  return `<div class="st-mermaid-card"><div class="st-mermaid-head"><span class="st-badge st-badge-indigo">Mermaid ${escapeXml(kindLabel)}（离线可视化图）</span><span class="st-muted-xs">${steps.length ? `共 ${nodeOrder.length} 个节点 | ${steps.length} 条流转边` : '源码预览'}</span></div>${svgHtml}${steps.length ? `<details class="st-mermaid-raw"><summary class="st-muted-xs">展开关系明细与 Mermaid 源码</summary>${stepsHtml}${codeHtml}</details>` : codeHtml}</div>`;
}
