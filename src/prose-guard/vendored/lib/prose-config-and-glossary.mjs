// @requirement REQ-STUDIO-047
// @design design-execution-driver-and-lifecycle-v2
// @spec SPEC-STUDIO-20261228-1
// 散文检查配置、术语表解析、体裁层级映射、豁免判定与 git 变更段行号解析（由 check-artifact-prose.mjs 拆分以保持无环 DAG 与 <= 800 行预算）
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import {
  countCjkChars,
  parseFrontmatter,
  validateGenreRegisterCard,
} from './chinese-readability.mjs';
const FROZEN_STATUSES = new Set([
  'done',
  'accepted',
  'approved',
  'frozen',
  'archived',
  'superseded',
  'deprecated',
]);

const BUILTIN_COMMON_DOWNGRADE_TERMS = new Set([
  '禁用词列表',
  '盲审标准',
  '隔离草稿',
  '工作流画像',
]);

const TECHNICAL_GENRE_TYPES = new Set([
  'design',
  'decision',
  'spec',
  'api_contract',
  'data_contract',
  'cli_contract',
  'ui_contract',
  'ipc_contract',
  'test',
  'e2e_test',
  'skill_test_plan',
  'database_migration',
  'deployment_manifest',
]);

const BUILTIN_COVERED_PROSE_TIERS = new Map([
  ...[
    'requirement',
    'requirements',
    'user_story',
    'user-story',
    'user-stories',
    'user_stories',
    'story',
    'stories',
    'feature',
    'features',
    'prd',
    'prd-feature',
    'prd_features',
    'scenario',
    'scenarios',
    'scenario-script',
  ].map((type) => [type, 'product']),
  ...[
    'design',
    'design-spec',
    'design_docs',
    'decision',
    'decisions',
    'adr',
    'spec',
    'specs',
    'e2e_test',
    'e2e-test',
    'e2e_tests',
    'e2e-tests',
  ].map((type) => [type, 'technical']),
]);

export const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'adapters',
  '.runs',
  '.release-skill',
]);

const ROOT_EXEMPT_FILES = new Set([
  'README.md',
  'README.zh-CN.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'CLAUDE.md',
  'INSTALL.md',
  'INSTALL.zh-CN.md',
]);

/**
 * 在圆括号外按 [、，,/；;] 切分词项，同时兼容全角（...）与半角(...)。
 */
export function splitTermsOutsideParens(cellText) {
  const s = String(cellText ?? '');
  const parts = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '（' || ch === '(') {
      depth += 1;
      buf += ch;
    } else if (ch === '）' || ch === ')') {
      if (depth > 0) depth -= 1;
      buf += ch;
    } else if (depth === 0 && /[、，,/；;]/.test(ch)) {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

/**
 * 解析项目 artifacts/glossary/*.md 表格，支持动态表头定位、先括号外切词后逐词项解析后缀标记。
 */
export function parseProjectGlossary(markdownText) {
  const entries = [];
  const lines = String(markdownText ?? '').split(/\r?\n/);
  let bannedCol = -1;
  let scopeCol = -1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) {
      if (line === '') {
        bannedCol = -1;
        scopeCol = -1;
      }
      continue;
    }
    const cells = line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;

    if (bannedCol === -1) {
      const bIdx = cells.findIndex((c) => /禁(?:用|止)(?:别名|旧称|词)/.test(c));
      if (bIdx !== -1) {
        bannedCol = bIdx;
        scopeCol = cells.findIndex((c) => /适用(?:范围|视角)/.test(c));
      }
      continue;
    }

    const bannedCell = cells[bannedCol] ?? '';
    const scopeCell = scopeCol >= 0 ? (cells[scopeCol] ?? '') : '';
    const rowDualPerspective = /双层分离|仅架构|开发者|研发|工程|调试/.test(scopeCell);

    for (const rawToken of splitTermsOutsideParens(bannedCell)) {
      const hasDowngradeTag = /[（(](?:口语|WARN|通用)[）)]/i.test(rawToken);
      const hasBusinessOnlyTag = /[（(]业务向[）)]/.test(rawToken);
      const cleaned = rawToken
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/[*`]/g, '')
        .trim();
      if (!cleaned || /^[-—无暂无]+$/.test(cleaned)) continue;

      const cjkLen = countCjkChars(cleaned);
      const businessOnly = hasBusinessOnlyTag || rowDualPerspective;
      const downgradeToWarn =
        hasDowngradeTag
        || cjkLen <= 3
        || BUILTIN_COMMON_DOWNGRADE_TERMS.has(cleaned);

      entries.push({
        term: cleaned,
        cjkLen,
        businessOnly,
        severity: downgradeToWarn ? 'WARN' : 'BLOCK',
      });
    }
  }
  return entries;
}

export function loadProjectGlossaries(rootDir) {
  const gloDir = join(rootDir, 'artifacts', 'glossary');
  if (!existsSync(gloDir)) return [];
  const all = [];
  for (const ent of readdirSync(gloDir, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.md')) {
      const text = readFileSync(join(gloDir, ent.name), 'utf8');
      all.push(...parseProjectGlossary(text));
    }
  }
  // 去重，按词长降序
  const map = new Map();
  for (const e of all) {
    const prev = map.get(e.term);
    if (!prev || (prev.severity === 'WARN' && e.severity === 'BLOCK')) {
      map.set(e.term, e);
    }
  }
  return [...map.values()].sort((a, b) => b.term.length - a.term.length);
}

/**
 * 轻量解析 artifact-graph.config.yaml 中的 types.<type>.paths 与 aliases
 *（无外部 YAML 依赖），每条编译 glob 携带 { type, aliases, pattern }。
 */
export function parseManagedMarkdownGlobs(rootDir) {
  const cfgPath = join(rootDir, 'artifact-graph.config.yaml');
  if (!existsSync(cfgPath)) {
    return [{ type: 'generic', aliases: [], pattern: 'artifacts/**/*.md' }];
  }
  const text = readFileSync(cfgPath, 'utf8');
  const lines = text.split(/\r?\n/);
  const types = new Map();
  let inTypes = false;
  let currentType = null;
  let listField = null;

  const ensureType = (name) => {
    if (!types.has(name)) types.set(name, { type: name, paths: [], aliases: [] });
    return types.get(name);
  };
  const parseInlineList = (raw) =>
    raw
      .split(',')
      .map((v) => v.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);

  for (const line of lines) {
    if (/^[A-Za-z0-9_-]+:/.test(line)) {
      inTypes = /^types:\s*$/.test(line.trim());
      currentType = null;
      listField = null;
      continue;
    }
    if (!inTypes) continue;
    const typeMatch = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (typeMatch) {
      currentType = typeMatch[1];
      ensureType(currentType);
      listField = null;
      continue;
    }
    if (!currentType) continue;
    const entry = ensureType(currentType);
    const fieldMatch = line.match(/^    ([A-Za-z0-9_-]+):\s*(.*)$/);
    if (fieldMatch) {
      listField = null;
      const field = fieldMatch[1];
      const rest = fieldMatch[2].trim();
      if (field === 'paths') {
        if (rest.startsWith('[')) {
          const inner = rest.replace(/^\[/, '').replace(/\].*$/, '');
          for (const pat of parseInlineList(inner)) {
            if (pat.endsWith('.md')) entry.paths.push(pat);
          }
        } else if (rest === '') {
          listField = 'paths';
        }
      } else if (field === 'aliases') {
        if (rest.startsWith('[')) {
          const inner = rest.replace(/^\[/, '').replace(/\].*$/, '');
          entry.aliases.push(...parseInlineList(inner));
        } else if (rest === '') {
          listField = 'aliases';
        } else {
          entry.aliases.push(rest.replace(/^['"]|['"]$/g, ''));
        }
      }
      continue;
    }
    if (listField === 'paths' || listField === 'aliases') {
      const item = line.match(/^      -\s+(.+)$/);
      if (item) {
        const value = item[1].trim().replace(/^['"]|['"]$/g, '');
        if (listField === 'paths') {
          if (value.endsWith('.md')) entry.paths.push(value);
        } else if (value) {
          entry.aliases.push(value);
        }
      } else if (line.trim() !== '' && !/^\s*#/.test(line)) {
        listField = null;
      }
    }
  }

  const result = [];
  for (const entry of types.values()) {
    for (const pattern of entry.paths) {
      result.push({ type: entry.type, aliases: [...entry.aliases], pattern });
    }
  }
  return result.length > 0 ? result : [{ type: 'generic', aliases: [], pattern: 'artifacts/**/*.md' }];
}

function keyVariants(name) {
  const s = String(name ?? '');
  const variants = new Set([s]);
  variants.add(s.replace(/-/g, '_'));
  variants.add(s.replace(/_/g, '-'));
  return [...variants];
}

/**
 * 读取目标项目 artifacts/_registers/<type>-style.md 本地写作规范卡，
 * 硬拒符号链接与超过 64KB 的文件，返回 genre -> prose_tier 映射。
 */
export function loadProjectLocalRegisterTiers(rootDir) {
  const tierMap = new Map();
  const regDir = join(rootDir, 'artifacts', '_registers');
  if (!existsSync(regDir)) return tierMap;
  let dirStat;
  try {
    dirStat = lstatSync(regDir);
  } catch {
    return tierMap;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return tierMap;
  let names;
  try {
    names = readdirSync(regDir);
  } catch {
    return tierMap;
  }
  for (const name of names) {
    if (!name.endsWith('-style.md')) continue;
    const filePath = join(regDir, name);
    let st;
    try {
      st = lstatSync(filePath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size > 65536) continue;
    let text;
    try {
      text = readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const card = validateGenreRegisterCard(text, { allowCustomGenre: true, allowSkipTier: true });
    if (!card.ok) continue;
    const genre = card.fields.genre;
    const tier = card.fields.prose_tier;
    if (!genre || !tier) continue;
    const fileGenre = name.slice(0, -'-style.md'.length);
    for (const key of [...keyVariants(genre), ...keyVariants(fileGenre)]) {
      tierMap.set(key, tier);
    }
  }
  return tierMap;
}

/**
 * 解析受检类型的 proseTier：generic 保持路径自动回落；本地卡优先于内置映射；
 * 未覆盖体裁返回 null（自动跳过），本地卡 prose_tier: skip 返回 'skip'。
 */
export function resolveTypeProseTier(typeName, aliases = [], localRegisterTiers = new Map()) {
  if (typeName === 'generic') return ' generic-auto ';
  const names = [typeName, ...(Array.isArray(aliases) ? aliases : [])].filter(Boolean);
  const variants = names.flatMap(keyVariants);
  for (const key of variants) {
    if (localRegisterTiers.has(key)) {
      const tier = localRegisterTiers.get(key);
      if (tier === 'skip') return 'skip';
      if (tier === 'product' || tier === 'technical') return tier;
    }
  }
  for (const key of variants) {
    if (BUILTIN_COVERED_PROSE_TIERS.has(key)) return BUILTIN_COVERED_PROSE_TIERS.get(key);
  }
  return null;
}

export function globToRegex(glob) {
  const norm = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i];
    if (ch === '*' && norm[i + 1] === '*') {
      if (norm[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`${out}$`);
}

export function matchManagedEntry(relPath, compiledGlobs) {
  const norm = relPath.replace(/\\/g, '/');
  for (const g of compiledGlobs) {
    if (g.regex.test(norm)) return g;
  }
  return null;
}

export function matchManagedType(relPath, compiledGlobs) {
  return matchManagedEntry(relPath, compiledGlobs)?.type ?? null;
}

export function isFileExempt(rootDir, relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (extname(norm).toLowerCase() !== '.md') return true;
  if (ROOT_EXEMPT_FILES.has(norm)) return true;
  if (basename(norm) === 'SKILL.md' || basename(norm).toLowerCase() === 'readme.md') return true;
  if (norm.startsWith('artifacts/_registers/')) return true;
  if (norm.startsWith('artifacts/glossary/')) return true;
  if (norm.startsWith('artifacts/reviews/')) return true;
  // 伴生 .json 派生的只读 article.md
  if (basename(norm) === 'article.md') {
    const dir = dirname(join(rootDir, norm));
    if (existsSync(dir)) {
      const hasJson = readdirSync(dir).some((f) => f.endsWith('.json'));
      if (hasJson) return true;
    }
  }
  return false;
}

export function isTechnicalDoc(relPath, matchedType, frontmatter) {
  const fields = frontmatter?.fields || frontmatter || {};
  if (matchedType && TECHNICAL_GENRE_TYPES.has(matchedType)) return true;
  if (fields.type && TECHNICAL_GENRE_TYPES.has(String(fields.type))) return true;
  const norm = relPath.replace(/\\/g, '/');
  return /^artifacts\/(?:design|decisions|specs|contracts|tests)\//.test(norm);
}

export function isFrozenHistoricalSpecOrDecision(relPath, matchedType, content) {
  const fm = parseFrontmatter(content);
  const status = fm?.fields?.status;
  if (!status || !FROZEN_STATUSES.has(String(status).toLowerCase())) return false;
  const type = String(matchedType ?? '').toLowerCase();
  if (['spec', 'specs', 'decision', 'decisions', 'adr'].includes(type)) return true;
  const norm = relPath.replace(/\\/g, '/');
  return /^artifacts\/(?:specs|decisions)\//.test(norm);
}

/**
 * 解析 git diff -U0 HEAD -- <file>（重命名时同时传入新旧路径）得到已修改行号（1-based），
 * 并扩展至所在非空段落范围；纯删行 hunk（count === 0）直接跳过，不连累相邻未改旧段。
 */
export function getChangedParagraphLines(
  rootDir,
  relPath,
  totalLines,
  rawLines,
  oldRelPath = null,
) {
  let diffOut = '';
  try {
    const gitArgs =
      oldRelPath && oldRelPath !== relPath
        ? ['diff', '-U0', '-M', 'HEAD', '--', oldRelPath, relPath]
        : ['diff', '-U0', 'HEAD', '--', relPath];
    diffOut = execFileSync('git', gitArgs, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const directLines = new Set();
  for (const line of diffOut.split(/\r?\n/)) {
    const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count === 0) continue;
    for (let ln = start; ln < start + count; ln += 1) {
      if (ln >= 1 && ln <= totalLines) directLines.add(ln);
    }
  }
  if (directLines.size === 0) return directLines;

  // 仅从非空变更行扩展至所在非空段落，避免空白分隔行误把相邻旧段落拉入变更范围
  const expanded = new Set(directLines);
  for (const ln of directLines) {
    if (!rawLines[ln - 1] || rawLines[ln - 1].trim() === '') continue;
    let up = ln - 1;
    while (up >= 1 && rawLines[up - 1].trim() !== '' && !rawLines[up - 1].trim().startsWith('#')) {
      expanded.add(up);
      up -= 1;
    }
    let dn = ln + 1;
    while (dn <= totalLines && rawLines[dn - 1].trim() !== '' && !rawLines[dn - 1].trim().startsWith('#')) {
      expanded.add(dn);
      dn += 1;
    }
  }
  return expanded;
}
