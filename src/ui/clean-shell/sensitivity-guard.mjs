// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture



const CLIENT_SENSITIVE_HEADER_RE = /(?:薪资|工资|奖金|绩效|年薪|身份证|护照|银行卡|卡号|账号|底价|成本价|采购价|返点|毛利|佣金|手机号|电话|salary|payroll|id_card|idcard|bank_card|cost_price|rebate|floor_price)/i;
const CLIENT_ID_CARD_RE = /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b|\b[1-9]\d{7}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}\b/g;
const CLIENT_BANK_CARD_RE = /\b(?:62|4\d|5[1-5])\d{14,17}\b/g;
const CLIENT_MOBILE_RE = /\b1[3-9]\d{9}\b/g;
const CLIENT_PEM_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const CLIENT_CONN_STR_RE = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^\s'"<>]+/gi;
const CLIENT_KNOWN_SECRET_RE = /(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{14,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)/g;
const CLIENT_SK_SECRET_RE = /\bsk-(?:proj|ant|svcacct|live|test)-[A-Za-z0-9_-]{12,}\b|\bsk-(?=[A-Za-z0-9_-]*(?:\d|[A-Z]|_))[A-Za-z0-9_-]{12,}\b|\bsk-[A-Za-z0-9]{12,}\b/g;
const CLIENT_NONSTANDARD_PREFIX_RE = /\b([a-z][a-z0-9]{1,15}(?:[_-][a-z0-9]{1,12}){0,2}[_-])([A-Za-z0-9_=-]{16,})\b/g;
const CLIENT_ASSIGN_TOKEN_RE = /(^|[\s,{([;"'])([A-Za-z0-9_.-]{2,64})\s*([:=])\s*((?:Bearer|Basic|Token)\s+)?(['"]?)([A-Za-z0-9._~+/=-]{24,})\5/g;
const CLIENT_KEYWORD_TOKEN_RE = /(^|[\s,{([;"'])(secret|token|apikey|api_key|api-key|password|passwd|pwd|credential|auth(?:orization)?)\s+(['"]?)([A-Za-z0-9._~+/=-]{24,})\3/gi;
const CLIENT_BEARER_RE = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/gi;
const CLIENT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_HEX_DIGEST_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128})$/i;
const CLIENT_PRICE_KW_RE = /(?:底价|协议价|成本价|内部折扣|高管薪资|毛利)/g;

const CLIENT_REASON_LABELS = Object.freeze({
  pem_private_key: '私钥证书文本块',
  connection_string: '含认证凭据的服务连接串',
  secret_token: '密钥或访问令牌前缀特征',
  high_entropy_credential: '高熵疑似凭据或口令赋值',
  pii_id_card: '个人证件号码',
  pii_bank_card: '银行卡号',
  pii_mobile: '个人手机号码',
  public_sensitive_table: '含高敏表头的多行数据表格',
  proprietary_price_window: '商密价格口径及 4 位以上数值',
});

function computeClientShannonEntropy(str) {
  const s = String(str ?? '');
  if (!s.length) return 0;
  const counts = new Map();
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const cnt of counts.values()) {
    const p = cnt / s.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isClientNormalPathToken(tok) {
  if (!tok || !tok.includes('/')) return false;
  if (/^(?:\.{1,2}\/|\/(?:Users|home|var|tmp|etc|opt|usr|Volumes|Library|System|private)\/)/.test(tok)) return true;
  if (/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(tok)) {
    if (/\.(?:mjs|cjs|js|ts|jsx|tsx|json|ya?ml|md|txt|py|sh|css|html|svg|png|jpg|jpeg|xlsx|csv|pdf|xml|lock|log|bak)$/i.test(tok)) {
      return true;
    }
    const segs = tok.split('/').filter(Boolean);
    if (segs.length >= 2 && segs.every(s => /^[a-z0-9._-]+$/i.test(s) && !/[A-Z].*\d.*\d/.test(s))) {
      return true;
    }
  }
  return false;
}

function isClientExcludedCredential(candidate, keyName = '', preserveDataUri = false) {
  if (!candidate) return true;
  if (/^sha(?:256|512)$/i.test(String(keyName || '').trim())) return true;
  if (/^sha(?:256|512):/i.test(candidate)) return true;
  if (CLIENT_UUID_RE.test(candidate) || CLIENT_HEX_DIGEST_RE.test(candidate)) return true;
  if (isClientNormalPathToken(candidate)) return true;
  if (preserveDataUri && (/^base64,/i.test(candidate) || /^data:/i.test(candidate))) return true;
  return false;
}

function isClientNonStandardToken(fullToken, tail) {
  if (!fullToken || !tail) return false;
  if (CLIENT_UUID_RE.test(fullToken) || CLIENT_HEX_DIGEST_RE.test(fullToken)) return false;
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
  return computeClientShannonEntropy(tail) >= 3.5 || computeClientShannonEntropy(fullToken) >= 3.8;
}

function applyClientSecretMask(text, { preserveDataUri = false } = {}) {
  let out = String(text ?? '');
  const reasons = new Set();

  out = out.replace(CLIENT_PEM_KEY_RE, () => {
    reasons.add('pem_private_key');
    return '[已脱敏凭据]';
  });
  out = out.replace(CLIENT_CONN_STR_RE, () => {
    reasons.add('connection_string');
    return '[已脱敏凭据]';
  });
  out = out.replace(CLIENT_KNOWN_SECRET_RE, () => {
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });
  out = out.replace(CLIENT_SK_SECRET_RE, () => {
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });
  out = out.replace(CLIENT_ASSIGN_TOKEN_RE, (full, prefix, keyName, sep, authScheme, quote, candidate) => {
    if (isClientExcludedCredential(candidate, keyName, preserveDataUri)) return full;
    if (candidate.length >= 24 && computeClientShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return `${prefix}${keyName}${sep} ${authScheme || ''}${quote}[已脱敏凭据]${quote}`.replace(/\s{2,}/g, ' ');
    }
    return full;
  });
  out = out.replace(CLIENT_KEYWORD_TOKEN_RE, (full, prefix, keyName, quote, candidate) => {
    if (isClientExcludedCredential(candidate, keyName, preserveDataUri)) return full;
    if (candidate.length >= 24 && computeClientShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return `${prefix}${keyName} ${quote}[已脱敏凭据]${quote}`;
    }
    return full;
  });
  out = out.replace(CLIENT_BEARER_RE, (full, scheme, token) => {
    if (isClientExcludedCredential(token, '', preserveDataUri)) return full;
    if (token.length >= 16) {
      reasons.add('secret_token');
      return `${scheme} [已脱敏凭据]`;
    }
    return full;
  });
  out = out.replace(CLIENT_NONSTANDARD_PREFIX_RE, (full, _prefix, tail, offset, wholeStr) => {
    const before = wholeStr.slice(Math.max(0, offset - 8), offset);
    if (/sha(?:256|512):$/i.test(before)) return full;
    if (!isClientNonStandardToken(full, tail)) return full;
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });
  out = out.replace(CLIENT_ID_CARD_RE, m => {
    reasons.add('pii_id_card');
    return `${m.slice(0, 6)}********${m.slice(-4)}`;
  });
  out = out.replace(CLIENT_BANK_CARD_RE, m => {
    reasons.add('pii_bank_card');
    return `${m.slice(0, 6)}*********${m.slice(-4)}`;
  });
  out = out.replace(CLIENT_MOBILE_RE, m => {
    reasons.add('pii_mobile');
    return `${m.slice(0, 3)}****${m.slice(-4)}`;
  });

  return { maskedText: out, reasons: [...reasons] };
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
      masked = `${masked.slice(0, merged[i].start)}[已脱敏数值]${masked.slice(merged[i].end)}`;
    }
  }
  return { hit, maskedText: masked };
}

function parseClientTableRowCells(line, delim) {
  const t = String(line ?? '').trim();
  if (delim === '|') {
    if (!t.includes('|')) return null;
    const rawCells = t.split('|');
    if (t.startsWith('|')) rawCells.shift();
    if (t.endsWith('|')) rawCells.pop();
    return rawCells.length >= 2 ? rawCells.map(c => c.trim()) : null;
  }
  return line.includes(delim) ? line.split(delim).map(c => c.trim()) : null;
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
      const colsForHeader = cells.map((colName, colIndex) => {
        const key = `${delim}:${colIndex}:${colName}`;
        const sensByHeader = Boolean(colName && CLIENT_SENSITIVE_HEADER_RE.test(colName));
        const activeMask = selectedSet ? selectedSet.has(key) : sensByHeader;
        return { key, colIndex, colName: colName || `列${colIndex + 1}`, sensByHeader, activeMask };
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
        if (!rowCells || rowCells.length < 2) break;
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
                nextCells[colMeta.colIndex] = '[已脱敏字段]';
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
  const { maskedText: secretMasked, reasons: secretReasons } = applyClientSecretMask(raw);
  const tableScan = inspectClientStructuredTables(secretMasked, extraMaskedColKeys);
  const priceWindow = detectClientProprietaryPriceWindow(tableScan.maskedText);

  const reasons = [...secretReasons];
  if (tableScan.hasSensitiveTable) reasons.push('public_sensitive_table');
  if (priceWindow.hit) reasons.push('proprietary_price_window');
  const uniqueReasons = [...new Set(reasons)];

  return {
    intercepted: uniqueReasons.length > 0,
    reasons: uniqueReasons,
    reasonLabels: uniqueReasons.map(r => CLIENT_REASON_LABELS[r] || '疑似受保护敏感信息'),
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

function formatFriendlyCredentialError(rawMsg, { status = 0, code = '', probeStatus = '', fallback = '外部访问口令校验失败' } = {}) {
  const msg = String(rawMsg ?? '').trim();
  if (/api\s*key\s*mismatch|invalid_api_key|incorrect\s+api\s+key/i.test(msg)) {
    return '模型访问口令校验未通过（401 未授权），请核对登录状态或切换智能体';
  }
  if (!msg) {
    if (status === 401 || code === 'PROXY_UNAUTHORIZED' || probeStatus === 'auth_expired') {
      return '模型访问口令校验未通过（401 未授权），请核对登录状态或切换智能体';
    }
    if (status === 429 || code === 'QUOTA_EXHAUSTED' || probeStatus === 'quota_exhausted') {
      return '外部模型额度已耗尽（429），请切换智能体或稍后重试';
    }
    return fallback;
  }
  return msg;
}
