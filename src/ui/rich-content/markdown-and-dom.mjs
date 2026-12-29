// @requirement REQ-STUDIO-015
// @feature STU018
// @scenario S-023
// Markdown 安全渲染器与安全 DOM 树挂载入口（全程禁绝原生 HTML 字符串注入）。

import {
  ALLOWED_ATTR_SET,
  ALLOWED_TAG_SET,
  DOMPURIFY_ALLOWED_ATTR,
  DOMPURIFY_ALLOWED_TAGS,
  DOMPURIFY_FORBID_ATTR,
  DOMPURIFY_FORBID_TAGS,
  FORBID_ATTR_SET,
  FORBID_TAG_SET,
  VOID_HTML_TAGS,
  decodeBasicEntities,
  escapeHtmlAttr,
  escapeHtmlText,
  getActiveDomPurify,
  getCachedMarkdownItCtor,
  isAllowedSafeLink,
  isExternalHref,
  parseAttributes,
  neutralizeDisallowedMarkdownLinks,
  replaceBlockedExternalImagesInHtml,
  replaceBlockedExternalImagesInMarkdown,
  sanitizeHtml,
} from './sanitize.mjs';
import { segmentStreamingMarkdown } from './streaming-segmenter.mjs';
import { splitMarkdownTableCells } from '../../markdown-table-utils.mjs';

/**
 * 仅剥离围栏代码块之外的独立整行闭合 HTML 注释，保留行内代码、围栏代码块与未闭合注释原文。
 * 逐行扫描，严禁跨行匹配或吞并正文；安全净化仍由 html:false 与 sanitizeHtml() 兜底。
 * @param {string} markdownText
 * @returns {string}
 */
export function stripStandaloneHtmlComments(markdownText) {
  const text = String(markdownText ?? '');
  if (!text.includes('<!--')) return text;
  const lines = text.split('\n');
  const out = [];
  let fence = null;
  for (const rawLine of lines) {
    const bare = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(bare);
    if (fence) {
      out.push(rawLine);
      if (
        fenceMatch
        && fenceMatch[1][0] === fence.char
        && fenceMatch[1].length >= fence.len
        && /^\s*$/.test(fenceMatch[2])
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
      out.push(rawLine);
      continue;
    }
    if (/^\s*<!--[^\r\n]*?-->\s*$/.test(rawLine)) continue;
    out.push(rawLine);
  }
  return out.join('\n');
}

/**
 * 内置同步最小 Markdown 兜底渲染器（在 markdown-it 异步模块尚未就绪时使用，绝不启用原生 HTML）。
 */
function renderInlineSafeFallback(text) {
  const parts = [];
  const src = neutralizeDisallowedMarkdownLinks(String(text ?? ''));
  let pos = 0;
  const tokenRe = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~/g;
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    if (m.index > pos) parts.push(escapeHtmlText(src.slice(pos, m.index)));
    if (m[1] !== undefined) {
      parts.push(`<code class="st-inline-code">${escapeHtmlText(m[1])}</code>`);
    } else if (m[2] !== undefined) {
      const href = String(m[3] || '').trim();
      if (isAllowedSafeLink(href)) {
        const extAttrs = isExternalHref(href) ? ' target="_blank" rel="noopener noreferrer"' : '';
        parts.push(`<a href="${escapeHtmlAttr(href)}"${extAttrs}>${escapeHtmlText(m[2])}</a>`);
      } else {
        parts.push(escapeHtmlText(m[2]));
      }
    } else if (m[4] !== undefined) {
      parts.push(`<strong>${escapeHtmlText(m[4])}</strong>`);
    } else if (m[5] !== undefined) {
      parts.push(`<em>${escapeHtmlText(m[5])}</em>`);
    } else if (m[6] !== undefined) {
      parts.push(`<del>${escapeHtmlText(m[6])}</del>`);
    }
    pos = m.index + m[0].length;
  }
  if (pos < src.length) parts.push(escapeHtmlText(src.slice(pos)));
  return parts.join('');
}

function renderMarkdownSyncFallback(markdownText) {
  const { blocks } = segmentStreamingMarkdown(String(markdownText ?? ''), true);
  const out = [];
  for (const blk of blocks) {
    if (blk.kind === 'fenced_code') {
      const langCls = blk.lang ? `language-${escapeHtmlAttr(blk.lang)}` : '';
      const dataLang = blk.lang ? ` data-lang="${escapeHtmlAttr(blk.lang)}"` : '';
      out.push(`<pre class="st-code-block"${dataLang}><code class="${langCls}">${escapeHtmlText(blk.body ?? '')}</code></pre>`);
    } else if (blk.kind === 'heading') {
      const m = /^(#{1,6})\s+(.+)$/.exec(blk.raw.trim());
      const lvl = m ? m[1].length : 3;
      const body = m ? m[2] : blk.raw;
      out.push(`<h${lvl}>${renderInlineSafeFallback(body)}</h${lvl}>`);
    } else if (blk.kind === 'blockquote') {
      const lines = blk.raw.split('\n').map(l => renderInlineSafeFallback(l.replace(/^\s*>\s?/, ''))).join('<br>');
      out.push(`<blockquote><p>${lines}</p></blockquote>`);
    } else if (blk.kind === 'list') {
      const lines = blk.raw.split('\n').filter(Boolean);
      const isOrdered = /^\s*\d+[.)]\s+/.test(lines[0] || '');
      const tag = isOrdered ? 'ol' : 'ul';
      const items = lines.map(l => `<li>${renderInlineSafeFallback(l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''))}</li>`).join('');
      out.push(`<${tag}>${items}</${tag}>`);
    } else if (blk.kind === 'table') {
      const rows = blk.raw.split('\n').filter(l => l.trim());
      if (rows.length >= 2) {
        const parseCells = row => splitMarkdownTableCells(row);
        const hdr = parseCells(rows[0]).map(c => `<th>${renderInlineSafeFallback(c)}</th>`).join('');
        const bodyRows = rows.slice(2).map(r => `<tr>${parseCells(r).map(c => `<td>${renderInlineSafeFallback(c)}</td>`).join('')}</tr>`).join('');
        out.push(`<table><thead><tr>${hdr}</tr></thead><tbody>${bodyRows}</tbody></table>`);
      } else {
        out.push(`<p>${renderInlineSafeFallback(blk.raw)}</p>`);
      }
    } else if (blk.kind === 'hr') {
      out.push('<hr>');
    } else {
      const lines = blk.raw.split('\n').map(l => renderInlineSafeFallback(l)).join('<br>');
      out.push(`<p>${lines}</p>`);
    }
  }
  return out.join('\n');
}

/**
 * 构建安全基线配置的 markdown-it 实例（html: false + validateLink 协议白名单）。
 * @param {object} [options]
 * @returns {{ render: (md: string) => string, engine: string }}
 */
export function createMarkdownRenderer(options = {}) {
  const MarkdownItCtor = options.MarkdownIt || getCachedMarkdownItCtor();
  const prepare = text => neutralizeDisallowedMarkdownLinks(
    replaceBlockedExternalImagesInMarkdown(
      stripStandaloneHtmlComments(String(text ?? '')),
    ),
  );
  if (typeof MarkdownItCtor === 'function') {
    const md = new MarkdownItCtor({
      html: false,
      xhtmlOut: false,
      breaks: true,
      linkify: true,
      typographer: false,
    });
    md.validateLink = url => isAllowedSafeLink(url);
    return {
      engine: 'markdown-it',
      render(text) {
        return md.render(prepare(text));
      },
    };
  }
  return {
    engine: 'safe-fallback',
    render(text) {
      return renderMarkdownSyncFallback(prepare(text));
    },
  };
}

/**
 * 将 Markdown 源码渲染并通过白名单净化为安全 HTML 字符串。
 * @param {string} markdownText
 * @param {object} [options]
 * @returns {string}
 */
export function renderMarkdownToSanitizedHtml(markdownText, options = {}) {
  const renderer = options.renderer || createMarkdownRenderer(options);
  const preprocessedMarkdown = neutralizeDisallowedMarkdownLinks(
    replaceBlockedExternalImagesInMarkdown(String(markdownText ?? '')),
  );
  const rawHtml = renderer.render(preprocessedMarkdown);
  return sanitizeHtml(rawHtml, options);
}

/**
 * 将已净化的安全 HTML 转换为 DOM 节点树挂载到目标容器（不依赖业务侧调用原生 HTML 赋值）。
 * 在浏览器运行态优先使用 DOMPurify RETURN_DOM_FRAGMENT 或 DOMParser；在 Node 测试桩 DOM 下使用递归轻量 HTML token 建树。
 * @param {string} htmlText
 * @param {Document} doc
 * @returns {Array<Node|object>}
 */
function htmlStringToDomNodes(htmlText, doc) {
  const safeHtml = String(htmlText ?? '');
  if (!safeHtml) return [];

  if (typeof DOMParser !== 'undefined' && typeof doc?.importNode === 'function') {
    try {
      const parser = new DOMParser();
      const parsed = parser.parseFromString(`<body>${safeHtml}</body>`, 'text/html');
      const nodes = [];
      for (const child of Array.from(parsed.body?.childNodes || [])) {
        nodes.push(doc.importNode(child, true));
      }
      return nodes;
    } catch {}
  }

  return rebuildDomFromHtmlTree(safeHtml, doc);
}

function rebuildDomFromHtmlTree(safeHtml, doc) {
  const rootChildren = [];
  const appendChildToFrame = (frame, childNode) => {
    if (frame.el) frame.el.append(childNode);
    else frame.list.push(childNode);
  };
  const stack = [{ el: null, list: rootChildren }];
  const tokRe = /<(\/?)([a-zA-Z0-9:-]+)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = tokRe.exec(safeHtml)) !== null) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined) {
      const txt = decodeBasicEntities(m[4]);
      if (txt) {
        const tn = typeof doc.createTextNode === 'function' ? doc.createTextNode(txt) : doc.createElement('span');
        if (tn.tagName !== '#text') tn.textContent = txt;
        appendChildToFrame(top, tn);
      }
      continue;
    }
    const isClose = m[1] === '/';
    const tag = String(m[2] || '').toLowerCase();
    if (!ALLOWED_TAG_SET.has(tag) || FORBID_TAG_SET.has(tag)) continue;
    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const elem = doc.createElement(tag);
    for (const [k, v] of parseAttributes(m[3] || '')) {
      if (k.startsWith('on') || FORBID_ATTR_SET.has(k)) continue;
      if (k.startsWith('data-') && !ALLOWED_ATTR_SET.has(k)) continue;
      if (!ALLOWED_ATTR_SET.has(k)) continue;
      if (k === 'href' && !isAllowedSafeLink(v)) continue;
      if (k === 'class') elem.className = v;
      elem.setAttribute?.(k, v);
      if (k === 'href' && tag === 'a') elem.href = v;
      if (k === 'target' && tag === 'a') elem.target = v;
      if (k === 'rel' && tag === 'a') elem.rel = v;
    }
    appendChildToFrame(top, elem);
    if (!VOID_HTML_TAGS.has(tag)) {
      stack.push({ tag, el: elem });
    }
  }
  return rootChildren;
}

/**
 * 唯一受审计富文本安全挂载函数（优先使用 DOMPurify RETURN_DOM_FRAGMENT: true，降级则用严格白名单 DOM 建树）。
 * @param {HTMLElement|object} container
 * @param {string} dirtyHtml
 * @param {object} [options]
 * @returns {HTMLElement|object}
 */
export function mountSanitizedHtml(container, dirtyHtml, options = {}) {
  if (!container) return container;
  const doc = options.doc || container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const input = String(dirtyHtml ?? '');
  if (!input) {
    container.replaceChildren();
    return container;
  }

  const preprocessedInput = replaceBlockedExternalImagesInHtml(input);
  const purify = options.domPurify || getActiveDomPurify(options.window);
  if (purify && typeof purify.sanitize === 'function' && options.preferFragment !== false && typeof doc?.importNode === 'function') {
    try {
      const frag = purify.sanitize(preprocessedInput, {
        ALLOWED_TAGS: [...DOMPURIFY_ALLOWED_TAGS],
        ALLOWED_ATTR: [...DOMPURIFY_ALLOWED_ATTR],
        FORBID_TAGS: [...DOMPURIFY_FORBID_TAGS],
        FORBID_ATTR: [...DOMPURIFY_FORBID_ATTR],
        ALLOW_DATA_ATTR: false,
        RETURN_DOM_FRAGMENT: true,
      });
      if (frag) {
        container.replaceChildren(frag);
        return container;
      }
    } catch {}
  }

  const cleanHtml = sanitizeHtml(preprocessedInput, options);
  const nodes = doc ? htmlStringToDomNodes(cleanHtml, doc) : [];
  container.replaceChildren(...nodes);
  return container;
}

/**
 * 将 Markdown 文本渲染、净化后安全挂载到容器。
 * @param {HTMLElement|object} container
 * @param {string} markdownText
 * @param {object} [options]
 */
export function mountSanitizedMarkdown(container, markdownText, options = {}) {
  const safeHtml = renderMarkdownToSanitizedHtml(markdownText, options);
  return mountSanitizedHtml(container, safeHtml, options);
}
