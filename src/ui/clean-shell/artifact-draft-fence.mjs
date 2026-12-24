// @requirement REQ-STUDIO-034
// @design design-studio-ui-architecture
// 零 DOM 纯函数：JSON 字符串字面量感知的 studio-artifact-draft 围栏扫描器。

const DEFAULT_FENCE_NAMES = Object.freeze(['studio-artifact-draft']);

function normalizeFenceNames(fenceNames) {
  const list = Array.isArray(fenceNames) && fenceNames.length > 0 ? fenceNames : DEFAULT_FENCE_NAMES;
  return list.map(name => String(name || '').trim()).filter(Boolean);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildOpenFenceRegex(fenceNames) {
  const joined = normalizeFenceNames(fenceNames).map(escapeRegExp).join('|');
  return new RegExp('```(?:' + joined + ')[ \\t]*\\r?\\n', 'gi');
}

/**
 * 扫描指定围栏代码块，返回内容与原始区间。
 * 仅在 JSON 字符串字面量之外识别闭合三反引号，字符串内嵌三重反引号不会提前截断。
 */
export function extractFencedBlocks(text, { fenceNames = DEFAULT_FENCE_NAMES } = {}) {
  const raw = String(text ?? '');
  if (!raw) return [];
  const names = normalizeFenceNames(fenceNames);
  const openRe = buildOpenFenceRegex(names);
  const blocks = [];
  let match;
  while ((match = openRe.exec(raw)) !== null) {
    const start = match.index;
    const contentStart = start + match[0].length;
    let cursor = contentStart;
    let inString = false;
    let escaped = false;
    let closeIndex = -1;
    while (cursor < raw.length) {
      const ch = raw[cursor];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        cursor += 1;
        continue;
      }
      if (ch === '"') {
        inString = true;
        cursor += 1;
        continue;
      }
      if (ch === '`' && raw.startsWith('```', cursor)) {
        closeIndex = cursor;
        break;
      }
      cursor += 1;
    }
    if (closeIndex < 0) break;
    const content = raw.slice(contentStart, closeIndex);
    let end = closeIndex + 3;
    while (end < raw.length && (raw[end] === ' ' || raw[end] === '\t')) end += 1;
    if (raw[end] === '\r') end += 1;
    if (raw[end] === '\n') end += 1;
    const labelMatch = /^```([^\s]+)/.exec(match[0]);
    const nameRaw = labelMatch ? labelMatch[1] : names[0];
    const name = names.find(item => item.toLowerCase() === nameRaw.toLowerCase()) || nameRaw;
    blocks.push({ name, content, start, end, contentStart, contentEnd: closeIndex });
    openRe.lastIndex = end;
  }
  return blocks;
}

export function extractArtifactDraftBlocks(text) {
  return extractFencedBlocks(text, { fenceNames: DEFAULT_FENCE_NAMES });
}

export function extractArtifactDraftFences(text) {
  return extractArtifactDraftBlocks(text).map(block => block.content);
}

export function stripArtifactDraftFences(text, {
  fenceNames = DEFAULT_FENCE_NAMES,
  collapseNewlines = false,
  trim = false,
} = {}) {
  const raw = String(text ?? '');
  if (!raw) return raw;
  const blocks = extractFencedBlocks(raw, { fenceNames });
  if (blocks.length === 0) return raw;
  let out = raw;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    out = out.slice(0, block.start) + out.slice(block.end);
  }
  if (collapseNewlines) out = out.replace(/\n{3,}/g, '\n\n');
  return trim ? out.trim() : out;
}
