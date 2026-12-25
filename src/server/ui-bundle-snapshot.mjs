// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-023
// @feature STU001
// @feature STU012
// @scenario S-017

/**
 * 实例级启动期前端静态闭包不可变内存快照 + 重启前零代码执行语法与 ESM 导出图预检：
 * - createStudioServer 启动时冻结完整浏览器闭包至实例级 Buffer Map，隔离自举改码半截写入对运行中控制面的破坏；
 * - POST /api/studio/runtime/restart 执行前零执行预检新磁盘语法（node --check）与相对 ESM 导出对齐，断裂即 409 UI_BUNDLE_BROKEN。
 */

import { execFile } from 'node:child_process';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { MIME_TYPES, PKG_SRC_DIR, SHARED_ASSET_MAP, UI_DIR, VENDOR_ASSET_MAP } from './http-security.mjs';

const execFileAsync = promisify(execFile);

const LEGACY_UI_MIRROR_FILES = new Set([
  'tri-shell-state.mjs',
  'daily-run-ui.mjs',
  'overview-ui.mjs',
  'focus-wizard-ui.mjs',
  'rich-content-sanitized-mount.mjs',
  'dom-preserve.mjs',
  'clean-shell-modules-ui.mjs',
]);

async function readRegularFileSafe(baseDir, targetAbs) {
  const safeAbs = await assertSafePathWithinBase(baseDir, targetAbs);
  const st = await lstat(safeAbs);
  if (st.isSymbolicLink() || !st.isFile()) return null;
  return readFile(safeAbs);
}

export async function captureUiBundleSnapshot({
  uiDir = UI_DIR,
  pkgSrcDir = PKG_SRC_DIR,
  vendorAssetMap = VENDOR_ASSET_MAP,
  sharedAssetMap = SHARED_ASSET_MAP,
} = {}) {
  const entries = new Map();
  let totalBytes = 0;

  const put = (routePath, bytes, type) => {
    if (!bytes) return;
    if (!entries.has(routePath)) {
      totalBytes += bytes.length;
    }
    entries.set(routePath, { bytes: Buffer.from(bytes), type });
  };

  const indexBytes = await readRegularFileSafe(uiDir, join(uiDir, 'index.html')).catch(() => null);
  if (indexBytes) {
    put('/', indexBytes, MIME_TYPES['.html']);
    put('/index.html', indexBytes, MIME_TYPES['.html']);
  }

  const cssBytes = await readRegularFileSafe(uiDir, join(uiDir, 'studio.css')).catch(() => null);
  if (cssBytes) {
    put('/assets/studio.css', cssBytes, MIME_TYPES['.css']);
  }

  const rootDirents = await readdir(uiDir, { withFileTypes: true }).catch(() => []);
  for (const d of rootDirents) {
    if (d.isSymbolicLink()) continue;
    if (d.isFile() && d.name.endsWith('.mjs')) {
      const bytes = await readRegularFileSafe(uiDir, join(uiDir, d.name)).catch(() => null);
      if (bytes) {
        put(`/assets/${d.name}`, bytes, MIME_TYPES['.mjs']);
        if (LEGACY_UI_MIRROR_FILES.has(d.name)) {
          put(`/ui/${d.name}`, bytes, MIME_TYPES['.mjs']);
        }
      }
    } else if (d.isDirectory()) {
      const subDir = join(uiDir, d.name);
      const subDirents = await readdir(subDir, { withFileTypes: true }).catch(() => []);
      for (const sd of subDirents) {
        if (sd.isSymbolicLink() || !sd.isFile() || !sd.name.endsWith('.mjs')) continue;
        const bytes = await readRegularFileSafe(uiDir, join(subDir, sd.name)).catch(() => null);
        if (bytes) {
          put(`/assets/${d.name}/${sd.name}`, bytes, MIME_TYPES['.mjs']);
          put(`/ui/${d.name}/${sd.name}`, bytes, MIME_TYPES['.mjs']);
        }
      }
    }
  }

  for (const topMod of ['graph-layout.mjs', 'human-semantic-summary.mjs', 'i18n.mjs']) {
    const bytes = await readRegularFileSafe(pkgSrcDir, join(pkgSrcDir, topMod)).catch(() => null);
    if (bytes) {
      put(`/${topMod}`, bytes, MIME_TYPES['.mjs']);
      put(`/assets/${topMod}`, bytes, MIME_TYPES['.mjs']);
    }
  }

  const i18nSubDir = join(pkgSrcDir, 'i18n');
  const i18nDirents = await readdir(i18nSubDir, { withFileTypes: true }).catch(() => []);
  for (const d of i18nDirents) {
    if (d.isSymbolicLink() || !d.isFile() || !d.name.endsWith('.mjs')) continue;
    const bytes = await readRegularFileSafe(i18nSubDir, join(i18nSubDir, d.name)).catch(() => null);
    if (bytes) {
      put(`/i18n/${d.name}`, bytes, MIME_TYPES['.mjs']);
      put(`/assets/i18n/${d.name}`, bytes, MIME_TYPES['.mjs']);
    }
  }

  const localesDir = join(pkgSrcDir, 'locales');
  const localeDirents = await readdir(localesDir, { withFileTypes: true }).catch(() => []);
  for (const ld of localeDirents) {
    if (ld.isSymbolicLink() || !ld.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(ld.name)) continue;
    const localeSubDir = join(localesDir, ld.name);
    const localeFiles = await readdir(localeSubDir, { withFileTypes: true }).catch(() => []);
    for (const lf of localeFiles) {
      if (lf.isSymbolicLink() || !lf.isFile() || !lf.name.endsWith('.mjs')) continue;
      const bytes = await readRegularFileSafe(localeSubDir, join(localeSubDir, lf.name)).catch(() => null);
      if (bytes) {
        put(`/locales/${ld.name}/${lf.name}`, bytes, MIME_TYPES['.mjs']);
        put(`/assets/locales/${ld.name}/${lf.name}`, bytes, MIME_TYPES['.mjs']);
      }
    }
  }

  const hssDir = join(pkgSrcDir, 'human-semantic-summary');
  const hssDirents = await readdir(hssDir, { withFileTypes: true }).catch(() => []);
  for (const hd of hssDirents) {
    if (hd.isSymbolicLink() || !hd.isFile() || !hd.name.endsWith('.mjs')) continue;
    const bytes = await readRegularFileSafe(hssDir, join(hssDir, hd.name)).catch(() => null);
    if (bytes) {
      put(`/human-semantic-summary/${hd.name}`, bytes, MIME_TYPES['.mjs']);
      put(`/assets/human-semantic-summary/${hd.name}`, bytes, MIME_TYPES['.mjs']);
    }
  }

  if (vendorAssetMap && typeof vendorAssetMap.entries === 'function') {
    for (const [routePath, vendor] of vendorAssetMap.entries()) {
      if (!vendor?.ok || !vendor?.file) continue;
      const bytes = await readFile(vendor.file).catch(() => null);
      if (bytes) {
        put(routePath, bytes, vendor.type || MIME_TYPES[extname(vendor.file)] || 'application/octet-stream');
      }
    }
  }

  if (sharedAssetMap && typeof sharedAssetMap.entries === 'function') {
    for (const [routePath, shared] of sharedAssetMap.entries()) {
      if (!shared?.ok || !shared?.file) continue;
      const bytes = await readFile(shared.file).catch(() => null);
      if (bytes) {
        put(routePath, bytes, shared.type || MIME_TYPES[extname(shared.file)] || 'application/octet-stream');
      }
    }
  }

  return {
    mode: 'frozen',
    createdAt: new Date().toISOString(),
    fileCount: entries.size,
    totalBytes,
    entries,
  };
}

function stripJsComments(source) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '\'') inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '`') inTemplate = false;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === '\'') inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;
    out += ch;
    i += 1;
  }
  return out;
}

function parseSpecifierList(rawList) {
  const items = [];
  for (const rawPart of String(rawList || '').split(',')) {
    const clean = rawPart.trim();
    if (!clean) continue;
    const m = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clean);
    if (m) items.push({ imported: m[1], local: m[2] });
    else if (/^[A-Za-z_$][\w$]*$/.test(clean)) items.push({ imported: clean, local: clean });
  }
  return items;
}

export function parseStaticEsmBindings(sourceText) {
  const code = stripJsComments(String(sourceText || ''));
  const imports = [];
  const namedExports = new Set();
  const reExports = [];
  const starExports = [];
  let hasDefaultExport = false;

  const importRe = /^\s*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm;
  let m;
  while ((m = importRe.exec(code)) !== null) {
    const clause = m[1].trim();
    const spec = m[2].trim();
    const entry = { spec, defaultImport: false, namespaceImport: false, named: [] };
    if (clause.startsWith('*')) {
      entry.namespaceImport = true;
    } else if (clause.startsWith('{')) {
      const inner = clause.replace(/^\{/, '').replace(/\}$/, '');
      entry.named = parseSpecifierList(inner).map(x => x.imported);
    } else {
      const braceIdx = clause.indexOf('{');
      if (braceIdx >= 0) {
        entry.defaultImport = true;
        const inner = clause.slice(braceIdx + 1, clause.lastIndexOf('}'));
        entry.named = parseSpecifierList(inner).map(x => x.imported);
      } else {
        entry.defaultImport = true;
      }
    }
    imports.push(entry);
  }

  const sideEffectRe = /^\s*import\s+['"]([^'"]+)['"]\s*;?/gm;
  while ((m = sideEffectRe.exec(code)) !== null) {
    imports.push({ spec: m[1].trim(), defaultImport: false, namespaceImport: false, named: [] });
  }

  const reExportNamedRe = /^\s*export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm;
  while ((m = reExportNamedRe.exec(code)) !== null) {
    const spec = m[2].trim();
    const items = parseSpecifierList(m[1]);
    for (const it of items) {
      if (it.local === 'default') hasDefaultExport = true;
      else namedExports.add(it.local);
    }
    reExports.push({ spec, items });
  }

  const reExportStarAsRe = /^\s*export\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?/gm;
  while ((m = reExportStarAsRe.exec(code)) !== null) {
    namedExports.add(m[1]);
    imports.push({ spec: m[2].trim(), defaultImport: false, namespaceImport: true, named: [] });
  }

  const reExportStarRe = /^\s*export\s+\*\s+from\s*['"]([^'"]+)['"]\s*;?/gm;
  while ((m = reExportStarRe.exec(code)) !== null) {
    starExports.push(m[1].trim());
  }

  const localExportListRe = /^\s*export\s*\{([\s\S]*?)\}\s*(?!from\b);?/gm;
  while ((m = localExportListRe.exec(code)) !== null) {
    for (const it of parseSpecifierList(m[1])) {
      if (it.local === 'default') hasDefaultExport = true;
      else namedExports.add(it.local);
    }
  }

  const declExportRe = /^\s*export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = declExportRe.exec(code)) !== null) {
    namedExports.add(m[1]);
  }

  if (/^\s*export\s+default\b/m.test(code)) {
    hasDefaultExport = true;
  }

  return { imports, namedExports, reExports, starExports, hasDefaultExport };
}

function resolveBrowserImportAbs(fromFileAbs, spec, { uiDir, pkgSrcDir }) {
  if (!spec) return null;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return resolve(dirname(fromFileAbs), spec);
  }
  if (spec.startsWith('/assets/vendor/')) return null;
  if (spec === '/i18n.mjs' || spec === '/assets/i18n.mjs') {
    return resolve(pkgSrcDir, 'i18n.mjs');
  }
  if (spec.startsWith('/i18n/')) {
    return resolve(pkgSrcDir, 'i18n', spec.slice('/i18n/'.length));
  }
  if (spec.startsWith('/assets/i18n/')) {
    return resolve(pkgSrcDir, 'i18n', spec.slice('/assets/i18n/'.length));
  }
  if (spec.startsWith('/locales/')) {
    return resolve(pkgSrcDir, 'locales', spec.slice('/locales/'.length));
  }
  if (spec.startsWith('/assets/locales/')) {
    return resolve(pkgSrcDir, 'locales', spec.slice('/assets/locales/'.length));
  }
  if (spec.startsWith('/assets/')) {
    const rest = spec.slice('/assets/'.length);
    if (rest === 'graph-layout.mjs' || rest === 'human-semantic-summary.mjs' || rest.startsWith('human-semantic-summary/')) {
      return resolve(pkgSrcDir, rest);
    }
    return resolve(uiDir, rest);
  }
  if (spec.startsWith('/ui/')) {
    return resolve(uiDir, spec.slice('/ui/'.length));
  }
  return null;
}

export async function preflightUiAndServerBundle({
  uiDir = UI_DIR,
  pkgSrcDir = PKG_SRC_DIR,
  pkgRootDir = resolve(PKG_SRC_DIR, '..'),
} = {}) {
  const issues = [];
  const parsedByAbs = new Map();
  const checkedSyntax = new Set();

  const relDisplay = (absPath) => {
    const rel = relative(pkgRootDir, absPath).split('\\').join('/');
    return rel.startsWith('..') ? posix.basename(absPath) : rel;
  };

  const verifySyntaxOnly = async (absPath, allowedBase) => {
    if (checkedSyntax.has(absPath)) return true;
    checkedSyntax.add(absPath);
    try {
      await assertSafePathWithinBase(allowedBase, absPath);
      const st = await lstat(absPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        issues.push({ file: relDisplay(absPath), kind: 'invalid_file', i18nKey: 'server.error.bundle_issue_invalid_file', i18nParams: {}, message: '目标文件缺失或为受禁符号链接。' });
        return false;
      }
    } catch {
      issues.push({ file: relDisplay(absPath), kind: 'missing_file', i18nKey: 'server.error.bundle_issue_missing_file', i18nParams: {}, message: '目标模块文件不存在或越界。' });
      return false;
    }
    try {
      await execFileAsync(process.execPath, ['--check', absPath], { timeout: 5000, maxBuffer: 256 * 1024 });
      return true;
    } catch (err) {
      const detail = String(err?.stderr || err?.message || 'SyntaxError').trim().split('\n').slice(0, 4).join(' | ');
      issues.push({ file: relDisplay(absPath), kind: 'syntax_error', i18nKey: 'server.error.bundle_issue_syntax_error', i18nParams: { detail }, message: detail });
      return false;
    }
  };

  // 1. 预检核心服务端与 CLI 入口语法
  await verifySyntaxOnly(join(pkgRootDir, 'bin', 'skill-family-studio.mjs'), pkgRootDir);
  await verifySyntaxOnly(join(pkgSrcDir, 'server.mjs'), pkgSrcDir);

  // 2. 从 index.html 提取模块入口并深度遍历浏览器静态 ESM 依赖图
  const indexAbs = join(uiDir, 'index.html');
  let indexHtml = '';
  try {
    const bytes = await readRegularFileSafe(uiDir, indexAbs);
    if (!bytes) throw new Error('index.html 缺失');
    indexHtml = bytes.toString('utf8');
  } catch {
    issues.push({ file: relDisplay(indexAbs), kind: 'missing_file', i18nKey: 'server.error.bundle_index_missing', i18nParams: {}, message: '无法读取前端入口 index.html。' });
    return { ok: false, code: 'UI_BUNDLE_BROKEN', checkedFiles: checkedSyntax.size, issues };
  }

  const queue = [];
  const moduleScriptRe = /<script\b[^>]*\btype\s*=\s*["']module["'][^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let sm;
  while ((sm = moduleScriptRe.exec(indexHtml)) !== null) {
    const resolved = resolveBrowserImportAbs(indexAbs, sm[1], { uiDir, pkgSrcDir });
    if (resolved) queue.push(resolved);
  }
  if (queue.length === 0) {
    queue.push(join(uiDir, 'app.mjs'));
  }

  const visited = new Set();
  while (queue.length > 0) {
    const curAbs = queue.shift();
    if (visited.has(curAbs)) continue;
    visited.add(curAbs);

    const syntaxOk = await verifySyntaxOnly(curAbs, pkgSrcDir);
    if (!syntaxOk) continue;

    const src = await readFile(curAbs, 'utf8').catch(() => '');
    const parsed = parseStaticEsmBindings(src);
    parsedByAbs.set(curAbs, parsed);

    const depSpecs = [
      ...parsed.imports.map(x => x.spec),
      ...parsed.reExports.map(x => x.spec),
      ...parsed.starExports,
    ];
    for (const spec of depSpecs) {
      const nextAbs = resolveBrowserImportAbs(curAbs, spec, { uiDir, pkgSrcDir });
      if (nextAbs && !visited.has(nextAbs)) {
        queue.push(nextAbs);
      }
    }
  }

  // 3. 解析含 export * from 的完整导出集（带循环保护）
  const exportCache = new Map();
  const resolveModuleExports = (modAbs, trail = new Set()) => {
    if (exportCache.has(modAbs)) return exportCache.get(modAbs);
    const parsed = parsedByAbs.get(modAbs);
    if (!parsed || trail.has(modAbs)) {
      return { named: new Set(), hasDefault: false };
    }
    const nextTrail = new Set(trail);
    nextTrail.add(modAbs);
    const named = new Set(parsed.namedExports);
    const hasDefault = Boolean(parsed.hasDefaultExport);
    for (const starSpec of parsed.starExports) {
      const depAbs = resolveBrowserImportAbs(modAbs, starSpec, { uiDir, pkgSrcDir });
      if (!depAbs) continue;
      const depExp = resolveModuleExports(depAbs, nextTrail);
      for (const n of depExp.named) named.add(n);
    }
    const res = { named, hasDefault };
    exportCache.set(modAbs, res);
    return res;
  };

  // 4. 校验每条相对导入与重导出在目标模块中真实存在
  for (const [modAbs, parsed] of parsedByAbs.entries()) {
    for (const imp of parsed.imports) {
      const targetAbs = resolveBrowserImportAbs(modAbs, imp.spec, { uiDir, pkgSrcDir });
      if (!targetAbs) continue;
      if (!parsedByAbs.has(targetAbs)) continue;
      const targetExp = resolveModuleExports(targetAbs);
      if (imp.defaultImport && !targetExp.hasDefault) {
        issues.push({
          file: relDisplay(modAbs),
          kind: 'missing_export',
          i18nKey: 'server.error.bundle_import_default',
          i18nParams: { spec: imp.spec },
          message: `从 "${imp.spec}" 导入 default 失败：目标模块未导出 default。`,
        });
      }
      for (const sym of imp.named) {
        if (!targetExp.named.has(sym)) {
          issues.push({
            file: relDisplay(modAbs),
            kind: 'missing_export',
            i18nKey: 'server.error.bundle_import_named',
            i18nParams: { spec: imp.spec, sym },
            message: `从 "${imp.spec}" 导入 "${sym}" 失败：目标模块未提供该具名导出。`,
          });
        }
      }
    }
    for (const reExp of parsed.reExports) {
      const targetAbs = resolveBrowserImportAbs(modAbs, reExp.spec, { uiDir, pkgSrcDir });
      if (!targetAbs || !parsedByAbs.has(targetAbs)) continue;
      const targetExp = resolveModuleExports(targetAbs);
      for (const item of reExp.items) {
        if (item.imported === 'default') {
          if (!targetExp.hasDefault) {
            issues.push({
              file: relDisplay(modAbs),
              kind: 'missing_export',
              i18nKey: 'server.error.bundle_reexport_default',
              i18nParams: { spec: reExp.spec },
              message: `从 "${reExp.spec}" 转发 default 失败：目标模块未导出 default。`,
            });
          }
        } else if (!targetExp.named.has(item.imported)) {
          issues.push({
            file: relDisplay(modAbs),
            kind: 'missing_export',
            i18nKey: 'server.error.bundle_reexport_named',
            i18nParams: { spec: reExp.spec, sym: item.imported },
            message: `从 "${reExp.spec}" 转发 "${item.imported}" 失败：目标模块未提供该具名导出。`,
          });
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    ...(issues.length > 0 ? { code: 'UI_BUNDLE_BROKEN' } : {}),
    checkedFiles: checkedSyntax.size,
    issues,
  };
}
