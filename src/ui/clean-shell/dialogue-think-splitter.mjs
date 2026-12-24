// @requirement REQ-STUDIO-034
// @design design-studio-ui-architecture
// 代码块感知的确定性 <think> 标签分流器（严禁猜测删除无标签普通英文）。

/**
 * 将围栏代码块与行内代码之外的 <think>...</think>、未闭合 <think>... 及消息首段 </think> 之前内容
 * 分流入 thoughtText，其余文本保持原样进入 visibleText。
 */
export function splitThinkContent(rawText, { streaming = false } = {}) {
  const raw = String(rawText ?? '');
  const visible = [];
  const thought = [];
  let mode = 'visible';
  let fence = null;
  let inlineTicks = 0;
  let sawThinkOpen = false;
  let sawLeadingClose = false;
  let i = 0;

  const pushText = (chunk) => {
    if (!chunk) return;
    if (mode === 'think') thought.push(chunk);
    else visible.push(chunk);
  };

  while (i < raw.length) {
    const atLineStart = i === 0 || raw[i - 1] === '\n';
    if (atLineStart) {
      const lineMatch = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)(\r?\n|$)/.exec(raw.slice(i));
      if (lineMatch) {
        const markerChar = lineMatch[1][0];
        const markerLen = lineMatch[1].length;
        const info = lineMatch[2].trim();
        if (!fence) {
          fence = { char: markerChar, len: markerLen };
          pushText(lineMatch[0]);
          i += lineMatch[0].length;
          continue;
        }
        if (markerChar === fence.char && markerLen >= fence.len && info === '') {
          fence = null;
          pushText(lineMatch[0]);
          i += lineMatch[0].length;
          continue;
        }
      }
    }
    if (fence) {
      pushText(raw[i]);
      i += 1;
      continue;
    }
    if (inlineTicks > 0) {
      if (raw[i] === '`') {
        let run = 0;
        while (i + run < raw.length && raw[i + run] === '`') run += 1;
        const chunk = raw.slice(i, i + run);
        pushText(chunk);
        i += run;
        if (run === inlineTicks) inlineTicks = 0;
        continue;
      }
      pushText(raw[i]);
      i += 1;
      continue;
    }
    if (raw[i] === '`') {
      let run = 0;
      while (i + run < raw.length && raw[i + run] === '`') run += 1;
      const chunk = raw.slice(i, i + run);
      pushText(chunk);
      i += run;
      inlineTicks = run;
      continue;
    }
    const lower = raw.slice(i, i + 8).toLowerCase();
    if (lower.startsWith('<think>')) {
      sawThinkOpen = true;
      mode = 'think';
      i += 7;
      continue;
    }
    if (lower.startsWith('</think>')) {
      if (mode === 'think') {
        mode = 'visible';
      } else if (!sawThinkOpen && !sawLeadingClose) {
        sawLeadingClose = true;
        if (visible.length > 0) {
          for (const part of visible) thought.push(part);
          visible.length = 0;
        }
      }
      i += 8;
      continue;
    }
    pushText(raw[i]);
    i += 1;
  }

  return {
    visibleText: visible.join(''),
    thoughtText: thought.join(''),
    hasThinkTags: sawThinkOpen || sawLeadingClose,
    streaming: Boolean(streaming),
  };
}

export function mergeThoughtDisplay({ existingThought = '', inlineThought = '', placeholder = false } = {}) {
  const existing = String(existingThought || '');
  const inline = String(inlineThought || '');
  if (!inline) return existing;
  if (!existing || placeholder) return inline;
  if (existing.includes(inline)) return existing;
  if (inline.includes(existing)) return inline;
  return `${existing}\n${inline}`;
}
