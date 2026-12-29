// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 零外部依赖 Markdown 表格行单元格切分纯函数（单遍字符状态机）：
// 支持 \| 转义竖线、\\| 偶数反斜杠切分、单/多反引号行内代码段与未闭合孤立反引号安全回退。

function countPrecedingBackslashes(str, idx) {
  let count = 0;
  let k = idx - 1;
  while (k >= 0 && str[k] === '\\') {
    count += 1;
    k -= 1;
  }
  return count;
}

function hasClosingBacktickRun(str, startIdx, runLen) {
  for (let i = startIdx; i < str.length; i += 1) {
    if (str[i] !== '`') continue;
    let len = 0;
    while (i + len < str.length && str[i + len] === '`') len += 1;
    if (len === runLen) return true;
    i += len - 1;
  }
  return false;
}

function stripOuterPipeBorders(trimmed) {
  let start = 0;
  let end = trimmed.length;
  if (start < end && trimmed[start] === '|') start += 1;
  if (end > start && trimmed[end - 1] === '|') {
    const bsCount = countPrecedingBackslashes(trimmed, end - 1);
    if (bsCount % 2 === 0) end -= 1;
  }
  return trimmed.slice(start, end);
}

/**
 * 将单行 Markdown 表格行按未转义、不在闭合行内代码段内的竖线切分为单元格数组。
 * - 代码段外 `\|`（奇数个反斜杠）归入单元格并还原为字面 `|`
 * - 代码段外 `\\|`（偶数个反斜杠）保留原文本反斜杠并正常切分列
 * - 闭合反引号代码段内任意 `|` 与 `\\|` 均保留不切分，`\|` 按可读性还原为 `|`
 * - 未闭合的孤立反引号按普通文本处理，不锁死后续列切分
 */
export function splitMarkdownTableCells(row) {
  const trimmed = String(row ?? '').trim();
  if (!trimmed) return [];
  const inner = stripOuterPipeBorders(trimmed);
  const cells = [];
  let buf = '';
  let backtickRun = 0;
  let i = 0;

  while (i < inner.length) {
    const ch = inner[i];

    if (ch === '`') {
      let runLen = 0;
      while (i + runLen < inner.length && inner[i + runLen] === '`') runLen += 1;
      const runStr = inner.slice(i, i + runLen);
      if (backtickRun === 0) {
        if (hasClosingBacktickRun(inner, i + runLen, runLen)) {
          backtickRun = runLen;
        }
        buf += runStr;
        i += runLen;
        continue;
      }
      if (runLen === backtickRun) {
        backtickRun = 0;
      }
      buf += runStr;
      i += runLen;
      continue;
    }

    if (ch === '|') {
      const bsCount = countPrecedingBackslashes(inner, i);
      if (backtickRun > 0) {
        if (bsCount % 2 === 1) {
          buf = `${buf.slice(0, -1)}|`;
        } else {
          buf += '|';
        }
        i += 1;
        continue;
      }
      if (bsCount % 2 === 1) {
        buf = `${buf.slice(0, -1)}|`;
        i += 1;
        continue;
      }
      cells.push(buf.trim());
      buf = '';
      i += 1;
      continue;
    }

    buf += ch;
    i += 1;
  }

  cells.push(buf.trim());
  return cells;
}
