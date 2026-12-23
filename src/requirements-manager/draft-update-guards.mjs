// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-SAFE-ARTIFACT-UPDATE-20261222
// 制品更新补丁的无损追加、防损毁替换与状态降级防护纯函数守卫（仅被 draft-patch-engine.mjs 单向引用）

import { makeHttpError } from './shared.mjs';

export const UPDATE_PATCH_MODES = Object.freeze([
  'append_section',
  'merge_fields',
  'replace_body',
]);

const MATURE_STATUSES = new Set(['active', 'accepted', 'verified', 'implemented', 'released']);
const DRAFT_STATUSES = new Set(['planned', 'draft', 'proposed']);

const MARKER_RE = /<!--\s*marker:\s*([^\s>]+)\s*-->/g;
const VERIFICATION_MARKER_RE = /<!--\s*marker:\s*verification\s*-->/;

const BODY_PLACEHOLDER_PATTERNS = Object.freeze([
  /其余(?:章节|内容|部分|段落|文字|正文)(?:保持)?不变/,
  /其[他余](?:章节|内容|部分)(?:保持)?不变/,
  /[（(]\s*略\s*[）)]/,
  /\.{2,}\s*略\s*\.{2,}/,
  /…+\s*略\s*…+/,
  /省略(?:其余|以下|部分|若干)/,
]);

export function extractMarkerNames(markdown) {
  const names = new Set();
  for (const m of String(markdown ?? '').matchAll(MARKER_RE)) {
    names.add(m[1]);
  }
  return names;
}

function extractH1Lines(markdown) {
  const lines = new Set();
  for (const rawLine of String(markdown ?? '').split('\n')) {
    const line = rawLine.trim();
    if (/^#\s+\S/.test(line)) lines.add(line);
  }
  return lines;
}

export function detectDefaultAppendAmbiguity(origBody, nextBody) {
  const orig = String(origBody ?? '');
  const next = String(nextBody ?? '');
  if (!orig.trim() || !next.trim()) return { ambiguous: false, reason: '' };

  const origH1 = extractH1Lines(orig);
  for (const line of extractH1Lines(next)) {
    if (origH1.has(line)) return { ambiguous: true, reason: 'duplicate_h1' };
  }

  const origMarkers = extractMarkerNames(orig);
  for (const name of extractMarkerNames(next)) {
    if (origMarkers.has(name)) return { ambiguous: true, reason: 'duplicate_marker' };
  }
  return { ambiguous: false, reason: '' };
}

export function resolveUpdatePatchMode({
  rawPatchMode,
  hasBody,
  origBody,
  cleanNextBody,
} = {}) {
  const raw = String(rawPatchMode ?? '').trim();
  const lower = raw.toLowerCase();
  if (raw && !UPDATE_PATCH_MODES.includes(lower)) {
    throw makeHttpError(
      400,
      `不支持的 patchMode "${raw}"，仅允许 append_section、merge_fields 或 replace_body。`,
      'INVALID_PATCH_MODE',
    );
  }
  const mode = raw ? lower : (hasBody ? 'append_section' : 'merge_fields');
  if (!raw && mode === 'append_section') {
    const ambiguity = detectDefaultAppendAmbiguity(origBody, cleanNextBody);
    if (ambiguity.ambiguous) {
      throw makeHttpError(
        422,
        '缺省增量追加检测到重复全文标题或既有标记，请先通读全文并显式指定 patchMode，或仅提交待追加的新章节。',
        'AMBIGUOUS_UPDATE_PATCH_MODE',
      );
    }
  }
  return mode;
}

export function applyAppendSection(origBody, cleanNextBody) {
  const orig = String(origBody ?? '');
  const next = String(cleanNextBody ?? '').replace(/\r\n/g, '\n').trim();
  if (!next) return orig;
  if (!orig.trim()) return next;
  if (orig.includes(next)) return orig;

  let block = next;
  if (!/^#{2,6}\s+/.test(block)) {
    block = `## 增量修订补充\n\n${block}`;
  }
  const nextHasMarker = /<!--\s*marker:/.test(block);
  if (VERIFICATION_MARKER_RE.test(orig) && !nextHasMarker) {
    const markerIdx = orig.search(VERIFICATION_MARKER_RE);
    const before = orig.slice(0, markerIdx).replace(/\n+$/, '');
    const after = orig.slice(markerIdx);
    return `${before}\n\n${block}\n\n${after}`;
  }
  return `${orig.replace(/\n+$/, '')}\n\n${block}\n`;
}

export function assertReplaceBodySafe({
  origBody,
  nextBody,
  allowDestructiveReplace = false,
} = {}) {
  if (allowDestructiveReplace === true) return;
  const orig = String(origBody ?? '');
  const next = String(nextBody ?? '');

  if (BODY_PLACEHOLDER_PATTERNS.some(re => re.test(next))) {
    throw makeHttpError(
      422,
      '替换正文包含截断占位语，已拒绝覆盖既有正文。',
      'BODY_PLACEHOLDER_DETECTED',
    );
  }

  const origMarkers = extractMarkerNames(orig);
  const nextMarkers = extractMarkerNames(next);
  for (const name of origMarkers) {
    if (!nextMarkers.has(name)) {
      throw makeHttpError(
        422,
        `替换正文丢失既有结构标记 marker: ${name}，已拒绝覆盖。`,
        'ARTIFACT_MARKERS_LOST',
      );
    }
  }

  const origCompactLen = orig.replace(/\s+/g, '').length;
  const origNonEmptyLines = orig.split('\n').filter(line => line.trim().length > 0).length;
  if (origCompactLen >= 300 || origNonEmptyLines >= 10) {
    const nextCompactLen = next.replace(/\s+/g, '').length;
    const nextNonEmptyLines = next.split('\n').filter(line => line.trim().length > 0).length;
    if (
      nextCompactLen < origCompactLen * 0.5
      || nextNonEmptyLines < Math.ceil(origNonEmptyLines * 0.5)
    ) {
      throw makeHttpError(
        422,
        '替换正文断崖缩水超过一半，已拒绝覆盖既有正文。',
        'ARTIFACT_BODY_SHRINKAGE_BLOCKED',
      );
    }
  }
}

export function assertStatusNotDowngraded({
  origStatus,
  nextStatus,
  allowStatusDowngrade = false,
} = {}) {
  const orig = String(origStatus ?? '').trim().toLowerCase();
  const next = String(nextStatus ?? '').trim().toLowerCase();
  if (!orig || !next) return;
  if (!MATURE_STATUSES.has(orig) || !DRAFT_STATUSES.has(next)) return;
  if (allowStatusDowngrade === true) return;
  throw makeHttpError(
    422,
    `制品当前状态为 "${orig}"，禁止在未显式确认的情况下降级为 "${next}"。`,
    'STATUS_DOWNGRADE_BLOCKED',
  );
}

export function resolveUpdateTitle({ item, origTitle, maskTitle = val => String(val ?? '') } = {}) {
  const requested = String(item?.title ?? '').trim();
  if (item?.renameTitle === true && requested) {
    return {
      title: maskTitle(requested.slice(0, 300)).trim(),
      renamed: true,
    };
  }
  return { title: origTitle, renamed: false };
}
