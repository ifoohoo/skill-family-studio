// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-023
// @spec SPEC-STUDIO-MODULARIZATION-20261210
// @feature STU014
// @feature STU015
// @feature STU019
// @feature STU022
// @scenario S-019
// @scenario S-020
// @scenario S-024
// @scenario S-027

// 敏感凭据/PII 脱敏、公网对话风险核验、数值门槛协议与 humanize-rewrite 字面保真守卫

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  BANK_CARD_RE,
  ID_CARD_RE,
  MOBILE_RE,
  SENSITIVE_HEADER_RE,
  SHEET_GUARD_ERROR_CODES,
  makeGuardError,
} from './core.mjs';
import {
  IDENTIFIER_EXEMPTION_POLICY,
  isExemptArtifactIdAssignment,
  isExemptSourceIdentifierAssignment,
} from './identifier-exemption.mjs';

export {
  IDENTIFIER_EXEMPTION_POLICY,
  isExemptArtifactIdAssignment,
  isExemptSourceIdentifierAssignment,
};

const execFileAsync = promisify(execFile);

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const CREDENTIAL_CONN_STR_RE = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^\s'"]+/gi;
const KNOWN_PREFIX_SECRET_RE = /(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{14,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)/g;
const SK_PREFIX_SECRET_RE = /\bsk-(?:proj|ant|svcacct|live|test)-[A-Za-z0-9_-]{12,}\b|\bsk-(?=[A-Za-z0-9_-]*(?:\d|[A-Z]|_))[A-Za-z0-9_-]{12,}\b|\bsk-[A-Za-z0-9]{12,}\b/g;
const NONSTANDARD_PREFIX_TOKEN_RE = /\b([a-z][a-z0-9]{1,15}(?:[_-][a-z0-9]{1,12}){0,2}[_-])([A-Za-z0-9_=-]{16,})\b/g;
const ASSIGNMENT_HEADER_TOKEN_RE = /(^|[\s,{([;"'])([A-Za-z0-9_.-]{2,64})\s*([:=])\s*((?:Bearer|Basic|Token)\s+)?(['"]?)([A-Za-z0-9._~+/=-]{24,})\5/g;
const KEYWORD_SPACE_TOKEN_RE = /(^|[\s,{([;"'])(secret|token|apikey|api_key|api-key|password|passwd|pwd|credential|auth(?:orization)?)\s+(['"]?)([A-Za-z0-9._~+/=-]{24,})\3/gi;
const BEARER_HEADER_RE = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/gi;
const STANDARD_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_DIGEST_HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128})$/i;
const PROPRIETARY_PRICE_KW_RE = /(?:底价|协议价|成本价|内部折扣|高管薪资|毛利)/g;
const VALID_THRESHOLD_COMPARATORS = new Set(['>', '>=', '<', '<=']);
const MASK_PLACEHOLDER_SET = new Set([
  '[已脱敏凭据]',
  '[REDACTED_KEY]',
  '[已脱敏数值]',
  '[已涂黑]',
  '[敏感字段已脱敏]',
  '[已脱敏字段]',
]);
const NEGATION_AND_BOUNDARY_RE = /(?:不得|严禁|禁止|不允许|不可|不能|无权|不含税|含税|不超过|不低于|不高于|必须|仅限|除|must\s+not|no\s+more\s+than|at\s+least|never|not)/gi;
const COMPARATOR_RE = /(?:>=|<=|!=|==|≥|≤|≠|>|<|=)/g;
const NUMBER_TOKEN_RE = /\d[\d,]*(?:\.\d+)?%?/g;

const DEFAULT_HUMANIZE_RESOLVE = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'humanize-rewrite',
  'skills',
  'humanize-rewrite',
  'scripts',
  'resolve.mjs',
);

export function computeShannonEntropy(str) {
  const s = String(str ?? '');
  if (!s.length) return 0;
  const counts = new Map();
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  const len = s.length;
  for (const cnt of counts.values()) {
    const p = cnt / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isNormalFilePathToken(tok) {
  if (!tok || !tok.includes('/')) return false;
  if (/^(?:\.{1,2}\/|~\/|\/(?:Users|home|var|tmp|etc|opt|usr|Volumes|Library|System|private)\/)/.test(tok)) {
    return true;
  }
  if (/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(tok)) {
    if (/\.(?:mjs|cjs|js|ts|jsx|tsx|json|ya?ml|md|txt|py|sh|css|html|svg|png|jpg|jpeg|xlsx|csv|pdf|xml|bpmn|lock|log|bak)$/i.test(tok)) {
      return true;
    }
    const segs = tok.split('/').filter(Boolean);
    if (segs.length >= 2 && segs.every(s => /^[a-z0-9._-]+$/i.test(s) && !/[A-Z].*\d.*\d/.test(s))) {
      return true;
    }
  }
  return false;
}

function isExcludedCredentialCandidate(candidate, keyName = '') {
  if (!candidate) return true;
  const trimmedKey = String(keyName || '').trim();
  const rawCandidate = String(candidate);
  if (/^sha(?:256|512)$/i.test(trimmedKey)) return true;
  if (/^sha(?:256|512):/i.test(rawCandidate)) return true;
  if (STANDARD_UUID_RE.test(rawCandidate)) return true;
  if (HEX_DIGEST_HASH_RE.test(rawCandidate)) return true;
  if (isNormalFilePathToken(rawCandidate)) return true;
  return false;
}

function isNonStandardPrefixToken(fullToken, tail) {
  if (!fullToken || !tail) return false;
  if (STANDARD_UUID_RE.test(fullToken) || HEX_DIGEST_HASH_RE.test(fullToken)) return false;
  if (fullToken.includes('/') || /^sha(?:256|512):/i.test(fullToken)) return false;
  const hasDigits = /\d/.test(tail);
  const hasUpper = /[A-Z]/.test(tail);
  const hasLower = /[a-z]/.test(tail);
  if (!hasDigits && !(hasUpper && hasLower)) return false;
  if (!fullToken.includes('_')) {
    const segs = fullToken.split('-');
    if (segs.every(s => /^[a-z]{1,12}$/.test(s) || /^v\d+(?:\.\d+)*$/i.test(s))) return false;
    if (!segs.some(s => s.length >= 14 && ((/[a-z]/.test(s) && /[A-Z0-9]/.test(s)) || (/\d/.test(s) && /[A-Za-z]/.test(s))))) {
      return false;
    }
  }
  return computeShannonEntropy(tail) >= 3.5 || computeShannonEntropy(fullToken) >= 3.8;
}

function buildExtraSecretVariants(extraSecrets) {
  if (!extraSecrets) return [];
  const variants = new Set();
  for (const raw of extraSecrets) {
    if (typeof raw !== 'string') continue;
    if (raw.length < 4 || !raw.trim()) continue;
    if (MASK_PLACEHOLDER_SET.has(raw)) continue;
    variants.add(raw);
    try {
      const enc = encodeURIComponent(raw);
      if (enc && enc.length >= 4 && !MASK_PLACEHOLDER_SET.has(enc)) {
        variants.add(enc);
        const low = enc.toLowerCase();
        if (low !== enc) variants.add(low);
      }
    } catch {}
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

function applyMaskSensitiveLiteralsDetailed(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let out = String(text ?? '');
  const reasons = new Set();

  const extraVariants = buildExtraSecretVariants(opts.extraSecrets);
  for (const variant of extraVariants) {
    if (out.includes(variant)) {
      reasons.add('extra_secret');
      out = out.split(variant).join('[已脱敏凭据]');
    }
  }

  out = out.replace(PEM_PRIVATE_KEY_RE, () => {
    reasons.add('pem_private_key');
    return '[已脱敏凭据]';
  });

  out = out.replace(CREDENTIAL_CONN_STR_RE, () => {
    reasons.add('connection_string');
    return '[已脱敏凭据]';
  });

  out = out.replace(KNOWN_PREFIX_SECRET_RE, () => {
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });

  out = out.replace(SK_PREFIX_SECRET_RE, () => {
    reasons.add('secret_token');
    return '[REDACTED_KEY]';
  });

  out = out.replace(ASSIGNMENT_HEADER_TOKEN_RE, (full, prefix, keyName, sep, authScheme, quote, candidate, offset, wholeStr) => {
    if (isExcludedCredentialCandidate(candidate, keyName)) return full;
    const hasValidArtifactBound = typeof wholeStr === 'string'
      && typeof full === 'string'
      && (quote ? full.endsWith(quote) : full.endsWith(candidate));
    if (hasValidArtifactBound && isExemptArtifactIdAssignment({
      keyName,
      candidate,
      quote,
      nextChar: wholeStr.charAt(offset + full.length),
    })) {
      return full;
    }
    if (isExemptSourceIdentifierAssignment({
      keyName,
      candidate,
      quote,
      authScheme,
      full,
      offset,
      wholeStr,
      computeEntropy: computeShannonEntropy,
    })) {
      return full;
    }
    if (candidate.length >= 24 && computeShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return `${prefix}${keyName}${sep} ${authScheme || ''}${quote}[已脱敏凭据]${quote}`.replace(/\s{2,}/g, ' ');
    }
    return full;
  });

  out = out.replace(KEYWORD_SPACE_TOKEN_RE, (full, prefix, keyName, quote, candidate) => {
    if (isExcludedCredentialCandidate(candidate, keyName)) return full;
    if (candidate.length >= 24 && computeShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return `${prefix}${keyName} ${quote}[已脱敏凭据]${quote}`;
    }
    return full;
  });

  out = out.replace(BEARER_HEADER_RE, (full, scheme, token) => {
    if (isExcludedCredentialCandidate(token)) return full;
    if (token.length >= 16) {
      reasons.add('secret_token');
      return `${scheme} [已脱敏凭据]`;
    }
    return full;
  });

  out = out.replace(NONSTANDARD_PREFIX_TOKEN_RE, (full, _prefix, tail, offset, wholeStr) => {
    const before = wholeStr.slice(Math.max(0, offset - 8), offset);
    if (/sha(?:256|512):$/i.test(before)) return full;
    if (!isNonStandardPrefixToken(full, tail)) return full;
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });

  out = out.replace(ID_CARD_RE, m => {
    reasons.add('pii_id_card');
    return `${m.slice(0, 6)}********${m.slice(-4)}`;
  });

  out = out.replace(BANK_CARD_RE, m => {
    reasons.add('pii_bank_card');
    return `${m.slice(0, 6)}*********${m.slice(-4)}`;
  });

  out = out.replace(MOBILE_RE, m => {
    reasons.add('pii_mobile');
    return `${m.slice(0, 3)}****${m.slice(-4)}`;
  });

  return { maskedText: out, reasons: [...reasons] };
}

export function maskSensitiveLiterals(text, options = {}) {
  return applyMaskSensitiveLiteralsDetailed(text, options).maskedText;
}

export function maskStructuredValueDeep(val, options = {}, seen = new Set()) {
  if (typeof val === 'string') return maskSensitiveLiterals(val, options);
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  if (Array.isArray(val)) {
    return val.map(item => maskStructuredValueDeep(item, options, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = maskStructuredValueDeep(v, options, seen);
  }
  return out;
}

function detectSensitiveStructuredTables(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const sensitiveColumns = [];
  let hasSensitiveTable = false;
  const maskedLines = [...lines];

  const parsePipeRow = ln => {
    const t = ln.trim();
    if (!t.includes('|')) return null;
    const rawCells = t.split('|');
    if (t.startsWith('|')) rawCells.shift();
    if (t.endsWith('|')) rawCells.pop();
    return rawCells.length >= 2 ? rawCells.map(c => c.trim()) : null;
  };
  const isPipeSepRow = ln => /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(ln.trim());

  const findDelimitedTable = (delim) => {
    let i = 0;
    while (i < lines.length) {
      const hdr = lines[i];
      const cells = delim === '|' ? parsePipeRow(hdr) : (hdr.includes(delim) ? hdr.split(delim).map(c => c.trim()) : null);
      if (!cells || cells.length < 2) {
        i += 1;
        continue;
      }
      const sensIdx = [];
      for (let c = 0; c < cells.length; c += 1) {
        if (cells[c] && SENSITIVE_HEADER_RE.test(cells[c])) {
          sensIdx.push({ colIndex: c, colName: cells[c] });
        }
      }
      if (sensIdx.length === 0) {
        i += 1;
        continue;
      }
      let dataRowCount = 0;
      let j = i + 1;
      while (j < lines.length) {
        const rowLine = lines[j];
        if (!rowLine.trim()) break;
        if (delim === '|' && isPipeSepRow(rowLine)) {
          j += 1;
          continue;
        }
        const rowCells = delim === '|' ? parsePipeRow(rowLine) : (rowLine.includes(delim) ? rowLine.split(delim).map(c => c.trim()) : null);
        if (!rowCells || rowCells.length < 2) break;
        dataRowCount += 1;
        for (const sc of sensIdx) {
          if (sc.colIndex < rowCells.length && rowCells[sc.colIndex]) {
            rowCells[sc.colIndex] = '[已脱敏字段]';
          }
        }
        maskedLines[j] = delim === '|' ? `| ${rowCells.join(' | ')} |` : rowCells.join(delim);
        j += 1;
      }
      if (dataRowCount >= 1) {
        hasSensitiveTable = true;
        for (const sc of sensIdx) {
          if (!sensitiveColumns.some(existing => existing.colIndex === sc.colIndex && existing.colName === sc.colName)) {
            sensitiveColumns.push({
              colIndex: sc.colIndex,
              colName: sc.colName,
              matchedBy: 'chat_table_header',
            });
          }
        }
        i = j;
      } else {
        i += 1;
      }
    }
  };

  findDelimitedTable('|');
  findDelimitedTable('\t');
  findDelimitedTable(',');

  return {
    hasSensitiveTable,
    sensitiveColumns,
    maskedText: maskedLines.join('\n'),
  };
}

function isYearOrDocNumberToken(fullText, matchIndex, rawNumStr) {
  const cleanNumStr = rawNumStr.replace(/,/g, '');
  if (/^\d{4}$/.test(cleanNumStr)) {
    const intVal = Number.parseInt(cleanNumStr, 10);
    if (intVal >= 1900 && intVal <= 2099) {
      return true;
    }
  }
  const beforeChar = matchIndex > 0 ? fullText[matchIndex - 1] : '';
  const afterChar = matchIndex + rawNumStr.length < fullText.length ? fullText[matchIndex + rawNumStr.length] : '';
  if (beforeChar === '-' || beforeChar === '_' || beforeChar === '#' || afterChar === '-' || afterChar === '_') {
    return true;
  }
  return false;
}

function detectProprietaryPriceWindow(text) {
  const src = String(text ?? '');
  let hit = false;
  let masked = src;
  const replacements = [];

  PROPRIETARY_PRICE_KW_RE.lastIndex = 0;
  let kwMatch;
  while ((kwMatch = PROPRIETARY_PRICE_KW_RE.exec(src)) !== null) {
    const winStart = Math.max(0, kwMatch.index - 24);
    const winEnd = Math.min(src.length, kwMatch.index + kwMatch[0].length + 24);
    const windowStr = src.slice(winStart, winEnd);
    const numRe = /(?<![A-Za-z0-9_*-])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{4,}(?:\.\d+)?)(?![A-Za-z0-9_*-])/g;
    let numMatch;
    while ((numMatch = numRe.exec(windowStr)) !== null) {
      const absIdx = winStart + numMatch.index;
      const rawNum = numMatch[0];
      if (isYearOrDocNumberToken(src, absIdx, rawNum)) continue;
      hit = true;
      replacements.push({ start: absIdx, end: absIdx + rawNum.length });
    }
  }
  PROPRIETARY_PRICE_KW_RE.lastIndex = 0;

  if (replacements.length > 0) {
    // 合并并从右往左替换，避免偏移错位
    replacements.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const span of replacements) {
      if (merged.length === 0 || span.start > merged[merged.length - 1].end) {
        merged.push({ ...span });
      } else if (span.end > merged[merged.length - 1].end) {
        merged[merged.length - 1].end = span.end;
      }
    }
    for (let i = merged.length - 1; i >= 0; i -= 1) {
      masked = `${masked.slice(0, merged[i].start)}[已脱敏数值]${masked.slice(merged[i].end)}`;
    }
  }

  return { hit, maskedText: masked };
}

/**
 * 同步核验对话或试跑输入中的机密凭据、PII 与公网结构化敏感表/商密底价关键词窗口。
 */
export function inspectPublicChatSensitivity(
  text,
  { endpointTier = 'public_cloud', extraSecrets = [] } = {},
) {
  const raw = String(text ?? '');
  const { maskedText: secretMasked, reasons: secretReasons } = applyMaskSensitiveLiteralsDetailed(raw, {
    extraSecrets,
    endpointTier,
  });

  const reasons = [...secretReasons];
  let outText = secretMasked;
  let sensitiveColumns = [];

  if (endpointTier === 'public_cloud') {
    const tableScan = detectSensitiveStructuredTables(outText);
    if (tableScan.hasSensitiveTable) {
      reasons.push('public_sensitive_table');
      sensitiveColumns = tableScan.sensitiveColumns;
      outText = tableScan.maskedText;
    }

    const priceWindow = detectProprietaryPriceWindow(outText);
    if (priceWindow.hit) {
      reasons.push('proprietary_price_window');
      outText = priceWindow.maskedText;
    }
  }

  const uniqueReasons = [...new Set(reasons)];
  const intercepted = uniqueReasons.length > 0;
  if (intercepted) {
    return {
      intercepted: true,
      code: SHEET_GUARD_ERROR_CODES.PUBLIC_SENSITIVE_INPUT_INTERCEPTED,
      reasons: uniqueReasons,
      maskedText: outText,
      sensitiveColumns,
    };
  }
  return {
    intercepted: false,
    code: null,
    reasons: [],
    maskedText: outText,
    sensitiveColumns: [],
  };
}

export function resolveNumericThresholdSpec({
  ruleKind = null,
  endpointTier = 'intranet_private',
  ruleThreshold = undefined,
  comparator = null,
  unit = '',
  delta = 1,
  expectedVerdict = 'block',
  extraSecrets = [],
} = {}) {
  const hasThresholdVal = ruleThreshold !== null && ruleThreshold !== undefined && ruleThreshold !== '' && Number.isFinite(Number(ruleThreshold));
  const cleanComp = typeof comparator === 'string' ? comparator.trim() : '';
  const hasValidComp = VALID_THRESHOLD_COMPARATORS.has(cleanComp);

  if (ruleKind === 'numeric_threshold' && endpointTier === 'public_cloud' && (!hasThresholdVal || !hasValidComp)) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.THRESHOLD_METADATA_REQUIRED,
      '公网模式下数值门槛比对规则必须声明合法的 ruleThreshold 与 comparator（>、>=、<、<=），严禁仅以脱敏占位符盲跑。',
      422,
      {
        ok: false,
        error: '公网模式下数值门槛比对规则必须声明合法的 ruleThreshold 与 comparator（>、>=、<、<=）。',
      },
    );
  }

  if (hasThresholdVal && hasValidComp) {
    const numericThreshold = Number(ruleThreshold);
    const parsedDelta = Number(delta);
    const step = Number.isFinite(parsedDelta) && parsedDelta > 0 ? parsedDelta : 1;
    const isLowerBoundBlock = cleanComp === '<' || cleanComp === '<=';
    const val = isLowerBoundBlock
      ? (expectedVerdict === 'block' ? numericThreshold - step : numericThreshold + step)
      : (expectedVerdict === 'allow' ? numericThreshold - step : numericThreshold + step);
    const cleanNum = Number(val.toFixed(6));
    const cleanUnit = maskSensitiveLiterals(String(unit ?? '').trim(), { extraSecrets, endpointTier });
    const unitSuffix = cleanUnit ? (cleanUnit === '%' ? '%' : ` ${cleanUnit}`) : '';
    return {
      hasSyntheticNumericInput: true,
      ruleKind: ruleKind || 'numeric_threshold',
      ruleThreshold: numericThreshold,
      comparator: cleanComp,
      unit: cleanUnit,
      delta: step,
      syntheticSampleInput: `合成门槛校验输入：${cleanNum}${unitSuffix}`,
    };
  }

  return {
    hasSyntheticNumericInput: false,
    ruleKind: ruleKind || null,
    ruleThreshold: null,
    comparator: null,
    unit: '',
    delta: null,
    syntheticSampleInput: null,
  };
}

export function maskPublicCloudNumericLiterals(text) {
  return String(text ?? '').replace(/(?<![*\d])\b\d{4,}(?:\.\d+)?\b(?![*\d])/g, '[已脱敏数值]');
}

// ─── humanize-rewrite 数值 / 比较符 / 否定词零漂移校验器与调用守卫 ───

export function extractLiteralsAndNegations(text) {
  const raw = String(text ?? '');
  const numbers = (raw.match(NUMBER_TOKEN_RE) || []).map(t => t.replace(/,/g, ''));
  const comparators = (raw.match(COMPARATOR_RE) || []).map(c => (
    c === '≥' ? '>=' : c === '≤' ? '<=' : c === '≠' ? '!=' : c
  ));
  const negations = (raw.match(NEGATION_AND_BOUNDARY_RE) || []).map(w => w.toLowerCase().replace(/\s+/g, ' '));

  numbers.sort();
  comparators.sort();
  negations.sort();
  return { numbers, comparators, negations };
}

function diffMultisets(expected, actual) {
  const countMap = arr => {
    const m = new Map();
    for (const item of arr) m.set(item, (m.get(item) || 0) + 1);
    return m;
  };
  const expMap = countMap(expected);
  const actMap = countMap(actual);
  const missing = [];
  const added = [];
  for (const [k, v] of expMap.entries()) {
    const diff = v - (actMap.get(k) || 0);
    if (diff > 0) missing.push(`${k} (x${diff})`);
  }
  for (const [k, v] of actMap.entries()) {
    const diff = v - (expMap.get(k) || 0);
    if (diff > 0) added.push(`${k} (x${diff})`);
  }
  return { missing, added };
}

/**
 * 校验 humanize-rewrite 润色前后的数字金额、比较符号与否定/边界词是否 100% 字面保真。
 */
export function verifyLiteralPreservation(originalText, candidateText) {
  const orig = extractLiteralsAndNegations(originalText);
  const cand = extractLiteralsAndNegations(candidateText);

  const numDiff = diffMultisets(orig.numbers, cand.numbers);
  const cmpDiff = diffMultisets(orig.comparators, cand.comparators);
  const negDiff = diffMultisets(orig.negations, cand.negations);

  const diffs = [];
  if (numDiff.missing.length || numDiff.added.length) {
    diffs.push({ category: 'numbers', ...numDiff });
  }
  if (cmpDiff.missing.length || cmpDiff.added.length) {
    diffs.push({ category: 'comparators', ...cmpDiff });
  }
  if (negDiff.missing.length || negDiff.added.length) {
    diffs.push({ category: 'negations', ...negDiff });
  }

  const ok = diffs.length === 0;
  return {
    ok,
    preserved: ok,
    statusCode: ok ? 200 : 422,
    code: ok ? null : SHEET_GUARD_ERROR_CODES.LITERAL_DRIFT_DETECTED,
    diffs,
    message: ok
      ? '数值、比较符号与否定边界词字面保真校验通过。'
      : `检测到表达润色引发字面漂移，已拒收候选文稿（${diffs.map(d => d.category).join('、')}）。`,
  };
}

/**
 * 确定性调用 humanize-rewrite/scripts/resolve.mjs；非零退出时失败关闭，绝不静默回退。
 */
export async function resolveHumanizeProvider({
  projectRoot,
  host = 'antigravity',
  resolveScriptPath = DEFAULT_HUMANIZE_RESOLVE,
} = {}) {
  const scriptPath = resolve(String(resolveScriptPath || DEFAULT_HUMANIZE_RESOLVE));
  if (!existsSync(scriptPath)) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED,
      `未找到 humanize-rewrite 解析脚本：${scriptPath}`,
      500,
    );
  }
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [scriptPath, '--project-root', resolve(String(projectRoot || '.')), '--host', String(host)],
      { encoding: 'utf8', timeout: 10000 },
    );
    const parsed = JSON.parse(stdout);
    if (!parsed?.ok) {
      throw makeGuardError(
        SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED,
        parsed?.error || 'humanize-rewrite 解析返回非 ok 状态。',
        500,
      );
    }
    return parsed;
  } catch (err) {
    if (err?.code === SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED) throw err;
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED,
      `humanize-rewrite resolve.mjs 执行失败，已按失败关闭中止：${err.message}`,
      500,
    );
  }
}

/**
 * 拍板后表达润色守卫：严禁传入 lockedUserEdits 条款，且对未锁定条款强制字面保真校验。
 */
export async function runHumanizeRewriteWithGuard({
  projectRoot,
  host = 'antigravity',
  clauses = [],
  lockedUserEdits = {},
  rewriteFn = null,
  resolveScriptPath = DEFAULT_HUMANIZE_RESOLVE,
} = {}) {
  const lockedKeys = new Set(Object.keys(lockedUserEdits || {}));
  const resolvedProvider = await resolveHumanizeProvider({ projectRoot, host, resolveScriptPath });

  const results = [];
  const rejected = [];

  for (const clause of clauses || []) {
    const fieldKey = String(clause?.fieldKey || '');
    const originalText = String(clause?.text || '');
    if (lockedKeys.has(fieldKey)) {
      results.push({
        fieldKey,
        text: originalText,
        locked: true,
        rewritten: false,
      });
      continue;
    }

    const candidateText = typeof rewriteFn === 'function'
      ? String(await rewriteFn({ fieldKey, text: originalText, provider: resolvedProvider }))
      : originalText;

    const check = verifyLiteralPreservation(originalText, candidateText);
    if (!check.ok) {
      rejected.push({ fieldKey, originalText, candidateText, check });
      results.push({
        fieldKey,
        text: originalText,
        locked: false,
        rewritten: false,
        rejectedReason: check.code,
        diffs: check.diffs,
      });
    } else {
      results.push({
        fieldKey,
        text: candidateText,
        locked: false,
        rewritten: candidateText !== originalText,
      });
    }
  }

  return {
    ok: rejected.length === 0,
    provider: resolvedProvider,
    results,
    rejected,
  };
}
