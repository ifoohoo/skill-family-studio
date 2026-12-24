// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// gateCodeDigest 相对 import 闭包与全量闭包静态防逃逸断言。

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_REPO_ROOT,
  GATE_CODE_ROOT_FILES,
  GATE_EXTERNAL_CLI_ALLOWLIST,
  GATE_EXTERNAL_PKG_ALLOWLIST,
  GATE_SFT_RUNNER_REL_PATH,
  GATE_SUT_LAUNCHER_REL_PATH,
  STUDIO_SUT_ENTRY,
  USABILITY_EXACT_VERSION,
  USABILITY_LOCKFILE_INTEGRITY,
  sha256Hex,
} from './shared.mjs';

const REGEX_PREFIX_WORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'of',
  'yield', 'await', 'else', 'do', 'new', 'instanceof',
]);
const SCRIPT_PATH_RE = /\.(?:mjs|cjs|js)$/i;

function transformJsSource(source, { maskLiterals }) {
  const src = String(source || '');
  const out = [];
  let idx = 0;
  let lastToken = '';

  const scanQuoted = quote => {
    out.push(maskLiterals ? ' ' : quote);
    idx += 1;
    while (idx < src.length) {
      const ch = src[idx];
      if (ch === '\\' && idx + 1 < src.length) {
        if (maskLiterals) {
          out.push(src[idx] === '\n' ? '\n' : ' ', src[idx + 1] === '\n' ? '\n' : ' ');
        } else {
          out.push(ch, src[idx + 1]);
        }
        idx += 2;
        continue;
      }
      if (maskLiterals) out.push(ch === '\n' ? '\n' : ' ');
      else out.push(ch);
      idx += 1;
      if (ch === quote) break;
    }
    lastToken = 'literal';
  };

  const scanRegex = () => {
    out.push(maskLiterals ? ' ' : '/');
    idx += 1;
    let inClass = false;
    while (idx < src.length) {
      const ch = src[idx];
      if (ch === '\n') break;
      if (ch === '\\' && idx + 1 < src.length) {
        if (maskLiterals) out.push(' ', ' ');
        else out.push(ch, src[idx + 1]);
        idx += 2;
        continue;
      }
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      if (ch === '/' && !inClass) {
        out.push(maskLiterals ? ' ' : '/');
        idx += 1;
        while (idx < src.length && /[A-Za-z]/.test(src[idx])) {
          out.push(maskLiterals ? ' ' : src[idx]);
          idx += 1;
        }
        lastToken = 'literal';
        return;
      }
      if (maskLiterals) out.push(ch === '\n' ? '\n' : ' ');
      else out.push(ch);
      idx += 1;
    }
    lastToken = '/';
  };

  while (idx < src.length) {
    const ch = src[idx];
    const next = src[idx + 1];
    if (ch === '/' && next === '/') {
      out.push(' ', ' ');
      idx += 2;
      while (idx < src.length && src[idx] !== '\n') {
        out.push(' ');
        idx += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      idx += 2;
      while (idx < src.length && !(src[idx] === '*' && src[idx + 1] === '/')) {
        out.push(src[idx] === '\n' ? '\n' : ' ');
        idx += 1;
      }
      if (idx < src.length) {
        out.push(' ', ' ');
        idx += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      scanQuoted(ch);
      continue;
    }
    if (ch === '/') {
      let regexStart;
      if (!lastToken) regexStart = true;
      else if (/^[A-Za-z_$][\w$]*$/.test(lastToken)) regexStart = REGEX_PREFIX_WORDS.has(lastToken);
      else if (/^[0-9]+$/.test(lastToken)) regexStart = false;
      else regexStart = !/[A-Za-z0-9_$\])}]/.test(lastToken[lastToken.length - 1]);
      if (regexStart) {
        scanRegex();
        continue;
      }
      out.push(ch);
      lastToken = '/';
      idx += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = idx + 1;
      while (end < src.length && /[A-Za-z0-9_$]/.test(src[end])) end += 1;
      const word = src.slice(idx, end);
      out.push(word);
      lastToken = word;
      idx = end;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let end = idx + 1;
      while (end < src.length && /[0-9A-Za-z_.]/.test(src[end])) end += 1;
      out.push(src.slice(idx, end));
      lastToken = 'number';
      idx = end;
      continue;
    }
    out.push(ch);
    if (!/\s/.test(ch)) lastToken = ch;
    idx += 1;
  }
  return out.join('');
}

export function stripJsComments(source) {
  return transformJsSource(source, { maskLiterals: false });
}

function maskJsLiterals(source) {
  return transformJsSource(source, { maskLiterals: true });
}

export function extractStaticImportSpecifiers(source) {
  const stripped = stripJsComments(source);
  const masked = maskJsLiterals(source);
  const specs = [];
  const keywordRe = /\b(?:import|export)\b/g;
  let match;
  while ((match = keywordRe.exec(masked))) {
    const start = match.index + match[0].length;
    const restMasked = masked.slice(start, start + 8000);
    if (/^\s*\(/.test(restMasked)) continue;
    if (/^\s*\./.test(restMasked)) continue;
    const restStripped = stripped.slice(start, start + 8000);
    const decl = /^\s*(?:[^;'"]*?\bfrom\s+)?(['"])([^'"]+)\1/.exec(restStripped);
    if (!decl) continue;
    specs.push(decl[2]);
  }
  return [...new Set(specs)];
}

export function extractRelativeImportSpecifiers(source) {
  return extractStaticImportSpecifiers(source)
    .filter(specifier => specifier === '.' || specifier.startsWith('./') || specifier.startsWith('../'));
}

export function normalizeRepoRealSync(repoRoot) {
  const resolved = path.resolve(String(repoRoot || '.'));
  return existsSync(resolved) ? realpathSync(resolved) : resolved;
}

export function isInsideRoot(rootReal, targetAbs) {
  const rel = path.relative(rootReal, targetAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveSafeSutEntry(rootReal) {
  const relPath = String(STUDIO_SUT_ENTRY || '').replace(/\\/g, '/');
  if (!relPath || relPath.startsWith('/') || relPath.startsWith('../') || relPath.split('/').includes('..')) {
    throw new Error(`被测 SUT 入口路径非法：${relPath}`);
  }
  const absPath = path.resolve(rootReal, ...relPath.split('/'));
  if (!isInsideRoot(rootReal, absPath)) throw new Error(`被测 SUT 入口越出仓库边界：${relPath}`);
  let stat;
  try {
    stat = lstatSync(absPath);
  } catch {
    throw new Error(`被测 SUT 入口不存在：${relPath}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`被测 SUT 入口必须为常规实体文件（禁止符号链接）：${relPath}`);
  }
  const realPath = realpathSync(absPath);
  if (!isInsideRoot(rootReal, realPath)) throw new Error(`被测 SUT 入口真实路径越出仓库边界：${relPath}`);
  return { relPath, absPath, realPath };
}

export function resolveGateCodeClosure(repoRoot = DEFAULT_REPO_ROOT, { rootFiles = GATE_CODE_ROOT_FILES } = {}) {
  const rootReal = normalizeRepoRealSync(repoRoot);
  const visited = new Set();
  const queue = [];
  for (const item of rootFiles) {
    queue.push(path.posix.normalize(String(item).replace(/\\/g, '/')).replace(/^\.\//, ''));
  }
  while (queue.length > 0) {
    const relPath = queue.shift();
    if (!relPath) continue;
    if (visited.has(relPath)) continue;
    if (relPath.startsWith('../') || relPath.startsWith('/') || relPath.split('/').includes('..')) {
      throw new Error(`门禁闭包路径越出仓库边界：${relPath}`);
    }
    const absPath = path.resolve(rootReal, ...relPath.split('/'));
    if (!isInsideRoot(rootReal, absPath)) throw new Error(`门禁闭包路径越出仓库边界：${relPath}`);
    let stat;
    try {
      stat = lstatSync(absPath);
    } catch {
      throw new Error(`门禁根文件或相对依赖不存在：${relPath}`);
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`门禁文件必须为常规实体文件（禁止符号链接）：${relPath}`);
    }
    visited.add(relPath);
    const source = readFileSync(absPath, 'utf8');
    for (const specifier of extractRelativeImportSpecifiers(source)) {
      const nextRel = path.posix.normalize(path.posix.join(path.posix.dirname(relPath), specifier.replace(/\\/g, '/')));
      if (nextRel.startsWith('../') || nextRel.startsWith('/') || nextRel.split('/').includes('..')) {
        throw new Error(`门禁相对导入越出仓库边界：${relPath} -> ${specifier}`);
      }
      if (!visited.has(nextRel)) queue.push(nextRel);
    }
  }
  return [...visited].sort();
}

export function computeGateCodeDigestDetails(repoRoot = DEFAULT_REPO_ROOT) {
  const rootReal = normalizeRepoRealSync(repoRoot);
  const closure = resolveGateCodeClosure(rootReal);
  const sutEntry = resolveSafeSutEntry(rootReal);
  const fileRows = closure.map(relPath => {
    const absPath = path.resolve(rootReal, ...relPath.split('/'));
    const bytes = readFileSync(absPath);
    return {
      relPath,
      sha256: sha256Hex(bytes),
      entry: `${relPath}:${sha256Hex(bytes)}`,
    };
  });
  const entries = [
    ...fileRows.map(row => row.entry),
    `sut-entry:${sutEntry.relPath}`,
  ].sort();
  const digest = sha256Hex(entries.join('\n'));
  return {
    digest,
    rootReal,
    closure,
    files: fileRows.map(({ relPath, sha256 }) => ({ relPath, sha256 })),
    sutEntry: sutEntry.relPath,
  };
}

export function computeGateCodeDigest(repoRoot = DEFAULT_REPO_ROOT) {
  return computeGateCodeDigestDetails(repoRoot).digest;
}

function splitTopLevelArgs(text) {
  const args = [];
  let current = '';
  let quote = null;
  let depth = 0;
  for (let idx = 0; idx < text.length; idx += 1) {
    const ch = text[idx];
    if (quote) {
      current += ch;
      if (ch === '\\' && idx + 1 < text.length) {
        current += text[idx + 1];
        idx += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() || args.length > 0) args.push(current.trim());
  return args;
}

function parseSingleStringLiteral(text) {
  const trimmed = String(text || '').trim();
  const quote = trimmed[0];
  if (quote !== "'" && quote !== '"') return null;
  let idx = 1;
  let value = '';
  while (idx < trimmed.length) {
    const ch = trimmed[idx];
    if (ch === '\\' && idx + 1 < trimmed.length) {
      value += trimmed[idx + 1];
      idx += 2;
      continue;
    }
    if (ch === quote) return idx === trimmed.length - 1 ? value : null;
    value += ch;
    idx += 1;
  }
  return null;
}

function extractStringLiterals(text) {
  const values = [];
  let idx = 0;
  while (idx < text.length) {
    const ch = text[idx];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = '';
      idx += 1;
      while (idx < text.length) {
        const c = text[idx];
        if (c === '\\' && idx + 1 < text.length) {
          value += text[idx + 1];
          idx += 2;
          continue;
        }
        if (c === quote) {
          idx += 1;
          break;
        }
        value += c;
        idx += 1;
      }
      values.push(value);
      continue;
    }
    idx += 1;
  }
  return values;
}

function extractChildProcessCalls(stripped, masked) {
  const calls = [];
  const callRe = /\b(?:execFileSync|execFile|spawnSync|spawn|execSync|exec)\s*\(/g;
  let match;
  while ((match = callRe.exec(masked))) {
    const fn = /^[A-Za-z]+/.exec(match[0])[0];
    if (fn === 'exec' || fn === 'execSync') {
      let before = match.index - 1;
      while (before >= 0 && /\s/.test(masked[before])) before -= 1;
      if (before >= 0 && masked[before] === '.') continue;
    }
    const openIdx = match.index + match[0].length - 1;
    let depth = 1;
    let idx = openIdx + 1;
    while (idx < masked.length && depth > 0) {
      const ch = masked[idx];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      idx += 1;
    }
    if (depth !== 0) continue;
    const closeIdx = idx - 1;
    const argsText = stripped.slice(openIdx + 1, closeIdx);
    calls.push({ fn, argsText, args: splitTopLevelArgs(argsText) });
  }
  return calls;
}

function scanForbiddenNodeImports(relPath, stripped, violations) {
  const importRe = /\bimport\s+([^;]*?)\s+from\s+(['"])(node:[A-Za-z0-9_/-]+)\2/g;
  let match;
  while ((match = importRe.exec(stripped))) {
    const clause = match[1];
    const specifier = match[3];
    const names = [];
    const braces = /\{([\s\S]*?)\}/.exec(clause);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const cleaned = part.trim().replace(/^type\s+/, '');
        if (!cleaned) continue;
        names.push(cleaned.split(/\s+as\s+/)[0].trim());
      }
    }
    if (specifier === 'node:child_process') {
      if (names.includes('exec')) {
        violations.push({ file: relPath, type: 'forbidden_exec', detail: '门禁闭包禁止导入 exec' });
      }
      if (names.includes('execSync')) {
        violations.push({ file: relPath, type: 'forbidden_exec', detail: '门禁闭包禁止导入 execSync' });
      }
      if (names.includes('fork')) {
        violations.push({ file: relPath, type: 'forbidden_fork', detail: '门禁闭包禁止导入 fork' });
      }
    } else if (specifier === 'node:worker_threads' && names.includes('Worker')) {
      violations.push({ file: relPath, type: 'forbidden_worker', detail: '门禁闭包禁止导入 Worker' });
    } else if (specifier === 'node:module' && names.includes('createRequire')) {
      violations.push({ file: relPath, type: 'forbidden_require', detail: '门禁闭包禁止导入 createRequire' });
    }
  }
}

function scanForbiddenApis(relPath, stripped, masked, violations) {
  scanForbiddenNodeImports(relPath, stripped, violations);
  if (/(?<![\w$.])import\s*\(/.test(masked)) {
    violations.push({ file: relPath, type: 'dynamic_import', detail: '门禁闭包禁止使用动态 import()' });
  }
  if (/(?<![\w$.])require\b/.test(masked) || /(?<![\w$.])createRequire\b/.test(masked)) {
    violations.push({ file: relPath, type: 'forbidden_require', detail: '门禁闭包禁止使用 require / createRequire' });
  }
  if (/(?<![\w$.])(?:new\s+)?Worker\s*\(/.test(masked)) {
    violations.push({ file: relPath, type: 'forbidden_worker', detail: '门禁闭包禁止使用 Worker' });
  }
  if (/(?<![\w$.])fork\s*\(/.test(masked)) {
    violations.push({ file: relPath, type: 'forbidden_fork', detail: '门禁闭包禁止使用 fork()' });
  }
  if (/(?<![\w$.])vm\s*\./.test(masked)) {
    violations.push({ file: relPath, type: 'forbidden_vm', detail: '门禁闭包禁止使用 node:vm / vm' });
  }
  if (/\bmodule\s*\.\s*register\b/.test(masked)) {
    violations.push({ file: relPath, type: 'forbidden_module_register', detail: '门禁闭包禁止使用 module.register' });
  }
}

function validateImportSpecifiers({ relPath, source, rootReal, closureSet, violations }) {
  const specs = extractStaticImportSpecifiers(source);
  for (const specifier of specs) {
    if (specifier === 'node:vm' || specifier === 'vm') {
      violations.push({ file: relPath, type: 'forbidden_vm', specifier, detail: '门禁闭包禁止导入 node:vm / vm' });
      continue;
    }
    if (specifier.startsWith('node:')) continue;
    if (specifier.startsWith('#')) {
      violations.push({ file: relPath, type: 'forbidden_hash_import', specifier, detail: '门禁闭包禁止使用 #imports 别名' });
      continue;
    }
    if (specifier.startsWith('/') || /^[A-Za-z]:[\\/]/.test(specifier)) {
      violations.push({ file: relPath, type: 'absolute_import', specifier, detail: '门禁闭包禁止绝对路径导入' });
      continue;
    }
    if (specifier === '.' || specifier.startsWith('./') || specifier.startsWith('../')) {
      const targetRel = path.posix.normalize(path.posix.join(path.posix.dirname(relPath), specifier.replace(/\\/g, '/')));
      if (targetRel.startsWith('../') || targetRel.startsWith('/') || targetRel.split('/').includes('..')) {
        violations.push({ file: relPath, type: 'import_path_escape', specifier, detail: '门禁相对导入越出仓库边界' });
        continue;
      }
      const absTarget = path.resolve(rootReal, ...targetRel.split('/'));
      if (!isInsideRoot(rootReal, absTarget)) {
        violations.push({ file: relPath, type: 'import_path_escape', specifier, detail: '门禁相对导入越出仓库边界' });
        continue;
      }
      let stat;
      try {
        stat = lstatSync(absTarget);
      } catch {
        violations.push({ file: relPath, type: 'missing_import', specifier, resolved: targetRel, detail: '相对导入目标不存在' });
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        violations.push({ file: relPath, type: 'symlink_import', specifier, resolved: targetRel, detail: '相对导入目标必须为常规实体文件' });
        continue;
      }
      if (!closureSet.has(targetRel)) {
        violations.push({ file: relPath, type: 'unregistered_dependency', specifier, resolved: targetRel, detail: '相对导入未进入门禁闭包' });
      }
      continue;
    }
    const allowed = GATE_EXTERNAL_PKG_ALLOWLIST.some(pkg => specifier === pkg || specifier.startsWith(`${pkg}/`));
    if (!allowed) {
      violations.push({
        file: relPath,
        type: 'forbidden_bare_import',
        specifier,
        detail: '门禁闭包禁止非白名单裸说明符或未登记工作区包自引用',
      });
    }
  }
}

function looksLikeScriptLiteral(value) {
  if (typeof value !== 'string' || !value) return false;
  if (SCRIPT_PATH_RE.test(value)) return true;
  if (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) return true;
  return value.startsWith('./') || value.startsWith('../') || value.startsWith('scripts/') || value.startsWith('packages/');
}

function validateChildScriptLiterals({ relPath, call, rootReal, closureSet, violations }) {
  const literals = extractStringLiterals(call.argsText).filter(looksLikeScriptLiteral);
  for (const literal of literals) {
    if (literal.startsWith('/') || /^[A-Za-z]:[\\/]/.test(literal)) {
      violations.push({
        file: relPath,
        type: 'absolute_script_literal',
        specifier: literal,
        detail: `子进程禁止拉起绝对路径脚本：${literal}`,
      });
      continue;
    }
    const normalized = literal.replace(/\\/g, '/');
    const targetRel = (normalized.startsWith('./') || normalized.startsWith('../'))
      ? path.posix.normalize(path.posix.join(path.posix.dirname(relPath), normalized))
      : path.posix.normalize(normalized);
    if (targetRel.startsWith('../') || targetRel.startsWith('/') || targetRel.split('/').includes('..')) {
      violations.push({
        file: relPath,
        type: 'script_path_escape',
        specifier: literal,
        resolved: targetRel,
        detail: `子进程脚本字面量越出仓库边界：${literal}`,
      });
      continue;
    }
    const absTarget = path.resolve(rootReal, ...targetRel.split('/'));
    if (!isInsideRoot(rootReal, absTarget)) {
      violations.push({
        file: relPath,
        type: 'script_path_escape',
        specifier: literal,
        resolved: targetRel,
        detail: `子进程脚本字面量越出仓库边界：${literal}`,
      });
      continue;
    }
    let stat;
    try {
      stat = lstatSync(absTarget);
    } catch {
      violations.push({
        file: relPath,
        type: 'missing_script_literal',
        specifier: literal,
        resolved: targetRel,
        detail: `子进程脚本字面量指向不存在的文件：${literal}`,
      });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      violations.push({
        file: relPath,
        type: 'symlink_script_literal',
        specifier: literal,
        resolved: targetRel,
        detail: `子进程脚本字面量指向符号链接或非常规文件：${literal}`,
      });
      continue;
    }
    if (!closureSet.has(targetRel)) {
      violations.push({
        file: relPath,
        type: 'unregistered_repo_script',
        specifier: literal,
        resolved: targetRel,
        detail: `门禁禁止拉起未登记进 gateCodeDigest 闭包的仓内脚本：${literal}`,
      });
    }
  }
}

function isAllowedChildProcessCall({ relPath, call, source }) {
  if (call.fn === 'execFileSync') {
    const firstArg = parseSingleStringLiteral(call.args[0]);
    if (firstArg && GATE_EXTERNAL_CLI_ALLOWLIST.includes(firstArg)) return true;
    if (relPath === GATE_SFT_RUNNER_REL_PATH) {
      const hasResolver = /function\s+resolveSftCommand\s*\(/.test(source)
        && /\b(?:const|let|var)\s+sft\s*=\s*resolveSftCommand\s*\(\s*\)/.test(source);
      const firstIsSftCmd = /^\s*sft\s*\.\s*cmd\s*$/.test(call.args[0] || '');
      const hasVisualSignoffLiteral = call.args.slice(1).some(arg => extractStringLiterals(arg).includes('visual-signoff'));
      if (hasResolver && firstIsSftCmd && hasVisualSignoffLiteral) return true;
    }
    return false;
  }
  if (call.fn === 'spawn' && relPath === GATE_SUT_LAUNCHER_REL_PATH) {
    const firstIsNode = /^\s*process\s*\.\s*execPath\s*$/.test(call.args[0] || '');
    const second = String(call.args[1] || '').trim();
    const hasSutForm = /^\[\s*STUDIO_SUT_ENTRY\s*,\s*(['"])serve\1(?:\s*,|\s*\])/.test(second);
    if (firstIsNode && hasSutForm) return true;
  }
  return false;
}

function extractUsabilityLockfileIntegrity(lockText, version) {
  const lines = String(lockText || '').split(/\r?\n/);
  const entryLine = `  skill-family-usability@${version}:`;
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (lines[idx] !== entryLine) continue;
    for (let cursor = idx + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      if (!line.startsWith('    ')) break;
      const match = /integrity:\s*([^\s,}]+)/.exec(line);
      if (match) return match[1];
    }
  }
  return null;
}

export function verifyUsabilityLockfileIntegrity(repoRoot = DEFAULT_REPO_ROOT) {
  const rootReal = normalizeRepoRealSync(repoRoot);
  const expected = USABILITY_LOCKFILE_INTEGRITY;
  const lockAbs = path.resolve(rootReal, 'pnpm-lock.yaml');
  if (!isInsideRoot(rootReal, lockAbs)) {
    return { ok: false, skipped: false, expected, actual: null, failures: ['usability_lockfile_path_escape'] };
  }
  let stat;
  try {
    stat = lstatSync(lockAbs);
  } catch {
    return { ok: true, skipped: true, expected, actual: null, failures: [] };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ok: false, skipped: false, expected, actual: null, failures: ['usability_lockfile_unsafe_file'] };
  }
  let lockText;
  try {
    lockText = readFileSync(lockAbs, 'utf8');
  } catch {
    return { ok: false, skipped: false, expected, actual: null, failures: ['usability_lockfile_unreadable'] };
  }
  const actual = extractUsabilityLockfileIntegrity(lockText, USABILITY_EXACT_VERSION);
  if (!actual) {
    return { ok: false, skipped: false, expected, actual: null, failures: ['usability_lockfile_entry_missing'] };
  }
  if (actual !== expected) {
    return { ok: false, skipped: false, expected, actual, failures: ['usability_lockfile_integrity_mismatch'] };
  }
  return { ok: true, skipped: false, expected, actual, failures: [] };
}

export function staticAssertNoDynamicGateImports(repoRoot = DEFAULT_REPO_ROOT, { throwOnViolation = true } = {}) {
  const rootReal = normalizeRepoRealSync(repoRoot);
  const details = computeGateCodeDigestDetails(rootReal);
  const closureSet = new Set(details.closure);
  const violations = [];
  const lockfileCheck = verifyUsabilityLockfileIntegrity(rootReal);
  if (!lockfileCheck.ok) {
    for (const failure of lockfileCheck.failures) {
      violations.push({
        file: 'pnpm-lock.yaml',
        type: 'usability_lockfile_integrity',
        detail: `R4 锁文件完整性校验失败（fail-closed）：${failure}`,
        expected: lockfileCheck.expected,
        actual: lockfileCheck.actual,
      });
    }
  }
  for (const relPath of details.closure) {
    const absPath = path.resolve(rootReal, ...relPath.split('/'));
    const source = readFileSync(absPath, 'utf8');
    const stripped = stripJsComments(source);
    const masked = maskJsLiterals(source);
    scanForbiddenApis(relPath, stripped, masked, violations);
    validateImportSpecifiers({ relPath, source, rootReal, closureSet, violations });
    for (const call of extractChildProcessCalls(stripped, masked)) {
      validateChildScriptLiterals({ relPath, call, rootReal, closureSet, violations });
      if (call.fn === 'exec' || call.fn === 'execSync') {
        violations.push({ file: relPath, type: 'forbidden_exec', detail: `门禁闭包禁止使用 ${call.fn}()` });
        continue;
      }
      if (!isAllowedChildProcessCall({ relPath, call, source })) {
        violations.push({
          file: relPath,
          type: 'forbidden_child_process',
          detail: `门禁闭包禁止未登记的子进程调用：${call.fn}()`,
        });
      }
    }
  }
  if (violations.length > 0 && throwOnViolation) {
    throw new Error(`门禁静态断言失败：${JSON.stringify(violations)}`);
  }
  return { ok: violations.length === 0, violations, files: details.closure, sutEntry: details.sutEntry };
}
