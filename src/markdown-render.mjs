// @feature STU001
// @feature STU002
// @requirement REQ-STUDIO-024

import { homedir } from 'node:os';
import {
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  summarizeStructuredJsonForHumans,
} from './human-semantic-summary.mjs';
import { renderMermaidOffline } from './mermaid-offline.mjs';
import { splitMarkdownTableCells } from './markdown-table-utils.mjs';
export { splitMarkdownTableCells };
import {
  blockedExternalImageText,
  isNonLocalResourceUrl,
  neutralizeDisallowedMarkdownLinks,
  tagAttributesReferenceExternalResource,
} from './ui/rich-content/sanitize.mjs';

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[ch]));

export function sanitizePublicText(value) {
  let out = String(value ?? '');
  const home = homedir();
  if (home && home.length > 1) out = out.replaceAll(home, '<USER_HOME>');
  return out
    .replace(/\/Users\/[^/"'\s]+\/\.local\/share\/fnm\/node-versions\/[^/"'\s]+\/installation\/bin/g, '<NODE_BIN>')
    .replace(/\/Volumes\/[^/\n"']+\/source/g, '<SOURCE_ROOT>')
    .replace(/\/Volumes\/[^/\n"']+/g, '<VOLUME_ROOT>')
    .replace(/\/Users\/[A-Za-z0-9._-]+/g, '<USER_HOME>');
}

const KNOWN_HTML_TAG_NAMES = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button',
  'caption', 'cite', 'code', 'col', 'colgroup', 'data', 'dd', 'del', 'details',
  'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'i', 'img',
  'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'mark', 'meta',
  'meter', 'nav', 'ol', 'optgroup', 'option', 'output', 'p', 'path', 'picture',
  'pre', 'progress', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'section',
  'select', 'small', 'source', 'span', 'strong', 'style', 'sub', 'summary', 'sup',
  'svg', 'table', 'tbody', 'td', 'textarea', 'tfoot', 'th', 'thead', 'time',
  'title', 'tr', 'track', 'u', 'ul', 'var', 'video', 'wbr',
]);

const BOOLEAN_HTML_ATTR_RE = /^(?:open|disabled|checked|selected|readonly|hidden|controls|muted|loop|autoplay|novalidate|required|multiple|defer|async)$/i;

export function stripSafeHtmlTags(text, replacement = ' ') {
  return String(text ?? '')
    .replace(/<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/g, (full, tag) => (
      KNOWN_HTML_TAG_NAMES.has(String(tag).toLowerCase()) || String(tag).includes('-') ? replacement : full
    ))
    .replace(
      /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g,
      (full, tag, attrs, selfClose) => {
        const lower = String(tag).toLowerCase();
        const attrStr = String(attrs || '').trim();
        const hasValuedAttr = /=/.test(attrStr);
        if (hasValuedAttr || selfClose === '/') {
          return KNOWN_HTML_TAG_NAMES.has(lower) || lower.includes('-') ? replacement : full;
        }
        if (!attrStr) {
          return KNOWN_HTML_TAG_NAMES.has(lower) ? replacement : full;
        }
        const bareTokens = attrStr.split(/\s+/).filter(Boolean);
        if (KNOWN_HTML_TAG_NAMES.has(lower) && bareTokens.every(tok => BOOLEAN_HTML_ATTR_RE.test(tok))) {
          return replacement;
        }
        return full;
      },
    );
}

export function cleanInlinePlain(text) {
  return stripSafeHtmlTags(
    sanitizePublicText(String(text ?? ''))
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\*{2,}/g, ''),
    ' ',
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripYamlFrontmatter(rawText) {
  const normalized = String(rawText ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
  const match = /^(?:[ \t]*\n)*---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n([\s\S]*)|$)/.exec(normalized);
  if (!match) return { frontmatterRaw: '', body: normalized, hasFrontmatter: false };
  const fmRaw = match[1] || '';
  if (fmRaw.trim() && !/^(?:#[^\n]*|[A-Za-z0-9_.-]+\s*:)/m.test(fmRaw.trimStart())) {
    return { frontmatterRaw: '', body: normalized, hasFrontmatter: false };
  }
  return {
    frontmatterRaw: fmRaw,
    body: match[2] ?? '',
    hasFrontmatter: true,
  };
}

export function extractArtifactBrief({
  rawText = '',
  frontmatter = null,
  fallbackTitle = '',
  code = '',
  typeLabel = '',
  path = '',
} = {}) {
  const sanitized = sanitizePublicText(String(rawText ?? ''));
  const stripped = stripYamlFrontmatter(sanitized);
  const body = stripped.body;
  const fmParsed = { ...(frontmatter && typeof frontmatter === 'object' ? frontmatter : {}) };
  if (stripped.hasFrontmatter && !frontmatter && stripped.frontmatterRaw) {
    for (const line of stripped.frontmatterRaw.split('\n')) {
      const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line.trim());
      if (!kv) continue;
      const k = kv[1];
      if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
      const v = kv[2].trim().replace(/^["']|["']$/g, '');
      if (v && !fmParsed[k]) fmParsed[k] = v;
    }
  }

  let h1Title = '';
  const bodyLines = body.split('\n');
  const proseSnippets = [];
  let inCodeFence = false;
  for (const rawLine of bodyLines) {
    const t = rawLine.trim();
    if (/^```/.test(t)) { inCodeFence = !inCodeFence; continue; }
    if (inCodeFence || !t) continue;
    if (t.startsWith('# ') && !h1Title) {
      h1Title = cleanInlinePlain(t.slice(2));
      continue;
    }
    if (/^#{2,6}\s/.test(t) || /^<!--/.test(t) || /^---+$/.test(t) || /^<details|^<\/details>|^<summary/i.test(t)) continue;
    if (/^\[阅读目录\]/.test(t) || /^故事编号\s+LC-\d+$/i.test(t) || /^\|/.test(t)) continue;
    if (/^[-*]\s+\*\*(?:related_|parent_|scenarios|design_docs|depends_on|所属|编号|状态)/i.test(t)) continue;
    if (/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.test(t)) continue;
    const stripped = cleanInlinePlain(t.replace(/^>\s*/, '').replace(/^[-*]\s+/, ''));
    if (stripped.length >= 10 && !/^[A-Za-z0-9_.:/-]+$/.test(stripped)) {
      proseSnippets.push(stripped);
      const joined = proseSnippets.join(' ');
      if (joined.length >= 110 && !/[，、；：,]$/.test(joined)) break;
      if (joined.length >= 340) break;
    }
  }

  const fileFallback = path ? String(path).split('/').pop().replace(/\.[^.]+$/, '') : '';
  const rawTitle = cleanInlinePlain(fmParsed.title || h1Title || fallbackTitle || code || fileFallback || '未命名制品');
  const humanizedTitle = humanizeDocumentBaseTitle(path, rawTitle);
  const title = humanizedTitle || rawTitle || cleanInlinePlain(code || fileFallback || '未命名制品');

  const isJsonPath = /\.json$/i.test(String(path || ''));
  const isCsvPath = /\.csv$/i.test(String(path || ''));
  let summary = cleanInlinePlain(fmParsed.summary || fmParsed.description || fmParsed.purpose || '');
  if (summary.length < 10 && isJsonPath) {
    try {
      const parsedJson = JSON.parse(sanitized);
      if (parsedJson && typeof parsedJson === 'object') {
        const strSum = !Array.isArray(parsedJson)
          ? (parsedJson.summary || parsedJson.description || parsedJson.reason || '')
          : '';
        if (typeof strSum === 'string' && cleanInlinePlain(strSum).length >= 10 && cleanInlinePlain(strSum) !== title) {
          summary = cleanInlinePlain(strSum);
        } else {
          const humanSummary = summarizeStructuredJsonForHumans(parsedJson, title);
          if (humanSummary?.headline) {
            summary = cleanInlinePlain(humanSummary.headline);
          }
        }
      }
    } catch {}
  } else if (summary.length < 10 && isCsvPath) {
    const nonEmptyRows = sanitized.split('\n').map(l => l.trim()).filter(Boolean);
    const cols = (nonEmptyRows[0] || '').split(',').map(c => c.trim()).filter(Boolean).slice(0, 5);
    const dataCount = Math.max(0, nonEmptyRows.length - 1);
    summary = cols.length > 0
      ? `CSV 表格数据记录（共 ${dataCount} 行，列：${cols.join('、')}）。`
      : `CSV 表格数据记录（${title}）。`;
  }
  if (summary.length < 10 && !isJsonPath && !isCsvPath) {
    summary = cleanInlinePlain(proseSnippets.join(' '));
  }
  if (summary.length < 10) {
    summary = (isJsonPath || isCsvPath)
      ? `结构化数据与状态证据文件（${title}）。`
      : `查看${typeLabel ? `「${typeLabel}」` : '制品'}「${title}」的业务范围、边界约定与验收细则。`;
  }
  if (summary.length > 105) {
    // 优先保留完整首句（中文用户故事常见 110~320 字单句），避免在半句话或逗号处硬截断
    const firstEndMatch = summary.slice(48, 360).match(/[。！？]/);
    if (firstEndMatch && typeof firstEndMatch.index === 'number') {
      summary = summary.slice(0, 48 + firstEndMatch.index + 1);
    } else if (summary.length > 340) {
      const cutWindow = summary.slice(48, 340);
      const punctOffset = Math.max(cutWindow.lastIndexOf('。'), cutWindow.lastIndexOf('；'), cutWindow.lastIndexOf('！'), cutWindow.lastIndexOf('，'));
      summary = punctOffset >= 0 ? `${summary.slice(0, 48 + punctOffset + 1).replace(/[，、；：,\s]+$/, '')}…` : `${summary.slice(0, 320).replace(/[，、；：,\s]+$/, '').trim()}…`;
    }
  }
  if (/[，、；：,]$/.test(summary)) {
    summary = `${summary.replace(/[，、；：,\s]+$/, '')}…`;
  }

  return { title, summary };
}

const HUMAN_FM_KEY_LABELS = Object.freeze({
  owner: '负责人',
  author: '作者',
  priority: '优先级',
  version: '版本',
  category: '业务分类',
  domain: '业务领域',
});

function renderDocHeroHtml({ title, summary, code, typeLabel, path, status, frontmatter, resolvedRelations } = {}) {
  const cleanTitle = humanizeDocumentBaseTitle(path || '', title || '') || title || '制品文档';
  const badges = [];
  if (typeLabel) badges.push(`<span class="st-badge st-badge-indigo">${escapeHtml(typeLabel)}</span>`);
  const stVal = status || frontmatter?.status;
  if (stVal) {
    badges.push(`<span class="st-badge st-badge-emerald" data-doc-lifecycle-badge="1" data-raw-status="${escapeHtml(String(stVal))}">状态：${escapeHtml(formatHumanStatus(String(stVal)))}</span>`);
  }
  const chipHtmlList = [];
  if (Array.isArray(resolvedRelations) && resolvedRelations.length > 0) {
    for (const rel of resolvedRelations.slice(0, 6)) {
      if (!rel?.title) continue;
      const chipTip = formatEntityHoverTooltip({ title: rel.title, id: rel.code || '', path: rel.path || '' });
      chipHtmlList.push(
        `<span class="st-doc-hero-chip"${rel.code ? ` data-rel-code="${escapeHtml(rel.code)}"` : ''}${chipTip ? ` title="${escapeHtml(chipTip)}"` : ''}>${escapeHtml(rel.label ? `${rel.label}：${rel.title}` : rel.title)}</span>`,
      );
    }
  }
  if (frontmatter && typeof frontmatter === 'object') {
    for (const [fk, fv] of Object.entries(frontmatter)) {
      const humanKey = HUMAN_FM_KEY_LABELS[String(fk).toLowerCase()];
      if (!humanKey) continue;
      if ((typeof fv === 'string' || typeof fv === 'number') && String(fv).trim()) {
        chipHtmlList.push(`<span class="st-doc-hero-chip">${escapeHtml(`${humanKey}：${String(fv).trim()}`)}</span>`);
      }
    }
  }
  const cappedChips = chipHtmlList.slice(0, 6);
  const metaChipsBlock = cappedChips.length > 2
    ? `<details class="st-doc-hero-meta-fold"><summary>关联制品与元信息（${cappedChips.length} 项）</summary><div class="st-doc-hero-meta">${cappedChips.join('')}</div></details>`
    : (cappedChips.length > 0 ? `<div class="st-doc-hero-meta">${cappedChips.join('')}</div>` : '');
  const hoverTip = formatEntityHoverTooltip({ title: cleanTitle, id: code || '', path: path || '' });
  const heroAttrs = [
    'class="st-doc-hero"',
    code ? `data-doc-code="${escapeHtml(String(code))}"` : '',
    path ? `data-doc-path="${escapeHtml(String(path))}"` : '',
    hoverTip ? `title="${escapeHtml(hoverTip)}"` : '',
  ].filter(Boolean).join(' ');
  return [
    `<header ${heroAttrs}>`,
    badges.length ? `<div class="st-doc-hero-top"><div class="st-graph-controls">${badges.join('')}</div></div>` : '',
    `<h1 class="st-doc-hero-title">${escapeHtml(cleanTitle)}</h1>`,
    summary ? `<p class="st-doc-hero-summary">${escapeHtml(summary)}</p>` : '',
    metaChipsBlock,
    '</header>',
  ].join('');
}

function replaceInlineBlockedImages(rawText) {
  const label = blockedExternalImageText();
  let out = String(rawText ?? '');
  out = out.replace(
    /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()\n]*\))+))(?:\s+["'][^"']*["'])?\s*\)/g,
    (_full, alt, angled, plain) => {
      const url = String(angled || plain || '').trim().replace(/\s+["'][^"']*["']\s*$/, '');
      if (isNonLocalResourceUrl(url)) return label;
      return alt || '';
    },
  );
  out = out.replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, block => {
    const hasExternal = [...block.matchAll(/<([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>/g)]
      .some(m => tagAttributesReferenceExternalResource(m[2] || ''));
    return hasExternal ? label : '';
  });
  out = out.replace(/<img\b([^>]*?)\/?>/gi, (_full, attrs) => (
    tagAttributesReferenceExternalResource(attrs || '') ? label : ''
  ));
  out = out.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '');
  out = out.replace(/<svg\b[^>]*\/>/gi, '');
  return out;
}

function parseFenceOpen(line) {
  const m = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(String(line ?? ''));
  if (!m) return null;
  return { char: m[1][0], len: m[1].length, info: m[2] || '' };
}

function isFenceCloseLine(line, fence) {
  const m = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(String(line ?? ''));
  return Boolean(m && m[1][0] === fence.char && m[1].length >= fence.len);
}

function stripHtmlCommentsPreservingCode(markdown) {
  const src = String(markdown ?? '');
  if (!src.includes('<!--')) return src;
  const n = src.length;
  let out = '';
  let i = 0;
  while (i < n) {
    if (i === 0 || src[i - 1] === '\n') {
      const lineEnd = src.indexOf('\n', i);
      const lineEndIdx = lineEnd === -1 ? n : lineEnd;
      const fenceOpen = parseFenceOpen(src.slice(i, lineEndIdx));
      if (fenceOpen) {
        const blockStart = i;
        let nextLineStart = lineEnd === -1 ? n : lineEnd + 1;
        let closed = false;
        while (nextLineStart < n) {
          const nextEnd = src.indexOf('\n', nextLineStart);
          const nextEndIdx = nextEnd === -1 ? n : nextEnd;
          if (isFenceCloseLine(src.slice(nextLineStart, nextEndIdx), fenceOpen)) {
            out += src.slice(blockStart, nextEndIdx);
            i = nextEndIdx;
            closed = true;
            break;
          }
          if (nextEnd === -1) break;
          nextLineStart = nextEnd + 1;
        }
        if (!closed) {
          out += src.slice(blockStart, n);
          i = n;
        }
        continue;
      }
    }
    if (src[i] === '`') {
      let run = 1;
      while (src[i + run] === '`') run += 1;
      const marker = '`'.repeat(run);
      const closeIdx = src.indexOf(marker, i + run);
      if (closeIdx !== -1) {
        out += src.slice(i, closeIdx + run);
        i = closeIdx + run;
        continue;
      }
      out += src.slice(i, i + run);
      i += run;
      continue;
    }
    if (src.startsWith('<!--', i)) {
      const closeIdx = src.indexOf('-->', i + 4);
      if (closeIdx !== -1) {
        out += src.slice(i, closeIdx + 3).replace(/[^\n]/g, ' ');
        i = closeIdx + 3;
        continue;
      }
    }
    out += src[i];
    i += 1;
  }
  return out;
}

export function renderInlineMarkdown(text) {
  const codeSpans = [];
  let raw = stripHtmlCommentsPreservingCode(String(text ?? ''));
  raw = neutralizeDisallowedMarkdownLinks(raw).replace(/`([^`]+)`/g, (_m, inner) => {
    const idx = codeSpans.push(`<code class="st-inline-code">${escapeHtml(inner)}</code>`) - 1;
    return `\u0000CODE_${idx}\u0000`;
  });
  raw = replaceInlineBlockedImages(raw);
  let out = escapeHtml(raw);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, href) => {
    const expMatch = /(?:^|\/)(\d{2})\.md(?:#.*)?$/.exec(href.trim());
    if (expMatch) {
      const lcId = `lifecycle:LC-${expMatch[1]}`;
      return `<button type="button" class="st-inline-jump" data-jump-target="${escapeHtml(lcId)}">${label}</button>`;
    }
    if (/^US-\d{3}/i.test(label)) {
      const usCode = (label.match(/US-\d{3}/i) || [])[0].toUpperCase();
      return `<button type="button" class="st-inline-jump" data-jump-target="lifecycle_story:${escapeHtml(usCode)}">${label}</button>`;
    }
    return `<span class="st-inline-ref">${label}</span>`;
  });
  return out.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx) => codeSpans[Number(idx)] || '');
}

export { renderMermaidOffline };

export function renderMarkdownToHtml(markdown, { idPrefix = 'sec', stripNavLine = false, heroMeta = null } = {}) {
  const { body: bodyRaw } = stripYamlFrontmatter(markdown);
  const bodyWithoutComments = stripHtmlCommentsPreservingCode(bodyRaw);
  const bodyWithoutFm = neutralizeDisallowedMarkdownLinks(bodyWithoutComments);
  const lines = bodyWithoutFm.split('\n');
  const headings = [];
  const blocks = [];
  const storyCardPlainTexts = [];
  let leadingBlockquotePlain = '';
  let i = 0;
  let seq = 0;
  let title = '';

  const normalizeLeadCompareText = txt => cleanInlinePlain(txt)
    .replace(/…$/, '')
    .replace(/[\s，。；：、！？,.!?;:（）()【】\[\]「」『』"'“”‘’\-—…]+/g, '')
    .toLowerCase();
  const isDuplicateLeadSummary = (aText, bText) => {
    const a = normalizeLeadCompareText(aText);
    const b = normalizeLeadCompareText(bText);
    if (!a || !b) return false;
    if (a === b) return true;
    const minLen = Math.min(a.length, b.length);
    if (minLen < 8) return false;
    if (a.startsWith(b) || b.startsWith(a)) return true;
    const prefixLen = Math.min(24, minLen);
    return minLen >= 16 && a.slice(0, prefixLen) === b.slice(0, prefixLen);
  };

  const CALLOUT_LABELS = {
    NOTE: ['note', '备注说明'],
    TIP: ['tip', '实用建议'],
    IMPORTANT: ['important', '核心要求'],
    WARNING: ['warning', '边界预警'],
    CAUTION: ['caution', '风险红线'],
  };

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (trimmed.startsWith('# ')) {
      if (!title) title = trimmed.slice(2).trim();
      i++;
      continue;
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push('<hr class="st-prose-hr" />');
      i++;
      continue;
    }
    if (stripNavLine && (/^\[阅读目录\]/.test(trimmed) || /^故事编号\s+LC-\d+$/i.test(trimmed))) {
      i++;
      continue;
    }
    const fence = parseFenceOpen(trimmed);
    if (fence) {
      const lang = fence.info.trim().split(/\s+/)[0].toLowerCase();
      const codeLines = [];
      i++;
      while (i < lines.length && !isFenceCloseLine(lines[i], fence)) { codeLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      blocks.push(lang === 'mermaid'
        ? renderMermaidOffline(codeLines)
        : `<pre class="st-code-block"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${codeLines.map(escapeHtml).join('\n')}</code></pre>`);
      continue;
    }
    if (/^<details(?:\s+open)?>$/i.test(trimmed)) {
      const inner = [];
      let sumText = '展开详细内容';
      i++;
      if (i < lines.length) {
        const sm = /^<summary>([\s\S]*?)<\/summary>$/i.exec(lines[i].trim());
        if (sm) { sumText = sm[1].trim(); i++; }
      }
      while (i < lines.length && !/^<\/details>$/i.test(lines[i].trim())) {
        inner.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const sub = renderMarkdownToHtml(inner.join('\n'), { idPrefix: `${idPrefix}-d${++seq}` });
      blocks.push(`<details class="st-details-box"><summary>${escapeHtml(sumText)}</summary><div class="st-details-body">${sub.html}</div></details>`);
      continue;
    }
    const hMatch = /^(#{2,6})\s+(.+?)(?:\s*\{#([A-Za-z0-9_-]+)\})?$/.exec(trimmed);
    if (hMatch) {
      seq++;
      const level = hMatch[1].length;
      const rawTitle = hMatch[2].trim();
      const plain = rawTitle.replace(/[*`]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
      const id = hMatch[3] || `${idPrefix}-${seq}`;
      headings.push({ id, level, title: plain });
      const hCls = level === 2 ? 'st-prose-heading st-prose-h2' : 'st-prose-heading st-prose-h3';
      blocks.push(`<h${level} id="${escapeHtml(id)}" class="${hCls}">${renderInlineMarkdown(rawTitle)}<button type="button" class="st-heading-anchor" data-anchor-id="${escapeHtml(id)}">批注本节</button></h${level}>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|\s*[-:]+/.test(lines[i + 1].trim())) {
      const cellsOf = row => splitMarkdownTableCells(row);
      const headers = cellsOf(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(cellsOf(lines[i])); i++; }
      blocks.push(`<div class="st-table-wrap"><table class="st-prose-table"><thead><tr>${headers.map(c => `<th>${renderInlineMarkdown(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${renderInlineMarkdown(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (trimmed.startsWith('>')) {
      const q = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) { q.push(lines[i].trim().replace(/^>\s?/, '')); i++; }
      const firstLine = q[0] || '';
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(firstLine);
      const quoteRaw = alertMatch ? [alertMatch[2], ...q.slice(1)].filter(Boolean).join(' ') : q.join(' ');
      const hasMoreAfterQuote = lines.slice(i).some(l => {
        const lt = l.trim();
        return lt && !lt.startsWith('# ');
      });
      if (
        blocks.length === 0
        && heroMeta?.summary
        && hasMoreAfterQuote
        && isDuplicateLeadSummary(quoteRaw, heroMeta.summary)
      ) {
        continue;
      }
      if (blocks.length === 0) {
        leadingBlockquotePlain = cleanInlinePlain(quoteRaw);
      }
      if (alertMatch) {
        const [kindCls, badgeLabel] = CALLOUT_LABELS[alertMatch[1].toUpperCase()] || ['note', '提示'];
        const rest = [alertMatch[2], ...q.slice(1)].filter(Boolean).join(' ');
        blocks.push(`<div class="st-callout st-callout-${kindCls}"><div class="st-callout-title">${badgeLabel}</div><div class="st-callout-body"><p>${renderInlineMarkdown(rest || '说明')}</p></div></div>`);
      } else {
        blocks.push(`<blockquote class="st-callout st-callout-quote"><p>${renderInlineMarkdown(q.join(' '))}</p></blockquote>`);
      }
      continue;
    }
    const getIndentWidth = ln => (String(ln ?? '').match(/^(\s*)/)?.[1] || '').replace(/\t/g, '  ').length;
    const isListContinuationStop = ln => {
      const lt = ln.trim();
      return !lt
        || /^#{1,6}\s/.test(lt)
        || /^(?:`{3,}|~{3,})/.test(lt)
        || /^(?:-{3,}|\*{3,}|_{3,})$/.test(lt)
        || /^>/.test(lt)
        || /^\|/.test(lt)
        || /^<\/?(?:details|summary)\b/i.test(lt)
        || /^[-*+]\s+/.test(lt)
        || /^\d+\.\s+/.test(lt);
    };
    const joinSoftLines = parts => {
      let acc = '';
      for (const seg of parts) {
        const s = seg.trim();
        if (!s) continue;
        if (!acc) { acc = s; continue; }
        const cjkEnd = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]$/.test(acc);
        const cjkStart = /^[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(s);
        acc += (cjkEnd && cjkStart) ? s : ` ${s}`;
      }
      return acc;
    };
    const formatUlLi = lineBody => {
      const kvMatch = /^\*\*([^*：:]{1,28})\*\*\s*[：:]\s*(.+)$/.exec(lineBody);
      if (kvMatch) {
        return `<li class="st-kv-item"><span class="st-kv-key">${escapeHtml(kvMatch[1].trim())}</span><span class="st-kv-val">${renderInlineMarkdown(kvMatch[2].trim())}</span></li>`;
      }
      return `<li>${renderInlineMarkdown(lineBody)}</li>`;
    };
    const collectUlItems = (minIndent = -1) => {
      const ulItems = [];
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        const curIndent = getIndentWidth(lines[i]);
        if (!/^[-*+]\s+/.test(curTrim) || (minIndent >= 0 && curIndent <= minIndent)) break;
        const parts = [curTrim.replace(/^[-*+]\s+/, '')];
        i++;
        while (i < lines.length && !isListContinuationStop(lines[i])) {
          parts.push(lines[i].trim());
          i++;
        }
        ulItems.push(formatUlLi(joinSoftLines(parts)));
        if (minIndent >= 0 && i < lines.length && !lines[i].trim()) {
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && /^[-*+]\s+/.test(lines[j].trim()) && getIndentWidth(lines[j]) > minIndent) {
            i = j;
          }
        }
      }
      return ulItems;
    };
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = collectUlItems(-1);
      blocks.push(`<ul class="st-prose-list">${items.join('')}</ul>`);
      continue;
    }
    const collectOlHtml = () => {
      const olIndent = getIndentWidth(lines[i]);
      const firstNumMatch = /^(\d+)\.\s+/.exec(lines[i].trim());
      const firstNum = firstNumMatch ? Number(firstNumMatch[1]) : 1;
      const items = [];
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        const curIndent = getIndentWidth(lines[i]);
        if (!/^\d+\.\s+/.test(curTrim) || curIndent !== olIndent) break;
        const parts = [curTrim.replace(/^\d+\.\s+/, '')];
        const nestedHtml = [];
        i++;
        while (i < lines.length) {
          if (!isListContinuationStop(lines[i])) {
            parts.push(lines[i].trim());
            i++;
            continue;
          }
          const subTrim = lines[i].trim();
          const subIndent = getIndentWidth(lines[i]);
          if (/^[-*+]\s+/.test(subTrim) && subIndent > olIndent) {
            const nestedUl = collectUlItems(olIndent);
            if (nestedUl.length > 0) nestedHtml.push(`<ul class="st-prose-list">${nestedUl.join('')}</ul>`);
            continue;
          }
          if (/^\d+\.\s+/.test(subTrim) && subIndent > olIndent) {
            nestedHtml.push(collectOlHtml());
            continue;
          }
          if (!subTrim) {
            let j = i;
            while (j < lines.length && !lines[j].trim()) j++;
            if (j < lines.length && getIndentWidth(lines[j]) > olIndent && (/^[-*+]\s+/.test(lines[j].trim()) || /^\d+\.\s+/.test(lines[j].trim()))) {
              i = j;
              continue;
            }
          }
          break;
        }
        items.push(`<li>${renderInlineMarkdown(joinSoftLines(parts))}${nestedHtml.join('')}</li>`);
        if (i < lines.length && !lines[i].trim()) {
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && /^\d+\.\s+/.test(lines[j].trim()) && getIndentWidth(lines[j]) === olIndent) {
            i = j;
          }
        }
      }
      const startAttr = firstNum > 1 ? ` start="${firstNum}"` : '';
      return `<ol class="st-prose-list"${startAttr}>${items.join('')}</ol>`;
    };
    if (/^\d+\.\s+/.test(trimmed)) {
      blocks.push(collectOlHtml());
      continue;
    }
    const p = [];
    while (i < lines.length && lines[i].trim() && !/^(?:#|`{3,}|~{3,}|>|\||[-*+]\s+|\d+\.\s+)/.test(lines[i].trim())) {
      p.push(lines[i].trim());
      i++;
    }
    if (p.length === 0 && i < lines.length) {
      p.push(lines[i].trim());
      i++;
    }
    const paraText = p.join(' ');
    const hasExplicitFmSummary = Boolean(
      heroMeta?.frontmatter && typeof heroMeta.frontmatter === 'object'
      && (heroMeta.frontmatter.summary || heroMeta.frontmatter.description || heroMeta.frontmatter.purpose),
    );
    const hasMoreLinesAfter = lines.slice(i).some(l => {
      const lt = l.trim();
      return lt && !lt.startsWith('# ');
    });
    const isHeroDuplicateLead = Boolean(
      heroMeta?.summary
      && !hasExplicitFmSummary
      && blocks.length === 0
      && hasMoreLinesAfter
      && cleanInlinePlain(paraText) === cleanInlinePlain(heroMeta.summary),
    );
    if (isHeroDuplicateLead) continue;
    if (/^(?:\*\*)?(?:作为|作为一名)[^。]{2,}(?:我希望|我想|需要)[^。]+/.test(paraText)) {
      storyCardPlainTexts.push(cleanInlinePlain(paraText));
      blocks.push(`<div class="st-story-card"><span class="st-story-pill">用户故事诉求</span><p>${renderInlineMarkdown(paraText)}</p></div>`);
    } else if (/^(?:\*\*)?(?:前提条件|触发动作|预期结果|验收标准|场景[一二三四五六七八九十0-9]+)[：:\s\*]/.test(paraText)) {
      blocks.push(`<div class="st-scenario-step"><p>${renderInlineMarkdown(paraText)}</p></div>`);
    } else {
      blocks.push(`<p>${renderInlineMarkdown(paraText)}</p>`);
    }
  }
  const hasExplicitFmSummaryFinal = Boolean(
    heroMeta?.frontmatter && typeof heroMeta.frontmatter === 'object'
    && (heroMeta.frontmatter.summary || heroMeta.frontmatter.description || heroMeta.frontmatter.purpose),
  );
  let displayHeroSummary = heroMeta?.summary || '';
  const stripHtmlTags = html => String(html || '').replace(/<[^>]+>/g, ' ');
  const firstBodyBlocksPlain = cleanInlinePlain(stripHtmlTags(blocks.slice(0, 4).join(' ')));
  if (displayHeroSummary && leadingBlockquotePlain && isDuplicateLeadSummary(leadingBlockquotePlain, displayHeroSummary)) {
    displayHeroSummary = '';
  } else if (displayHeroSummary && !hasExplicitFmSummaryFinal && blocks.length > 1) {
    const cleanHeroSum = cleanInlinePlain(displayHeroSummary).replace(/…$/, '').replace(/[，、；：,\s]+$/, '');
    const normHero = normalizeLeadCompareText(cleanHeroSum);
    const normBody = normalizeLeadCompareText(firstBodyBlocksPlain);
    const exactOrLeadingDup = Boolean(
      normHero.length >= 6
      && normBody.length >= 6
      && (normBody === normHero || normBody.startsWith(normHero) || normHero.startsWith(normBody) || isDuplicateLeadSummary(firstBodyBlocksPlain, cleanHeroSum)),
    );
    const duplicatesStoryCard = cleanHeroSum.length >= 20 && (
      storyCardPlainTexts.some(st => st === cleanHeroSum || st.startsWith(cleanHeroSum) || cleanHeroSum.startsWith(st))
      || (firstBodyBlocksPlain.length >= 20 && (firstBodyBlocksPlain.includes(cleanHeroSum.slice(0, Math.min(36, cleanHeroSum.length))) || cleanHeroSum.includes(firstBodyBlocksPlain.slice(0, Math.min(36, firstBodyBlocksPlain.length)))))
    );
    if (exactOrLeadingDup || duplicatesStoryCard) {
      displayHeroSummary = '';
    }
  }
  const heroHtml = heroMeta
    ? renderDocHeroHtml({
      title: heroMeta.title || title,
      summary: displayHeroSummary,
      code: heroMeta.code,
      typeLabel: heroMeta.typeLabel,
      path: heroMeta.path,
      status: heroMeta.status,
      frontmatter: heroMeta.frontmatter,
      resolvedRelations: heroMeta.resolvedRelations,
    })
    : '';
  return { title, headings, html: heroHtml + blocks.join('\n') };
}
