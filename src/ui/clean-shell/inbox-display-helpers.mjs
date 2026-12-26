// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// 阶段①与阶段②只读收件箱共享纯展示辅助（W3.2 / W3.5：词/标点边界截断、状态合并与 G17 元信息位编号）

import { t } from '../../i18n.mjs';

const BOUNDARY_CHAR_RE = /[\s，。；、！？：,.;!?:）】」』》)\]—–\-/]/;

export function truncateInboxTitle(rawTitle, maxChars = 72) {
  const fullText = String(rawTitle ?? '').replace(/\s+/g, ' ').trim();
  if (!fullText) return { text: '', fullText: '', truncated: false };
  const chars = [...fullText];
  if (chars.length <= maxChars) {
    return { text: fullText, fullText, truncated: false };
  }
  const minKeep = Math.max(12, Math.floor(maxChars * 0.6));
  let cutIdx = maxChars;
  // 优先在词边界或中英文标点边界处截断，避免腰斩英文单词
  for (let i = maxChars; i >= minKeep; i -= 1) {
    const ch = chars[i - 1] || '';
    const nextCh = chars[i] || '';
    if (BOUNDARY_CHAR_RE.test(ch)) {
      cutIdx = i;
      break;
    }
    if (/\s/.test(nextCh)) {
      cutIdx = i;
      break;
    }
  }
  const trimmed = chars.slice(0, cutIdx).join('').replace(/[\s，、：,;:\-/—–]+$/, '').trim()
    || chars.slice(0, maxChars).join('').trim();
  return {
    text: `${trimmed}…`,
    fullText,
    truncated: true,
  };
}

export function isPendingInboxStatus(status) {
  const norm = String(status || 'captured').trim().toLowerCase();
  return norm === 'captured' || norm === 'open';
}

export function formatInboxStatusMeta(status) {
  const norm = String(status || 'captured').trim().toLowerCase();
  if (norm === 'captured' || norm === 'open') {
    return { label: t('requirements.inbox_status_captured'), tone: 'amber', pending: true };
  }
  if (norm === 'promoted') {
    return { label: t('requirements.inbox_status_promoted'), tone: 'zinc', pending: false };
  }
  if (norm === 'dismissed' || norm === 'archived' || norm === 'dropped' || norm === 'closed') {
    return { label: t('requirements.inbox_status_closed'), tone: 'zinc', pending: false };
  }
  return { label: t('requirements.inbox_status_other', { status: norm || 'captured' }), tone: 'zinc', pending: false };
}

export function getInboxDisplayId(item) {
  return String(item?.displayId || item?.id || '').trim();
}
