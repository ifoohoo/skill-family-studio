#!/usr/bin/env node
// @requirement REQ-STUDIO-047
// @design design-execution-driver-and-lifecycle-v2
// @spec SPEC-STUDIO-20261228-1
// 单文件只读项目正文中文可读性与术语禁词检查脚本（严禁修改任何项目文件）
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_CLICHE_RE,
  BASE_DEPRECATED_JARGON_RE,
  HARDENED_ABSOLUTE_PATH_RE,
  MAX_PAREN_CJK,
  META_ECHO_RE,
  PRODUCT_MAX_SENTENCE_CJK,
  TECHNICAL_MAX_SENTENCE_CJK,
  countCjkChars,
  parseFrontmatter,
  stripMarkdownPreservingLines,
} from './lib/chinese-readability.mjs';
import {
  SKIP_DIRS,
  getChangedParagraphLines,
  globToRegex,
  isFileExempt,
  isFrozenHistoricalSpecOrDecision,
  isTechnicalDoc,
  loadProjectGlossaries,
  loadProjectLocalRegisterTiers,
  matchManagedEntry,
  matchManagedType,
  parseManagedMarkdownGlobs,
  parseProjectGlossary,
  resolveTypeProseTier,
  splitTermsOutsideParens,
} from './lib/prose-config-and-glossary.mjs';

export {
  splitTermsOutsideParens,
  parseProjectGlossary,
  loadProjectGlossaries,
  parseManagedMarkdownGlobs,
  loadProjectLocalRegisterTiers,
  resolveTypeProseTier,
  globToRegex,
  matchManagedEntry,
  matchManagedType,
  isFileExempt,
  isTechnicalDoc,
  isFrozenHistoricalSpecOrDecision,
  getChangedParagraphLines,
};
/**
 * 扫描单篇文档，返回结构化 findings（每条含 file, line, severity, rule, match, detail）。
 */
export function checkMarkdownDocument({
  relPath,
  content,
  matchedType = 'generic',
  proseTier = null,
  glossaryEntries = [],
  changedLinesSet = null,
}) {
  const findings = [];
  const fm = parseFrontmatter(content);
  let isTech;
  if (proseTier === 'technical') {
    isTech = true;
  } else if (proseTier === 'product') {
    isTech = false;
  } else {
    isTech = isTechnicalDoc(relPath, matchedType, fm);
  }
  const maxSentCjk = isTech ? TECHNICAL_MAX_SENTENCE_CJK : PRODUCT_MAX_SENTENCE_CJK;
  const linesWithLinks = stripMarkdownPreservingLines(content, { preserveLinks: true });
  const strippedLines = stripMarkdownPreservingLines(content, { preserveLinks: false });

  const pushFinding = (lineNo, baseSeverity, rule, match, detail) => {
    let severity = baseSeverity;
    if (changedLinesSet && baseSeverity === 'BLOCK' && !changedLinesSet.has(lineNo)) {
      severity = 'WARN';
    }
    findings.push({ file: relPath, line: lineNo, severity, rule, match, detail });
  };

  for (let idx = 0; idx < strippedLines.length; idx += 1) {
    const lineNo = idx + 1;
    const line = strippedLines[idx];
    const pathLine = linesWithLinks[idx] ?? '';

    // 1. 本机绝对路径泄漏（在保留 Markdown 链接目标的行上检测，确保链接内路径必检出）
    const pathMatch = pathLine.match(HARDENED_ABSOLUTE_PATH_RE);
    if (pathMatch) {
      pushFinding(lineNo, 'BLOCK', 'absolute-path', pathMatch[0].trim(), '正文存在本机绝对路径泄漏');
    }

    if (!line || !line.trim()) continue;
    const trimmed = line.trim();

    // 2. 模板元指令回声
    const echoMatch = line.match(META_ECHO_RE);
    if (echoMatch) {
      pushFinding(lineNo, 'BLOCK', 'template-echo', echoMatch[0], '正文残留模板填写说明回声');
    }

    // 3. 16 个 AI 套话黑名单
    const clicheMatch = line.match(AI_CLICHE_RE);
    if (clicheMatch) {
      pushFinding(lineNo, 'BLOCK', 'ai-cliche', clicheMatch[0], `命中 AI 套话「${clicheMatch[0]}」`);
    }

    // 4. 零歧义淘汰内部黑话（含家族旧称误写）
    const jargonMatch = line.match(BASE_DEPRECATED_JARGON_RE);
    if (jargonMatch) {
      pushFinding(lineNo, 'BLOCK', 'deprecated-jargon', jargonMatch[0], `命中已淘汰内部黑话「${jargonMatch[0]}」`);
    }

    // 5. 项目 glossary.md 禁用词检查（按视角分层 + 词项级 BLOCK/WARN）
    for (const g of glossaryEntries) {
      if (g.businessOnly && isTech) continue;
      if (g.term === '\u6280\u80fd\u7ec4') continue; // 已由 BASE_DEPRECATED_JARGON_RE 精确排除组合/组织
      if (line.includes(g.term)) {
        pushFinding(
          lineNo,
          g.severity,
          'glossary-banned-term',
          g.term,
          `命中项目术语表禁用旧称「${g.term}」`,
        );
      }
    }

    // 6. 句长与括号长度（全部为 WARN，交独立审阅判断）
    if (!trimmed.startsWith('#') && !trimmed.startsWith('|') && !trimmed.startsWith('---')) {
      for (const pm of trimmed.matchAll(/([（(])([^（）()\n]*)([）)])/g)) {
        const pc = countCjkChars(pm[2]);
        if (pc > MAX_PAREN_CJK) {
          pushFinding(
            lineNo,
            'WARN',
            'long-parenthesis',
            `${pm[1]}${pm[2].slice(0, 20)}...${pm[3]}`,
            `圆括号内纯汉字 ${pc} 字（建议 <= ${MAX_PAREN_CJK}）`,
          );
        }
      }
      for (const seg of trimmed.split(/[。！？]/)) {
        const sc = countCjkChars(seg);
        if (sc > maxSentCjk) {
          pushFinding(
            lineNo,
            'WARN',
            'long-sentence',
            `${seg.trim().slice(0, 24)}...`,
            `单句纯汉字 ${sc} 字（建议 <= ${maxSentCjk}）`,
          );
        }
      }
    }
  }

  return findings;
}

function walkMarkdownFiles(dir, rootDir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkMarkdownFiles(abs, rootDir, out);
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      out.push(relative(rootDir, abs).replace(/\\/g, '/'));
    }
  }
  return out;
}

function collectTargetFiles(
  rootDir,
  { mode, explicitFiles, compiledGlobs, localRegisterTiers = new Map(), includeFrozen = false },
) {
  const targets = [];

  if (mode === 'files') {
    for (const f of explicitFiles) {
      const rel = relative(rootDir, resolve(rootDir, f)).replace(/\\/g, '/');
      if (!existsSync(join(rootDir, rel)) || isFileExempt(rootDir, rel)) continue;
      const matched = matchManagedEntry(rel, compiledGlobs);
      const matchedType = matched?.type || 'generic';
      const aliases = matched?.aliases || [];
      const proseTier = resolveTypeProseTier(matchedType, aliases, localRegisterTiers);
      if (proseTier === 'skip') continue;
      targets.push({
        relPath: rel,
        matchedType,
        aliases,
        proseTier,
        isModifiedTracked: false,
        oldRelPath: null,
      });
    }
    return targets;
  }

  if (mode === 'all') {
    for (const rel of walkMarkdownFiles(rootDir, rootDir)) {
      if (isFileExempt(rootDir, rel)) continue;
      const matched = matchManagedEntry(rel, compiledGlobs);
      if (!matched) continue;
      const proseTier = resolveTypeProseTier(matched.type, matched.aliases, localRegisterTiers);
      if (proseTier === null || proseTier === 'skip') continue;
      const content = readFileSync(join(rootDir, rel), 'utf8');
      if (!includeFrozen && isFrozenHistoricalSpecOrDecision(rel, matched.type, content)) continue;
      targets.push({
        relPath: rel,
        matchedType: matched.type,
        aliases: matched.aliases,
        proseTier,
        isModifiedTracked: false,
        oldRelPath: null,
      });
    }
    return targets;
  }

  // 默认 --changed-only
  const trackedSet = new Map();
  try {
    const out = execFileSync(
      'git',
      ['diff', '--name-status', '-M', '--diff-filter=ACMR', 'HEAD'],
      { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const cols = line.split('\t');
      const status = cols[0] || '';
      if (status.startsWith('R')) {
        const oldRel = (cols[1] || '').replace(/\\/g, '/');
        const rel = (cols[2] || '').replace(/\\/g, '/');
        if (rel) trackedSet.set(rel, { status: 'R', oldRel });
      } else {
        const rel = (cols[1] || '').replace(/\\/g, '/');
        if (rel) trackedSet.set(rel, { status: status[0] || 'M', oldRel: null });
      }
    }
  } catch {
    // 非 Git 目录或无 HEAD 时跳过 git diff
  }

  try {
    const untracked = execFileSync(
      'git',
      ['ls-files', '--others', '--exclude-standard'],
      { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    for (const line of untracked.split(/\r?\n/)) {
      const rel = line.trim().replace(/\\/g, '/');
      if (rel && !trackedSet.has(rel)) trackedSet.set(rel, { status: 'A', oldRel: null });
    }
  } catch {
    // 忽略
  }

  for (const [rel, info] of [...trackedSet.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const abs = join(rootDir, rel);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    if (isFileExempt(rootDir, rel)) continue;
    const matched = matchManagedEntry(rel, compiledGlobs);
    if (!matched) continue;
    const proseTier = resolveTypeProseTier(matched.type, matched.aliases, localRegisterTiers);
    if (proseTier === null || proseTier === 'skip') continue;
    const content = readFileSync(abs, 'utf8');
    if (!includeFrozen && isFrozenHistoricalSpecOrDecision(rel, matched.type, content)) continue;
    targets.push({
      relPath: rel,
      matchedType: matched.type,
      aliases: matched.aliases,
      proseTier,
      isModifiedTracked: info.status === 'M' || info.status === 'R',
      oldRelPath: info.status === 'R' ? info.oldRel : null,
    });
  }
  return targets;
}

export function runProseCheck({
  rootDir = process.cwd(),
  mode = 'changed-only',
  explicitFiles = [],
  includeFrozen = false,
} = {}) {
  const absRoot = resolve(rootDir);
  const compiledGlobs = parseManagedMarkdownGlobs(absRoot).map((g) => ({
    ...g,
    aliases: g.aliases || [],
    regex: globToRegex(g.pattern),
  }));
  const glossaryEntries = loadProjectGlossaries(absRoot);
  const localRegisterTiers = loadProjectLocalRegisterTiers(absRoot);
  const targets = collectTargetFiles(absRoot, {
    mode,
    explicitFiles,
    compiledGlobs,
    localRegisterTiers,
    includeFrozen,
  });

  const allFindings = [];
  for (const t of targets) {
    const content = readFileSync(join(absRoot, t.relPath), 'utf8');
    const rawLines = content.split(/\r?\n/);
    const changedLinesSet =
      mode === 'changed-only' && t.isModifiedTracked
        ? getChangedParagraphLines(
          absRoot,
          t.relPath,
          rawLines.length,
          rawLines,
          t.oldRelPath || null,
        )
        : null;
    const docFindings = checkMarkdownDocument({
      relPath: t.relPath,
      content,
      matchedType: t.matchedType,
      proseTier: t.proseTier,
      glossaryEntries,
      changedLinesSet,
    });
    allFindings.push(...docFindings);
  }

  const blockCount = allFindings.filter((f) => f.severity === 'BLOCK').length;
  const warnCount = allFindings.filter((f) => f.severity === 'WARN').length;

  return {
    ok: blockCount === 0,
    root: absRoot,
    mode,
    filesChecked: targets.length,
    glossaryTermsLoaded: glossaryEntries.length,
    blockCount,
    warnCount,
    findings: allFindings,
  };
}

function parseCliArgs(argv) {
  let rootDir = process.cwd();
  let mode = 'changed-only';
  let format = 'text';
  let includeFrozen = false;
  const explicitFiles = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) {
      rootDir = argv[++i];
    } else if (arg === '--changed-only') {
      mode = 'changed-only';
    } else if (arg === '--all') {
      mode = 'all';
    } else if (arg === '--files') {
      mode = 'files';
      while (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        explicitFiles.push(argv[++i]);
      }
    } else if (arg === '--format' && argv[i + 1]) {
      format = argv[++i];
    } else if (arg === '--include-frozen') {
      includeFrozen = true;
    }
  }
  return { rootDir, mode, format, explicitFiles, includeFrozen };
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = runProseCheck(opts);
  if (opts.format === 'json') {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `check-artifact-prose (${result.mode}): files=${result.filesChecked}, glossaryTerms=${result.glossaryTermsLoaded}, BLOCK=${result.blockCount}, WARN=${result.warnCount}\n`,
    );
    for (const f of result.findings) {
      process.stdout.write(`  [${f.severity}] ${f.file}:${f.line} (${f.rule}) ${f.detail}\n`);
    }
  }
  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
