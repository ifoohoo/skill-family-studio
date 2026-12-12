// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 制品图谱节点孤立判定与 SVG 双行截断排版纯辅助函数

const GRAPH_NO_START_PUNCT = new Set(['、', '，', '。', '：', '；', '！', '？', '）', '】', '」', '』', '》', ']', ')', ',', '.', ':', ';']);
const GRAPH_NO_END_PUNCT = new Set(['（', '【', '「', '『', '《', '(', '[']);
const ISOLATION_TRACKED_TYPES = new Set(['requirement', 'user_story', 'feature', 'scenario', 'decision']);

function isGraphAsciiTokenChar(ch) {
  return Boolean(ch && /[A-Za-z0-9._]/.test(ch));
}

export function isGraphNodeIsolated(node, upDeg = null, downDeg = null) {
  if (!node) return false;
  if (node.isIsolated) return true;
  if (!ISOLATION_TRACKED_TYPES.has(node.type)) return false;
  const inCount = upDeg !== null ? upDeg : Number(node.inDegree || 0);
  const outCount = downDeg !== null ? downDeg : Number(node.outDegree || 0);
  return inCount === 0 && outCount === 0;
}

export function splitGraphNodeTwoLines(text, maxLine1, maxLine2) {
  const src = String(text || '').trim();
  if (src.length <= maxLine1) {
    return { singleLine: true, line1: src, line2: '', isTrunc: false };
  }
  let cut = maxLine1;
  if (isGraphAsciiTokenChar(src[cut - 1]) && isGraphAsciiTokenChar(src[cut])) {
    const minBack = Math.max(1, cut - 5);
    for (let k = cut - 1; k >= minBack; k -= 1) {
      const prevCh = src[k - 1];
      if (/\s/.test(prevCh) || prevCh === '-' || prevCh === '/' || !isGraphAsciiTokenChar(prevCh)) {
        cut = k;
        break;
      }
    }
  }
  if (cut < src.length && GRAPH_NO_START_PUNCT.has(src[cut])) {
    if (cut + 1 < src.length && !GRAPH_NO_START_PUNCT.has(src[cut + 1])) {
      cut += 1;
    } else if (cut > 1) {
      cut -= 1;
    }
  }
  if (cut > 1 && GRAPH_NO_END_PUNCT.has(src[cut - 1])) {
    cut -= 1;
  }
  const l1 = src.slice(0, cut).replace(/\s+$/, '');
  const rest = src.slice(cut).replace(/^\s+/, '');
  if (!rest) {
    return { singleLine: true, line1: l1, line2: '', isTrunc: false };
  }
  const isTrunc = rest.length > maxLine2;
  const l2 = isTrunc ? `${rest.slice(0, Math.max(1, maxLine2 - 1)).replace(/\s+$/, '')}…` : rest;
  return { singleLine: false, line1: l1, line2: l2, isTrunc };
}
