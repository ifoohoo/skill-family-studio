// @requirement REQ-STUDIO-030
// @spec SPEC-STUDIO-GUI-I18N-ZHCN-20261222

/**
 * A2 领域读模型读出投影期翻译原语。
 *
 * 并发红线：严禁调用全局 setLocale()；每次读出均经 createTranslator(locale)
 * 生成请求级无状态翻译器，并给展示对象附带 i18nKey / i18nParams。
 * 默认 zh-CN 行为保持不变；未识别 locale 经 normalizeLocale() 白名单兜底。
 */

import { createTranslator, DEFAULT_LOCALE, normalizeLocale } from '../i18n.mjs';
import { ZH_CN_MESSAGES } from '../i18n/zh-cn-bundle.mjs';
import { A2_I18N_KEYS, A2_I18N_SOURCE_ALIASES } from './a2-phrase-registry.mjs';

const CJK_RE = /[\u4e00-\u9fff]/;
const HAN_G_RE = /[\u4e00-\u9fff]/g;
const BOUNDARY_RE = /[\s，。、；：！？（）()「」『』《》【】.…:;!?,\-]/;

const EXACT_MAP = new Map();
for (const key of Object.values(A2_I18N_KEYS)) {
  const zh = ZH_CN_MESSAGES[key];
  if (typeof zh === 'string' && zh && !EXACT_MAP.has(zh)) EXACT_MAP.set(zh, key);
}
for (const [sourceText, key] of Object.entries(A2_I18N_SOURCE_ALIASES || {})) {
  if (!EXACT_MAP.has(sourceText)) EXACT_MAP.set(sourceText, key);
}

const SEMANTIC_EXACT = new Map();
const SEMANTIC_TEMPLATE_RULES = [];
function compileTemplateRule(template) {
  const parts = String(template).split(/(\{[a-zA-Z][a-zA-Z0-9_]*\})/g);
  let pattern = '^';
  const names = [];
  let literalLen = 0;
  for (const part of parts) {
    const m = /^\{([a-zA-Z][a-zA-Z0-9_]*)\}$/.exec(part);
    if (m) {
      names.push(m[1]);
      pattern += '(.+?)';
    } else if (part) {
      literalLen += part.length;
      pattern += escapeRegExp(part);
    }
  }
  pattern += '$';
  return { regex: new RegExp(pattern, 's'), names, literalLen };
}
for (const [key, value] of Object.entries(ZH_CN_MESSAGES)) {
  if (!key.startsWith('semantics.')) continue;
  if (typeof value !== 'string' || !value) continue;
  if (/\{[a-zA-Z][a-zA-Z0-9_]*\}/.test(value)) {
    const rule = compileTemplateRule(value);
    if (rule.literalLen >= 2) SEMANTIC_TEMPLATE_RULES.push({ key, ...rule });
  } else if (!SEMANTIC_EXACT.has(value)) {
    SEMANTIC_EXACT.set(value, key);
  }
}
SEMANTIC_TEMPLATE_RULES.sort((a, b) => b.literalLen - a.literalLen);

const SKIP_FIELDS = new Set([
  'i18nKey', 'i18nParams', 'i18nFields', 'i18nKeys',
  'path', 'filePath', 'relPath', 'realPath', 'rootPath', 'targetPath', 'absPath', 'cwd',
  'repoReal', 'url', 'href', 'content', 'body', 'rawMarkdown', 'markdown', 'chatInput',
  'conclusion', 'prompt', 'stdout', 'stderr', 'output', 'diff', 'patch', 'rawText', 'template',
  'guide', 'manualSteps',
]);

const PRIMARY_FIELDS = [
  'error', 'message', 'detail', 'note', 'label', 'title', 'summary',
  'reason', 'hint', 'statusText', 'statusLabel', 'description', 'text', 'name',
];

const ARRAY_DISPLAY_FIELDS = new Set([
  'reasons', 'reworkReasons', 'notes', 'options', 'warnings', 'errors',
  'hints', 'messages', 'steps', 'labels', 'details', 'suggestions',
]);

const MAP_DISPLAY_FIELDS = new Set([
  'stageLabels', 'statusLabels', 'labels', 'headers', 'columns', 'badges', 'metrics', 'fields',
]);

function isDisplayKey(key) {
  if (typeof key !== 'string' || !key) return false;
  if (SKIP_FIELDS.has(key)) return false;
  if (/I18n(?:Key|Params|Keys)$/.test(key)) return false;
  if (key.startsWith('_')) return false;
  return /(?:label|title|summary|message|error|reason|hint|desc|detail|text|note|status|action|name|badge|prompt|question|option|group|category|stage|module|warn|suggest|step)/i.test(key);
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hanCount(text) {
  const m = String(text).match(HAN_G_RE);
  return m ? m.length : 0;
}

function isSubstringFragment(text) {
  if (!text || text.length < 2) return false;
  const han = hanCount(text);
  if (han >= 2) return true;
  return han >= 1 && BOUNDARY_RE.test(text);
}

let substringRegex = null;
let substringMap = null;
let substringBuilt = false;

function ensureSubstringIndex() {
  if (substringBuilt) return;
  substringBuilt = true;
  const pairs = [...EXACT_MAP.entries()]
    .filter(([zh]) => isSubstringFragment(zh))
    .sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  substringMap = new Map(pairs);
  if (pairs.length === 0) {
    substringRegex = null;
    return;
  }
  // 控制单条正则分支数量，避免超大 alternation 造成编译抖动。
  const chunks = [];
  for (let i = 0; i < pairs.length; i += 240) {
    chunks.push(pairs.slice(i, i + 240));
  }
  substringRegex = chunks.map(chunk => new RegExp(chunk.map(([zh]) => escapeRegExp(zh)).join('|'), 'g'));
}

function translateFragment(fragment, resolvedLocale, translator) {
  const key = substringMap?.get(fragment) || EXACT_MAP.get(fragment) || null;
  if (!key) return { text: fragment, key: null, params: null };
  if (resolvedLocale === DEFAULT_LOCALE) {
    return { text: fragment, key, params: {} };
  }
  if (!translator.hasKey(key)) return { text: fragment, key: null, params: null };
  return { text: translator.t(key, {}), key, params: {} };
}

function localizeString(rawText, resolvedLocale, translator) {
  const text = String(rawText ?? '');
  if (!text || !CJK_RE.test(text)) return { text: rawText, key: null, params: null };
  const exactKey = EXACT_MAP.get(text);
  if (exactKey) {
    if (resolvedLocale === DEFAULT_LOCALE) return { text, key: exactKey, params: {} };
    if (!translator.hasKey(exactKey)) return { text, key: null, params: null };
    return { text: translator.t(exactKey, {}), key: exactKey, params: {} };
  }
  const semanticExactKey = SEMANTIC_EXACT.get(text);
  if (semanticExactKey) {
    if (resolvedLocale === DEFAULT_LOCALE) return { text, key: semanticExactKey, params: {} };
    if (!translator.hasKey(semanticExactKey)) return { text, key: null, params: null };
    return { text: translator.t(semanticExactKey, {}), key: semanticExactKey, params: {} };
  }
  for (const rule of SEMANTIC_TEMPLATE_RULES) {
    const m = rule.regex.exec(text);
    if (!m) continue;
    const params = {};
    for (let i = 0; i < rule.names.length; i += 1) params[rule.names[i]] = m[i + 1];
    if (resolvedLocale === DEFAULT_LOCALE) return { text, key: rule.key, params };
    if (!translator.hasKey(rule.key)) continue;
    return { text: translator.t(rule.key, params), key: rule.key, params };
  }
  ensureSubstringIndex();
  if (!substringRegex || substringRegex.length === 0) return { text: rawText, key: null, params: null };
  let firstKey = null;
  let firstParams = null;
  let out = text;
  for (const re of substringRegex) {
    re.lastIndex = 0;
    if (!re.test(out)) continue;
    re.lastIndex = 0;
    out = out.replace(re, match => {
      const result = translateFragment(match, resolvedLocale, translator);
      if (result.key && !firstKey) {
        firstKey = result.key;
        firstParams = result.params;
      }
      return result.text;
    });
  }
  if (!firstKey) return { text: rawText, key: null, params: null };
  return { text: out, key: firstKey, params: firstParams };
}

function pickPrimaryMeta(fieldMeta) {
  for (const field of PRIMARY_FIELDS) {
    if (fieldMeta[field]) return { field, ...fieldMeta[field] };
  }
  const firstField = Object.keys(fieldMeta)[0];
  return firstField ? { field: firstField, ...fieldMeta[firstField] } : null;
}

function projectNode(value, resolvedLocale, translator, seen, parentOptions = {}) {
  if (typeof value === 'string') {
    if (parentOptions.skipString) return value;
    return localizeString(value, resolvedLocale, translator).text;
  }
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const outArr = [];
      let changed = false;
      for (const item of value) {
        if (typeof item === 'string') {
          if (parentOptions.skipString) {
            outArr.push(item);
            continue;
          }
          const localized = localizeString(item, resolvedLocale, translator);
          if (localized.text !== item) changed = true;
          outArr.push(localized.text);
        } else {
          const next = projectNode(item, resolvedLocale, translator, seen, {});
          if (next !== item) changed = true;
          outArr.push(next);
        }
      }
      return changed ? outArr : value;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    let result = value;
    const fieldMeta = {};
    const arrayMeta = {};
    const ownFieldMeta = value.i18nFields && typeof value.i18nFields === 'object' && !Array.isArray(value.i18nFields)
      ? value.i18nFields
      : null;
    if (ownFieldMeta) {
      for (const [field, meta] of Object.entries(ownFieldMeta)) {
        if (meta && typeof meta.key === 'string' && translator.hasKey(meta.key)) {
          const params = meta.params && typeof meta.params === 'object' ? meta.params : {};
          fieldMeta[field] = { key: meta.key, params };
          if (resolvedLocale !== DEFAULT_LOCALE && typeof value[field] === 'string') {
            if (result === value) result = { ...value };
            result[field] = translator.t(meta.key, params);
          }
        }
      }
    }
    // 显式持久化字段元数据：{ fieldI18nKey, fieldI18nParams } 优先按请求 locale 投影。
    for (const [metaKey, metaVal] of Object.entries(value)) {
      if (!/^[A-Za-z][A-Za-z0-9_]*I18nKey$/.test(metaKey) || typeof metaVal !== 'string' || !metaVal) continue;
      const baseField = metaKey.slice(0, -'I18nKey'.length);
      if (!baseField || fieldMeta[baseField]) continue;
      if (!translator.hasKey(metaVal)) continue; // 未知 Key 安全回退原文本，绝不输出 [missing:]
      const params = value[`${baseField}I18nParams`] && typeof value[`${baseField}I18nParams`] === 'object' && !Array.isArray(value[`${baseField}I18nParams`])
        ? value[`${baseField}I18nParams`]
        : {};
      fieldMeta[baseField] = { key: metaVal, params };
      if (typeof value[baseField] !== 'string' || value[baseField] === '' || resolvedLocale !== DEFAULT_LOCALE) {
        if (result === value) result = { ...value };
        result[baseField] = translator.t(metaVal, params);
      }
    }
    for (const [field, raw] of Object.entries(value)) {
      if (field === 'i18nFields' || field === 'i18nParams') continue;
      if (SKIP_FIELDS.has(field) || /I18n(?:Key|Params|Keys)$/.test(field) || field.startsWith('_')) continue;
      if (typeof raw === 'string') {
        const localized = localizeString(raw, resolvedLocale, translator);
        if (localized.key) {
          fieldMeta[field] = { key: localized.key, params: localized.params || {} };
          if (result === value) result = { ...value };
          result[field] = localized.text;
        }
      } else if (Array.isArray(raw)) {
        const nextArr = projectNode(raw, resolvedLocale, translator, seen, {
          field,
          forceDisplay: Boolean(parentOptions.forceDisplay),
          skipString: false,
        });
        if (nextArr !== raw) {
          if (result === value) result = { ...value };
          result[field] = nextArr;
        }
        {
          const keys = [];
          for (const item of raw) {
            if (typeof item !== 'string') continue;
            const localized = localizeString(item, resolvedLocale, translator);
            if (localized.key) keys.push(localized.key);
          }
          if (keys.length > 0) arrayMeta[field] = keys;
        }
      } else if (raw && typeof raw === 'object') {
        const nextObj = projectNode(raw, resolvedLocale, translator, seen, {
          field,
          forceDisplay: parentOptions.forceDisplay || MAP_DISPLAY_FIELDS.has(field),
        });
        if (nextObj !== raw) {
          if (result === value) result = { ...value };
          result[field] = nextObj;
        }
      }
    }
    const primary = pickPrimaryMeta(fieldMeta);
    const hasAnyMeta = primary || Object.keys(arrayMeta).length > 0;
    if (hasAnyMeta) {
      if (result === value) result = { ...value };
      if (!Object.hasOwn(value, 'i18nFields') && Object.keys(fieldMeta).length > 0) {
        result.i18nFields = fieldMeta;
      }
      for (const [field, meta] of Object.entries(fieldMeta)) {
        if (!Object.hasOwn(value, `${field}I18nKey`)) result[`${field}I18nKey`] = meta.key;
        if (!Object.hasOwn(value, `${field}I18nParams`)) result[`${field}I18nParams`] = meta.params;
      }
      if (!Object.hasOwn(value, 'i18nKey') && primary) {
        result.i18nKey = primary.key;
        if (!Object.hasOwn(value, 'i18nParams')) result.i18nParams = primary.params;
      } else if (!Object.hasOwn(value, 'i18nKey') && Object.keys(arrayMeta).length > 0) {
        const firstArrayField = Object.keys(arrayMeta)[0];
        result.i18nKey = arrayMeta[firstArrayField][0];
        result.i18nParams = {};
      }
      if (Object.keys(arrayMeta).length > 0 && !Object.hasOwn(value, 'i18nArrayKeys')) {
        result.i18nArrayKeys = arrayMeta;
      }
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

/**
 * 请求级读出投影：显式传入 locale 时按白名单归一化并翻译；缺省/zh-CN 保留原中文兼容。
 */
export function projectA2Value(value, locale = null, options = {}) {
  if (locale === null || locale === undefined || locale === '') return value;
  const rawLocale = locale && typeof locale === 'object' ? (locale.locale ?? DEFAULT_LOCALE) : locale;
  const resolvedLocale = normalizeLocale(rawLocale);
  if (resolvedLocale === DEFAULT_LOCALE && options?.attachDefaultMetadata !== true) {
    return value;
  }
  const translator = createTranslator(resolvedLocale);
  return projectNode(value, resolvedLocale, translator, new WeakSet(), {});
}

export function projectA2ForRequest(value, req, url, options = {}) {
  const headerLocale = req?.headers?.['x-studio-locale'];
  const queryLocale = url?.searchParams?.get?.('locale');
  const candidate = (typeof headerLocale === 'string' && headerLocale.trim()) ? headerLocale : queryLocale;
  if (!candidate) return value;
  return projectA2Value(value, candidate, options);
}

/**
 * 显式持久化元数据的水合：老记录无元数据时原样保留原文本，绝不输出 [missing:...] 或空白。
 */
export function hydrateA2Metadata(value, locale = null) {
  const rawLocale = locale && typeof locale === 'object' ? (locale.locale ?? DEFAULT_LOCALE) : locale;
  const resolvedLocale = normalizeLocale(rawLocale || DEFAULT_LOCALE);
  const translator = createTranslator(resolvedLocale);
  const seen = new WeakSet();
  const walk = node => {
    if (!node || typeof node !== 'object') return node;
    if (seen.has(node)) return node;
    seen.add(node);
    if (Array.isArray(node)) {
      let changed = false;
      const out = node.map(item => {
        const next = walk(item);
        if (next !== item) changed = true;
        return next;
      });
      seen.delete(node);
      return changed ? out : node;
    }
    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) {
      seen.delete(node);
      return node;
    }
    let result = node;
    for (const [metaKey, metaVal] of Object.entries(node)) {
      if (!/^[A-Za-z][A-Za-z0-9_]*I18nKey$/.test(metaKey) || typeof metaVal !== 'string' || !metaVal) continue;
      const baseField = metaKey.slice(0, -'I18nKey'.length);
      if (!baseField || !translator.hasKey(metaVal)) continue;
      const params = node[`${baseField}I18nParams`] && typeof node[`${baseField}I18nParams`] === 'object' && !Array.isArray(node[`${baseField}I18nParams`])
        ? node[`${baseField}I18nParams`]
        : {};
      if (result === node) result = { ...node };
      result[baseField] = translator.t(metaVal, params);
    }
    for (const [key, child] of Object.entries(node)) {
      if (typeof child !== 'object' || child === null) continue;
      const next = walk(child);
      if (next !== child) {
        if (result === node) result = { ...node };
        result[key] = next;
      }
    }
    seen.delete(node);
    return result;
  };
  return walk(value);
}

export function localizeA2Text(text, i18nKey, i18nParams, locale) {
  const resolvedLocale = normalizeLocale(locale || DEFAULT_LOCALE);
  if (resolvedLocale === DEFAULT_LOCALE) return String(text ?? '');
  const translator = createTranslator(resolvedLocale);
  if (i18nKey && translator.hasKey(i18nKey)) {
    return translator.t(i18nKey, i18nParams || {});
  }
  const localized = localizeString(text, resolvedLocale, translator);
  return localized.text;
}

export { createTranslator };
