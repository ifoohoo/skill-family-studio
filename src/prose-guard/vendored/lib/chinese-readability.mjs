// @requirement REQ-STUDIO-047
// @design design-execution-driver-and-lifecycle-v2
// @spec SPEC-STUDIO-20261228-1
// 共享中文可读性、Frontmatter 解析与去噪纯函数库（同时服务 check-templates.mjs 与 check-artifact-prose.mjs）

export const HARDENED_ABSOLUTE_PATH_RE =
  /(?:(?:^|[\s`'"()[\]<>:，。；：！？、“”‘’「」（）\u4e00-\u9fff]|file:\/\/\/?)\/(?:Users|home|opt|var|tmp|etc|Volumes)\b(?![/\\]<[^>\s]+>)|(?<![A-Za-z0-9_])[A-Za-z]:[\\/]Users[\\/](?!<[^>\s]+>))/;
export const STYLE_CARD_MAX_CJK = 750;
export const RUBRIC_MAX_CJK = 1800;
export const PRODUCT_MAX_SENTENCE_CJK = 58;
export const TECHNICAL_MAX_SENTENCE_CJK = 68;
export const MAX_PAREN_CJK = 28;
export const META_ECHO_RE =
  /请在此处?填写|在此处?补充|替换为实际|填写说明：|<待填写[^>]*>|\[待补充[^\]]*\]|<保留用户提出的问题[^>]*>|<说明使用者希望看到的结果[^>]*>|<说明本次相对基线要改变的用户行为[^>]*>|尚未纳入图：<项目未配置/;
export const AI_CLICHE_RE =
  /抓手|闭环|全方位|至关重要|综上所述|不言而喻|显而易见|总而言之|值得注意的是|不可否认|深度融合|降本增效|重塑|范式转移|由此可见|换言之/;
// 供模板目录红线检查保持 100% 向后兼容（含「冷读」）
export const TEMPLATE_DEPRECATED_JARGON_RE =
  /带\s*[123]|冷读|约束情态|约束力度|排队词|硬锚点|机器锚点/;
// 供业务项目变更正文硬阻断（零歧义造词黑话 + 家族旧称误写）
export const BASE_DEPRECATED_JARGON_RE =
  /带\s*[123]|约束情态|约束力度|排队词|硬锚点|机器锚点|\u6280\u80fd\u7ec4(?!合|织)/;
export const BASELINE_GENRE_REGISTER_TYPES = Object.freeze([
  'requirement',
  'user_story',
  'feature',
  'prd',
  'scenario',
  'design',
  'spec',
  'e2e_test',
]);
export const RFC1918_PRIVATE_IPV4_RE =
  /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/;
// Carbon P4：仅匹配零内部文本、纯 id 属性的空锚点兼容桩，绝不匹配带 href 或带内部文本的 <a> 超链接
export const EMPTY_HTML_ID_ANCHOR_RE =
  /<\s*a\s+id=(?:"[A-Za-z0-9_.:-]+"|'[A-Za-z0-9_.:-]+')\s*>\s*<\s*\/\s*a\s*>/g;

/**
 * 统计纯中文汉字数（[\u4e00-\u9fff]），直观精确控制中文篇幅与单句长度。
 */
export function countCjkChars(text) {
  return (String(text ?? '').match(/[\u4e00-\u9fff]/g) || []).length;
}

/**
 * 无外部依赖的确定性保守 Token 估算（兼容既有调用方）：CJK 字符数 + ASCII 连续词元数。
 */
export function estimateTokens(text) {
  const s = String(text ?? '');
  const cjk = (s.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g) || []).length;
  const ascii = (s.match(/[A-Za-z0-9_./-]+/g) || []).length;
  return cjk + ascii;
}

function stripOuterQuotes(val) {
  const trimmed = String(val ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
    || (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * 轻量解析 YAML Frontmatter 顶层标量键值对（兼容既有 check-templates.mjs 调用方）。
 */
export function parseFrontmatter(content) {
  const match = String(content ?? '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { raw: null, fields: {} };
  const raw = match[1];
  const fields = {};
  for (const line of raw.split(/\r?\n/)) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) fields[kv[1]] = stripOuterQuotes(kv[2]);
  }
  return { raw, fields };
}

/**
 * 替换匹配段为空行，严格保留原始行号以便精准对齐 git diff 行号。
 */
function blankPreservingNewlines(match) {
  return match.replace(/[^\r\n]/g, '');
}

/**
 * 按 CommonMark 单行反引号代码跨度规则掩码：开启反引号串长度为 N >= 1，
 * 向后寻找紧邻非反引号且精确长度为 N 的闭合反引号串，整段替换为 'X'。
 * 无闭合反引号时保持原字符，绝不吞掉同行后续内容或跨行正文。
 */
export function maskInlineCodeSpans(line) {
  const s = String(line ?? '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '`') {
      out += s[i];
      i += 1;
      continue;
    }
    let openLen = 0;
    while (i + openLen < s.length && s[i + openLen] === '`') openLen += 1;
    let j = i + openLen;
    let closeStart = -1;
    while (j < s.length) {
      if (s[j] === '`') {
        let runLen = 0;
        while (j + runLen < s.length && s[j + runLen] === '`') runLen += 1;
        if (runLen === openLen) {
          closeStart = j;
          break;
        }
        j += runLen;
      } else {
        j += 1;
      }
    }
    if (closeStart !== -1) {
      out += 'X';
      i = closeStart + openLen;
    } else {
      out += s.slice(i, i + openLen);
      i += openLen;
    }
  }
  return out;
}

/**
 * 校验单一体裁 v1.1 写作规范卡：受限单行标量 YAML 头部、六字段约束、
 * 剥离头部后正文 <= 750 汉字、零 RFC1918 私网 IPv4 地址。
 */
export function validateGenreRegisterCard(
  content,
  { expectedGenre = null, allowCustomGenre = false, allowSkipTier = false } = {},
) {
  const violations = [];
  const text = String(content ?? '');
  const frontmatterMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!frontmatterMatch) {
    violations.push('missing YAML frontmatter');
    return {
      ok: false,
      violations,
      fields: {},
      body: text,
      bodyCjkCount: countCjkChars(text),
    };
  }

  if (Buffer.byteLength(frontmatterMatch[0], 'utf8') > 512) {
    violations.push('frontmatter exceeds 512 bytes');
  }

  const fields = {};
  const seenKeys = new Set();
  const scalarLineRe =
    /^([a-z][a-z0-9_]*):\s*(?:"([A-Za-z0-9_.-]+)"|'([A-Za-z0-9_.-]+)'|([A-Za-z0-9_.-]+))\s*$/;
  for (const rawLine of frontmatterMatch[1].split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const kv = rawLine.match(scalarLineRe);
    if (!kv) {
      violations.push('frontmatter must contain only flat ASCII scalar key-value pairs');
      continue;
    }
    const key = kv[1];
    const value = kv[2] ?? kv[3] ?? kv[4];
    if (seenKeys.has(key)) {
      violations.push(`duplicate frontmatter key "${key}"`);
      continue;
    }
    seenKeys.add(key);
    fields[key] = value;
  }

  const allowedKeys = ['id', 'type', 'genre', 'version', 'prose_tier', 'status'];
  for (const key of seenKeys) {
    if (!allowedKeys.includes(key)) {
      violations.push(`unknown frontmatter key "${key}"`);
    }
  }
  for (const key of allowedKeys) {
    if (!seenKeys.has(key)) {
      violations.push(`missing frontmatter key "${key}"`);
    }
  }

  if (fields.type !== 'register_style_card') {
    violations.push(`type must equal "register_style_card" (got "${fields.type ?? ''}")`);
  }
  if (fields.version !== '1.1') {
    violations.push(`version must equal "1.1" (got "${fields.version ?? ''}")`);
  }
  if (fields.status !== 'active') {
    violations.push(`status must equal "active" (got "${fields.status ?? ''}")`);
  }
  if (typeof fields.genre === 'string') {
    if (!allowCustomGenre) {
      if (!BASELINE_GENRE_REGISTER_TYPES.includes(fields.genre)) {
        violations.push(`genre "${fields.genre}" is not a baseline genre type`);
      }
    } else if (!/^[a-z][a-z0-9_-]{0,47}$/.test(fields.genre)) {
      violations.push(`genre "${fields.genre}" must match /^[a-z][a-z0-9_-]{0,47}$/`);
    }
    if (expectedGenre && fields.genre !== expectedGenre) {
      violations.push(`genre "${fields.genre}" does not match expected "${expectedGenre}"`);
    }
    const expectedId = `${fields.genre.toUpperCase().replaceAll('_', '-')}-STYLE`;
    if (fields.id !== expectedId) {
      violations.push(`id must equal "${expectedId}" (got "${fields.id ?? ''}")`);
    }
  }
  const allowedTiers = allowSkipTier ? ['product', 'technical', 'skip'] : ['product', 'technical'];
  if (!allowedTiers.includes(fields.prose_tier)) {
    violations.push(
      `prose_tier must be one of ${allowedTiers.join(', ')} (got "${fields.prose_tier ?? ''}")`,
    );
  }

  const body = text.slice(frontmatterMatch[0].length);
  const bodyCjkCount = countCjkChars(body);
  if (bodyCjkCount > STYLE_CARD_MAX_CJK) {
    violations.push(`body CJK char count ${bodyCjkCount} exceeds ${STYLE_CARD_MAX_CJK}`);
  }
  if (RFC1918_PRIVATE_IPV4_RE.test(text)) {
    violations.push('contains private RFC1918 IPv4 address');
  }

  return {
    ok: violations.length === 0,
    violations,
    fields,
    body,
    bodyCjkCount,
  };
}

/**
 * 剥离显式反例/元讨论语境下的引号词（如「禁用「…」」「不再称“…”」「改为「…」」），全受检文档统一生效。
 */
export function stripMetaCounterexampleQuotes(line) {
  return String(line ?? '').replace(
    /(禁用|禁止|不再称|原称|改为|替代|误写|反例|旧称|忌用|淘汰|避免写|不要写|禁写)([^。\n]{0,18}?)(「[^」\n]*」|“[^”\n]*”|"[^"\n]*")/g,
    '$1$2「」',
  );
}

function transformLinesPreservingNewlines(text, fn) {
  const parts = String(text ?? '').split(/(\r?\n)/);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = fn(parts[i], i / 2);
  }
  return parts.join('');
}

/**
 * 九步保行号去噪函数（严格保留原始 1-based 行号，供硬伤检测与 git diff 行号对齐）：
 * 1) YAML frontmatter；2) CommonMark 围栏代码块；
 * 3) 引用块行置空 + 单行反引号代码先行掩码（防跨行注释吞正文）；
 * 4) 精确掩码四类受管豁免注释块（仅 acceptance-record / archive-record /
 *    ui-architecture / 工作台受管签名块，严禁通配剥离任意 HTML 注释）；
 * 5) 剥离剩余单个 HTML 注释标签壳（保留内部规格正文）；
 * 6) 反例引号词；7) 可选平衡括号链接目标剥离；8) 行数出口断言。
 */
export function stripMarkdownPreservingLines(content, { preserveLinks = false } = {}) {
  let s = String(content ?? '');
  const rawLineCount = s.split(/\r?\n/).length;

  // 步骤 1：YAML frontmatter
  s = s.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, blankPreservingNewlines);

  // 步骤 2：CommonMark 围栏代码块（按行识别，未闭合则掩码至末尾）
  {
    const fenceLines = s.split(/\r?\n/);
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    for (let idx = 0; idx < fenceLines.length; idx += 1) {
      const line = fenceLines[idx];
      if (!inFence) {
        const open = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
        if (open) {
          inFence = true;
          fenceChar = open[1][0];
          fenceLen = open[1].length;
          fenceLines[idx] = blankPreservingNewlines(line);
        }
      } else {
        const closeRe = new RegExp(
          `^[ \\t]{0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`,
        );
        if (closeRe.test(line)) {
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        }
        fenceLines[idx] = blankPreservingNewlines(line);
      }
    }
    s = fenceLines.join('\n');
  }

  // 步骤 3：引用块行置空 + 单行多反引号代码先行掩码
  s = transformLinesPreservingNewlines(s, (line) => {
    if (/^\s*>/.test(line)) return '';
    return maskInlineCodeSpans(line);
  });

  // 步骤 4a：成对 :start/:end 白名单受管块精确掩码
  s = s.replace(
    /<!--\s*(?:artifact(?:[:.]spec(?:@1)?)?:)?(acceptance-record|archive-record):start\s*-->[\s\S]*?<!--\s*(?:artifact(?:[:.]spec(?:@1)?)?:)?\1:end\s*-->/g,
    blankPreservingNewlines,
  );
  s = s.replace(
    /<!--\s*(ui-architecture(?::[A-Za-z0-9_.-]+)?):start\s*-->[\s\S]*?<!--\s*\1:end\s*-->/g,
    blankPreservingNewlines,
  );
  s = s.replace(
    /<!--\s*(studio-managed|workbench-signature|workbench-managed):start\s*-->[\s\S]*?<!--\s*\1:end\s*-->/g,
    blankPreservingNewlines,
  );

  // 步骤 4b：工作台 BEGIN/END 签名受管块精确掩码
  s = s.replace(
    /<!--\s*BEGIN (SKILL-FAMILY-STUDIO|WORKBENCH|ARTIFACT-WORKBENCH|ARTIFACT-CHAIN-ASSISTANT) MANAGED(?: SIGNATURE)? BLOCK\s*-->[\s\S]*?<!--\s*END \1 MANAGED(?: SIGNATURE)? BLOCK\s*-->/g,
    blankPreservingNewlines,
  );

  // 步骤 4c：artifact.spec@1 章节级 <!-- marker: acceptance-record | archive-record -->
  {
    const parts = s.split(/(\r?\n)/);
    let exempt = false;
    let seenSectionHeading = false;
    for (let i = 0; i < parts.length; i += 2) {
      const line = parts[i];
      const markerRe = /^[ \t]*<!--\s*marker:\s*[A-Za-z0-9_-]+\s*-->/;
      const specEndRe = /<!--\s*artifact(?:\.spec@1|:spec:[A-Za-z0-9_-]+):end\s*-->/;
      const enterRe = /^[ \t]*<!--\s*marker:\s*(acceptance-record|archive-record)\s*-->/;
      const heading12Re = /^[ \t]{0,3}#{1,2}\s+/;

      if (!exempt) {
        if (enterRe.test(line)) {
          exempt = true;
          seenSectionHeading = false;
          parts[i] = blankPreservingNewlines(line);
        }
        continue;
      }
      if (markerRe.test(line) || specEndRe.test(line)) {
        exempt = false;
        seenSectionHeading = false;
        continue;
      }
      if (heading12Re.test(line)) {
        if (!seenSectionHeading) {
          seenSectionHeading = true;
          parts[i] = blankPreservingNewlines(line);
          continue;
        }
        exempt = false;
        seenSectionHeading = false;
        continue;
      }
      parts[i] = blankPreservingNewlines(line);
    }
    s = parts.join('');
  }

  // 步骤 5：剥离剩余单个 HTML 注释标签壳（保留标签内部规格正文）
  s = s.replace(/<!--[\s\S]*?-->/g, blankPreservingNewlines);

  // 步骤 5b：仅剥离零内部文本的纯 id 空锚点兼容桩（<a id="old-anchor"></a>），保行号且不掩码超链接正文
  s = s.replace(EMPTY_HTML_ID_ANCHOR_RE, blankPreservingNewlines);

  // 步骤 6-8：按行反例引号与可选平衡括号链接剥离
  const lines = s.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    let line = stripMetaCounterexampleQuotes(lines[i]);
    if (!preserveLinks) {
      line = line.replace(/\]\((?:[^()\n]|\([^()\n]*\))*\)/g, ']()');
    }
    lines[i] = line;
  }
  if (lines.length !== rawLineCount) {
    throw new Error(
      `stripMarkdownPreservingLines line count mismatch: ${lines.length} !== ${rawLineCount}`,
    );
  }
  return lines;
}

/**
 * 零误报中文可读性 4 项硬检（保持 check-templates.mjs 100% 向后兼容）。
 */
export function checkChineseReadability(
  relPath,
  content,
  { isRegister = false, maxSentenceCjk = PRODUCT_MAX_SENTENCE_CJK } = {},
) {
  const violations = [];
  const body = String(content ?? '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(EMPTY_HTML_ID_ANCHOR_RE, '')
    .replace(/`[^`\n]+`/g, 'X');

  const forLexical = isRegister
    ? body.replace(/「[^」\n]*」/g, '「」').replace(/“[^”\n]*”/g, '“”')
    : body;

  const clicheMatch = forLexical.match(AI_CLICHE_RE);
  if (clicheMatch) {
    violations.push(`${relPath}: contains AI cliche "${clicheMatch[0]}"`);
  }
  const jargonMatch = forLexical.match(TEMPLATE_DEPRECATED_JARGON_RE);
  if (jargonMatch) {
    violations.push(`${relPath}: contains deprecated internal jargon "${jargonMatch[0]}"`);
  }

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('---')) continue;

    for (const pm of line.matchAll(/（([^（）\n]*)）/g)) {
      const parenCjk = countCjkChars(pm[1]);
      if (parenCjk > MAX_PAREN_CJK) {
        violations.push(
          `${relPath}: parenthesis has ${parenCjk} CJK chars (max ${MAX_PAREN_CJK}): （${pm[1].slice(0, 24)}...）`,
        );
      }
    }

    for (const seg of line.split(/[。！？]/)) {
      const cjk = countCjkChars(seg);
      if (cjk > maxSentenceCjk) {
        violations.push(
          `${relPath}: sentence has ${cjk} CJK chars (max ${maxSentenceCjk}): ${seg.trim().slice(0, 32)}...`,
        );
      }
    }
  }
  return violations;
}
