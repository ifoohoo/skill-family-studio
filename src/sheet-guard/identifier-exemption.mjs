// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

// 制品 ID（IDEA-0061）与源码标识符赋值（IDEA-0063）独立豁免判定模块（纯标准库，无外部依赖）

export const IDENTIFIER_EXEMPTION_POLICY = Object.freeze({
  exactSensitiveWords: Object.freeze([
    'pat', 'sig', 'dsn', 'ak', 'sk', 'pk', 'iv', 'pin',
    'otp', 'key', 'pass', 'auth', 'cred', 'salt', 'seed', 'cert',
  ]),
  substrSensitiveRoots: Object.freeze([
    'token', 'secret', 'passwd', 'password', 'pwd', 'jwt', 'totp', 'csrf',
    'credential', 'cookie', 'bearer', 'private', 'webhook', 'access', 'client',
    'session', 'nonce', 'oauth', 'refresh', 'encrypt', 'signing', 'signature',
    'hmac', 'digest', 'cipher', 'mnemonic', 'passphrase',
  ]),
  compoundKeyPrefixes: Object.freeze([
    'api', 'app', 'auth', 'pass', 'secret', 'access', 'signing', 'priv',
    'pub', 'ssh', 'tls', 'ssl', 'gpg', 'enc', 'master', 'root', 'host',
    'user', 'client', 'session', 'hmac',
  ]),
  maxArtifactIdLength: 64,
  minDottedSegments: 2,
  maxDottedSegments: 5,
  wordEntropyMinLen: 12,
  wordEntropyThreshold: 3.7,
  shortMemberEntropyMinLen: 10,
  shortMemberEntropyThreshold: 3.6,
  shortMemberMaxUpperLen: 12,
  segmentEntropyMinLen: 16,
  segmentEntropyThreshold: 4.3,
  minVowelAlphaLen: 5,
  minVowelRatio: 0.2,
  maxConsecutiveConsonants: 5,
  snakeMinAvgLen: 3.0,
  snakeMaxShortRatio: 0.35,
  camelMinAvgLen: 3.5,
  camelMaxShortRatio: 0.35,
  memberMidMinAvgLen: 3.0,
  memberMidMaxShortRatio: 0.40,
  memberTinyMaxWords: 2,
  memberTinyMinAvgLen: 2.0,
});

const EXACT_SENSITIVE_SET = new Set(IDENTIFIER_EXEMPTION_POLICY.exactSensitiveWords);
const COMPOUND_KEY_TOKENS = IDENTIFIER_EXEMPTION_POLICY.compoundKeyPrefixes.map(p => `${p}key`);
const ARTIFACT_ID_KEY_NAME_RE = /^(?:id|code|uid|target|customid|spec|specid|req|reqid|requirement|des|design|e2e|e2eid|us|story|scenario|prd|adr|dec|decision|feat|scen|scn|s|task|idea|ver|chg|tc|artifact|artifactid|targetref)$/i;
const STRICT_ARTIFACT_ID_RE = /^(?:D-ARCH|SPEC|REQ|E2E|DES|US|PRD|ADR|DEC|FEAT|SCEN|SCN|S|TASK|TC|IDEA|VER|CHG)-[A-Z0-9]{1,20}(?:-[A-Z0-9]{1,20}){0,6}$/;
const MAX_ARTIFACT_ID_LENGTH = 64;
const EMBEDDED_CREDENTIAL_MARKER_RE = /(?:AKIA|ASIA)[0-9A-Z]{16}|(?:gh[pousr]_|github_pat_|glpat-|AIza|xox[baprs]-|npm_|pypi-|hf_|sk-)/i;
const ARTIFACT_RIGHT_BOUNDARY_RE = /^[\r\n\s,;)\]}]$/;
const SOURCE_RIGHT_BOUNDARY_RE = /^[\r\n\s(){}[\],;?]$/;
const CODE_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ALNUM_INTERLEAVE_A_RE = /[A-Za-z]\d+[A-Za-z]\d+/;
const ALNUM_INTERLEAVE_B_RE = /\d+[A-Za-z]\d+[A-Za-z]/;
const SNAKE_UPPER_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const SNAKE_LOWER_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const SNAKE_PART_RE = /^(?:[A-Za-z]+\d{0,4}|\d{1,4})$/;
const WORD_SPLIT_RE = /(?:[A-Z]+(?:\d{1,4}(?=[A-Z]|$)|(?=[A-Z][a-z]|$))|[A-Z]?[a-z]+\d{0,4})/g;
const VOWEL_RE = /[aeiouyAEIOUY]/;
const VOWEL_GLOBAL_RE = /[aeiouyAEIOUY]/g;
const UPPER_DIGITS_RE = /^[A-Z0-9]+$/;
const SHORT_UPPER_ACRONYM_RE = /^[A-Z]{2,4}(?:\d{1,4})?$/;
const CONSECUTIVE_CONSONANTS_RE = new RegExp(`[bcdfghjklmnpqrstvwxz]{${IDENTIFIER_EXEMPTION_POLICY.maxConsecutiveConsonants + 1},}`, 'i');

function isSensitiveKeyName(keyName) {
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
    if (EXACT_SENSITIVE_SET.has(w)) return true;
    if (COMPOUND_KEY_TOKENS.some(ck => w.includes(ck))) return true;
    if (IDENTIFIER_EXEMPTION_POLICY.substrSensitiveRoots.some(r => w.includes(r))) return true;
  }
  if (COMPOUND_KEY_TOKENS.some(ck => lowerWhole.includes(ck))) return true;
  if (IDENTIFIER_EXEMPTION_POLICY.substrSensitiveRoots.some(r => lowerWhole.includes(r))) return true;
  return false;
}

function checkVowelAndConsonants(words) {
  const P = IDENTIFIER_EXEMPTION_POLICY;
  let alphaTotal = 0;
  let vowelTotal = 0;
  let nonAcronymAlphaTotal = 0;
  let nonAcronymVowelTotal = 0;
  for (const w of words) {
    const alpha = w.replace(/\d+$/, '');
    const matches = alpha.match(VOWEL_GLOBAL_RE);
    const vCount = matches ? matches.length : 0;
    if (alpha.length >= P.minVowelAlphaLen && vCount === 0) return false;
    if (CONSECUTIVE_CONSONANTS_RE.test(alpha)) return false;
    alphaTotal += alpha.length;
    vowelTotal += vCount;
    if (!SHORT_UPPER_ACRONYM_RE.test(w)) {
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

function isCanonicalCodeIdentifier(seg, isMember, computeEntropy) {
  const P = IDENTIFIER_EXEMPTION_POLICY;
  if (!seg || seg.startsWith('eyJ') || !CODE_IDENT_RE.test(seg)) return false;
  if (ALNUM_INTERLEAVE_A_RE.test(seg) || ALNUM_INTERLEAVE_B_RE.test(seg)) return false;
  const core = seg.replace(/^[_$]+/, '');
  if (!core) return false;

  if (core.includes('_')) {
    if (seg.includes('$')) return false;
    if (!SNAKE_UPPER_RE.test(core) && !SNAKE_LOWER_RE.test(core)) return false;
    const parts = core.split('_');
    let totalLen = 0;
    let shortCount = 0;
    for (const p of parts) {
      if (!SNAKE_PART_RE.test(p)) return false;
      if (p.length >= P.wordEntropyMinLen && computeEntropy(p) >= P.wordEntropyThreshold) return false;
      totalLen += p.length;
      if (p.length <= 2) shortCount += 1;
    }
    if ((totalLen / parts.length) < P.snakeMinAvgLen || (shortCount / parts.length) > P.snakeMaxShortRatio) return false;
    if (!checkVowelAndConsonants(parts)) return false;
    if (seg.length >= P.segmentEntropyMinLen && computeEntropy(seg) >= P.segmentEntropyThreshold) return false;
    return true;
  }

  const words = core.match(WORD_SPLIT_RE);
  if (!words || words.join('') !== core) return false;
  let totalLen = 0;
  let shortCount = 0;
  let hasMeaningfulWord = false;
  for (const w of words) {
    if (w.length >= P.wordEntropyMinLen && computeEntropy(w) >= P.wordEntropyThreshold) return false;
    totalLen += w.length;
    if (w.length <= 2) shortCount += 1;
    const alpha = w.replace(/\d+$/, '');
    if (alpha.length >= 4 && VOWEL_RE.test(alpha)) hasMeaningfulWord = true;
  }
  if (!checkVowelAndConsonants(words)) return false;
  const avgLen = totalLen / words.length;
  const shortRatio = shortCount / words.length;

  if (isMember && seg.length < P.segmentEntropyMinLen) {
    if (words.length === 1) {
      if (UPPER_DIGITS_RE.test(core) && core.length > P.shortMemberMaxUpperLen) return false;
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

export function isExemptArtifactIdAssignment({ keyName, candidate, quote, nextChar } = {}) {
  const trimmedKey = String(keyName ?? '').trim();
  const rawCandidate = String(candidate ?? '');
  const q = String(quote ?? '');
  const nc = String(nextChar ?? '');
  if (!ARTIFACT_ID_KEY_NAME_RE.test(trimmedKey)) return false;
  if (!rawCandidate || rawCandidate.length > IDENTIFIER_EXEMPTION_POLICY.maxArtifactIdLength || rawCandidate.length > MAX_ARTIFACT_ID_LENGTH) return false;
  if (!STRICT_ARTIFACT_ID_RE.test(rawCandidate) || EMBEDDED_CREDENTIAL_MARKER_RE.test(rawCandidate)) return false;
  if (!q) {
    if (nc !== '' && !ARTIFACT_RIGHT_BOUNDARY_RE.test(nc)) return false;
  } else if (q === '"' || q === "'") {
    if (rawCandidate.includes('\\')) return false;
  } else {
    return false;
  }
  return true;
}

export function isExemptSourceIdentifierAssignment({
  keyName, candidate, quote, authScheme, full, offset, wholeStr, computeEntropy,
} = {}) {
  if (quote || authScheme) return false;
  if (typeof wholeStr !== 'string' || typeof full !== 'string') return false;
  const cand = String(candidate ?? '');
  if (!cand || !full.endsWith(cand) || typeof computeEntropy !== 'function') return false;
  const nextChar = wholeStr.charAt(offset + full.length);
  if (nextChar !== '' && !SOURCE_RIGHT_BOUNDARY_RE.test(nextChar)) return false;
  if (isSensitiveKeyName(keyName)) return false;
  if (cand.includes('.')) {
    const segs = cand.split('.');
    if (segs.length < IDENTIFIER_EXEMPTION_POLICY.minDottedSegments || segs.length > IDENTIFIER_EXEMPTION_POLICY.maxDottedSegments) {
      return false;
    }
    return segs.every(s => isCanonicalCodeIdentifier(s, true, computeEntropy));
  }
  return isCanonicalCodeIdentifier(cand, false, computeEntropy);
}
