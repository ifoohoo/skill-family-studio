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
// 对话空态核心业务方案主题摘要卡片

import { humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';

const PRIORITY_TYPES = Object.freeze({ requirement: 0, user_story: 1, feature: 2, design: 3, spec: 4 });
const SKIP_TYPES = new Set(['implementation', 'test', 'code', 'test_spec', 'contract', 'machine_contract', 'script']);
const TYPE_LABEL_MAP = Object.freeze({
  requirement: '需求',
  user_story: '用户故事',
  feature: '功能特性',
  design: '方案设计',
  spec: '规格说明',
  scenario: '业务场景',
  prd: '产品需求',
});

const CODE_PREFIX_RE = /^(?:REQ|FEAT|STU|SPEC|DES|US|S|TC|ADR)[-_A-Z0-9]+[\s:：\-_]+/i;
const PURE_CODE_RE = /^[A-Z]{1,8}[-_]?[A-Z0-9._-]{1,24}$/i;
const CJK_RE = /[\u4e00-\u9fff]/;

function cleanText(raw, maxLen = 48) {
  const s = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function safeHumanizeTitle(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return '';
  try {
    const res = humanizeDocumentBaseTitle(txt);
    if (typeof res === 'string' && res.trim()) return res.trim();
  } catch {}
  return txt;
}

function resolveBusinessTitle(item, typeLabel) {
  const candidates = [item.humanTitle, item.title, item.name, item.path, item.code, item.uid, item.target];
  let fallback = '';
  for (const raw of candidates) {
    const text = String(raw || '').trim();
    if (!text) continue;
    const base = text.includes('/') ? text.split('/').pop().replace(/\.[^.]+$/, '') : text;
    const humanized = safeHumanizeTitle(base);
    const stripped = humanized.replace(CODE_PREFIX_RE, '').trim();
    const chosen = stripped && !PURE_CODE_RE.test(stripped) ? stripped : humanized;
    if (CJK_RE.test(chosen)) return cleanText(chosen, 36);
    if (!fallback && chosen && !PURE_CODE_RE.test(chosen)) fallback = chosen;
  }
  if (fallback) return cleanText(fallback, 36);
  return cleanText(item.summary || item.quote || item.description, 26) || `${typeLabel}方案`;
}

function collectRepoBusinessThemes(snap) {
  const sources = [
    ...(Array.isArray(snap?.reviewItems) ? snap.reviewItems : []),
    ...(Array.isArray(snap?.nodes) ? snap.nodes : []),
  ];
  const deduped = [];
  const seenKeys = new Set();
  for (const raw of sources) {
    if (!raw || typeof raw !== 'object' || raw.isMachineContract || raw.isTestSpec) continue;
    const type = String(raw.type || raw.artifactType || '').trim().toLowerCase();
    if (type && SKIP_TYPES.has(type)) continue;
    const typeLabel = TYPE_LABEL_MAP[type] || cleanText(raw.typeLabel, 12) || '业务方案';
    const title = resolveBusinessTitle(raw, typeLabel);
    const key = title.toLowerCase();
    const uidKey = String(raw.uid || raw.target || raw.path || '').trim().toLowerCase();
    if (!title || seenKeys.has(key) || (uidKey && seenKeys.has(`u:${uidKey}`))) continue;
    seenKeys.add(key);
    if (uidKey) seenKeys.add(`u:${uidKey}`);
    deduped.push({
      id: String(raw.id || raw.code || raw.uid || raw.target || title),
      uid: String(raw.uid || raw.target || ''),
      type: type || 'design',
      typeLabel,
      title,
      summary: cleanText(raw.summary || raw.quote || raw.rawQuote || raw.description, 46),
      path: String(raw.path || raw.sourcePath || ''),
      _priority: Object.prototype.hasOwnProperty.call(PRIORITY_TYPES, type) ? PRIORITY_TYPES[type] : 5,
      _hasCjk: CJK_RE.test(title) ? 0 : 1,
    });
  }
  deduped.sort((a, b) => (a._priority - b._priority) || (a._hasCjk - b._hasCjk));
  return deduped.slice(0, 5).map(({ _priority, _hasCjk, ...item }) => item);
}

export function renderRepoBusinessThemeSummary(doc, { snap, curRepoName, writable = true, onPickTheme = null } = {}) {
  const items = collectRepoBusinessThemes(snap);
  if (items.length === 0) return null;
  const { mk, badge } = createDom(doc);
  const section = mk('section', null, 'st-wb-subcard st-theme-summary-card');
  section.setAttribute('data-testid', 'dialogue-repo-theme-summary');
  if (section.style) Object.assign(section.style, { maxWidth: '100%', minWidth: '0', boxSizing: 'border-box' });
  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '当前项目核心业务方案主题'),
    badge(curRepoName ? `${curRepoName} ${items.length} 项` : `${items.length} 项主题`, 'indigo'),
  );
  section.append(head, mk('p', '点击任意主题可直接围绕它用大白话提出调整建议', 'st-muted-xs'));
  const list = mk('div', null, 'st-theme-summary-list');
  if (list.style) Object.assign(list.style, { display: 'flex', flexWrap: 'wrap', gap: '6px', maxWidth: '100%', minWidth: '0' });
  items.forEach((item, idx) => {
    const chip = mk('button', null, 'st-btn st-btn-xs st-theme-summary-chip');
    chip.type = 'button';
    chip.setAttribute('data-testid', `dialogue-theme-chip-${idx}`);
    chip.disabled = !writable;
    if (chip.style) Object.assign(chip.style, { maxWidth: '100%', whiteSpace: 'normal', textAlign: 'left', height: 'auto', overflowWrap: 'anywhere', flexWrap: 'wrap', alignItems: 'center' });
    if (!writable) chip.title = '当前为只读模式，暂不可发起对话调整';
    else if (item.summary) chip.title = item.summary;
    chip.append(badge(item.typeLabel, 'zinc'), mk('span', item.title, 'st-theme-summary-title'));
    chip.addEventListener?.('click', () => {
      if (!writable) return;
      onPickTheme?.(item);
    });
    list.append(chip);
  });
  section.append(list);
  return section;
}
