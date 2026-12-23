// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// gateCodeDigest 相对 import 闭包与门禁根文件静态断言。

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  GATE_CODE_ROOT_FILES,
  GATE_PACKAGE_SCRIPT_KEYS,
  digestCanonical,
  sha256Hex,
} from './shared.mjs';

// ---------------------------------------------------------------------------
// 3. gateCodeDigest 与相对 import 闭包
// ---------------------------------------------------------------------------

export function stripJsComments(source) {
  const src = String(source || '');
  let out = '';
  let idx = 0;
  let quote = null;
  while (idx < src.length) {
    const ch = src[idx];
    const next = src[idx + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        idx += 2;
        continue;
      }
      if (ch === quote) quote = null;
      idx += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      idx += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      idx += 2;
      while (idx < src.length && src[idx] !== '\n') idx += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      idx += 2;
      while (idx < src.length && !(src[idx] === '*' && src[idx + 1] === '/')) idx += 1;
      idx += 2;
      continue;
    }
    out += ch;
    idx += 1;
  }
  return out;
}

export function extractRelativeImportSpecifiers(source) {
  const cleaned = stripJsComments(source);
  const specs = [];
  const keywordRe = /\b(?:import|export)\b/g;
  let match;
  while ((match = keywordRe.exec(cleaned))) {
    const start = match.index + match[0].length;
    const rest = cleaned.slice(start, start + 8000);
    if (/^\s*\(/.test(rest)) continue; // 动态 import()
    if (/^\s*\./.test(rest)) continue; // import.meta
    const decl = /^\s*(?:[^;'"]*?\bfrom\s+)?(['"])([^'"]+)\1/.exec(rest);
    if (!decl) continue;
    const specifier = decl[2];
    if (specifier === '.' || specifier.startsWith('./') || specifier.startsWith('../')) {
      specs.push(specifier);
    }
  }
  return [...new Set(specs)];
}

export function normalizeRepoRealSync(repoRoot) {
  const resolved = path.resolve(String(repoRoot || '.'));
  return existsSync(resolved) ? realpathSync(resolved) : resolved;
}

export function isInsideRoot(rootReal, targetAbs) {
  const rel = path.relative(rootReal, targetAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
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
  const fileRows = closure.map(relPath => {
    const absPath = path.resolve(rootReal, ...relPath.split('/'));
    const bytes = readFileSync(absPath);
    return {
      relPath,
      sha256: sha256Hex(bytes),
      entry: `${relPath}:${sha256Hex(bytes)}`,
    };
  });
  const pkgAbs = path.join(rootReal, 'package.json');
  if (!existsSync(pkgAbs)) throw new Error('仓库根缺少 package.json，无法计算 gateCodeDigest。');
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgAbs, 'utf8'));
  } catch (error) {
    throw new Error(`仓库根 package.json 解析失败：${error.message}`);
  }
  const packageScripts = {};
  for (const key of GATE_PACKAGE_SCRIPT_KEYS) {
    const value = pkg?.scripts?.[key];
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`仓库根 package.json 缺少 scripts["${key}"]，无法计算 gateCodeDigest。`);
    }
    packageScripts[key] = value;
  }
  const packageScriptsDigest = digestCanonical(packageScripts);
  const entries = [
    ...fileRows.map(row => row.entry),
    `package.json#scripts:${packageScriptsDigest}`,
  ].sort();
  const digest = sha256Hex(entries.join('\n'));
  return {
    digest,
    rootReal,
    closure,
    files: fileRows.map(({ relPath, sha256 }) => ({ relPath, sha256 })),
    packageScripts,
    packageScriptsDigest,
  };
}

export function computeGateCodeDigest(repoRoot = DEFAULT_REPO_ROOT) {
  return computeGateCodeDigestDetails(repoRoot).digest;
}

function extractChildProcessScriptLiterals(source) {
  const literals = [];
  const callRe = /\b(?:execFileSync|execFile|spawnSync|spawn|execSync|exec)\s*\(/g;
  let match;
  while ((match = callRe.exec(source))) {
    const openIdx = match.index + match[0].length - 1;
    let depth = 1;
    let idx = openIdx + 1;
    let quote = null;
    while (idx < source.length && depth > 0) {
      const ch = source[idx];
      if (quote) {
        if (ch === '\\') {
          idx += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      idx += 1;
    }
    const argsText = source.slice(openIdx + 1, Math.max(openIdx + 1, idx - 1));
    const strRe = /(['"`])([^'"`\n]+)\1/g;
    let strMatch;
    while ((strMatch = strRe.exec(argsText))) {
      const value = strMatch[2];
      if (/\.(?:mjs|js)$/i.test(value)
        && (value.startsWith('./') || value.startsWith('../') || value.startsWith('scripts/') || value.startsWith('packages/'))) {
        literals.push(value);
      }
    }
  }
  return literals;
}

function hasDynamicImportOutsideStrings(source) {
  const cleaned = stripJsComments(source);
  let idx = 0;
  let quote = null;
  while (idx < cleaned.length) {
    const ch = cleaned[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 2;
        continue;
      }
      if (ch === quote) quote = null;
      idx += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      idx += 1;
      continue;
    }
    if (ch === 'i' && cleaned.startsWith('import', idx)) {
      const before = idx > 0 ? cleaned[idx - 1] : '';
      if (!/[A-Za-z0-9_$.]/.test(before)) {
        let probe = idx + 'import'.length;
        while (probe < cleaned.length && /\s/.test(cleaned[probe])) probe += 1;
        if (cleaned[probe] === '(') return true;
      }
    }
    idx += 1;
  }
  return false;
}

export function staticAssertNoDynamicGateImports(repoRoot = DEFAULT_REPO_ROOT, { throwOnViolation = true } = {}) {
  const rootReal = normalizeRepoRealSync(repoRoot);
  const details = computeGateCodeDigestDetails(rootReal);
  const closureSet = new Set(details.closure);
  const violations = [];
  for (const relPath of GATE_CODE_ROOT_FILES) {
    const absPath = path.resolve(rootReal, ...relPath.split('/'));
    const cleaned = stripJsComments(readFileSync(absPath, 'utf8'));
    if (hasDynamicImportOutsideStrings(cleaned)) {
      violations.push({ file: relPath, type: 'dynamic_import', detail: '门禁根文件禁止使用动态 import()' });
    }
    for (const literal of extractChildProcessScriptLiterals(cleaned)) {
      let targetRel = null;
      if (literal.startsWith('./') || literal.startsWith('../')) {
        targetRel = path.posix.normalize(path.posix.join(path.posix.dirname(relPath), literal));
      } else {
        targetRel = path.posix.normalize(literal);
      }
      const absTarget = path.resolve(rootReal, ...targetRel.split('/'));
      if (!isInsideRoot(rootReal, absTarget) || !existsSync(absTarget)) continue;
      if (!closureSet.has(targetRel)) {
        violations.push({
          file: relPath,
          type: 'unregistered_repo_script',
          specifier: literal,
          resolved: targetRel,
          detail: '门禁根文件禁止拉起未登记进 gateCodeDigest 闭包的仓内脚本',
        });
      }
    }
  }
  if (violations.length > 0 && throwOnViolation) {
    throw new Error(`门禁静态断言失败：${JSON.stringify(violations)}`);
  }
  return { ok: violations.length === 0, violations, files: details.closure };
}
