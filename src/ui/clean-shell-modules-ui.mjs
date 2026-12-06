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

import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  humanizeModelLabel,
  humanizeReleaseLabel,
  stripLeadingMachineIdPrefix,
} from '../human-semantic-summary.mjs';
import { preserveScrollAndFocus } from './dom-preserve.mjs';
import {
  renderProfilesQaView,
  renderRemediationView,
  renderSlicesBoardView,
  renderSopReverseView,
} from './guided-workbench-ui.mjs';
import {
  classifyRunItemOutcome,
  normalizeRealTestSuite,
  renderRealOrchestrationSubTab,
  sanitizeRealInspectorCopy,
} from './overview-ui.mjs';
import {
  StreamingBlockRenderer,
  mountSanitizedMarkdown,
} from './rich-content-sanitized-mount.mjs';
import { mountSampleTrialPanel, mountStbReconciliationPanel } from './stb-ui.mjs';
import {
  createIdCodeNode,
  createResilientEventSource,
  createStatusBadgeNode,
  formatTestCaseDisplayId,
  stripUiEmoji,
} from './tri-shell-state.mjs';

function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', badgeOpts = {}) => createStatusBadgeNode(doc, text, tone, badgeOpts);
  const testBtn = (label, testId, cls, onClick, disabled = false) => {
    const b = mk('button', label, cls || 'st-btn');
    b.type = 'button';
    if (testId) b.setAttribute('data-testid', testId);
    b.disabled = Boolean(disabled);
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  };
  return { mk, badge, testBtn };
}

/**
 * 判定当前模块在右栏微观准出树中的全部断言是否均已达标（completed）
 */
export function areModuleExitAssertionsAllPassed(state, snap, opts, moduleId, fallbackReady = false) {
  const lp = opts?.lifecycleProgress || snap?.lifecycleProgress || state?.snap?.lifecycleProgress || null;
  const nodes = lp?.subpathTreesByModule?.[moduleId]?.nodes;
  if (Array.isArray(nodes) && nodes.length > 0) {
    return nodes.every(n => n && n.status === 'completed');
  }
  return Boolean(fallbackReady);
}

/**
 * 共享页面顶栏副标题与主次操作挂载原语（架构真源见 artifacts/design/design-studio-ui-architecture.md）。
 *
 * 契约要求（由 test/ui-v1-contract-dom.test.mjs 强制校验）：
 * 1. 所有在页面注册表中登记的 mountClean*Module 必须调用本原语渲染唯一无框内联副标题（data-testid="clean-page-inline-subtitle"），
 *    严禁重建独立卡片式顶部摘要横条；
 * 2. 当页签栏尾端槽位 #studioTabbarCtaSlot 可见时，本页操作按钮自动挂载进该槽位，避免主画布重复出现按钮；
 * 3. 仅当 exitAssertionsPassed === true（本页准出体检项全员达标）时才为主操作点亮实心 .st-btn-primary，
 *    未达标时自动降级为描边次级按钮，确保每屏最多 1 个实心强调色主按钮。
 */
export function renderCanonicalPageSummaryStrip(doc, {
  pageId,
  testId = null,
  conclusionText = '',
  statusTone = 'zinc',
  tone,
  metaBadges = [],
  primaryAction = null,
  secondaryActions = [],
  innerTestId = null,
  exitAssertionsPassed = false,
} = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const effectiveTone = tone || statusTone || 'zinc';
  const isExitReady = Boolean(exitAssertionsPassed);

  const sub = mk('div', null, 'st-page-inline-subtitle');
  sub.setAttribute('data-testid', testId || 'clean-page-inline-subtitle');
  sub.dataset.summaryReady = isExitReady ? '1' : '0';
  sub.setAttribute('data-summary-ready', isExitReady ? '1' : '0');
  if (pageId) sub.setAttribute('data-page-id', pageId);

  const left = mk('div', null, 'st-page-inline-subtitle-main');
  const dot = mk('span', null, `st-summary-dot is-${effectiveTone}`);
  dot.setAttribute('aria-hidden', 'true');
  const textEl = mk('p', conclusionText, 'st-page-inline-subtitle-text');
  left.append(dot, textEl);

  if (Array.isArray(metaBadges) && metaBadges.length > 0) {
    const metaRow = mk('span', null, 'st-page-inline-subtitle-meta');
    for (const mb of metaBadges) {
      if (mb && mb.label) metaRow.append(badge(mb.label, mb.tone || 'zinc'));
    }
    if ((metaRow.children?.length ?? metaRow.childNodes?.length ?? 0) > 0) {
      left.append(metaRow);
    }
  }
  sub.append(left);

  const validSecondary = (Array.isArray(secondaryActions) ? secondaryActions : []).filter(Boolean);
  let acts = null;
  if (validSecondary.length > 0 || primaryAction || innerTestId) {
    acts = mk('div', null, 'st-tabbar-cta-actions');
    if (innerTestId) acts.setAttribute('data-testid', innerTestId);
    for (const act of validSecondary) {
      const rawSecCls = act.className || 'st-btn st-btn-xs';
      const secCls = rawSecCls.includes('st-btn-xs') ? rawSecCls : `${rawSecCls} st-btn-xs`;
      const b = testBtn(act.label, act.testId || null, secCls, act.onClick, Boolean(act.disabled));
      if (act.id) b.id = act.id;
      if (act.title) b.title = act.title;
      acts.append(b);
    }
    if (primaryAction) {
      const pbCls = isExitReady
        ? 'st-btn st-btn-xs st-btn-primary'
        : (primaryAction.accentClass ? `st-btn st-btn-xs ${primaryAction.accentClass}` : 'st-btn st-btn-xs');
      const pb = testBtn(
        primaryAction.label,
        primaryAction.testId || null,
        pbCls,
        primaryAction.onClick,
        Boolean(primaryAction.disabled),
      );
      if (primaryAction.id) pb.id = primaryAction.id;
      if (primaryAction.title) pb.title = primaryAction.title;
      acts.append(pb);
    }
  }

  const tabbarEl = doc?.getElementById?.('studioModuleTabBar') || null;
  const tabbarSlot = doc?.getElementById?.('studioTabbarCtaSlot') || null;
  if (tabbarSlot) {
    tabbarSlot.replaceChildren();
  }
  const htmlEl = doc?.documentElement || null;
  const isEmbedDoc = htmlEl?.getAttribute?.('data-embed') === '1';
  const shellModeAttr = htmlEl?.getAttribute?.('data-shell-mode') || '';
  const tabbarVisible = Boolean(
    tabbarSlot
    && tabbarEl
    && !tabbarEl.hidden
    && !tabbarEl.classList?.contains?.('hidden')
    && !isEmbedDoc
    && (!shellModeAttr || shellModeAttr === 'clean'),
  );
  if (tabbarVisible) {
    if (acts) tabbarSlot.append(acts);
  } else if (acts) {
    sub.append(acts);
  }

  return sub;
}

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

function inspectClientChatSensitivity(text, extraMaskedColKeys = null) {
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

export function ensureCleanShellState(state) {
  if (!state._cleanShell) {
    state._cleanShell = {
      dialogue: {
        treeByRepo: {},
        treeLoadingByRepo: {},
        treeFilter: '',
        selectedPathByRepo: {},
        selectedFile: null,
        previewDismissedByRepo: {},
        previewAutoSelectedByRepo: {},
        previewByKey: {},
        previewLoadingKey: null,
        previewCollapsed: true,
        previewManualOpen: false,
        toolsExpanded: false,
        readinessExpanded: false,
        activeToolDrawer: null,
        handoffByRepo: {},
        handoffLoadingByRepo: {},
        sessionHydratedByRepo: {},
        sessionHydratingByRepo: {},
        activeSessionByRepo: {},
        clarifyDraftByRepo: {},
        clarifyEditsByRepo: {},
        clarifyErrorByRepo: {},
        clarifyBusyByRepo: {},
        distillBusy: false,
        distillTitle: '',
        sheetPreviewByPath: {},
        envRecheckBusy: false,
        credFormOpen: null,
        credProfileId: '',
        credBaseUrl: '',
        credModel: '',
        credLabel: '',
        credBindBusy: false,
        credBindError: null,
        credBindSuccess: null,
        credProbeBusy: false,
        credProbeMessage: null,
        redactionModal: null,
        blindEval: {
          casesByRepo: {},
          digestByRepo: {},
          loadingByRepo: {},
          sampleInput: '',
          title: '',
          verdict: 'block',
          isNumericRule: false,
          busy: false,
          error: null,
          lastRunByRepo: {},
        },
        thresholdModal: null,
        sheetGuard: {
          selectedPath: '',
          inspectRes: null,
          scanRes: null,
          surrogateRes: null,
          selectedSheets: [],
          loading: false,
          error: null,
        },
        turnsByRepo: {},
        composerText: '',
        streamingActive: false,
        activeRunId: null,
        activeSessionId: null,
        eventSource: null,
        mentionsOpen: false,
        mentionsItems: [],
        turnRenderers: new Map(),
      },
      requirements: {
        subView: 'ledger',
        dataByRepo: {},
        loadingByRepo: {},
        filterQuery: '',
        statusFilter: 'all',
        createFormOpen: false,
        draftForm: {
          title: '',
          quote: '',
          context: '',
          outcome: '',
          pendingQuestions: '',
          category: 'business',
        },
        dedupResult: null,
        dedupLoading: false,
        createError: null,
        createReadOnlyHandoff: null,
        createSaving: false,
        editingDispositionId: null,
        dispositionValue: 'retained',
        dispositionReason: '',
        dispositionMergeTarget: '',
        dispositionSaving: false,
        highlightedReqId: null,
        expandedQuotes: new Set(),
      },
      tests: {
        statusByRepo: {},
        loadingByRepo: {},
        statusByKey: {},
        loadingByKey: {},
        needsStatusRefresh: false,
        activeJobId: null,
        runningMode: null,
        runningTestFile: null,
        consoleLogs: [],
        runStatus: 'idle',
        exitCode: null,
        durationMs: null,
        singleRunResults: {},
        sampleTrialOpen: false,
        trialRunning: false,
        trialError: null,
        stbOpen: false,
        eventSource: null,
      },
      orchestration: {
        subView: 'topology',
      },
      graph: {
        initBusy: false,
      },
      release: {
        preflight: null,
        preflightLoaded: false,
        dryRunResult: null,
        dryRunBusy: false,
        packId: '',
        packVersion: '1.0.0',
        lockRules: true,
        skillpackBusy: false,
        skillpackResult: null,
        syncBusy: false,
        syncResult: null,
        selectedTrackByRepo: {},
        draftStartedSliceByRepo: {},
        draftBusy: false,
        draftError: null,
        draftEvalByRepo: {},
        lcByRepo: {},
        lcLoadingByRepo: {},
        feedbackImportOpen: false,
        feedbackReturnId: '',
        feedbackSampleId: '',
        feedbackTargetCat: '',
        feedbackReason: '',
        feedbackBusy: false,
      },
    };
  }
  const cs = state._cleanShell;
  cs.dialogue.sessionHydratedByRepo ??= {};
  cs.dialogue.sessionHydratingByRepo ??= {};
  cs.dialogue.activeSessionByRepo ??= {};
  cs.dialogue.clarifyDraftByRepo ??= {};
  cs.dialogue.clarifyEditsByRepo ??= {};
  cs.dialogue.clarifyErrorByRepo ??= {};
  cs.dialogue.clarifyBusyByRepo ??= {};
  cs.dialogue.sheetPreviewByPath ??= {};
  cs.dialogue.previewDismissedByRepo ??= {};
  cs.dialogue.previewAutoSelectedByRepo ??= {};
  cs.dialogue.previewManualOpen ??= false;
  cs.dialogue.toolsExpanded ??= false;
  cs.dialogue.readinessExpanded ??= false;
  cs.dialogue.treePrefixGroupOpenByRepo ??= {};
  if (!('selectedFile' in cs.dialogue)) cs.dialogue.selectedFile = null;
  if (!(cs.requirements.expandedQuotes instanceof Set)) {
    cs.requirements.expandedQuotes = new Set(Array.isArray(cs.requirements.expandedQuotes) ? cs.requirements.expandedQuotes : []);
  }
  cs.dialogue.blindEval ??= {
    casesByRepo: {},
    digestByRepo: {},
    loadingByRepo: {},
    sampleInput: '',
    title: '',
    verdict: 'block',
    isNumericRule: false,
    busy: false,
    error: null,
    lastRunByRepo: {},
  };
  cs.tests.statusByKey ??= {};
  cs.tests.loadingByKey ??= {};
  cs.tests.e2eFilterQuery ??= '';
  cs.graph ??= { initBusy: false };
  cs.release.selectedTrackByRepo ??= {};
  cs.release.draftStartedSliceByRepo ??= {};
  cs.release.draftEvalByRepo ??= {};
  cs.release.lcByRepo ??= {};
  cs.release.lcLoadingByRepo ??= {};
  return cs;
}

function formatTreeBaseName(name, maxLen = 34) {
  void maxLen;
  return String(name || '');
}

function readDialogueTreePref(dlg) {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage?.getItem === 'function') {
      const stored = localStorage.getItem('studio.dialogueTree.pref');
      if (stored === 'open' || stored === 'collapsed' || stored === 'auto') return stored;
    }
  } catch {}
  const mem = dlg?.treeCollapsePref;
  if (mem === 'open' || mem === 'collapsed' || mem === 'auto') return mem;
  return 'auto';
}

function writeDialogueTreePref(dlg, val) {
  if (dlg && typeof dlg === 'object') dlg.treeCollapsePref = val;
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage?.setItem === 'function') {
      localStorage.setItem('studio.dialogueTree.pref', val);
    }
  } catch {}
}

function extractNaturalTreePrefixes(rawTitle) {
  const s = String(rawTitle || '').trim();
  if (s.length < 8) return [];
  const out = new Set();
  const tryAdd = endIdx => {
    if (endIdx < 6 || endIdx > 32 || endIdx >= s.length) return;
    const rem = s.slice(endIdx).replace(/^[\s\-_：:/—|｜]+/, '').trim();
    if (rem.length >= 2) out.add(s.slice(0, endIdx));
  };
  const sepRe = /[\s\-_：:/—|｜】\]]/g;
  let m;
  while ((m = sepRe.exec(s)) !== null) {
    tryAdd(m.index + m[0].length);
  }
  const verRe = /v\d+(?:\.\d+)*\s*/gi;
  while ((m = verRe.exec(s)) !== null) {
    tryAdd(m.index + m[0].length);
  }
  return [...out];
}

function bucketTreeCategoryItemsBySharedPrefix(enrichedItems) {
  if (!Array.isArray(enrichedItems) || enrichedItems.length < 3) {
    return (enrichedItems || []).map(item => ({ type: 'single', item }));
  }
  const itemPrefixes = enrichedItems.map(it => extractNaturalTreePrefixes(it.humanName));
  const unassigned = new Set(enrichedItems.map((_, idx) => idx));
  const assignedByIdx = new Map();

  while (unassigned.size >= 3) {
    const counts = new Map();
    for (const idx of unassigned) {
      for (const p of itemPrefixes[idx]) {
        let bucket = counts.get(p);
        if (!bucket) {
          bucket = [];
          counts.set(p, bucket);
        }
        bucket.push(idx);
      }
    }
    const eligible = [];
    for (const [prefix, idxs] of counts.entries()) {
      if (idxs.length >= 3) eligible.push([prefix, idxs]);
    }
    if (eligible.length === 0) break;

    const nonStranding = eligible.filter(([prefix, idxs]) => {
      for (const [ancPrefix, ancIdxs] of eligible) {
        if (ancPrefix !== prefix && prefix.startsWith(ancPrefix)) {
          const diff = ancIdxs.length - idxs.length;
          if (diff > 0 && diff < 3) return false;
        }
      }
      return true;
    });
    const candidates = nonStranding.length > 0 ? nonStranding : eligible;
    candidates.sort((a, b) => {
      if (b[0].length !== a[0].length) return b[0].length - a[0].length;
      if (b[1].length !== a[1].length) return b[1].length - a[1].length;
      return a[1][0] - b[1][0];
    });

    const [bestPrefix, bestIdxs] = candidates[0];
    for (const idx of bestIdxs) {
      assignedByIdx.set(idx, bestPrefix);
      unassigned.delete(idx);
    }
  }

  const segments = [];
  const emitted = new Set();
  for (let i = 0; i < enrichedItems.length; i += 1) {
    if (emitted.has(i)) continue;
    const rawPrefix = assignedByIdx.get(i);
    if (!rawPrefix) {
      emitted.add(i);
      segments.push({ type: 'single', item: enrichedItems[i] });
      continue;
    }
    const groupItems = [];
    for (let j = i; j < enrichedItems.length; j += 1) {
      if (assignedByIdx.get(j) === rawPrefix) {
        emitted.add(j);
        groupItems.push(enrichedItems[j]);
      }
    }
    const prefixTrimmed = rawPrefix.replace(/[\s\-_：:/—|｜]+$/, '').trim() || rawPrefix.trim();
    segments.push({
      type: 'group',
      rawPrefix,
      prefixTrimmed,
      groupItems,
    });
  }
  return segments;
}

function resolveReqTargetDisplay(raw, snap) {
  if (raw && typeof raw === 'object') {
    const code = String(raw.code || raw.uid || '').trim();
    const title = String(raw.title || '').trim() || humanizeDocumentBaseTitle(raw.path || '', code) || code;
    const typeLabel = String(raw.typeLabel || '').trim() || '关联制品';
    return { uid: raw.uid || code, code, path: raw.path || '', title, typeLabel };
  }
  const s = String(raw || '').trim();
  const tailCode = s.includes(':') ? s.split(':').slice(1).join(':') : s;
  const hit = (snap?.nodes || []).find(n => n && (n.uid === s || n.code === s || n.code === tailCode || n.id === tailCode)) || null;
  if (hit) {
    const typeMap = {
      user_story: '用户故事',
      feature: '产品特性',
      spec: '实施规格',
      scenario: '验证场景',
      design: '架构设计',
      e2e_test: '端到端验证',
    };
    return {
      uid: hit.uid || s,
      code: hit.code || tailCode,
      path: hit.path || '',
      title: humanizeDocumentBaseTitle(hit.path || '', hit.title || '') || hit.title || tailCode,
      typeLabel: hit.typeLabel || typeMap[hit.type] || '关联制品',
    };
  }
  if (/^(?:scenario:)?S-\d+$/i.test(s)) {
    return { uid: s, code: tailCode.toUpperCase(), path: '', title: '业务验证场景', typeLabel: '验证场景' };
  }
  if (/^(?:feature:)?(?:STU|FEAT-?)\d+$/i.test(s)) {
    return { uid: s, code: tailCode.toUpperCase(), path: '', title: '产品功能特性', typeLabel: '产品特性' };
  }
  if (/^design-/i.test(tailCode)) {
    return { uid: s, code: tailCode, path: '', title: humanizeDocumentBaseTitle('', tailCode) || '系统架构设计', typeLabel: '架构设计' };
  }
  return { uid: s, code: tailCode, path: '', title: humanizeDocumentBaseTitle('', tailCode) || tailCode, typeLabel: '关联制品' };
}

function classifyRepoFile(entry) {
  const rel = String(entry?.relPath || entry?.path || entry?.name || '').trim();
  const ext = String(entry?.ext || (rel.includes('.') ? `.${rel.split('.').pop().toLowerCase()}` : '')).toLowerCase();
  const rawCat = String(entry?.category || '').trim();
  if (rawCat === 'doc' || rawCat === 'docs') return 'docs';
  if (rawCat === 'sheet' || rawCat === 'spreadsheets') return 'spreadsheets';
  if (rawCat === 'html' || rawCat === 'htmlReports') return 'htmlReports';
  if (rawCat === 'script' || rawCat === 'code') return 'code';
  if (rawCat === 'config' || rawCat === 'configs') return 'configs';
  if (ext === '.md' || ext === '.markdown' || ext === '.txt') return 'docs';
  if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm' || ext === '.csv') return 'spreadsheets';
  if (ext === '.html' || ext === '.htm') return 'htmlReports';
  if (['.mjs', '.js', '.ts', '.py', '.java', '.go', '.sh'].includes(ext)) return 'code';
  if (['.json', '.yaml', '.yml', '.toml'].includes(ext)) return 'configs';
  return 'other';
}

function finalizeNormalizedTreeEntries(list, snap) {
  const nodeByPath = new Map();
  for (const n of snap?.nodes || []) {
    if (n?.path && !nodeByPath.has(n.path)) nodeByPath.set(n.path, n);
  }
  const enriched = list.map(entry => {
    const hitNode = nodeByPath.get(entry.relPath) || null;
    const identity = describeDocumentIdentity(entry.relPath, entry.displayTitle || hitNode?.title || '');
    return {
      ...entry,
      displayTitle: entry.displayTitle || identity.title || entry.name,
      kindLabel: entry.kindLabel || identity.kindLabel,
      moduleArea: entry.moduleArea || identity.moduleArea,
      isCodeFileName: entry.isCodeFileName ?? identity.isCodeFileName,
    };
  });
  const disambig = computeDisambiguatedLabels(enriched, {
    getTitle: e => e.displayTitle || e.name,
    getId: e => e.relPath,
    getContextHint: e => extractPathDisambiguator(e.relPath, e.name),
  });
  return enriched.map((entry, idx) => ({
    ...entry,
    isColliding: Boolean(disambig[idx]?.isColliding),
    disambigSuffix: disambig[idx]?.disambigSuffix || '',
    fullLabel: disambig[idx]?.fullLabel || entry.displayTitle || entry.name,
  }));
}

function normalizeTreeEntries(treePayload, snap) {
  const rawList = treePayload?.files || treePayload?.entries || treePayload?.tree || treePayload?.items;
  if (Array.isArray(rawList) && rawList.length > 0) {
    const mapped = rawList.map(item => {
      if (typeof item === 'string') {
        const ext = item.includes('.') ? `.${item.split('.').pop().toLowerCase()}` : '';
        return { relPath: item, name: item.split('/').pop() || item, ext, category: classifyRepoFile({ relPath: item, ext }) };
      }
      const relPath = item.relPath || item.path || item.name || '';
      const name = item.name || relPath.split('/').pop() || relPath;
      const ext = item.ext || (relPath.includes('.') ? `.${relPath.split('.').pop().toLowerCase()}` : '');
      return {
        ...item,
        relPath,
        name,
        ext,
        category: classifyRepoFile({ ...item, relPath, ext }),
      };
    }).filter(x => x.relPath);
    return finalizeNormalizedTreeEntries(mapped, snap);
  }

  const out = [];
  const seen = new Set();
  const pushItem = (raw, cat) => {
    const relPath = typeof raw === 'string' ? raw : (raw?.relPath || raw?.path || raw?.name || '');
    if (!relPath || seen.has(relPath)) return;
    seen.add(relPath);
    const ext = relPath.includes('.') ? `.${relPath.split('.').pop().toLowerCase()}` : '';
    out.push({ relPath, name: relPath.split('/').pop() || relPath, ext, category: cat || classifyRepoFile({ relPath, ext }) });
  };
  const ov = snap?.unconfiguredOverview || {};
  for (const it of ov.docs || []) pushItem(it, 'docs');
  for (const it of ov.scripts || []) pushItem(it, 'code');
  for (const it of ov.spreadsheets || []) pushItem(it, 'spreadsheets');
  for (const it of ov.htmlReports || []) pushItem(it, 'htmlReports');
  for (const n of snap?.nodes || []) {
    if (n?.path) pushItem(n.path, classifyRepoFile({ relPath: n.path }));
  }
  return finalizeNormalizedTreeEntries(out, snap);
}

const TREE_CATEGORIES = Object.freeze([
  ['docs', '文档与规范'],
  ['spreadsheets', '数据表格'],
  ['code', '脚本与代码'],
  ['htmlReports', '报告与看板'],
  ['configs', '配置与数据契约'],
  ['other', '其他文件'],
]);

function pickDefaultPreviewPath(entries) {
  if (!entries.length) return '';
  const readme = entries.find(e => /^readme\.md$/i.test(e.name)) || entries.find(e => /readme/i.test(e.relPath));
  if (readme) return readme.relPath;
  const firstDoc = entries.find(e => e.category === 'docs');
  if (firstDoc) return firstDoc.relPath;
  const firstHtml = entries.find(e => e.category === 'htmlReports');
  if (firstHtml) return firstHtml.relPath;
  return entries[0].relPath;
}

function buildRepoMentionCandidates(entries, apiItems = []) {
  const out = [];
  const seen = new Set();
  for (const item of apiItems || []) {
    const relPath = item?.relPath || item?.path || item?.label || '';
    if (!relPath || seen.has(relPath)) continue;
    seen.add(relPath);
    const identity = describeDocumentIdentity(relPath, item.displayTitle || item.label || '');
    out.push({
      kind: item.kind || 'file',
      label: item.displayTitle || identity.title || item.label || relPath.split('/').pop() || relPath,
      displayTitle: item.displayTitle || identity.title || item.label || relPath,
      kindLabel: item.kindLabel || identity.kindLabel || item.badge || '项目文件',
      relPath,
      badge: item.kindLabel || item.badge || identity.kindLabel || '项目文件',
    });
  }
  for (const ent of entries || []) {
    if (!ent.relPath || seen.has(ent.relPath)) continue;
    seen.add(ent.relPath);
    out.push({
      kind: 'file',
      label: ent.displayTitle || ent.name || ent.relPath,
      displayTitle: ent.displayTitle || ent.name || ent.relPath,
      kindLabel: ent.kindLabel || '项目文件',
      relPath: ent.relPath,
      badge: ent.kindLabel || (ent.ext ? ent.ext.slice(1).toUpperCase() : '项目文件'),
    });
  }
  const disambig = computeDisambiguatedLabels(out, {
    getTitle: x => x.displayTitle || x.label,
    getId: x => x.relPath,
    getContextHint: x => extractPathDisambiguator(x.relPath, x.relPath),
  });
  return out.map((item, idx) => ({
    ...item,
    isColliding: Boolean(disambig[idx]?.isColliding),
    disambigSuffix: disambig[idx]?.disambigSuffix || '',
  }));
}

function insertTokenIntoComposer(textareaEl, dlgState, token) {
  const textToInsert = token.startsWith('@') ? `${token} ` : `@${token} `;
  if (!textareaEl) {
    dlgState.composerText = `${dlgState.composerText || ''}${textToInsert}`;
    return;
  }
  const cur = String(textareaEl.value ?? dlgState.composerText ?? '');
  const start = typeof textareaEl.selectionStart === 'number' ? textareaEl.selectionStart : cur.length;
  const end = typeof textareaEl.selectionEnd === 'number' ? textareaEl.selectionEnd : start;
  const nextVal = `${cur.slice(0, start)}${textToInsert}${cur.slice(end)}`;
  dlgState.composerText = nextVal;
  textareaEl.value = nextVal;
  const nextPos = start + textToInsert.length;
  try {
    textareaEl.focus({ preventScroll: true });
    textareaEl.setSelectionRange?.(nextPos, nextPos);
  } catch {}
}

const CLARIFY_DIM_META = Object.freeze([
  { id: 'C1', legacyId: 'D1', title: '本体边界', desc: '工具定位、输入输出与业务目标' },
  { id: 'C2', legacyId: 'D2', title: '输入事实', desc: '制度文件、代码依据或人工拍板出处' },
  { id: 'C3', legacyId: 'D3', title: '成功判据', desc: '受益对象、省工范围与业务效用' },
  { id: 'C4', legacyId: 'D4', title: '执行方法与红线', desc: '关键分支步骤、例外处置与错例拦截验收' },
]);

function readClarifyDimensionEntry(dimsObj, meta) {
  if (!dimsObj || typeof dimsObj !== 'object') return null;
  return dimsObj[meta.id] || dimsObj[meta.legacyId] || null;
}

function normalizeClarifyDimKey(rawId) {
  const s = String(rawId || '').trim().toUpperCase();
  if (s === 'D1' || s === 'C1') return 'C1';
  if (s === 'D2' || s === 'C2') return 'C2';
  if (s === 'D3' || s === 'C3') return 'C3';
  if (s === 'D4' || s === 'C4') return 'C4';
  return null;
}

const SUPPORTED_CLI_POOL = Object.freeze([
  { id: 'claude-code', short: 'Claude Code', installHint: '安装 Claude Code CLI 并执行 claude login 完成登录' },
  { id: 'codex', short: 'Codex', installHint: '安装 Codex CLI 并执行 codex login 完成登录' },
  { id: 'kimi-code', short: 'Kimi Code', installHint: '安装 Kimi Code CLI 并完成终端登录' },
  { id: 'deepseek-harness', short: 'DSH', installHint: '安装 DSH (dsh) CLI 并配置本地凭据' },
]);

function formatStudioHostLabel(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '自动 CLI';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DSH';
  return String(hostId);
}

function extractNumbersAndComparators(text) {
  const matches = String(text || '').match(/(?:>=|<=|>|<|≥|≤|不超过|不少于|大于|小于|至少|至多)?\s*\d+(?:\.\d+)?%?/g) || [];
  return [...new Set(matches.map(m => m.replace(/\s+/g, '')).filter(Boolean))];
}

function normalizeCleanSliceId(raw = '') {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'primary-slice';
}

function getRequiredUiPackForPreview(relPath, content = '') {
  const pathStr = String(relPath || '').toLowerCase();
  const ext = pathStr.includes('.') ? `.${pathStr.split('.').pop()}` : '';
  if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xls' || ext === '.csv') {
    return {
      packId: 'studio-pack-data-workbench',
      title: '大数据虚拟表格包',
      license: 'MIT',
      desc: '69 列双向虚拟分页与宽表增强浏览',
    };
  }
  if (['.mjs', '.js', '.ts', '.jsx', '.tsx', '.py', '.java', '.go', '.sh', '.json', '.yaml', '.yml', '.toml', '.css'].includes(ext)) {
    return {
      packId: 'studio-pack-code-and-diff',
      title: '代码高亮与 Diff 对比包',
      license: 'MIT / BSD-3-Clause',
      desc: '词法高亮与逐行结构对照',
    };
  }
  if ((ext === '.md' || ext === '.markdown') && /```(?:mermaid|math)\b|\$\$[\s\S]+?\$\$/i.test(String(content || ''))) {
    return {
      packId: 'studio-pack-diagram-and-math',
      title: '关系图谱与公式增强包',
      license: 'MIT',
      desc: '矢量拓扑图与离线数学公式渲染',
    };
  }
  return null;
}

function resolveEnvData(opts, state, dlg) {
  if (opts?.envState && opts.envState !== dlg._lastSeenOptsEnv) {
    dlg._lastSeenOptsEnv = opts.envState;
    dlg._activeEnvData = opts.envState;
  }
  const stateEnv = state?.env || state?.envState || null;
  if (stateEnv && stateEnv !== dlg._lastSeenStateEnv) {
    dlg._lastSeenStateEnv = stateEnv;
    dlg._activeEnvData = stateEnv;
  }
  if (dlg._envOverride && dlg._envOverride === dlg._activeEnvData) {
    return dlg._envOverride;
  }
  return dlg._activeEnvData || stateEnv || opts?.envState || dlg._envOverride || null;
}

function syncEnvDataOverride(state, dlg, opts, nextEnv) {
  if (!nextEnv || typeof nextEnv !== 'object') return;
  dlg._envOverrideBase = opts?.envState || null;
  dlg._envOverride = nextEnv;
  dlg._activeEnvData = nextEnv;
  dlg._lastSeenStateEnv = nextEnv;
  if (opts && typeof opts === 'object' && !Object.isFrozen(opts)) {
    try {
      opts.envState = nextEnv;
      dlg._lastSeenOptsEnv = nextEnv;
    } catch {}
  }
  if (state && typeof state === 'object') {
    state.env = nextEnv;
    state.envState = nextEnv;
    state._envMutationSeq = (Number(state._envMutationSeq) || 0) + 1;
  }
}

function extractErrorCodeAndStatus(err) {
  const status = Number(err?.status ?? err?.statusCode ?? err?.payload?.statusCode ?? 0) || 0;
  const code = String(err?.code || err?.payload?.code || '');
  return { status, code };
}

export function hydrateSessionTurnsFromPayload(sess) {
  const rawMsgs = Array.isArray(sess?.messages) ? sess.messages : [];
  const rawTurns = Array.isArray(sess?.turns) ? sess.turns : [];
  const pickTurnMeta = t => ({
    ...(t?.txnId ? { txnId: t.txnId } : {}),
    ...(t?.parentTxnId ? { parentTxnId: t.parentTxnId } : {}),
    ...(Array.isArray(t?.changes) ? { changes: t.changes } : {}),
    ...(Array.isArray(t?.fileDiffs) ? { fileDiffs: t.fileDiffs } : {}),
    ...(Array.isArray(t?.restoredDerivedFiles) ? { restoredDerivedFiles: t.restoredDerivedFiles } : {}),
    ...(t?.sourceMutationAlert ? { sourceMutationAlert: t.sourceMutationAlert } : {}),
    ...(t?.usage ? { usage: t.usage } : {}),
    ...(t?.stopReason ? { stopReason: t.stopReason } : {}),
    ...(t?.hostId ? { hostId: t.hostId } : {}),
    ...(t?.dispatchTier ? { dispatchTier: t.dispatchTier } : {}),
    ...(t?.aborted ? { aborted: true } : {}),
  });
  if (rawTurns.length > 0 && rawTurns[0] && ('role' in rawTurns[0] || 'text' in rawTurns[0] || 'content' in rawTurns[0])) {
    return rawTurns.map((t, idx) => ({
      id: t.id || `sess-t-${idx}`,
      role: t.role === 'user' ? 'user' : 'assistant',
      text: String(t.text ?? t.content ?? ''),
      thought: String(t.thought ?? t.thoughtText ?? ''),
      thoughtSeconds: String(t.thoughtSeconds || '0.3'),
      isStreaming: false,
      serverSessionId: sess?.sessionId || null,
      serverTurnIndex: idx,
      ...pickTurnMeta(t),
    }));
  }
  if (rawMsgs.length > 0) {
    return rawMsgs.map((m, idx) => ({
      id: m.id || `sess-m-${idx}`,
      role: m.role === 'user' ? 'user' : 'assistant',
      text: String(m.text ?? m.content ?? ''),
      thought: String(m.thought ?? m.thoughtText ?? ''),
      thoughtSeconds: String(m.thoughtSeconds || '0.3'),
      isStreaming: false,
      serverSessionId: sess?.sessionId || null,
      serverTurnIndex: idx,
      ...pickTurnMeta(m),
    }));
  }
  if (rawTurns.length > 0) {
    const out = [];
    rawTurns.forEach((t, idx) => {
      if (t?.prompt) {
        out.push({
          id: `${t.id || `sess-t-${idx}`}-u`,
          role: 'user',
          text: String(t.prompt),
          isStreaming: false,
          serverSessionId: sess?.sessionId || null,
          serverTurnIndex: idx,
        });
      }
      if (t?.assistantText || t?.reply || t?.thought || t?.thoughtText || t?.txnId || t?.stopReason === 'permission_denied') {
        out.push({
          id: `${t.id || `sess-t-${idx}`}-a`,
          role: 'assistant',
          text: String(t.assistantText ?? t.reply ?? ''),
          thought: String(t.thought ?? t.thoughtText ?? ''),
          thoughtSeconds: String(t.thoughtSeconds || '0.3'),
          isStreaming: false,
          serverSessionId: sess?.sessionId || null,
          serverTurnIndex: idx,
          ...pickTurnMeta(t),
        });
      }
    });
    return out;
  }
  return [];
}

function buildInlineUiPackBar(doc, packMeta, state, apiPost, onEnableUiPack, onToast, onRerender) {
  const { mk, testBtn } = createDom(doc);
  const pState = state?.v8?.uiPacks?.[packMeta.packId];
  if (pState && pState.installed === true && pState.enabled === true) return null;
  const bar = mk('div', null, 'inline-pack-bar');
  bar.setAttribute('data-testid', 'clean-inline-uipack-bar');
  bar.setAttribute('data-pack-id', packMeta.packId);
  bar.style.height = '36px';
  bar.style.minHeight = '36px';
  bar.style.maxHeight = '36px';
  const desc = mk('span', `${packMeta.title} | ${packMeta.license} | ${packMeta.desc}`, 'inline-pack-desc');
  const btn = testBtn('就地启用', 'clean-inline-uipack-enable-btn', 'st-btn st-btn-emerald st-btn-xs inline-pack-btn', async () => {
    btn.disabled = true;
    btn.textContent = '启用中…';
    try {
      if (typeof onEnableUiPack === 'function') {
        await onEnableUiPack(packMeta.packId);
      } else if (typeof apiPost === 'function') {
        await apiPost('/api/studio/ui-packs/install', {
          packId: packMeta.packId,
          version: pState?.version || '1.0.0',
          mode: 'online',
          enableAfterInstall: true,
        });
        if (state?.v8?.uiPacks?.[packMeta.packId]) {
          state.v8.uiPacks[packMeta.packId].installed = true;
          state.v8.uiPacks[packMeta.packId].enabled = true;
        }
        onToast?.(`已就地启用扩展组件「${packMeta.title}」`, { tone: 'emerald' });
      }
    } catch (err) {
      onToast?.(err?.message || '启用扩展组件失败', { tone: 'warn' });
    } finally {
      onRerender();
    }
  });
  bar.append(desc, btn);
  return bar;
}

function renderPreEntryReadinessCard(doc, { state, dlg, opts, apiPost, onToast, onRerender }) {
  const { mk, badge, testBtn } = createDom(doc);
  const envData = resolveEnvData(opts, state, dlg);
  const pre = envData?.preEntryReadiness || null;
  const cliHosts = Array.isArray(pre?.cliHosts)
    ? pre.cliHosts
    : (Array.isArray(envData?.availableHosts) ? envData.availableHosts : []);
  const availableCliHosts = (Array.isArray(pre?.availableCliHosts)
    ? pre.availableCliHosts
    : cliHosts.filter(h => h && (h.available || h.ready))).filter(h => h && (h.hostId || h.id));

  const hasAvailableCli = pre ? Boolean(pre.hasAvailableCli) : availableCliHosts.length > 0;
  const pluginClosure = pre?.pluginClosure || null;
  const isZeroEngine = !hasAvailableCli;
  const isMissingRequiredPlugins = pluginClosure?.status === 'missing_required';
  const isSingleCli = availableCliHosts.length === 1;
  const isAuthOrQuotaWarn = Boolean(pre?.degraded);
  const mustExpandReadiness = isZeroEngine || isAuthOrQuotaWarn;
  const isReadinessExpanded = mustExpandReadiness
    || (isMissingRequiredPlugins && !dlg.readinessUserCollapsed)
    || Boolean(dlg.readinessExpanded);
  const shouldShowReadiness = mustExpandReadiness || isMissingRequiredPlugins || Boolean(dlg.readinessExpanded);
  const canInstallOneClick = opts.writable !== false && !Boolean(opts.isReadOnlyConsumer) && typeof apiPost === 'function';

  const card = mk('section', null, `st-card st-wb-panel-card${isAuthOrQuotaWarn || isZeroEngine || isMissingRequiredPlugins ? ' is-warn' : ''}${!isReadinessExpanded ? ' is-compact' : ''}`);
  card.setAttribute('data-testid', 'clean-preentry-readiness-card');
  card.hidden = !shouldShowReadiness;

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(mk('strong', '环境与工作流扩展就绪检查'));
  if (isZeroEngine) {
    titleWrap.append(badge('未检测到可用本机 CLI', 'amber', { withDot: true }));
  } else if (isMissingRequiredPlugins) {
    const missCount = Number(pluginClosure?.requiredMissingCount || 0) + Number(pluginClosure?.companionMissingCount || 0);
    titleWrap.append(
      badge(`已连上 ${formatStudioHostLabel(pluginClosure?.hostId || availableCliHosts[0]?.hostId)}`, 'emerald', { withDot: true }),
      badge(`缺 ${missCount || 1} 项必装组件`, 'amber', { withDot: true }),
    );
  } else if (isAuthOrQuotaWarn) {
    titleWrap.append(badge('环境探查异常待核查', 'amber', { withDot: true }));
  } else if (isSingleCli) {
    titleWrap.append(badge(`已就绪 1 个智能体（${formatStudioHostLabel(availableCliHosts[0]?.hostId || availableCliHosts[0]?.id)}）`, 'indigo', { withDot: true }));
  } else {
    titleWrap.append(badge(`多智能体池就绪 (${availableCliHosts.length} 个可用)`, 'emerald', { withDot: true }));
  }

  const headBtns = mk('div', null, 'st-graph-controls');
  if (isReadinessExpanded) {
    headBtns.append(testBtn(
      dlg.envRecheckBusy ? '重检中…' : (isZeroEngine ? '↻ 重新检测本机 CLI' : '↻ 重新检测'),
      'clean-recheck-agents-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || dlg.envRecheckBusy) return;
        dlg.envRecheckBusy = true;
        onRerender();
        try {
          const res = await apiPost('/api/studio/agents/recheck', {});
          syncEnvDataOverride(state, dlg, opts, res);
          dlg.credProbeMessage = '已完成本机智能体与工作流扩展复检。';
          await opts.onRefreshEnvAndRail?.();
          onToast?.(dlg.credProbeMessage, { tone: 'emerald' });
        } catch (err) {
          dlg.credProbeMessage = err?.message || '重新检测环境失败';
          onToast?.(dlg.credProbeMessage, { tone: 'warn' });
        } finally {
          dlg.envRecheckBusy = false;
          onRerender();
        }
      },
      dlg.envRecheckBusy,
    ));
  }
  if (!mustExpandReadiness) {
    headBtns.append(testBtn(
      isMissingRequiredPlugins
        ? (isReadinessExpanded ? '暂不安装，先收起 ▴' : '展开缺件提醒与一键安装 ▾')
        : (isReadinessExpanded ? '收起设置 ▴' : '展开环境设置 ▾'),
      'clean-toggle-readiness-btn',
      'st-btn st-btn-xs',
      () => {
        if (isMissingRequiredPlugins) {
          const nextCollapsed = isReadinessExpanded;
          dlg.readinessUserCollapsed = nextCollapsed;
          if (nextCollapsed) dlg.readinessExpanded = false;
        } else {
          dlg.readinessExpanded = !isReadinessExpanded;
        }
        onRerender();
      },
    ));
  }
  head.append(titleWrap, headBtns);
  card.append(head);

  if (isReadinessExpanded && (isZeroEngine || isMissingRequiredPlugins)) {
    const instState = dlg.setupInstallState || {
      planLoading: false,
      plan: null,
      running: false,
      status: null,
      error: null,
      selectedCliId: 'claude-code',
    };
    dlg.setupInstallState = instState;
    const hasPendingConfirmPlan = Boolean(
      canInstallOneClick && instState.plan && !instState.running && Array.isArray(instState.plan.items) && instState.plan.items.length > 0,
    );

    const guide = mk('div', null, 'st-notice-banner is-warn st-env-cli-guide');
    guide.setAttribute('data-testid', isZeroEngine ? 'clean-zero-cli-guide' : 'clean-missing-plugins-guide');
    if (isZeroEngine) {
      guide.append(
        mk('strong', '未检测到可用本机 CLI（尚未发现已安装的智能体引擎）'),
        mk(
          'div',
          hasPendingConfirmPlan
            ? '请核对下方官方白名单与目标安装目录；经你确认后才会联网安装到本机命令目录，全程不修改当前项目文件夹内的任何文档与代码。'
            : '请先安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness 里的任意一个。你可点击下方「一键安装缺失组件」预览官方白名单与目标目录，经你确认后联网安装到本机命令目录，全程不修改当前项目文件夹内的任何文档与代码；装好后点「重新检测」即可开始使用。',
          'st-muted-xs',
        ),
      );
    } else {
      const hostLabel = formatStudioHostLabel(pluginClosure?.hostId || availableCliHosts[0]?.hostId);
      const missPlug = (pluginClosure?.plugins || []).filter(p => p.tier === 'required' && !p.ok);
      const missComp = (pluginClosure?.companionClis || []).filter(c => c.tier === 'required' && !c.available);
      const formatPlugMissingReason = reason => {
        if (reason === 'disabled') return '已安装但被禁用';
        if (reason === 'other_project_scope') return '仅安装在其他项目作用域';
        if (reason === 'broken_install_path') return '安装目录已失效';
        return '尚未安装';
      };
      guide.append(
        mk('strong', `已连上 ${hostLabel}，还缺少 ${missPlug.length + missComp.length} 项必装工作流组件`),
        mk(
          'div',
          hasPendingConfirmPlan
            ? '请核对下方官方白名单与目标安装目录；仅本次联网拉取至本机命令目录或智能体插件目录，全程不修改当前项目文件夹内的任何项目文件。'
            : '用于需求对齐与自动测试签收（点「一键安装缺失组件」先看清单再安装，绝不改动你的任何项目文件）。',
          'st-muted-xs',
        ),
      );
      if (!hasPendingConfirmPlan) {
        // 与 buildSetupInstallPlan 保持完全一致顺序：先配套命令行工具，再工作流扩展
        const missList = mk('div', null, 'st-setup-missing-list');
        for (const c of missComp) {
          const row = mk('div', `• 命令：${c.displayName}（未装）`, 'st-muted-xs');
          row.dataset.companionBin = c.bin;
          missList.append(row);
        }
        for (const p of missPlug) {
          const reasonShort = p.missingReason ? formatPlugMissingReason(p.missingReason) : '未装';
          const row = mk('div', `• 扩展：${p.displayName}（${reasonShort === '尚未安装' ? '未装' : reasonShort}）`, 'st-muted-xs');
          row.dataset.pluginId = p.pluginId;
          missList.append(row);
        }
        guide.append(missList);
      }
    }

    if (Array.isArray(pluginClosure?.runtimeNotes) && pluginClosure.runtimeNotes.length > 0) {
      for (const note of pluginClosure.runtimeNotes) {
        guide.append(mk('div', note, 'st-muted-xs'));
      }
    }

    // 底部默认折叠的离线/手动兜底入口（不在主画面突出“复制命令”）
    const fallbackSteps = Array.isArray(pluginClosure?.manualFallbackSteps) && pluginClosure.manualFallbackSteps.length > 0
      ? pluginClosure.manualFallbackSteps
      : SUPPORTED_CLI_POOL.map(item => `${item.short}：${item.installHint}`);
    let fbFoldEl = null;
    if (fallbackSteps.length > 0) {
      fbFoldEl = mk('details', null, 'st-setup-manual-fold');
      fbFoldEl.setAttribute('data-testid', 'setup-manual-fallback-fold');
      fbFoldEl.append(mk('summary', '离线或安装失败？查看手动方式'));
      for (const s of fallbackSteps) {
        fbFoldEl.append(mk('div', s, 'st-muted-xs'));
      }
    }

    // 受控一键安装主按钮 + 明示确认条 + 实时轮询进度
    if (canInstallOneClick) {
      if (!hasPendingConfirmPlan) {
        const actRow = mk('div', null, 'st-graph-controls st-setup-act-row');
        if (isZeroEngine) {
          const cliSel = mk('select', null, 'st-select');
          cliSel.style.maxWidth = '210px';
          cliSel.setAttribute('data-testid', 'setup-cli-choice-select');
          for (const [cid, lbl] of [['claude-code', 'Claude Code（一键安装）'], ['codex', 'Codex（一键安装）']]) {
            const o = mk('option', lbl);
            o.value = cid;
            if (instState.selectedCliId === cid) o.selected = true;
            cliSel.append(o);
          }
          cliSel.addEventListener('change', () => {
            instState.selectedCliId = cliSel.value;
            instState.plan = null;
            onRerender();
          });
          actRow.append(cliSel);
        }

        actRow.append(testBtn(
          instState.planLoading
            ? '正在生成安装清单…'
            : (instState.running ? '正在安装中…' : '一键安装缺失组件'),
          'setup-oneclick-install-btn',
          'st-btn st-btn-xs st-btn-install-cta',
          async () => {
            if (instState.planLoading || instState.running) return;
            instState.planLoading = true;
            instState.error = null;
            onRerender();
            try {
              const planRes = await apiPost('/api/studio/setup/install-plan', {
                selectedCliId: instState.selectedCliId,
              });
              if (planRes?.preEntryReadiness && envData) {
                syncEnvDataOverride(state, dlg, opts, {
                  ...envData,
                  preEntryReadiness: planRes.preEntryReadiness,
                });
              }
              if (Array.isArray(planRes?.items) && planRes.items.length > 0) {
                instState.plan = planRes;
              } else {
                instState.plan = null;
                await opts.onRefreshEnvAndRail?.();
                onToast?.(planRes?.summary || '必需组件已全部就绪，无需额外安装。', { tone: 'emerald' });
              }
            } catch (err) {
              instState.error = err?.message || '生成安装清单失败';
              onToast?.(instState.error, { tone: 'warn' });
            } finally {
              instState.planLoading = false;
              onRerender();
            }
          },
          instState.planLoading || instState.running,
        ));
        if (instState.running) {
          actRow.append(testBtn('取消安装', 'setup-install-abort-btn', 'st-btn st-btn-xs', async () => {
            try {
              const cRes = await apiPost('/api/studio/setup/install/cancel', {});
              instState.status = cRes;
              instState.running = false;
              onRerender();
            } catch (err) {
              instState.error = err?.message || '取消安装请求失败，请稍后重试';
              onToast?.(instState.error, { tone: 'warn' });
              onRerender();
            }
          }));
        }
        if (fbFoldEl) {
          actRow.append(fbFoldEl);
          fbFoldEl = null;
        }
        guide.append(actRow);
      }

      if (instState.error) {
        guide.append(mk('div', instState.error, 'st-guard-error'));
      }

      if (instState.plan && !instState.running && Array.isArray(instState.plan.items) && instState.plan.items.length > 0) {
        const confirmBox = mk('div', null, 'st-setup-confirm-strip');
        confirmBox.setAttribute('data-testid', 'setup-install-confirm-strip');
        confirmBox.append(mk('strong', '确认安装以下官方白名单组件（仅本次联网拉取）'));
        for (const item of instState.plan.items) {
          const r = mk('div', `• ${item.displayName}（来源：${item.sourceLabel}；目录：${item.targetSummary}）`, 'st-muted-xs');
          r.dataset.installItemId = item.itemId;
          confirmBox.append(r);
          if (item.postInstallNote) {
            confirmBox.append(mk('div', `提示：${item.postInstallNote}`, 'st-muted-xs'));
          }
        }
        const cBtns = mk('div', null, 'st-graph-controls');
        cBtns.append(
          testBtn('确认并开始安装', 'setup-install-confirm-btn', 'st-btn st-btn-xs st-btn-install-cta', async () => {
            if (instState.running) return;
            instState.running = true;
            instState.error = null;
            onRerender();
            try {
              const startRes = await apiPost('/api/studio/setup/install', {
                planDigest: instState.plan.planDigest,
                itemIds: instState.plan.items.map(it => it.itemId),
                hitlConfirmed: true,
              });
              instState.status = startRes;
              instState.plan = null;
              onRerender();

              const poll = async () => {
                for (let round = 0; round < 600; round += 1) {
                  await new Promise(r => setTimeout(r, 600));
                  const st = typeof opts.apiJson === 'function'
                    ? await opts.apiJson('/api/studio/setup/install/status', { cache: 'no-store' }).catch(() => null)
                    : null;
                  if (!st) break;
                  instState.status = st;
                  if (st.state !== 'running') {
                    instState.running = false;
                    if (st.state === 'succeeded') {
                      const rec = await apiPost('/api/studio/agents/recheck', {}).catch(() => null);
                      if (rec) syncEnvDataOverride(state, dlg, opts, rec);
                      await opts.onRefreshEnvAndRail?.();
                      onToast?.('缺失组件已全部安装并复检通过', { tone: 'emerald' });
                    } else if (st.state === 'failed') {
                      const failedItems = (st.items || []).filter(it => it.status === 'failed');
                      const firstReason = failedItems[0]?.errorMessage || failedItems[0]?.errorCode || '请展开下方手动方式或检查网络代理';
                      instState.error = `安装未全部成功（${failedItems.length} 项失败）：${firstReason}`;
                      onToast?.(instState.error, { tone: 'warn' });
                    }
                    onRerender();
                    return;
                  }
                  onRerender();
                }
                instState.running = false;
                onRerender();
              };
              void poll();
            } catch (err) {
              instState.running = false;
              instState.error = err?.message || '启动安装失败';
              onRerender();
            }
          }),
          testBtn('取消', 'setup-install-cancel-plan-btn', 'st-btn st-btn-xs', () => {
            instState.plan = null;
            onRerender();
          }),
        );
        confirmBox.append(cBtns);
        guide.append(confirmBox);
      }

      if (instState.status && Array.isArray(instState.status.items) && instState.status.items.length > 0) {
        const progBox = mk('div', null, 'st-setup-progress-list');
        progBox.setAttribute('data-testid', 'setup-install-progress');
        for (const it of instState.status.items) {
          const stLabel = it.status === 'succeeded'
            ? '已完成'
            : (it.status === 'running' ? '安装中…' : (it.status === 'failed' ? `失败：${it.errorMessage || it.errorCode || '请查看手动方式'}` : '排队中'));
          progBox.append(mk('div', `${it.displayName}：${stLabel}`, 'st-muted-xs'));
        }
        guide.append(progBox);
      }
    }

    if (fbFoldEl) {
      guide.append(fbFoldEl);
    }

    card.append(guide);
  } else if (isSingleCli && isReadinessExpanded) {
    card.append(mk(
      'div',
      '当前仅检测到 1 个可用智能体。同模型自审不计入独立审阅门禁，建议再安装第二个受支持智能体以支持异构独立复核。',
      'st-notice-banner is-warn',
    ));
  }

  if (isReadinessExpanded && availableCliHosts.length > 0 && (!isMissingRequiredPlugins || Boolean(dlg.readinessExpanded))) {
    const hostRow = mk('div', null, 'st-graph-controls');
    const hostLbl = mk('span', '默认主执行者：', 'st-muted-xs');
    const sel = mk('select', null, 'st-select');
    sel.style.maxWidth = '260px';
    sel.setAttribute('data-testid', 'clean-preferred-host-select');
    const currentPreferred = envData?.preferredHostId || 'auto';

    const autoOpt = mk('option', '自动优选可用 CLI');
    autoOpt.value = 'auto';
    if (currentPreferred === 'auto') autoOpt.selected = true;
    sel.append(autoOpt);

    for (const h of availableCliHosts) {
      const hid = h.hostId || h.id;
      if (!hid) continue;
      const opt = mk('option', `${h.label || h.name || formatStudioHostLabel(hid)}${h.version ? ` (${h.version})` : ''}`);
      opt.value = hid;
      if (currentPreferred === hid) opt.selected = true;
      sel.append(opt);
    }
    sel.value = currentPreferred;
    sel.addEventListener('change', async () => {
      if (typeof apiPost !== 'function') return;
      try {
        const res = await apiPost('/api/studio/env', { patch: { preferredHostId: sel.value } });
        syncEnvDataOverride(state, dlg, opts, res);
        await opts.onRefreshEnvAndRail?.();
        onToast?.(`已切换默认主执行 CLI 为 ${formatStudioHostLabel(sel.value)}`, { tone: 'emerald' });
      } catch (err) {
        onToast?.(err?.message || '切换默认主执行 CLI 失败', { tone: 'warn' });
      } finally {
        onRerender();
      }
    });
    hostRow.append(hostLbl, sel);
    card.append(hostRow);
  }

  if (isReadinessExpanded && dlg.credProbeMessage) {
    card.append(mk('div', dlg.credProbeMessage, isAuthOrQuotaWarn ? 'st-wb-inline-error' : 'st-muted-xs'));
  }

  return card;
}

function renderInlinePreviewDrawer(doc, {
  state,
  dlg,
  curRepoId,
  activePreviewPath,
  activePreviewTitle = '',
  suppressAutoPreview = false,
  apiPost,
  onEnableUiPack,
  onToast,
  loadFilePreview,
  loadSheetPage,
  getComposerEl,
  onRerender,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const isAutoOnlyHidden = Boolean(dlg.previewAutoSelectedByRepo?.[curRepoId] && dlg.previewCollapsed && !dlg.previewManualOpen);
  const isAutoSuppressed = Boolean((suppressAutoPreview || isAutoOnlyHidden) && dlg.previewAutoSelectedByRepo?.[curRepoId] && !dlg.previewManualOpen);
  const isPreviewExpanded = Boolean(activePreviewPath ? (!dlg.previewCollapsed && !isAutoSuppressed) : dlg.previewManualOpen);
  const shouldShowPreviewDrawer = Boolean((activePreviewPath && !isAutoSuppressed) || dlg.previewManualOpen);
  const drawer = mk('section', null, `st-wb-subcard clean-inline-preview-drawer${!isPreviewExpanded ? ' is-compact' : ''}`);
  drawer.setAttribute('data-testid', 'clean-inline-preview-drawer');
  drawer.hidden = !shouldShowPreviewDrawer;

  const pKey = `${curRepoId}::${activePreviewPath}`;
  const pData = activePreviewPath ? dlg.previewByKey[pKey] : null;
  const ext = activePreviewPath && activePreviewPath.includes('.')
    ? `.${activePreviewPath.split('.').pop().toLowerCase()}`
    : '';
  const isSpreadsheet = ext === '.xlsx' || ext === '.xlsm';

  const pHead = mk('div', null, 'st-focus-card-head');
  const titleRow = mk('div', null, 'st-graph-controls');
  const previewHumanTitle = activePreviewPath
    ? (activePreviewTitle || humanizeDocumentBaseTitle(activePreviewPath, pData?.title || '') || activePreviewPath)
    : '';
  const previewTitleEl = mk('strong', activePreviewPath ? `内联预览：${previewHumanTitle}` : '内联文件预览（点选左侧文件即可展开）');
  if (activePreviewPath) previewTitleEl.title = `文件路径：${activePreviewPath}`;
  titleRow.append(
    previewTitleEl,
    ...(isSpreadsheet ? [badge('流式表格分页', 'emerald')] : []),
  );
  const acts = mk('div', null, 'st-graph-controls');
  if (activePreviewPath) {
    acts.append(
      testBtn('@引用', 'dialogue-preview-cite-btn', 'st-btn st-btn-xs', () => {
        insertTokenIntoComposer(getComposerEl(), dlg, activePreviewPath);
      }),
      testBtn('刷新', 'dialogue-preview-refresh-btn', 'st-btn st-btn-xs', () => {
        delete dlg.previewByKey[pKey];
        if (isSpreadsheet) delete dlg.sheetPreviewByPath[pKey];
        loadFilePreview(activePreviewPath, { rerender: true });
        if (isSpreadsheet) loadSheetPage(activePreviewPath, 0, 20);
        onRerender();
      }),
    );
  }
  acts.append(testBtn(
    isPreviewExpanded ? '收起预览 ▴' : '展开预览 ▾',
    'dialogue-preview-close-btn',
    'st-btn st-btn-xs',
    () => {
      if (activePreviewPath) {
        dlg.previewCollapsed = !dlg.previewCollapsed;
      } else {
        dlg.previewManualOpen = !dlg.previewManualOpen;
      }
      onRerender();
    },
  ));
  if (activePreviewPath || isPreviewExpanded) {
    acts.append(testBtn(
      '关闭预览',
      'dialogue-preview-dismiss-btn',
      'st-btn st-btn-xs',
      () => {
        delete dlg.selectedPathByRepo[curRepoId];
        dlg.selectedFile = null;
        dlg.previewDismissedByRepo[curRepoId] = true;
        dlg.previewAutoSelectedByRepo[curRepoId] = false;
        dlg.previewCollapsed = true;
        dlg.previewManualOpen = false;
        onRerender();
      },
    ));
  }
  pHead.append(titleRow, acts);
  drawer.append(pHead);

  if (!isPreviewExpanded) {
    return drawer;
  }

  const previewBody = mk('div', null, 'clean-preview-scroll');
  previewBody.setAttribute('data-testid', 'dialogue-preview-pane');
  previewBody.setAttribute('data-preserve-scroll', 'dialogue-preview-scroll');
  let rawText = '';

  if (!activePreviewPath) {
    previewBody.append(mk('p', '从左侧目录树点选任意文件，即可在对话区内联展开只读预览（绝不挤压右侧进度树）。', 'st-muted-xs'));
  } else if (isSpreadsheet) {
    const sState = dlg.sheetPreviewByPath[pKey];
    if (!sState && typeof apiPost === 'function') {
      loadSheetPage(activePreviewPath, 0, 20);
    }
    if (!sState || sState.loading) {
      previewBody.append(mk('div', `正在流式分页读取工作表 ${activePreviewPath}…`, 'st-muted-xs'));
    } else if (sState.error) {
      previewBody.append(mk('div', sState.error, 'st-wb-inline-error'));
    } else if (sState.data) {
      const pg = sState.data;
      const totalRows = Number(pg.totalRows) || 0;
      const totalCols = Number(pg.totalCols) || (pg.columns?.length || 0);
      const offsetRow = Number(pg.offsetRow ?? sState.offsetRow) || 0;
      const pageSize = Number(pg.pageSize ?? sState.pageSize) || 20;
      const rows = Array.isArray(pg.rows) ? pg.rows : [];
      const cols = Array.isArray(pg.columns) ? pg.columns : [];
      const startRow = rows.length > 0 ? offsetRow + 1 : 0;
      const endRow = offsetRow + rows.length;

      const metaBar = mk('div', null, 'st-focus-card-head');
      metaBar.append(
        mk('span', `工作表：${pg.sheetName || 'Sheet1'} | 共 ${totalRows} 行 × ${totalCols} 列 | 当前第 ${startRow}–${endRow} 行`, 'st-muted-xs st-tabular'),
        (() => {
          const navBtns = mk('div', null, 'st-graph-controls');
          const atFirst = offsetRow <= 0 || sState.loading;
          const atEnd = offsetRow + pageSize >= totalRows || sState.loading;
          navBtns.append(
            testBtn('◀ 上一页', 'clean-sheet-prev-btn', 'st-btn st-btn-xs', () => {
              loadSheetPage(activePreviewPath, Math.max(0, offsetRow - pageSize), pageSize);
            }, atFirst),
            testBtn('下一页 ▶', 'clean-sheet-next-btn', 'st-btn st-btn-xs', () => {
              loadSheetPage(activePreviewPath, offsetRow + pageSize, pageSize);
            }, atEnd),
            testBtn('跳至末行', 'clean-sheet-last-page-btn', 'st-btn st-btn-xs', () => {
              const lastOffset = Math.max(0, totalRows - pageSize);
              loadSheetPage(activePreviewPath, lastOffset, pageSize);
            }, totalRows <= 0 || atEnd),
          );
          return navBtns;
        })(),
      );
      previewBody.append(metaBar);

      const tblWrap = mk('div', null, 'st-table-wrap');
      const tbl = mk('table', null, 'st-table');
      tbl.setAttribute('data-testid', 'clean-sheet-grid-table');
      const thead = mk('thead');
      const htr = mk('tr');
      htr.append(mk('th', '行号'));
      const colCount = cols.length > 0
        ? cols.length
        : (rows[0]?.cells?.length || 0);
      for (let ci = 0; ci < colCount; ci += 1) {
        const cMeta = cols[ci];
        const hLabel = cMeta ? `${cMeta.headerName || cMeta.colLetter || `列${ci + 1}`}${cMeta.sensitive ? '（高敏）' : ''}` : `列${ci + 1}`;
        htr.append(mk('th', hLabel));
      }
      thead.append(htr);
      const tbody = mk('tbody');
      if (rows.length === 0) {
        const tr = mk('tr');
        const td = mk('td', '当前分页暂无数据行。', 'st-muted-xs');
        td.colSpan = Math.max(1, colCount + 1);
        tr.append(td);
        tbody.append(tr);
      } else {
        for (const r of rows) {
          const tr = mk('tr');
          tr.append(mk('td', String(r.rowIndex ?? r.rowNum ?? ''), 'st-tabular'));
          const cells = Array.isArray(r.cells) ? r.cells : [];
          for (let ci = 0; ci < colCount; ci += 1) {
            tr.append(mk('td', cells[ci] !== undefined && cells[ci] !== null ? String(cells[ci]) : ''));
          }
          tbody.append(tr);
        }
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      previewBody.append(tblWrap);
    }
  } else if (dlg.previewLoadingKey === pKey || !pData) {
    previewBody.append(mk('p', `正在读取 ${activePreviewPath}…`, 'st-muted-xs'));
  } else if (!pData.ok) {
    previewBody.append(mk('div', pData.error || '暂时无法读取该文件内容。', 'st-muted-xs'));
  } else {
    rawText = String(pData.content ?? pData.markdown ?? '');
    if (pData.binary) {
      previewBody.append(
        mk('div', `二进制数据文件：${activePreviewPath}（体积 ${pData.sizeBytes ?? 0} 字节）`, 'st-muted-xs'),
        mk('div', '为保障工作区安全与隐私防泄密，请使用上方「表格隐私扫描与替身」按工作表勾选读取。', 'st-muted-xs'),
      );
    } else if (ext === '.html' || ext === '.htm' || pData.kind === 'html') {
      const frame = doc.createElement('iframe');
      frame.className = 'clean-preview-iframe';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.title = activePreviewPath;
      frame.srcdoc = sanitizeHtmlSrcdocForPreview(rawText);
      previewBody.append(frame);
    } else if (ext === '.md' || ext === '.markdown' || pData.kind === 'markdown') {
      const mdHost = mk('div', null, 'st-md-prose');
      mountSanitizedMarkdown(mdHost, rawText, { doc });
      previewBody.append(mdHost);
    } else {
      previewBody.append(mk('pre', rawText || '(空文件)', 'st-code-block'));
    }
    if (pData.truncated) {
      previewBody.append(mk('div', '提示：文件体积较大，已截断展示前置预览片段。', 'st-muted-xs'));
    }
  }

  drawer.append(previewBody);

  const reqPack = activePreviewPath ? getRequiredUiPackForPreview(activePreviewPath, rawText) : null;
  if (reqPack) {
    const packBar = buildInlineUiPackBar(doc, reqPack, state, apiPost, onEnableUiPack, onToast, onRerender);
    if (packBar) drawer.append(packBar);
  }
  return drawer;
}

function renderClarifyHealthBar(doc, {
  dlg,
  opts,
  curRepoId,
  writable,
  apiPost,
  onToast,
  onRerender,
  onSendQuickPrompt = null,
  onTriggerBuild = null,
  lpDimMap = null,
  confirmedDims: passedConfirmedDims = null,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const clarifyStateObj = dlg.clarifyStateByRepo?.[curRepoId] || null;
  const draft = clarifyStateObj?.clarify || dlg.clarifyDraftByRepo[curRepoId] || dlg.clarifyTreeDraft || null;
  const rawDims = draft?.dimensions || {};
  const lpDimReady = lpDimMap && lpDimMap.size > 0;
  const busy = Boolean(dlg.clarifyBusyByRepo[curRepoId]);
  const errMsg = dlg.clarifyErrorByRepo[curRepoId] || null;

  const confirmedDims = Number.isFinite(passedConfirmedDims)
    ? passedConfirmedDims
    : CLARIFY_DIM_META.filter(m => {
        const d = readClarifyDimensionEntry(rawDims, m);
        const ln = lpDimReady ? (lpDimMap.get(m.id) || lpDimMap.get(m.legacyId)) : null;
        return Boolean(d?.confirmed || d?.status === 'completed' || ln?.confirmed || ln?.status === 'completed');
      }).length;
  const allConfirmed = confirmedDims >= 4;

  const barWrap = mk('section', null, 'st-card st-wb-panel-card st-clarify-health-card');
  barWrap.setAttribute('data-testid', 'clean-clarify-health-bar');

  const head = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div', null, 'st-graph-controls');
  hLeft.append(
    mk('strong', '四维澄清体检'),
    badge(`已确认 ${confirmedDims}/4`, allConfirmed ? 'emerald' : 'indigo', { withDot: true }),
  );
  const hasClarifyActivity = Boolean(
    confirmedDims > 0
    || draft
    || CLARIFY_DIM_META.some(m => {
      const d = readClarifyDimensionEntry(rawDims, m);
      const ln = lpDimReady ? (lpDimMap.get(m.id) || lpDimMap.get(m.legacyId)) : null;
      return Boolean(
        d?.conclusion || d?.summary || d?.confirmed
        || d?.status === 'proposed' || d?.status === 'rework' || d?.status === 'completed'
        || ln?.status === 'proposed' || ln?.status === 'rework' || ln?.status === 'completed',
      );
    }),
  );
  const hRight = mk('div', null, 'st-graph-controls');
  if (hasClarifyActivity) {
    hRight.append(
      testBtn(
        '放弃本次澄清',
        'clean-dialogue-abandon-clarify-btn',
        'st-btn st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || busy || !writable) return;
          dlg.clarifyBusyByRepo[curRepoId] = true;
          dlg.clarifyErrorByRepo[curRepoId] = null;
          onRerender();
          try {
            await apiPost('/api/studio/explore/abandon-clarify', {
              repo: curRepoId,
              sessionId: dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || undefined,
            });
            dlg.clarifyDraftByRepo[curRepoId] = null;
            dlg.clarifyTreeDraft = null;
            if (dlg.clarifyStateByRepo) dlg.clarifyStateByRepo[curRepoId] = null;
            await opts.onRefreshEnvAndRail?.();
            onToast?.('已放弃本次澄清草稿（保留历史对话记录）', { tone: 'emerald' });
          } catch (err) {
            dlg.clarifyErrorByRepo[curRepoId] = err?.message || '放弃澄清草稿失败';
            onToast?.(dlg.clarifyErrorByRepo[curRepoId], { tone: 'warn' });
          } finally {
            dlg.clarifyBusyByRepo[curRepoId] = false;
            onRerender();
          }
        },
        busy || !writable,
      ),
    );
  }
  head.append(hLeft, hRight);
  barWrap.append(head);

  // 紧凑只读四维体检胶囊网格（严禁手填表单输入框）
  const pillsRow = mk('div', null, 'st-clarify-pills-grid');
  for (const meta of CLARIFY_DIM_META) {
    const srvDim = readClarifyDimensionEntry(rawDims, meta) || {};
    const lpNode = lpDimReady ? (lpDimMap.get(meta.id) || lpDimMap.get(meta.legacyId)) : null;
    const rawSt = String(srvDim.status || lpNode?.status || (srvDim.confirmed || lpNode?.confirmed ? 'completed' : 'pending')).toLowerCase();
    const st = ['completed', 'proposed', 'rework', 'pending'].includes(rawSt) ? rawSt : 'pending';
    const stTone = st === 'completed' ? 'emerald' : (st === 'proposed' ? 'indigo' : (st === 'rework' ? 'amber' : 'zinc'));
    const stLabel = st === 'completed' ? '已确认' : (st === 'proposed' ? '待拍板' : (st === 'rework' ? '需复核' : '待澄清'));
    const summaryText = String(srvDim.conclusion || srvDim.summary || lpNode?.conclusion || '').trim();

    const pill = mk('div', null, `st-clarify-pill is-${st}${dlg.focusedClarifyDimId === meta.id ? ' is-focused' : ''}`);
    pill.setAttribute('data-clarify-dim', meta.id);
    pill.setAttribute('data-clarify-status', st);
    pill.setAttribute('data-testid', `clean-clarify-pill-${meta.id}`);
    pill.dataset.dimId = meta.id;

    const pHead = mk('div', null, 'st-clarify-pill-head');
    pHead.append(
      mk('strong', meta.title, 'st-primary-title'),
      badge(stLabel, stTone, { withDot: true }),
    );
    pill.append(pHead);
    pill.append(mk('div', summaryText || meta.desc, 'st-muted-xs st-clarify-pill-summary'));

    if (st === 'rework' && srvDim.reworkReason) {
      pill.append(mk('div', srvDim.reworkReason, 'st-wb-inline-error'));
    }

    if (st === 'proposed' || st === 'rework') {
      const confirmBtn = testBtn(
        busy ? '确认中…' : '用户确认该维度',
        `clean-clarify-confirm-dim-${meta.id}`,
        'st-btn st-btn-emerald st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || busy || !writable) return;
          dlg.clarifyBusyByRepo[curRepoId] = true;
          dlg.clarifyErrorByRepo[curRepoId] = null;
          onRerender();
          try {
            const nextDims = { ...rawDims };
            nextDims[meta.id] = {
              ...srvDim,
              id: meta.id,
              title: meta.title,
              conclusion: summaryText || srvDim.conclusion || '',
              confirmed: true,
              reconfirm: st === 'rework',
            };
            const res = await apiPost('/api/studio/clarify-state', {
              repo: curRepoId,
              expectedVersion: clarifyStateObj?.version,
              clarifyDraft: { ...(draft || {}), dimensions: nextDims },
            });
            const nextClarify = res?.clarify || res?.clarifyTreeDraft || null;
            dlg.clarifyDraftByRepo[curRepoId] = nextClarify;
            dlg.clarifyTreeDraft = nextClarify;
            dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
            dlg.clarifyStateByRepo[curRepoId] = {
              ...(clarifyStateObj || {}),
              version: res?.version ?? clarifyStateObj?.version,
              clarify: nextClarify,
              state: res?.state || clarifyStateObj?.state,
            };
            await opts.onRefreshEnvAndRail?.();
            onToast?.(`已确认「${meta.title}」维度口径`, { tone: 'emerald' });
          } catch (err) {
            dlg.clarifyErrorByRepo[curRepoId] = err?.message || `确认「${meta.title}」维度失败`;
            onToast?.(dlg.clarifyErrorByRepo[curRepoId], { tone: 'warn' });
          } finally {
            dlg.clarifyBusyByRepo[curRepoId] = false;
            onRerender();
          }
        },
        busy || !writable,
      );
      pill.append(confirmBtn);
    }
    pillsRow.append(pill);
  }
  barWrap.append(pillsRow);

  // grill-me 单题追问快捷选项（标 data-dispatch="think"）
  const nextQuestion = clarifyStateObj?.state?.nextQuestion || draft?.nextQuestion || null;
  const quickOptions = Array.isArray(clarifyStateObj?.state?.quickOptions)
    ? clarifyStateObj.state.quickOptions
    : (Array.isArray(draft?.quickOptions) ? draft.quickOptions : []);
  if (nextQuestion || quickOptions.length > 0) {
    const qBox = mk('div', null, 'st-wb-subcard st-clarify-grill-box');
    qBox.setAttribute('data-testid', 'clean-clarify-grill-card');
    if (nextQuestion) {
      qBox.append(mk('div', `当前追问：${nextQuestion}`, 'st-primary-title'));
    }
    if (quickOptions.length > 0) {
      const optRow = mk('div', null, 'st-graph-controls');
      quickOptions.slice(0, 6).forEach((optText, idx) => {
        const label = typeof optText === 'string' ? optText : (optText?.label || optText?.text || '');
        if (!label) return;
        const optBtn = testBtn(
          label,
          `clean-clarify-quick-opt-${idx}`,
          'st-btn st-btn-xs',
          () => { void onSendQuickPrompt?.(label); },
          !writable || Boolean(dlg.streamingActive),
        );
        optBtn.setAttribute('data-dispatch', 'think');
        optRow.append(optBtn);
      });
      qBox.append(optRow);
    }
    barWrap.append(qBox);
  }

  // 四维就绪后展示人话拍板卡（保留 lockedUserEdits 红线数值防篡改锁 + 确认生成初版制品/样例试跑）
  const lockedEdits = clarifyStateObj?.state?.lockedUserEdits || draft?.lockedUserEdits || {};
  const c4Dim = readClarifyDimensionEntry(rawDims, CLARIFY_DIM_META[3]) || {};
  const redlineText = String(lockedEdits['redlines[0]']?.lockedText || c4Dim.conclusion || '').trim();
  if (allConfirmed || Object.keys(lockedEdits).length > 0) {
    const decCard = mk('div', null, 'st-wb-subcard st-clarify-decision-card');
    decCard.setAttribute('data-testid', 'clean-clarify-decision-card');
    const decHead = mk('div', null, 'st-focus-card-head');
    decHead.append(
      mk('strong', '人话拍板卡（红线数值防篡改保护已开启）'),
      badge(allConfirmed ? '四维已齐备，可生成初版' : '待补齐其余维度', allConfirmed ? 'emerald' : 'indigo'),
    );
    decCard.append(decHead);

    const redRow = mk('div', null, 'st-graph-controls');
    const redLabel = mk('span', '已锁定红线数值：', 'st-muted-xs');
    const redValText = redlineText || '已依据「执行方法与红线」口径锁定';
    const redBadge = badge(redValText, 'amber');
    redBadge.setAttribute('data-testid', 'clean-clarify-locked-redline-badge');
    redRow.append(redLabel, redBadge);
    const hasLockedRedline = Boolean(lockedEdits['redlines[0]'] || Object.keys(lockedEdits).length > 0);
    if (writable && typeof apiPost === 'function') {
      const lockBtn = testBtn(
        hasLockedRedline ? '重新核对并更新红线' : '锁定当前红线数值',
        'clean-clarify-lock-redline-btn',
        'st-btn st-btn-xs',
        async () => {
          const lockedText = redlineText || String(c4Dim.conclusion || '').trim();
          if (!lockedText) {
            onToast?.('请先通过对话明确「执行方法与红线」规则后再锁定数值', { tone: 'warn' });
            return;
          }
          const nextLocks = {
            ...lockedEdits,
            'redlines[0]': {
              fieldKey: 'redlines[0]',
              lockedText,
              lockedNumbersAndComparators: extractNumbersAndComparators(lockedText),
              lockedAt: new Date().toISOString(),
              source: 'user_inline_edit',
            },
          };
          try {
            const res = await apiPost('/api/studio/clarify-state', {
              repo: curRepoId,
              expectedVersion: clarifyStateObj?.version,
              clarifyDraft: draft || { dimensions: rawDims },
              lockedUserEdits: nextLocks,
            });
            dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
            dlg.clarifyStateByRepo[curRepoId] = {
              ...(clarifyStateObj || {}),
              version: res?.version ?? clarifyStateObj?.version,
              clarify: res?.clarify || draft,
              state: res?.state || { ...(clarifyStateObj?.state || {}), lockedUserEdits: nextLocks },
            };
            onToast?.('已写入 lockedUserEdits 红线数值防篡改锁', { tone: 'emerald' });
            onRerender();
          } catch (err) {
            onToast?.(err?.message || '写入红线防篡改锁失败', { tone: 'warn' });
          }
        },
        busy || !writable,
      );
      redRow.append(lockBtn);
    }
    decCard.append(redRow);

    const buildRow = mk('div', null, 'st-graph-controls');
    const buildBtn = testBtn(
      '确认生成初版制品 / 样例试跑',
      'clean-clarify-confirm-build-btn',
      'st-btn st-btn-emerald st-btn-xs',
      () => { void onTriggerBuild?.(); },
      !writable || Boolean(dlg.streamingActive),
    );
    buildBtn.setAttribute('data-dispatch', 'exec');
    buildRow.append(buildBtn);
    decCard.append(buildRow);
    barWrap.append(decCard);
  }

  if (errMsg) {
    barWrap.append(mk('div', errMsg, 'st-wb-inline-error'));
  }

  return barWrap;
}

function renderBlindEvalCard(doc, { state, dlg, opts, curRepoId, writable, apiJson, apiPost, onToast, onRerender }) {
  const { mk, badge, testBtn } = createDom(doc);
  const be = dlg.blindEval;
  const activeTrack = opts.lifecycleProgress?.activeTrack || state?.lifecycleProgress?.activeTrack || 'release';
  const activeSliceId = activeTrack === 'draft'
    ? (opts.lifecycleProgress?.activeSliceId || state?.lifecycleProgress?.activeSliceId || 'primary-slice')
    : null;

  if (!Object.hasOwn(be.casesByRepo, curRepoId)) {
    if (Array.isArray(state?.evalVaultCases) && state.evalVaultCases.length > 0) {
      be.casesByRepo[curRepoId] = state.evalVaultCases;
      be.digestByRepo[curRepoId] = state.evalVaultHumanOracleDigest || null;
    } else if (!be.loadingByRepo[curRepoId] && typeof apiJson === 'function') {
      be.loadingByRepo[curRepoId] = true;
      void apiJson(`/api/studio/state?repo=${encodeURIComponent(curRepoId)}&module=tests`)
        .then(stRes => {
          be.casesByRepo[curRepoId] = Array.isArray(stRes?.evalVaultCases) ? stRes.evalVaultCases : [];
          be.digestByRepo[curRepoId] = stRes?.evalVaultHumanOracleDigest || null;
          if (state && Array.isArray(stRes?.evalVaultCases)) {
            state.evalVaultCases = stRes.evalVaultCases;
          }
        })
        .catch(() => {
          be.casesByRepo[curRepoId] = Array.isArray(state?.evalVaultCases) ? state.evalVaultCases : [];
        })
        .finally(() => {
          be.loadingByRepo[curRepoId] = false;
          if ((state?.cleanTab === 'tests' || state?.cleanTab === 'dialogue') && state?.repoId === curRepoId) onRerender();
        });
    }
  }

  const cases = Array.isArray(be.casesByRepo[curRepoId])
    ? be.casesByRepo[curRepoId]
    : (Array.isArray(state?.evalVaultCases) ? state.evalVaultCases : []);
  const lastRun = be.lastRunByRepo[curRepoId] || null;
  const calibratedCount = cases.filter(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block').length;

  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'clean-blind-eval-card');

  const head = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div', null, 'st-graph-controls');
  hLeft.append(
    mk('strong', '单源人工定标盲测台'),
    badge(`已定标 ${calibratedCount}/${cases.length}`, cases.length > 0 && calibratedCount === cases.length ? 'emerald' : 'amber', { withDot: true }),
  );
  const runBtn = testBtn(
    be.busy ? '盲测运行中…' : '▶ 运行无小抄盲测',
    'clean-blind-run-btn',
    'st-btn st-btn-xs',
    async () => {
      if (typeof apiPost !== 'function' || be.busy || !writable) return;
      be.busy = true;
      be.error = null;
      onRerender();
      let shouldRefresh = false;
      let runToast = null;
      try {
        const res = await apiPost('/api/studio/blind-eval/run', {
          repo: curRepoId,
          ...(activeSliceId ? { sliceId: activeSliceId } : {}),
          ...(be.digestByRepo[curRepoId] ? { humanOracleDigest: be.digestByRepo[curRepoId] } : {}),
        });
        be.lastRunByRepo[curRepoId] = res;
        shouldRefresh = true;
        runToast = {
          msg: res?.passed
            ? `盲测全部通过 (${res?.latestScore?.passed ?? 0}/${res?.latestScore?.total ?? cases.length})`
            : '盲测存在未命中项，请核查偏差',
          tone: res?.passed ? 'emerald' : 'warn',
        };
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        if (status === 422 || code === 'THRESHOLD_METADATA_REQUIRED') {
          const missId = err?.payload?.caseIds?.[0] || null;
          const targetCase = (missId && cases.find(c => c.caseId === missId))
            || cases.find(c => c.ruleKind === 'numeric_threshold')
            || cases[0]
            || null;
          dlg.thresholdModal = {
            caseId: targetCase?.caseId || missId || null,
            caseItem: targetCase,
            sampleInput: targetCase?.sampleInput || targetCase?.redactedExcerpt || be.sampleInput || '',
            errorMessage: err?.message || '检测到数值规则缺少门槛配置，请补录标准值、比较符、单位与步长。',
            ruleThreshold: targetCase?.ruleThreshold !== undefined && targetCase?.ruleThreshold !== null ? String(targetCase.ruleThreshold) : '500',
            comparator: targetCase?.comparator || '<=',
            unit: targetCase?.unit || '元',
            delta: targetCase?.delta !== undefined && targetCase?.delta !== null ? String(targetCase.delta) : '1',
          };
          onToast?.(dlg.thresholdModal.errorMessage, { tone: 'warn' });
        } else {
          if (err?.payload?.evaluatedItems) be.lastRunByRepo[curRepoId] = err.payload;
          be.error = err?.message || '运行盲测失败';
          onToast?.(be.error, { tone: 'warn' });
        }
      } finally {
        be.busy = false;
        onRerender();
      }
      if (runToast) onToast?.(runToast.msg, { tone: runToast.tone });
      if (shouldRefresh) {
        const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
        await refreshRail?.();
      }
    },
    be.busy || !writable || cases.length === 0,
  );
  runBtn.title = cases.length === 0 ? '请先在下方录入至少 1 条盲测样本后再运行' : '运行单源无小抄盲测';
  head.append(hLeft, runBtn);
  card.append(head);

  // Add case bar
  const addBar = mk('div', null, 'st-graph-controls');
  const sampleInp = mk('input', null, 'st-input');
  sampleInp.type = 'text';
  sampleInp.style.flex = '1 1 240px';
  sampleInp.placeholder = '输入盲测样本内容（支持脱敏摘录或边界场景）…';
  sampleInp.value = be.sampleInput || '';
  sampleInp.disabled = !writable || be.busy;
  sampleInp.setAttribute('data-testid', 'clean-blind-sample-input');
  sampleInp.setAttribute('data-preserve-focus', 'clean-blind-sample-input');
  sampleInp.addEventListener('input', () => { be.sampleInput = sampleInp.value; });

  const verdictSel = mk('select', null, 'st-select');
  verdictSel.style.maxWidth = '120px';
  verdictSel.disabled = !writable || be.busy;
  for (const [vVal, vLbl] of [['block', '应拦下'], ['allow', '应放行']]) {
    const o = mk('option', vLbl);
    o.value = vVal;
    if ((be.verdict || 'block') === vVal) o.selected = true;
    verdictSel.append(o);
  }
  verdictSel.value = be.verdict || 'block';
  verdictSel.addEventListener('change', () => { be.verdict = verdictSel.value; });

  const numLbl = mk('label', null, 'st-wb-check-label');
  const numChk = mk('input');
  numChk.type = 'checkbox';
  numChk.checked = Boolean(be.isNumericRule);
  numChk.disabled = !writable || be.busy;
  numChk.addEventListener('change', () => { be.isNumericRule = numChk.checked; });
  numLbl.append(numChk, mk('span', '数值门槛规则'));

  const addBtn = testBtn(
    '＋ 新增定标用例',
    'clean-blind-add-case-btn',
    'st-btn st-btn-xs',
    async () => {
      if (typeof apiPost !== 'function' || be.busy || !writable) return;
      const sampleText = String(sampleInp.value ?? be.sampleInput ?? '').trim();
      if (!sampleText && !be.isNumericRule) {
        be.error = '请先输入盲测样本内容。';
        onRerender();
        return;
      }
      be.busy = true;
      be.error = null;
      onRerender();
      let shouldRefresh = false;
      try {
        const res = await apiPost('/api/studio/blind-eval/cases', {
          repo: curRepoId,
          ...(activeSliceId ? { sliceId: activeSliceId } : {}),
          title: be.title || sampleText.slice(0, 48) || '边界测试样本',
          sampleInput: sampleText,
          originalExcerpt: sampleText,
          redactedExcerpt: sampleText,
          humanExpectedVerdict: be.verdict || 'block',
          ...(be.isNumericRule ? { ruleKind: 'numeric_threshold' } : {}),
        });
        if (Array.isArray(res?.blindEvalItems)) {
          be.casesByRepo[curRepoId] = res.blindEvalItems;
          if (state) state.evalVaultCases = res.blindEvalItems;
        } else if (res?.record) {
          const nextList = [...cases, res.record];
          be.casesByRepo[curRepoId] = nextList;
          if (state) state.evalVaultCases = nextList;
        }
        if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
        be.sampleInput = '';
        sampleInp.value = '';
        shouldRefresh = true;
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        if (status === 422 || code === 'THRESHOLD_METADATA_REQUIRED') {
          dlg.thresholdModal = {
            caseId: null,
            caseItem: null,
            sampleInput: sampleText,
            errorMessage: err?.message || '该数值规则缺少门槛配置，请补录后保存。',
            ruleThreshold: '500',
            comparator: '<=',
            unit: '元',
            delta: '1',
          };
        } else {
          be.error = err?.message || '新增盲测用例失败';
          onToast?.(be.error, { tone: 'warn' });
        }
      } finally {
        be.busy = false;
        onRerender();
      }
      if (shouldRefresh) {
        onToast?.('已将新样本加入单源盲测题库', { tone: 'emerald' });
        const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
        await refreshRail?.();
      }
    },
    be.busy || !writable,
  );
  addBar.append(sampleInp, verdictSel, numLbl, addBtn);
  card.append(addBar);

  if (be.error) {
    card.append(mk('div', be.error, 'st-wb-inline-error'));
  }

  if (cases.length === 0) {
    card.append(mk('div', '当前题库暂无盲测样本，可在上方输入真实边界场景并点击「＋ 新增定标用例」。', 'st-muted-xs'));
  } else {
    const list = mk('div', null, 'st-eval-list');
    const blindDisambig = computeDisambiguatedLabels(cases, {
      getTitle: c => stripLeadingMachineIdPrefix(c.title || c.sampleInput || c.redactedExcerpt || '') || '待定标业务样本',
      getId: c => c.caseId || c.id || '',
      getContextHint: (_, idx) => `样本 ${idx + 1}`,
    });
    cases.forEach((c, cIdx) => {
      const cid = c.caseId || c.id || '';
      const dBlind = blindDisambig[cIdx];
      const sampleTitle = dBlind?.title || stripLeadingMachineIdPrefix(c.title || c.sampleInput || c.redactedExcerpt || '') || '待定标业务样本';
      const row = mk('div', null, 'list-row');
      row.dataset.caseId = cid;
      row.title = formatEntityHoverTooltip({
        title: sampleTitle,
        id: cid,
        extra: cid ? `样本标识：${cid}` : '',
      });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(mk('span', sampleTitle, 'st-primary-title'));
      if (dBlind?.isColliding && dBlind.disambigSuffix) {
        const disHint = mk('span', `（${dBlind.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        left.append(disHint);
      }
      const right = mk('div', null, 'st-graph-controls');
      const evHit = Array.isArray(lastRun?.evaluatedItems)
        ? lastRun.evaluatedItems.find(x => x.caseId === cid)
        : null;
      if (evHit) {
        const ok = evHit.actualVerdict === c.humanExpectedVerdict;
        const vZh = evHit.actualVerdict === 'block' ? '已拦下' : (evHit.actualVerdict === 'allow' ? '已放行' : evHit.actualVerdict);
        right.append(badge(ok ? `通过（${vZh}）` : `实判：${vZh}`, ok ? 'emerald' : 'rose', { withDot: true }));
      } else {
        right.append(badge(
          c.humanExpectedVerdict ? `定标: ${c.humanExpectedVerdict === 'allow' ? '放行' : '拦下'}` : '未定标',
          c.humanExpectedVerdict ? 'indigo' : 'amber',
          { withDot: true },
        ));
      }
      const verdictSeg = mk('div', null, 'st-segmented-control');
      for (const [vKey, vLabel] of [['allow', '放行'], ['block', '拦下']]) {
        const vb = testBtn(
          vLabel,
          `clean-blind-verdict-${vKey}-${cid}`,
          `st-seg-btn${c.humanExpectedVerdict === vKey ? ' is-active' : ''}`,
          async () => {
            if (typeof apiPost !== 'function' || !writable || be.busy) return;
            be.busy = true;
            onRerender();
            let shouldRefresh = false;
            try {
              const res = await apiPost('/api/studio/blind-eval/cases', {
                repo: curRepoId,
                ...(activeSliceId ? { sliceId: activeSliceId } : {}),
                caseId: cid,
                humanExpectedVerdict: vKey,
              });
              if (Array.isArray(res?.blindEvalItems)) {
                be.casesByRepo[curRepoId] = res.blindEvalItems;
                if (state) state.evalVaultCases = res.blindEvalItems;
              } else {
                c.humanExpectedVerdict = vKey;
              }
              if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
              shouldRefresh = true;
            } catch (err) {
              onToast?.(err?.message || '更新定标结论失败', { tone: 'warn' });
            } finally {
              be.busy = false;
              onRerender();
            }
            if (shouldRefresh) {
              const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
              await refreshRail?.();
            }
          },
          !writable || be.busy,
        );
        verdictSeg.append(vb);
      }
      right.append(verdictSeg);
      row.append(left, right);
      list.append(row);
    });
    card.append(list);
  }

  if (lastRun?.latestScore) {
    card.append(mk(
      'div',
      `最近盲测结果：通过 ${lastRun.latestScore.passed ?? 0} / ${lastRun.latestScore.total ?? cases.length}`,
      'st-muted-xs st-tabular',
    ));
  }

  // In-place 422 THRESHOLD_METADATA_REQUIRED modal
  if (dlg.thresholdModal) {
    const tm = dlg.thresholdModal;
    const tModal = mk('div', null, 'st-wb-subcard st-blind-modal-card');
    tModal.setAttribute('data-testid', 'clean-threshold-prompt-modal');
    tModal.append(
      mk('strong', '补录数值门槛元数据（生成边界仿真用例）'),
      mk('div', tm.errorMessage || '', 'st-notice-banner is-warn'),
    );

    const thrInp = mk('input', null, 'st-input');
    thrInp.type = 'number';
    thrInp.placeholder = '基准阈值，如 500';
    thrInp.value = String(tm.ruleThreshold ?? '500');
    thrInp.setAttribute('data-testid', 'clean-threshold-value-input');
    thrInp.addEventListener('input', () => { tm.ruleThreshold = thrInp.value; });

    const cmpSel = mk('select', null, 'st-select');
    cmpSel.setAttribute('data-testid', 'clean-threshold-comparator-select');
    for (const op of ['<=', '<', '>=', '>', '==']) {
      const opt = mk('option', op);
      opt.value = op;
      if ((tm.comparator || '<=') === op) opt.selected = true;
      cmpSel.append(opt);
    }
    cmpSel.value = tm.comparator || '<=';
    cmpSel.addEventListener('change', () => { tm.comparator = cmpSel.value; });

    const unitInp = mk('input', null, 'st-input');
    unitInp.type = 'text';
    unitInp.placeholder = '单位，如 元';
    unitInp.value = String(tm.unit || '元');
    unitInp.setAttribute('data-testid', 'clean-threshold-unit-input');
    unitInp.addEventListener('input', () => { tm.unit = unitInp.value; });

    const deltaInp = mk('input', null, 'st-input');
    deltaInp.type = 'number';
    deltaInp.placeholder = '边界步长，如 1';
    deltaInp.value = String(tm.delta ?? '1');
    deltaInp.setAttribute('data-testid', 'clean-threshold-delta-input');
    deltaInp.addEventListener('input', () => { tm.delta = deltaInp.value; });

    const mGrid = mk('div', null, 'grid-2');
    mGrid.append(thrInp, cmpSel, unitInp, deltaInp);
    tModal.append(mGrid);

    const mActs = mk('div', null, 'st-graph-controls');
    mActs.append(
      testBtn('保存门槛配置', 'clean-threshold-submit-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
        if (typeof apiPost !== 'function') return;
        const numVal = Number(thrInp.value ?? tm.ruleThreshold);
        const deltaVal = Number(deltaInp.value ?? tm.delta);
        try {
          const res = await apiPost('/api/studio/blind-eval/cases', {
            repo: curRepoId,
            ...(activeSliceId ? { sliceId: activeSliceId } : {}),
            ...(tm.caseId ? { caseId: tm.caseId } : {}),
            ...(tm.sampleInput ? { sampleInput: tm.sampleInput, originalExcerpt: tm.sampleInput, redactedExcerpt: tm.sampleInput } : {}),
            humanExpectedVerdict: tm.caseItem?.humanExpectedVerdict || be.verdict || 'block',
            ruleKind: 'numeric_threshold',
            ruleThreshold: Number.isFinite(numVal) ? numVal : 500,
            comparator: cmpSel.value || tm.comparator || '<=',
            unit: String(unitInp.value || tm.unit || '元').trim() || '元',
            delta: Number.isFinite(deltaVal) && deltaVal > 0 ? deltaVal : 1,
          });
          if (Array.isArray(res?.blindEvalItems)) {
            be.casesByRepo[curRepoId] = res.blindEvalItems;
            if (state) state.evalVaultCases = res.blindEvalItems;
          }
          if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
          dlg.thresholdModal = null;
          onRerender();
          onToast?.('数值门槛元数据已补录，可重新运行盲测', { tone: 'emerald' });
          const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
          await refreshRail?.();
        } catch (err) {
          onToast?.(err?.message || '保存数值门槛失败', { tone: 'warn' });
          onRerender();
        }
      }),
      testBtn('取消', 'clean-threshold-cancel-btn', 'st-btn st-btn-xs', () => {
        dlg.thresholdModal = null;
        onRerender();
      }),
    );
    tModal.append(mActs);
    card.append(tModal);
  }

  return card;
}

function renderChatRedactionModal(doc, { dlg, onConfirmSend, onCancel }) {
  const { mk, badge, testBtn } = createDom(doc);
  const modalState = dlg.redactionModal;
  if (!modalState) return null;

  const backdrop = mk('div', null, 'st-modal-backdrop');
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) onCancel(); });
  const box = mk('div', null, 'st-card st-modal st-blind-modal-card');
  box.setAttribute('data-testid', 'clean-chat-redaction-modal');

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '发送前敏感信息脱敏预检'),
    badge('公网防泄密拦截', 'amber', { withDot: true }),
  );
  box.append(head);

  if (Array.isArray(modalState.reasonLabels) && modalState.reasonLabels.length > 0) {
    box.append(mk('div', `检出风险项：${modalState.reasonLabels.join('、')}`, 'st-notice-banner is-warn'));
  }

  if (Array.isArray(modalState.tableColumns) && modalState.tableColumns.length > 0) {
    const colBox = mk('div', null, 'st-focus-title-row');
    colBox.append(mk('span', '表格列脱敏勾选：', 'st-muted-xs'));
    const selectedSet = new Set(modalState.selectedColKeys || []);
    for (const colMeta of modalState.tableColumns) {
      const cLbl = mk('label', null, 'st-wb-check-label');
      const chk = mk('input');
      chk.type = 'checkbox';
      chk.checked = selectedSet.has(colMeta.key);
      chk.addEventListener('change', () => {
        if (chk.checked) selectedSet.add(colMeta.key);
        else selectedSet.delete(colMeta.key);
        modalState.selectedColKeys = [...selectedSet];
        const rescanned = inspectClientChatSensitivity(modalState.rawText, selectedSet);
        modalState.maskedText = rescanned.maskedText;
        previewPre.textContent = rescanned.maskedText;
      });
      cLbl.append(chk, mk('span', colMeta.colName || colMeta.key));
      colBox.append(cLbl);
    }
    box.append(colBox);
  }

  box.append(mk('div', '以下为即将实际送入模型与对话流的脱敏后内容预览：', 'st-muted-xs'));
  const previewPre = mk('pre', modalState.maskedText || '', 'st-code-block');
  previewPre.setAttribute('data-testid', 'clean-chat-redaction-preview');
  box.append(previewPre);

  const actions = mk('div', null, 'st-graph-controls');
  actions.append(
    testBtn('按脱敏文本继续发送', 'clean-chat-redaction-confirm-btn', 'st-btn st-btn-emerald st-btn-xs', () => {
      onConfirmSend(modalState.maskedText);
    }),
    testBtn('返回修改原文', 'clean-chat-redaction-cancel-btn', 'st-btn st-btn-xs', () => {
      onCancel();
    }),
  );
  box.append(actions);
  backdrop.append(box);
  return backdrop;
}

/**
 * 模块 1：构想与对话（两列主工作区：真实目录文件树 + 内联可折叠预览抽屉与流式对话，绝不挤压外层右侧进度树）
 */
export function mountCleanDialogueModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    repo,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onCopyText,
    onRefreshRepo,
    onOpenExecutionDrawer,
    onEnableUiPack,
    onSelectRealRepo,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const dlg = cleanState.dialogue;
  const curRepoId = repoId || state.repoId || 'default';
  const curRepoName = repo?.displayName || repo?.name || snap?.repoName || '当前项目';
  const rerenderDialogue = () => {
    if (state?.cleanTab && state.cleanTab !== 'dialogue') return;
    if (state?.repoId && curRepoId && state.repoId !== curRepoId) return;
    mountCleanDialogueModule(host, opts);
  };

  const canRemountHostSafely = () => {
    const ae = doc?.activeElement;
    return !(ae && host?.contains?.(ae) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(ae.tagName || '').toUpperCase()));
  };
  let liveUpdaters = null;

  // Ensure explore session, clarify-state & txn state hydrated once per repo
  dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
  dlg.txnStatusByRepo = dlg.txnStatusByRepo || {};
  dlg.txnsByRepo = dlg.txnsByRepo || {};
  dlg.txnActionMsgById = dlg.txnActionMsgById || {};
  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  if (!dlg.sessionHydratedByRepo[curRepoId] && !dlg.sessionHydratingByRepo[curRepoId] && typeof apiJson === 'function') {
    dlg.sessionHydratingByRepo[curRepoId] = true;
    const prevSessionId = dlg.activeSessionId;
    const prevTurnsLen = Array.isArray(dlg.turnsByRepo[curRepoId]) ? dlg.turnsByRepo[curRepoId].length : 0;
    const hadClarifyDraft = Boolean(dlg.clarifyDraftByRepo[curRepoId]);
    void Promise.all([
      apiJson(`/api/studio/explore/session?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
      apiJson(`/api/studio/clarify-state?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
      apiJson(`/api/studio/txn/status?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
      apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => null),
    ])
      .then(([sess, clarifyRes, txnStat, txnsRes]) => {
        dlg.sessionHydratedByRepo[curRepoId] = true;
        if (sess && sess.ok !== false) {
          if (sess.sessionId && !dlg.activeSessionByRepo[curRepoId]) {
            dlg.activeSessionId = sess.sessionId;
            dlg.activeSessionByRepo[curRepoId] = sess.sessionId;
            dlg.activeSessionMetaByRepo[curRepoId] = sess;
          }
          if (Object.hasOwn(sess, 'clarifyTreeDraft') && !clarifyRes?.clarify) {
            dlg.clarifyDraftByRepo[curRepoId] = sess.clarifyTreeDraft || null;
            dlg.clarifyTreeDraft = sess.clarifyTreeDraft || null;
          }
          const hydratedTurns = hydrateSessionTurnsFromPayload(sess);
          if (hydratedTurns.length > 0 && (!Array.isArray(dlg.turnsByRepo[curRepoId]) || dlg.turnsByRepo[curRepoId].length === 0)) {
            dlg.turnsByRepo[curRepoId] = hydratedTurns;
          }
        }
        if (clarifyRes && clarifyRes.ok !== false) {
          dlg.clarifyStateByRepo[curRepoId] = clarifyRes;
          const nextClarify = clarifyRes.clarify || clarifyRes.clarifyTreeDraft || null;
          if (nextClarify) {
            dlg.clarifyDraftByRepo[curRepoId] = nextClarify;
            dlg.clarifyTreeDraft = nextClarify;
          }
        }
        if (txnStat && txnStat.ok !== false) {
          dlg.txnStatusByRepo[curRepoId] = txnStat;
        }
        if (txnsRes && txnsRes.ok !== false) {
          dlg.txnsByRepo[curRepoId] = txnsRes;
        }
      })
      .catch(() => {
        dlg.sessionHydratedByRepo[curRepoId] = true;
      })
      .finally(() => {
        dlg.sessionHydratingByRepo[curRepoId] = false;
        const nextTurnsLen = Array.isArray(dlg.turnsByRepo[curRepoId]) ? dlg.turnsByRepo[curRepoId].length : 0;
        const changed = (
          dlg.activeSessionId !== prevSessionId
          || nextTurnsLen !== prevTurnsLen
          || Boolean(dlg.clarifyDraftByRepo[curRepoId]) !== hadClarifyDraft
          || Boolean(dlg.clarifyStateByRepo[curRepoId])
          || Boolean(dlg.txnsByRepo[curRepoId])
        );
        if (changed && canRemountHostSafely() && (!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
          rerenderDialogue();
        }
      });
  }

  // Ensure env / preEntryReadiness loaded if not provided
  if (!resolveEnvData(opts, state, dlg) && !dlg._envLoading && typeof apiJson === 'function') {
    dlg._envLoading = true;
    void apiJson('/api/studio/env')
      .then(res => {
        if (res && res.ok !== false) {
          syncEnvDataOverride(state, dlg, opts, res);
        }
      })
      .catch(() => null)
      .finally(() => {
        dlg._envLoading = false;
        if (canRemountHostSafely() && (!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
          rerenderDialogue();
        }
      });
  }

  // Ensure real tree loaded
  const hasTreeCache = Object.hasOwn(dlg.treeByRepo, curRepoId);
  if (!hasTreeCache && !dlg.treeLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
    dlg.treeLoadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/repo/tree?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        dlg.treeByRepo[curRepoId] = res;
      })
      .catch(() => {
        dlg.treeByRepo[curRepoId] = { ok: false, files: [] };
      })
      .finally(() => {
        dlg.treeLoadingByRepo[curRepoId] = false;
        if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
          if (liveUpdaters?.isMounted?.()) {
            liveUpdaters.repaintTree();
          } else if (canRemountHostSafely()) {
            rerenderDialogue();
          }
        }
      });
  }

  const getTreeEntries = () => normalizeTreeEntries(dlg.treeByRepo[curRepoId], snap);
  const treeEntries = getTreeEntries();
  const isUnconfiguredRepo = snap?.configStatus === 'unconfigured';
  if (isUnconfiguredRepo && !dlg.selectedPathByRepo[curRepoId] && !dlg.previewDismissedByRepo[curRepoId] && treeEntries.length > 0) {
    const defPath = pickDefaultPreviewPath(treeEntries);
    dlg.selectedPathByRepo[curRepoId] = defPath;
    dlg.selectedFile = defPath;
    dlg.previewAutoSelectedByRepo[curRepoId] = true;
  }
  const activePreviewPath = dlg.selectedPathByRepo[curRepoId] || '';

  const loadSheetPage = (relPath, offsetRow = 0, pageSize = 20) => {
    if (!relPath || typeof apiPost !== 'function') return;
    const pKey = `${curRepoId}::${relPath}`;
    const prev = dlg.sheetPreviewByPath[pKey];
    if (prev?.loading) return;
    dlg.sheetPreviewByPath[pKey] = {
      loading: true,
      error: null,
      offsetRow,
      pageSize,
      data: prev?.data || null,
    };
    void apiPost('/api/studio/sheet-guard/page', {
      repo: curRepoId,
      xlsxPath: relPath,
      offsetRow,
      pageSize,
      offsetCol: 0,
      colPageSize: 69,
    })
      .then(res => {
        dlg.sheetPreviewByPath[pKey] = {
          loading: false,
          error: null,
          offsetRow: Number(res?.offsetRow ?? offsetRow) || 0,
          pageSize: Number(res?.pageSize ?? pageSize) || pageSize,
          data: res,
        };
      })
      .catch(err => {
        dlg.sheetPreviewByPath[pKey] = {
          loading: false,
          error: err?.message || '分页读取工作表失败',
          offsetRow,
          pageSize,
          data: prev?.data || null,
        };
      })
      .finally(() => {
        if ((!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
          if (liveUpdaters?.isMounted?.()) {
            liveUpdaters.repaintPreview();
          } else if (canRemountHostSafely()) {
            rerenderDialogue();
          }
        }
      });
  };

  const loadFilePreview = (relPath, { rerender = true } = {}) => {
    if (!relPath) return;
    const ext = relPath.includes('.') ? `.${relPath.split('.').pop().toLowerCase()}` : '';
    if (ext === '.xlsx' || ext === '.xlsm') {
      const pKey = `${curRepoId}::${relPath}`;
      if (!dlg.sheetPreviewByPath[pKey] && !dlg.previewCollapsed) {
        loadSheetPage(relPath, 0, 20);
      }
      return;
    }
    if (typeof apiJson !== 'function') return;
    const key = `${curRepoId}::${relPath}`;
    if (Object.hasOwn(dlg.previewByKey, key) || dlg.previewLoadingKey === key) return;
    dlg.previewLoadingKey = key;
    void apiJson(`/api/studio/repo/file?repo=${encodeURIComponent(curRepoId)}&path=${encodeURIComponent(relPath)}`)
      .then(res => {
        dlg.previewByKey[key] = res;
      })
      .catch(err => {
        // Fallback to /api/studio/doc if file maps to a graph node
        const hitNode = (snap?.nodes || []).find(n => n.path === relPath);
        if (hitNode) {
          return apiJson(`/api/studio/doc?repo=${encodeURIComponent(curRepoId)}&path=${encodeURIComponent(relPath)}&uid=${encodeURIComponent(hitNode.uid || '')}`)
            .then(docRes => {
              dlg.previewByKey[key] = {
                ok: true,
                path: relPath,
                kind: 'markdown',
                content: docRes.rawText || '',
                html: docRes.html || '',
                fromDocFallback: true,
              };
            })
            .catch(() => {
              dlg.previewByKey[key] = { ok: false, error: err?.message || '读取文件失败' };
            });
        }
        dlg.previewByKey[key] = { ok: false, error: err?.message || '当前后端暂未返回该文件内容' };
        return null;
      })
      .finally(() => {
        if (dlg.previewLoadingKey === key) dlg.previewLoadingKey = null;
        if (rerender && state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
          if (liveUpdaters?.isMounted?.()) {
            liveUpdaters.repaintPreview();
          } else if (canRemountHostSafely()) {
            rerenderDialogue();
          }
        }
      });
  };

  if (activePreviewPath && !dlg.previewCollapsed) {
    loadFilePreview(activePreviewPath, { rerender: true });
  }

  const computeSelectedSpecs = () => {
    const q1 = state.wbProfilesData?.questions?.[0]?.options?.find(o => o.id === (state.wbProfileKind || 'hybrid-skill-web'));
    const q2Opts = state.wbProfilesData?.questions?.[1]?.options || [];
    const specs = [...(q1?.specs || ['skill-family:L2', 'software-engineering:web'])];
    for (const extraId of state.wbProfileExtras || []) {
      const eo = q2Opts.find(o => o.id === extraId);
      for (const sp of eo?.addSpecs || []) specs.push(sp);
    }
    return [...new Set(specs)];
  };

  const loadWorkbenchToolData = async toolKey => {
    if (toolKey === 'profiles' && (!state.wbProfilesData || !state.wbProfileComposed) && !dlg._profilesLoading && typeof apiJson === 'function') {
      dlg._profilesLoading = true;
      try {
        const pRes = state.wbProfilesData || await apiJson(`/api/studio/workbench/profiles?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
        state.wbProfilesData = pRes;
        if (pRes && !state.wbProfileComposed && typeof apiPost === 'function') {
          const comp = await apiPost('/api/studio/workbench/profiles/compose', {
            specs: computeSelectedSpecs(),
            projectId: repo?.name || curRepoId || 'my-project',
            projectName: curRepoName || '我的研发项目',
          }).catch(err => ({ ok: false, error: err?.message || '组合失败' }));
          state.wbProfileComposed = comp;
        }
      } finally {
        dlg._profilesLoading = false;
      }
      if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
        rerenderDialogue();
      }
    } else if (toolKey === 'remediation' && !state.wbRemediation && !dlg._remediationLoading && typeof apiJson === 'function') {
      dlg._remediationLoading = true;
      try {
        state.wbRemediation = await apiJson(`/api/studio/workbench/remediation?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
      } finally {
        dlg._remediationLoading = false;
      }
      if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
        rerenderDialogue();
      }
    } else if (toolKey === 'handoff' && !dlg.handoffLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
      dlg.handoffLoadingByRepo[curRepoId] = true;
      await apiJson(`/api/studio/handoff?repo=${encodeURIComponent(curRepoId)}`)
        .then(res => { dlg.handoffByRepo[curRepoId] = res; })
        .catch(err => { dlg.handoffByRepo[curRepoId] = { ok: false, notFound: true, error: err?.message || '暂无待接入外部交接包' }; })
        .finally(() => {
          dlg.handoffLoadingByRepo[curRepoId] = false;
          if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
            rerenderDialogue();
          }
        });
    }
  };
  if (dlg.activeToolDrawer === 'profiles' && (!state.wbProfilesData || !state.wbProfileComposed)) {
    void loadWorkbenchToolData('profiles');
  }

  let composerTaRef = null;
  let mentionsPopoverRef = null;

  const renderMentionsListInPlace = () => {
    if (!mentionsPopoverRef) return;
    mentionsPopoverRef.hidden = !dlg.mentionsOpen;
    mentionsPopoverRef.classList?.toggle('hidden', !dlg.mentionsOpen);
    if (!dlg.mentionsOpen) return;
    mentionsPopoverRef.replaceChildren();
    const qMatch = /@([^\s@]*)$/.exec(String(dlg.composerText || ''));
    const q = (qMatch ? qMatch[1] : '').trim().toLowerCase();
    const allMentions = buildRepoMentionCandidates(getTreeEntries(), dlg.mentionsItems);
    const filtered = allMentions.filter(
      m => !q || (m.displayTitle || m.label || '').toLowerCase().includes(q) || m.relPath.toLowerCase().includes(q),
    ).slice(0, 12);
    if (filtered.length === 0) {
      mentionsPopoverRef.append(mk('div', '当前目录未匹配到可引用的文件。', 'st-muted-xs'));
      return;
    }
    for (const m of filtered) {
      const mTitle = m.displayTitle || m.label || m.relPath;
      const btn = mk('button', null, 'st-focus-adv-item');
      btn.type = 'button';
      btn.dataset.relPath = m.relPath;
      btn.title = `${mTitle}\n路径：${m.relPath}`;
      btn.append(mk('strong', mTitle, 'st-primary-title'));
      if (m.isColliding && m.disambigSuffix) {
        const disHint = mk('span', `（${m.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        btn.append(disHint);
      }
      if (m.kindLabel || m.badge) {
        btn.append(mk('span', ` ${m.kindLabel || m.badge}`, 'st-muted-xs'));
      }
      btn.addEventListener('click', () => {
        const cur = String(composerTaRef?.value ?? dlg.composerText ?? '');
        const replaced = qMatch
          ? `${cur.slice(0, cur.length - qMatch[0].length)}@${m.relPath} `
          : `${cur}@${m.relPath} `;
        dlg.composerText = replaced;
        if (composerTaRef) composerTaRef.value = replaced;
        dlg.mentionsOpen = false;
        renderMentionsListInPlace();
        try { composerTaRef?.focus?.({ preventScroll: true }); } catch {}
      });
      mentionsPopoverRef.append(btn);
    }
  };

  let lpDialogueConfirmedDims = 0;
  let clarifyFoldSyncDone = false;
  let clarifyFoldCardEl = null;

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const isUnconfigured = snap?.configStatus === 'unconfigured';
    const clarifyDraft = dlg.clarifyStateByRepo?.[curRepoId]?.clarify
      ?? dlg.clarifyDraftByRepo[curRepoId]
      ?? dlg.clarifyTreeDraft
      ?? null;
    const clarifyDims = clarifyDraft?.dimensions || {};
    const lpDlgNodes = opts.lifecycleProgress?.subpathTreesByModule?.dialogue?.nodes
      || state?.snap?.lifecycleProgress?.subpathTreesByModule?.dialogue?.nodes
      || state?.lifecycleProgress?.subpathTreesByModule?.dialogue?.nodes
      || [];
    const lpDimMap = new Map();
    if (Array.isArray(lpDlgNodes)) {
      for (const n of lpDlgNodes) {
        const normKey = normalizeClarifyDimKey(n?.id);
        if (n && normKey) {
          lpDimMap.set(normKey, n);
          lpDimMap.set(String(n.id), n);
        }
      }
    }
    const confirmedDims = lpDimMap.size > 0
      ? CLARIFY_DIM_META.filter(m => {
          const ln = lpDimMap.get(m.id) || lpDimMap.get(m.legacyId);
          return ln?.status === 'completed' || Boolean(ln?.confirmed);
        }).length
      : CLARIFY_DIM_META.filter(m => {
          const d = readClarifyDimensionEntry(clarifyDims, m);
          return d?.status === 'completed' || Boolean(d?.confirmed);
        }).length;
    lpDialogueConfirmedDims = confirmedDims;

    const pageRoot = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    pageRoot.setAttribute('data-testid', 'clean-panel-dialogue');

    const vwNow = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 0;
    const hostRectW = Number(host?.getBoundingClientRect?.()?.width) || 0;
    const hostW = hostRectW > 0
      ? hostRectW
      : (vwNow > 0 ? vwNow - 308 : 1200);
    const savedTreePref = readDialogueTreePref(dlg);
    let treeCollapsedNow = savedTreePref === 'collapsed'
      ? true
      : (savedTreePref === 'open'
          ? false
          : (vwNow > 0 && vwNow < 1024 ? true : !(isUnconfigured || hostW >= 1200 || vwNow >= 1680)));

    // Tier 1: 统一内联副标题与标签栏操作（全页唯一实心主按钮）
    if (isUnconfigured) {
      pageRoot.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'dialogue',
        statusTone: 'amber',
        exitAssertionsPassed: false,
        conclusionText: '当前打开的是尚未创建项目追溯配置的本地目录（原始目录保持只读），建议先初始化追溯配置以启用需求与图谱对齐，也可直接在下方对话梳理需求。',
        metaBadges: [
          { label: `目录：${curRepoName}`, tone: 'zinc' },
          { label: '原目录只读 | 副本可写', tone: 'emerald' },
        ],
        primaryAction: {
          label: '初始化项目追溯配置',
          testId: 'page-primary-init-trace-btn',
          disabled: !writable,
          ...(!writable ? { title: '当前处于只读浏览模式（--readonly），无法写入配置文件' } : {}),
          onClick: () => {
            if (!writable) return;
            dlg.activeToolDrawer = 'profiles';
            void loadWorkbenchToolData('profiles');
            rerenderDialogue();
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(() => {
                const drawer = host.querySelector?.('.clean-tool-drawer') || host.querySelector?.('[data-testid="dialogue-unconfigured-guide-card"]');
                drawer?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
              });
            }
          },
        },
      }));
    } else {
      const allFourConfirmed = confirmedDims >= 4;
      const dlgExitPassed = !isUnconfigured
        && allFourConfirmed
        && areModuleExitAssertionsAllPassed(state, snap, opts, 'dialogue', true);
      const citeHint = treeCollapsedNow ? '点击「项目文件」选择文档 @引用' : '点击左侧文件 @引用';
      pageRoot.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'dialogue',
        statusTone: allFourConfirmed ? 'emerald' : 'indigo',
        exitAssertionsPassed: dlgExitPassed,
        conclusionText: `正在梳理「${curRepoName}」的目标与验收边界（已确认 ${confirmedDims}/4 个维度），可在下方直接输入诉求或${citeHint}。`,
        primaryAction: allFourConfirmed
          ? {
              label: '前往需求清单 ›',
              testId: 'page-primary-go-requirements-btn',
              onClick: () => opts.onOpenTab?.('requirements'),
            }
            : {
              label: '定位四维体检条',
              testId: 'page-primary-focus-clarify-btn',
              onClick: () => {
                dlg.focusedClarifyDimId = CLARIFY_DIM_META.find(m => {
                  const ln = lpDimMap.get(m.id) || lpDimMap.get(m.legacyId);
                  const d = readClarifyDimensionEntry(clarifyDims, m);
                  const done = ln
                    ? (ln.status === 'completed' || Boolean(ln.confirmed))
                    : (d?.status === 'completed' || Boolean(d?.confirmed));
                  return !done;
                })?.id || 'C1';
                rerenderDialogue();
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => {
                    const healthBar = host.querySelector?.('[data-testid="clean-clarify-health-bar"]');
                    healthBar?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                    const focusEl = healthBar?.querySelector?.(`[data-clarify-dim="${dlg.focusedClarifyDimId}"] button`)
                      || host.querySelector?.('[data-testid="clean-acp-composer-input"]');
                    focusEl?.focus?.({ preventScroll: true });
                  });
                }
              },
            },
      }));
    }

    // Tier 2: 两列主画布（自适应折叠项目文件树 + 头部显式切换开关）

    const shell = mk(
      'div',
      null,
      `st-clean-dialogue-grid clean-dialogue-split is-preview-collapsed st-page-primary-canvas${treeCollapsedNow ? ' is-tree-collapsed' : ''}`,
    );
    shell.style.gridTemplateColumns = treeCollapsedNow ? 'minmax(0, 1fr)' : 'minmax(225px, 265px) minmax(0, 1fr)';

    // Column 1: Real Project File Tree
    const treePane = mk('aside', null, `st-card st-clean-tree-pane${treeCollapsedNow ? ' is-collapsed' : ''}`);
    treePane.id = 'dialogue-file-tree';
    treePane.setAttribute('data-testid', 'dialogue-file-tree');
    treePane.hidden = treeCollapsedNow;
    treePane.setAttribute('aria-hidden', treeCollapsedNow ? 'true' : 'false');

    let toggleTreeBtnRef = null;
    const applyTreeCollapsedState = collapsed => {
      treeCollapsedNow = Boolean(collapsed);
      treePane.hidden = treeCollapsedNow;
      treePane.setAttribute('aria-hidden', treeCollapsedNow ? 'true' : 'false');
      if (treePane.classList?.toggle) {
        treePane.classList.toggle('is-collapsed', treeCollapsedNow);
      } else {
        treePane.className = `st-card st-clean-tree-pane${treeCollapsedNow ? ' is-collapsed' : ''}`;
      }
      if (shell.classList?.toggle) {
        shell.classList.toggle('is-tree-collapsed', treeCollapsedNow);
      } else {
        shell.className = `st-clean-dialogue-grid clean-dialogue-split is-preview-collapsed st-page-primary-canvas${treeCollapsedNow ? ' is-tree-collapsed' : ''}`;
      }
      shell.style.gridTemplateColumns = treeCollapsedNow ? 'minmax(0, 1fr)' : 'minmax(225px, 265px) minmax(0, 1fr)';
      if (toggleTreeBtnRef) {
        toggleTreeBtnRef.setAttribute('aria-expanded', treeCollapsedNow ? 'false' : 'true');
        if (toggleTreeBtnRef.classList?.toggle) {
          toggleTreeBtnRef.classList.toggle('is-active', !treeCollapsedNow);
        }
      }
    };

    const treeHead = mk('div', null, 'st-focus-card-head');
    const treeTitleEl = mk('strong', `项目文件 (${treeEntries.length})`);
    treeHead.append(
      treeTitleEl,
      testBtn('刷新', 'dialogue-tree-refresh-btn', 'st-btn st-btn-xs', () => {
        delete dlg.treeByRepo[curRepoId];
        rerenderDialogue();
      }),
    );
    const treeSearch = mk('input', null, 'st-input');
    treeSearch.type = 'search';
    treeSearch.placeholder = '过滤当前项目真实文件…';
    treeSearch.value = dlg.treeFilter || '';
    treeSearch.setAttribute('data-testid', 'dialogue-tree-filter');
    treeSearch.setAttribute('data-preserve-focus', 'dialogue-tree-filter');

    const treeListHost = mk('div', null, 'clean-tree-scroll');
    treeListHost.setAttribute('role', 'tree');
    treeListHost.setAttribute('aria-label', '项目文件树');
    treeListHost.setAttribute('data-preserve-scroll', 'dialogue-tree-scroll');

    const paintTreeList = () => {
      const currentEntries = getTreeEntries();
      const currentPreviewPath = dlg.selectedPathByRepo[curRepoId] || '';
      treeTitleEl.textContent = `项目文件 (${currentEntries.length})`;
      if (toggleTreeBtnRef) toggleTreeBtnRef.textContent = `项目文件 (${currentEntries.length})`;
      treeListHost.replaceChildren();
      if (dlg.treeLoadingByRepo[curRepoId] && currentEntries.length === 0) {
        treeListHost.append(mk('div', '正在读取目录结构…', 'st-muted-xs'));
        return;
      }
      const q = String(dlg.treeFilter || '').trim().toLowerCase();
      const filtered = currentEntries.filter(
        e => !q
          || e.relPath.toLowerCase().includes(q)
          || e.name.toLowerCase().includes(q)
          || String(e.displayTitle || '').toLowerCase().includes(q)
          || String(e.kindLabel || '').toLowerCase().includes(q),
      );
      if (filtered.length === 0) {
        treeListHost.append(mk('div', currentEntries.length === 0 ? '该目录暂无可展示文件或正在扫描。' : '没有匹配过滤词的文件。', 'st-muted-xs'));
        return;
      }

      const rovingEntries = [];
      const syncRovingTabIndices = activeBtn => {
        const vis = rovingEntries.filter(r => r.isVisible());
        const chosen = (activeBtn && vis.some(r => r.btn === activeBtn))
          ? activeBtn
          : (vis.find(r => r.isSelected)?.btn || vis[0]?.btn || null);
        for (const r of rovingEntries) {
          r.btn.tabIndex = r.btn === chosen ? 0 : -1;
        }
      };
      const bindRovingKeys = (btn, extraKeyHandler = null) => {
        btn.addEventListener('keydown', ev => {
          const k = ev?.key;
          if (!k) return;
          if (typeof extraKeyHandler === 'function' && extraKeyHandler(ev, k)) return;
          if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return;
          const vis = rovingEntries.filter(r => r.isVisible()).map(r => r.btn);
          if (!vis.length) return;
          const idx = vis.indexOf(btn);
          let nextIdx = idx;
          if (k === 'ArrowDown') nextIdx = idx < 0 ? 0 : Math.min(vis.length - 1, idx + 1);
          else if (k === 'ArrowUp') nextIdx = idx <= 0 ? 0 : idx - 1;
          else if (k === 'Home') nextIdx = 0;
          else if (k === 'End') nextIdx = vis.length - 1;
          const nextBtn = vis[nextIdx];
          if (nextBtn) {
            ev.preventDefault?.();
            syncRovingTabIndices(nextBtn);
            nextBtn.focus?.();
          }
        });
      };

      const repoPrefixOpenMap = (dlg.treePrefixGroupOpenByRepo[curRepoId] ??= {});

      const buildTreeRowEl = (item, { strippedPrefix = '', parentDetails = null, parentGroupBody = null } = {}) => {
        const f = item.entry;
        const rel = item.rel;
        const humanName = item.humanName;
        const kindLabel = item.kindLabel;
        const isStripped = Boolean(strippedPrefix && humanName.startsWith(strippedPrefix));
        const strippedTitle = isStripped
          ? (humanName.slice(strippedPrefix.length).replace(/^[\s\-_：:/—|｜]+/, '').trim() || humanName)
          : humanName;
        const shortDisplayTitle = formatTreeBaseName(strippedTitle, 34);
        const fullHumanTitle = f.isColliding && f.disambigSuffix
          ? `${humanName}（${f.disambigSuffix}）`
          : humanName;

        const isSel = currentPreviewPath === f.relPath && !dlg.previewCollapsed;
        const row = mk('div', null, `clean-tree-row${isSel ? ' is-selected' : ''}`);
        row.dataset.relPath = rel;
        row.setAttribute('data-rel-path', rel);

        const fileBtn = mk('button', null, 'clean-tree-file-btn');
        fileBtn.type = 'button';
        fileBtn.setAttribute('role', 'treeitem');
        fileBtn.dataset.relPath = rel;
        fileBtn.setAttribute('data-rel-path', rel);
        fileBtn.setAttribute('aria-label', fullHumanTitle);
        fileBtn.dataset.fullLabel = fullHumanTitle;
        fileBtn.setAttribute('data-full-label', fullHumanTitle);
        if (isStripped) {
          fileBtn.dataset.overflowTooltip = fullHumanTitle;
          fileBtn.setAttribute('data-overflow-tooltip', fullHumanTitle);
        }
        fileBtn.title = `${fullHumanTitle}\n路径：${rel}`;

        const titleSpan = mk('span', shortDisplayTitle, 'clean-tree-file-title st-primary-title');
        titleSpan.dataset.fullLabel = fullHumanTitle;
        titleSpan.setAttribute('data-full-label', fullHumanTitle);
        fileBtn.append(titleSpan);

        if (f.isColliding && f.disambigSuffix) {
          const disHint = mk('span', `（${f.disambigSuffix}）`, 'st-disambig-hint');
          disHint.dataset.disambig = '1';
          fileBtn.append(disHint);
        }

        const kindEl = mk('span', kindLabel || '', 'clean-tree-kind-tag');
        if (!kindLabel) kindEl.hidden = true;
        fileBtn.append(kindEl);

        fileBtn.addEventListener('click', () => {
          if (dlg.selectedPathByRepo[curRepoId] === f.relPath && !dlg.previewCollapsed && !dlg.previewAutoSelectedByRepo[curRepoId]) {
            dlg.previewCollapsed = true;
          } else {
            dlg.selectedPathByRepo[curRepoId] = f.relPath;
            dlg.selectedFile = f.relPath;
            dlg.previewDismissedByRepo[curRepoId] = false;
            dlg.previewAutoSelectedByRepo[curRepoId] = false;
            dlg.previewCollapsed = false;
          }
          rerenderDialogue();
        });

        rovingEntries.push({
          btn: fileBtn,
          isSelected: isSel,
          isVisible: () => (!parentDetails || parentDetails.open !== false) && (!parentGroupBody || !parentGroupBody.hidden),
        });
        bindRovingKeys(fileBtn);

        const citeBtn = mk('button', '@', 'st-btn st-btn-xs clean-tree-cite-btn');
        citeBtn.type = 'button';
        citeBtn.setAttribute('aria-label', `将 @${f.relPath} 插入对话输入框`);
        citeBtn.dataset.overflowTooltip = `引用 @${f.relPath}`;
        citeBtn.setAttribute('data-overflow-tooltip', `引用 @${f.relPath}`);
        citeBtn.title = `将 @${f.relPath} 插入对话输入框`;
        citeBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          insertTokenIntoComposer(composerTaRef, dlg, f.relPath);
        });

        row.append(fileBtn, citeBtn);
        return row;
      };

      const resolveEntryGroup = entry => {
        const rel = String(entry.relPath || entry.path || entry.name || '').replace(/\\/g, '/').replace(/^\.\//, '');
        if (entry.graphLayer) {
          return {
            key: String(entry.graphLayer),
            label: String(entry.graphLayerLabel || entry.graphLayer),
          };
        }
        const segs = rel.split('/').filter(Boolean);
        const topDir = segs.length > 1 ? segs[0] : '.';
        if (isUnconfigured) {
          return topDir === '.'
            ? { key: 'dir:.', label: '根目录文件' }
            : { key: `dir:${topDir}`, label: `${topDir}/` };
        }
        if (topDir === 'artifacts') {
          const sub = String(segs[1] || '').toLowerCase();
          const subLabels = {
            requirements: ['artifacts:requirement', '制品层：需求与目标'],
            stories: ['artifacts:story', '制品层：用户故事'],
            prd: ['artifacts:feature', '制品层：产品特性'],
            features: ['artifacts:feature', '制品层：产品特性'],
            design: ['artifacts:design', '制品层：架构与设计'],
            specs: ['artifacts:spec', '制品层：实施规格'],
            scenarios: ['artifacts:scenario', '制品层：业务场景'],
            e2e: ['artifacts:test', '制品层：验证与测试'],
            tests: ['artifacts:test', '制品层：验证与测试'],
            reviews: ['artifacts:review', '制品层：审阅记录'],
          };
          if (subLabels[sub]) return { key: subLabels[sub][0], label: subLabels[sub][1] };
          return { key: 'artifacts:general', label: '制品层：图谱与基线' };
        }
        if (['packages', 'skills', 'scripts', 'src', 'bin', 'test', 'tests'].includes(topDir)) {
          return { key: 'code_and_skills', label: '源码与技能实现' };
        }
        return { key: 'business_docs', label: '业务样表与说明文件' };
      };

      const groupedMap = new Map();
      for (const f of filtered) {
        const g = resolveEntryGroup(f);
        if (!groupedMap.has(g.key)) groupedMap.set(g.key, { key: g.key, label: g.label, items: [] });
        groupedMap.get(g.key).items.push(f);
      }

      const groupOrderScore = key => {
        if (key.startsWith('artifacts:requirement')) return 10;
        if (key.startsWith('artifacts:story')) return 15;
        if (key.startsWith('artifacts:feature')) return 20;
        if (key.startsWith('artifacts:design')) return 25;
        if (key.startsWith('artifacts:spec')) return 30;
        if (key.startsWith('artifacts:scenario')) return 35;
        if (key.startsWith('artifacts:test')) return 40;
        if (key.startsWith('artifacts:review')) return 45;
        if (key.startsWith('artifacts:')) return 50;
        if (key === 'code_and_skills') return 70;
        if (key === 'business_docs') return 80;
        if (key === 'dir:.') return 10;
        return 60;
      };
      const sortedGroups = [...groupedMap.values()].sort(
        (a, b) => groupOrderScore(a.key) - groupOrderScore(b.key) || a.key.localeCompare(b.key),
      );

      // 严守红线：初始默认展开分组数 <= 1（若有显式选中文件则仅展开其所在分组，否则仅展开第 1 个分组）
      const selectedGroupIdx = (currentPreviewPath && !dlg.previewCollapsed && !dlg.previewAutoSelectedByRepo[curRepoId])
        ? sortedGroups.findIndex(g => g.items.some(f => f.relPath === currentPreviewPath))
        : -1;
      const singleDefaultOpenIdx = selectedGroupIdx >= 0 ? selectedGroupIdx : 0;

      sortedGroups.forEach((grp, grpIdx) => {
        const rawItems = grp.items;
        const catKey = grp.key;
        const catLabel = grp.label;
        const det = mk('details', null, 'clean-tree-group');
        det.open = Boolean(q) ? grpIdx === 0 : (grpIdx === singleDefaultOpenIdx);
        det.setAttribute('data-preserve-key', `tree-layer:${catKey}`);
        det.setAttribute('data-graph-layer', catKey);
        det.append(mk('summary', `${catLabel} (${rawItems.length})`));
        const ul = mk('div', null, 'clean-tree-items');

        const enrichedItems = rawItems.map(f => {
          const rel = String(f.relPath || f.path || f.name || '');
          const slashIdx = rel.lastIndexOf('/');
          const fileBase = slashIdx >= 0 ? rel.slice(slashIdx + 1) : (f.name || rel);
          const fallbackIdent = (!f.displayTitle || !f.kindLabel) ? describeDocumentIdentity(rel, '') : null;
          return {
            entry: f,
            rel,
            humanName: f.displayTitle || fallbackIdent?.title || fileBase,
            kindLabel: f.kindLabel || fallbackIdent?.kindLabel || '',
          };
        });

        const segments = bucketTreeCategoryItemsBySharedPrefix(enrichedItems);
        for (const seg of segments) {
          if (seg.type === 'single') {
            ul.append(buildTreeRowEl(seg.item, { parentDetails: det }));
            continue;
          }
          const groupKey = `${catKey}::${seg.rawPrefix}`;
          const hasSelectedChild = Boolean(
            currentPreviewPath
            && !dlg.previewCollapsed
            && !dlg.previewAutoSelectedByRepo[curRepoId]
            && seg.groupItems.some(gi => gi.entry.relPath === currentPreviewPath),
          );
          const defaultExpanded = Boolean(q) || currentEntries.length <= 80 || hasSelectedChild;
          let groupExpanded = Object.hasOwn(repoPrefixOpenMap, groupKey) && !q
            ? Boolean(repoPrefixOpenMap[groupKey])
            : defaultExpanded;

          const groupWrap = mk('div', null, 'clean-tree-prefix-group');
          const groupBtn = mk('button', null, 'clean-tree-prefix-group-btn');
          groupBtn.type = 'button';
          groupBtn.setAttribute('role', 'treeitem');
          groupBtn.setAttribute('aria-expanded', groupExpanded ? 'true' : 'false');
          groupBtn.dataset.prefixGroup = seg.prefixTrimmed;
          groupBtn.dataset.fullLabel = `${seg.prefixTrimmed}（共 ${seg.groupItems.length} 份文件）`;
          groupBtn.setAttribute('data-full-label', `${seg.prefixTrimmed}（共 ${seg.groupItems.length} 份文件）`);
          const groupCaret = mk('span', groupExpanded ? '▾' : '▸', 'clean-tree-prefix-caret');
          groupCaret.setAttribute('aria-hidden', 'true');
          const groupLabel = mk('span', `${seg.prefixTrimmed} (${seg.groupItems.length})`, 'clean-tree-prefix-label');
          groupBtn.append(groupCaret, groupLabel);

          const groupBody = mk('div', null, 'clean-tree-prefix-group-items');
          groupBody.setAttribute('role', 'group');
          groupBody.hidden = !groupExpanded;

          const setGroupExpanded = nextOpen => {
            groupExpanded = Boolean(nextOpen);
            repoPrefixOpenMap[groupKey] = groupExpanded;
            groupBtn.setAttribute('aria-expanded', groupExpanded ? 'true' : 'false');
            groupCaret.textContent = groupExpanded ? '▾' : '▸';
            groupBody.hidden = !groupExpanded;
            syncRovingTabIndices(groupBtn);
          };

          groupBtn.addEventListener('click', () => {
            setGroupExpanded(!groupExpanded);
          });

          rovingEntries.push({
            btn: groupBtn,
            isSelected: false,
            isVisible: () => !det || det.open !== false,
          });
          bindRovingKeys(groupBtn, (ev, k) => {
            if (k === 'ArrowRight' && !groupExpanded) {
              ev.preventDefault?.();
              setGroupExpanded(true);
              return true;
            }
            if (k === 'ArrowLeft' && groupExpanded) {
              ev.preventDefault?.();
              setGroupExpanded(false);
              return true;
            }
            return false;
          });

          for (const gi of seg.groupItems) {
            groupBody.append(buildTreeRowEl(gi, {
              strippedPrefix: seg.rawPrefix,
              parentDetails: det,
              parentGroupBody: groupBody,
            }));
          }

          groupWrap.append(groupBtn, groupBody);
          ul.append(groupWrap);
        }

        det.append(ul);
        treeListHost.append(det);
      });
      syncRovingTabIndices(null);
    };
    treeSearch.addEventListener('input', () => {
      dlg.treeFilter = treeSearch.value;
      paintTreeList();
    });
    paintTreeList();
    treePane.append(treeHead, treeSearch, treeListHost);

    // Column 2: Stock Onboarding Tools + Pre-entry Readiness + Inline Preview + Real Streaming Dialogue + 4D Clarify + Blind Eval
    const centerPane = mk('section', null, 'st-card st-clean-center-pane');
    centerPane.setAttribute('data-testid', 'dialogue-center-pane');

    const hasSpreadsheetFiles = getTreeEntries().some(f => /\.(xlsx|xls|csv|tsv)$/i.test(String(f?.relPath || f?.path || f?.name || '')));
    const toolPills = mk('div', null, 'st-segmented-control clean-tools-seg');
    for (const [tKey, tLbl] of [
      ['profiles', '初始化项目配置'],
      ['sop-reverse', '从文档/笔记提取需求'],
      ...(hasSpreadsheetFiles || dlg.activeToolDrawer === 'sheet-guard' ? [['sheet-guard', '表格隐私扫描与替身']] : []),
      ['handoff', '承接历史会话交接'],
      ...(isUnconfigured ? [] : [['remediation', '存量体检队列']]),
    ]) {
      const active = dlg.activeToolDrawer === tKey;
      const b = testBtn(
        tLbl,
        `dialogue-tool-${tKey}`,
        `st-seg-btn${active ? ' is-active' : ''}`,
        () => {
          dlg.activeToolDrawer = active ? null : tKey;
          if (!active) {
            dlg.previewCollapsed = true;
            void loadWorkbenchToolData(tKey);
          }
          rerenderDialogue();
        },
      );
      toolPills.append(b);
    }

    // Pre-entry local CLI readiness card（缺环境或必装组件时优先置顶展示，确保 800px 窄屏一键安装也在首屏内）
    const preEntryCardEl = renderPreEntryReadinessCard(doc, {
      state,
      dlg,
      opts,
      apiPost,
      onToast,
      onRerender: rerenderDialogue,
    });
    if (!preEntryCardEl.hidden) {
      centerPane.append(preEntryCardEl);
    }

    const isReadinessBannerExpandedNow = Boolean(!preEntryCardEl.hidden && !preEntryCardEl.classList?.contains?.('is-compact'));
    const showToolsInline = isUnconfigured || Boolean(dlg.activeToolDrawer);
    if (showToolsInline) {
      const useSlimUnconf = isUnconfigured && !dlg.activeToolDrawer;
      const guideBar = mk(
        'div',
        null,
        isUnconfigured
          ? `st-notice-banner is-info clean-unconf-guide${useSlimUnconf ? ' is-slim-unconf' : ''}`
          : 'clean-tool-strip',
      );
      if (isUnconfigured) {
        guideBar.setAttribute('data-testid', 'dialogue-unconfigured-guide-card');
      }
      if (useSlimUnconf) {
        guideBar.append(
          mk('strong', '快速起步：', 'st-slim-unconf-label'),
          toolPills,
        );
      } else {
        const gTop = mk('div', null, 'st-focus-card-head');
        gTop.append(
          mk(
            'strong',
            isUnconfigured
              ? `快速起步工具（${curRepoName}）`
              : '存量收编与规范辅助工具',
          ),
          (() => {
            const rightMeta = mk('div', null, 'st-graph-controls');
            if (isUnconfigured && typeof apiPost === 'function') {
              const unregBtn = testBtn('从列表移除', 'dialogue-unregister-repo-btn', 'st-btn st-btn-xs', async () => {
                await apiPost('/api/studio/repos/unregister', { repoId: curRepoId }).catch(() => null);
                onToast?.(`已从工作台列表移出「${curRepoName}」（原文件夹未做任何改动）`, { tone: 'emerald' });
                await onRefreshRepo?.();
              });
              unregBtn.title = '仅从工作台项目列表中移除，原文件夹及文件一字不改';
              rightMeta.append(unregBtn);
            }
            return rightMeta;
          })(),
        );
        guideBar.append(gTop, toolPills);
      }
      centerPane.append(guideBar);
    }

    if (dlg.activeToolDrawer) {
      const drawerBox = mk('div', null, 'clean-tool-drawer');
      const drawerHead = mk('div', null, 'st-focus-card-head clean-tool-drawer-head');
      drawerHead.append(
        mk('span', '工具面板已展开（修改仅写入受控目标，随时可收起继续下方对话）', 'st-muted-xs'),
        testBtn('收起工具返回对话', 'dialogue-close-tool-drawer-btn', 'st-btn st-btn-xs', () => {
          dlg.activeToolDrawer = null;
          rerenderDialogue();
        }),
      );
      drawerBox.append(drawerHead);
      const wbOpts = {
        repoId: curRepoId,
        snap,
        writable,
        apiJson,
        onStateChange: () => rerenderDialogue(),
        onRefreshRepo,
        onToast,
        onCopyText,
        onOpenExecutionDrawer,
        onComposeProfile: async () => {
          if (typeof apiPost === 'function') {
            state.wbProfileComposed = await apiPost('/api/studio/workbench/profiles/compose', {
              specs: computeSelectedSpecs(),
              projectId: repo?.name || curRepoId || 'my-project',
              projectName: curRepoName || '我的研发项目',
            }).catch(err => ({ ok: false, error: err?.message || '组合失败' }));
          }
          rerenderDialogue();
        },
      };
      if (dlg.activeToolDrawer === 'profiles') {
        drawerBox.append(renderProfilesQaView(doc, state, wbOpts));
      } else if (dlg.activeToolDrawer === 'sop-reverse') {
        drawerBox.append(renderSopReverseView(doc, state, wbOpts));
      } else if (dlg.activeToolDrawer === 'remediation') {
        drawerBox.append(renderRemediationView(doc, state, wbOpts));
      } else if (dlg.activeToolDrawer === 'sheet-guard') {
        drawerBox.append(renderInlineSheetGuardCard(doc, cleanState, treeEntries, curRepoId, apiPost, onToast, () => rerenderDialogue()));
      } else if (dlg.activeToolDrawer === 'handoff') {
        drawerBox.append(renderInlineHandoffCard(doc, dlg, curRepoId, apiJson, apiPost, onToast, onRefreshRepo, () => rerenderDialogue(), () => void loadWorkbenchToolData('handoff')));
      }
      centerPane.append(drawerBox);
    }

    if (preEntryCardEl.hidden) {
      centerPane.append(preEntryCardEl);
    }

    // Inline collapsible file & sheet preview drawer (replaces 3rd column so #cleanRightProgressRail is never squeezed)
    const buildPreviewDrawerEl = () => {
      const ap = dlg.selectedPathByRepo[curRepoId] || '';
      const matchedEntry = ap
        ? getTreeEntries().find(f => f && (f.relPath === ap || f.path === ap))
        : null;
      const isReadinessBannerExpanded = Boolean(!preEntryCardEl.hidden && !preEntryCardEl.classList?.contains?.('is-compact'));
      return renderInlinePreviewDrawer(doc, {
        state,
        dlg,
        curRepoId,
        activePreviewPath: ap,
        activePreviewTitle: matchedEntry?.title || '',
        suppressAutoPreview: isReadinessBannerExpanded,
        apiPost,
        onEnableUiPack,
        onToast,
        loadFilePreview,
        loadSheetPage,
        getComposerEl: () => composerTaRef,
        onRerender: rerenderDialogue,
      });
    };
    let previewDrawerRef = buildPreviewDrawerEl();
    centerPane.append(previewDrawerRef);

    liveUpdaters = {
      isMounted: () => Boolean(shell.isConnected || host?.contains?.(shell)),
      repaintPreview: () => {
        if (!previewDrawerRef?.isConnected && !centerPane.contains?.(previewDrawerRef)) return;
        const nextDrawer = buildPreviewDrawerEl();
        if (typeof previewDrawerRef.replaceWith === 'function') {
          previewDrawerRef.replaceWith(nextDrawer);
        } else if (previewDrawerRef.parentNode?.replaceChild) {
          previewDrawerRef.parentNode.replaceChild(nextDrawer, previewDrawerRef);
        }
        previewDrawerRef = nextDrawer;
      },
      repaintTree: () => {
        const entriesNow = getTreeEntries();
        if (snap?.configStatus === 'unconfigured' && !dlg.selectedPathByRepo[curRepoId] && !dlg.previewDismissedByRepo[curRepoId] && entriesNow.length > 0) {
          const defPath = pickDefaultPreviewPath(entriesNow);
          dlg.selectedPathByRepo[curRepoId] = defPath;
          dlg.selectedFile = defPath;
          dlg.previewAutoSelectedByRepo[curRepoId] = true;
          if (!dlg.previewCollapsed) {
            loadFilePreview(defPath, { rerender: true });
          }
        }
        paintTreeList();
        liveUpdaters.repaintPreview();
        if (dlg.mentionsOpen) renderMentionsListInPlace();
      },
    };

    // 唯一实时智能体协作会话顶栏（关联对象 + 真实宿主徽标 + 实时运行/排队阶段 + Token 计数 + 换宿主分叉/异构复核）
    const activeMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || {};
    const envDataNow = resolveEnvData(opts, state, dlg);
    const activeHostId = activeMeta.hostId
      || envDataNow?.effectiveHostId
      || envDataNow?.preferredHostId
      || 'auto';
    const activeHostLabel = formatStudioHostLabel(activeHostId);
    const anchorTitleLabel = activeMeta.anchor?.title
      || activeMeta.title
      || curRepoName;
    const txnStat = dlg.txnStatusByRepo?.[curRepoId] || null;
    const queuedAhead = Number(txnStat?.queuedCount ?? txnStat?.waitingCount ?? 0) || 0;
    const isLeaseBusy = Boolean(txnStat?.locked || txnStat?.activeWriter);
    const turns = Array.isArray(dlg.turnsByRepo[curRepoId]) ? dlg.turnsByRepo[curRepoId] : [];
    const lastUsageTurn = [...turns].reverse().find(t => t?.usage);
    const usageObj = lastUsageTurn?.usage || activeMeta.usage || null;
    const totalTokens = usageObj
      ? Number(usageObj.occupancyTokens ?? ((Number(usageObj.inputTokens || 0) + Number(usageObj.outputTokens || 0)) || 0))
      : 0;
    const ratioPct = usageObj?.windowRatioBp ? (Number(usageObj.windowRatioBp) / 100).toFixed(1) : null;
    const tokenText = totalTokens > 0
      ? `Token ${totalTokens.toLocaleString()}${ratioPct ? ` (${ratioPct}%)` : ''}`
      : 'Token 0';

    const stageLabel = dlg.streamingActive
      ? (queuedAhead > 0 ? `排队中（前方 ${queuedAhead} 项事务）` : '运行中…')
      : (isLeaseBusy ? `写锁占用（排队 ${queuedAhead}）` : '就绪');
    const stageTone = dlg.streamingActive ? 'indigo' : (isLeaseBusy ? 'amber' : 'emerald');

    const chatHead = mk('div', null, 'st-focus-card-head st-session-topbar');
    chatHead.setAttribute('data-testid', 'studio-session-topbar');
    const chatHeadLeft = mk('div', null, 'st-graph-controls');
    chatHeadLeft.append(
      mk('strong', `协作会话 | ${anchorTitleLabel}`, 'st-primary-title'),
      badge(activeHostLabel, 'indigo'),
      badge(stageLabel, stageTone, { withDot: true }),
      (() => {
        const tokEl = badge(tokenText, 'zinc');
        tokEl.setAttribute('data-testid', 'session-topbar-token-count');
        tokEl.className = `${tokEl.className} st-tabular`;
        return tokEl;
      })(),
    );

    toggleTreeBtnRef = testBtn(
      `项目文件 (${getTreeEntries().length})`,
      'dialogue-toggle-file-tree-btn',
      `st-btn st-btn-xs${!treeCollapsedNow ? ' is-active' : ''}`,
      () => {
        const nextCollapsed = !treeCollapsedNow;
        writeDialogueTreePref(dlg, nextCollapsed ? 'collapsed' : 'open');
        applyTreeCollapsedState(nextCollapsed);
      },
    );
    toggleTreeBtnRef.setAttribute('aria-expanded', treeCollapsedNow ? 'false' : 'true');
    toggleTreeBtnRef.setAttribute('aria-controls', 'dialogue-file-tree');

    const readyCliList = (Array.isArray(envDataNow?.availableHosts) ? envDataNow.availableHosts : [])
      .filter(h => h && (h.available || h.ready));
    const altCliHost = readyCliList.find(h => {
      const hid = h.hostId || h.id;
      return hid && hid !== activeHostId;
    }) || null;

    const handleForkHostClick = async () => {
      if (typeof apiPost !== 'function' || !writable) return;
      const targetHost = altCliHost?.hostId || altCliHost?.id || 'auto';
      const existingSessionId = dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || '';
      const hasPersistedTurns = Boolean(existingSessionId && turns.length > 0);
      if (!hasPersistedTurns) {
        dlg.activeSessionMetaByRepo[curRepoId] = {
          ...activeMeta,
          hostId: targetHost,
          role: 'review',
          title: `独立复核：${anchorTitleLabel}`,
        };
        onToast?.(
          altCliHost
            ? `已切换下一轮会话引擎为 ${formatStudioHostLabel(targetHost)}（独立复核模式）`
            : '已切换为独立复核模式（当前仅 1 个可用 CLI，同模型自审不计独立审阅门禁）',
          { tone: altCliHost ? 'emerald' : 'amber' },
        );
        rerenderDialogue();
        return;
      }
      try {
        const forked = await apiPost('/api/studio/sessions/fork', {
          repo: curRepoId,
          sessionId: existingSessionId,
          hostId: targetHost,
          role: 'review',
          newTitle: `独立复核：${anchorTitleLabel}`,
          anchor: activeMeta.anchor || undefined,
        });
        if (forked?.sessionId) {
          dlg.activeSessionId = forked.sessionId;
          dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
          dlg.activeSessionMetaByRepo[curRepoId] = forked.session || {
            ...activeMeta,
            sessionId: forked.sessionId,
            hostId: targetHost,
            role: 'review',
            title: `独立复核：${anchorTitleLabel}`,
          };
          if (forked.session) {
            dlg.turnsByRepo[curRepoId] = hydrateSessionTurnsFromPayload(forked.session);
          }
        }
        opts.onSessionsChanged?.();
        onToast?.(
          altCliHost
            ? `已派生异构独立复核会话（宿主：${formatStudioHostLabel(targetHost)}）`
            : '已派生新复核分叉会话（当前仅 1 个可用 CLI，同模型自审不计独立审阅门禁）',
          { tone: altCliHost ? 'emerald' : 'amber' },
        );
        rerenderDialogue();
      } catch (err) {
        onToast?.(err?.message || '换宿主分叉失败', { tone: 'warn' });
      }
    };

    const forkHostBtn = testBtn(
      altCliHost ? `切换 ${formatStudioHostLabel(altCliHost.hostId || altCliHost.id)} 独立复核` : '切换引擎独立复核',
      'session-topbar-fork-host-btn',
      'st-btn st-btn-xs',
      handleForkHostClick,
      !writable || Boolean(dlg.streamingActive),
    );
    forkHostBtn.setAttribute('data-dispatch', 'think');

    const chatHeadRight = mk('div', null, 'st-graph-controls');
    chatHeadRight.append(
      toggleTreeBtnRef,
      forkHostBtn,
      testBtn('新建对话', 'dialogue-clear-turns-btn', 'st-btn st-btn-xs', () => {
        dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
        if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
        dlg.streamingActive = false;
        dlg.activeRunId = null;
        dlg.turnsByRepo[curRepoId] = [];
        dlg.activeSessionId = null;
        dlg.activeSessionByRepo[curRepoId] = null;
        dlg.activeSessionMetaByRepo[curRepoId] = { sessionId: null, title: curRepoName, role: 'clarify' };
        rerenderDialogue();
      }),
    );
    if (!activePreviewPath) {
      chatHeadRight.append(
        testBtn(
          Boolean(dlg.previewManualOpen) ? '收起内联预览 ▴' : '展开内联预览 ▾',
          'dialogue-toggle-preview-btn',
          'st-btn st-btn-xs',
          () => {
            dlg.previewManualOpen = !dlg.previewManualOpen;
            rerenderDialogue();
          },
        ),
      );
    }
    chatHead.append(chatHeadLeft, chatHeadRight);
    centerPane.append(chatHead);

    // 辅助函数：渲染按制品节点分组的结构化 Diff 卡片（智能体写入 vs 归属不明 + 确认采纳 / 放弃修订 + 409 CAS 提示）
    const renderTxnDiffCard = (txnId, changesList, extraMeta = {}) => {
      const safeChanges = Array.isArray(changesList) ? changesList : [];
      if (!txnId && safeChanges.length === 0) return null;
      const diffCard = mk('div', null, 'st-wb-subcard st-txn-diff-card');
      diffCard.setAttribute('data-testid', 'session-txn-diff-card');
      if (txnId) diffCard.setAttribute('data-txn-id', String(txnId));

      const dHead = mk('div', null, 'st-focus-card-head');
      dHead.append(
        mk('strong', `修订变更对比（${safeChanges.length} 处文件）`),
        badge(extraMeta.confirmed ? '已确认采纳' : (extraMeta.discarded ? '已放弃回滚' : '待确认'), extraMeta.confirmed ? 'emerald' : (extraMeta.discarded ? 'zinc' : 'amber'), { withDot: true }),
      );
      diffCard.append(dHead);

      const attributed = safeChanges.filter(c => c && c.attribution !== 'unattributed');
      const unattributed = safeChanges.filter(c => c && c.attribution === 'unattributed');

      const groupByArtifactNode = list => {
        const map = new Map();
        for (const ch of list) {
          const p = String(ch.path || ch.relPath || '').replace(/\\/g, '/');
          const segs = p.split('/').filter(Boolean);
          const groupTitle = segs[0] === 'artifacts'
            ? `制品层：${segs[1] || '通用'}`
            : (['packages', 'skills', 'scripts', 'src'].includes(segs[0]) ? '源码与技能实现' : '业务样表与说明文件');
          if (!map.has(groupTitle)) map.set(groupTitle, []);
          map.get(groupTitle).push(ch);
        }
        return [...map.entries()];
      };

      const renderDiffGroup = (heading, items, tone) => {
        if (items.length === 0) return;
        const gBox = mk('div', null, 'st-txn-diff-group');
        gBox.append(mk('div', `${heading} (${items.length})`, 'st-muted-xs'));
        for (const [nodeGroup, subItems] of groupByArtifactNode(items)) {
          const subLbl = mk('div', null, 'st-focus-title-row');
          subLbl.append(badge(nodeGroup, tone));
          gBox.append(subLbl);
          for (const ch of subItems) {
            const p = String(ch.path || ch.relPath || '未知文件');
            const op = ch.kind === 'created' || ch.op === 'add' ? '新增' : (ch.kind === 'deleted' || ch.op === 'delete' ? '删除' : '修改');
            const row = mk('div', null, 'st-txn-diff-row');
            row.setAttribute('data-diff-path', p);
            row.append(
              badge(op, op === '删除' ? 'rose' : (op === '新增' ? 'emerald' : 'indigo')),
              mk('span', humanizeDocumentBaseTitle(p, '') || p, 'st-primary-title'),
              mk('span', p, 'st-muted-xs'),
            );
            gBox.append(row);
          }
        }
        diffCard.append(gBox);
      };

      renderDiffGroup('智能体写入', attributed, 'indigo');
      renderDiffGroup('归属不明（疑似并发外部改动）', unattributed, 'amber');

      const actionFeedback = txnId ? dlg.txnActionMsgById?.[txnId] : null;
      if (actionFeedback) {
        diffCard.append(mk('div', actionFeedback.message, actionFeedback.isError ? 'st-wb-inline-error' : 'st-muted-xs'));
      }

      if (txnId && !extraMeta.confirmed && !extraMeta.discarded) {
        const dActs = mk('div', null, 'st-graph-controls');
        dActs.append(
          testBtn('确认采纳', `txn-confirm-btn-${txnId}`, 'st-btn st-btn-emerald st-btn-xs', async () => {
            if (typeof apiPost !== 'function' || !writable) return;
            try {
              await apiPost('/api/studio/txn/confirm', {
                repo: curRepoId,
                txnId,
                approveReviews: true,
              });
              dlg.txnActionMsgById[txnId] = { message: '已确认采纳本次修订并解除待确认门禁。', isError: false };
              if (typeof apiJson === 'function') {
                dlg.txnsByRepo[curRepoId] = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => dlg.txnsByRepo[curRepoId]);
              }
              await opts.onRefreshEnvAndRail?.();
              opts.onSessionsChanged?.();
              onToast?.('已确认采纳修订事务', { tone: 'emerald' });
              rerenderDialogue();
            } catch (err) {
              dlg.txnActionMsgById[txnId] = { message: err?.message || '确认采纳失败', isError: true };
              onToast?.(dlg.txnActionMsgById[txnId].message, { tone: 'warn' });
              rerenderDialogue();
            }
          }, !writable),
          testBtn('放弃修订', `txn-discard-btn-${txnId}`, 'st-btn st-btn-xs', async () => {
            if (typeof apiPost !== 'function' || !writable) return;
            try {
              await apiPost('/api/studio/txn/discard', {
                repo: curRepoId,
                txnId,
              });
              dlg.txnActionMsgById[txnId] = { message: '已按前像原子放弃修订并恢复原文件。', isError: false };
              if (typeof apiJson === 'function') {
                dlg.txnsByRepo[curRepoId] = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => dlg.txnsByRepo[curRepoId]);
              }
              await opts.onRefreshEnvAndRail?.();
              opts.onSessionsChanged?.();
              onToast?.('已放弃本次修订', { tone: 'emerald' });
              rerenderDialogue();
            } catch (err) {
              const { status, code } = extractErrorCodeAndStatus(err);
              const isSuperseded = status === 409 || code === 'ROLLBACK_SUPERSEDED';
              const msg = isSuperseded
                ? '目标文件已被后续修订覆盖（409 ROLLBACK_SUPERSEDED），已保护最新改动未被回滚覆盖，请核对最新变更后再处理。'
                : (err?.message || '放弃修订失败');
              dlg.txnActionMsgById[txnId] = { message: msg, isError: true };
              onToast?.(msg, { tone: 'warn' });
              rerenderDialogue();
            }
          }, !writable),
        );
        diffCard.append(dActs);
      }
      return diffCard;
    };

    // 若后端存在待确认事务（跨刷新保留），在对话流顶部展示待确认 Diff 卡片
    const pendingTxnItems = Array.isArray(dlg.txnsByRepo?.[curRepoId]?.pendingConfirmItems)
      ? dlg.txnsByRepo[curRepoId].pendingConfirmItems
      : [];
    const shownTxnIds = new Set();

    // Turns Stream
    const streamEl = mk('div', null, 'acp-stream clean-dialogue-stream');
    streamEl.setAttribute('data-preserve-scroll', 'clean-dialogue-stream');
    if (turns.length === 0) {
      const emptyBox = mk('div', null, `st-card clean-dialogue-empty${isReadinessBannerExpandedNow ? ' is-compact-welcome' : ''}`);
      if (isReadinessBannerExpandedNow) {
        emptyBox.append(
          mk('strong', `已挂载真实项目：${curRepoName}`),
          mk('span', '直接描述目标或在下方输入框键入 @ 引用左侧项目文件即可开聊。', 'st-muted-xs'),
        );
      } else {
        emptyBox.append(
          mk('strong', `已挂载真实项目：${curRepoName}`),
          mk('p', '直接描述您的目标、规则修订或分析问题；在输入框键入 @，或在「项目文件」预览栏点击「@引用」即可把真实项目文件送入对话上下文。', 'st-muted-xs'),
        );
      }
      streamEl.append(emptyBox);
    } else {
      turns.forEach((turn, idx) => {
        const msgCard = mk('div', null, `st-focus-subpanel acp-turn is-${turn.role || 'assistant'}`);
        const headRow = mk('div', null, 'st-focus-card-head');
        const turnLeft = mk('div', null, 'st-graph-controls');
        turnLeft.append(mk('strong', turn.role === 'user' ? '制定人' : '智能体'));
        if (turn.role === 'assistant' && turn.hostId) {
          turnLeft.append(badge(formatStudioHostLabel(turn.hostId), 'indigo'));
        }
        const stBadgeText = turn.isStreaming
          ? '流式输出中…'
          : (turn.stopReason === 'permission_denied' ? '等待权限授权' : (turn.aborted ? '已中止待纠偏' : '已完成'));
        const stBadgeTone = turn.isStreaming
          ? 'indigo'
          : (turn.stopReason === 'permission_denied' || turn.aborted ? 'amber' : 'zinc');
        headRow.append(turnLeft, badge(stBadgeText, stBadgeTone));
        msgCard.append(headRow);
        if (turn.thought) {
          const thDet = mk('details', null, 'clean-thought-fold');
          thDet.setAttribute('data-preserve-key', `thought:${turn.id}`);
          thDet.append(mk('summary', `思考过程 (${turn.thoughtSeconds || '0.4'}s)`));
          const thBody = mk('div', turn.thought, 'st-muted-xs');
          thBody.setAttribute('data-clean-thought-body', turn.id);
          thDet.append(thBody);
          msgCard.append(thDet);
        }
        const bodyHost = mk('div', null, 'st-md-prose');
        if (turn.role === 'user') {
          bodyHost.textContent = turn.text || '';
        } else {
          let renderer = dlg.turnRenderers.get(turn.id);
          if (!renderer || renderer.container !== bodyHost) {
            renderer = new StreamingBlockRenderer(bodyHost, {
              doc,
              turnId: turn.id,
              scrollContainer: streamEl,
              uiPacks: state.v8?.uiPacks || {},
              onEnablePack: onEnableUiPack,
            });
            dlg.turnRenderers.set(turn.id, renderer);
          }
          renderer.update(turn.text || '', { isFinal: !turn.isStreaming });
        }
        msgCard.append(bodyHost);

        // 内联渲染按制品节点分组的 Diff 卡片
        if (turn.role === 'assistant' && !turn.isStreaming && (turn.txnId || (Array.isArray(turn.changes) && turn.changes.length > 0))) {
          if (turn.txnId) shownTxnIds.add(turn.txnId);
          const diffEl = renderTxnDiffCard(turn.txnId, turn.changes || turn.fileDiffs || []);
          if (diffEl) msgCard.append(diffEl);
        }

        // 遇 permission_denied 渲染「授权并续跑」
        if (turn.role === 'assistant' && !turn.isStreaming && turn.stopReason === 'permission_denied') {
          const authCard = mk('div', null, 'st-notice-banner is-warn st-session-auth-card');
          authCard.setAttribute('data-testid', 'session-permission-denied-card');
          authCard.append(
            mk('span', '该步骤触及写文件或测试执行权限边界（permission_denied），经您确认后可授权续跑：'),
            (() => {
              const authBtn = testBtn('授权并续跑', 'session-authorize-continue-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
                if (typeof apiPost !== 'function' || !writable || dlg.streamingActive) return;
                dlg.streamingActive = true;
                rerenderDialogue();
                try {
                  const cont = await apiPost('/api/studio/sessions/authorize-continue', {
                    repo: curRepoId,
                    sessionId: turn.serverSessionId || dlg.activeSessionId || curRepoId,
                    parentTxnId: turn.txnId || undefined,
                    toolProfile: 'code_and_test',
                    hostId: turn.hostId || activeHostId || 'auto',
                  });
                  turn.stopReason = 'authorized_continued';
                  if (cont?.streamUrl && typeof EventSource !== 'undefined') {
                    const authStreamSeq = (dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1);
                    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
                    const contTurn = {
                      id: `a-auth-${Date.now()}`,
                      role: 'assistant',
                      thought: '已获用户授权，继续执行受控步骤…',
                      text: '',
                      isStreaming: true,
                      serverSessionId: cont.sessionId || dlg.activeSessionId,
                      hostId: cont.hostId || turn.hostId,
                    };
                    turns.push(contTurn);
                    rerenderDialogue();
                    const es = createResilientEventSource(cont.streamUrl, {
                      events: {
                        thought_delta(ev) {
                          if (dlg.streamSeq !== authStreamSeq) return;
                          try {
                            const d = JSON.parse(ev.data || '{}');
                            contTurn.thought = `${contTurn.thought}${d.delta || ''}`;
                            const thEl = host.querySelector?.(`[data-clean-thought-body="${contTurn.id}"]`);
                            if (thEl) thEl.textContent = contTurn.thought;
                          } catch {}
                        },
                        message_delta(ev) {
                          if (dlg.streamSeq !== authStreamSeq) return;
                          try {
                            const d = JSON.parse(ev.data || '{}');
                            contTurn.text = `${contTurn.text}${d.delta || ''}`;
                            dlg.turnRenderers.get(contTurn.id)?.update(contTurn.text, { isFinal: false });
                          } catch {}
                        },
                        turn_complete(ev) {
                          if (dlg.streamSeq !== authStreamSeq) return;
                          try {
                            const d = JSON.parse(ev.data || '{}');
                            if (d.txnId) contTurn.txnId = d.txnId;
                            if (Array.isArray(d.changes)) contTurn.changes = d.changes;
                            if (d.usage) contTurn.usage = d.usage;
                            if (d.stopReason) contTurn.stopReason = d.stopReason;
                          } catch {}
                          if (dlg.eventSource === es) dlg.eventSource = null;
                          dlg.streamingActive = false;
                          contTurn.isStreaming = false;
                          opts.onSessionsChanged?.();
                          rerenderDialogue();
                        },
                      },
                      onReconnecting({ attempt, maxRetries }) {
                        if (dlg.streamSeq !== authStreamSeq) return;
                        onToast?.(`流式连接暂时中断，正在自动续连（第 ${attempt}/${maxRetries} 次）…`, { tone: 'zinc', durationMs: 2200 });
                      },
                      onReconnected() {
                        if (dlg.streamSeq !== authStreamSeq) return;
                        onToast?.('授权续跑流式连接已恢复', { tone: 'emerald', durationMs: 2000 });
                      },
                      onExhausted() {
                        if (dlg.streamSeq !== authStreamSeq) return;
                        if (dlg.eventSource === es) dlg.eventSource = null;
                        dlg.streamingActive = false;
                        contTurn.isStreaming = false;
                        if (!contTurn.text) contTurn.text = '流式通道多次重连未恢复，已保留既有状态。';
                        onToast?.('流式连接中断且自动续连已达上限，已保留既有内容', { tone: 'warn' });
                        rerenderDialogue();
                      },
                    });
                    dlg.eventSource = es;
                    return;
                  }
                  dlg.streamingActive = false;
                  onToast?.('已授权并续跑完成', { tone: 'emerald' });
                  opts.onSessionsChanged?.();
                  rerenderDialogue();
                } catch (err) {
                  dlg.streamingActive = false;
                  onToast?.(err?.message || '授权续跑失败', { tone: 'warn' });
                  rerenderDialogue();
                }
              }, !writable || Boolean(dlg.streamingActive));
              authBtn.setAttribute('data-dispatch', 'exec');
              return authBtn;
            })(),
          );
          msgCard.append(authCard);
        }

        if (turn.role === 'assistant' && !turn.isStreaming) {
          const foot = mk('div', null, 'st-focus-title-row');
          const forkTurnBtn = testBtn('从本轮分叉对话', `clean-acp-fork-btn-${idx}`, 'st-btn st-btn-xs', async () => {
            if (typeof apiPost !== 'function') return;
            const forked = await apiPost('/api/studio/sessions/fork', {
              repo: curRepoId,
              sessionId: turn.serverSessionId || dlg.activeSessionId || curRepoId,
              fromTurnIndex: Number.isInteger(turn.serverTurnIndex) ? turn.serverTurnIndex : idx,
            }).catch(() => null);
            if (forked?.sessionId) {
              dlg.activeSessionId = forked.sessionId;
              dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
            }
            opts.onSessionsChanged?.();
            onToast?.('已从当前轮次原地分叉新会话（原记录零修改）', { tone: 'emerald' });
            rerenderDialogue();
          });
          forkTurnBtn.setAttribute('data-dispatch', 'think');
          foot.append(forkTurnBtn);
          msgCard.append(foot);
        }
        streamEl.append(msgCard);
      });
    }

    for (const pItem of pendingTxnItems) {
      if (!pItem?.txnId || shownTxnIds.has(pItem.txnId)) continue;
      const pChanges = (pItem.paths || []).map(p => ({ path: p, kind: 'modified', attribution: 'attributed' }));
      const diffEl = renderTxnDiffCard(pItem.txnId, pChanges);
      if (diffEl) streamEl.append(diffEl);
    }
    centerPane.append(streamEl);

    // Persistent Mentions Popover (NEVER destroys composer on @)
    const mPop = mk('div', null, 'mentions-pop hidden');
    mPop.id = 'cleanAcpMentionsPopover';
    mPop.setAttribute('data-testid', 'clean-acp-mentions-popover');
    mPop.hidden = !dlg.mentionsOpen;
    mentionsPopoverRef = mPop;
    centerPane.append(mPop);

    const compWrap = mk('div', null, 'st-focus-chat-input-row');
    compWrap.setAttribute('data-testid', 'clean-dialogue-composer-row');
    const compTa = mk('textarea', null, 'launcher-textarea');
    compTa.id = 'cleanAcpComposerInput';
    compTa.setAttribute('data-testid', 'clean-acp-composer-input');
    compTa.setAttribute('data-clean-composer', 'clean-dialogue-composer-input');
    compTa.setAttribute('data-preserve-focus', 'clean-acp-composer');
    compTa.placeholder = '描述任务目标、规则修订，或键入 @ 引用当前项目真实文件…';
    compTa.value = dlg.composerText || '';
    composerTaRef = compTa;
    compTa.addEventListener('input', async () => {
      dlg.composerText = compTa.value;
      const cursorPos = Number.isInteger(compTa.selectionStart) ? compTa.selectionStart : compTa.value.length;
      const beforeCursor = compTa.value.slice(0, cursorPos);
      const endsWithAt = /(?:^|[^A-Za-z0-9._-])@([^\s@]*)$/.exec(beforeCursor);
      if (endsWithAt) {
        const needReload = dlg.mentionsRepoId !== curRepoId || !dlg.mentionsItems.length;
        if (needReload) {
          dlg.mentionsRepoId = curRepoId;
          if (typeof apiJson === 'function') {
            const mRes = await apiJson(`/api/studio/explore/mentions?repo=${encodeURIComponent(curRepoId)}&q=${encodeURIComponent(endsWithAt[1] || '')}`).catch(() => null);
            if (Array.isArray(mRes?.items) && mRes.items.length > 0) {
              dlg.mentionsItems = mRes.items;
            }
          }
          if (!dlg.mentionsItems.length && Array.isArray(treeEntries) && treeEntries.length > 0) {
            dlg.mentionsItems = treeEntries.slice(0, 20).map(e => ({
              relPath: e.relPath,
              label: e.title || e.relPath,
              kind: e.kind || 'file',
            }));
          }
        }
        dlg.mentionsOpen = true;
        renderMentionsListInPlace();
      } else if (dlg.mentionsOpen) {
        dlg.mentionsOpen = false;
        renderMentionsListInPlace();
      }
    });
    renderMentionsListInPlace();

    const dispatchSendPrompt = async (safePrompt, sendExtra = {}, { fromOverride = false } = {}) => {
      if (!safePrompt || dlg.streamingActive) return;
      if (!Array.isArray(dlg.turnsByRepo[curRepoId])) dlg.turnsByRepo[curRepoId] = [];
      const curTurns = dlg.turnsByRepo[curRepoId];
      const userTurn = { id: `u-${Date.now()}`, role: 'user', text: safePrompt };
      const assistantTurn = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        thought: '正在检索项目目录与业务上下文…',
        thoughtSeconds: '0.3',
        text: '',
        isStreaming: true,
        hostId: sendExtra.hostId || activeHostId || 'auto',
      };
      curTurns.push(userTurn, assistantTurn);
      if (!fromOverride) {
        dlg.composerText = '';
      }
      dlg.mentionsOpen = false;
      if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
      const myStreamSeq = (dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1);
      dlg.streamingActive = true;
      rerenderDialogue();

      try {
        const envData = resolveEnvData(opts, state, dlg);
        const started = typeof apiPost === 'function'
          ? await apiPost('/api/studio/sessions/send', {
              repo: curRepoId,
              sessionId: dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || undefined,
              hostId: sendExtra.hostId || envData?.preferredHostId || 'auto',
              dispatchTier: sendExtra.dispatchTier || 'think',
              role: sendExtra.role || activeMeta.role || undefined,
              anchor: sendExtra.anchor || activeMeta.anchor || undefined,
              title: sendExtra.title || activeMeta.title || undefined,
              reviewTargets: Array.isArray(sendExtra.reviewTargets) ? sendExtra.reviewTargets : undefined,
              prompt: safePrompt,
              message: safePrompt,
            })
          : { ok: true, localEcho: true };
        if (dlg.streamSeq !== myStreamSeq || !dlg.streamingActive) {
          assistantTurn.isStreaming = false;
          return;
        }
        dlg.activeRunId = started?.runId || null;
        if (started?.sessionId) {
          dlg.activeSessionId = started.sessionId;
          dlg.activeSessionByRepo[curRepoId] = started.sessionId;
          dlg.activeSessionMetaByRepo[curRepoId] = {
            ...activeMeta,
            sessionId: started.sessionId,
            hostId: started.hostId || sendExtra.hostId || activeHostId,
            ...(sendExtra.anchor ? { anchor: sendExtra.anchor } : {}),
            ...(sendExtra.title ? { title: sendExtra.title } : {}),
          };
        }
        assistantTurn.serverSessionId = dlg.activeSessionId;
        if (started?.hostId) assistantTurn.hostId = started.hostId;
        if (Number.isInteger(started?.turnIndex)) assistantTurn.serverTurnIndex = started.turnIndex;

        if (started?.streamUrl && typeof EventSource !== 'undefined') {
          if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} }
          const updateStreamTurn = isFinal => {
            const renderer = dlg.turnRenderers.get(assistantTurn.id);
            if (renderer) renderer.update(assistantTurn.text, { isFinal });
          };
          const es = createResilientEventSource(started.streamUrl, {
            events: {
              thought_delta(ev) {
                if (dlg.streamSeq !== myStreamSeq) return;
                try {
                  const d = JSON.parse(ev.data || '{}');
                  assistantTurn.thought = `${assistantTurn.thought}${d.delta || ''}`;
                  const thEl = host.querySelector?.(`[data-clean-thought-body="${assistantTurn.id}"]`);
                  if (thEl) thEl.textContent = assistantTurn.thought;
                } catch {}
              },
              message_delta(ev) {
                if (dlg.streamSeq !== myStreamSeq) return;
                try {
                  const d = JSON.parse(ev.data || '{}');
                  assistantTurn.text = `${assistantTurn.text}${d.delta || ''}`;
                  updateStreamTurn(false);
                } catch {}
              },
              permission_denied() {
                if (dlg.streamSeq !== myStreamSeq) return;
                assistantTurn.stopReason = 'permission_denied';
              },
              async turn_complete(ev) {
                if (dlg.streamSeq !== myStreamSeq) return;
                try {
                  const d = JSON.parse(ev.data || '{}');
                  if (d.txnId) assistantTurn.txnId = d.txnId;
                  if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                  if (d.usage) assistantTurn.usage = d.usage;
                  if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                  if (d.hostId) assistantTurn.hostId = d.hostId;
                  if (d.aborted) assistantTurn.aborted = true;
                } catch {}
                if (dlg.eventSource === es) dlg.eventSource = null;
                dlg.streamingActive = false;
                assistantTurn.isStreaming = false;
                updateStreamTurn(true);
                if (typeof apiJson === 'function') {
                  const [cRes, tRes] = await Promise.all([
                    apiJson(`/api/studio/clarify-state?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
                    apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => null),
                  ]);
                  if (cRes?.ok !== false && cRes) {
                    dlg.clarifyStateByRepo[curRepoId] = cRes;
                    if (cRes.clarify) dlg.clarifyDraftByRepo[curRepoId] = cRes.clarify;
                  }
                  if (tRes?.ok !== false && tRes) dlg.txnsByRepo[curRepoId] = tRes;
                }
                if (dlg.streamSeq !== myStreamSeq) return;
                opts.onSessionsChanged?.();
                await opts.onRefreshEnvAndRail?.();
                if (dlg.streamSeq !== myStreamSeq) return;
                rerenderDialogue();
              },
            },
            onReconnecting({ attempt, maxRetries }) {
              if (dlg.streamSeq !== myStreamSeq) return;
              onToast?.(`流式连接暂时中断，正在携带断点自动续连（第 ${attempt}/${maxRetries} 次）…`, { tone: 'zinc', durationMs: 2200 });
            },
            onReconnected() {
              if (dlg.streamSeq !== myStreamSeq) return;
              onToast?.('流式连接已续连，继续接收输出', { tone: 'emerald', durationMs: 2000 });
            },
            onExhausted() {
              if (dlg.streamSeq !== myStreamSeq) return;
              if (dlg.eventSource === es) dlg.eventSource = null;
              dlg.streamingActive = false;
              assistantTurn.isStreaming = false;
              updateStreamTurn(true);
              if (!assistantTurn.text) assistantTurn.text = '流式通道多次重连未恢复，请稍后重试。';
              onToast?.('流式通道重连已达上限，已保留已接收输出', { tone: 'warn' });
              rerenderDialogue();
            },
          });
          dlg.eventSource = es;
          return;
        }
        dlg.streamingActive = false;
        assistantTurn.isStreaming = false;
        assistantTurn.text = started?.reply || started?.message || `已接收指令并关联项目「${curRepoName}」上下文。`;
        opts.onSessionsChanged?.();
        rerenderDialogue();
      } catch (err) {
        if (dlg.streamSeq !== myStreamSeq) {
          assistantTurn.isStreaming = false;
          return;
        }
        dlg.streamingActive = false;
        const { status, code } = extractErrorCodeAndStatus(err);
        if (status === 409 && code === 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED') {
          const uIdx = curTurns.indexOf(userTurn);
          if (uIdx >= 0) curTurns.splice(uIdx, 1);
          const aIdx = curTurns.indexOf(assistantTurn);
          if (aIdx >= 0) curTurns.splice(aIdx, 1);
          const clientCheck = inspectClientChatSensitivity(safePrompt);
          if (!fromOverride && state?.repoId === curRepoId) dlg.composerText = safePrompt;
          dlg.redactionModal = {
            rawText: safePrompt,
            maskedText: err?.payload?.maskedText || clientCheck.maskedText,
            reasons: err?.payload?.reasons || clientCheck.reasons,
            reasonLabels: clientCheck.reasonLabels,
            tableColumns: clientCheck.tableColumns,
            sensitiveColumns: clientCheck.sensitiveColumns,
            selectedColKeys: clientCheck.sensitiveColumns.map(c => c.key),
          };
          onToast?.(err?.message || '检测到敏感信息，请确认脱敏版本后再发送', { tone: 'warn' });
          rerenderDialogue();
          return;
        }
        assistantTurn.isStreaming = false;
        assistantTurn.failed = true;
        if (!fromOverride && state?.repoId === curRepoId && !String(dlg.composerText || '').trim()) {
          dlg.composerText = safePrompt;
        }
        assistantTurn.text = `发送对话失败（已为你保留输入草稿）：${err?.message || '请确认本机 CLI 与后端服务状态'}`;
        onToast?.(assistantTurn.text, { tone: 'error' });
        rerenderDialogue();
      }
    };

    const triggerSend = async (overridePrompt = null, sendExtra = {}) => {
      const fromOverride = overridePrompt !== null && overridePrompt !== undefined;
      const prompt = String(overridePrompt ?? compTa.value ?? dlg.composerText ?? '').trim();
      if (!prompt || dlg.streamingActive) return;
      const isIntranetTier = state?.navState?.securityTier === 'intranet' || state?.navState?.securityTier === 'intranet_private';
      if (!isIntranetTier) {
        const sensCheck = inspectClientChatSensitivity(prompt);
        if (sensCheck.intercepted) {
          if (!fromOverride) dlg.composerText = prompt;
          dlg.redactionModal = {
            rawText: prompt,
            maskedText: sensCheck.maskedText,
            reasons: sensCheck.reasons,
            reasonLabels: sensCheck.reasonLabels,
            tableColumns: sensCheck.tableColumns,
            sensitiveColumns: sensCheck.sensitiveColumns,
            selectedColKeys: sensCheck.sensitiveColumns.map(c => c.key),
          };
          rerenderDialogue();
          return;
        }
      }
      await dispatchSendPrompt(prompt, sendExtra, { fromOverride });
    };

    const sendBtn = testBtn('发送', 'clean-acp-send-btn', 'st-btn', () => { void triggerSend(); });
    sendBtn.setAttribute('data-dispatch', 'think');
    const abortBtn = testBtn('中止并追加纠偏', 'clean-acp-abort-btn', 'st-btn', async () => {
      dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
      if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
      dlg.streamingActive = false;
      if (typeof apiPost === 'function' && dlg.activeRunId) {
        await apiPost('/api/studio/sessions/abort', { sessionId: dlg.activeSessionId, runId: dlg.activeRunId }).catch(() => null);
      }
      onToast?.('已中止当前轮次，请在输入框追加纠偏说明后继续发送', { tone: 'amber' });
      rerenderDialogue();
      try { composerTaRef?.focus?.({ preventScroll: true }); } catch {}
    });
    abortBtn.hidden = !dlg.streamingActive;
    abortBtn.classList?.toggle('hidden', !dlg.streamingActive);
    compWrap.append(compTa, sendBtn, abortBtn);
    centerPane.append(compWrap);

    // 只读四维体检胶囊 + 人话拍板卡（已彻底拆除旧 4 格手填澄清表单）
    clarifyFoldCardEl = renderClarifyHealthBar(doc, {
      dlg,
      opts,
      curRepoId,
      writable,
      apiPost,
      onToast,
      onRerender: rerenderDialogue,
      onSendQuickPrompt: label => triggerSend(label, { dispatchTier: 'think', role: 'clarify' }),
      onTriggerBuild: () => triggerSend(
        '四维澄清与红线数值已确认，请按当前口径生成初版需求/设计制品并运行样例试跑验证。',
        { dispatchTier: 'exec', role: 'build', title: `生成初版：${curRepoName}` },
      ),
      lpDimMap,
      confirmedDims,
    });
    centerPane.append(clarifyFoldCardEl);

    if (dlg.redactionModal) {
      const redModal = renderChatRedactionModal(doc, {
        dlg,
        onConfirmSend: maskedText => {
          dlg.redactionModal = null;
          void dispatchSendPrompt(maskedText);
        },
        onCancel: () => {
          dlg.redactionModal = null;
          rerenderDialogue();
        },
      });
      if (redModal) centerPane.append(redModal);
    }

    shell.append(treePane, centerPane);
    pageRoot.append(shell);

    // Tier 3: 默认折叠的辅助工具与工程诊断区
    const toolsFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    toolsFold.setAttribute('data-testid', 'dialogue-tools-fold');
    toolsFold.setAttribute('data-preserve-key', 'dialogue-tools-fold');
    toolsFold.append(mk('summary', '辅助导入、表格脱敏与存量体检工具'));
    const foldBody = mk('div', null, 'st-page-diagnostics-body');
    if (!showToolsInline) {
      foldBody.append(toolPills);
    }
    foldBody.append(mk(
      'div',
      `当前目录扫描文件 ${treeEntries.length} 份 | 会话草稿按工作区独立目录隔离保存`,
      'st-muted-xs st-tabular',
    ));
    toolsFold.append(foldBody);
    pageRoot.append(toolsFold);

    host.append(pageRoot);

    // 消费跨模块锚定会话派发队列（如审阅修订 / 需求探讨 / 测试分析 / #RET 退回修复）
    if (dlg.pendingAnchorDispatch && dlg.pendingAnchorDispatch.repoId === curRepoId) {
      const pending = dlg.pendingAnchorDispatch;
      dlg.pendingAnchorDispatch = null;
      if (pending.autoSend && pending.prompt && !dlg.streamingActive) {
        queueMicrotask(() => {
          void triggerSend(pending.prompt, {
            dispatchTier: pending.dispatchTier || 'think',
            role: pending.role,
            anchor: pending.anchor,
            title: pending.title,
            reviewTargets: pending.reviewTargets,
          });
        });
      }
    }
  }, { doc });
  opts.onAfterModuleRender?.();
}

function renderInlineSheetGuardCard(doc, cleanState, treeEntries, repoId, apiPost, onToast, onRerender) {
  const { mk, badge, testBtn } = createDom(doc);
  const sg = cleanState.dialogue.sheetGuard;
  const sheets = treeEntries.filter(e => e.category === 'spreadsheets');
  if (!sg.selectedPath && sheets.length > 0) sg.selectedPath = sheets[0].relPath;

  const box = mk('div', null, 'st-card st-wb-panel-card');
  box.setAttribute('data-testid', 'dialogue-sheet-guard-card');
  const head = mk('div', null, 'st-focus-card-head');
  head.append(mk('strong', '选表防泄密探针与仿真替身'), badge('公网脱敏守卫', 'emerald'));
  box.append(head, mk('p', '选择工作区表格文件或输入路径，自动枚举工作表、扫描敏感列并生成脱敏替身，绝不让原始底价/个人隐私外传。', 'st-muted-xs'));

  const row = mk('div', null, 'st-graph-controls');
  if (sheets.length > 0) {
    const sel = mk('select', null, 'st-select');
    sel.style.maxWidth = '320px';
    for (const s of sheets) {
      const opt = mk('option', s.relPath);
      opt.value = s.relPath;
      if (s.relPath === sg.selectedPath) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => { sg.selectedPath = sel.value; });
    row.append(sel);
  } else {
    const inp = mk('input', null, 'st-input');
    inp.style.maxWidth = '320px';
    inp.placeholder = '输入仓库内 .xlsx / .csv 相对路径…';
    inp.value = sg.selectedPath || '';
    inp.addEventListener('input', () => { sg.selectedPath = inp.value; });
    row.append(inp);
  }

  row.append(testBtn(sg.loading ? '探测中…' : '探测工作表', 'dialogue-sheet-inspect-btn', 'st-btn st-btn-xs', async () => {
    if (!sg.selectedPath || typeof apiPost !== 'function') return;
    sg.loading = true;
    sg.error = null;
    onRerender();
    try {
      const res = await apiPost('/api/studio/sheets/inspect', { repo: repoId, xlsxPath: sg.selectedPath });
      sg.inspectRes = res;
      sg.selectedSheets = (res?.sheets || [])
        .map(s => (typeof s === 'string' ? s : (s?.sheetName || s?.name || '')))
        .filter(Boolean)
        .slice(0, 3);
      sg.scanRes = null;
      sg.surrogateRes = null;
    } catch (err) {
      sg.error = err?.message || '工作表探测失败';
    } finally {
      sg.loading = false;
      onRerender();
    }
  }, sg.loading || !sg.selectedPath));
  box.append(row);

  if (sg.error) box.append(mk('div', sg.error, 'st-wb-inline-error'));

  if (sg.inspectRes?.sheets?.length > 0) {
    const pickBar = mk('div', null, 'st-focus-title-row');
    sg.inspectRes.sheets.forEach((sh, idx) => {
      const sName = typeof sh === 'string' ? sh : (sh?.sheetName || sh?.name || '');
      if (!sName) return;
      const checked = sg.selectedSheets.includes(sName);
      const byteNote = sg.inspectRes?.sheetBytesRead && Object.hasOwn(sg.inspectRes.sheetBytesRead, sName)
        ? ` (${sg.inspectRes.sheetBytesRead[sName]} 字节)`
        : '';
      const chip = mk('button', `${checked ? '[已选] ' : ''}${sName}${byteNote}`, `st-btn st-btn-xs${checked ? ' is-active' : ''}`);
      chip.type = 'button';
      chip.setAttribute('data-testid', `dialogue-sheet-chip-${idx}`);
      chip.setAttribute('data-sheet-name', sName);
      chip.addEventListener('click', () => {
        const set = new Set(sg.selectedSheets);
        if (set.has(sName)) set.delete(sName);
        else set.add(sName);
        sg.selectedSheets = [...set];
        onRerender();
      });
      pickBar.append(chip);
    });
    pickBar.append(testBtn('扫描敏感列并生成替身', 'dialogue-sheet-scan-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      if (typeof apiPost !== 'function') return;
      sg.loading = true;
      sg.error = null;
      onRerender();
      try {
        const res = await apiPost('/api/studio/sheets/scan', {
          repo: repoId,
          xlsxPath: sg.selectedPath,
          selectedSheetNames: sg.selectedSheets,
          includeSurrogate: true,
        });
        sg.scanRes = res;
        sg.surrogateRes = res?.surrogate || null;
        onToast?.('工作表扫描完成：未检出敏感列外传风险', { tone: 'emerald' });
      } catch (err) {
        if (err?.payload && (err.payload.intercepted || err.payload.code === 'PUBLIC_SENSITIVE_SHEET_INTERCEPTED' || err.payload.sheetBytesRead)) {
          sg.scanRes = err.payload;
          sg.surrogateRes = err.payload.surrogate || null;
          onToast?.('已拦截敏感列并自动生成仿真替身样本', { tone: 'amber' });
        } else {
          sg.error = err?.message || '敏感列扫描失败';
        }
      } finally {
        sg.loading = false;
        onRerender();
      }
    }, sg.loading || sg.selectedSheets.length === 0));
    box.append(pickBar);
  }

  if (sg.scanRes) {
    const sCard = mk('div', null, 'st-wb-subcard');
    sCard.setAttribute('data-testid', 'dialogue-sheet-scan-result');
    const excluded = Array.isArray(sg.scanRes.excludedSheetNames) ? sg.scanRes.excludedSheetNames : [];
    const bytesMap = sg.scanRes.sheetBytesRead || {};
    const zeroReadSummary = excluded.length > 0
      ? excluded.map(name => `${name}: ${bytesMap[name] ?? 0} 字节读取`).join(' | ')
      : '全部工作表均已纳管';
    const sensCols = (sg.scanRes.sensitiveColumns || [])
      .map(c => (typeof c === 'string' ? c : `${c.sheetName ? `${c.sheetName}.` : ''}${c.colName || c.headerName || ''}`))
      .filter(Boolean)
      .join('、');
    sCard.append(
      mk('strong', sg.scanRes.intercepted ? '已拦截高敏列（已阻断原值外传并生成替身）' : '当前选中工作表已通过脱敏扫描'),
      mk('div', `命中敏感列：${sensCols || '无'}`, 'st-muted-xs'),
      mk('div', `未选工作表零读取核验：${zeroReadSummary}`, 'st-muted-xs st-tabular'),
    );
    if (sg.surrogateRes?.sheets) {
      sCard.append(mk('div', `已生成仿真替身工作表：${Object.keys(sg.surrogateRes.sheets).join('、')}`, 'st-muted-xs'));
    }
    box.append(sCard);
  }
  return box;
}

function renderInlineHandoffCard(doc, dlg, repoId, apiJson, apiPost, onToast, onRefreshRepo, onRerender, onReload) {
  const { mk, badge, testBtn } = createDom(doc);
  const box = mk('div', null, 'st-card st-wb-panel-card');
  box.setAttribute('data-testid', 'dialogue-handoff-card');
  const hData = dlg.handoffByRepo[repoId];
  const loading = Boolean(dlg.handoffLoadingByRepo[repoId]);

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '承接本机外部助手历史会话交接'),
    testBtn(loading ? '扫描中…' : '重新扫描', 'dialogue-handoff-reload-btn', 'st-btn st-btn-xs', () => {
      onReload?.();
    }, loading),
  );
  box.append(head);

  if (loading && !hData) {
    box.append(mk('div', '正在检索本机待接入外部会话交接包…', 'st-muted-xs'));
    return box;
  }
  if (!hData || !hData.ok || hData.notFound || hData.empty) {
    box.append(mk('p', hData?.error || '当前工作区暂无待接入的外部助手交接包。若从 Claude Code / Codex / Kimi 发起交接，刷新后将自动列出。', 'st-muted-xs'));
    return box;
  }

  const hId = hData.handoffId || hData.id || 'handoff';
  const info = mk('div', null, 'st-wb-subcard');
  info.append(
    mk('div', `${hData.title || hId}`, ''),
    badge(`来源宿主：${hData.sourceHost || hData.fromHost || '外部助手'}`, 'indigo'),
    badge(`状态：${hData.handoffStatus === 'incorporated' ? '已并入' : '待接入'}`, hData.handoffStatus === 'incorporated' ? 'emerald' : 'amber'),
  );
  if (hData.summary || hData.objective || hData.hostProbe?.summary) {
    info.append(mk('p', hData.summary || hData.objective || hData.hostProbe?.summary, 'st-muted-xs'));
  }
  if (hData.handoffStatus !== 'incorporated') {
    info.append(testBtn('确认并入当前项目上下文', 'dialogue-handoff-incorp-btn', 'st-btn st-btn-xs', async () => {
      if (typeof apiPost !== 'function') return;
      await apiPost('/api/studio/handoff/incorporate', { repo: repoId, handoffId: hId }).catch(() => null);
      hData.handoffStatus = 'incorporated';
      onToast?.(`已并入外部会话交接包 ${hId}`, { tone: 'emerald' });
      await onRefreshRepo?.();
      onRerender();
    }));
  }
  box.append(info);
  return box;
}

const DISPOSITION_META = Object.freeze({
  retained: { label: '保留', tone: 'indigo' },
  deferred: { label: '暂缓执行', tone: 'purple' },
  merged: { label: '已合并去重', tone: 'amber' },
  abandoned: { label: '已放弃', tone: 'rose' },
});

const SATISFACTION_META = Object.freeze({
  verified_satisfied: { label: '已验证满足', tone: 'emerald' },
  traceability_locked: { label: '已锁代码追溯', tone: 'indigo' },
  design_linked: { label: '已拆解故事与设计', tone: 'indigo' },
  implemented_unverified: { label: '已实现待验', tone: 'indigo' },
  partial: { label: '部分承接', tone: 'amber' },
  not_applicable: { label: '按处置不计满足', tone: 'zinc' },
  uncovered: { label: '待拆解承接', tone: 'zinc' },
});

function normalizeInteractiveReqItem(it) {
  if (!it || typeof it !== 'object') return it;
  const allocs = Array.isArray(it.allocations) ? it.allocations : [];
  const rawTargets = Array.isArray(it.allocatedTargets || it.downstreamTargets || it.inRepoTargets)
    ? (it.allocatedTargets || it.downstreamTargets || it.inRepoTargets)
    : allocs.map(a => (
      typeof a === 'string'
        ? a
        : (a?.targetRepoName || a?.targetRepoId || a?.sliceTitle || a?.targetUid || '')
    )).filter(Boolean);
  return {
    ...it,
    id: it.id || it.reqId || '',
    quote: it.quote ?? it.rawQuote ?? it.summary ?? '',
    dispositionReason: it.dispositionReason ?? it.dispositionNote ?? '',
    satisfaction: it.computedSatisfaction ?? it.satisfaction ?? it.derivedStatus ?? 'uncovered',
    category: it.category ?? it.demandKind ?? 'business',
    allocatedTargets: rawTargets,
    path: it.path ?? it.sourcePath ?? '',
  };
}

function normalizeRequirementsPayload(rawRes, snap) {
  if (rawRes && rawRes.ok !== false && Array.isArray(rawRes.requirements || rawRes.items)) {
    const rawItems = rawRes.requirements || rawRes.items;
    return {
      ok: true,
      fromFallback: false,
      requirements: rawItems.map(normalizeInteractiveReqItem),
      stats: rawRes.stats || rawRes.summary || null,
      ledgerPath: rawRes.ledgerPath || rawRes.sourcePath || '',
      readonly: rawRes.writable === false || Boolean(rawRes.readonly),
    };
  }
  const reqNodes = (snap?.nodes || []).filter(n => n.type === 'requirement');
  const items = reqNodes.map(n => ({
    id: n.code || n.uid,
    title: n.title || n.code || n.uid,
    quote: n.summary || '',
    disposition: n.status === 'deferred' ? 'deferred' : 'retained',
    satisfaction: 'uncovered',
    allocatedTargets: (snap?.edges || [])
      .filter(e => e.to === n.uid || e.from === n.uid)
      .slice(0, 4)
      .map(e => (e.to === n.uid ? e.from : e.to)),
    category: 'business',
    path: n.path || '',
  }));
  return {
    ok: true,
    fromFallback: true,
    requirements: items,
    stats: null,
    ledgerPath: '',
    readonly: false,
  };
}

/**
 * 模块 2：需求清单与方案设计（① 需求清单与查重 ② 拆分进度与变更影响 ③ 逐篇阅读与批注审阅）
 */
export function mountCleanRequirementsModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onCopyText,
    onRefreshRepo,
    onOpenExecutionDrawer,
    renderReviewHost,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const rq = cleanState.requirements;
  const curRepoId = repoId || state.repoId || 'default';
  const remountRequirementsIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'requirements') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanRequirementsModule(host, opts);
    }
  };

  const triggerLoadRequirements = (force = false) => {
    if (!force && (Object.hasOwn(rq.dataByRepo, curRepoId) || rq.loadingByRepo[curRepoId])) return;
    if (typeof apiJson !== 'function') return;
    rq.loadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(res, snap);
      })
      .catch(() => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(null, snap);
      })
      .finally(() => {
        rq.loadingByRepo[curRepoId] = false;
        if (state.cleanTab === 'requirements' && state.repoId === curRepoId && rq.subView === 'ledger') {
          remountRequirementsIfActive();
        }
      });
  };

  if (rq.subView === 'ledger') {
    triggerLoadRequirements(false);
  }
  if (!state.wbSlicesBoard && !rq._slicesLoading && typeof apiJson === 'function' && snap?.configStatus !== 'unconfigured') {
    rq._slicesLoading = true;
    void apiJson(`/api/studio/workbench/slices-board?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => { state.wbSlicesBoard = res || { slices: [], triage: {} }; })
      .catch(() => { state.wbSlicesBoard = { slices: [], triage: {} }; })
      .finally(() => {
        rq._slicesLoading = false;
        opts.onRefreshRail?.();
        if (state.cleanTab === 'requirements' && state.repoId === curRepoId && rq.subView === 'slices') {
          remountRequirementsIfActive();
        }
      });
  }

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-requirements');

    const payload = rq.dataByRepo[curRepoId] || normalizeRequirementsPayload(null, snap);
    const items = payload.requirements || [];
    const counts = {
      total: items.length,
      verified: items.filter(x => (x.computedSatisfaction || x.satisfaction || x.derivedStatus) === 'verified_satisfied').length,
      retained: items.filter(x => (x.disposition || 'retained') === 'retained').length,
      deferred: items.filter(x => x.disposition === 'deferred').length,
      merged: items.filter(x => x.disposition === 'merged').length,
      abandoned: items.filter(x => x.disposition === 'abandoned').length,
    };
    const isUnconfRepo = snap?.configStatus === 'unconfigured';

    // Tier 1: 统一内联副标题与标签栏操作（全页唯一实心主按钮）
    if (rq.subView === 'slices') {
      const slicesCount = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices.length : 0;
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'requirements',
        statusTone: slicesCount > 0 ? 'indigo' : 'zinc',
        exitAssertionsPassed: areModuleExitAssertionsAllPassed(state, snap, opts, 'requirements', false),
        conclusionText: `正在查看功能切片拆分与改动影响看板（共 ${slicesCount} 个交付切片）；点击表格行可直接查看或启动执行，底层变更明细默认收起在页底。`,
        secondaryActions: typeof opts.onOpenTab === 'function'
          ? [{ label: '前往制品图谱 ›', testId: 'req-go-graph-btn', onClick: () => opts.onOpenTab('graph') }]
          : [],
        primaryAction: {
          label: '刷新拆分看板',
          testId: 'req-slices-refresh-primary-btn',
          onClick: () => {
            state.wbSlicesBoard = null;
            remountRequirementsIfActive();
          },
        },
      }));
    } else if (rq.subView === 'review') {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'requirements',
        statusTone: 'indigo',
        exitAssertionsPassed: areModuleExitAssertionsAllPassed(state, snap, opts, 'requirements', false),
        conclusionText: '当前处于逐篇阅读与批注审阅视图；在左侧选择文档节点即可审阅全文、标注修改意见或签收状态。',
        secondaryActions: typeof opts.onOpenTab === 'function'
          ? [{ label: '前往制品图谱 ›', testId: 'req-go-graph-btn', onClick: () => opts.onOpenTab('graph') }]
          : [],
        primaryAction: {
          label: '返回需求列表',
          testId: 'req-back-ledger-primary-btn',
          onClick: () => {
            rq.subView = 'ledger';
            remountRequirementsIfActive();
            const mc = doc?.querySelector?.('#st-main-canvas');
            if (mc) mc.scrollTop = 0;
            opts.onSubViewChange?.('ledger');
          },
        },
      }));
    } else {
      const toggleCreateOpen = () => {
        rq.createFormOpen = !rq.createFormOpen;
        rq.createError = null;
        rq.createReadOnlyHandoff = null;
        remountRequirementsIfActive();
      };
      const refreshLedger = () => {
        delete rq.dataByRepo[curRepoId];
        triggerLoadRequirements(true);
        remountRequirementsIfActive();
      };
      const reqLedgerExitPassed = !isUnconfRepo
        && (rq.subView || 'ledger') === 'ledger'
        && areModuleExitAssertionsAllPassed(
          state,
          snap,
          opts,
          'requirements',
          counts.retained > 0 && counts.verified === counts.retained,
        );
      const conclusionBase = `当前共收录 ${counts.total} 条需求（纳入范围 ${counts.retained} 条，其中已验证满足 ${counts.verified} 条 | 暂缓或合并 ${counts.deferred + counts.merged} 条）`;
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'requirements',
        statusTone: isUnconfRepo ? 'amber' : (counts.total > 0 ? 'emerald' : 'zinc'),
        exitAssertionsPassed: reqLedgerExitPassed,
        conclusionText: isUnconfRepo
          ? `${conclusionBase}；当前目录尚未创建追溯配置，新增需求将先写入隔离台账。`
          : `${conclusionBase}。`,
        secondaryActions: isUnconfRepo
          ? [
              { label: rq.createFormOpen ? '收起新增表单' : '＋ 新增需求', testId: 'req-create-open-btn', onClick: toggleCreateOpen },
              { label: '刷新', testId: 'req-refresh-btn', onClick: refreshLedger },
            ]
          : [
              { label: '刷新', testId: 'req-refresh-btn', onClick: refreshLedger },
            ],
        primaryAction: isUnconfRepo
          ? {
              label: '初始化项目追溯配置',
              testId: 'page-primary-init-trace-btn',
              disabled: !writable,
              ...(!writable ? { title: '当前处于只读浏览模式（--readonly），无法写入配置文件' } : {}),
              onClick: () => {
                if (!writable) return;
                opts.onTriggerInitTrace?.();
              },
            }
          : {
              label: rq.createFormOpen ? '收起新增表单' : '＋ 新增需求',
              testId: 'req-create-open-btn',
              onClick: toggleCreateOpen,
            },
      }));
    }

    // Tier 2: 主工作区画布
    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    // Top 3 subview segmented pills (no .st-btn-primary)
    const subNav = mk('div', null, 'st-card st-clean-subnav');
    const pills = mk('div', null, 'st-segmented-control');
    for (const [svKey, svLbl, tid] of [
      ['ledger', '需求清单与查重', 'req-subview-ledger'],
      ['slices', '拆分进度与变更影响', 'req-subview-slices'],
      ['review', '逐篇阅读与批注审阅', 'req-subview-review'],
    ]) {
      pills.append(
        testBtn(svLbl, tid, `st-seg-btn${rq.subView === svKey ? ' is-active' : ''}`, () => {
          rq.subView = svKey;
          remountRequirementsIfActive();
          const mc = doc?.querySelector?.('#st-main-canvas');
          if (mc) mc.scrollTop = 0;
          opts.onSubViewChange?.(svKey);
        }),
      );
    }
    subNav.append(pills);
    primaryCanvas.append(subNav);

    if (rq.subView === 'slices') {
      const slicesHost = mk('div');
      slicesHost.append(renderSlicesBoardView(doc, state, {
        repoId: curRepoId,
        snap,
        writable,
        apiJson,
        onStateChange: () => remountRequirementsIfActive(),
        onOpenExecutionDrawer,
        onToast,
      }));
      primaryCanvas.append(slicesHost);
      wrap.append(primaryCanvas);
      host.append(wrap);
      return;
    }

    if (rq.subView === 'review') {
      const revSlot = mk('div', null, 'clean-req-review-slot');
      primaryCanvas.append(revSlot);
      wrap.append(primaryCanvas);

      const reqRevFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      reqRevFold.setAttribute('data-testid', 'req-diagnostics-fold');
      reqRevFold.setAttribute('data-preserve-key', 'req-diagnostics-fold');
      reqRevFold.append(mk('summary', '需求台账来源与写入权限明细'));
      const foldBody = mk('div', null, 'st-page-diagnostics-body');
      foldBody.append(mk(
        'div',
        `台账来源：${payload.ledgerPath || (isUnconfRepo ? '本机隔离台账' : 'artifacts/requirements')} | 写入权限：${payload.readonly || !writable ? '只读' : '可写'}`,
        'st-muted-xs st-tabular',
      ));
      reqRevFold.append(foldBody);
      wrap.append(reqRevFold);

      host.append(wrap);
      if (typeof renderReviewHost === 'function') {
        renderReviewHost(revSlot);
      } else {
        revSlot.append(mk('div', '请在主控制台容器内查看逐篇阅读审阅树。', 'st-muted-xs'));
      }
      return;
    }

    // Subview 1: Ledger CRUD + Dedup + Disposition (toolbar fused directly atop #req-ledger-table inside tblCard)
    const toolbar = mk('div', null, 'st-lc-matrix-toolbar st-req-ledger-toolbar');
    const leftTools = mk('div', null, 'st-graph-controls');
    const filterInp = mk('input', null, 'st-input');
    filterInp.type = 'search';
    filterInp.style.maxWidth = '280px';
    filterInp.placeholder = '按需求名称或原话内容筛选…';
    filterInp.value = rq.filterQuery || '';
    filterInp.setAttribute('data-testid', 'req-filter-input');
    filterInp.setAttribute('data-preserve-focus', 'req-filter-input');
    leftTools.append(filterInp);

    const statusSeg = mk('div', null, 'st-segmented-control');
    const statusBtns = new Map();
    for (const [stKey, stLbl] of [
      ['all', '全部'],
      ['retained', '保留'],
      ['deferred', '暂缓'],
      ['merged', '已合并'],
      ['abandoned', '已放弃'],
    ]) {
      const sb = mk('button', stLbl, `st-seg-btn${rq.statusFilter === stKey ? ' is-active' : ''}`);
      sb.type = 'button';
      statusBtns.set(stKey, sb);
      statusSeg.append(sb);
    }
    leftTools.append(statusSeg);
    toolbar.append(leftTools);

    // Collapsible Create Requirement Form
    if (rq.createFormOpen) {
      const formCard = mk('section', null, 'st-card st-wb-panel-card st-req-form-card');
      formCard.setAttribute('data-testid', 'req-create-form');
      const writeDestLabel = !writable
        ? '只读模式（生成转交 Markdown，不改文件）'
        : (isUnconfRepo
          ? '保存位置：本机工作台隔离台账（原目录保持只读）'
          : '保存位置：当前项目需求台账');
      const formHead = mk('div', null, 'st-focus-card-head');
      formHead.append(
        mk('h3', '新增需求条目（切换页签草稿自动保留）', 'st-wb-h3'),
        badge(writeDestLabel, isUnconfRepo || !writable ? 'amber' : 'emerald'),
      );
      formCard.append(formHead);

      const catRow = mk('div', null, 'st-graph-controls');
      catRow.append(mk('span', '诉求属性：', 'st-muted-xs'));
      const catSeg = mk('div', null, 'st-segmented-control');
      for (const [cKey, cLbl] of [['business', '业务场景诉求'], ['technical', '工程与技术能力'], ['hybrid', '混合诉求']]) {
        const cb = mk('button', cLbl, `st-seg-btn${rq.draftForm.category === cKey ? ' is-active' : ''}`);
        cb.type = 'button';
        cb.setAttribute('data-req-category', cKey);
        cb.addEventListener('click', () => {
          rq.draftForm.category = cKey;
          remountRequirementsIfActive();
        });
        catSeg.append(cb);
      }
      catRow.append(catSeg);
      formCard.append(catRow);

      const mkField = (labelTxt, testId, val, multiline = false, ph = '') => {
        const box = mk('label', null, 'st-field');
        box.append(mk('span', labelTxt, 'st-field-label'));
        const inp = mk(multiline ? 'textarea' : 'input', null, multiline ? 'st-textarea' : 'st-input');
        if (multiline) inp.rows = 2;
        inp.value = val || '';
        inp.placeholder = ph;
        inp.setAttribute('data-testid', testId);
        inp.setAttribute('data-preserve-focus', testId);
        box.append(inp);
        return { box, inp };
      };

      const fTitle = mkField('需求标题 *', 'req-input-title', rq.draftForm.title, false, '例如：支持工单明细按部门导出周报');
      fTitle.inp.addEventListener('input', () => { rq.draftForm.title = fTitle.inp.value; });

      const fQ = mkField('待确认项（若有未定边界）', 'req-input-questions', rq.draftForm.pendingQuestions, false, '暂无待确认项可留空');
      fQ.inp.addEventListener('input', () => { rq.draftForm.pendingQuestions = fQ.inp.value; });

      const fQuote = mkField('用户原话 *', 'req-input-quote', rq.draftForm.quote, true, '保留说话人原话，避免过早压缩失真…');
      fQuote.inp.addEventListener('input', () => { rq.draftForm.quote = fQuote.inp.value; });

      const fCtx = mkField('问题处境（何时/遇到什么阻碍）', 'req-input-context', rq.draftForm.context, true, '当前业务操作时的痛点或前置条件…');
      fCtx.inp.addEventListener('input', () => { rq.draftForm.context = fCtx.inp.value; });

      const fOut = mkField('期望结果（交付完变成什么样）', 'req-input-outcome', rq.draftForm.outcome, true, '完成后用户可见的可验收结果…');
      fOut.inp.addEventListener('input', () => { rq.draftForm.outcome = fOut.inp.value; });

      const rowTopFields = mk('div', null, 'grid-2');
      rowTopFields.append(fTitle.box, fQ.box);
      const rowAreaFields = mk('div', null, 'grid-2');
      rowAreaFields.append(fQuote.box, fOut.box);
      formCard.append(rowTopFields, rowAreaFields, fCtx.box);

      const hasCheckedDedup = Boolean(rq.dedupResult);
      const actBar = mk('div', null, 'st-wb-action-bar');
      actBar.append(
        testBtn(
          rq.dedupLoading ? '查重比对中…' : '第一步：提交前查重比对（检索当前及关联项目）',
          'req-dedup-check-btn',
          'st-btn',
          async () => {
          if (typeof apiPost !== 'function') return;
          rq.dedupLoading = true;
          rq.createError = null;
          remountRequirementsIfActive();
          try {
            rq.dedupResult = await apiPost('/api/studio/requirements/dedup-check', {
              repo: curRepoId,
              title: rq.draftForm.title,
              rawQuote: rq.draftForm.quote,
              problemContext: rq.draftForm.context,
              expectedOutcome: rq.draftForm.outcome,
              quote: rq.draftForm.quote,
              context: rq.draftForm.context,
              outcome: rq.draftForm.outcome,
              category: rq.draftForm.category,
            });
          } catch (err) {
            rq.createError = err?.message || '查重比对失败';
          } finally {
            rq.dedupLoading = false;
            remountRequirementsIfActive();
          }
        }, rq.dedupLoading),
        testBtn(
          rq.createSaving ? '落盘保存中…' : '第二步：落盘保存新需求',
          'req-create-submit-btn',
          hasCheckedDedup ? 'st-btn st-btn-emerald' : 'st-btn',
          async () => {
          if (!rq.draftForm.title.trim()) {
            rq.createError = '请先填写需求标题。';
            remountRequirementsIfActive();
            return;
          }
          if (typeof apiPost !== 'function') return;
          rq.createSaving = true;
          rq.createError = null;
          rq.createReadOnlyHandoff = null;
          remountRequirementsIfActive();
          try {
            const res = await apiPost('/api/studio/requirements/create', {
              repo: curRepoId,
              title: rq.draftForm.title.trim(),
              rawQuote: rq.draftForm.quote.trim(),
              problemContext: rq.draftForm.context.trim(),
              expectedOutcome: rq.draftForm.outcome.trim(),
              openQuestions: rq.draftForm.pendingQuestions.trim(),
              demandKind: rq.draftForm.category,
              quote: rq.draftForm.quote.trim(),
              context: rq.draftForm.context.trim(),
              outcome: rq.draftForm.outcome.trim(),
              pendingQuestions: rq.draftForm.pendingQuestions.trim(),
              category: rq.draftForm.category,
            });
            if (res?.code === 'READONLY_HANDOFF_REQUIRED' || res?.readOnlyHandoff || res?.handoffMarkdown) {
              rq.createReadOnlyHandoff = res.handoffMarkdown || res.readOnlyHandoff || res.markdown || JSON.stringify(res, null, 2);
              onToast?.('当前需求台账只读，已生成标准化转交单', { tone: 'amber' });
            } else {
              const createdId = res?.created?.id || res?.id || res?.requirement?.id || null;
              rq.createFormOpen = false;
              rq.highlightedReqId = createdId;
              rq.draftForm = { title: '', quote: '', context: '', outcome: '', pendingQuestions: '', category: 'business' };
              rq.dedupResult = null;
              delete rq.dataByRepo[curRepoId];
              triggerLoadRequirements(true);
              await onRefreshRepo?.();
              onToast?.(`已保存新需求${createdId ? ` ${createdId}` : ''}`, { tone: 'emerald' });
            }
          } catch (err) {
            if (err?.code === 'READONLY_HANDOFF_REQUIRED' || err?.payload?.handoffMarkdown) {
              rq.createReadOnlyHandoff = err.payload?.handoffMarkdown || err.payload?.markdown || err.message;
              onToast?.('当前需求台账只读，已生成标准化转交单', { tone: 'amber' });
            } else {
              rq.createError = err?.message || '保存需求失败';
            }
          } finally {
            rq.createSaving = false;
            remountRequirementsIfActive();
          }
        }, rq.createSaving),
      );
      formCard.append(actBar);

      if (rq.createError) formCard.append(mk('div', rq.createError, 'st-wb-inline-error'));

      if (rq.dedupResult) {
        const dBox = mk('div', null, 'st-wb-subcard');
        dBox.setAttribute('data-testid', 'req-dedup-results');
        const scopes = rq.dedupResult.searchedScopes || [];
        const matches = rq.dedupResult.matches || rq.dedupResult.candidates || rq.dedupResult.similar || [];
        const dHead = mk('div', null, 'st-focus-card-head');
        dHead.append(
          mk('strong', `查重检索结果 (${matches.length} 条相似参考)`),
          badge('仅供人工核对，不自动合并', 'amber'),
        );
        dBox.append(dHead);
        if (matches.length === 0) {
          dBox.append(mk('div', '未检出明显重复或高度相似需求，可直接落盘保存。', 'st-muted-xs'));
        } else {
          for (const m of matches) {
            const mRow = mk('div', null, 'real-repo-receipt-row');
            if (m.id) mRow.dataset.reqId = String(m.id);
            const mHumanTitle = humanizeDocumentBaseTitle('', m.title || '') || m.title || m.id || '已有需求';
            mRow.title = formatEntityHoverTooltip({ title: mHumanTitle, id: m.id || '' });
            const pctStr = typeof m.similarityScore === 'number' ? ` | 相似度 ${Math.round(m.similarityScore * 100)}%` : '';
            const cmp = m.comparison || {};
            const diffText = cmp.differencePrompt
              || m.diffSummary
              || [cmp.triggerAndRoleHint, m.role, m.trigger, m.outcome].filter(Boolean).join(' | ')
              || cmp.existingSummary
              || m.summary
              || '';
            mRow.append(
              mk('strong', `${mHumanTitle}${pctStr}`, 'st-primary-title'),
              ...(cmp.triggerAndRoleHint ? [mk('div', cmp.triggerAndRoleHint, 'st-muted-xs')] : []),
              mk('div', `角色/触发/结果差异：${diffText}`, 'st-muted-xs'),
            );
            dBox.append(mRow);
          }
        }
        if (scopes.length > 0) {
          const sFold = mk('details', null, 'clean-thought-fold');
          sFold.setAttribute('data-preserve-key', 'req-dedup-scopes');
          sFold.append(mk('summary', `已检索范围明细（共扫描 ${scopes.length} 处需求目录，点击展开）`));
          const sRow = mk('div', null, 'real-repo-chip-row');
          for (const sc of scopes) {
            const scopeLbl = typeof sc === 'string'
              ? sc
              : `${sc?.repoName || sc?.repoId || '工作区'}: ${sc?.scope || ''} (${sc?.itemCount ?? 0} 条)`;
            sRow.append(badge(scopeLbl, 'zinc'));
          }
          sFold.append(sRow);
          dBox.append(sFold);
        }
        formCard.append(dBox);
      }

      if (rq.createReadOnlyHandoff) {
        const roBox = mk('div', null, 'st-wb-subcard');
        roBox.setAttribute('data-testid', 'req-readonly-handoff-box');
        roBox.append(
          mk('strong', '目标需求台账为只读约束，请复制下方标准化转交单提交给上游仓：'),
          (() => {
            const ta = mk('textarea', null, 'st-textarea');
            ta.readOnly = true;
            ta.rows = 6;
            ta.value = rq.createReadOnlyHandoff;
            return ta;
          })(),
          testBtn('一键复制转交单 Markdown', 'req-copy-handoff-btn', 'st-btn st-btn-xs', ev => {
            onCopyText?.(rq.createReadOnlyHandoff, ev?.currentTarget || ev?.target || null);
          }),
        );
        formCard.append(roBox);
      }

      primaryCanvas.append(formCard);
    }

    // 4-Column Ledger Table with IN-PLACE tbody refresh (never blurs #req-filter-input!)
    const tblCard = mk('div', null, 'st-card st-wb-panel-card');
    const tblWrap = mk('div', null, 'st-table-wrap');
    const tbl = mk('table', null, 'st-table');
    tbl.setAttribute('data-testid', 'req-ledger-table');
    tbl.setAttribute('data-req-hydrated', Object.hasOwn(rq.dataByRepo, curRepoId) ? '1' : '0');
    const thead = mk('thead');
    const htr = mk('tr');
    for (const h of ['需求名称与原话摘要', '关联设计与验证', '验证进度', '当前处置与操作']) {
      htr.append(mk('th', h));
    }
    thead.append(htr);
    const tbody = mk('tbody');

    const reqDisambigList = computeDisambiguatedLabels(items, {
      getTitle: it => it.displayTitle || humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || it.id || '未命名需求',
      getId: it => it.id || it.reqId || '',
      getContextHint: it => extractPathDisambiguator(it.path || it.sourcePath || '', it.id || it.reqId || ''),
    });
    const reqDisambigById = new Map();
    const reqTitleById = new Map();
    items.forEach((it, idx) => {
      const id = it.id || it.reqId || '';
      const d = reqDisambigList[idx];
      if (id && d) {
        reqDisambigById.set(id, d);
        reqTitleById.set(id, d.title);
      }
    });

    const renderReqRowsInPlace = () => {
      tbody.replaceChildren();
      const q = String(rq.filterQuery || '').trim().toLowerCase();
      const filtered = items.filter(it => {
        const disp = it.disposition || 'retained';
        if (rq.statusFilter !== 'all' && disp !== rq.statusFilter) return false;
        if (q) {
          const hay = `${it.id || ''} ${it.displayTitle || ''} ${it.title || ''} ${it.quote || ''} ${it.rawQuote || ''} ${it.summary || ''} ${it.dispositionReason || ''} ${it.owner || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        const tr = mk('tr');
        const td = mk('td', null, 'st-muted-xs');
        td.colSpan = 4;
        if (rq.loadingByRepo[curRepoId]) {
          td.textContent = '正在加载需求台账…';
        } else if (items.length === 0) {
          const emptyWrap = mk('div', null, 'st-req-empty-state');
          emptyWrap.setAttribute('data-testid', 'req-ledger-empty-state');
          emptyWrap.append(
            mk('strong', '当前项目尚未提取需求条目'),
            mk('div', '可以从现有制度文档或笔记中一键提取需求，也可以直接手动新增第一条需求。', 'st-muted-xs'),
          );
          const emptyBtns = mk('div', null, 'st-graph-controls');
          emptyBtns.append(
            testBtn('从已有文档提取需求', 'req-empty-extract-btn', 'st-btn st-btn-xs st-btn-install-cta', () => {
              ensureCleanShellState(state).dialogue.activeToolDrawer = 'sop-reverse';
              opts.onOpenTab?.('dialogue');
            }),
            testBtn('＋ 新增需求', 'req-empty-create-btn', 'st-btn st-btn-xs', () => {
              rq.createFormOpen = true;
              remountRequirementsIfActive();
            }, !writable),
          );
          emptyWrap.append(emptyBtns);
          td.append(emptyWrap);
        } else {
          td.textContent = '当前筛选条件下暂无匹配需求条目，请清空关键词或切换处置筛选。';
        }
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const req of filtered) {
        const reqId = req.id || req.reqId || '';
        const dReq = reqDisambigById.get(reqId);
        const reqHumanTitle = dReq?.title
          || req.displayTitle
          || humanizeDocumentBaseTitle(req.path || req.sourcePath || '', req.title || '')
          || req.title
          || '未命名需求';
        const reqSourcePath = req.path || req.sourcePath || '';
        const isEditing = rq.editingDispositionId === reqId;
        const isDetailOpen = rq.expandedDetailId === reqId;
        const trCls = [
          'st-clickable-row',
          rq.highlightedReqId === reqId ? 'is-highlighted-row' : '',
          isEditing ? 'is-editing-row' : '',
          isDetailOpen ? 'is-detail-open' : '',
        ].filter(Boolean).join(' ');
        const tr = mk('tr', null, trCls);
        tr.id = `req-row-${reqId}`;
        tr.dataset.reqId = reqId;
        tr.setAttribute('data-req-id', reqId);
        tr.title = formatEntityHoverTooltip({
          title: reqHumanTitle,
          id: reqId,
          path: reqSourcePath,
        });

        const toggleDetail = () => {
          rq.expandedDetailId = rq.expandedDetailId === reqId ? null : reqId;
          renderReqRowsInPlace();
        };

        const tdTitle = mk('td');
        const tTop = mk('div', null, 'st-graph-controls');
        const titleBtn = mk('button', reqHumanTitle, 'st-row-title-btn st-primary-title');
        titleBtn.type = 'button';
        titleBtn.setAttribute('data-testid', `req-row-open-detail-${reqId}`);
        titleBtn.setAttribute('aria-expanded', isDetailOpen ? 'true' : 'false');
        titleBtn.addEventListener('click', ev => {
          ev.stopPropagation?.();
          toggleDetail();
        });
        tTop.append(titleBtn);
        if (dReq?.isColliding && dReq.disambigSuffix) {
          const disHint = mk('span', `（${dReq.disambigSuffix}）`, 'st-disambig-hint');
          disHint.dataset.disambig = '1';
          tTop.append(disHint);
        }
        if (req.category) tTop.append(badge(req.category === 'technical' ? '技术' : (req.category === 'hybrid' ? '混合' : '业务'), 'zinc'));
        tdTitle.append(tTop);
        if (req.quote) {
          const quoteExpanded = rq.expandedQuotes.has(reqId);
          const quoteWrap = mk('div', null, 'st-req-quote-wrap');
          quoteWrap.append(mk('div', req.quote, `st-muted-xs st-req-quote-clamp${quoteExpanded ? ' is-expanded' : ''}`));
          if (req.quote.length > 80) {
            const toggleBtn = mk('button', quoteExpanded ? '收起' : '展开全文', 'st-btn st-btn-xs');
            toggleBtn.type = 'button';
            toggleBtn.style.marginTop = '3px';
            toggleBtn.setAttribute('data-testid', `req-quote-toggle-${reqId}`);
            toggleBtn.addEventListener('click', ev => {
              ev.stopPropagation?.();
              if (rq.expandedQuotes.has(reqId)) rq.expandedQuotes.delete(reqId);
              else rq.expandedQuotes.add(reqId);
              renderReqRowsInPlace();
            });
            quoteWrap.append(toggleBtn);
          }
          tdTitle.append(quoteWrap);
        }

        const tdAlloc = mk('td');
        const allocRow = mk('div', null, 'real-repo-chip-row');
        if (req.owner) allocRow.append(badge(`归属：${req.owner}`, 'zinc'));
        const resolvedTargetsList = Array.isArray(req.resolvedTargets) && req.resolvedTargets.length > 0
          ? req.resolvedTargets
          : (
            req.allocatedTargets
            || req.downstreamTargets
            || req.inRepoTargets
            || (req.allocations || []).map(a => a.targetRepo || a.targetUid).filter(Boolean)
          ).map(t => resolveReqTargetDisplay(t, snap));
        for (const t of resolvedTargetsList.slice(0, 4)) {
          const targetObj = resolveReqTargetDisplay(t, snap);
          const badgeLabel = targetObj.title === targetObj.typeLabel
            ? targetObj.title
            : `${targetObj.typeLabel}：${targetObj.title}`;
          const bEl = badge(badgeLabel, 'indigo');
          if (targetObj.code) bEl.dataset.targetCode = targetObj.code;
          if (targetObj.uid) bEl.dataset.targetUid = targetObj.uid;
          bEl.title = formatEntityHoverTooltip({
            title: targetObj.title,
            id: targetObj.code || targetObj.uid || '',
            path: targetObj.path || '',
          });
          allocRow.append(bEl);
        }
        if ((allocRow.children?.length ?? allocRow.childNodes?.length ?? 0) === 0) allocRow.append(mk('span', '待分配承接下游', 'st-muted-xs'));
        tdAlloc.append(allocRow);

        const tdSat = mk('td');
        const satKey = req.computedSatisfaction || req.satisfaction || req.derivedStatus || 'uncovered';
        const satMeta = SATISFACTION_META[satKey] || { label: req.satisfactionBadge || '待拆解', tone: 'zinc' };
        tdSat.append(badge(req.satisfactionBadge || satMeta.label, satMeta.tone, { withDot: true }));

        const tdDisp = mk('td');
        const dispKey = req.disposition || 'retained';
        const dispMeta = DISPOSITION_META[dispKey] || { label: dispKey, tone: 'zinc' };
        const dRow = mk('div', null, 'st-graph-controls');
        dRow.append(badge(dispMeta.label, dispMeta.tone));
        if (req.mergedInto) {
          const mKey = String(req.mergedInto).replace(/^requirement:/i, '').trim();
          const mTitle = req.mergedIntoTitle || reqTitleById.get(mKey) || reqTitleById.get(req.mergedInto) || humanizeDocumentBaseTitle('', mKey) || '目标需求';
          const mBadge = badge(`合并至「${mTitle}」`, 'amber');
          mBadge.dataset.mergedInto = String(req.mergedInto);
          mBadge.title = formatEntityHoverTooltip({ title: mTitle, id: String(req.mergedInto) });
          dRow.append(mBadge);
        }
        dRow.append(
          testBtn(isDetailOpen ? '收起详情 ▴' : '详情 ▾', `req-detail-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
            ev?.stopPropagation?.();
            toggleDetail();
          }),
          testBtn(isEditing ? '收起 ▴' : '修改 ▾', `req-disposition-btn-${reqId}`, 'st-btn st-btn-xs', ev => {
            ev?.stopPropagation?.();
            if (rq.editingDispositionId === reqId) {
              rq.editingDispositionId = null;
            } else {
              rq.editingDispositionId = reqId;
              rq.dispositionValue = dispKey;
              rq.dispositionReason = req.dispositionReason || '';
              rq.dispositionMergeTarget = req.mergedInto || '';
            }
            renderReqRowsInPlace();
          }),
        );
        tdDisp.append(dRow);
        if (req.dispositionReason) tdDisp.append(mk('div', `说明：${req.dispositionReason}`, 'st-muted-xs'));

        tr.addEventListener('click', () => toggleDetail());
        tr.append(tdTitle, tdAlloc, tdSat, tdDisp);
        tbody.append(tr);

        if (isDetailOpen) {
          const detTr = mk('tr', null, 'st-inline-detail-tr');
          const detTd = mk('td');
          detTd.colSpan = 4;
          const detBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
          detBox.setAttribute('data-testid', 'req-inline-detail-panel');
          detBox.dataset.reqId = reqId;
          detBox.append(
            mk('strong', `需求详情：${reqHumanTitle}`, 'st-primary-title'),
            mk('div', req.quote || req.summary || '暂无详细原话描述，可通过下方协作会话补充细化。', 'st-muted-xs'),
          );
          const detLinks = mk('div', null, 'real-repo-chip-row');
          detLinks.append(mk('span', '上下游关联：', 'st-muted-xs'));
          if (resolvedTargetsList.length > 0) {
            for (const t of resolvedTargetsList) {
              const targetObj = resolveReqTargetDisplay(t, snap);
              detLinks.append(badge(`${targetObj.typeLabel}：${targetObj.title}`, 'indigo'));
            }
          } else {
            detLinks.append(mk('span', '尚未绑定下游设计或场景节点', 'st-muted-xs'));
          }
          detBox.append(detLinks);

          const isColleagueView = Boolean(
            state?.navState?.entryRole === 'colleague'
            || state?.navState?.previewRole === 'colleague'
            || state?.navState?.consumerLockMode === 'locked_consumer',
          );
          if (!isColleagueView) {
            const detActs = mk('div', null, 'st-graph-controls');
            const reqAnchor = { kind: 'requirement', uid: `requirement:${reqId}`, code: reqId, path: reqSourcePath, title: reqHumanTitle };
            const discussBtn = testBtn('与智能体探讨影响面', 'req-detail-discuss-btn', 'st-btn st-btn-xs', () => {
              opts.onOpenAnchorSession?.({
                anchor: reqAnchor,
                dispatchTier: 'think',
                role: 'clarify',
                title: `需求探讨：${reqHumanTitle}`,
                prompt: `请分析需求「${reqHumanTitle}」的上下游影响面、潜在冲突与验收边界，先只读探讨不修改文件。`,
                autoSend: true,
              });
            });
            discussBtn.setAttribute('data-dispatch', 'think');

            const reviseBtn = testBtn('按意见修改需求正文', 'req-detail-revise-btn', 'st-btn st-btn-xs', () => {
              opts.onOpenAnchorSession?.({
                anchor: reqAnchor,
                dispatchTier: 'exec',
                role: 'revise',
                title: `修订需求：${reqHumanTitle}`,
                prompt: `请帮我修订需求「${reqHumanTitle}」的正文与验收条件，先列明改动要点再受控落盘。`,
                autoSend: false,
              });
            }, !writable);
            reviseBtn.setAttribute('data-dispatch', 'exec');

            detActs.append(discussBtn, reviseBtn);
            detBox.append(detActs);
          }
          detTd.append(detBox);
          detTr.append(detTd);
          tbody.append(detTr);
        }

        if (isEditing) {
          const editTr = mk('tr', null, 'is-editing-row');
          const editTd = mk('td');
          editTd.colSpan = 4;
          const edBox = mk('div', null, 'st-wb-subcard clean-req-disp-editor');
          edBox.dataset.reqId = reqId;
          edBox.setAttribute('data-testid', 'req-disposition-editor');
          edBox.title = formatEntityHoverTooltip({ title: reqHumanTitle, id: reqId, path: reqSourcePath });
          const edHead = mk('div', null, 'st-focus-card-head');
          edHead.style.marginBottom = '6px';
          edHead.append(mk('strong', `正在修改「${reqHumanTitle}」的处置状态`));
          edBox.append(edHead);

          const edRow = mk('div', null, 'st-graph-controls');
          const sel = mk('select', null, 'st-select');
          sel.style.maxWidth = '180px';
          sel.setAttribute('data-testid', 'req-disposition-select');
          for (const [dk, dm] of Object.entries(DISPOSITION_META)) {
            const opt = mk('option', dm.label);
            opt.value = dk;
            if (rq.dispositionValue === dk) opt.selected = true;
            sel.append(opt);
          }
          const reasonInp = mk('input', null, 'st-input');
          reasonInp.style.maxWidth = '280px';
          reasonInp.placeholder = '填写处置理由…';
          reasonInp.value = rq.dispositionReason || '';
          reasonInp.setAttribute('data-testid', 'req-disposition-reason');
          reasonInp.addEventListener('input', () => { rq.dispositionReason = reasonInp.value; });

          const mergeInp = mk('input', null, 'st-input');
          mergeInp.style.maxWidth = '220px';
          mergeInp.placeholder = '选择或输入合并目标需求…';
          mergeInp.value = rq.dispositionMergeTarget || '';
          mergeInp.hidden = rq.dispositionValue !== 'merged';
          mergeInp.setAttribute('data-testid', 'req-disposition-merge-target');
          const mergeListId = `req-merge-datalist-${reqId}`;
          mergeInp.setAttribute('list', mergeListId);
          const mergeDatalist = mk('datalist');
          mergeDatalist.id = mergeListId;
          for (const cand of items) {
            const cId = cand.id || cand.reqId || '';
            if (!cId || cId === reqId) continue;
            const cTitle = reqTitleById.get(cId) || cand.displayTitle || cand.title || cId;
            const optEl = mk('option', cTitle);
            optEl.value = cId;
            optEl.setAttribute('label', cTitle);
            mergeDatalist.append(optEl);
          }
          mergeInp.addEventListener('input', () => { rq.dispositionMergeTarget = mergeInp.value; });

          sel.addEventListener('change', () => {
            rq.dispositionValue = sel.value;
            mergeInp.hidden = sel.value !== 'merged';
          });

          const resolveMergeTargetId = rawVal => {
            const v = String(rawVal || '').trim();
            if (!v) return '';
            const byTitle = items.find(cand => {
              const cId = cand.id || cand.reqId || '';
              const cTitle = reqTitleById.get(cId) || cand.displayTitle || cand.title || '';
              return cTitle && cTitle === v;
            });
            return byTitle ? (byTitle.id || byTitle.reqId || v) : v;
          };

          const saveDispBtn = testBtn(rq.dispositionSaving ? '保存中…' : '确认更新处置', 'req-disposition-save-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
            if (typeof apiPost !== 'function') return;
            rq.dispositionSaving = true;
            renderReqRowsInPlace();
            const resolvedMergeId = rq.dispositionValue === 'merged'
              ? resolveMergeTargetId(rq.dispositionMergeTarget)
              : undefined;
            try {
              await apiPost('/api/studio/requirements/disposition', {
                repo: curRepoId,
                id: reqId,
                reqId,
                disposition: rq.dispositionValue,
                reason: rq.dispositionReason,
                mergedInto: resolvedMergeId,
                mergeTarget: resolvedMergeId,
              });
              rq.editingDispositionId = null;
              delete rq.dataByRepo[curRepoId];
              if (typeof apiJson === 'function') {
                const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
                rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, snap);
              } else {
                triggerLoadRequirements(true);
              }
              onToast?.(`已更新「${reqHumanTitle}」处置状态为 ${DISPOSITION_META[rq.dispositionValue]?.label || rq.dispositionValue}`, { tone: 'emerald' });
            } catch (err) {
              if (err?.code === 'READONLY_HANDOFF_REQUIRED' || err?.payload?.handoffMarkdown) {
                rq.createReadOnlyHandoff = err.payload?.handoffMarkdown || err.payload?.markdown || err.message;
                rq.createFormOpen = true;
                onToast?.('当前需求台账只读，已生成标准化处置转交单', { tone: 'amber' });
              } else {
                onToast?.(err?.message || '更新处置状态失败', { tone: 'warn' });
              }
            } finally {
              rq.dispositionSaving = false;
              remountRequirementsIfActive();
            }
          }, rq.dispositionSaving);

          const cancelDispBtn = testBtn('取消', `req-disposition-cancel-${reqId}`, 'st-btn st-btn-xs', () => {
            rq.editingDispositionId = null;
            renderReqRowsInPlace();
          });

          edRow.append(sel, reasonInp, mergeInp, mergeDatalist, saveDispBtn, cancelDispBtn);
          edBox.append(edRow);
          editTd.append(edBox);
          editTr.append(editTd);
          tbody.append(editTr);
        }
      }
    };

    filterInp.addEventListener('input', () => {
      rq.filterQuery = filterInp.value;
      renderReqRowsInPlace();
    });
    for (const [stKey, sb] of statusBtns.entries()) {
      sb.addEventListener('click', () => {
        rq.statusFilter = stKey;
        for (const [k, btn] of statusBtns.entries()) {
          btn.className = `st-seg-btn${rq.statusFilter === k ? ' is-active' : ''}`;
        }
        renderReqRowsInPlace();
      });
    }

    renderReqRowsInPlace();
    tbl.append(thead, tbody);
    tblWrap.append(tbl);
    tblCard.append(toolbar, tblWrap);
    primaryCanvas.append(tblCard);
    wrap.append(primaryCanvas);

    // Tier 3: 默认折叠台账统计与源目录详情
    const reqFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    reqFold.setAttribute('data-testid', 'req-diagnostics-fold');
    reqFold.setAttribute('data-preserve-key', 'req-diagnostics-fold');
    reqFold.append(mk('summary', `需求台账分布与源目录明细（总计 ${counts.total} 条 | 已放弃 ${counts.abandoned} 条）`));
    const reqFoldBody = mk('div', null, 'st-page-diagnostics-body');
    reqFoldBody.append(mk(
      'div',
      `保留 ${counts.retained} | 已验证满足 ${counts.verified} | 暂缓 ${counts.deferred} | 已合并 ${counts.merged} | 已放弃 ${counts.abandoned} | 保存位置：${isUnconfRepo ? '本机工作台隔离台账' : '当前项目需求台账'}`,
      'st-muted-xs st-tabular',
    ));
    reqFold.append(reqFoldBody);
    wrap.append(reqFold);

    host.append(wrap);
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 模块 3：制品图谱（unconfigured 时展示资产盘点与一键建链初始化；已建链时直接平铺托管 #st-panel-graph）
 */
export function mountCleanGraphModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    repo,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onRefreshRepo,
    onOpenTab,
    onGoDialogueProfiles,
    onStartGuidedReview,
    mountExistingGraphPanel,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const curRepoId = repoId || state?.repoId || 'default';
  const resolveLatestSnap = () => (
    state?.snap && (!repoId || !state.snap.repoId || state.snap.repoId === curRepoId)
      ? state.snap
      : snap
  );
  const activeSnap = resolveLatestSnap();
  const curRepoName = repo?.displayName || repo?.name || activeSnap?.repoName || '当前项目';
  const cleanState = state ? ensureCleanShellState(state) : { graph: { initBusy: false } };
  const graphState = cleanState.graph || (cleanState.graph = { initBusy: false });
  const remountGraphIfActive = (nextOpts = opts) => {
    if ((!state?.cleanTab || state.cleanTab === 'graph') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanGraphModule(host, nextOpts);
    }
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-graph');

    if (activeSnap?.configStatus === 'unconfigured') {
      const ov = activeSnap?.unconfiguredOverview || {};
      const scripts = Array.isArray(ov.scripts) ? ov.scripts : [];
      const spreadsheets = Array.isArray(ov.spreadsheets) ? ov.spreadsheets : [];
      const htmlReports = Array.isArray(ov.htmlReports) ? ov.htmlReports : [];
      const docs = Array.isArray(ov.docs) ? ov.docs : [];
      const totalFiles = Number(ov.totalFiles ?? (scripts.length + spreadsheets.length + htmlReports.length + docs.length)) || 0;

      // Tier 1: 一键默认初始化 CTA（严守用户需求：unconfigured 不隐藏图谱而是直接引导一键建链）
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'graph',
        statusTone: 'amber',
        exitAssertionsPassed: false,
        conclusionText: `当前目录共扫描到 ${totalFiles} 份业务资产，尚未创建项目追溯配置（artifact-graph.config.yaml）；完成初始化即可自动生成依赖图谱与版本锁。`,
        secondaryActions: [
          {
            label: '自定义初始化配置',
            testId: 'clean-graph-go-dialogue-btn',
            onClick: () => onGoDialogueProfiles?.(),
          },
        ],
        primaryAction: {
          label: graphState.initBusy ? '初始化生成中…' : '一键生成默认追溯配置',
          testId: 'clean-graph-oneclick-init-btn',
          disabled: graphState.initBusy || !writable,
          onClick: async () => {
            if (graphState.initBusy || typeof apiPost !== 'function') return;
            graphState.initBusy = true;
            let didRefresh = false;
            remountGraphIfActive();
            try {
              const profRes = typeof apiJson === 'function'
                ? await apiJson(`/api/studio/workbench/profiles?repo=${encodeURIComponent(curRepoId)}`).catch(() => null)
                : null;
              const q1Opts = profRes?.questions?.[0]?.options || [];
              const preferredOpt = q1Opts.find(o => o.recommended) || q1Opts[0] || null;
              const specs = Array.isArray(preferredOpt?.specs) && preferredOpt.specs.length > 0
                ? preferredOpt.specs
                : ['skill-family:L1'];
              const applied = await apiPost('/api/studio/workbench/profiles/apply', {
                repo: curRepoId,
                specs,
                projectId: repo?.name || curRepoId || 'project',
                projectName: curRepoName,
                syncGraphConfig: true,
                hitlConfirmed: true,
              });
              onToast?.(
                `已自动创建默认追溯配置${applied?.updatedFiles?.length ? `（${applied.updatedFiles.join('、')}）` : ''}`,
                { tone: 'emerald' },
              );
              await onRefreshRepo?.();
              didRefresh = true;
            } catch (err) {
              onToast?.(err?.message || '自动创建追溯配置失败，可前往构想与对话页手工初始化配置', { tone: 'warn' });
            } finally {
              graphState.initBusy = false;
              const latestSnap = resolveLatestSnap();
              if ((!state?.cleanTab || state.cleanTab === 'graph') && (!didRefresh || latestSnap?.configStatus === 'unconfigured')) {
                remountGraphIfActive({ ...opts, snap: latestSnap });
              }
            }
          },
        },
      }));

      // Tier 2: 4 分类只读资产盘点看板
      const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card st-page-primary-canvas');
      card.setAttribute('data-testid', 'real-repo-unconfigured-view');
      const head = mk('div', null, 'st-focus-card-head');
      const hLeft = mk('div');
      hLeft.append(
        mk('h2', '本地目录资产结构概览（待建链）', 'st-focus-h2'),
        mk('div', `共扫描 ${totalFiles} 份只读资产（原始文件零修改），点击上方主按钮即可生成默认追溯图谱。`, 'st-muted-xs'),
      );
      head.append(hLeft, badge('只读目录盘点', 'emerald'));
      card.append(head);

      const grid = mk('div', null, 'grid-2 real-repo-asset-grid');
      const mkBucket = (title, list, tone) => {
        const b = mk('div', null, 'real-repo-asset-box');
        const bh = mk('div', null, 'st-focus-card-head');
        bh.append(mk('strong', title), badge(`${list.length} 项`, list.length > 0 ? tone : 'zinc'));
        b.append(bh);
        for (const it of list.slice(0, 10)) {
          const p = typeof it === 'string' ? it : (it.relPath || it.path || it.name || String(it));
          const docIdentity = describeDocumentIdentity(p, typeof it === 'object' ? (it.displayTitle || it.title || '') : '');
          const isRowOpen = graphState.expandedUnconfPath === p;
          const rowBtn = mk('button', null, `real-repo-file-row st-clickable-row st-tabular${isRowOpen ? ' is-detail-open' : ''}`);
          rowBtn.type = 'button';
          rowBtn.dataset.filePath = p;
          rowBtn.title = p;
          rowBtn.append(mk('span', docIdentity.title || p, 'st-primary-title'));
          if (docIdentity.kindLabel) {
            rowBtn.append(mk('span', ` ${docIdentity.kindLabel}`, 'st-muted-xs'));
          }
          rowBtn.addEventListener('click', () => {
            graphState.expandedUnconfPath = graphState.expandedUnconfPath === p ? null : p;
            remountGraphIfActive();
          });
          b.append(rowBtn);
          if (isRowOpen) {
            const detailBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
            detailBox.setAttribute('data-testid', 'graph-asset-detail-panel');
            detailBox.append(mk('div', `文件路径：${p}`, 'st-muted-xs'));
            const dActs = mk('div', null, 'st-graph-controls');
            const discBtn = testBtn('对当前节点发起探讨', 'graph-node-discuss-btn', 'st-btn st-btn-xs', () => {
              opts.onOpenAnchorSession?.({
                anchor: { kind: 'artifact', uid: `file:${p}`, path: p, title: docIdentity.title || p },
                dispatchTier: 'think',
                role: 'clarify',
                title: `探讨：${docIdentity.title || p}`,
                prompt: `请阅读并解析文件 @${p} 的业务作用，并建议如何纳入制品图谱。`,
                autoSend: true,
              });
            });
            discBtn.setAttribute('data-dispatch', 'think');
            dActs.append(discBtn);
            detailBox.append(dActs);
            b.append(detailBox);
          }
        }
        if (list.length === 0) b.append(mk('div', '暂无文件', 'st-muted-xs'));
        return b;
      };
      grid.append(
        mkBucket('脚本 (.py / .mjs)', scripts, 'indigo'),
        mkBucket('表格 (.xlsx / .csv)', spreadsheets, 'emerald'),
        mkBucket('看板报告 (.html)', htmlReports, 'blue'),
        mkBucket('文档 (.md)', docs, 'amber'),
      );
      card.append(grid);
      wrap.append(card);

      // Tier 3: 默认折叠诊断明细
      const gUnconfFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      gUnconfFold.setAttribute('data-testid', 'graph-diagnostics-fold');
      gUnconfFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
      gUnconfFold.append(mk('summary', `待建链资产计数详情（总计 ${totalFiles} 份只读资产）`));
      const fBody = mk('div', null, 'st-page-diagnostics-body');
      fBody.append(mk(
        'div',
        `脚本 ${scripts.length} | 表格 ${spreadsheets.length} | HTML 报告 ${htmlReports.length} | 文档 ${docs.length}`,
        'st-muted-xs st-tabular',
      ));
      gUnconfFold.append(fBody);
      wrap.append(gUnconfFold);

      host.append(wrap);
      return;
    }

    const nodeCount = Array.isArray(activeSnap?.nodes) ? activeSnap.nodes.length : 0;
    const edgeCount = Array.isArray(activeSnap?.edges) ? activeSnap.edges.length : 0;
    const archifyCount = Array.isArray(activeSnap?.archifyDiagrams) ? activeSnap.archifyDiagrams.length : 0;
    const vLock = activeSnap?.versionLock || null;
    const lockIssues = Number(vLock?.issueCount || 0);
    const lockStale = Boolean(vLock && (vLock.status === 'stale' || lockIssues > 0));
    const lockLabel = vLock?.present
      ? (lockStale ? `版本锁有 ${lockIssues} 项待同步` : '版本锁已对齐')
      : '尚未生成版本锁';

    if (activeSnap && Array.isArray(activeSnap.nodes) && nodeCount === 0 && archifyCount === 0) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'graph',
        statusTone: 'indigo',
        exitAssertionsPassed: false,
        conclusionText: '已创建项目追溯配置底座！当前目录尚未登记结构化需求或设计节点，可前往「需求清单」新增首条需求或从现有文档提取需求以自动生成依赖图谱。',
        secondaryActions: [
          { label: '刷新图谱分析', testId: 'clean-graph-refresh-btn', onClick: () => { void onRefreshRepo?.(); } },
        ],
        primaryAction: {
          label: '前往需求清单 ›',
          testId: 'clean-graph-go-requirements-btn',
          onClick: () => onOpenTab?.('requirements'),
        },
      }));

      const emptyCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card st-page-primary-canvas');
      emptyCard.setAttribute('data-testid', 'real-repo-empty-graph');
      const eHead = mk('div', null, 'st-focus-card-head');
      eHead.append(
        mk('h2', '已创建项目追溯配置底座（待生成节点）', 'st-focus-h2'),
        badge('暂无结构化节点', 'zinc'),
      );
      emptyCard.append(
        eHead,
        mk('p', '已创建项目追溯配置底座！当前目录尚未登记结构化需求或设计节点，可前往「需求清单」新增首条需求或从现有文档提取需求以自动生成依赖图谱。', 'st-muted-xs'),
        (() => {
          const steps = mk('div', null, 'st-focus-stack');
          steps.append(
            mk('div', '1. 点击右上角「前往需求清单 ›」新增首条需求，或切回「① 构想与对话」从现有文档提取需求。', 'st-muted-xs'),
            mk('div', '2. 登记需求、故事或设计说明后，依赖关系图谱与影响高亮将在此处自动呈现。', 'st-muted-xs'),
          );
          const acts = mk('div', null, 'st-graph-controls');
          acts.append(
            testBtn('返回构想与对话提取需求', 'clean-graph-empty-go-dialogue-btn', 'st-btn st-btn-xs', () => onOpenTab?.('dialogue')),
          );
          steps.append(acts);
          return steps;
        })(),
      );
      wrap.append(emptyCard);

      const gEmptyFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      gEmptyFold.setAttribute('data-testid', 'graph-diagnostics-fold');
      gEmptyFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
      gEmptyFold.append(mk('summary', `图谱拓扑基线与版本锁核对明细（0 节点 / ${edgeCount} 边）`));
      const gEmptyBody = mk('div', null, 'st-page-diagnostics-body');
      gEmptyBody.append(mk(
        'div',
        `节点 0 | 关系边 ${edgeCount} | Archify 架构图 0 张 | 版本锁状态：${lockLabel}`,
        'st-muted-xs st-tabular',
      ));
      gEmptyFold.append(gEmptyBody);
      wrap.append(gEmptyFold);

      host.append(wrap);
      return;
    }

    // Tier 1: 已建链图谱内联副标题与标签栏操作（全页唯一实心主按钮）
    wrap.append(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'graph',
      statusTone: lockStale ? 'amber' : (nodeCount > 0 ? 'emerald' : 'zinc'),
      exitAssertionsPassed: !lockStale && nodeCount > 0 && areModuleExitAssertionsAllPassed(state, activeSnap, opts, 'graph', true),
      conclusionText: `「${curRepoName}」依赖图谱共包含 ${nodeCount} 个制品节点与 ${edgeCount} 条追溯边（${lockLabel}）；点击任意节点可对照右侧正文审阅。`,
      secondaryActions: typeof onStartGuidedReview === 'function'
        ? [{ label: '刷新图谱分析', testId: 'clean-graph-refresh-btn', onClick: () => { void onRefreshRepo?.(); } }]
        : [],
      primaryAction: typeof onStartGuidedReview === 'function'
        ? {
            label: '按推荐顺序审阅',
            testId: 'clean-graph-guided-review-btn',
            onClick: () => onStartGuidedReview(),
          }
        : {
            label: '刷新图谱分析',
            testId: 'clean-graph-refresh-btn',
            onClick: () => { void onRefreshRepo?.(); },
          },
    }));

    // Tier 2: 托管 #st-panel-graph 主画布
    const graphSlot = mk('div', null, 'clean-graph-slot st-page-primary-canvas');
    wrap.append(graphSlot);

    // Tier 3: 默认折叠图谱拓扑与版本锁基线
    const gFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    gFold.setAttribute('data-testid', 'graph-diagnostics-fold');
    gFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
    gFold.append(mk('summary', `图谱拓扑基线与版本锁核对明细（${nodeCount} 节点 / ${edgeCount} 边）`));
    const gFoldBody = mk('div', null, 'st-page-diagnostics-body');
    gFoldBody.append(mk(
      'div',
      `节点 ${nodeCount} | 关系边 ${edgeCount} | Archify 架构图 ${archifyCount} 张 | 版本锁状态：${lockLabel}`,
      'st-muted-xs st-tabular',
    ));
    gFold.append(gFoldBody);
    wrap.append(gFold);

    host.append(wrap);
    if (typeof mountExistingGraphPanel === 'function') {
      mountExistingGraphPanel(graphSlot);
    }
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 解析当前激活仓库与测试轨道的查询 URL 及缓存键（供 Tests / Release / SSE 刷新共享）
 */
export function resolveActiveTestStatusQuery(state, curRepoId, lp = null, { useReleaseSelectedTrack = false } = {}) {
  const cleanState = ensureCleanShellState(state);
  const relState = cleanState.release || {};
  const effLp = lp || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const ptr = state?.currentRelease?.pointer || state?.currentRelease?.currentRelease || state?.currentRelease || null;
  const ptrSlices = ptr?.slices || state?.currentRelease?.slices || {};
  const sliceKeys = Object.keys(ptrSlices || {});
  const draftFromWizard = Object.values(state?.navState?.wizardBySlice || {}).find(s => s?.iterationDraft?.status === 'draft');
  const activeDraftSliceId = relState.draftStartedSliceByRepo?.[curRepoId]
    || draftFromWizard?.sliceId
    || (effLp?.activeTrack === 'draft' ? effLp?.activeSliceId : null)
    || null;
  const hasActiveDraft = Boolean(effLp?.activeTrack === 'draft' || activeDraftSliceId);
  const defaultSliceId = activeDraftSliceId
    || effLp?.activeSliceId
    || sliceKeys[0]
    || normalizeCleanSliceId(curRepoId);
  const selectedTrack = useReleaseSelectedTrack
    ? (relState.selectedTrackByRepo?.[curRepoId] || (hasActiveDraft ? 'draft' : 'release'))
    : (hasActiveDraft ? 'draft' : null);
  const querySliceId = selectedTrack === 'draft' ? defaultSliceId : null;
  const statusKey = `${curRepoId}::${selectedTrack || 'release'}::${querySliceId || ''}`;
  const statusUrl = `/api/studio/tests/status?repo=${encodeURIComponent(curRepoId)}${selectedTrack ? `&track=${encodeURIComponent(selectedTrack)}` : ''}${querySliceId ? `&sliceId=${encodeURIComponent(querySliceId)}` : ''}`;
  return { selectedTrack, querySliceId, defaultSliceId, hasActiveDraft, statusKey, statusUrl };
}

/**
 * 模块 4：测试与盲测（统一测试台账 + 一键冒烟/全量/单脚本实时流式试跑 + 会话轨迹防伪核验）
 */
export function mountCleanTestsModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onRefreshRepo,
    onOpenArtifactDoc,
    onOpenExecutionDrawer,
    onLoadTrials,
    onLoadStb,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const tsState = cleanState.tests;
  const curRepoId = repoId || state.repoId || 'default';

  const lp = opts.lifecycleProgress || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const {
    selectedTrack: statusQueryTrack,
    querySliceId: statusQuerySliceId,
    statusKey,
    statusUrl,
  } = resolveActiveTestStatusQuery(state, curRepoId, lp, { useReleaseSelectedTrack: false });

  tsState.onStatusSettledByKey ??= {};
  const remountTestsIfActive = () => {
    if ((!state.cleanTab || state.cleanTab === 'tests') && (!state.repoId || state.repoId === curRepoId)) {
      mountCleanTestsModule(host, opts);
    }
  };
  const fetchTestsStatus = (force = false) => {
    const needsForce = force || Boolean(tsState.needsStatusRefresh);
    if (!needsForce && Object.hasOwn(tsState.statusByKey, statusKey)) return;
    if (tsState.loadingByKey[statusKey] && !force) {
      tsState.onStatusSettledByKey[statusKey] = remountTestsIfActive;
      return;
    }
    if (typeof apiJson !== 'function') return;
    tsState.needsStatusRefresh = false;
    tsState.loadingByKey[statusKey] = true;
    void apiJson(statusUrl)
      .then(res => {
        tsState.statusByKey[statusKey] = res;
        tsState.statusByRepo[curRepoId] = res;
      })
      .catch(() => {
        tsState.statusByKey[statusKey] = null;
        tsState.statusByRepo[curRepoId] = null;
      })
      .finally(() => {
        tsState.loadingByKey[statusKey] = false;
        const settledCb = tsState.onStatusSettledByKey?.[statusKey];
        if (tsState.onStatusSettledByKey) delete tsState.onStatusSettledByKey[statusKey];
        remountTestsIfActive();
        if (typeof settledCb === 'function' && settledCb !== remountTestsIfActive) settledCb();
      });
  };
  fetchTestsStatus(false);

  const statusPayload = tsState.statusByKey[statusKey] || tsState.statusByRepo[curRepoId] || null;
  const activeSnap = snap && snap.repoId === curRepoId ? snap : null;
  const suiteSnap = (activeSnap?.testSuite && (
    activeSnap.testSuite.available
    || activeSnap.testSuite.e2eSpecs?.length
    || activeSnap.testSuite.planCriteria?.length
    || activeSnap.testSuite.runItems?.length
    || activeSnap.testSuite.testFiles?.length
  ))
    ? activeSnap
    : (statusPayload?.testSuite
      ? { testSuite: statusPayload.testSuite, nodes: activeSnap?.nodes || [], edges: activeSnap?.edges || [] }
      : activeSnap);
  const normalizedSuite = normalizeRealTestSuite(suiteSnap);
  const testFiles = (Array.isArray(statusPayload?.testSuite?.testFiles) && statusPayload.testSuite.testFiles.length > 0)
    ? statusPayload.testSuite.testFiles
    : ((Array.isArray(statusPayload?.scripts) && statusPayload.scripts.length > 0)
      ? statusPayload.scripts
      : normalizedSuite.testFiles);

  let consoleBodyRef = null;
  const appendConsoleLine = text => {
    const raw = String(text ?? '');
    if (!raw) return;
    const withNl = raw.endsWith('\n') ? raw : `${raw}\n`;
    tsState.consoleLogs.push(withNl);
    if (consoleBodyRef) {
      consoleBodyRef.textContent = tsState.consoleLogs.join('');
      if (typeof consoleBodyRef.scrollHeight === 'number') {
        consoleBodyRef.scrollTop = consoleBodyRef.scrollHeight;
      }
    }
  };

  const startTestRun = async ({ mode, testFile = null }) => {
    if (tsState.runStatus === 'running') return;
    if (tsState.eventSource) { try { tsState.eventSource.close(); } catch {} tsState.eventSource = null; }
    tsState.runStatus = 'running';
    tsState.runningMode = mode;
    tsState.runningTestFile = testFile;
    tsState.exitCode = null;
    tsState.durationMs = null;
    const modeLabel = mode === 'single' ? '单脚本试跑' : (mode === 'smoke' ? '冒烟测试集' : '全量回归集');
    tsState.consoleLogs = [`正在启动测试运行（${modeLabel}${testFile ? ` | 文件：${testFile}` : ''}）…\n`];
    remountTestsIfActive();

    try {
      if (typeof apiPost !== 'function') throw new Error('测试运行 API 未挂载');
      const started = await apiPost('/api/studio/tests/run', {
        repo: curRepoId,
        mode,
        ...(testFile ? { testFile } : {}),
        ...(statusQueryTrack ? { track: statusQueryTrack, sliceId: statusQuerySliceId } : {}),
      });
      tsState.activeJobId = started?.jobId || null;
      const streamUrl = started?.streamUrl
        || (started?.jobId ? `/api/studio/tests/stream?jobId=${encodeURIComponent(started.jobId)}` : null);

      if (streamUrl && typeof EventSource !== 'undefined') {
        const es = new EventSource(streamUrl);
        tsState.eventSource = es;
        const onDataChunk = ev => {
          try {
            const parsed = JSON.parse(ev.data || '{}');
            appendConsoleLine(parsed.text || parsed.line || parsed.chunk || parsed.message || `${ev.data}\n`);
          } catch {
            appendConsoleLine(`${ev.data || ''}\n`);
          }
        };
        es.addEventListener('stdout', onDataChunk);
        es.addEventListener('stderr', ev => {
          try {
            const parsed = JSON.parse(ev.data || '{}');
            appendConsoleLine(`[stderr] ${parsed.text || parsed.line || ev.data}\n`);
          } catch {
            appendConsoleLine(`[stderr] ${ev.data || ''}\n`);
          }
        });
        es.addEventListener('chunk', onDataChunk);
        es.addEventListener('log', onDataChunk);
        es.onmessage = onDataChunk;
        es.addEventListener('done', async ev => {
          es.close();
          tsState.eventSource = null;
          let doneData = {};
          try { doneData = JSON.parse(ev.data || '{}'); } catch {}
          const exitCode = Number.isFinite(Number(doneData.exitCode)) ? Number(doneData.exitCode) : (doneData.ok === false ? 1 : 0);
          const durationMs = Number(doneData.durationMs) || 0;
          tsState.exitCode = exitCode;
          tsState.durationMs = durationMs;
          tsState.runStatus = exitCode === 0 ? 'passed' : 'failed';
          if (testFile) {
            tsState.singleRunResults[testFile] = { status: tsState.runStatus, exitCode, durationMs };
          }
          appendConsoleLine(`\n[完成] 退出码 ${exitCode} | 耗时 ${durationMs} ms\n`);
          delete tsState.statusByKey[statusKey];
          delete tsState.statusByRepo[curRepoId];
          fetchTestsStatus(true);
          await onRefreshRepo?.();
          onToast?.(exitCode === 0 ? `测试运行通过 (${durationMs} ms)` : `测试运行未通过 (退出码 ${exitCode})`, { tone: exitCode === 0 ? 'emerald' : 'warn' });
          remountTestsIfActive();
        });
        es.onerror = () => {
          es.close();
          tsState.eventSource = null;
          if (tsState.runStatus === 'running') {
            tsState.runStatus = 'failed';
            appendConsoleLine('\n[连接中断] 流式日志连接已结束。\n');
          }
          remountTestsIfActive();
        };
        return;
      }

      const code = Number.isFinite(Number(started?.exitCode)) ? Number(started.exitCode) : (started?.ok === false ? 1 : 0);
      tsState.exitCode = code;
      tsState.durationMs = Number(started?.durationMs) || 0;
      tsState.runStatus = code === 0 ? 'passed' : 'failed';
      if (started?.output) appendConsoleLine(started.output);
      delete tsState.statusByKey[statusKey];
      delete tsState.statusByRepo[curRepoId];
      fetchTestsStatus(true);
      await onRefreshRepo?.();
      remountTestsIfActive();
    } catch (err) {
      tsState.runStatus = 'failed';
      appendConsoleLine(`\n[错误] ${err?.message || '启动测试失败'}\n`);
      onToast?.(err?.message || '启动测试失败', { tone: 'warn' });
      remountTestsIfActive();
    }
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const root = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    root.setAttribute('data-testid', 'clean-panel-tests');

    const latestReceiptStatus = statusPayload?.latestReceipt?.status || statusPayload?.lastRun?.status || null;
    const hasLocalPass = Boolean(statusPayload?.hasValidPassReceipt);
    const isSingleModeOnly = Boolean(statusPayload?.latestReceipt && statusPayload.latestReceipt.mode === 'single' && !hasLocalPass && !statusPayload?.lastPassedReceipt);
    const sftOverall = String(normalizedSuite.summary?.overallStatus || '');
    const sftSuiteCleanPass = Boolean(
      !isSingleModeOnly
      && normalizedSuite.summary.passedCount > 0
      && normalizedSuite.summary.failedCount === 0
      && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(sftOverall),
    );
    const hasLocalSuiteReceipt = Boolean(
      hasLocalPass
      || statusPayload?.lastPassedReceipt
      || (statusPayload?.latestReceipt && statusPayload.latestReceipt.mode !== 'single'),
    );
    const isDirtyAfterSuitePass = Boolean(statusPayload?.dirtySinceLastPass) && hasLocalSuiteReceipt;
    const lastFailed = latestReceiptStatus === 'failed' || normalizedSuite.summary.failedCount > 0 || tsState.runStatus === 'failed';
    const hasPassed = latestReceiptStatus === 'passed' || tsState.runStatus === 'passed';
    const isFullSuiteValidPass = Boolean(
      hasLocalPass
      && !statusPayload?.dirtySinceLastPass
      && !lastFailed,
    );
    const hasHistoricalSftPassOnly = Boolean(
      sftSuiteCleanPass
      && !hasLocalPass
      && !isDirtyAfterSuitePass
      && !lastFailed,
    );
    const gateMeta = isDirtyAfterSuitePass
      ? { label: '代码变更后待重跑实测', tone: 'amber' }
      : (lastFailed
        ? { label: '最近实测存在失败', tone: 'rose' }
        : (isFullSuiteValidPass
          ? { label: '最新整套测试已通过', tone: 'emerald' }
          : (hasHistoricalSftPassOnly
            ? { label: '已有历史实测收据（本机待复验）', tone: 'indigo' }
            : (hasPassed
              ? { label: '部分单测已过（整套冒烟待跑）', tone: 'amber' }
              : { label: '尚未在本机试跑', tone: 'zinc' }))));

    const testsSecondary = [
      {
        label: tsState.sampleTrialOpen ? '收起最小样例试跑' : '最小样例试跑',
        testId: 'tests-run-sample-trial-btn',
        className: `st-btn${tsState.sampleTrialOpen ? ' is-active' : ''}`,
        onClick: () => {
          tsState.sampleTrialOpen = !tsState.sampleTrialOpen;
          if (tsState.sampleTrialOpen && !state.trials && typeof onLoadTrials === 'function') {
            void Promise.resolve(onLoadTrials()).finally(() => {
              if ((!state.cleanTab || state.cleanTab === 'tests') && (!state.repoId || state.repoId === curRepoId)) {
                remountTestsIfActive();
              }
            });
          }
          remountTestsIfActive();
        },
      },
      {
        label: '运行全量测试',
        testId: 'tests-run-full-btn',
        disabled: tsState.runStatus === 'running' || !writable,
        onClick: () => { void startTestRun({ mode: 'full' }); },
      },
    ];
    if (tsState.runStatus === 'running') {
      testsSecondary.push({
        label: '停止运行',
        testId: 'tests-abort-run-btn',
        className: 'st-btn st-btn-amber',
        onClick: async () => {
          if (tsState.eventSource) { try { tsState.eventSource.close(); } catch {} tsState.eventSource = null; }
          tsState.runStatus = 'aborted';
          if (typeof apiPost === 'function' && tsState.activeJobId) {
            await apiPost('/api/studio/tests/abort', { repo: curRepoId, jobId: tsState.activeJobId }).catch(() => null);
          }
          appendConsoleLine('\n[已停止] 测试运行已手动中止。\n');
          remountTestsIfActive();
        },
      });
    }

    const summaryMeta = [
      { label: `验收准则 ${normalizedSuite.summary.acceptanceCount}`, tone: 'zinc' },
      ...(normalizedSuite.summary.skippedCount > 0 ? [{ label: `已跳过 ${normalizedSuite.summary.skippedCount}`, tone: 'amber' }] : []),
      ...(normalizedSuite.summary.failedCount > 0 ? [{ label: `失败 ${normalizedSuite.summary.failedCount}`, tone: 'rose' }] : []),
      ...(statusQueryTrack
        ? [{ label: statusQueryTrack === 'draft' ? '当前验证：草稿环境' : '当前验证：正式环境', tone: 'indigo' }]
        : []),
    ];

    const runtimeFallbackReceipt = statusPayload?.latestReceipt || statusPayload?.lastPassedReceipt || statusPayload?.lastRun || null;
    const effectiveRunItems = normalizedSuite.runItems.length > 0
      ? normalizedSuite.runItems
      : (runtimeFallbackReceipt && runtimeFallbackReceipt.status
        ? [{
            id: runtimeFallbackReceipt.receiptId || runtimeFallbackReceipt.jobId || 'runtime-suite-run',
            title: runtimeFallbackReceipt.mode === 'smoke' ? '全仓库冒烟验证套件' : '全仓库完整测试套件',
            verdict: runtimeFallbackReceipt.status === 'passed' ? 'passed' : 'failed',
            passed: runtimeFallbackReceipt.status === 'passed',
            disposition: 'executed',
            reason: `实测运行收据状态：${runtimeFallbackReceipt.status === 'passed' ? '全部通过' : '存在失败'}${testFiles.length > 0 ? `（覆盖 ${testFiles.length} 个验证脚本）` : ''}${runtimeFallbackReceipt.durationMs ? `，耗时 ${runtimeFallbackReceipt.durationMs} ms` : ''}。`,
          }]
        : []);
    const testsMetricsSentence = normalizedSuite.summary.executedTotal > 0
      ? `${!hasLocalPass ? '历史归档收据通过' : '实测通过'} ${normalizedSuite.summary.passedCount} / ${normalizedSuite.summary.executedTotal} | E2E 场景 ${normalizedSuite.summary.e2eCaseCount} 条（冒烟 ${normalizedSuite.summary.smokeCaseCount} 条）。`
      : (runtimeFallbackReceipt && runtimeFallbackReceipt.status
        ? `实测脚本通过 ${runtimeFallbackReceipt.status === 'passed' ? Math.max(testFiles.length, 1) : 0} / ${Math.max(testFiles.length, 1)}${normalizedSuite.summary.e2eCaseCount > 0 ? ` | E2E 场景 ${normalizedSuite.summary.e2eCaseCount} 条（冒烟 ${normalizedSuite.summary.smokeCaseCount} 条）` : `（共 ${Math.max(testFiles.length, 1)} 个验证脚本已核收）`}。`
        : `${testFiles.length > 0 ? `共 ${testFiles.length} 个验证脚本待首次运行` : '尚未配置测试脚本'}${normalizedSuite.summary.e2eCaseCount > 0 ? ` | E2E 场景 ${normalizedSuite.summary.e2eCaseCount} 条` : ''}。`);

    // Tier 1: 统一内联副标题与标签栏操作（兼容 tests-action-toolbar testid）
    root.append(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'tests',
      innerTestId: 'tests-action-toolbar',
      statusTone: gateMeta.tone,
      exitAssertionsPassed: gateMeta.tone === 'emerald' && areModuleExitAssertionsAllPassed(state, snap, opts, 'tests', true),
      conclusionText: `${gateMeta.label} | ${testsMetricsSentence}`,
      metaBadges: summaryMeta,
      secondaryActions: testsSecondary,
      primaryAction: {
        label: '运行冒烟集',
        testId: 'tests-run-smoke-btn',
        accentClass: 'st-btn-install-cta',
        disabled: tsState.runStatus === 'running' || !writable,
        onClick: () => { void startTestRun({ mode: 'smoke' }); },
      },
    }));

    // Live Streaming Console
    const showConsole = tsState.runStatus !== 'idle' || tsState.consoleLogs.length > 0;
    const consoleCard = mk('section', null, 'st-card st-wb-panel-card');
    consoleCard.setAttribute('data-testid', 'tests-live-console');
    consoleCard.hidden = !showConsole;
    if (showConsole) {
      const cHead = mk('div', null, 'st-focus-card-head');
      const statusBadge = tsState.runStatus === 'running'
        ? badge('执行输出中…', 'indigo', { withDot: true })
        : (tsState.runStatus === 'passed'
          ? badge(`已通过 (${tsState.durationMs || 0} ms)`, 'emerald', { withDot: true })
          : (tsState.runStatus === 'failed'
            ? badge(`失败 (退出码 ${tsState.exitCode ?? '?'})`, 'rose', { withDot: true })
            : badge('已中止', 'zinc', { withDot: true })));
      cHead.append(
        mk('strong', `实时流式测试终端${tsState.runningTestFile ? ` | ${tsState.runningTestFile}` : ''}`),
        (() => {
          const g = mk('div', null, 'st-graph-controls');
          g.append(
            statusBadge,
            testBtn('重新运行', 'tests-console-rerun-btn', 'st-btn st-btn-xs', () => {
              void startTestRun({
                mode: tsState.runningMode || 'smoke',
                testFile: tsState.runningTestFile || null,
              });
            }, tsState.runStatus === 'running'),
            testBtn('清空输出', 'tests-console-clear-btn', 'st-btn st-btn-xs', () => {
              tsState.consoleLogs = [];
              remountTestsIfActive();
            }, tsState.runStatus === 'running'),
            testBtn('收起终端', 'tests-console-close-btn', 'st-btn st-btn-xs', () => {
              tsState.consoleLogs = [];
              tsState.runStatus = 'idle';
              remountTestsIfActive();
            }, tsState.runStatus === 'running'),
          );
          return g;
        })(),
      );
      const pre = mk('pre', tsState.consoleLogs.join(''), 'st-exec-log clean-tests-console-body');
      pre.setAttribute('data-preserve-scroll', 'tests-live-console');
      consoleBodyRef = pre;
      consoleCard.append(cHead, pre);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          try { pre.scrollTop = pre.scrollHeight; } catch {}
        });
      }
    }
    root.append(consoleCard);

    // Optional Inline Sample Trial Panel
    if (tsState.sampleTrialOpen) {
      const trialWrap = mk('div', null, 'st-focus-stack');
      if (tsState.trialError) {
        const errBanner = mk('div', tsState.trialError, 'st-notice-banner is-warn');
        errBanner.setAttribute('data-testid', 'tests-trial-error-banner');
        trialWrap.append(errBanner);
      }
      const trialHost = mk('div');
      mountSampleTrialPanel(trialHost, {
        doc,
        state,
        trialsData: state.trials,
        writable,
        onRunTrial: async (spec, triggerBtn) => {
          if (typeof opts.onRunTrial !== 'function' || tsState.trialRunning) return;
          tsState.trialRunning = true;
          tsState.trialError = null;
          remountTestsIfActive();
          try {
            const res = await opts.onRunTrial({ ...spec, hitlConfirmed: true }, triggerBtn);
            if (res?.trial?.trialId) state.rtSelectedTrialId = res.trial.trialId;
            if (res?.stbEntry?.id) state.rtSelectedStbId = res.stbEntry.id;
            if (typeof onLoadTrials === 'function') {
              await Promise.resolve(onLoadTrials()).catch(() => null);
            }
            onToast?.('最小样例沙箱试跑已完成', { tone: 'emerald' });
          } catch (err) {
            const { status, code } = extractErrorCodeAndStatus(err);
            tsState.trialError = (status === 503 || code === 'NO_AVAILABLE_HOST')
              ? '当前未检测到可用的本机智能体 CLI（503 NO_AVAILABLE_HOST），请先安装并登录受支持的本机 CLI（Claude Code、Codex、Kimi Code 或 DSH）后再启动试跑。'
              : (err?.message || '最小样例试跑失败');
            onToast?.(tsState.trialError, { tone: 'warn' });
          } finally {
            tsState.trialRunning = false;
            remountTestsIfActive();
          }
        },
        onOpenStbTrace: () => {
          tsState.stbOpen = true;
          remountTestsIfActive();
        },
      });
      trialWrap.append(trialHost);
      root.append(trialWrap);
    }

    // Tier 2: 主工作区（业务验证场景清单 + 单源人工定标盲测台）
    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    const e2eCard = mk('section', null, 'st-card real-repo-panel-card');
    e2eCard.setAttribute('data-testid', 'real-repo-e2e-specs-card');
    const e2eHead = mk('div', null, 'st-focus-card-head');
    e2eHead.append(mk('strong', `业务验证场景清单 (${normalizedSuite.summary.e2eCaseCount} 条场景)`));
    const e2eFilterInp = mk('input', null, 'st-input');
    e2eFilterInp.type = 'search';
    e2eFilterInp.style.maxWidth = '240px';
    e2eFilterInp.placeholder = '按场景名称或关键词过滤…';
    e2eFilterInp.value = tsState.e2eFilterQuery || '';
    e2eFilterInp.setAttribute('data-testid', 'tests-e2e-filter-input');
    e2eFilterInp.setAttribute('data-preserve-focus', 'tests-e2e-filter-input');
    e2eHead.append(e2eFilterInp);
    e2eCard.append(e2eHead);

    const specLinksRow = mk('div', null, 'st-graph-controls');
    const specBtnDisambig = computeDisambiguatedLabels(normalizedSuite.e2eSpecs, {
      getTitle: sp => humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || '验证规格说明',
      getId: sp => sp.specId || sp.uid || '',
      getContextHint: sp => extractPathDisambiguator(sp.path || '', sp.specId || ''),
    });
    normalizedSuite.e2eSpecs.forEach((sp, spIdx) => {
      if (sp.path || sp.uid) {
        const dSpec = specBtnDisambig[spIdx];
        const specBtnLabel = dSpec?.fullLabel || humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || '查看规格原文';
        const btn = testBtn(
          specBtnLabel,
          `clean-tests-open-spec-${sp.specId || sp.uid}`,
          'st-btn st-btn-xs',
          () => { onOpenArtifactDoc?.({ path: sp.path, uid: sp.uid, code: sp.specId, title: sp.title }); },
        );
        btn.dataset.specId = String(sp.specId || sp.uid || '');
        btn.title = formatEntityHoverTooltip({
          title: dSpec?.title || sp.title || '',
          id: sp.specId || sp.uid || '',
          path: sp.path || '',
        });
        specLinksRow.append(btn);
      }
    });

    const flatCases = [];
    for (const sp of normalizedSuite.e2eSpecs) {
      const cleanSpecName = humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || sp.specId || '';
      for (const c of sp.cases || []) {
        const cleanCaseTitle = stripLeadingMachineIdPrefix(
          String(c.title || c.id || '')
            .replace(/^\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*[:：-]?\s*/i, '')
            .replace(/\s*\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*$/i, '')
            .trim(),
        ) || c.id;
        const rawId = c.id || 'TC';
        const displayCode = formatTestCaseDisplayId(sp, rawId);
        flatCases.push({
          id: rawId,
          displayCode,
          title: sanitizeRealInspectorCopy(cleanCaseTitle, state.navState),
          isSmoke: String(c.tier || '').toLowerCase() === 'smoke',
          specTitle: cleanSpecName,
          specPath: sp.path || '',
        });
      }
    }
    const flatCasesDisambig = computeDisambiguatedLabels(flatCases, {
      getTitle: c => c.title,
      getId: c => c.displayCode || c.id,
      getContextHint: c => c.specTitle,
    });
    flatCases.forEach((c, idx) => {
      c.isColliding = Boolean(flatCasesDisambig[idx]?.isColliding);
      c.disambigSuffix = flatCasesDisambig[idx]?.disambigSuffix || '';
    });

    const renderCaseRow = c => {
      const caseKey = c.displayCode || c.id;
      const isExpanded = tsState.expandedCaseId === caseKey;
      const itemWrap = mk('div', null, 'st-case-item-wrap');
      const row = mk('div', null, `list-row st-clickable-row${isExpanded ? ' is-detail-open' : ''}`);
      row.dataset.caseId = caseKey;
      row.dataset.rawCaseId = c.id;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      row.title = formatEntityHoverTooltip({
        title: c.title,
        id: caseKey,
        path: c.specPath || '',
        extra: `场景标识：${caseKey}`,
      });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(mk('span', c.title, 'st-primary-title'));
      if (c.isColliding && c.disambigSuffix) {
        const disHint = mk('span', `（${c.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        left.append(disHint);
      }
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      right.append(
        badge(c.isSmoke ? '冒烟集' : '全量回归', c.isSmoke ? 'emerald' : 'zinc'),
        mk('span', isExpanded ? '▴' : '▾', 'st-muted-xs'),
      );
      row.append(left, right);
      row.addEventListener('click', () => {
        tsState.expandedCaseId = tsState.expandedCaseId === caseKey ? null : caseKey;
        renderE2eCasesInPlace();
      });
      itemWrap.append(row);

      if (isExpanded) {
        const detBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
        detBox.setAttribute('data-testid', 'e2e-case-detail-panel');
        detBox.dataset.caseId = caseKey;
        detBox.append(
          mk('div', `所属验证规格：${c.specTitle || '端到端验证规格'} | 层次：${c.isSmoke ? '冒烟集' : '全量回归'}`, 'st-muted-xs'),
        );
        const isColleagueView = Boolean(
          state?.navState?.entryRole === 'colleague'
          || state?.navState?.previewRole === 'colleague'
          || state?.navState?.consumerLockMode === 'locked_consumer',
        );
        const acts = mk('div', null, 'st-graph-controls');
        if (c.specPath) {
          acts.append(testBtn('打开规格原文', `e2e-case-open-spec-${caseKey}`, 'st-btn st-btn-xs', () => {
            onOpenArtifactDoc?.({ path: c.specPath, title: c.specTitle });
          }));
        }
        if (!isColleagueView) {
          const caseAnchor = { kind: 'test', uid: `test:${caseKey}`, code: caseKey, path: c.specPath || '', title: c.title };
          const analyzeBtn = testBtn('与智能体分析失败原因', 'e2e-case-analyze-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenAnchorSession?.({
              anchor: caseAnchor,
              dispatchTier: 'think',
              role: 'clarify',
              title: `测试分析：${c.title}`,
              prompt: `请分析验证场景「${c.title}」（所属规格：${c.specTitle || c.specPath || 'E2E 规格'}）的覆盖边界与潜在失败根因，先只读诊断。`,
              autoSend: true,
            });
          });
          analyzeBtn.setAttribute('data-dispatch', 'think');

          const repairBtn = testBtn('补修此验证用例', 'e2e-case-repair-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenAnchorSession?.({
              anchor: caseAnchor,
              dispatchTier: 'exec',
              role: 'revise',
              title: `补修用例：${c.title}`,
              prompt: `请补修或强化验证场景「${c.title}」（规格文件：${c.specPath || 'E2E 规格'}）对应的自动化测试并运行验证。`,
              autoSend: false,
            });
          }, !writable);
          repairBtn.setAttribute('data-dispatch', 'exec');

          acts.append(analyzeBtn, repairBtn);
        }
        detBox.append(acts);
        itemWrap.append(detBox);
      }
      return itemWrap;
    };

    const e2eListHost = mk('div', null, 'st-wb-section-stack');
    const renderE2eCasesInPlace = () => {
      e2eListHost.replaceChildren();
      const q = String(tsState.e2eFilterQuery || '').trim().toLowerCase();
      const filteredCases = q
        ? flatCases.filter(c => `${c.displayCode || ''} ${c.id} ${c.title} ${c.specTitle}`.toLowerCase().includes(q))
        : flatCases;
      if (flatCases.length === 0) {
        e2eListHost.append(mk('div', '当前仓库暂无结构化 E2E 业务场景规格记录。', 'st-muted-xs'));
      } else if (filteredCases.length === 0) {
        e2eListHost.append(mk('div', '没有匹配当前搜索关键词的验证场景。', 'st-muted-xs'));
      } else if (filteredCases.length > 6) {
        const buckets = [
          { title: '一、首次接入、引擎配置与隐私保护', items: [] },
          { title: '二、需求梳理、图谱追溯与任务协同', items: [] },
          { title: '三、隔离试跑、盲测定标与安全发布', items: [] },
        ];
        for (const c of filteredCases) {
          const hay = `${c.id} ${c.title} ${c.specTitle}`;
          if (/(?:首次|接入|冷启动|导览|向导|新建|导入|引擎|密钥|防泄密|脱敏|隐私|J1|J3|TC-001|TC-002|TC-003|TC-011|TC-013)/i.test(hay)) {
            buckets[0].items.push(c);
          } else if (/(?:需求|查重|图谱|拓扑|切片|审阅|澄清|编排|会话|任务|指纹|J2|J5|J6|J8|TC-004|TC-006|TC-007|TC-008|TC-009|TC-012|TC-015|TC-016|TC-018)/i.test(hay)) {
            buckets[1].items.push(c);
          } else {
            buckets[2].items.push(c);
          }
        }
        for (const bk of buckets) {
          if (bk.items.length === 0) continue;
          const grp = mk('div', null, 'st-e2e-group-box');
          const gHead = mk('div', null, 'st-e2e-group-title');
          gHead.append(mk('strong', bk.title), mk('span', `${bk.items.length} 条`, 'st-muted-xs st-tabular'));
          grp.append(gHead);
          for (const c of bk.items) grp.append(renderCaseRow(c));
          e2eListHost.append(grp);
        }
      } else {
        const flatList = mk('div', null, 'real-repo-case-list');
        for (const c of filteredCases) flatList.append(renderCaseRow(c));
        e2eListHost.append(flatList);
      }
    };
    e2eFilterInp.addEventListener('input', () => {
      tsState.e2eFilterQuery = e2eFilterInp.value;
      renderE2eCasesInPlace();
    });
    renderE2eCasesInPlace();
    e2eCard.append(e2eListHost);
    primaryCanvas.append(e2eCard);

    // 迁入本页的「单源人工定标盲测台」
    const buildBlindEvalCardEl = () => renderBlindEvalCard(doc, {
      state,
      dlg: cleanState.dialogue,
      opts,
      curRepoId,
      writable,
      apiJson,
      apiPost,
      onToast,
      onRerender: repaintBlindEvalInPlace,
    });
    let blindCardRef = null;
    function repaintBlindEvalInPlace() {
      if (!blindCardRef || (!blindCardRef.isConnected && !primaryCanvas.contains?.(blindCardRef))) {
        remountTestsIfActive();
        return;
      }
      const nextBlind = buildBlindEvalCardEl();
      preserveScrollAndFocus(nextBlind, () => {
        if (typeof blindCardRef.replaceWith === 'function') {
          blindCardRef.replaceWith(nextBlind);
        } else if (blindCardRef.parentNode?.replaceChild) {
          blindCardRef.parentNode.replaceChild(nextBlind, blindCardRef);
        }
      }, { doc });
  opts.onAfterModuleRender?.();
      blindCardRef = nextBlind;
    }
    blindCardRef = buildBlindEvalCardEl();
    primaryCanvas.append(blindCardRef);
    root.append(primaryCanvas);

    // Tier 3: 默认折叠的底层测试脚本、执行收据与防伪轨迹对账（含原文规格按钮）
    const diagFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    diagFold.setAttribute('data-testid', 'tests-diagnostics-fold');
    diagFold.setAttribute('data-preserve-key', 'tests-diagnostics-fold');
    diagFold.append(mk(
      'summary',
      `底层测试脚本 (${testFiles.length} 个)、执行收据 (${effectiveRunItems.length} 条) 与会话轨迹防伪核验`,
    ));
    const diagBody = mk('div', null, 'st-wb-section-stack st-page-diagnostics-body');

    const lockVerifyBar = mk('div', null, 'st-focus-card-head');
    lockVerifyBar.append(
      mk('span', `准出验收准则 ${normalizedSuite.planCriteria.length} 条 | 版本锁核对`, 'st-muted-xs'),
      testBtn('核验测试计划锁', 'tests-validate-plan-btn', 'st-btn st-btn-xs', () => {
        onOpenExecutionDrawer?.({ actionId: 'sft_validate_plan' });
      }),
    );
    diagBody.append(lockVerifyBar);
    if ((specLinksRow.children?.length ?? specLinksRow.childNodes?.length ?? 0) > 0) {
      const specLinksBar = mk('div', null, 'st-focus-card-head');
      specLinksBar.append(mk('span', '验证规格原文文档', 'st-muted-xs'), specLinksRow);
      diagBody.append(specLinksBar);
    }

    const scriptsCard = mk('section', null, 'st-card real-repo-panel-card');
    scriptsCard.setAttribute('data-testid', 'real-repo-test-files-card');
    scriptsCard.append(mk('strong', `仓库可执行测试脚本列表 (${testFiles.length} 个脚本 | 点击右侧按钮立即运行)`));
    if (testFiles.length === 0) {
      scriptsCard.append(mk('div', '未扫描到关联测试脚本文件。', 'st-muted-xs'));
    } else {
      const fList = mk('div', null, 'real-repo-case-list clean-test-scripts-scroll');
      fList.setAttribute('data-preserve-scroll', 'clean-test-scripts-scroll');
      testFiles.forEach((tf, idx) => {
        const filePath = tf.path || tf.name || '';
        const tfIdentity = describeDocumentIdentity(filePath, tf.displayTitle || tf.title || '');
        const tfLabel = tfIdentity.title || tf.name || filePath;
        const row = mk('div', null, 'list-row');
        row.dataset.filePath = filePath;
        row.title = formatEntityHoverTooltip({ title: tfLabel, path: filePath });
        const left = mk('div', null, 'st-focus-title-row');
        left.append(
          mk('strong', tfLabel, 'st-primary-title'),
          mk('span', tf.moduleArea || tfIdentity.moduleArea || '自动化验证脚本', 'st-muted-xs'),
        );
        const right = mk('div', null, 'st-focus-title-row st-case-row-right');
        const singleRes = tsState.singleRunResults[filePath] || statusPayload?.scriptStatuses?.[filePath] || null;
        if (singleRes) {
          right.append(badge(
            singleRes.status === 'passed' ? `通过 (${singleRes.durationMs} ms)` : `失败 (${singleRes.exitCode})`,
            singleRes.status === 'passed' ? 'emerald' : 'rose',
            { withDot: true },
          ));
        }
        const vc = Number(tf.verifiersCount) || 0;
        right.append(
          badge(`验证锁 ${vc} 条`, vc > 0 ? 'emerald' : 'zinc'),
          testBtn('单脚本试跑', `tests-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {
            void startTestRun({ mode: 'single', testFile: filePath });
          }, tsState.runStatus === 'running' || !filePath || !writable),
        );
        row.append(left, right);
        fList.append(row);
      });
      scriptsCard.append(fList);
    }
    diagBody.append(scriptsCard);

    const recCard = mk('section', null, 'st-card real-repo-panel-card');
    recCard.setAttribute('data-testid', 'real-repo-run-receipts-card');
    recCard.append(mk('strong', `准出验收准则与实测执行收据表 (${effectiveRunItems.length} 条收据 / ${normalizedSuite.planCriteria.length} 条准则)`));
    const criteriaById = new Map(normalizedSuite.planCriteria.map(p => [p.id, p]));
    const recGrid = mk('div', null, 'grid-2');
    const runsCol = mk('div', null, 'st-focus-stack');
    runsCol.append(mk('div', '历史与最新测试运行记录', 'sidebar-section-lbl'));
    if (effectiveRunItems.length === 0) {
      runsCol.append(mk('div', '暂无实测运行收据，点击上方「运行冒烟集」或「运行全量测试」生成真实记录。', 'st-muted-xs'));
    } else {
      for (const r of effectiveRunItems) {
        const outcome = classifyRunItemOutcome(r);
        const matchedCrit = r.requirementId ? criteriaById.get(r.requirementId) : null;
        const cleanReason = r.reason ? sanitizeRealInspectorCopy(r.reason, state.navState).replace(/按范围显式跳过/g, '按范围跳过').replace(/显式跳过/g, '已跳过') : '';
        const reasonHeading = cleanReason && /[\u4e00-\u9fff]/.test(cleanReason)
          ? cleanReason.split(/[。；;\n]/)[0].trim()
          : '';
        const rawTitle = matchedCrit?.displayTitle || matchedCrit?.title || matchedCrit?.description || r.displayTitle || r.title || reasonHeading || '实测验收条目';
        const humanTitle = sanitizeRealInspectorCopy(rawTitle, state.navState);
        const rRow = mk('div', null, 'real-repo-receipt-row');
        rRow.dataset.runId = r.id || '';
        if (r.requirementId) rRow.dataset.reqId = r.requirementId;
        rRow.title = formatEntityHoverTooltip({
          title: humanTitle,
          id: [r.id, r.requirementId].filter(Boolean).join(' / '),
        });
        const rTop = mk('div', null, 'st-focus-card-head');
        const rLeft = mk('div', null, 'st-focus-title-row');
        rLeft.append(
          mk('strong', humanTitle, 'st-primary-title'),
        );
        rTop.append(rLeft, badge(outcome.label, outcome.tone, { withDot: true }));
        rRow.append(rTop);
        if (cleanReason && cleanReason !== humanTitle) rRow.append(mk('div', cleanReason, 'st-muted-xs'));
        runsCol.append(rRow);
      }
    }
    const planCol = mk('div', null, 'st-focus-stack');
    planCol.append(mk('div', '准出验收准则清单', 'sidebar-section-lbl'));
    if (normalizedSuite.planCriteria.length === 0) {
      planCol.append(mk('div', '当前仓库暂无结构化准出验收准则条目。', 'st-muted-xs'));
    } else {
      for (const p of normalizedSuite.planCriteria) {
        const critTitle = sanitizeRealInspectorCopy(
          p.displayTitle || stripLeadingMachineIdPrefix(p.description || '') || p.description || '行为验收准则',
          state.navState,
        );
        const pRow = mk('div', null, 'real-repo-receipt-row');
        pRow.dataset.criteriaId = p.id || '';
        pRow.title = formatEntityHoverTooltip({ title: critTitle, id: p.id || '' });
        const pTop = mk('div', null, 'st-focus-card-head');
        pTop.append(
          mk('strong', critTitle, 'st-primary-title'),
          badge(p.requireDirectBehavior ? '包含端到端行为验证' : '常规覆盖', p.requireDirectBehavior ? 'indigo' : 'zinc'),
        );
        pRow.append(pTop);
        planCol.append(pRow);
      }
    }
    recGrid.append(runsCol, planCol);
    recCard.append(recGrid);
    diagBody.append(recCard);

    const stbFold = mk('details', null, 'st-card real-repo-panel-card');
    stbFold.setAttribute('data-testid', 'tests-stb-reconciliation-fold');
    stbFold.setAttribute('data-preserve-key', 'tests-stb-fold');
    stbFold.open = Boolean(tsState.stbOpen);
    stbFold.append(mk('summary', '会话轨迹防伪核验（展开核验实测轨迹与独立证据签名）'));
    const stbBody = mk('div');
    stbFold.addEventListener('toggle', () => {
      tsState.stbOpen = stbFold.open;
      if (stbFold.open && !state.stb) {
        void onLoadStb?.().then(() => remountTestsIfActive());
      }
    });
    if (tsState.stbOpen) {
      mountStbReconciliationPanel(stbBody, {
        doc,
        state,
        stbData: state.stb,
        selectedStbId: state.rtSelectedStbId,
        onSelectStb: id => {
          state.rtSelectedStbId = id;
          remountTestsIfActive();
        },
        onOpenSampleTrial: () => {
          tsState.sampleTrialOpen = true;
          remountTestsIfActive();
        },
      });
    }
    stbFold.append(stbBody);
    diagBody.append(stbFold);

    diagFold.append(diagBody);
    root.append(diagFold);

    host.append(root);
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 模块 5：开发与任务（默认真实任务与多宿主拓扑 + 轻量二级切看运行日志与排障雷达）
 */
export function mountCleanOrchestrationModule(host, opts = {}) {
  const {
    doc = document,
    state,
    snap = state?.snap || null,
    repo,
    repoId,
    onStateChange,
    onBindRealSession,
    mountExistingRuntimePanel,
  } = opts;
  const { mk, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const orchState = cleanState.orchestration;
  const curRepoId = repoId || state?.repoId || 'default';
  const remountOrchestrationIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'orchestration') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanOrchestrationModule(host, opts);
    }
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-orchestration');

    const orchData = state.realOrchestration || {};
    const tasksCount = Array.isArray(orchData.tasks) ? orchData.tasks.length : 0;
    const sessionsCount = Array.isArray(orchData.sessions) ? orchData.sessions.length : 0;
    const unboundCount = Array.isArray(orchData.unboundSessions) ? orchData.unboundSessions.length : 0;

    // Tier 1: 统一内联副标题与标签栏操作
    wrap.append(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'orchestration',
      statusTone: orchState.subView === 'runtime' ? 'indigo' : (tasksCount > 0 ? 'emerald' : 'zinc'),
      exitAssertionsPassed: orchState.subView !== 'runtime' && areModuleExitAssertionsAllPassed(state, snap, opts, 'orchestration', false),
      conclusionText: orchState.subView === 'runtime'
        ? '当前正在查看跨仓执行计划树、原始会话日志流与运行锁排障状态；可随时切回任务拓扑视图。'
        : `已识别 ${tasksCount} 项开发规格任务与 ${sessionsCount} 个已关联主/子会话${unboundCount > 0 ? `（另有 ${unboundCount} 个待归属会话）` : ''}；可在下方绑定或追查各宿主进度。`,
      primaryAction: null,
    }));

    // Tier 2: 主工作区
    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');

    const subNav = mk('div', null, 'st-card st-clean-subnav');
    const pills = mk('div', null, 'st-segmented-control');
    pills.append(
      testBtn('任务与会话拓扑', 'orch-subview-topology', `st-seg-btn${orchState.subView === 'topology' ? ' is-active' : ''}`, () => {
        orchState.subView = 'topology';
        remountOrchestrationIfActive();
      }),
      testBtn('运行日志与锁排障', 'orch-subview-runtime', `st-seg-btn${orchState.subView === 'runtime' ? ' is-active' : ''}`, () => {
        orchState.subView = 'runtime';
        remountOrchestrationIfActive();
      }),
    );
    subNav.append(pills);
    primaryCanvas.append(subNav);

    if (orchState.subView === 'runtime') {
      const rtSlot = mk('div', null, 'clean-orch-runtime-slot');
      primaryCanvas.append(rtSlot);
      wrap.append(primaryCanvas);

      const rtFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      rtFold.setAttribute('data-testid', 'orch-diagnostics-fold');
      rtFold.setAttribute('data-preserve-key', 'orch-diagnostics-fold');
      rtFold.append(mk('summary', `任务与会话计数明细（${tasksCount} 任务 / ${sessionsCount} 会话 / ${unboundCount} 待归属）`));
      const rtFoldBody = mk('div', null, 'st-page-diagnostics-body');
      rtFoldBody.append(mk('div', `任务 ${tasksCount} | 已关联会话 ${sessionsCount} | 待归属会话 ${unboundCount}`, 'st-muted-xs st-tabular'));
      rtFold.append(rtFoldBody);
      wrap.append(rtFold);

      host.append(wrap);
      if (typeof mountExistingRuntimePanel === 'function') {
        mountExistingRuntimePanel(rtSlot);
      }
      return;
    }

    primaryCanvas.append(renderRealOrchestrationSubTab(
      doc,
      state,
      state.navState,
      state.realOrchestration,
      {
        repo: repo || (Array.isArray(state.repos) ? state.repos.find(r => r.id === (repoId || state.repoId)) : null),
        onBindRealSession,
      },
      () => {
        onStateChange?.();
        remountOrchestrationIfActive();
      },
    ));
    wrap.append(primaryCanvas);

    // Tier 3: 默认折叠运行摘要详情
    const orchFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    orchFold.setAttribute('data-testid', 'orch-diagnostics-fold');
    orchFold.setAttribute('data-preserve-key', 'orch-diagnostics-fold');
    orchFold.append(mk('summary', `多宿主会话索引与绑定明细（${tasksCount} 任务 / ${sessionsCount} 会话）`));
    const orchFoldBody = mk('div', null, 'st-page-diagnostics-body');
    orchFoldBody.append(mk('div', `已扫描任务 ${tasksCount} | 已绑定会话 ${sessionsCount} | 待归属池 ${unboundCount}`, 'st-muted-xs st-tabular'));
    orchFold.append(orchFoldBody);
    wrap.append(orchFold);

    host.append(wrap);
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 模块 6：试用与发布（无真实发布时绝不渲染假业务单据；常驻 .skillpack 打包导出同步与发布准出检查）
 */
export function mountCleanReleaseModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    repo,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onOpenTab,
    mountRealDailyPanel,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const relState = cleanState.release;
  const testsState = cleanState.tests;
  const curRepoId = repoId || state.repoId || 'default';
  const curRepoName = repo?.displayName || repo?.name || snap?.repoName || '当前项目';
  const isReadOnlyConsumer = Boolean(opts.isReadOnlyConsumer);
  const relSlug = (
    String(repo?.name || curRepoId || 'studio-skillpack')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'studio-skillpack'
  ).slice(0, 40);

  if (!relState.packId) {
    relState.packId = relSlug;
  }
  const selectedRuntimeLlm = relState.runtimeLlm === 'required' ? 'required' : 'none';
  relState.runtimeLlm = selectedRuntimeLlm;

  const ptr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const ptrSlices = ptr?.slices || state.currentRelease?.slices || {};
  const hasRealRelease = Boolean(
    ptr?.releaseId
    || ptr?.verifiedReleaseId
    || Object.values(ptrSlices).some(s => Boolean(s?.verifiedReleaseId)),
  );

  const lp = opts.lifecycleProgress || state?.snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const {
    selectedTrack,
    defaultSliceId,
    hasActiveDraft,
    statusKey: statusCacheKey,
    statusUrl,
  } = resolveActiveTestStatusQuery(state, curRepoId, lp, { useReleaseSelectedTrack: true });

  const remountReleaseIfActive = () => {
    if ((!state.cleanTab || state.cleanTab === 'release') && (!state.repoId || state.repoId === curRepoId)) {
      mountCleanReleaseModule(host, opts);
    }
  };

  // Ensure preflight & tests status loaded (with active track)
  if (!isReadOnlyConsumer && !relState.preflightLoaded && typeof apiJson === 'function') {
    relState.preflightLoaded = true;
    void apiJson('/api/studio/release/preflight')
      .then(res => { relState.preflight = res; })
      .catch(() => null)
      .finally(() => {
        remountReleaseIfActive();
      });
  }
  testsState.onStatusSettledByKey ??= {};
  const needStatusFetch = Boolean(testsState.needsStatusRefresh) || !Object.hasOwn(testsState.statusByKey, statusCacheKey);
  if (!isReadOnlyConsumer && needStatusFetch && testsState.loadingByKey[statusCacheKey]) {
    testsState.onStatusSettledByKey[statusCacheKey] = remountReleaseIfActive;
  } else if (!isReadOnlyConsumer && needStatusFetch && typeof apiJson === 'function') {
    testsState.needsStatusRefresh = false;
    testsState.loadingByKey[statusCacheKey] = true;
    void apiJson(statusUrl)
      .then(res => {
        testsState.statusByKey[statusCacheKey] = res;
        testsState.statusByRepo[curRepoId] = res;
      })
      .catch(() => null)
      .finally(() => {
        testsState.loadingByKey[statusCacheKey] = false;
        const settledCb = testsState.onStatusSettledByKey?.[statusCacheKey];
        if (testsState.onStatusSettledByKey) delete testsState.onStatusSettledByKey[statusCacheKey];
        remountReleaseIfActive();
        if (typeof settledCb === 'function' && settledCb !== remountReleaseIfActive) settledCb();
      });
  }

  const testStatus = testsState.statusByKey[statusCacheKey] || testsState.statusByRepo[curRepoId] || null;
  const hasLocalPass = Boolean(testStatus?.hasValidPassReceipt || testStatus?.lastPassedReceipt);
  const dirtySinceLastPass = Boolean(testStatus?.dirtySinceLastPass);
  const isReallyDirtyAfterPass = dirtySinceLastPass && hasLocalPass;
  const lastRunFailed = (testStatus?.latestReceipt?.status || testStatus?.lastRun?.status) === 'failed' || testsState.runStatus === 'failed';
  const testStatusPending = !isReadOnlyConsumer && !testStatus && typeof apiJson === 'function';
  const needsInitialLocalRun = dirtySinceLastPass && !hasLocalPass && !lastRunFailed;
  const needsFirstRunNotice = needsInitialLocalRun || ((testStatusPending || Boolean(testStatus)) && !hasLocalPass && !lastRunFailed);
  const promoteBlockedByTest = testStatusPending || dirtySinceLastPass || lastRunFailed || (Boolean(testStatus) && !hasLocalPass);

  const handlePromoteLive = async () => {
    if (promoteBlockedByTest || typeof apiPost !== 'function' || !writable) return;
    try {
      const nextRelId = `rel-${relSlug}-${Date.now().toString(36)}`;
      const promoteRes = await apiPost('/api/studio/releases/promote', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        releaseId: nextRelId,
        runtimeLlm: selectedRuntimeLlm,
      });
      state.currentRelease = promoteRes?.pointer || promoteRes?.currentRelease || promoteRes || {
        releaseId: nextRelId,
        verifiedReleaseId: nextRelId,
        slices: { [defaultSliceId]: { sliceId: defaultSliceId, verifiedReleaseId: nextRelId } },
      };
      remountReleaseIfActive();
      onToast?.('已批准并记录当前正式发布指针', { tone: 'emerald' });
      await opts.onRefreshRelease?.();
    } catch (err) {
      onToast?.(err?.message || '发布批准未通过门禁', { tone: 'warn' });
    }
  };

  const handleStartDraft = async () => {
    if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
    const ptrInner = ptrSlices[defaultSliceId]?.verifiedReleaseId || ptr?.releaseId || ptr?.verifiedReleaseId || null;
    relState.draftBusy = true;
    relState.draftError = null;
    remountReleaseIfActive();
    try {
      const res = await apiPost('/api/studio/releases/start-draft', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        ...(ptrInner ? { baseReleaseId: ptrInner } : {}),
      });
      relState.draftStartedSliceByRepo[curRepoId] = res?.sliceId || defaultSliceId;
      relState.selectedTrackByRepo[curRepoId] = 'draft';
      testsState.needsStatusRefresh = true;
      await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
      onToast?.('已创建隔离迭代草稿（线上正式版不受影响）', { tone: 'emerald' });
    } catch (err) {
      relState.draftError = err?.message || '开启迭代草稿失败';
      onToast?.(relState.draftError, { tone: 'warn' });
    } finally {
      relState.draftBusy = false;
      remountReleaseIfActive();
    }
  };

  const handlePromoteDraft = async () => {
    if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
    relState.draftBusy = true;
    relState.draftError = null;
    remountReleaseIfActive();
    try {
      await apiPost('/api/studio/releases/promote-draft', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        releaseId: `rel-${relSlug}-${Date.now().toString(36)}`,
        runtimeLlm: selectedRuntimeLlm,
      });
      delete relState.draftStartedSliceByRepo[curRepoId];
      delete relState.draftEvalByRepo[curRepoId];
      relState.selectedTrackByRepo[curRepoId] = 'release';
      testsState.needsStatusRefresh = true;
      await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
      onToast?.('迭代草稿已正式晋升为线上稳定版本', { tone: 'emerald' });
    } catch (err) {
      relState.draftError = err?.message || '晋升草稿未通过服务端门禁';
      onToast?.(relState.draftError, { tone: 'warn' });
    } finally {
      relState.draftBusy = false;
      remountReleaseIfActive();
    }
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-release');

    // Tier 1: 统一内联副标题与标签栏操作（全页最多 1 个实心深色主按钮）
    const releaseExitPassed = !isReadOnlyConsumer
      && hasRealRelease
      && !promoteBlockedByTest
      && areModuleExitAssertionsAllPassed(state, snap, opts, 'release', true);
    if (isReadOnlyConsumer) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: hasRealRelease ? 'emerald' : 'zinc',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: hasRealRelease
          ? `「${curRepoName}」已发布正式可用版本，可在下方日常运行台中直接使用与核验签字。`
          : `「${curRepoName}」尚未发布正式版本；作者完成测试与盲测后将同步可用工具。`,
      }));
    } else if (!hasRealRelease && promoteBlockedByTest) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'amber',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: isReallyDirtyAfterPass
          ? `「${curRepoName}」代码在最近一次实测通过后发生了变更，需重新实测通过后才可批准启用正式版本。`
          : (needsFirstRunNotice
            ? `「${curRepoName}」尚未在本机工作台完成首次实测校验，请先运行冒烟或全量测试通过后再批准启用正式版本。`
            : `「${curRepoName}」最近实测存在未通过项，暂不可批准正式版本；请先完成测试与盲测定标。`),
        secondaryActions: [
          { label: '返回对话补充修订', testId: 'release-summary-go-dialogue-btn', onClick: () => onOpenTab?.('dialogue') },
        ],
        primaryAction: {
          label: '④ 前往测试与盲测',
          testId: 'page-primary-release-go-tests-btn',
          onClick: () => onOpenTab?.('tests'),
        },
      }));
    } else if (!hasRealRelease) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'indigo',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: `「${curRepoName}」尚未启用已签名正式版本；可预检白名单 .skillpack 打包或在下方发布门禁中批准启用正式版本。`,
        secondaryActions: [
          { label: '④ 前往测试与盲测', testId: 'release-summary-go-tests-btn', onClick: () => onOpenTab?.('tests') },
        ],
      }));
    } else if (hasActiveDraft) {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'indigo',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: `「${curRepoName}」正在运行正式版本，同时存在隔离修改草稿；验证通过后可晋升草稿替换正式版。`,
        secondaryActions: [
          { label: '④ 检查草稿实测', testId: 'release-summary-go-tests-btn', onClick: () => onOpenTab?.('tests') },
        ],
        primaryAction: {
          label: relState.draftBusy ? '处理中…' : '晋升草稿为正式版',
          testId: 'page-primary-release-promote-draft-btn',
          disabled: relState.draftBusy || !writable,
          onClick: () => { void handlePromoteDraft(); },
        },
      }));
    } else {
      wrap.append(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'release',
        statusTone: 'emerald',
        exitAssertionsPassed: releaseExitPassed,
        conclusionText: `「${curRepoName}」线上正式版本运行稳定；如需调整规则而不影响同事日常使用，可开启下一版隔离草稿。`,
        primaryAction: {
          label: relState.draftBusy ? '处理中…' : '＋ 开启下一版迭代草稿',
          testId: 'page-primary-release-start-draft-btn',
          disabled: relState.draftBusy || !writable,
          onClick: () => { void handleStartDraft(); },
        },
      }));
    }

    // Tier 2: 主工作区
    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
    wrap.append(primaryCanvas);
    host.append(wrap);

    if (hasRealRelease && typeof mountRealDailyPanel === 'function') {
      const dailySlot = mk('div', null, 'clean-daily-run-slot');
      primaryCanvas.append(dailySlot);
      mountRealDailyPanel(dailySlot);
    } else if (isReadOnlyConsumer && !hasRealRelease) {
      const pendingCard = mk('section', null, 'st-card st-focus-card');
      pendingCard.setAttribute('data-testid', 'clean-consumer-pending-release');
      const pHead = mk('div', null, 'st-focus-card-head');
      pHead.append(
        mk('h2', `正式工具待交付（${curRepoName}）`, 'st-wb-h3'),
        badge('待作者发布正式版', 'zinc'),
      );
      const pActRow = mk('div', null, 'st-graph-controls');
      pActRow.style.marginTop = '8px';
      pActRow.append(
        testBtn('↻ 刷新检查发布状态', 'colleague-refresh-release-btn', 'st-btn st-btn-xs', async () => {
          try {
            await opts.onRefreshRelease?.();
            onToast?.('已重新检查正式版本发布状态', { tone: 'zinc' });
          } catch {
            onToast?.('刷新状态失败，请稍后重试', { tone: 'warn' });
          }
        }),
      );
      pendingCard.append(
        pHead,
        mk('p', '当前项目尚未发布已签名的正式版本。请等待制作人完成测试与盲测并发布正式版后，点击下方按钮刷新即可在此直接使用。', 'st-muted-xs'),
        pActRow,
      );
      primaryCanvas.append(pendingCard);
    } else if (!hasRealRelease) {
      const guideCard = mk('section', null, 'st-card st-focus-card');
      guideCard.setAttribute('data-testid', 'clean-release-empty-guide');
      const gHead = mk('div', null, 'st-focus-card-head');
      gHead.append(
        mk('h2', `日常运行与受控发布（${curRepoName}）`, 'st-wb-h3'),
        badge('尚未发布启用正式版', 'zinc'),
      );
      guideCard.append(
        gHead,
        mk('p', '当前项目尚未启用已签名正式版本。请先点击顶栏右侧「④ 前往测试与盲测」完成实测验证；也可直接在下方预检 .skillpack 白名单打包。', 'st-muted-xs'),
      );
      primaryCanvas.append(guideCard);
    }

    if (isReadOnlyConsumer) {
      return;
    }

    // Dual-track evolution card (when non-consumer author & hasRealRelease)
    if (hasRealRelease) {
      const dtCard = mk('section', null, 'st-card st-wb-panel-card');
      dtCard.setAttribute('data-testid', 'clean-dual-track-card');

      const dtHead = mk('div', null, 'st-focus-card-head');
      const dtLeft = mk('div', null, 'st-graph-controls');
      dtLeft.append(
        mk('strong', '双轨演进与草稿门禁工作台'),
        badge(hasActiveDraft ? '存在隔离演进草稿' : '线上稳定运行中', hasActiveDraft ? 'indigo' : 'emerald', { withDot: true }),
      );

      const switcher = mk('div', null, 'track-switcher');
      switcher.setAttribute('data-testid', 'clean-release-track-switcher');
      const relBtn = testBtn(
        '线上正式版',
        'clean-release-track-release-btn',
        `track-seg${selectedTrack === 'release' ? ' active' : ''}`,
        () => {
          relState.selectedTrackByRepo[curRepoId] = 'release';
          testsState.needsStatusRefresh = true;
          remountReleaseIfActive();
        },
      );
      const draftBtn = testBtn(
        '隔离修改草稿',
        'clean-release-track-draft-btn',
        `track-seg draft${selectedTrack === 'draft' ? ' active' : ''}`,
        () => {
          relState.selectedTrackByRepo[curRepoId] = 'draft';
          testsState.needsStatusRefresh = true;
          remountReleaseIfActive();
        },
      );
      switcher.append(relBtn, draftBtn);
      dtHead.append(dtLeft, switcher);
      dtCard.append(dtHead);

      const evalSummary = relState.draftEvalByRepo[curRepoId];
      const baseRelId = ptrSlices[defaultSliceId]?.verifiedReleaseId || ptr?.releaseId || ptr?.verifiedReleaseId || null;
      const humanRelVer = baseRelId
        ? humanizeReleaseLabel(baseRelId).replace(/\s*正式版$/, '')
        : 'v1.0';
      const trackSummaryText = selectedTrack === 'draft'
        ? `当前轨道：隔离修改草稿（线上基线 ${humanRelVer}）`
        : `当前轨道：线上正式版（${humanRelVer}）`;
      const trackInfoEl = mk('div', trackSummaryText, 'st-muted-xs st-tabular');
      trackInfoEl.dataset.sliceId = defaultSliceId;
      if (baseRelId) trackInfoEl.dataset.releaseId = baseRelId;
      trackInfoEl.title = formatEntityHoverTooltip({
        title: trackSummaryText,
        id: baseRelId || defaultSliceId,
      });
      dtCard.append(trackInfoEl);

      if (relState.draftError) {
        dtCard.append(mk('div', relState.draftError, 'st-wb-inline-error'));
      }
      if (evalSummary) {
        dtCard.append(mk(
          'div',
          evalSummary.evalPassed
            ? '服务端草稿门禁验证已通过，可晋升为新正式版。'
            : `草稿门禁未通过：${(evalSummary.reasons || []).join('；') || evalSummary.error || '请补齐三真值'}`,
          evalSummary.evalPassed ? 'st-notice-banner is-info' : 'st-notice-banner is-warn',
        ));
      }

      const dtActions = mk('div', null, 'st-graph-controls');
      dtActions.append(
        testBtn(
          relState.draftBusy ? '处理中…' : '＋ 开启下一版迭代草稿',
          'clean-start-draft-btn',
          'st-btn st-btn-xs',
          () => { void handleStartDraft(); },
          relState.draftBusy || !writable,
        ),
        testBtn(
          '放弃当前草稿',
          'clean-discard-draft-btn',
          'st-btn st-btn-xs',
          async () => {
            if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
            relState.draftBusy = true;
            relState.draftError = null;
            remountReleaseIfActive();
            try {
              await apiPost('/api/studio/releases/discard-draft', {
                repo: curRepoId,
                sliceId: defaultSliceId,
              });
              delete relState.draftStartedSliceByRepo[curRepoId];
              delete relState.draftEvalByRepo[curRepoId];
              relState.selectedTrackByRepo[curRepoId] = 'release';
              testsState.needsStatusRefresh = true;
              await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
              onToast?.('已放弃隔离草稿，回切线上稳定轨', { tone: 'emerald' });
            } catch (err) {
              relState.draftError = err?.message || '放弃草稿失败';
              onToast?.(relState.draftError, { tone: 'warn' });
            } finally {
              relState.draftBusy = false;
              remountReleaseIfActive();
            }
          },
          relState.draftBusy || !writable,
        ),
        testBtn(
          '运行草稿验证门禁',
          'clean-evaluate-draft-btn',
          'st-btn st-btn-xs',
          async () => {
            if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
            relState.draftBusy = true;
            relState.draftError = null;
            remountReleaseIfActive();
            try {
              const res = await apiPost('/api/studio/releases/evaluate-draft', {
                repo: curRepoId,
                sliceId: defaultSliceId,
              });
              relState.draftEvalByRepo[curRepoId] = res;
              await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
              onToast?.(res?.evalPassed ? '草稿服务端验证通过' : '草稿尚未满足服务端验证门禁', { tone: res?.evalPassed ? 'emerald' : 'warn' });
            } catch (err) {
              relState.draftError = err?.message || '运行草稿验证失败';
              onToast?.(relState.draftError, { tone: 'warn' });
            } finally {
              relState.draftBusy = false;
              remountReleaseIfActive();
            }
          },
          relState.draftBusy || !writable,
        ),
        testBtn(
          '晋升草稿为正式版',
          'clean-promote-draft-btn',
          'st-btn st-btn-emerald st-btn-xs',
          () => { void handlePromoteDraft(); },
          relState.draftBusy || !writable,
        ),
        testBtn(
          '导入样本退回单',
          'clean-import-feedback-btn',
          'st-btn st-btn-xs',
          () => {
            relState.feedbackImportOpen = !relState.feedbackImportOpen;
            if (relState.feedbackImportOpen && !relState.feedbackReturnId) {
              relState.feedbackReturnId = `#RET-${new Date().toISOString().slice(0, 7).replace('-', '')}-01`;
            }
            remountReleaseIfActive();
          },
          !writable,
        ),
      );
      dtCard.append(dtActions);

      if (relState.feedbackImportOpen) {
        const fbForm = mk('div', null, 'st-wb-subcard st-req-form-card');
        fbForm.setAttribute('data-testid', 'clean-feedback-import-form');

        const retInp = mk('input', null, 'st-input');
        retInp.placeholder = '退回单编号（如 #RET-202607-01）';
        retInp.value = relState.feedbackReturnId || '';
        retInp.setAttribute('data-testid', 'clean-feedback-returnid-input');
        retInp.addEventListener('input', () => { relState.feedbackReturnId = retInp.value; });

        const smpInp = mk('input', null, 'st-input');
        smpInp.placeholder = '样本或工单编号（如 #08503）';
        smpInp.value = relState.feedbackSampleId || '';
        smpInp.setAttribute('data-testid', 'clean-feedback-sampleid-input');
        smpInp.addEventListener('input', () => { relState.feedbackSampleId = smpInp.value; });

        const catInp = mk('input', null, 'st-input');
        catInp.placeholder = '期望纠偏分类 / 处置目标';
        catInp.value = relState.feedbackTargetCat || '';
        catInp.setAttribute('data-testid', 'clean-feedback-targetcat-input');
        catInp.addEventListener('input', () => { relState.feedbackTargetCat = catInp.value; });

        const reasonInp = mk('input', null, 'st-input');
        reasonInp.placeholder = '同事退回说明或错判原因';
        reasonInp.value = relState.feedbackReason || '';
        reasonInp.setAttribute('data-testid', 'clean-feedback-reason-input');
        reasonInp.addEventListener('input', () => { relState.feedbackReason = reasonInp.value; });

        const fbGrid = mk('div', null, 'grid-2');
        fbGrid.append(retInp, smpInp, catInp, reasonInp);
        fbForm.append(fbGrid);

        const fbActs = mk('div', null, 'st-graph-controls');
        fbActs.append(
          testBtn(
            relState.feedbackBusy ? '导入中…' : '确认导入样本退回单',
            'clean-feedback-submit-btn',
            'st-btn st-btn-emerald st-btn-xs',
            async () => {
              if (typeof apiPost !== 'function' || relState.feedbackBusy || !writable) return;
              relState.feedbackBusy = true;
              remountReleaseIfActive();
              try {
                await apiPost('/api/studio/return-samples', {
                  action: 'submit',
                  repo: curRepoId,
                  sourceSliceId: defaultSliceId,
                  returnId: String(retInp.value ?? relState.feedbackReturnId ?? '').trim() || undefined,
                  sampleId: String(smpInp.value ?? relState.feedbackSampleId ?? '').trim() || undefined,
                  targetCat: String(catInp.value ?? relState.feedbackTargetCat ?? '').trim(),
                  summary: String(reasonInp.value ?? relState.feedbackReason ?? '').trim() || '导入同事 #RET 退回待修样本',
                });
                relState.feedbackImportOpen = false;
                if (relState.returnSamplesByRepo) delete relState.returnSamplesByRepo[curRepoId];
                await opts.onRefreshRelease?.();
                await opts.onRefreshEnvAndRail?.();
                onToast?.('已导入同事 #RET 退回单，右栏进度已同步标黄待修', { tone: 'amber' });
              } catch (err) {
                onToast?.(err?.message || '导入 #RET 退回单失败', { tone: 'warn' });
              } finally {
                relState.feedbackBusy = false;
                remountReleaseIfActive();
              }
            },
            relState.feedbackBusy || !writable,
          ),
          testBtn('取消', 'clean-feedback-cancel-btn', 'st-btn st-btn-xs', () => {
            relState.feedbackImportOpen = false;
            remountReleaseIfActive();
          }),
        );
        fbForm.append(fbActs);
        dtCard.append(fbForm);
      }

      // 多条 #RET 退回队列卡片（接入 GET / POST /api/studio/return-samples）
      relState.returnSamplesByRepo = relState.returnSamplesByRepo || {};
      relState.returnSamplesLoadingByRepo = relState.returnSamplesLoadingByRepo || {};
      if (!Object.hasOwn(relState.returnSamplesByRepo, curRepoId) && !relState.returnSamplesLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
        relState.returnSamplesLoadingByRepo[curRepoId] = true;
        void apiJson(`/api/studio/return-samples?repo=${encodeURIComponent(curRepoId)}`)
          .then(res => {
            relState.returnSamplesByRepo[curRepoId] = Array.isArray(res?.returnSamples)
              ? res.returnSamples
              : (Array.isArray(res?.samples) ? res.samples : []);
          })
          .catch(() => {
            relState.returnSamplesByRepo[curRepoId] = [];
          })
          .finally(() => {
            relState.returnSamplesLoadingByRepo[curRepoId] = false;
            if (!state?.cleanTab || state.cleanTab === 'release') {
              remountReleaseIfActive();
            }
          });
      }
      const cachedReturnSamples = Array.isArray(relState.returnSamplesByRepo[curRepoId])
        ? relState.returnSamplesByRepo[curRepoId]
        : (Array.isArray(state?.returnSamples) ? state.returnSamples : []);
      const openReturnSamples = cachedReturnSamples.filter(s => s && !s.resolved && s.status !== 'resolved' && s.status !== 'cancelled');
      const isColleagueView = Boolean(
        state?.navState?.entryRole === 'colleague'
        || state?.navState?.previewRole === 'colleague'
        || state?.navState?.consumerLockMode === 'locked_consumer',
      );
      if (!isColleagueView) {
        const retQueueCard = mk('div', null, 'st-wb-subcard st-return-samples-queue');
        retQueueCard.setAttribute('data-testid', 'clean-return-samples-queue-card');
        const rqHead = mk('div', null, 'st-focus-card-head');
        rqHead.append(
          mk('strong', `同事退回样本待修队列 (${openReturnSamples.length})`),
          badge(openReturnSamples.length > 0 ? `${openReturnSamples.length} 条待修` : '队列已清空', openReturnSamples.length > 0 ? 'amber' : 'emerald', { withDot: true }),
        );
        retQueueCard.append(rqHead);
        if (openReturnSamples.length === 0) {
          retQueueCard.append(mk('div', '暂无同事退回待修样本；收到反馈包后可点击上方「导入样本退回单」入队。', 'st-muted-xs'));
        } else {
          const rqList = mk('div', null, 'st-focus-stack');
          for (const ret of openReturnSamples) {
            const retId = String(ret.returnId || ret.receiptId || ret.id || 'RET-01');
            const smpId = String(ret.sampleId || '样本');
            const row = mk('div', null, 'list-row st-return-sample-row');
            row.setAttribute('data-return-id', retId);
            const left = mk('div', null, 'st-focus-stack');
            const tLine = mk('div', null, 'st-graph-controls');
            tLine.append(
              badge(retId, 'amber'),
              mk('strong', `${smpId}：${ret.summary || ret.colleagueNote || '同事标记为错判待修'}`, 'st-primary-title'),
            );
            left.append(tLine);
            if (ret.targetCat || ret.oldCat) {
              left.append(mk('div', `原判断：${ret.oldCat || '未注明'} → 期望处置：${ret.targetCat || '待复核'}`, 'st-muted-xs'));
            }
            const right = mk('div', null, 'st-graph-controls');
            const fixBtn = testBtn('按退回样本拉起修复', `return-sample-fix-btn-${retId}`, 'st-btn st-btn-xs', () => {
              opts.onOpenAnchorSession?.({
                anchor: { kind: 'return_sample', uid: `return_sample:${retId}`, code: retId, title: `退回样本 ${retId}` },
                dispatchTier: 'exec',
                role: 'revise',
                title: `修复退回样本：${retId}`,
                prompt: `请针对同事退回样本 ${retId}（样本号：${smpId}，原因：${ret.summary || ret.colleagueNote || '错判退回'}，期望分类：${ret.targetCat || '待核实'}）定位规则缺口、补齐盲测错例并修复。`,
                autoSend: true,
              });
            }, !writable);
            fixBtn.setAttribute('data-dispatch', 'exec');
            const resolveBtn = testBtn('标为已解决', `return-sample-resolve-btn-${retId}`, 'st-btn st-btn-xs', async () => {
              if (typeof apiPost !== 'function' || !writable) return;
              try {
                await apiPost('/api/studio/return-samples', {
                  action: 'resolve',
                  repo: curRepoId,
                  returnId: retId,
                });
                delete relState.returnSamplesByRepo[curRepoId];
                await opts.onRefreshRelease?.();
                await opts.onRefreshEnvAndRail?.();
                onToast?.(`已将退回单 ${retId} 标为已解决`, { tone: 'emerald' });
                remountReleaseIfActive();
              } catch (err) {
                onToast?.(err?.message || '更新退回单状态失败', { tone: 'warn' });
              }
            }, !writable);
            right.append(fixBtn, resolveBtn);
            row.append(left, right);
            rqList.append(row);
          }
          retQueueCard.append(rqList);
        }
        dtCard.append(retQueueCard);
      }

      primaryCanvas.append(dtCard);
    }

    // Persistent Card A: Clean Whitelist .skillpack Export & Local Multi-Host Sync
    const packCard = mk('section', null, 'st-card st-wb-panel-card');
    packCard.setAttribute('data-testid', 'clean-skillpack-card');
    const pHead = mk('div', null, 'st-focus-card-head');
    pHead.append(
      mk('strong', '导出干净分享包 (.skillpack) 与同步至本机工具'),
      badge('自动剔除私有凭据与未验收草稿', 'emerald'),
    );
    packCard.append(pHead);

    const envDataForRel = opts.envState || state?.env || state?.envState || null;
    const envPreForRel = envDataForRel?.preEntryReadiness || null;
    const hasAvailableLocalCli = envPreForRel
      ? Boolean(envPreForRel.hasAvailableCli)
      : Boolean(Array.isArray(envDataForRel?.availableHosts) && envDataForRel.availableHosts.some(h => h && h.available));

    const llmDeclBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    llmDeclBox.setAttribute('data-testid', 'release-runtime-llm-selector');
    const llmDeclHead = mk('div', null, 'st-focus-card-head');
    llmDeclHead.append(
      mk('strong', '运行期是否依赖大模型（必填）'),
      badge(selectedRuntimeLlm === 'required' ? '需本机 CLI 承载' : '零模型依赖', selectedRuntimeLlm === 'required' ? 'amber' : 'emerald'),
    );
    llmDeclBox.append(llmDeclHead);
    const llmOptionsRow = mk('div', null, 'st-graph-controls');
    const radioName = `release-runtime-llm-${curRepoId}`;

    const noneLbl = mk('label', null, 'st-wb-check-label');
    const noneRadio = mk('input');
    noneRadio.type = 'radio';
    noneRadio.name = radioName;
    noneRadio.value = 'none';
    noneRadio.checked = selectedRuntimeLlm === 'none';
    noneRadio.disabled = !writable;
    noneRadio.setAttribute('data-testid', 'release-runtime-llm-none');
    noneRadio.addEventListener('change', () => {
      if (noneRadio.checked) {
        relState.runtimeLlm = 'none';
        remountReleaseIfActive();
      }
    });
    noneLbl.append(noneRadio, mk('span', '纯脚本确定性工具（零模型依赖）'));

    const reqLbl = mk('label', null, 'st-wb-check-label');
    const reqRadio = mk('input');
    reqRadio.type = 'radio';
    reqRadio.name = radioName;
    reqRadio.value = 'required';
    reqRadio.checked = selectedRuntimeLlm === 'required';
    reqRadio.disabled = !writable;
    reqRadio.setAttribute('data-testid', 'release-runtime-llm-required');
    reqRadio.addEventListener('change', () => {
      if (reqRadio.checked) {
        relState.runtimeLlm = 'required';
        remountReleaseIfActive();
      }
    });
    reqLbl.append(reqRadio, mk('span', '需模型推理工具（由本机受支持 CLI 承载）'));

    llmOptionsRow.append(noneLbl, reqLbl);
    llmDeclBox.append(llmOptionsRow);

    if (selectedRuntimeLlm === 'required' && !hasAvailableLocalCli) {
      const cliGuide = mk('div', null, 'st-notice-banner is-warn');
      cliGuide.setAttribute('data-testid', 'release-runtime-llm-cli-guidance');
      cliGuide.append(
        mk('span', '当前本机尚未检测到可用的受支持智能体 CLI；运行或分发需模型推理的工具时，请安装并登录 Claude Code（claude）、Codex（codex）、Kimi Code（kimi）或 DeepSeek Harness（dsh）之一。'),
      );
      llmDeclBox.append(cliGuide);
    }
    packCard.append(llmDeclBox);

    const pRow = mk('div', null, 'st-graph-controls st-clean-skillpack-row');
    const packIdField = mk('label', null, 'st-clean-inline-field');
    packIdField.style.flex = '1 1 260px';
    packIdField.style.minWidth = '240px';
    const packIdInp = mk('input', null, 'st-input');
    packIdInp.style.width = '100%';
    packIdInp.placeholder = '例如 studio-skillpack';
    packIdInp.value = relState.packId || '';
    packIdInp.addEventListener('input', () => { relState.packId = packIdInp.value; });
    packIdField.append(mk('span', '分享包名称', 'st-clean-field-lbl'), packIdInp);

    const verField = mk('label', null, 'st-clean-inline-field');
    const verInp = mk('input', null, 'st-input');
    verInp.style.maxWidth = '110px';
    verInp.placeholder = '1.0.0';
    verInp.value = relState.packVersion || '1.0.0';
    verInp.addEventListener('input', () => { relState.packVersion = verInp.value; });
    verField.append(mk('span', '版本号', 'st-clean-field-lbl'), verInp);

    const lockLabel = mk('label', null, 'st-wb-check-label');
    const lockChk = mk('input');
    lockChk.type = 'checkbox';
    lockChk.checked = Boolean(relState.lockRules);
    lockChk.addEventListener('change', () => { relState.lockRules = lockChk.checked; });
    lockLabel.append(lockChk, mk('span', '锁定规则（同事仅可运行）'));

    pRow.append(
      packIdField,
      verField,
      lockLabel,
      testBtn(relState.skillpackBusy ? '打包中…' : '导出干净 .skillpack', 'clean-skillpack-export-btn', 'st-btn', async () => {
        if (typeof apiPost !== 'function') return;
        relState.skillpackBusy = true;
        remountReleaseIfActive();
        try {
          const res = await apiPost('/api/studio/skillpack/export', {
            repo: curRepoId,
            packId: relState.packId || 'studio-skillpack',
            version: relState.packVersion || '1.0.0',
            runtimeLlm: selectedRuntimeLlm,
            lockedRules: relState.lockRules,
          });
          relState.skillpackResult = res;
          onToast?.(`已生成干净 .skillpack (${res?.bytes ?? 0} 字节 | SHA-256 ${String(res?.packDigestSha256 || '').slice(0, 12)})`, { tone: 'emerald' });
        } catch (err) {
          onToast?.(err?.message || '导出 .skillpack 失败', { tone: 'warn' });
        } finally {
          relState.skillpackBusy = false;
          remountReleaseIfActive();
        }
      }, relState.skillpackBusy || !writable),
      testBtn(relState.syncBusy ? '同步中…' : '同步至本机多宿主', 'clean-skillpack-sync-btn', 'st-btn', async () => {
        if (typeof apiPost !== 'function') return;
        relState.syncBusy = true;
        remountReleaseIfActive();
        try {
          const res = await apiPost('/api/studio/skillpack/sync-hosts', {
            repo: curRepoId,
            slug: relState.packId || undefined,
          });
          relState.syncResult = res;
          onToast?.('已同步当前技能包至本机可用智能体宿主目录', { tone: 'emerald' });
        } catch (err) {
          onToast?.(err?.message || '同步本机宿主失败', { tone: 'warn' });
        } finally {
          relState.syncBusy = false;
          remountReleaseIfActive();
        }
      }, relState.syncBusy || !writable),
    );
    packCard.append(pRow);

    if (relState.skillpackResult?.ok) {
      const r = relState.skillpackResult;
      const verNorm = String(r.version || '1.0.0').replace(/^v/i, '');
      const kbApprox = Math.max(1, Math.round((Number(r.bytes) || 0) / 1024));
      const resBox = mk('div', null, 'st-wb-subcard');
      resBox.dataset.packId = r.packId || '';
      if (r.packDigestSha256) resBox.dataset.packDigest = r.packDigestSha256;
      resBox.title = formatEntityHoverTooltip({
        title: r.packId || '干净分享包',
        id: r.packDigestSha256 ? `SHA-256: ${r.packDigestSha256}` : '',
        extra: `${r.bytes || 0} 字节`,
      });
      resBox.append(
        mk('div', `已导出干净分享包 v${verNorm}（约 ${kbApprox} KB）`, 'st-tabular st-muted-xs'),
      );
      if (r.packDigestSha256) {
        const digestFold = mk('details', null, 'st-inline-files-fold');
        digestFold.append(
          mk('summary', '查看校验摘要明细'),
          mk('div', `包标识：${r.packId || 'skillpack'} | SHA-256：${r.packDigestSha256}`, 'st-muted-xs st-tabular'),
        );
        resBox.append(digestFold);
      }
      if (r.zipBase64) {
        const dl = mk('a', '下载 .skillpack 归档', 'st-btn st-btn-xs');
        dl.href = `data:application/zip;base64,${r.zipBase64}`;
        dl.download = `${r.packId || 'skillpack'}-${r.version || '1.0.0'}.skillpack.zip`;
        resBox.append(dl);
      }
      packCard.append(resBox);
    }
    if (relState.syncResult) {
      packCard.append(mk('div', `多宿主同步回执：${relState.syncResult.summary || JSON.stringify(relState.syncResult.syncedHosts || '已完成')}`, 'st-muted-xs'));
    }
    primaryCanvas.append(packCard);

    // Persistent Card B: Controlled Release Gate & Promotion
    const l3Card = mk('section', null, 'st-card st-wb-panel-card');
    l3Card.setAttribute('data-testid', 'clean-l3-preflight-card');
    const l3Head = mk('div', null, 'st-focus-card-head');
    l3Head.append(
      mk('strong', '受控发布准出批准门禁'),
      badge(
        promoteBlockedByTest ? '准出检查：待实测' : '准出检查',
        promoteBlockedByTest ? 'amber' : (relState.preflight?.hasReleaseConfig ? 'emerald' : 'indigo'),
      ),
    );
    l3Card.append(l3Head);

    if (promoteBlockedByTest) {
      const gateWarn = mk('div', null, 'st-notice-banner is-warn');
      gateWarn.setAttribute('data-testid', 'release-dirty-test-blocker');
      gateWarn.append(
        mk('span', isReallyDirtyAfterPass
          ? '检测到代码在最近一次实测通过后发生变更（为防带病上线，请点击上方「④ 前往测试与盲测」重新实测通过后再批准发布）。'
          : (needsFirstRunNotice
            ? '尚未在本机工作台完成首次实测校验（为防带病上线，请点击上方「④ 前往测试与盲测」运行冒烟或全量测试通过后再批准发布）。'
            : '最近一次实测存在失败项，已禁止批准正式发布；请先点击上方「④ 前往测试与盲测」完成验证。')),
      );
      l3Card.append(gateWarn);
    }

    const l3Btns = mk('div', null, 'st-graph-controls');
    l3Btns.append(
      testBtn(
        promoteBlockedByTest ? '待实测通过后解锁发布批准' : '确认批准启用当前正式版本',
        'clean-l3-promote-btn',
        promoteBlockedByTest ? 'st-btn' : 'st-btn st-btn-emerald',
        () => { void handlePromoteLive(); },
        promoteBlockedByTest || !writable,
      ),
    );
    l3Card.append(l3Btns);
    primaryCanvas.append(l3Card);

    // Tier 3: 默认折叠的发布预检清单与本地模拟发版演练 (Dry-Run)
    const relFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    relFold.setAttribute('data-testid', 'release-diagnostics-fold');
    relFold.setAttribute('data-preserve-key', 'release-diagnostics-fold');
    relFold.append(mk('summary', '发布署名预检明细与本地模拟发版演练'));
    const relFoldBody = mk('div', null, 'st-wb-section-stack st-page-diagnostics-body');
    relFoldBody.append(mk('div', relState.preflight?.summary || '正在检查发布署名配置与隐私防泄漏门禁…', 'st-muted-xs'));
    relFoldBody.append(testBtn(
      relState.dryRunBusy ? '演练中…' : '本地模拟发版演练 (Dry-Run)',
      'clean-l3-dry-run-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function') return;
        relState.dryRunBusy = true;
        remountReleaseIfActive();
        try {
          const res = await apiPost('/api/studio/release/dry-run', { tier: relState.preflight?.tier || 'L1' });
          relState.dryRunResult = res;
          onToast?.('已完成本地模拟发版演练（零远端写入）', { tone: 'emerald' });
        } catch (err) {
          onToast?.(err?.message || '模拟发版演练受阻', { tone: 'warn' });
        } finally {
          relState.dryRunBusy = false;
          remountReleaseIfActive();
        }
      },
      relState.dryRunBusy,
    ));
    if (relState.dryRunResult) {
      relFoldBody.append(mk('pre', JSON.stringify(relState.dryRunResult, null, 2), 'st-code-block'));
    }
    relFold.append(relFoldBody);
    wrap.append(relFold);
  }, { doc });
  opts.onAfterModuleRender?.();
}
