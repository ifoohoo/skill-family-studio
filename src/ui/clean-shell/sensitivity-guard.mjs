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

import { t } from '../../i18n.mjs';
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
  get pem_private_key() { return t('common.private_key_text'); },
  get connection_string() { return t('common.credential_connect'); },
  get secret_token() { return t('common.key_token'); },
  get high_entropy_credential() { return t('common.credential_token'); },
  get pii_id_card() { return t('common.count_unit'); },
  get pii_bank_card() { return t('common.row'); },
  get pii_mobile() { return t('common.count_unit_ui_2942'); },
  get public_sensitive_table() { return t('common.sensitive_row_data_table'); },
  get proprietary_price_window() { return t('common.cells_baseline_4'); },
});
export const CLIENT_IDENTIFIER_EXEMPTION_POLICY = Object.freeze({
  exactSensitiveWords: Object.freeze(['pat', 'sig', 'dsn', 'ak', 'sk', 'pk', 'iv', 'pin', 'otp', 'key', 'pass', 'auth', 'cred', 'salt', 'seed', 'cert']),
  substrSensitiveRoots: Object.freeze(['token', 'secret', 'passwd', 'password', 'pwd', 'jwt', 'totp', 'csrf', 'credential', 'cookie', 'bearer', 'private', 'webhook', 'access', 'client', 'session', 'nonce', 'oauth', 'refresh', 'encrypt', 'signing', 'signature', 'hmac', 'digest', 'cipher', 'mnemonic', 'passphrase']),
  compoundKeyPrefixes: Object.freeze(['api', 'app', 'auth', 'pass', 'secret', 'access', 'signing', 'priv', 'pub', 'ssh', 'tls', 'ssl', 'gpg', 'enc', 'master', 'root', 'host', 'user', 'client', 'session', 'hmac']),
  maxArtifactIdLength: 64, minDottedSegments: 2, maxDottedSegments: 5,
  wordEntropyMinLen: 12, wordEntropyThreshold: 3.7,
  shortMemberEntropyMinLen: 10, shortMemberEntropyThreshold: 3.6, shortMemberMaxUpperLen: 12,
  segmentEntropyMinLen: 16, segmentEntropyThreshold: 4.3,
  minVowelAlphaLen: 5, minVowelRatio: 0.2, maxConsecutiveConsonants: 5,
  snakeMinAvgLen: 3.0, snakeMaxShortRatio: 0.35, camelMinAvgLen: 3.5, camelMaxShortRatio: 0.35,
  memberMidMinAvgLen: 3.0, memberMidMaxShortRatio: 0.40, memberTinyMaxWords: 2, memberTinyMinAvgLen: 2.0,
});

const CLIENT_EXACT_SENSITIVE_SET = new Set(CLIENT_IDENTIFIER_EXEMPTION_POLICY.exactSensitiveWords);
const CLIENT_COMPOUND_KEY_TOKENS = CLIENT_IDENTIFIER_EXEMPTION_POLICY.compoundKeyPrefixes.map(p => `${p}key`);
const CLIENT_ARTIFACT_ID_KEY_RE = /^(?:id|code|uid|target|customid|spec|specid|req|reqid|requirement|des|design|e2e|e2eid|us|story|scenario|prd|adr|dec|decision|feat|scen|scn|s|task|idea|ver|chg|tc|artifact|artifactid|targetref)$/i;
const CLIENT_STRICT_ARTIFACT_ID_RE = /^(?:D-ARCH|SPEC|REQ|E2E|DES|US|PRD|ADR|DEC|FEAT|SCEN|SCN|S|TASK|TC|IDEA|VER|CHG)-[A-Z0-9]{1,20}(?:-[A-Z0-9]{1,20}){0,6}$/;
const CLIENT_MAX_ARTIFACT_ID_LENGTH = 64;
const CLIENT_EMBEDDED_CRED_RE = /(?:AKIA|ASIA)[0-9A-Z]{16}|(?:gh[pousr]_|github_pat_|glpat-|AIza|xox[baprs]-|npm_|pypi-|hf_|sk-)/i;
const CLIENT_ARTIFACT_RIGHT_RE = /^[\r\n\s,;)\]}]$/;
const CLIENT_SOURCE_RIGHT_RE = /^[\r\n\s(){}[\],;?]$/;
const CLIENT_CODE_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const CLIENT_ALNUM_A_RE = /[A-Za-z]\d+[A-Za-z]\d+/;
const CLIENT_ALNUM_B_RE = /\d+[A-Za-z]\d+[A-Za-z]/;
const CLIENT_SNAKE_UPPER_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const CLIENT_SNAKE_LOWER_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const CLIENT_SNAKE_PART_RE = /^(?:[A-Za-z]+\d{0,4}|\d{1,4})$/;
const CLIENT_WORD_SPLIT_RE = /(?:[A-Z]+(?:\d{1,4}(?=[A-Z]|$)|(?=[A-Z][a-z]|$))|[A-Z]?[a-z]+\d{0,4})/g;
const CLIENT_VOWEL_RE = /[aeiouyAEIOUY]/;
const CLIENT_VOWEL_GLOBAL_RE = /[aeiouyAEIOUY]/g;
const CLIENT_UPPER_DIGITS_RE = /^[A-Z0-9]+$/;
const CLIENT_SHORT_UPPER_ACRONYM_RE = /^[A-Z]{2,4}(?:\d{1,4})?$/;
const CLIENT_CONSECUTIVE_CONSONANTS_RE = new RegExp(`[bcdfghjklmnpqrstvwxz]{${CLIENT_IDENTIFIER_EXEMPTION_POLICY.maxConsecutiveConsonants + 1},}`, 'i');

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

function isClientSensitiveKeyName(keyName) {
  const raw = String(keyName ?? '').trim();
  if (!raw) return true;
  const words = raw
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
    .map(s => s.toLowerCase());
  const lowerWhole = raw.toLowerCase();
  for (const w of words) {
    if (CLIENT_EXACT_SENSITIVE_SET.has(w)) return true;
    if (CLIENT_COMPOUND_KEY_TOKENS.some(ck => w.includes(ck))) return true;
    if (CLIENT_IDENTIFIER_EXEMPTION_POLICY.substrSensitiveRoots.some(r => w.includes(r))) return true;
  }
  if (CLIENT_COMPOUND_KEY_TOKENS.some(ck => lowerWhole.includes(ck))) return true;
  if (CLIENT_IDENTIFIER_EXEMPTION_POLICY.substrSensitiveRoots.some(r => lowerWhole.includes(r))) return true;
  return false;
}

function checkClientVowelAndConsonants(words) {
  const P = CLIENT_IDENTIFIER_EXEMPTION_POLICY;
  let alphaTotal = 0;
  let vowelTotal = 0;
  let nonAcronymAlphaTotal = 0;
  let nonAcronymVowelTotal = 0;
  for (const w of words) {
    const alpha = w.replace(/\d+$/, '');
    const matches = alpha.match(CLIENT_VOWEL_GLOBAL_RE);
    const vCount = matches ? matches.length : 0;
    if (alpha.length >= P.minVowelAlphaLen && vCount === 0) return false;
    if (CLIENT_CONSECUTIVE_CONSONANTS_RE.test(alpha)) return false;
    alphaTotal += alpha.length;
    vowelTotal += vCount;
    if (!CLIENT_SHORT_UPPER_ACRONYM_RE.test(w)) {
      nonAcronymAlphaTotal += alpha.length;
      nonAcronymVowelTotal += vCount;
    }
  }
  if (nonAcronymAlphaTotal >= P.minVowelAlphaLen) {
    if ((nonAcronymVowelTotal / nonAcronymAlphaTotal) < P.minVowelRatio) return false;
  } else if (alphaTotal >= P.minVowelAlphaLen && (vowelTotal / alphaTotal) < P.minVowelRatio) {
    return false;
  }
  return true;
}

function isClientCanonicalCodeIdentifier(seg, isMember, computeEntropy) {
  const P = CLIENT_IDENTIFIER_EXEMPTION_POLICY;
  if (!seg || seg.startsWith('eyJ') || !CLIENT_CODE_IDENT_RE.test(seg)) return false;
  if (CLIENT_ALNUM_A_RE.test(seg) || CLIENT_ALNUM_B_RE.test(seg)) return false;
  const core = seg.replace(/^[_$]+/, '');
  if (!core) return false;
  if (core.includes('_')) {
    if (seg.includes('$')) return false;
    if (!CLIENT_SNAKE_UPPER_RE.test(core) && !CLIENT_SNAKE_LOWER_RE.test(core)) return false;
    const parts = core.split('_');
    let totalLen = 0;
    let shortCount = 0;
    for (const p of parts) {
      if (!CLIENT_SNAKE_PART_RE.test(p)) return false;
      if (p.length >= P.wordEntropyMinLen && computeEntropy(p) >= P.wordEntropyThreshold) return false;
      totalLen += p.length;
      if (p.length <= 2) shortCount += 1;
    }
    if ((totalLen / parts.length) < P.snakeMinAvgLen || (shortCount / parts.length) > P.snakeMaxShortRatio) return false;
    if (!checkClientVowelAndConsonants(parts)) return false;
    if (seg.length >= P.segmentEntropyMinLen && computeEntropy(seg) >= P.segmentEntropyThreshold) return false;
    return true;
  }
  const words = core.match(CLIENT_WORD_SPLIT_RE);
  if (!words || words.join('') !== core) return false;
  let totalLen = 0;
  let shortCount = 0;
  let hasMeaningfulWord = false;
  for (const w of words) {
    if (w.length >= P.wordEntropyMinLen && computeEntropy(w) >= P.wordEntropyThreshold) return false;
    totalLen += w.length;
    if (w.length <= 2) shortCount += 1;
    const alpha = w.replace(/\d+$/, '');
    if (alpha.length >= 4 && CLIENT_VOWEL_RE.test(alpha)) hasMeaningfulWord = true;
  }
  if (!checkClientVowelAndConsonants(words)) return false;
  const avgLen = totalLen / words.length;
  const shortRatio = shortCount / words.length;
  if (isMember && seg.length < P.segmentEntropyMinLen) {
    if (words.length === 1) {
      if (CLIENT_UPPER_DIGITS_RE.test(core) && core.length > P.shortMemberMaxUpperLen) return false;
      if (core.length >= P.shortMemberEntropyMinLen && computeEntropy(core) >= P.shortMemberEntropyThreshold) return false;
    }
    if (seg.length < 8) return words.length <= P.memberTinyMaxWords && avgLen >= P.memberTinyMinAvgLen;
    return avgLen >= P.memberMidMinAvgLen && shortRatio <= P.memberMidMaxShortRatio;
  }
  if (words.length < 2 || avgLen < P.camelMinAvgLen || shortRatio > P.camelMaxShortRatio) return false;
  if (!hasMeaningfulWord) return false;
  if (seg.length >= P.segmentEntropyMinLen && computeEntropy(seg) >= P.segmentEntropyThreshold) return false;
  return true;
}

export function isClientExemptArtifactIdAssignment({ keyName, candidate, quote, nextChar } = {}) {
  const trimmedKey = String(keyName ?? '').trim();
  const rawCandidate = String(candidate ?? '');
  const q = String(quote ?? '');
  const nc = String(nextChar ?? '');
  if (!CLIENT_ARTIFACT_ID_KEY_RE.test(trimmedKey)) return false;
  if (!rawCandidate || rawCandidate.length > CLIENT_IDENTIFIER_EXEMPTION_POLICY.maxArtifactIdLength || rawCandidate.length > CLIENT_MAX_ARTIFACT_ID_LENGTH) return false;
  if (!CLIENT_STRICT_ARTIFACT_ID_RE.test(rawCandidate) || CLIENT_EMBEDDED_CRED_RE.test(rawCandidate)) return false;
  if (!q) {
    if (nc !== '' && !CLIENT_ARTIFACT_RIGHT_RE.test(nc)) return false;
  } else if (q === '"' || q === "'") {
    if (rawCandidate.includes('\\')) return false;
  } else {
    return false;
  }
  return true;
}

export function isClientExemptSourceIdentifierAssignment({
  keyName, candidate, quote, authScheme, full, offset, wholeStr, computeEntropy = computeClientShannonEntropy,
} = {}) {
  if (quote || authScheme) return false;
  if (typeof wholeStr !== 'string' || typeof full !== 'string') return false;
  const cand = String(candidate ?? '');
  if (!cand || !full.endsWith(cand) || typeof computeEntropy !== 'function') return false;
  const nextChar = wholeStr.charAt(offset + full.length);
  if (nextChar !== '' && !CLIENT_SOURCE_RIGHT_RE.test(nextChar)) return false;
  if (isClientSensitiveKeyName(keyName)) return false;
  if (cand.includes('.')) {
    const segs = cand.split('.');
    if (segs.length < CLIENT_IDENTIFIER_EXEMPTION_POLICY.minDottedSegments || segs.length > CLIENT_IDENTIFIER_EXEMPTION_POLICY.maxDottedSegments) {
      return false;
    }
    return segs.every(s => isClientCanonicalCodeIdentifier(s, true, computeEntropy));
  }
  return isClientCanonicalCodeIdentifier(cand, false, computeEntropy);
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
    return t('common.redact_credential');
  });
  out = out.replace(CLIENT_CONN_STR_RE, () => {
    reasons.add('connection_string');
    return t('common.redact_credential');
  });
  out = out.replace(CLIENT_KNOWN_SECRET_RE, () => {
    reasons.add('secret_token');
    return t('common.redact_credential');
  });
  out = out.replace(CLIENT_SK_SECRET_RE, () => {
    reasons.add('secret_token');
    return t('common.redact_credential');
  });
  out = out.replace(CLIENT_ASSIGN_TOKEN_RE, (full, prefix, keyName, sep, authScheme, quote, candidate, offset, wholeStr) => {
    if (isClientExcludedCredential(candidate, keyName, preserveDataUri)) return full;
    const hasValidArtifactBound = typeof wholeStr === 'string'
      && typeof full === 'string'
      && (quote ? full.endsWith(quote) : full.endsWith(candidate));
    if (hasValidArtifactBound && isClientExemptArtifactIdAssignment({
      keyName,
      candidate,
      quote,
      nextChar: wholeStr.charAt(offset + full.length),
    })) {
      return full;
    }
    if (isClientExemptSourceIdentifierAssignment({
      keyName,
      candidate,
      quote,
      authScheme,
      full,
      offset,
      wholeStr,
      computeEntropy: computeClientShannonEntropy,
    })) {
      return full;
    }
    if (candidate.length >= 24 && computeClientShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return t('common.sensitive_credential_masked_line', { prefix: prefix, key_name: keyName, sep: sep, auth_scheme: authScheme || '', quote: quote }).replace(/\s{2,}/g, ' ');
    }
    return full;
  });
  out = out.replace(CLIENT_KEYWORD_TOKEN_RE, (full, prefix, keyName, quote, candidate) => {
    if (isClientExcludedCredential(candidate, keyName, preserveDataUri)) return full;
    if (candidate.length >= 24 && computeClientShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return t('common.prefix_keyname_quote_redact_credential_quote', { prefix: prefix, key_name: keyName, quote: quote, quote_2: quote });
    }
    return full;
  });
  out = out.replace(CLIENT_BEARER_RE, (full, scheme, token) => {
    if (isClientExcludedCredential(token, '', preserveDataUri)) return full;
    if (token.length >= 16) {
      reasons.add('secret_token');
      return t('common.scheme_redact_credential', { scheme: scheme });
    }
    return full;
  });
  out = out.replace(CLIENT_NONSTANDARD_PREFIX_RE, (full, _prefix, tail, offset, wholeStr) => {
    const before = wholeStr.slice(Math.max(0, offset - 8), offset);
    if (/sha(?:256|512):$/i.test(before)) return full;
    if (!isClientNonStandardToken(full, tail)) return full;
    reasons.add('secret_token');
    return t('common.redact_credential');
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
      masked = t('common.masked_slice_0_merged_i_start_redact_masked_slice_merged_i_end', { slice: masked.slice(0, merged[i].start), slice_2: masked.slice(merged[i].end) });
    }
  }
  return { hit, maskedText: masked };
}

function parseClientTableRowCells(line, delim) {
  const trimmed = String(line ?? '').trim();
  if (delim === '|') {
    if (!trimmed.includes('|')) return null;
    const rawCells = trimmed.split('|');
    if (trimmed.startsWith('|')) rawCells.shift();
    if (trimmed.endsWith('|')) rawCells.pop();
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
    reasonLabels: uniqueReasons.map(r => CLIENT_REASON_LABELS[r] || t('common.protect_sensitive')),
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

function formatFriendlyCredentialError(rawMsg, { status = 0, code = '', probeStatus = '', fallback = t('common.token_verify_failed') } = {}) {
  const msg = String(rawMsg ?? '').trim();
  if (/api\s*key\s*mismatch|invalid_api_key|incorrect\s+api\s+key/i.test(msg)) {
    return t('common.model_token_check_failed_401_check_login_status_switch_agent');
  }
  if (!msg) {
    if (status === 401 || code === 'PROXY_UNAUTHORIZED' || probeStatus === 'auth_expired') {
      return t('common.model_token_check_failed_401_check_login_status_switch_agent');
    }
    if (status === 429 || code === 'QUOTA_EXHAUSTED' || probeStatus === 'quota_exhausted') {
      return t('common.model_429_switch_agent_retry');
    }
    return fallback;
  }
  return msg;
}
