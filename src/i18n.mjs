// @requirement REQ-STUDIO-030
// @spec SPEC-STUDIO-GUI-I18N-ZHCN-20261222

/**
 * 纯离线同构 i18n 运行时（零 node 内置依赖、零外部依赖、静态无环）。
 *
 * 并发与分层红线：
 * - 浏览器单用户态允许调用全局 setLocale(locale)。
 * - Node.js 服务端路由、A2 领域模块与共享语义摘要层严禁调用全局 setLocale()；
 *   必须显式传入 options.locale，或使用 createTranslator(locale) 获取请求级无状态翻译器。
 */

import { ZH_CN_MESSAGES } from './i18n/zh-cn-bundle.mjs';

export const DEFAULT_LOCALE = 'zh-CN';

export const HTML_I18N_ATTR_MAP = Object.freeze({
  'data-i18n-title': 'title',
  'data-i18n-aria-label': 'aria-label',
  'data-i18n-placeholder': 'placeholder',
});

// 仅登记一对一稳定错误码；一对多复用 code（如 UI_PACK_PATH_VIOLATION）必须走 i18nKey + i18nParams。
export const ONE_TO_ONE_SERVER_CODE_KEYS = Object.freeze({
  METHOD_NOT_ALLOWED: 'server.error.method_not_allowed',
  VENDOR_ASSET_NOT_RESOLVED: 'server.error.vendor_asset_not_resolved',
  SYMLINK_FORBIDDEN_IN_PACK: 'server.error.symlink_forbidden_in_pack',
  NOT_FOUND: 'server.error.not_found',
});

const LOCALE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const MAX_WARNINGS = 500;
const registry = new Map();
let activeLocale = DEFAULT_LOCALE;
let i18nStrictMode = false;
const missingKeyWarnings = [];

registry.set(DEFAULT_LOCALE, ZH_CN_MESSAGES);

function pushWarning(message) {
  const text = String(message || '');
  if (!text || missingKeyWarnings.includes(text)) return;
  missingKeyWarnings.push(text);
  if (missingKeyWarnings.length > MAX_WARNINGS) {
    missingKeyWarnings.splice(0, missingKeyWarnings.length - MAX_WARNINGS);
  }
}

function isStrictMode() {
  return i18nStrictMode === true;
}

function ownMessage(locale, key) {
  const messages = registry.get(locale);
  if (!messages || typeof key !== 'string') return undefined;
  return Object.hasOwn(messages, key) ? messages[key] : undefined;
}

function readTemplate(key, locale) {
  const primary = ownMessage(locale, key);
  if (primary !== undefined) return { template: primary, locale };
  const fallback = ownMessage(DEFAULT_LOCALE, key);
  if (fallback !== undefined) return { template: fallback, locale: DEFAULT_LOCALE };
  return null;
}

function missingKeyResult(key, options) {
  pushWarning(`missing-key:${key}`);
  if (options?.strict === true || isStrictMode()) {
    throw new Error(`[i18n] missing key: ${key}`);
  }
  return `[missing:${key}]`;
}

function resolveLocale(options) {
  return options?.locale ? normalizeLocale(options.locale) : activeLocale;
}

function interpolatePlain(template, key, params) {
  return String(template).replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (match, name) => {
    if (!params || !(name in params) || params[name] === undefined || params[name] === null) {
      pushWarning(`missing-param:${key}:${name}`);
      return match;
    }
    return String(params[name]);
  });
}

export function listLocales() {
  return [...registry.keys()];
}

export function normalizeLocale(input) {
  if (typeof input !== 'string') return DEFAULT_LOCALE;
  const candidate = input.trim().replace(/_/g, '-').toLowerCase();
  if (!candidate) return DEFAULT_LOCALE;
  for (const locale of registry.keys()) {
    if (locale.toLowerCase() === candidate) return locale;
  }
  return DEFAULT_LOCALE;
}

export function registerLocale(locale, messages) {
  if (typeof locale !== 'string' || !LOCALE_PATTERN.test(locale)) {
    throw new Error(`[i18n] invalid locale: ${String(locale)}`);
  }
  if (!messages || typeof messages !== 'object' || Array.isArray(messages)) {
    throw new Error(`[i18n] invalid messages for locale: ${locale}`);
  }
  const previous = registry.get(locale) || {};
  registry.set(locale, Object.freeze({ ...previous, ...messages }));
  return registry.get(locale);
}

export function unregisterLocale(locale) {
  if (locale === DEFAULT_LOCALE) {
    throw new Error('[i18n] cannot unregister default locale: zh-CN');
  }
  const existed = registry.delete(locale);
  if (activeLocale === locale) activeLocale = DEFAULT_LOCALE;
  return existed;
}

export function getLocale() {
  return activeLocale;
}

export function setLocale(locale) {
  const normalized = normalizeLocale(locale);
  activeLocale = normalized;
  try {
    const storage = globalThis.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem('studio.locale', normalized);
    }
  } catch {}
  try {
    const documentElement = globalThis.document?.documentElement;
    if (documentElement && typeof documentElement.setAttribute === 'function') {
      documentElement.setAttribute('lang', normalized);
    } else if (documentElement && 'lang' in documentElement) {
      documentElement.lang = normalized;
    }
  } catch {}
  return normalized;
}

export function hasKey(key, locale = getLocale()) {
  if (typeof key !== 'string' || !key) return false;
  const resolvedLocale = normalizeLocale(locale);
  if (ownMessage(resolvedLocale, key) !== undefined) return true;
  return ownMessage(DEFAULT_LOCALE, key) !== undefined;
}

export function t(key, params = {}, options = {}) {
  const resolvedLocale = resolveLocale(options);
  const found = readTemplate(key, resolvedLocale);
  if (!found) return missingKeyResult(key, options);
  return interpolatePlain(found.template, key, params);
}

globalThis.__studioI18nT = t;

export function tFragment(doc, key, nodeSlots = {}, options = {}) {
  if (!doc || typeof doc.createDocumentFragment !== 'function' || typeof doc.createTextNode !== 'function') {
    throw new Error('[i18n] tFragment requires a document-like object');
  }
  const resolvedLocale = resolveLocale(options);
  const found = readTemplate(key, resolvedLocale);
  const fragment = doc.createDocumentFragment();
  const appendText = value => {
    const text = String(value);
    if (!text) return;
    const node = doc.createTextNode(text);
    if (typeof fragment.appendChild === 'function') fragment.appendChild(node);
    else fragment.append(node);
  };
  if (!found) {
    appendText(missingKeyResult(key, options));
    return fragment;
  }
  const template = String(found.template);
  const slotRe = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;
  let lastIndex = 0;
  let match;
  while ((match = slotRe.exec(template)) !== null) {
    if (match.index > lastIndex) appendText(template.slice(lastIndex, match.index));
    const name = match[1];
    const hasSlot = Boolean(
      nodeSlots
      && Object.hasOwn(nodeSlots, name)
      && nodeSlots[name] !== undefined
      && nodeSlots[name] !== null
    );
    if (!hasSlot) {
      pushWarning(`missing-param:${key}:${name}`);
      appendText(match[0]);
    } else {
      const value = nodeSlots[name];
      if (value && typeof value === 'object') {
        if (typeof fragment.appendChild === 'function') fragment.appendChild(value);
        else fragment.append(value);
      } else {
        appendText(String(value));
      }
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < template.length) appendText(template.slice(lastIndex));
  return fragment;
}

export function formatList(items, kind = 'conjunction', options = {}) {
  const list = Array.from(items || [])
    .filter(item => item !== null && item !== undefined)
    .map(item => String(item));
  if (list.length === 0) return '';
  if (list.length === 1) return list[0];
  const resolvedLocale = resolveLocale(options);
  const isOr = kind === 'or' || kind === 'disjunction';
  const isZh = resolvedLocale.toLowerCase().startsWith('zh');
  const separator = isZh ? (isOr ? ' 或 ' : '、') : (isOr ? ' or ' : ', ');
  return list.join(separator);
}

export function resolveServerMessage(payload, fallbackKey = '', options = {}) {
  const resolvedLocale = resolveLocale(options);
  const callOptions = { ...(options || {}), locale: resolvedLocale };
  const params = payload?.i18nParams || payload?.params || {};
  if (payload?.i18nKey && hasKey(payload.i18nKey, resolvedLocale)) {
    return t(payload.i18nKey, params, callOptions);
  }
  const code = payload?.code;
  if (typeof code === 'string' && Object.hasOwn(ONE_TO_ONE_SERVER_CODE_KEYS, code)) {
    const mappedKey = ONE_TO_ONE_SERVER_CODE_KEYS[code];
    if (hasKey(mappedKey, resolvedLocale)) {
      return t(mappedKey, params, callOptions);
    }
  }
  const direct = String(payload?.error || payload?.message || '').trim();
  if (direct) return direct;
  if (fallbackKey) {
    return t(fallbackKey, payload?.params || {}, callOptions);
  }
  return '';
}

export function createTranslator(locale) {
  const normalized = normalizeLocale(locale);
  const bind = options => ({ ...(options || {}), locale: normalized });
  const translator = {
    locale: normalized,
    t: (key, params = {}, options = {}) => t(key, params, bind(options)),
    tFragment: (doc, key, nodeSlots = {}, options = {}) => tFragment(doc, key, nodeSlots, bind(options)),
    formatList: (items, kind = 'conjunction', options = {}) => formatList(items, kind, bind(options)),
    resolveServerMessage: (payload, fallbackKey = '', options = {}) => resolveServerMessage(payload, fallbackKey, bind(options)),
    hasKey: key => hasKey(key, normalized),
  };
  return Object.freeze(translator);
}

export function applyHtmlI18n(root = globalThis.document, options = {}) {
  if (!root || typeof root.querySelectorAll !== 'function') return root;
  const resolvedLocale = resolveLocale(options);
  const callOptions = { ...(options || {}), locale: resolvedLocale };
  const params = options?.params || {};

  const textNodes = root.querySelectorAll('[data-i18n]');
  for (const el of textNodes) {
    const childCount = (el?.children?.length ?? 0) || (el?.childElementCount ?? 0);
    if (childCount > 0) {
      throw new Error(`[i18n] data-i18n element must be a leaf node: ${el?.getAttribute?.('data-i18n') || ''}`);
    }
    const key = el?.getAttribute?.('data-i18n');
    if (!key) continue;
    const text = t(key, params, callOptions);
    el.textContent = text;
    if (String(el?.tagName || '').toLowerCase() === 'title' && root !== el && root && typeof root === 'object' && 'title' in root) {
      try {
        root.title = text;
      } catch {}
    }
  }

  for (const [sourceAttr, targetAttr] of Object.entries(HTML_I18N_ATTR_MAP)) {
    const elements = root.querySelectorAll(`[${sourceAttr}]`);
    for (const el of elements) {
      const key = el?.getAttribute?.(sourceAttr);
      if (!key) continue;
      const value = t(key, params, callOptions);
      if (typeof el.setAttribute === 'function') el.setAttribute(targetAttr, value);
    }
  }
  return root;
}

export function getMissingKeyWarnings() {
  return [...missingKeyWarnings];
}

export function clearMissingKeyWarnings() {
  missingKeyWarnings.length = 0;
}

export function setI18nStrictMode(enabled) {
  i18nStrictMode = enabled === true;
  return i18nStrictMode;
}
