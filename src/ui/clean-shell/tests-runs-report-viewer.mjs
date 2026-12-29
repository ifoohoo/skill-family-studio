// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// 阶段④安全报告内联阅读器：仅消费显式 reportPath 与服务端安全 Markdown，限制 30 张懒加载图片。

import { t } from '../../i18n.mjs';
import { splitMarkdownTableCells } from '../../markdown-table-utils.mjs';
import {
  mountV019ReportActions,
  normalizeActionReportPath,
  resolveRunContextFromSources,
} from './tests-v019-actions.mjs';

export const MAX_REPORT_IMAGES = 30;

export function normalizeDeclaredReportPath(raw) {
  return normalizeActionReportPath(raw);
}

export function resolveDeclaredReportForViewer({ statusPayload = null, snap = null, normalizedSuite = null, tsState = null } = {}) {
  return resolveRunContextFromSources({ statusPayload, snap, normalizedSuite, tsState });
}

export function decodeReportEntities(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, h) => {
      const cp = Number.parseInt(h, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);?/g, (_m, d) => {
      const cp = Number.parseInt(d, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

export function isSafeReportAssetUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const url = rawUrl.trim();
  if (!url) return false;
  if (/[\u0000-\u001F\u007F\s]/.test(url)) return false;
  if (url.startsWith('//')) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return false;
  const prefix = '/api/runs-report-asset?';
  if (!url.startsWith(prefix)) return false;
  const query = url.slice(prefix.length);
  if (!query || query.includes('#')) return false;
  const params = new URLSearchParams(query);
  const repo = params.get('repo');
  const relPath = params.get('path');
  if (!repo || !relPath) return false;
  if (relPath.includes('\\') || relPath.includes('\0')) return false;
  if (!relPath.startsWith('.runs/') || relPath.split('/').includes('..')) return false;
  return true;
}

function isExternalImageUrl(rawUrl) {
  const cleaned = String(rawUrl ?? '').replace(/[\u0000-\u001F\u007F\s]+/g, '');
  if (!cleaned) return false;
  if (cleaned.startsWith('//')) return true;
  let decoded = cleaned;
  try { decoded = decodeURIComponent(cleaned); } catch {}
  const lower = decoded.replace(/[\u0000-\u001F\u007F\s]+/g, '').toLowerCase();
  return /^(?:https?|data|javascript|vbscript|file):/.test(lower) || lower.startsWith('//');
}

function appendTextNode(doc, parent, text) {
  const value = String(text ?? '');
  if (!value) return;
  if (doc && typeof doc.createTextNode === 'function') parent.append(doc.createTextNode(value));
  else parent.append(value);
}

function appendInlineTextNodes({ doc, mk, parent, rawText }) {
  const text = decodeReportEntities(rawText);
  const tokenRe = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let pos = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > pos) appendTextNode(doc, parent, text.slice(pos, match.index));
    if (match[1] !== undefined) {
      const codeEl = mk('code', match[1], 'st-inline-code');
      parent.append(codeEl);
    } else if (match[2] !== undefined) {
      const strong = mk('strong', match[2]);
      parent.append(strong);
    } else if (match[3] !== undefined) {
      const em = mk('em', match[3]);
      parent.append(em);
    }
    pos = match.index + match[0].length;
  }
  if (pos < text.length) appendTextNode(doc, parent, text.slice(pos));
}

function appendInlineMarkdown({ doc, mk, parent, rawText, state }) {
  const text = decodeReportEntities(rawText);
  const imageRe = /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  let pos = 0;
  let match;
  while ((match = imageRe.exec(text)) !== null) {
    if (match.index > pos) {
      appendInlineTextNodes({ doc, mk, parent, rawText: text.slice(pos, match.index) });
    }
    const alt = match[1] || '';
    const rawUrl = String(match[2] || match[3] || '').trim();
    const imageNumber = state.totalImages + 1;
    state.totalImages = imageNumber;
    if (imageNumber > state.maxImages) {
      appendTextNode(doc, parent, t('common.v019_report_image_limit'));
    } else if (isExternalImageUrl(rawUrl)) {
      appendTextNode(doc, parent, t('common.v019_report_blocked_external_image'));
    } else if (!isSafeReportAssetUrl(rawUrl)) {
      appendTextNode(doc, parent, t('common.v019_report_blocked_image'));
    } else {
      const img = mk('img', null, 'st-report-image');
      img.setAttribute('src', rawUrl);
      img.setAttribute('alt', alt);
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      parent.append(img);
      state.renderedImages += 1;
    }
    pos = match.index + match[0].length;
  }
  if (pos < text.length) {
    const rest = text.slice(pos);
    if (state.totalImages > state.maxImages && /!\[[^\]]*\]\([^)]*\)/.test(rest)) {
      const filtered = rest.replace(/!\[[^\]]*\]\([^)]*\)/g, () => {
        state.totalImages += 1;
        return t('common.v019_report_image_limit');
      });
      appendInlineTextNodes({ doc, mk, parent, rawText: filtered });
    } else {
      appendInlineTextNodes({ doc, mk, parent, rawText: rest });
    }
  }
}

export function renderReportMarkdown({ doc, mk, markdown, maxImages = MAX_REPORT_IMAGES }) {
  const nodes = [];
  const state = { totalImages: 0, renderedImages: 0, maxImages };
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  const makeBlock = (tag, text, cls) => mk(tag, text, cls);

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    if (/^\s{0,3}(?:```|~~~)/.test(line)) {
      const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      const fenceChar = fenceMatch ? fenceMatch[1][0] : '`';
      const fenceLen = fenceMatch ? fenceMatch[1].length : 3;
      const lang = fenceMatch ? String(fenceMatch[2] || '').trim() : '';
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const pre = makeBlock('pre', null, 'st-code-block');
      if (lang) pre.setAttribute('data-lang', lang);
      const code = makeBlock('code', codeLines.join('\n'));
      if (lang) code.className = `language-${lang}`;
      pre.append(code);
      nodes.push(pre);
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const h = makeBlock(`h${level}`, null);
      appendInlineMarkdown({ doc, mk, parent: h, rawText: headingMatch[2], state });
      nodes.push(h);
      i += 1;
      continue;
    }
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      nodes.push(makeBlock('hr'));
      i += 1;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const quote = makeBlock('blockquote');
      const p = makeBlock('p');
      quoteLines.forEach((ql, qIdx) => {
        if (qIdx > 0) p.append(makeBlock('br'));
        appendInlineMarkdown({ doc, mk, parent: p, rawText: ql, state });
      });
      quote.append(p);
      nodes.push(quote);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const parseRow = row => splitMarkdownTableCells(row);
      const table = makeBlock('table');
      const thead = makeBlock('thead');
      const htr = makeBlock('tr');
      for (const cell of parseRow(line)) {
        const th = makeBlock('th');
        appendInlineMarkdown({ doc, mk, parent: th, rawText: cell, state });
        htr.append(th);
      }
      thead.append(htr);
      table.append(thead);
      const tbody = makeBlock('tbody');
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const tr = makeBlock('tr');
        for (const cell of parseRow(lines[i])) {
          const td = makeBlock('td');
          appendInlineMarkdown({ doc, mk, parent: td, rawText: cell, state });
          tr.append(td);
        }
        tbody.append(tr);
        i += 1;
      }
      table.append(tbody);
      nodes.push(table);
      continue;
    }
    const listMatch = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (listMatch) {
      const ordered = /^\d+[.)]$/.test(listMatch[1]);
      const list = makeBlock(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const itemMatch = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!itemMatch) break;
        const li = makeBlock('li');
        appendInlineMarkdown({ doc, mk, parent: li, rawText: itemMatch[2], state });
        list.append(li);
        i += 1;
      }
      nodes.push(list);
      continue;
    }
    const paraLines = [];
    while (i < lines.length) {
      const current = lines[i];
      const currentTrim = current.trim();
      if (!currentTrim) break;
      if (/^\s{0,3}(?:```|~~~)/.test(current)) break;
      if (/^(#{1,6})\s+/.test(currentTrim)) break;
      if (/^(?:---+|\*\*\*+|___+)$/.test(currentTrim)) break;
      if (/^>\s?/.test(currentTrim)) break;
      if (/^\s*\|.*\|\s*$/.test(current)) break;
      if (/^\s*([-*+]|\d+[.)])\s+/.test(current)) break;
      paraLines.push(current);
      i += 1;
    }
    if (paraLines.length > 0) {
      const p = makeBlock('p');
      paraLines.forEach((pl, pIdx) => {
        if (pIdx > 0) p.append(makeBlock('br'));
        appendInlineMarkdown({ doc, mk, parent: p, rawText: pl, state });
      });
      nodes.push(p);
    } else {
      i += 1;
    }
  }
  return {
    nodes,
    imageCount: state.totalImages,
    renderedImages: state.renderedImages,
    maxImages,
  };
}

export function createTestsRunsReportSection({
  doc,
  mk,
  badge,
  testBtn,
  state,
  cleanState,
  tsState,
  repoId,
  apiJson,
  apiPost,
  onToast,
  onOpenTab,
  actionContext = null,
  statusPayload = null,
  snap = null,
  normalizedSuite = null,
  runContext = null,
} = {}) {
  const resolved = runContext || resolveRunContextFromSources({ statusPayload, snap, normalizedSuite, tsState });
  if (!resolved || resolved.valid !== true || !resolved.reportPath) return null;
  const reportPath = resolved.reportPath;
  const section = mk('section', null, 'st-card real-repo-panel-card st-tests-runs-report-card');
  section.setAttribute('data-testid', 'tests-runs-report-card');
  section.dataset.reportPath = reportPath;
  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', t('common.v019_report_section_title'), 'st-primary-title'),
    badge ? badge(reportPath, 'zinc') : mk('span', reportPath, 'st-badge st-badge-zinc'),
  );
  section.append(head);
  const body = mk('div', null, 'st-wb-section-stack st-tests-runs-report-body');
  body.setAttribute('data-testid', 'tests-runs-report-content');
  const loadingEl = mk('div', t('common.v019_report_loading'), 'st-muted-xs');
  body.append(loadingEl);
  section.append(body);

  const context = {
    ...(actionContext || {}),
    state: actionContext?.state || state,
    cleanState: actionContext?.cleanState || cleanState,
    tsState: actionContext?.tsState || tsState,
    repoId: actionContext?.repoId || repoId,
    apiPost: actionContext?.apiPost || apiPost,
    onToast: actionContext?.onToast || onToast,
    onOpenTab: actionContext?.onOpenTab || onOpenTab,
    getRunContext: () => resolved,
    runContext: resolved,
  };
  mountV019ReportActions({
    mk,
    testBtn,
    card: section,
    context,
    reportPath,
    runId: resolved.runId || null,
  });

  const load = async () => {
    if (typeof apiJson !== 'function') {
      body.replaceChildren(mk('div', t('common.v019_report_load_failed'), 'st-wb-inline-error'));
      return;
    }
    try {
      const url = `/api/runs-report?repo=${encodeURIComponent(repoId || '')}&path=${encodeURIComponent(reportPath)}`;
      const res = await apiJson(url);
      if (!res || res.ok !== true || typeof res.content !== 'string') {
        body.replaceChildren(mk('div', t('common.v019_report_load_failed'), 'st-wb-inline-error'));
        return;
      }
      if (!res.content.trim()) {
        body.replaceChildren(mk('div', t('common.v019_report_empty'), 'st-muted-xs'));
        return;
      }
      const rendered = renderReportMarkdown({ doc, mk, markdown: res.content, maxImages: MAX_REPORT_IMAGES });
      body.replaceChildren(...rendered.nodes);
      body.dataset.imageCount = String(rendered.renderedImages);
    } catch {
      body.replaceChildren(mk('div', t('common.v019_report_load_failed'), 'st-wb-inline-error'));
    }
  };
  const ready = Promise.resolve().then(load);
  try {
    Object.defineProperty(section, '_reportReady', { value: ready, configurable: true, enumerable: false });
  } catch {
    section._reportReady = ready;
  }
  return section;
}
