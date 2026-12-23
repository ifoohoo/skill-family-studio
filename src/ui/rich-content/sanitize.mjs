// @requirement REQ-STUDIO-015
// @feature STU018
// @scenario S-023
// 富文本白名单清洗、安全链接校验、vendor 引擎预加载与滚动保持工具。

import { t } from '../../i18n.mjs';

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

export const ALLOWED_TAG_SET = new Set(DOMPURIFY_ALLOWED_TAGS);
export const ALLOWED_ATTR_SET = new Set(DOMPURIFY_ALLOWED_ATTR);
export const FORBID_TAG_SET = new Set(DOMPURIFY_FORBID_TAGS);
export const FORBID_ATTR_SET = new Set(DOMPURIFY_FORBID_ATTR);
export const VOID_HTML_TAGS = new Set(['br', 'hr']);

let cachedMarkdownItCtor = null;
let cachedDomPurifyFactory = null;
let preloadPromise = null;

export function getCachedMarkdownItCtor() {
  return cachedMarkdownItCtor;
}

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

export function escapeHtmlText(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function escapeHtmlAttr(val) {
  return escapeHtmlText(val)
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function decodeBasicEntities(val) {
  return String(val ?? '')
    .replace(/&#(\d+);?/g, (_, n) => String.fromCodePoint(Number(n) || 0))
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, h) => String.fromCodePoint(parseInt(h, 16) || 0))
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

export function isExternalHref(href) {
  const clean = String(href || '').trim().toLowerCase();
  return clean.startsWith('http://') || clean.startsWith('https://');
}

export function blockedExternalImageText() {
  return t('common.blocked_external_image');
}

/**
 * 判定资源地址是否属于非本机外链（覆盖 http(s) 与协议相对 //，并剔除控制字符/空白混淆）。
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isNonLocalResourceUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  let cleaned = rawUrl.replace(/[\u0000-\u001F\u007F\s]+/g, '').trim();
  if (!cleaned) return false;
  if (cleaned.startsWith('//')) return true;
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {}
  cleaned = cleaned.replace(/[\u0000-\u001F\u007F\s]+/g, '').toLowerCase();
  return /^https?:\/\//.test(cleaned) || cleaned.startsWith('//');
}

export function hasExternalSrcset(srcset) {
  const value = String(srcset ?? '');
  if (!value.trim()) return false;
  return value.split(',').some(part => {
    const url = part.trim().split(/\s+/)[0] || '';
    return isNonLocalResourceUrl(url);
  });
}

export function styleHasExternalUrl(styleValue) {
  const value = String(styleValue ?? '');
  if (!value) return false;
  for (const m of value.matchAll(/url\(\s*(?:'([^']*)'|"([^"]*)"|([^)]*?))\s*\)/gi)) {
    const url = m[1] ?? m[2] ?? m[3] ?? '';
    if (isNonLocalResourceUrl(url)) return true;
  }
  return false;
}

export function tagAttributesReferenceExternalResource(attrSource) {
  for (const [name, value] of parseAttributes(String(attrSource ?? ''))) {
    if ((name === 'src' || name === 'poster' || name === 'data-src' || name === 'background') && isNonLocalResourceUrl(value)) {
      return true;
    }
    if (name === 'srcset' && hasExternalSrcset(value)) return true;
    if (name === 'style' && styleHasExternalUrl(value)) return true;
  }
  return false;
}

function htmlFragmentReferencesExternalResource(fragment) {
  const src = String(fragment ?? '');
  for (const m of src.matchAll(/<([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>/g)) {
    const tag = String(m[1] || '').toLowerCase();
    if (!['img', 'source', 'video', 'audio', 'link', 'div', 'span', 'section', 'p'].includes(tag)) continue;
    if (tagAttributesReferenceExternalResource(m[2] || '')) return true;
  }
  return false;
}

/**
 * 将 HTML 中的非本机外链图片剥离为安全纯文本提示，危险/非外链图片标签直接移除；
 * 任何场景下都不保留空 src 或可继续出网的 <img>/<picture>/<source> 节点。
 * @param {string} dirtyHtml
 * @returns {string}
 */
export function replaceBlockedExternalImagesInHtml(dirtyHtml) {
  let html = String(dirtyHtml ?? '');
  if (!html) return html;
  const label = blockedExternalImageText();
  html = html.replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, block => (
    htmlFragmentReferencesExternalResource(block) ? label : block
  ));
  html = html.replace(/<img\b([^>]*?)\/?>/gi, (_full, attrs) => (
    tagAttributesReferenceExternalResource(attrs || '') ? label : ''
  ));
  return html;
}

function rewriteMarkdownInlineImages(segment) {
  const label = blockedExternalImageText();
  let out = String(segment ?? '').replace(
    /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()\n]*\))+))(?:\s+["'][^"']*["'])?\s*\)/g,
    (_full, alt, angled, plain) => {
      const url = String(angled || plain || '').trim().replace(/\s+["'][^"']*["']\s*$/, '');
      if (isNonLocalResourceUrl(url)) return label;
      return alt || '';
    },
  );
  out = replaceBlockedExternalImagesInHtml(out);
  return out;
}

function rewriteMarkdownOutsideCode(markdownText, rewriteSegment) {
  const text = String(markdownText ?? '');
  if (!text) return text;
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
    const rewriteCodeAware = line => {
      let result = '';
      let last = 0;
      const codeRe = /(`+)([\s\S]*?)\1/g;
      let m;
      while ((m = codeRe.exec(line)) !== null) {
        result += rewriteSegment(line.slice(last, m.index));
        result += m[0];
        last = codeRe.lastIndex;
      }
      result += rewriteSegment(line.slice(last));
      return result;
    };
    out.push(rewriteCodeAware(rawLine));
  }
  return out.join('\n');
}

/**
 * 在 Markdown 源码阶段提前将非本机外链图片替换为安全纯文本提示；
 * 严格跳过围栏代码块与行内代码片段，保留其中的原始示例文本。
 * @param {string} markdownText
 * @returns {string}
 */
export function replaceBlockedExternalImagesInMarkdown(markdownText) {
  return rewriteMarkdownOutsideCode(markdownText, rewriteMarkdownInlineImages);
}

const DISALLOWED_MARKDOWN_LINK_RE = /(?<!!)\[([^\]\n]+)\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\n]*\))+))(?:\s+["'][^"'\n]*["'])?\s*\)/g;

function rewriteDisallowedMarkdownLinks(segment) {
  return String(segment ?? '').replace(
    DISALLOWED_MARKDOWN_LINK_RE,
    (full, label, angled, plain) => {
      const rawUrl = String(angled ?? plain ?? '').trim();
      const url = rawUrl.replace(/\s+["'][^"']*["']\s*$/, '');
      if (!url) return label;
      return isAllowedSafeLink(url) ? full : label;
    },
  );
}

/**
 * 将非白名单协议的 Markdown 链接在渲染前替换为纯标签文本，杜绝原始 [label](url) 语法裸露；
 * 严格跳过围栏代码块与行内代码片段。
 * @param {string} markdownText
 * @returns {string}
 */
export function neutralizeDisallowedMarkdownLinks(markdownText) {
  return rewriteMarkdownOutsideCode(markdownText, rewriteDisallowedMarkdownLinks);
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

export function parseAttributes(attrSource) {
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
  let html = replaceBlockedExternalImagesInHtml(String(dirtyHtml ?? ''));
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

export function getActiveDomPurify(win) {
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
  const preprocessed = replaceBlockedExternalImagesInHtml(input);
  if (options.domPurify && typeof options.domPurify.sanitize === 'function') {
    const cleanFromInjected = String(options.domPurify.sanitize(preprocessed, {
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
    const purified = String(purify.sanitize(preprocessed, {
      ALLOWED_TAGS: [...DOMPURIFY_ALLOWED_TAGS],
      ALLOWED_ATTR: [...DOMPURIFY_ALLOWED_ATTR],
      FORBID_TAGS: [...DOMPURIFY_FORBID_TAGS],
      FORBID_ATTR: [...DOMPURIFY_FORBID_ATTR],
      ALLOW_DATA_ATTR: false,
    }));
    return sanitizeHtmlStrictFallback(purified);
  }
  return sanitizeHtmlStrictFallback(preprocessed);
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
