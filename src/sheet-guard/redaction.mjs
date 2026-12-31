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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  SENSITIVE_HEADER_RE,
  SHEET_GUARD_ERROR_CODES,
  makeGuardError,
} from './core.mjs';

const localRedactionCorePath = fileURLToPath(new URL('../../../execution-driver/src/redaction-core.mjs', import.meta.url));
const redactionCore = existsSync(localRedactionCorePath)
  ? await import(pathToFileURL(localRedactionCorePath).href)
  : await import('skill-family-execution-driver');

export const {
  IDENTIFIER_EXEMPTION_POLICY,
  LEGAL_REDACTION_RULES,
  LEGAL_REDACTION_TIERS,
  SAFE_MEDIA_EXTENSIONS,
  SAFE_SOURCE_TEST_EXTENSIONS,
  computeShannonEntropy,
  isExemptArtifactIdAssignment,
  isExemptSourceIdentifierAssignment,
  isProtocolEnumFieldValueExempt,
  isValidChineseIdCard,
  isValidPngFixtureBase64,
  isValidSourceOrTestPath,
  redactText,
} = redactionCore;

const execFileAsync = promisify(execFile);

const PROPRIETARY_PRICE_KW_RE = /(?:底价|协议价|成本价|内部折扣|高管薪资|毛利)/g;
const VALID_THRESHOLD_COMPARATORS = new Set(['>', '>=', '<', '<=']);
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

function applyMaskSensitiveLiteralsDetailed(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const res = redactText(text, {
    mode: 'chat',
    includePii: true,
    includeT2: true,
    includeHostPaths: false,
    extraSecrets: opts.extraSecrets,
    preserveDataUri: opts.preserveDataUri === true,
    contextualIdCardFallback: true,
  });
  return {
    maskedText: res.maskedText,
    reasons: res.reasons,
    findings: res.findings,
    hits: Array.isArray(res.hits) ? res.hits : [],
    hitCount: res.hitCount,
  };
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
  const isLikelyHeaderRow = (cells, delim, hasSepRow, rawHdrLine) => {
    if (!Array.isArray(cells) || cells.length < 2) return false;
    if (delim === '|') {
      if (hasSepRow) return cells.every(c => c.length <= 48 && !/[。！？]/.test(c));
      const hdrTrim = String(rawHdrLine || '').trim();
      return hdrTrim.startsWith('|') && hdrTrim.endsWith('|')
        && cells.every(c => c.length > 0 && c.length <= 32 && !/[。；！？]/.test(c));
    }
    return cells.every(c => c.length > 0 && c.length <= 24 && !/[\/\\。；;！？!?]/.test(c));
  };

  const findDelimitedTable = (delim) => {
    let i = 0;
    while (i < lines.length) {
      const hdr = lines[i];
      const cells = delim === '|' ? parsePipeRow(hdr) : (hdr.includes(delim) ? hdr.split(delim).map(c => c.trim()) : null);
      if (!cells || cells.length < 2) {
        i += 1;
        continue;
      }
      const nextIsPipeSep = delim === '|' && i + 1 < lines.length && isPipeSepRow(lines[i + 1]);
      if (!isLikelyHeaderRow(cells, delim, nextIsPipeSep, hdr)) {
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
        if (!rowCells || rowCells.length !== cells.length) break;
        if (delim === '|' && !nextIsPipeSep) {
          const rt = rowLine.trim();
          if (!rt.startsWith('|') || !rt.endsWith('|')) break;
        }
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
  const {
    maskedText: secretMasked,
    reasons: secretReasons,
    hits: secretHits,
  } = applyMaskSensitiveLiteralsDetailed(raw, {
    extraSecrets,
    endpointTier,
  });

  const reasons = [...secretReasons];
  const hits = Array.isArray(secretHits) ? [...secretHits] : [];
  let outText = secretMasked;
  let sensitiveColumns = [];

  if (endpointTier === 'public_cloud') {
    const tableScan = detectSensitiveStructuredTables(outText);
    if (tableScan.hasSensitiveTable) {
      reasons.push('public_sensitive_table');
      hits.push({ tier: 'T2', rule: 'public_sensitive_table', maskedSnippet: '[已脱敏字段]' });
      sensitiveColumns = tableScan.sensitiveColumns;
      outText = tableScan.maskedText;
    }

    const priceWindow = detectProprietaryPriceWindow(outText);
    if (priceWindow.hit) {
      reasons.push('proprietary_price_window');
      hits.push({ tier: 'T2', rule: 'proprietary_price_window', maskedSnippet: '[已脱敏数值]' });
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
      hits,
      maskedText: outText,
      sensitiveColumns,
    };
  }
  return {
    intercepted: false,
    code: null,
    reasons: [],
    hits: [],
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
