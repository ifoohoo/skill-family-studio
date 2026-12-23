// @requirement REQ-STUDIO-015
// @feature STU018
// @scenario S-023
// 流式 Markdown 状态机分块与按需扩展包识别。

import { t } from '../../i18n.mjs';
/**
 * 流式 Markdown 状态机分块器：
 * 追踪代码围栏（``` / ~~~）开闭与缩进长度、$$ 公式块、GFM 表格连续行、引用块与列表连续行。
 * 当 isFinal === false 时，0..N-2 块标记为 closed: true（已冻结），第 N-1 块保持 tailBlock（closed: false，除非围栏自身已闭合且后随空行）。
 * @param {string} fullText
 * @param {boolean} [isFinal=false]
 * @returns {{ closedBlocks: Array, tailBlock: object|null, blocks: Array }}
 */
export function segmentStreamingMarkdown(fullText, isFinal = false) {
  const normalized = String(fullText ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { closedBlocks: [], tailBlock: null, blocks: [] };
  }

  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. 代码围栏 ``` / ~~~
    const fenceOpen = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceOpen) {
      const marker = fenceOpen[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const lang = fenceOpen[2].trim().split(/\s+/)[0] || '';
      const bodyLines = [];
      let closed = false;
      const start = i;
      i += 1;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          closed = true;
          i += 1;
          break;
        }
        bodyLines.push(lines[i]);
        i += 1;
      }
      const raw = lines.slice(start, i).join('\n');
      blocks.push({
        index: blocks.length,
        kind: 'fenced_code',
        lang,
        body: bodyLines.join('\n'),
        raw,
        closed: isFinal ? true : closed,
      });
      continue;
    }

    // 2. $$ 数学公式块
    if (/^\s*\$\$/.test(line)) {
      const start = i;
      let closed = /^\s*\$\$.+\$\$\s*$/.test(line);
      if (!closed) {
        i += 1;
        while (i < lines.length) {
          if (/\$\$\s*$/.test(lines[i])) {
            closed = true;
            i += 1;
            break;
          }
          i += 1;
        }
      } else {
        i += 1;
      }
      blocks.push({
        index: blocks.length,
        kind: 'math',
        lang: 'math',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal ? true : closed,
      });
      continue;
    }

    // 3. 分割线
    if (/^\s{0,3}([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push({
        index: blocks.length,
        kind: 'hr',
        raw: line,
        closed: true,
      });
      i += 1;
      continue;
    }

    // 4. ATX 标题
    if (/^\s{0,3}#{1,6}\s+/.test(line)) {
      blocks.push({
        index: blocks.length,
        kind: 'heading',
        raw: line,
        closed: isFinal || i < lines.length - 1,
      });
      i += 1;
      continue;
    }

    // 5. GFM 表格（表头 + |---| 分隔行 + 数据行）
    if (
      line.includes('|')
      && i + 1 < lines.length
      && /^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const start = i;
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        i += 1;
      }
      blocks.push({
        index: blocks.length,
        kind: 'table',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal || i < lines.length,
      });
      continue;
    }

    // 6. 引用块
    if (/^\s*>\s?/.test(line)) {
      const start = i;
      while (i < lines.length && lines[i].trim() && (/^\s*>\s?/.test(lines[i]) || lines[i].trim().length > 0)) {
        if (!/^\s*>\s?/.test(lines[i]) && /^\s{0,3}(?:#{1,6}\s|```|~~~|[-*+]\s|\d+[.)]\s)/.test(lines[i])) break;
        i += 1;
      }
      blocks.push({
        index: blocks.length,
        kind: 'blockquote',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal || i < lines.length,
      });
      continue;
    }

    // 7. 列表块
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length && lines[i].trim()) {
        if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]) || /^\s{2,}\S/.test(lines[i])) {
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({
        index: blocks.length,
        kind: 'list',
        raw: lines.slice(start, i).join('\n'),
        closed: isFinal || i < lines.length,
      });
      continue;
    }

    // 8. 普通段落
    const start = i;
    while (i < lines.length && lines[i].trim()) {
      if (i > start && /^\s{0,3}(?:#{1,6}\s|```|~~~|\$\$|>\s?|[-*+]\s|\d+[.)]\s)/.test(lines[i])) break;
      i += 1;
    }
    blocks.push({
      index: blocks.length,
      kind: 'paragraph',
      raw: lines.slice(start, i).join('\n'),
      closed: isFinal || i < lines.length,
    });
  }

  if (blocks.length === 0) {
    return { closedBlocks: [], tailBlock: null, blocks: [] };
  }

  if (isFinal) {
    for (const blk of blocks) blk.closed = true;
    return { closedBlocks: blocks, tailBlock: null, blocks };
  }

  const last = blocks[blocks.length - 1];
  // 只有当末尾块自身明确未闭合、或文档未以空行结束时，作为活跃 tailBlock；其前全部块保持冻结
  const endsWithBlankLine = /\n\s*\n\s*$/.test(normalized);
  if (last.kind === 'fenced_code' && !last.closed) {
    for (let k = 0; k < blocks.length - 1; k += 1) blocks[k].closed = true;
    return { closedBlocks: blocks.slice(0, -1), tailBlock: last, blocks };
  }
  if (!endsWithBlankLine && !last.closed) {
    for (let k = 0; k < blocks.length - 1; k += 1) blocks[k].closed = true;
    return { closedBlocks: blocks.slice(0, -1), tailBlock: last, blocks };
  }
  if (!endsWithBlankLine) {
    last.closed = false;
    for (let k = 0; k < blocks.length - 1; k += 1) blocks[k].closed = true;
    return { closedBlocks: blocks.slice(0, -1), tailBlock: last, blocks };
  }
  for (const blk of blocks) blk.closed = true;
  return { closedBlocks: blocks, tailBlock: null, blocks };
}

/**
 * 识别已闭合 Markdown 块所需的按需扩展包（ui-pack）。
 * @param {object} block
 * @returns {{ packId: string, title: string, desc: string, license: string, sizeHint: string } | null}
 */
export function detectBlockPackRequirement(block) {
  if (!block) return null;
  const lang = String(block.lang || '').toLowerCase();
  const raw = String(block.raw || '');
  if (block.kind === 'math' || lang === 'math' || lang === 'diagram' || lang === 'cytoscape' || lang === 'flowchart' || lang === 'graph') {
    return {
      packId: 'studio-pack-diagram-and-math',
      title: t('requirements.graph'),
      desc: t('requirements.katex_gpl_epl'),
      license: 'MIT',
      sizeHint: '280 KB',
    };
  }
  if (block.kind === 'fenced_code') {
    const lineCount = String(block.body || '').split('\n').length;
    if (lang === 'diff' || lineCount >= 3 || raw.includes('@@ ') || raw.includes('diff --git')) {
      return {
        packId: 'studio-pack-code-and-diff',
        title: t('requirements.code_diff'),
        desc: t('requirements.shiki_diff_view'),
        license: 'MIT / BSD-3',
        sizeHint: '420 KB',
      };
    }
  }
  if (block.kind === 'table') {
    const rows = raw.split('\n').filter(l => l.trim());
    const firstCols = rows[0] ? rows[0].split('|').filter(Boolean).length : 0;
    if (firstCols >= 6 || rows.length >= 12) {
      return {
        packId: 'studio-pack-data-workbench',
        title: t('requirements.sheet'),
        desc: t('requirements.column_cell_sheet'),
        license: 'MIT',
        sizeHint: '360 KB',
      };
    }
  }
  return null;
}
