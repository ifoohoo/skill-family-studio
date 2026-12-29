// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 前端发送前敏感内容预检薄封装：凭据与 PII 检测 100% 复用共享 /assets/shared/redaction-core.mjs，
// 仅保留前端表格列与商密底价窗口薄封装；服务端始终为唯一最终裁决方。

import { t } from '../../i18n.mjs';
import { splitMarkdownTableCells } from '../../markdown-table-utils.mjs';

async function loadSharedRedactionCore() {
  const isNodeRuntime = typeof process !== 'undefined' && Boolean(process?.versions?.node);
  const candidates = isNodeRuntime
    ? [
        new URL('../../../../execution-driver/src/redaction-core.mjs', import.meta.url).href,
        'skill-family-execution-driver/redaction-core',
        'skill-family-execution-driver',
      ]
    : ['/assets/shared/redaction-core.mjs'];
  for (const spec of candidates) {
    try {
      const mod = await import(spec);
      if (mod && typeof mod.redactText === 'function') return mod;
    } catch {}
  }
  throw new Error('Failed to load shared redaction-core module');
}

const sharedRedactionCore = await loadSharedRedactionCore();

export const CLIENT_IDENTIFIER_EXEMPTION_POLICY = sharedRedactionCore.IDENTIFIER_EXEMPTION_POLICY;
export const isClientExemptArtifactIdAssignment = sharedRedactionCore.isExemptArtifactIdAssignment;
export const isClientExemptSourceIdentifierAssignment = sharedRedactionCore.isExemptSourceIdentifierAssignment;

const CLIENT_SENSITIVE_HEADER_RE = /(?:薪资|工资|奖金|绩效|年薪|身份证|护照|银行卡|卡号|账号|底价|成本价|采购价|返点|毛利|佣金|手机号|电话|salary|payroll|id_card|idcard|bank_card|cost_price|rebate|floor_price)/i;
const CLIENT_PRICE_KW_RE = /(?:底价|协议价|成本价|内部折扣|高管薪资|毛利)/g;

const CLIENT_REASON_LABELS = Object.freeze({
  get pem_private_key() { return t('common.private_key_text'); },
  get connection_string() { return t('common.credential_connect'); },
  get secret_token() { return t('common.key_token'); },
  get high_entropy_credential() { return t('common.credential_token'); },
  get aws_secret_access_key() { return t('common.key_token'); },
  get url_userinfo() { return t('common.credential_connect'); },
  get url_query_token() { return t('common.key_token'); },
  get extra_secret() { return t('common.key_token'); },
  get pii_id_card() { return t('common.count_unit'); },
  get pii_bank_card() { return t('common.row'); },
  get pii_mobile() { return t('common.count_unit_ui_2942'); },
  get public_sensitive_table() { return t('common.sensitive_row_data_table'); },
  get proprietary_price_window() { return t('common.cells_baseline_4'); },
});

function applyClientSecretMask(text, { preserveDataUri = false } = {}) {
  const res = sharedRedactionCore.redactText(String(text ?? ''), {
    mode: 'chat',
    includePii: true,
    includeT2: true,
    includeHostPaths: false,
    preserveDataUri: preserveDataUri === true,
    contextualIdCardFallback: true,
  });
  const credMask = t('common.redact_credential');
  const normalizePlaceholder = val => String(val ?? '').replaceAll('[REDACTED_KEY]', credMask);
  return {
    maskedText: normalizePlaceholder(res.maskedText),
    reasons: Array.isArray(res.reasons) ? res.reasons : [],
    hits: Array.isArray(res.hits)
      ? res.hits.map(h => (h && typeof h === 'object' && typeof h.maskedSnippet === 'string'
          ? { ...h, maskedSnippet: normalizePlaceholder(h.maskedSnippet) }
          : h))
      : [],
  };
}

function isClientYearOrDocNum(fullText, matchIndex, rawNumStr) {
  const cleanNumStr = rawNumStr.replace(/,/g, '');
  if (/^\d{4}$/.test(cleanNumStr)) {
    const intVal = Number.parseInt(cleanNumStr, 10);
    if (intVal >= 1900 && intVal <= 2099) return true;
  }
  const beforeChar = matchIndex > 0 ? fullText[matchIndex - 1] : '';
  const afterChar = matchIndex + rawNumStr.length < fullText.length ? fullText[matchIndex + rawNumStr.length] : '';
  if (beforeChar === '-' || beforeChar === '_' || beforeChar === '#' || afterChar === '-' || afterChar === '_') {
    return true;
  }
  return false;
}

function detectClientProprietaryPriceWindow(text) {
  const src = String(text ?? '');
  let hit = false;
  let masked = src;
  const replacements = [];
  CLIENT_PRICE_KW_RE.lastIndex = 0;
  let kwMatch;
  while ((kwMatch = CLIENT_PRICE_KW_RE.exec(src)) !== null) {
    const winStart = Math.max(0, kwMatch.index - 24);
    const winEnd = Math.min(src.length, kwMatch.index + kwMatch[0].length + 24);
    const windowStr = src.slice(winStart, winEnd);
    const numRe = /(?<![A-Za-z0-9_*-])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{4,}(?:\.\d+)?)(?![A-Za-z0-9_*-])/g;
    let numMatch;
    while ((numMatch = numRe.exec(windowStr)) !== null) {
      const absIdx = winStart + numMatch.index;
      const rawNum = numMatch[0];
      if (isClientYearOrDocNum(src, absIdx, rawNum)) continue;
      hit = true;
      replacements.push({ start: absIdx, end: absIdx + rawNum.length });
    }
  }
  CLIENT_PRICE_KW_RE.lastIndex = 0;

  if (replacements.length > 0) {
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
      masked = t('common.masked_slice_0_merged_i_start_redact_masked_slice_merged_i_end', {
        slice: masked.slice(0, merged[i].start),
        slice_2: masked.slice(merged[i].end),
      });
    }
  }
  return { hit, maskedText: masked };
}

function parseClientTableRowCells(line, delim) {
  const trimmed = String(line ?? '').trim();
  if (delim === '|') {
    if (!trimmed.includes('|')) return null;
    const cells = splitMarkdownTableCells(trimmed);
    return cells.length >= 2 ? cells : null;
  }
  return line.includes(delim) ? line.split(delim).map(c => c.trim()) : null;
}

function isLikelyClientHeaderRow(cells, delim, hasSepRow, lines, headerIdx) {
  if (!Array.isArray(cells) || cells.length < 2) return false;
  if (delim === '|') {
    if (hasSepRow) return true;
    const hdrTrim = String(lines[headerIdx] || '').trim();
    return hdrTrim.startsWith('|') && hdrTrim.endsWith('|');
  }
  if (delim === ',') {
    const looksLikeShortHeader = cells.every(c => c.length > 0 && c.length <= 24 && !/[\/\\。；;！？!?]/.test(c));
    return looksLikeShortHeader || cells.some(c => CLIENT_SENSITIVE_HEADER_RE.test(c));
  }
  return true;
}

function inspectClientStructuredTables(text, extraMaskedColKeys = null) {
  const lines = String(text ?? '').split(/\r?\n/);
  const sensitiveColumns = [];
  const allTableColumns = [];
  const maskedLines = [...lines];
  let hasSensitiveTable = false;
  const isPipeSepRow = ln => /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(ln.trim());
  const selectedSet = extraMaskedColKeys instanceof Set ? extraMaskedColKeys : null;

  for (const delim of ['|', '\t', ',']) {
    let i = 0;
    while (i < lines.length) {
      const cells = parseClientTableRowCells(lines[i], delim);
      if (!cells || cells.length < 2) {
        i += 1;
        continue;
      }
      const nextIsPipeSep = delim === '|' && i + 1 < lines.length && isPipeSepRow(lines[i + 1]);
      if (!isLikelyClientHeaderRow(cells, delim, nextIsPipeSep, lines, i)) {
        i += 1;
        continue;
      }
      const colsForHeader = cells.map((colName, colIndex) => {
        const key = `${delim}:${colIndex}:${colName}`;
        const sensByHeader = Boolean(colName && CLIENT_SENSITIVE_HEADER_RE.test(colName));
        const activeMask = selectedSet ? selectedSet.has(key) : sensByHeader;
        return { key, colIndex, colName: colName || t('common.column_default_label', { index: colIndex + 1 }), sensByHeader, activeMask };
      });
      const hasDefaultSens = colsForHeader.some(c => c.sensByHeader);
      const hasActiveMask = colsForHeader.some(c => c.activeMask);
      let dataRowCount = 0;
      let j = i + 1;
      const pendingRows = [];
      while (j < lines.length) {
        const rowLine = lines[j];
        if (!rowLine.trim()) break;
        if (delim === '|' && isPipeSepRow(rowLine)) {
          j += 1;
          continue;
        }
        const rowCells = parseClientTableRowCells(rowLine, delim);
        if (!rowCells || rowCells.length !== cells.length) break;
        if (delim === '|' && !nextIsPipeSep) {
          const rt = rowLine.trim();
          if (!rt.startsWith('|') || !rt.endsWith('|')) break;
        }
        dataRowCount += 1;
        pendingRows.push({ lineIdx: j, rowCells });
        j += 1;
      }
      if (dataRowCount >= 1) {
        for (const colMeta of colsForHeader) {
          if (!allTableColumns.some(existing => existing.key === colMeta.key)) {
            allTableColumns.push(colMeta);
          }
          if (colMeta.sensByHeader && !sensitiveColumns.some(existing => existing.key === colMeta.key)) {
            sensitiveColumns.push(colMeta);
          }
        }
        if (hasDefaultSens) hasSensitiveTable = true;
        if (hasActiveMask) {
          for (const pr of pendingRows) {
            const nextCells = [...pr.rowCells];
            for (const colMeta of colsForHeader) {
              if (colMeta.activeMask && colMeta.colIndex < nextCells.length && nextCells[colMeta.colIndex]) {
                nextCells[colMeta.colIndex] = t('common.redact_field');
              }
            }
            maskedLines[pr.lineIdx] = delim === '|' ? `| ${nextCells.join(' | ')} |` : nextCells.join(delim);
          }
        }
        i = j;
      } else {
        i += 1;
      }
    }
  }

  return {
    hasSensitiveTable,
    sensitiveColumns,
    allTableColumns,
    maskedText: maskedLines.join('\n'),
  };
}

export function inspectClientChatSensitivity(text, extraMaskedColKeys = null) {
  const raw = String(text ?? '');
  const { maskedText: secretMasked, reasons: secretReasons, hits: secretHits } = applyClientSecretMask(raw);
  const tableScan = inspectClientStructuredTables(secretMasked, extraMaskedColKeys);
  const priceWindow = detectClientProprietaryPriceWindow(tableScan.maskedText);

  const reasons = [...secretReasons];
  const hits = [...secretHits];
  if (tableScan.hasSensitiveTable) {
    reasons.push('public_sensitive_table');
    hits.push({ tier: 'T2', rule: 'public_sensitive_table', maskedSnippet: t('common.redact_field') });
  }
  if (priceWindow.hit) {
    reasons.push('proprietary_price_window');
    hits.push({ tier: 'T2', rule: 'proprietary_price_window', maskedSnippet: t('common.redact_field') });
  }
  const uniqueReasons = [...new Set(reasons)];

  return {
    intercepted: uniqueReasons.length > 0,
    reasons: uniqueReasons,
    reasonLabels: uniqueReasons.map(r => CLIENT_REASON_LABELS[r] || t('common.protect_sensitive')),
    hits,
    maskedText: priceWindow.maskedText,
    tableColumns: tableScan.allTableColumns,
    sensitiveColumns: tableScan.sensitiveColumns,
  };
}

export function sanitizeHtmlSrcdocForPreview(htmlText) {
  const raw = String(htmlText ?? '');
  if (!raw) return '';
  const stripped = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<meta\b(?=[^>]*\bhttp-equiv\s*=\s*(?:"\s*refresh\s*"|'\s*refresh\s*'|refresh\b))[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(\s(?:href|src|action|formaction|xlink:href|data|poster)\s*=\s*)(?:"[\s\u0000-\u001f]*javascript:[^"]*"|'[\s\u0000-\u001f]*javascript:[^']*'|[\s\u0000-\u001f]*javascript:[^\s>]+)/gi, '$1"#"');
  const { maskedText } = applyClientSecretMask(stripped, { preserveDataUri: true });
  return detectClientProprietaryPriceWindow(maskedText).maskedText;
}
