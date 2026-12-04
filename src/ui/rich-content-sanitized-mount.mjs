// @requirement REQ-STUDIO-015
// @feature STU018
// @scenario S-023

export const FENCE_ENHANCE_DEBOUNCE_MS = 100;

export const ALLOWED_URL_PROTOCOLS = Object.freeze(['http:', 'https:', 'mailto:']);

export const DOMPURIFY_ALLOWED_TAGS = Object.freeze([
  'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a', 'strong', 'em', 'del', 'hr', 'span', 'div',
  'details', 'summary', 'sup', 'sub',
]);

export const DOMPURIFY_ALLOWED_ATTR = Object.freeze([
  'href', 'title', 'class', 'target', 'rel',
  'colspan', 'rowspan', 'data-block-id', 'data-block-kind', 'data-lang',
]);

export const DOMPURIFY_FORBID_TAGS = Object.freeze([
  'script', 'style', 'iframe', 'object', 'embed',
  'form', 'input', 'button', 'textarea', 'select',
  'svg', 'math', 'meta', 'link', 'base',
]);

export const DOMPURIFY_FORBID_ATTR = Object.freeze([
  'style', 'srcdoc', 'formaction',
]);

const ALLOWED_TAG_SET = new Set(DOMPURIFY_ALLOWED_TAGS);
const ALLOWED_ATTR_SET = new Set(DOMPURIFY_ALLOWED_ATTR);
const FORBID_TAG_SET = new Set(DOMPURIFY_FORBID_TAGS);
const FORBID_ATTR_SET = new Set(DOMPURIFY_FORBID_ATTR);
const VOID_HTML_TAGS = new Set(['br', 'hr']);

let cachedMarkdownItCtor = null;
let cachedDomPurifyFactory = null;
let preloadPromise = null;

/**
 * 32 位 FNV-1a 哈希，用于为已闭合 Markdown 块生成稳定缓存键。
 * @param {string} input
 * @returns {string}
 */
export function fnv1aHex(input) {
  const str = String(input ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 严格校验链接协议，仅放行 http:、https:、mailto: 与页面锚点 #，彻底拦截伪协议与控制字符混淆。
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isAllowedSafeLink(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  // 剔除 ASCII 控制字符及空白绕过（如 java\tscript:、\u0000 等）
  // eslint-disable-next-line no-control-regex
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F\s]+/g, '').trim();
  if (!cleaned) return false;
  if (cleaned.startsWith('#')) return true;
  if (cleaned.startsWith('//')) return false;
  let decoded = cleaned;
  try {
    decoded = decodeURIComponent(cleaned);
  } catch {
    decoded = cleaned;
  }
  // eslint-disable-next-line no-control-regex
  const normalized = decoded.replace(/[\u0000-\u001F\u007F\s]+/g, '');
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(normalized);
  if (!schemeMatch) return false;
  const proto = `${schemeMatch[1].toLowerCase()}:`;
  return ALLOWED_URL_PROTOCOLS.includes(proto);
}

function escapeHtmlText(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeHtmlAttr(val) {
  return escapeHtmlText(val)
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function decodeBasicEntities(val) {
  return String(val ?? '')
    .replace(/&#(\d+);?/g, (_, n) => String.fromCodePoint(Number(n) || 0))
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, h) => String.fromCodePoint(parseInt(h, 16) || 0))
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function isExternalHref(href) {
  const clean = String(href || '').trim().toLowerCase();
  return clean.startsWith('http://') || clean.startsWith('https://');
}

/**
 * 预加载浏览器（/assets/vendor/*）或 Node（markdown-it / dompurify）依赖。
 * @returns {Promise<{ MarkdownIt: Function|null, createDOMPurify: Function|null }>}
 */
export async function preloadRichTextEngine() {
  if (cachedMarkdownItCtor && cachedDomPurifyFactory) {
    return { MarkdownIt: cachedMarkdownItCtor, createDOMPurify: cachedDomPurifyFactory };
  }
  if (!preloadPromise) {
    preloadPromise = (async () => {
      const isHttpBrowser = typeof window !== 'undefined'
        && typeof location !== 'undefined'
        && /^https?:$/i.test(String(location.protocol || ''));
      if (!cachedMarkdownItCtor) {
        const candidates = isHttpBrowser
          ? ['/assets/vendor/markdown-it.esm.min.mjs', 'markdown-it']
          : ['markdown-it'];
        for (const spec of candidates) {
          try {
            const mod = await import(spec);
            const ctor = mod?.default || mod?.MarkdownIt || mod;
            if (typeof ctor === 'function') {
              cachedMarkdownItCtor = ctor;
              break;
            }
          } catch {}
        }
      }
      if (!cachedDomPurifyFactory) {
        const candidates = isHttpBrowser
          ? ['/assets/vendor/purify.es.mjs', 'dompurify']
          : ['dompurify'];
        for (const spec of candidates) {
          try {
            const mod = await import(spec);
            const factory = mod?.default || mod?.DOMPurify || mod;
            if (typeof factory === 'function' || (factory && typeof factory.sanitize === 'function')) {
              cachedDomPurifyFactory = factory;
              break;
            }
          } catch {}
        }
      }
      return { MarkdownIt: cachedMarkdownItCtor, createDOMPurify: cachedDomPurifyFactory };
    })();
  }
  return preloadPromise;
}

function parseAttributes(attrSource) {
  const attrs = [];
  const attrRe = /([^\s=/>"'<]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRe.exec(attrSource)) !== null) {
    const name = String(m[1] || '').toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
    attrs.push([name, decodeBasicEntities(rawVal)]);
  }
  return attrs;
}

/**
 * 纯函数白名单 HTML 清洗与 DOMPurify 互为纵深防御；在无真实浏览器 DOM 的 Node 单测桩环境下亦可严格剥离危险标签与事件属性。
 * @param {string} dirtyHtml
 * @returns {string}
 */
export function sanitizeHtmlStrictFallback(dirtyHtml) {
  let html = String(dirtyHtml ?? '');
  if (!html) return '';

  // 1. 剥离注释与 PI
  html = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '');

  // 2. 连同内部 payload 整块移除危险容器标签（避免 script/style/svg/math/iframe 残留可疑代码文本）
  for (const tag of ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'textarea', 'select']) {
    const pairRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    html = html.replace(pairRe, '');
  }

  // 3. 按 token 流严格过滤其余开/闭/自闭合标签及属性
  const out = [];
  const tokenRe = /<(\/?)([a-zA-Z0-9:-]+)([^>]*)>|([^<]+)/g;
  let tok;
  while ((tok = tokenRe.exec(html)) !== null) {
    if (tok[4] !== undefined) {
      out.push(tok[4]);
      continue;
    }
    const isClose = tok[1] === '/';
    const tag = String(tok[2] || '').toLowerCase();
    const attrStr = tok[3] || '';
    if (FORBID_TAG_SET.has(tag) || !ALLOWED_TAG_SET.has(tag)) {
      continue;
    }
    if (isClose) {
      if (!VOID_HTML_TAGS.has(tag)) out.push(`</${tag}>`);
      continue;
    }
    const kept = [];
    let hrefVal = null;
    for (const [k, v] of parseAttributes(attrStr)) {
      if (k.startsWith('on')) continue;
      if (FORBID_ATTR_SET.has(k)) continue;
      if (k.startsWith('data-') && !ALLOWED_ATTR_SET.has(k)) continue;
      if (!ALLOWED_ATTR_SET.has(k)) continue;
      if (k === 'href') {
        if (!isAllowedSafeLink(v)) continue;
        hrefVal = v;
        kept.push(['href', v]);
        continue;
      }
      if (tag === 'a' && (k === 'target' || k === 'rel')) continue;
      kept.push([k, v]);
    }
    if (tag === 'a' && hrefVal && isExternalHref(hrefVal)) {
      kept.push(['target', '_blank']);
      kept.push(['rel', 'noopener noreferrer']);
    }
    const serializedAttrs = kept
      .map(([k, v]) => ` ${k}="${escapeHtmlAttr(v)}"`)
      .join('');
    out.push(`<${tag}${serializedAttrs}>`);
  }
  return out.join('');
}

function getActiveDomPurify(win) {
  const targetWin = win || (typeof window !== 'undefined' ? window : null);
  const factory = cachedDomPurifyFactory;
  if (!factory || !targetWin) return null;
  let instance = null;
  if (typeof factory.sanitize === 'function' && factory.isSupported) {
    instance = factory;
  } else if (typeof factory === 'function') {
    const created = factory(targetWin);
    if (created?.isSupported && typeof created.sanitize === 'function') {
      instance = created;
    }
  }
  if (!instance) return null;
  if (!instance.__studioHooksInstalled) {
    instance.addHook('afterSanitizeAttributes', node => {
      if (node?.tagName === 'A') {
        const href = node.getAttribute?.('href') || '';
        if (!href || !isAllowedSafeLink(href)) {
          node.removeAttribute?.('href');
          node.removeAttribute?.('target');
          node.removeAttribute?.('rel');
        } else if (isExternalHref(href)) {
          node.setAttribute?.('target', '_blank');
          node.setAttribute?.('rel', 'noopener noreferrer');
        }
      }
    });
    instance.__studioHooksInstalled = true;
  }
  return instance;
}

/**
 * 统一 XSS 安全清洗入口，优先调用 dompurify@3.5.0（浏览器运行态或 jsdom），无 DOM 宿主时执行等价白名单状态机清洗。
 * @param {string} dirtyHtml
 * @param {object} [options]
 * @returns {string}
 */
export function sanitizeHtml(dirtyHtml, options = {}) {
  const input = String(dirtyHtml ?? '');
  if (!input) return '';
  if (options.domPurify && typeof options.domPurify.sanitize === 'function') {
    const cleanFromInjected = String(options.domPurify.sanitize(input, {
      ALLOWED_TAGS: [...DOMPURIFY_ALLOWED_TAGS],
      ALLOWED_ATTR: [...DOMPURIFY_ALLOWED_ATTR],
      FORBID_TAGS: [...DOMPURIFY_FORBID_TAGS],
      FORBID_ATTR: [...DOMPURIFY_FORBID_ATTR],
      ALLOW_DATA_ATTR: false,
    }));
    return sanitizeHtmlStrictFallback(cleanFromInjected);
  }
  const purify = getActiveDomPurify(options.window);
  if (purify) {
    const purified = String(purify.sanitize(input, {
      ALLOWED_TAGS: [...DOMPURIFY_ALLOWED_TAGS],
      ALLOWED_ATTR: [...DOMPURIFY_ALLOWED_ATTR],
      FORBID_TAGS: [...DOMPURIFY_FORBID_TAGS],
      FORBID_ATTR: [...DOMPURIFY_FORBID_ATTR],
      ALLOW_DATA_ATTR: false,
    }));
    return sanitizeHtmlStrictFallback(purified);
  }
  return sanitizeHtmlStrictFallback(input);
}

/**
 * 内置同步最小 Markdown 兜底渲染器（在 markdown-it 异步模块尚未就绪时使用，绝不启用原生 HTML）。
 */
function renderInlineSafeFallback(text) {
  const parts = [];
  const src = String(text ?? '');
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
        parts.push(`[${escapeHtmlText(m[2])}](${escapeHtmlText(href)})`);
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
        const parseCells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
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
  const MarkdownItCtor = options.MarkdownIt || cachedMarkdownItCtor;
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
        return md.render(String(text ?? ''));
      },
    };
  }
  return {
    engine: 'safe-fallback',
    render(text) {
      return renderMarkdownSyncFallback(text);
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
  const rawHtml = renderer.render(String(markdownText ?? ''));
  return sanitizeHtml(rawHtml, options);
}

/**
 * 将已净化的安全 HTML 转换为 DOM 节点树挂载到目标容器（不依赖业务侧调用 .innerHTML）。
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

  const purify = options.domPurify || getActiveDomPurify(options.window);
  if (purify && typeof purify.sanitize === 'function' && options.preferFragment !== false && typeof doc?.importNode === 'function') {
    try {
      const frag = purify.sanitize(input, {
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

  const cleanHtml = sanitizeHtml(input, options);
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

/**
 * 在流式重绘或容器更新期间维持精确 scrollTop（误差 <= 2px，不跳回顶部）。
 * @param {HTMLElement|object|null} scrollEl
 * @param {Function} mutateFn
 */
export function renderPreservingScroll(scrollEl, mutateFn) {
  const prevTop = scrollEl && typeof scrollEl.scrollTop === 'number' ? scrollEl.scrollTop : null;
  const prevHeight = scrollEl && typeof scrollEl.scrollHeight === 'number' ? scrollEl.scrollHeight : null;
  const result = mutateFn();
  if (scrollEl && prevTop !== null) {
    const newHeight = typeof scrollEl.scrollHeight === 'number' ? scrollEl.scrollHeight : prevHeight;
    if (prevTop > 0 || newHeight === prevHeight) {
      scrollEl.scrollTop = prevTop;
    }
  }
  return result;
}

/**
 * 流式 Markdown 状态机分块器：
 * 追踪代码围栏（``` / ~~~）开闭与缩进长度、$$ 公式块、GFM 表格连续行、引用块与列表连续行。
 * 当 isFinal === false 时，0..N-2 块标记为 closed: true（已冻结），第 N-1 块保持 tailBlock（closed: false，除非围栏自身已闭合且后随空行）。
 * @param {string} fullText
 * @param {boolean} [isFinal=false]
 * @returns {{ closedBlocks: Array, tailBlock: object|null, blocks: Array }}
 */
export function segmentStreamingMarkdown(fullText, isFinal = false) {
  const normalized = String(fullText ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { closedBlocks: [], tailBlock: null, blocks: [] };
  }

  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. 代码围栏 ``` / ~~~
    const fenceOpen = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceOpen) {
      const marker = fenceOpen[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const lang = fenceOpen[2].trim().split(/\s+/)[0] || '';
      const bodyLines = [];
      let closed = false;
      const start = i;
      i += 1;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          closed = true;
          i += 1;
          break;
        }
        bodyLines.push(lines[i]);
        i += 1;
      }
      const raw = lines.slice(start, i).join('\n');
      blocks.push({
        index: blocks.length,
        kind: 'fenced_code',
        lang,
        body: bodyLines.join('\n'),
        raw,
        closed: isFinal ? true : closed,
      });
      continue;
    }

    // 2. $$ 数学公式块
    if (/^\s*\$\$/.test(line)) {
      const start = i;
      let closed = /^\s*\$\$.+\$\$\s*$/.test(line);
      if (!closed) {
        i += 1;
        while (i < lines.length) {
          if (/\$\$\s*$/.test(lines[i])) {
            closed = true;
            i += 1;
            break;
          }
          i += 1;
        }
      } else {
        i += 1;
      }
      blocks.push({
        index: blocks.length,
        kind: 'math',
        lang: 'math',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal ? true : closed,
      });
      continue;
    }

    // 3. 分割线
    if (/^\s{0,3}([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push({
        index: blocks.length,
        kind: 'hr',
        raw: line,
        closed: true,
      });
      i += 1;
      continue;
    }

    // 4. ATX 标题
    if (/^\s{0,3}#{1,6}\s+/.test(line)) {
      blocks.push({
        index: blocks.length,
        kind: 'heading',
        raw: line,
        closed: isFinal || i < lines.length - 1,
      });
      i += 1;
      continue;
    }

    // 5. GFM 表格（表头 + |---| 分隔行 + 数据行）
    if (
      line.includes('|')
      && i + 1 < lines.length
      && /^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const start = i;
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        i += 1;
      }
      blocks.push({
        index: blocks.length,
        kind: 'table',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal || i < lines.length,
      });
      continue;
    }

    // 6. 引用块
    if (/^\s*>\s?/.test(line)) {
      const start = i;
      while (i < lines.length && lines[i].trim() && (/^\s*>\s?/.test(lines[i]) || lines[i].trim().length > 0)) {
        if (!/^\s*>\s?/.test(lines[i]) && /^\s{0,3}(?:#{1,6}\s|```|~~~|[-*+]\s|\d+[.)]\s)/.test(lines[i])) break;
        i += 1;
      }
      blocks.push({
        index: blocks.length,
        kind: 'blockquote',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal || i < lines.length,
      });
      continue;
    }

    // 7. 列表块
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length && lines[i].trim()) {
        if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]) || /^\s{2,}\S/.test(lines[i])) {
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({
        index: blocks.length,
        kind: 'list',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal || i < lines.length,
      });
      continue;
    }

    // 8. 普通段落
    const start = i;
    while (i < lines.length && lines[i].trim()) {
      if (i > start && /^\s{0,3}(?:#{1,6}\s|```|~~~|\$\$|>\s?|[-*+]\s|\d+[.)]\s)/.test(lines[i])) break;
      i += 1;
    }
    blocks.push({
      index: blocks.length,
      kind: 'paragraph',
      raw: lines.slice(start, i).join('\n'),
      closed: isFinal || i < lines.length,
    });
  }

  if (blocks.length === 0) {
    return { closedBlocks: [], tailBlock: null, blocks: [] };
  }

  if (isFinal) {
    for (const blk of blocks) blk.closed = true;
    return { closedBlocks: blocks, tailBlock: null, blocks };
  }

  const last = blocks[blocks.length - 1];
  // 只有当末尾块自身明确未闭合、或文档未以空行结束时，作为活跃 tailBlock；其前全部块保持冻结
  const endsWithBlankLine = /\n\s*\n\s*$/.test(normalized);
  if (last.kind === 'fenced_code' && !last.closed) {
    for (let k = 0; k < blocks.length - 1; k += 1) blocks[k].closed = true;
    return { closedBlocks: blocks.slice(0, -1), tailBlock: last, blocks };
  }
  if (!endsWithBlankLine && !last.closed) {
    for (let k = 0; k < blocks.length - 1; k += 1) blocks[k].closed = true;
    return { closedBlocks: blocks.slice(0, -1), tailBlock: last, blocks };
  }
  if (!endsWithBlankLine) {
    last.closed = false;
    for (let k = 0; k < blocks.length - 1; k += 1) blocks[k].closed = true;
    return { closedBlocks: blocks.slice(0, -1), tailBlock: last, blocks };
  }
  for (const blk of blocks) blk.closed = true;
  return { closedBlocks: blocks, tailBlock: null, blocks };
}

/**
 * 识别已闭合 Markdown 块所需的按需扩展包（ui-pack）。
 * @param {object} block
 * @returns {{ packId: string, title: string, desc: string, license: string, sizeHint: string } | null}
 */
export function detectBlockPackRequirement(block) {
  if (!block) return null;
  const lang = String(block.lang || '').toLowerCase();
  const raw = String(block.raw || '');
  if (block.kind === 'math' || lang === 'math' || lang === 'diagram' || lang === 'cytoscape' || lang === 'flowchart' || lang === 'graph') {
    return {
      packId: 'studio-pack-diagram-and-math',
      title: '关系图谱与公式增强包',
      desc: '交互拓扑图与 KaTeX 数学公式原生渲染（不含 GPL/EPL 依赖）',
      license: 'MIT',
      sizeHint: '280 KB',
    };
  }
  if (block.kind === 'fenced_code') {
    const lineCount = String(block.body || '').split('\n').length;
    if (lang === 'diff' || lineCount >= 3 || raw.includes('@@ ') || raw.includes('diff --git')) {
      return {
        packId: 'studio-pack-code-and-diff',
        title: '代码高亮与 Diff 对比包',
        desc: 'Shiki 词法着色与并排差异对比视图',
        license: 'MIT / BSD-3',
        sizeHint: '420 KB',
      };
    }
  }
  if (block.kind === 'table') {
    const rows = raw.split('\n').filter(l => l.trim());
    const firstCols = rows[0] ? rows[0].split('|').filter(Boolean).length : 0;
    if (firstCols >= 6 || rows.length >= 12) {
      return {
        packId: 'studio-pack-data-workbench',
        title: '大数据虚拟表格包',
        desc: '列冻结与千万级单元格虚拟滚动表格',
        license: 'MIT',
        sizeHint: '360 KB',
      };
    }
  }
  return null;
}

/**
 * 高频流式分块冻结渲染器：
 * 1. 已闭合块按 `${turnId}:${index}:${fnv1aHex(raw)}` 冻结 DOM 节点引用（后续 chunk 到来保持 `===` 恒定）；
 * 2. 未闭合代码围栏复用 `<pre class="st-code-block is-streaming-fence"><code class="language-..."></code></pre>` 仅更新 `textContent`；
 * 3. 代码围栏/公式块闭合后以 100ms 防抖异步增强，未启用对应扩展包时在块底挂载 36px 柔和就地启用条。
 */
export class StreamingBlockRenderer {
  /**
   * @param {HTMLElement|object} container
   * @param {object} [options]
   */
  constructor(container, options = {}) {
    this.container = container;
    this.doc = options.doc || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    this.turnId = options.turnId || 'turn-0';
    this.debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : FENCE_ENHANCE_DEBOUNCE_MS;
    this.uiPacks = options.uiPacks || {};
    this.onEnablePack = options.onEnablePack || null;
    this.loadPackModule = options.loadPackModule || null;
    this.rendererOptions = options.rendererOptions || {};
    this.scrollContainer = options.scrollContainer || null;

    this.frozenNodeMap = new Map();
    this.blockRecords = new Map();
    this.debounceTimers = new Map();
    this.enhancedKeys = new Set();
    this.tailSlotEl = null;
    this.tailFencePreEl = null;
    this.tailFenceCodeEl = null;
    this.lastClosedKeys = [];
  }

  setUiPacks(packsMap) {
    this.uiPacks = packsMap || {};
  }

  _isPackReady(packId) {
    const p = this.uiPacks?.[packId];
    return Boolean(p && p.installed === true && p.enabled === true);
  }

  _mk(tag, text, cls) {
    const el = this.doc.createElement(tag);
    if (text !== undefined && text !== null) el.textContent = String(text);
    if (cls) el.className = cls;
    return el;
  }

  _buildPackPromptBar(packMeta, isReady) {
    const bar = this._mk('div', null, `inline-pack-bar${isReady ? ' ready' : ''}`);
    bar.style.height = '36px';
    bar.style.minHeight = '36px';
    bar.style.maxHeight = '36px';
    if (isReady) {
      bar.setAttribute('data-testid', `inline-pack-enabled-bar-${packMeta.packId}`);
      bar.append(
        this._mk('span', `已启用 ${packMeta.title} (${packMeta.license})，当前区块已原地增强`, 'inline-pack-desc'),
      );
      return bar;
    }
    bar.setAttribute('data-testid', `inline-pack-enable-bar-${packMeta.packId}`);
    const info = this._mk(
      'span',
      `${packMeta.title} | ${packMeta.license} | ${packMeta.sizeHint}`,
      'inline-pack-desc',
    );
    const btn = this._mk('button', '就地启用', 'pill-btn primary inline-pack-btn');
    btn.type = 'button';
    btn.setAttribute('data-testid', `inline-pack-enable-btn-${packMeta.packId}`);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '启用中…';
      try {
        if (typeof this.onEnablePack === 'function') {
          await this.onEnablePack(packMeta.packId);
        }
        await this.rehydratePack(packMeta.packId);
      } catch {
        btn.disabled = false;
        btn.textContent = '重试启用';
      }
    });
    bar.append(info, btn);
    return bar;
  }

  _scheduleEnhancement(blockKey) {
    if (this.enhancedKeys.has(blockKey)) return;
    const prev = this.debounceTimers.get(blockKey);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(blockKey);
      void this._runEnhanceBlock(blockKey);
    }, this.debounceMs);
    this.debounceTimers.set(blockKey, timer);
  }

  async _runEnhanceBlock(blockKey, packModOverride = null) {
    const rec = this.blockRecords.get(blockKey);
    if (!rec || !rec.packMeta) return;
    if (!this._isPackReady(rec.packMeta.packId)) return;
    const packId = rec.packMeta.packId;
    try {
      let packMod = packModOverride;
      if (!packMod && typeof this.loadPackModule === 'function') {
        packMod = await this.loadPackModule(packId);
      }
      renderPreservingScroll(this.scrollContainer, () => {
        rec.bodyEl.setAttribute('data-enhanced-pack', packId);
        if (typeof packMod?.enhanceBlock === 'function') {
          packMod.enhanceBlock(rec.bodyEl, rec.block, this.doc);
        } else {
          rec.bodyEl.className = `${rec.bodyEl.className || 'st-md-block-body'} is-pack-enhanced`.trim();
        }
        if (rec.packBarSlotEl) {
          rec.packBarSlotEl.replaceChildren(this._buildPackPromptBar(rec.packMeta, true));
        }
      });
      this.enhancedKeys.add(blockKey);
    } catch {
      // 扩展包加载异常静默降级回原净化视图，绝不白屏
    }
  }

  _createFrozenBlockNode(blockKey, block) {
    const wrapper = this._mk('div', null, 'st-md-block');
    wrapper.setAttribute('data-block-id', blockKey);
    wrapper.setAttribute('data-block-kind', block.kind);
    if (block.lang) wrapper.setAttribute('data-lang', block.lang);

    const bodyEl = this._mk('div', null, 'st-md-block-body');
    mountSanitizedMarkdown(bodyEl, block.raw, { ...this.rendererOptions, doc: this.doc });
    wrapper.append(bodyEl);

    const packMeta = detectBlockPackRequirement(block);
    let packBarSlotEl = null;
    if (packMeta) {
      packBarSlotEl = this._mk('div', null, 'st-md-pack-slot');
      if (this._isPackReady(packMeta.packId)) {
        wrapper.append(packBarSlotEl);
        this.blockRecords.set(blockKey, { blockKey, block, wrapper, bodyEl, packBarSlotEl, packMeta });
        this._scheduleEnhancement(blockKey);
      } else {
        packBarSlotEl.append(this._buildPackPromptBar(packMeta, false));
        wrapper.append(packBarSlotEl);
        this.blockRecords.set(blockKey, { blockKey, block, wrapper, bodyEl, packBarSlotEl, packMeta });
      }
    } else {
      this.blockRecords.set(blockKey, { blockKey, block, wrapper, bodyEl, packBarSlotEl: null, packMeta: null });
    }
    return wrapper;
  }

  /**
   * 启用或升级扩展包后，原地升级本容器内全部已闭合匹配块。
   * @param {string} packId
   * @param {object} [packMod]
   */
  async rehydratePack(packId, packMod = null) {
    if (!this.uiPacks[packId]) {
      this.uiPacks[packId] = { packId, installed: true, enabled: true };
    } else {
      this.uiPacks[packId].installed = true;
      this.uiPacks[packId].enabled = true;
    }
    const jobs = [];
    for (const [blockKey, rec] of this.blockRecords.entries()) {
      if (rec.packMeta?.packId === packId) {
        jobs.push(this._runEnhanceBlock(blockKey, packMod));
      }
    }
    await Promise.all(jobs);
  }

  /**
   * 停用或卸载扩展包后，清理增强状态并原地显示 36px 启用条，保留全部消息正文。
   * @param {string} packId
   */
  downgradePack(packId) {
    if (this.uiPacks[packId]) {
      this.uiPacks[packId].enabled = false;
    }
    renderPreservingScroll(this.scrollContainer, () => {
      for (const [blockKey, rec] of this.blockRecords.entries()) {
        if (rec.packMeta?.packId !== packId) continue;
        this.enhancedKeys.delete(blockKey);
        rec.bodyEl.setAttribute('data-enhanced-pack', '');
        mountSanitizedMarkdown(rec.bodyEl, rec.block.raw, { ...this.rendererOptions, doc: this.doc });
        if (rec.packBarSlotEl) {
          rec.packBarSlotEl.replaceChildren(this._buildPackPromptBar(rec.packMeta, false));
        }
      }
    });
  }

  /**
   * 增量刷新流式 Markdown 正文；保证已闭合块 DOM 节点引用 === 恒定，不打断用户选中和滚动位。
   * @param {string} fullText
   * @param {{ isFinal?: boolean }} [opts]
   */
  update(fullText, { isFinal = false } = {}) {
    if (!this.container || !this.doc) return { closedCount: 0, hasTail: false };

    const { closedBlocks, tailBlock } = segmentStreamingMarkdown(fullText, isFinal);
    return renderPreservingScroll(this.scrollContainer, () => {
      const desiredClosedNodes = [];
      const desiredClosedKeys = [];

      for (const blk of closedBlocks) {
        const blockKey = `${this.turnId}:${blk.index}:${fnv1aHex(blk.raw)}`;
        let node = this.frozenNodeMap.get(blockKey);
        if (!node) {
          node = this._createFrozenBlockNode(blockKey, blk);
          this.frozenNodeMap.set(blockKey, node);
        }
        desiredClosedNodes.push(node);
        desiredClosedKeys.push(blockKey);
      }

      // 计算最长前缀恒定区：凡已在容器前端就位的冻结块，物理零改动、零重排
      const curChildren = Array.from(this.container.children || []);
      let prefixMatch = 0;
      while (
        prefixMatch < desiredClosedNodes.length
        && prefixMatch < curChildren.length
        && curChildren[prefixMatch] === desiredClosedNodes[prefixMatch]
      ) {
        prefixMatch += 1;
      }

      if (prefixMatch === 0 && curChildren.length === 0) {
        if (desiredClosedNodes.length > 0) this.container.append(...desiredClosedNodes);
      } else if (prefixMatch < desiredClosedNodes.length || (!tailBlock && this.tailSlotEl && curChildren.includes(this.tailSlotEl))) {
        // 移除 prefixMatch 之后的非冻结尾部，保留 [0..prefixMatch-1] 冻结节点引用不变
        for (let idx = curChildren.length - 1; idx >= prefixMatch; idx -= 1) {
          const rmNode = curChildren[idx];
          if (typeof rmNode?.remove === 'function') rmNode.remove();
          else if (Array.isArray(this.container.children)) this.container.children.splice(idx, 1);
        }
        for (let idx = prefixMatch; idx < desiredClosedNodes.length; idx += 1) {
          this.container.append(desiredClosedNodes[idx]);
        }
      }

      if (tailBlock) {
        if (!this.tailSlotEl) {
          this.tailSlotEl = this._mk('div', null, 'st-md-tail-slot');
          this.tailSlotEl.setAttribute('data-testid', 'streaming-tail-slot');
        }
        const curAfterClosed = Array.from(this.container.children || []);
        if (!curAfterClosed.includes(this.tailSlotEl)) {
          this.container.append(this.tailSlotEl);
        }

        if (tailBlock.kind === 'fenced_code' && !tailBlock.closed) {
          const lang = tailBlock.lang || 'text';
          if (!this.tailFencePreEl || !this.tailFenceCodeEl) {
            this.tailFencePreEl = this._mk('pre', null, 'st-code-block is-streaming-fence');
            this.tailFenceCodeEl = this._mk('code', '', `language-${lang}`);
            this.tailFencePreEl.append(this.tailFenceCodeEl);
            this.tailSlotEl.replaceChildren(this.tailFencePreEl);
          } else {
            const slots = Array.from(this.tailSlotEl.children || []);
            if (slots[0] !== this.tailFencePreEl) {
              this.tailSlotEl.replaceChildren(this.tailFencePreEl);
            }
          }
          this.tailFencePreEl.setAttribute('data-lang', lang);
          this.tailFenceCodeEl.className = `language-${lang}`;
          this.tailFenceCodeEl.textContent = tailBlock.body ?? '';
        } else {
          this.tailFencePreEl = null;
          this.tailFenceCodeEl = null;
          mountSanitizedMarkdown(this.tailSlotEl, tailBlock.raw, { ...this.rendererOptions, doc: this.doc });
        }
      } else if (this.tailSlotEl) {
        if (typeof this.tailSlotEl.remove === 'function') {
          this.tailSlotEl.remove();
        } else if (Array.isArray(this.container.children)) {
          const idx = this.container.children.indexOf(this.tailSlotEl);
          if (idx >= 0) this.container.children.splice(idx, 1);
        }
        this.tailFencePreEl = null;
        this.tailFenceCodeEl = null;
      }

      this.lastClosedKeys = desiredClosedKeys;
      return {
        closedCount: desiredClosedNodes.length,
        hasTail: Boolean(tailBlock),
        closedKeys: desiredClosedKeys,
      };
    });
  }

  destroy() {
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
  }
}
