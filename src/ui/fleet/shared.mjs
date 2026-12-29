// @feature STU006
// @feature STU003
// 多智能体编队共享工具、安全 Markdown DOM 渲染与树形节点布局

import { t } from '../../i18n.mjs';
import { splitMarkdownTableCells } from '../../markdown-table-utils.mjs';
export const SVG_NS = 'http://www.w3.org/2000/svg';
export const HUE_PALETTE = [
  '#4f46e5', // 0: 主控 indigo
  '#e11d48', // 1: 架构 rose
  '#0d9488', // 2: 前端 teal
  '#d97706', // 3: 文档 amber
  '#7c3aed', // 4: 核验 purple
  '#0284c7', // 5: 审阅 sky
  '#16a34a', // 6: 绿
  '#ea580c', // 7: 橙
];

export function hueFor(idx) {
  return HUE_PALETTE[Math.abs(Number(idx) || 0) % HUE_PALETTE.length];
}

export function fmtTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

export function fmtDur(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m${String(rem).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

export function fmtTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = v => String(v).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function fmtDateTimeFull(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = v => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function mk(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}

export function svgEl(doc, tag, attrs = {}) {
  const n = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

export function cleanFleetUiLabel(val) {
  return String(val ?? '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1')
    .replace(/\*{2,}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function dedupeSummaryAgainstTitle(rawSummary, rawTitle) {
  const sum = cleanFleetUiLabel(rawSummary);
  const title = cleanFleetUiLabel(rawTitle).replace(/…$/, '');
  if (!sum) return '';
  if (!title) return sum;
  if (sum === title || title.startsWith(sum)) return '';
  if (sum.startsWith(title)) {
    const rest = sum.slice(title.length).replace(/^[：:，,。；;\u00b7\-\s]+/, '').trim();
    return rest.length >= 8 ? rest : '';
  }
  return sum;
}

function appendInlineFormatted(parent, text, doc) {
  const str = String(text ?? '');
  const tokens = str.split(/(`[^`]+`|\*\*[^*]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*))/g);
  for (const tok of tokens) {
    if (!tok) continue;
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
      parent.append(mk(doc, 'code', tok.slice(1, -1), 'st-inline-code'));
    } else if (tok.startsWith('**') && tok.endsWith('**') && tok.length >= 4) {
      parent.append(mk(doc, 'strong', tok.slice(2, -2)));
    } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length >= 3) {
      parent.append(mk(doc, 'em', tok.slice(1, -1)));
    } else {
      parent.append(doc.createTextNode(tok));
    }
  }
}

export function renderSafeMarkdownToDom(markdown, doc = document) {
  const wrap = mk(doc, 'div', null, 'st-fleet-md-body');
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  const parseTableCells = row => splitMarkdownTableCells(row);
  const isTableSep = row => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(row.trim());

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { codeLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      const pre = mk(doc, 'pre', null, 'st-code-block');
      pre.append(mk(doc, 'code', codeLines.join('\n')));
      wrap.append(pre);
      continue;
    }
    if (/^(---|\*\*\*|___)$/.test(trimmed)) {
      wrap.append(mk(doc, 'hr', null, 'st-fleet-md-hr'));
      i++;
      continue;
    }
    const hm = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hm) {
      const h = mk(doc, `h${Math.min(4, hm[1].length + 1)}`, null, 'st-fleet-md-h');
      appendInlineFormatted(h, hm[2], doc);
      wrap.append(h);
      i++;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const bq = mk(doc, 'blockquote', null, 'st-fleet-md-quote');
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        const lineTxt = lines[i].trim().replace(/^>\s?/, '');
        if (lineTxt) {
          const p = mk(doc, 'p', null, 'st-fleet-md-p');
          appendInlineFormatted(p, lineTxt, doc);
          bq.append(p);
        }
        i++;
      }
      if (bq.children.length) wrap.append(bq);
      continue;
    }
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = parseTableCells(trimmed);
      i += 2;
      const tblWrap = mk(doc, 'div', null, 'st-table-wrap');
      const tbl = mk(doc, 'table', null, 'st-table');
      const thead = mk(doc, 'thead');
      const thr = mk(doc, 'tr');
      for (const hCell of headers) {
        const th = mk(doc, 'th');
        appendInlineFormatted(th, hCell, doc);
        thr.append(th);
      }
      thead.append(thr);
      const tbody = mk(doc, 'tbody');
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('```')) {
        const rowCells = parseTableCells(lines[i]);
        const tr = mk(doc, 'tr');
        for (let c = 0; c < headers.length; c++) {
          const td = mk(doc, 'td');
          appendInlineFormatted(td, rowCells[c] ?? '', doc);
          tr.append(td);
        }
        tbody.append(tr);
        i++;
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      wrap.append(tblWrap);
      continue;
    }
    const isListStop = ln => {
      const lt = ln.trim();
      return !lt || /^#{1,4}\s/.test(lt) || /^```/.test(lt) || /^(---|\*\*\*|___)$/.test(lt) || /^>\s?/.test(lt) || /^[-*+]\s+/.test(lt) || /^\d+\.\s+/.test(lt);
    };
    if (/^[-*+]\s+/.test(trimmed)) {
      const ul = mk(doc, 'ul', null, 'st-fleet-md-list');
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        const parts = [lines[i].trim().replace(/^[-*+]\s+/, '')];
        i++;
        while (i < lines.length && !isListStop(lines[i])) { parts.push(lines[i].trim()); i++; }
        const li = mk(doc, 'li');
        appendInlineFormatted(li, parts.join(' '), doc);
        ul.append(li);
      }
      wrap.append(ul);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const ol = mk(doc, 'ol', null, 'st-fleet-md-list');
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const parts = [lines[i].trim().replace(/^\d+\.\s+/, '')];
        i++;
        while (i < lines.length && !isListStop(lines[i])) { parts.push(lines[i].trim()); i++; }
        const li = mk(doc, 'li');
        appendInlineFormatted(li, parts.join(' '), doc);
        ol.append(li);
      }
      wrap.append(ol);
      continue;
    }
    const p = mk(doc, 'p', null, 'st-fleet-md-p');
    appendInlineFormatted(p, trimmed, doc);
    wrap.append(p);
    i++;
  }
  if (!wrap.children.length) wrap.append(mk(doc, 'p', t('orchestration.none_ui_3779'), 'st-muted-xs'));
  return wrap;
}

export function layoutFleetTreeNodes(agents) {
  const byDepth = new Map();
  for (const a of agents) {
    const d = Number.isFinite(a.depth) ? a.depth : (a.parentId ? 1 : 0);
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(a);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  const cardW = 192;
  const cardH = 82;
  const gapX = 16;
  const gapY = 38;
  const padX = 18;
  const padY = 16;
  const maxCols = Math.max(1, ...depths.map(d => Math.min(4, byDepth.get(d).length)));
  const totalW = Math.max(460, padX * 2 + maxCols * cardW + (maxCols - 1) * gapX);
  const pos = new Map();
  let curY = padY;

  for (const d of depths) {
    const arr = byDepth.get(d);
    const cols = Math.min(4, arr.length);
    const rows = Math.ceil(arr.length / cols);
    for (let r = 0; r < rows; r += 1) {
      const slice = arr.slice(r * cols, (r + 1) * cols);
      const rowW = slice.length * cardW + Math.max(0, slice.length - 1) * gapX;
      const startX = Math.max(padX, Math.round((totalW - rowW) / 2));
      slice.forEach((ag, ci) => {
        pos.set(ag.id, {
          x: startX + ci * (cardW + gapX),
          y: curY,
          w: cardW,
          h: cardH,
          agent: ag,
        });
      });
      curY += cardH + (r + 1 < rows ? 14 : 0);
    }
    curY += gapY;
  }
  const totalH = Math.max(220, curY - gapY + padY);
  return { totalW, totalH, pos };
}
