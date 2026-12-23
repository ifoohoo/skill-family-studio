// @requirement REQ-STUDIO-030
// @spec SPEC-STUDIO-GUI-I18N-ZHCN-20261222

/**
 * 服务端请求级无状态 i18n 响应辅助原语。
 *
 * 并发红线：本模块严禁调用全局 setLocale()；所有翻译均按请求 locale
 * 经 normalizeLocale() 白名单归一化 + createTranslator(locale) 生成无状态翻译器。
 */

import {
  createTranslator,
  DEFAULT_LOCALE,
  normalizeLocale,
} from '../i18n.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';

const RESPONSE_LOCALE = Symbol.for('skill-family-studio.responseLocale');
const DISPLAY_FIELDS = Object.freeze(['error', 'message', 'detail', 'note']);
const LOCALE_QUERY_KEY = 'locale';

export const SERVER_I18N_KEYS = Object.freeze({
  methodNotAllowed: 'server.error.method_not_allowed',
  uiPackInvalidPath: 'server.error.ui_pack_invalid_path',
  uiPackInvalidSegment: 'server.error.ui_pack_invalid_segment',
  uiPackUnsupportedExt: 'server.error.ui_pack_unsupported_ext',
  vendorAssetNotResolved: 'server.error.vendor_asset_not_resolved',
  symlinkForbiddenInPack: 'server.error.symlink_forbidden_in_pack',
  notFound: 'server.error.not_found',
  localeNotSupported: 'server.error.locale_not_supported',
});

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (Array.isArray(value)) {
      const inner = firstNonEmptyString(...value);
      if (inner) return inner;
      continue;
    }
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function resolveRequestLocale(req, urlObj) {
  const headerValue = req?.headers?.['x-studio-locale'];
  const queryValue = urlObj?.searchParams?.get?.(LOCALE_QUERY_KEY);
  const candidate = firstNonEmptyString(headerValue) || firstNonEmptyString(queryValue);
  return normalizeLocale(candidate || DEFAULT_LOCALE);
}

export function attachResponseLocale(res, locale) {
  if (!res || typeof res !== 'object') return res;
  try {
    res[RESPONSE_LOCALE] = normalizeLocale(locale);
  } catch {}
  return res;
}

export function resolveResponseLocale(res) {
  let value;
  try {
    value = res?.[RESPONSE_LOCALE];
  } catch {
    value = undefined;
  }
  return normalizeLocale(value || DEFAULT_LOCALE);
}

function localizeValue(value, translator, seen, deep) {
  if (Array.isArray(value)) {
    if (!deep) return value;
    if (seen.has(value)) return value;
    seen.add(value);
    let changed = false;
    const out = value.map(item => {
      const next = localizeValue(item, translator, seen, deep);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);

  const ownProto = Object.getPrototypeOf(value);
  if (ownProto !== Object.prototype && ownProto !== null) return value;

  let result = value;
  const key = typeof value.i18nKey === 'string' ? value.i18nKey : '';
  if (key && translator.hasKey(key)) {
    const params = (value.i18nParams && typeof value.i18nParams === 'object' && !Array.isArray(value.i18nParams))
      ? value.i18nParams
      : {};
    const rendered = translator.t(key, params);
    for (const field of DISPLAY_FIELDS) {
      if (!Object.hasOwn(value, field) || typeof value[field] !== 'string') continue;
      if (result === value) result = { ...value };
      result[field] = rendered;
    }
    if (result !== value && !Object.hasOwn(result, 'i18nParams')) {
      result.i18nParams = params;
    }
  }

  if (!deep) return result;
  for (const [childKey, childValue] of Object.entries(value)) {
    if (childKey === 'i18nParams') continue;
    if (!childValue || typeof childValue !== 'object') continue;
    const nextChild = localizeValue(childValue, translator, seen, deep);
    if (nextChild !== childValue) {
      if (result === value) result = { ...value };
      result[childKey] = nextChild;
    }
  }
  return result;
}

export function applyResponseLocaleToBody(body, res) {
  if (!body || typeof body !== 'object') return body;
  const locale = resolveResponseLocale(res);
  const translator = createTranslator(locale);
  if (locale === DEFAULT_LOCALE) {
    if (!body.i18nKey) return body;
    return localizeValue(body, translator, new WeakSet(), false);
  }
  return projectA2Value(localizeValue(body, translator, new WeakSet(), true), locale);
}

function writeJsonPayload(res, statusCode, payload) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(bytes);
}

export function sendLocalizedJson(res, statusCode, options = {}) {
  const {
    ok = false,
    code,
    i18nKey,
    i18nParams,
    extra,
    locale,
    field = 'error',
  } = options || {};
  const resolvedLocale = normalizeLocale(locale || resolveResponseLocale(res));
  const translator = createTranslator(resolvedLocale);
  const payload = { ok };
  if (code !== undefined && code !== null) payload.code = code;
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    Object.assign(payload, extra);
  }
  if (i18nKey) {
    const params = (i18nParams && typeof i18nParams === 'object' && !Array.isArray(i18nParams))
      ? i18nParams
      : {};
    payload.i18nKey = i18nKey;
    payload.i18nParams = params;
    payload[field] = translator.hasKey(i18nKey)
      ? translator.t(i18nKey, params)
      : '';
  }
  const localized = resolvedLocale === DEFAULT_LOCALE
    ? localizeValue(payload, translator, new WeakSet(), false)
    : projectA2Value(localizeValue(payload, translator, new WeakSet(), true), resolvedLocale);
  writeJsonPayload(res, statusCode, localized);
  return localized;
}

export function withRequestLocaleQuery(url, reqOrLocale) {
  const rawLocale = typeof reqOrLocale === 'string'
    ? reqOrLocale
    : resolveRequestLocale(reqOrLocale, null);
  const locale = normalizeLocale(rawLocale);
  const text = String(url || '');
  if (!text) return text;
  if (/[?&]locale=/.test(text)) return text;
  const sep = text.includes('?') ? '&' : '?';
  return `${text}${sep}locale=${encodeURIComponent(locale)}`;
}
