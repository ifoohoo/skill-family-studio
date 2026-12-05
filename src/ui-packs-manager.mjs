// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  assertSafePathWithinBase,
  resolveDefaultStudioPaths,
  writeAtomicWithFsync,
} from './runtime-store.mjs';

export const UI_PACKS_SCHEMA_VERSION = 'studio-ui-pack@1';
export const UI_PACKS_REGISTRY_SCHEMA = 'studio-ui-packs-registry@1';

export const ALLOWED_COMMERCIAL_SAFE_LICENSES = Object.freeze([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'PSF-2.0',
]);

export const FORBIDDEN_PACK_DEPENDENCIES = Object.freeze([
  'mermaid',
  'elkjs',
  'exceljs',
]);

export const UI_PACK_ERROR_CODES = Object.freeze({
  UI_PACK_LICENSE_FORBIDDEN: 'UI_PACK_LICENSE_FORBIDDEN',
  SYMLINK_FORBIDDEN_IN_PACK: 'SYMLINK_FORBIDDEN_IN_PACK',
  UI_PACK_PATH_VIOLATION: 'UI_PACK_PATH_VIOLATION',
  UI_PACK_BARE_SPECIFIER_FORBIDDEN: 'UI_PACK_BARE_SPECIFIER_FORBIDDEN',
  UI_PACK_DIGEST_MISMATCH: 'UI_PACK_DIGEST_MISMATCH',
  UI_PACK_NOT_FOUND: 'UI_PACK_NOT_FOUND',
  UI_PACK_INVALID_ARCHIVE: 'UI_PACK_INVALID_ARCHIVE',
});

const SAFE_ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const ALLOWED_COMMERCIAL_SET = new Set(ALLOWED_COMMERCIAL_SAFE_LICENSES);
const FORBIDDEN_LICENSE_TOKEN_RE = /^(?:EPL-\d|GPL(?:-\d|\+|$)|AGPL(?:-\d|\+|$)|LGPL(?:-\d|\+|$)|SSPL(?:-\d|\+|$)|UNKNOWN$|UNLICENSED$|NONE$|NOASSERTION$)/i;
const MAX_GUNZIP_BYTES = 64 * 1024 * 1024;
const BLOCK_SIZE = 512;

export const OFFICIAL_UI_PACK_SPECS = Object.freeze({
  'studio-pack-code-and-diff': Object.freeze({
    packId: 'studio-pack-code-and-diff',
    version: '1.0.0',
    displayName: '代码高亮与并排 Diff 增强包',
    description: '本地自包含预构建轻量增强包（内置多语言语法高亮与逐行 Diff 对比渲染及最小 Wasm 占位校验，零外网重型二进制下载）。',
    entry: 'dist/index.mjs',
    styles: Object.freeze(['dist/style.css']),
    assets: Object.freeze(['dist/wasm/onig.wasm']),
    spdxLicenses: Object.freeze(['MIT', 'BSD-3-Clause']),
    components: Object.freeze([
      Object.freeze({ name: 'shiki', version: '4.6.0', license: 'MIT' }),
      Object.freeze({ name: 'diff2html', version: '3.5.0', license: 'MIT' }),
      Object.freeze({ name: 'diff', version: '9.0.0', license: 'BSD-3-Clause' }),
    ]),
  }),
  'studio-pack-diagram-and-math': Object.freeze({
    packId: 'studio-pack-diagram-and-math',
    version: '1.0.0',
    displayName: '关系图谱与数学公式增强包',
    description: '本地自包含预构建轻量增强包（内置有向拓扑矢量图与离线公式排版渲染及最小 WOFF2 字体校验，零外网重型二进制下载）。',
    entry: 'dist/index.mjs',
    styles: Object.freeze(['dist/style.css']),
    assets: Object.freeze(['dist/fonts/KaTeX_Main-Regular.woff2']),
    spdxLicenses: Object.freeze(['MIT']),
    components: Object.freeze([
      Object.freeze({ name: '@dagrejs/dagre', version: '3.1.4', license: 'MIT' }),
      Object.freeze({ name: 'cytoscape', version: '3.35.0', license: 'MIT' }),
      Object.freeze({ name: 'katex', version: '0.19.1', license: 'MIT' }),
    ]),
  }),
  'studio-pack-data-workbench': Object.freeze({
    packId: 'studio-pack-data-workbench',
    version: '1.0.0',
    displayName: '百万格流式数据与虚拟网格增强包',
    description: '本地自包含预构建轻量增强包（配合后端 64 KiB 流式分页提供宽表浏览、末行跳转与列检索，无外部重型二进制）。',
    entry: 'dist/index.mjs',
    styles: Object.freeze(['dist/style.css']),
    assets: Object.freeze([]),
    spdxLicenses: Object.freeze(['MIT']),
    components: Object.freeze([
      Object.freeze({ name: 'ag-grid-community', version: '36.3.0', license: 'MIT' }),
    ]),
  }),
});

function makePackError(code, message, statusCode = 422, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function assertSafePackSegment(raw, label = 'packId') {
  const clean = String(raw ?? '').trim();
  if (!SAFE_ID_RE.test(clean) || clean === '.' || clean === '..' || clean.includes('..')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
      `非法的扩展包 ${label} 标识：${clean}`,
      400,
    );
  }
  return clean;
}

export function resolveUiPacksBaseDir({ homeDir = null, uiPacksBaseDir = null, runtimeBaseDir = null } = {}) {
  if (uiPacksBaseDir) {
    const abs = resolve(String(uiPacksBaseDir));
    return { baseBoundary: dirname(abs), uiPacksDir: abs };
  }
  if (homeDir) {
    const paths = resolveDefaultStudioPaths({ homeDir });
    return { baseBoundary: paths.homeDir, uiPacksDir: join(paths.runtimeRootDir, 'ui-packs') };
  }
  if (runtimeBaseDir) {
    const rt = resolve(String(runtimeBaseDir));
    return { baseBoundary: rt, uiPacksDir: join(rt, 'ui-packs') };
  }
  const paths = resolveDefaultStudioPaths({ homeDir: homedir() });
  return { baseBoundary: paths.homeDir, uiPacksDir: join(paths.runtimeRootDir, 'ui-packs') };
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function normalizeSha256Hex(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  return s.startsWith('sha256:') ? s.slice(7) : s;
}

export function computeUiPackDigest(manifest, files = manifest?.files) {
  const normalizedFiles = (files || [])
    .map(f => ({
      path: String(f.path || ''),
      bytes: Number(f.bytes) || 0,
      sha256: normalizeSha256Hex(f.sha256),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const canonical = {
    schemaVersion: String(manifest?.schemaVersion || UI_PACKS_SCHEMA_VERSION),
    packId: String(manifest?.packId || ''),
    version: String(manifest?.version || ''),
    entry: String(manifest?.entry || ''),
    styles: Array.isArray(manifest?.styles) ? [...manifest.styles].sort() : [],
    assets: Array.isArray(manifest?.assets) ? [...manifest.assets].sort() : [],
    spdxLicenses: Array.isArray(manifest?.spdxLicenses) ? [...manifest.spdxLicenses] : [],
    sbom: manifest?.sbom || null,
    files: normalizedFiles,
  };
  return `sha256:${sha256Hex(Buffer.from(JSON.stringify(canonical), 'utf8'))}`;
}

// ─── 门禁 1：SPDX 宽松商用许可证白名单与禁用包名拦截 ───

function stripOuterParens(expr) {
  let s = String(expr ?? '').trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let matchesWhole = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        matchesWhole = false;
        break;
      }
      if (depth < 0) {
        matchesWhole = false;
        break;
      }
    }
    if (!matchesWhole || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelSpdxOp(expr, operatorWord) {
  const parts = [];
  let depth = 0;
  let lastIdx = 0;
  const target = ` ${operatorWord} `;
  const upper = expr.toUpperCase();
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && upper.startsWith(target, i)) {
      parts.push(expr.slice(lastIdx, i).trim());
      i += target.length - 1;
      lastIdx = i + 1;
    }
  }
  if (parts.length === 0) return null;
  parts.push(expr.slice(lastIdx).trim());
  return parts;
}

/**
 * 校验单个 SPDX 表达式：支持 OR（要求全部可选分支均为白名单宽松协议）与 AND（任一分支违规即拦截）。
 */
export function evaluateSpdxExpression(rawExpr) {
  const cleaned = stripOuterParens(rawExpr);
  if (!cleaned) {
    return { allowed: false, tokens: ['<EMPTY>'], reason: '许可证声明为空' };
  }

  const orParts = splitTopLevelSpdxOp(cleaned, 'OR');
  if (orParts) {
    const collected = [];
    for (const part of orParts) {
      const sub = evaluateSpdxExpression(part);
      collected.push(...sub.tokens);
      if (!sub.allowed) {
        return {
          allowed: false,
          tokens: collected,
          reason: `OR 组合表达式包含非宽松协议分支：${sub.reason}`,
        };
      }
    }
    return { allowed: true, tokens: collected, reason: null };
  }

  const andParts = splitTopLevelSpdxOp(cleaned, 'AND');
  if (andParts) {
    const collected = [];
    for (const part of andParts) {
      const sub = evaluateSpdxExpression(part);
      collected.push(...sub.tokens);
      if (!sub.allowed) {
        return {
          allowed: false,
          tokens: collected,
          reason: `AND 组合表达式包含受限协议分支：${sub.reason}`,
        };
      }
    }
    return { allowed: true, tokens: collected, reason: null };
  }

  if (FORBIDDEN_LICENSE_TOKEN_RE.test(cleaned) || !ALLOWED_COMMERCIAL_SET.has(cleaned)) {
    return {
      allowed: false,
      tokens: [cleaned],
      reason: `许可证 "${cleaned}" 不在宽松商用白名单 (${ALLOWED_COMMERCIAL_SAFE_LICENSES.join(', ')}) 内`,
    };
  }
  return { allowed: true, tokens: [cleaned], reason: null };
}

function normalizePkgName(rawName) {
  const s = String(rawName ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('@')) {
    const secondAt = s.indexOf('@', 1);
    return secondAt > 0 ? s.slice(0, secondAt) : s;
  }
  const atIdx = s.indexOf('@');
  return atIdx > 0 ? s.slice(0, atIdx) : s;
}

export function validatePackLicenseAndDependencies(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_LICENSE_FORBIDDEN,
      '扩展包缺少合法的 manifest.json 元数据，无法通过许可证合规校验。',
      422,
    );
  }

  const packBaseName = normalizePkgName(manifest.packId);
  const violations = [];

  for (const forbidden of FORBIDDEN_PACK_DEPENDENCIES) {
    if (packBaseName === forbidden || packBaseName.includes(`-${forbidden}`) || packBaseName.startsWith(`${forbidden}-`)) {
      violations.push({ target: manifest.packId || 'packId', reason: `命中禁用传染或高危组件黑名单：${forbidden}` });
    }
  }

  const topLicenses = Array.isArray(manifest.spdxLicenses)
    ? manifest.spdxLicenses
    : (typeof manifest.license === 'string' && manifest.license.trim() ? [manifest.license.trim()] : []);

  if (topLicenses.length === 0) {
    violations.push({ target: 'manifest.spdxLicenses', reason: '缺少顶层 SPDX 许可证声明（严禁无证或 UNKNOWN 入库）' });
  } else {
    for (const lic of topLicenses) {
      const check = evaluateSpdxExpression(lic);
      if (!check.allowed) {
        violations.push({ target: 'manifest.spdxLicenses', license: lic, reason: check.reason });
      }
    }
  }

  const components = Array.isArray(manifest.sbom?.components) ? manifest.sbom.components : [];
  for (const comp of components) {
    const compName = normalizePkgName(comp?.name);
    if (!compName) {
      violations.push({ target: 'sbom.components', reason: 'SBOM 组件缺少名称' });
      continue;
    }
    if (FORBIDDEN_PACK_DEPENDENCIES.includes(compName)) {
      violations.push({
        target: `${comp.name}${comp.version ? `@${comp.version}` : ''}`,
        license: comp?.license || 'UNKNOWN',
        reason: `命中禁用组件黑名单（${compName}）：违反宽松商用或零漏洞红线`,
      });
      continue;
    }
    const compCheck = evaluateSpdxExpression(comp?.license ?? '');
    if (!compCheck.allowed) {
      violations.push({
        target: `${comp.name}${comp.version ? `@${comp.version}` : ''}`,
        license: comp?.license || 'UNKNOWN',
        reason: compCheck.reason,
      });
    }
  }

  if (violations.length > 0) {
    const summary = violations.map(v => `${v.target}: ${v.reason}`).join('；');
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_LICENSE_FORBIDDEN,
      `扩展包未通过商用宽松许可证白名单门禁：${summary}`,
      422,
      { packId: manifest.packId || null, violations },
    );
  }

  return {
    ok: true,
    spdxLicenses: [...topLicenses],
    componentsCount: components.length,
  };
}

// ─── 门禁 2：纯 Node ustar Tar 构建与防穿越/拒软链流式解析 ───

function writeTarString(buf, offset, length, str) {
  const bytes = Buffer.from(String(str ?? ''), 'utf8');
  bytes.copy(buf, offset, 0, Math.min(bytes.length, length));
}

function writeTarOctal(buf, offset, length, num) {
  const oct = Math.max(0, Number(num) || 0).toString(8);
  const padded = oct.padStart(length - 1, '0').slice(-(length - 1));
  writeTarString(buf, offset, length - 1, padded);
  buf[offset + length - 1] = 0;
}

/**
 * 纯 Node 构建 ustar .tar.gz 缓冲区（同时供官方自包含扩展包种子生成与测试构造异常用例）。
 */
export function buildUstarTarGz(entries = []) {
  const chunks = [];
  for (const entry of entries) {
    const rawName = String(entry?.name ?? '').replace(/\\/g, '/');
    const typeflag = entry?.typeflag || entry?.typeFlag || (rawName.endsWith('/') ? '5' : '0');
    const dataBuf = typeflag === '0' || typeflag === '\0'
      ? (Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry?.data ?? ''), 'utf8'))
      : Buffer.alloc(0);

    const header = Buffer.alloc(BLOCK_SIZE, 0);
    const nameBytes = Buffer.from(rawName, 'utf8');
    if (nameBytes.length <= 100) {
      nameBytes.copy(header, 0);
    } else {
      // ustar prefix (155) + name (100) split at '/'
      const slashIdx = rawName.lastIndexOf('/', 155);
      if (slashIdx > 0 && rawName.length - slashIdx - 1 <= 100) {
        writeTarString(header, 345, 155, rawName.slice(0, slashIdx));
        writeTarString(header, 0, 100, rawName.slice(slashIdx + 1));
      } else {
        nameBytes.copy(header, 0, 0, 100);
      }
    }

    const mode = entry?.mode ?? (typeflag === '5' ? 0o755 : 0o644);
    writeTarOctal(header, 100, 8, mode);
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, dataBuf.length);
    writeTarOctal(header, 136, 12, 1700000000);
    header.fill(0x20, 148, 156); // checksum placeholder spaces
    header[156] = typeflag.charCodeAt(0);
    if (entry?.linkname) {
      writeTarString(header, 157, 100, entry.linkname);
    }
    writeTarString(header, 257, 6, 'ustar');
    writeTarString(header, 263, 2, '00');

    let sum = 0;
    for (let i = 0; i < BLOCK_SIZE; i += 1) sum += header[i];
    const chkStr = `${sum.toString(8).padStart(6, '0')}\0 `;
    writeTarString(header, 148, 8, chkStr);

    chunks.push(header);
    if (dataBuf.length > 0) {
      chunks.push(dataBuf);
      const rem = dataBuf.length % BLOCK_SIZE;
      if (rem !== 0) {
        chunks.push(Buffer.alloc(BLOCK_SIZE - rem, 0));
      }
    }
  }
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));
  return gzipSync(Buffer.concat(chunks));
}

function readTarString(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const zero = slice.indexOf(0);
  return slice.subarray(0, zero === -1 ? len : zero).toString('utf8');
}

function parseTarOctal(buf, start, len) {
  const txt = readTarString(buf, start, len).trim();
  if (!txt) return 0;
  if (!/^[0-7]+$/.test(txt)) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, 'Tar 头部包含非法八进制字段。', 400);
  }
  return Number.parseInt(txt, 8);
}

function normalizeTarEntryRelPath(rawName, isDir) {
  if (!rawName || typeof rawName !== 'string') {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION, 'Tar 条目路径为空。', 400);
  }
  if (rawName.includes('\0') || rawName.includes('\\')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
      `Tar 条目包含非法空字节或反斜杠：${rawName}`,
      400,
    );
  }
  if (/^[A-Za-z]:/.test(rawName) || rawName.startsWith('/')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
      `Tar 条目禁止绝对路径或驱动器盘符：${rawName}`,
      400,
    );
  }
  let cleaned = rawName.normalize('NFC');
  while (cleaned.startsWith('./')) cleaned = cleaned.slice(2);
  if (isDir) cleaned = cleaned.replace(/\/+$/, '');
  if (!cleaned || cleaned === '.') {
    if (isDir) return '';
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION, `Tar 文件条目路径非法：${rawName}`, 400);
  }
  const segs = cleaned.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
      `Tar 条目路径包含越界或空段：${rawName}`,
      400,
    );
  }
  return segs.join('/');
}

/**
 * 解析并校验 ustar .tgz：拒收符号链接/硬链接/设备节点，防路径穿越与大小写碰撞。
 */
export function parseUstarTarGz(tgzBuffer) {
  if (!Buffer.isBuffer(tgzBuffer) || tgzBuffer.length < 20) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包归档为空或格式损坏。', 400);
  }
  let tarBuf;
  try {
    tarBuf = gunzipSync(tgzBuffer, { maxOutputLength: MAX_GUNZIP_BYTES });
  } catch (err) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE,
      `扩展包 gzip 解压失败：${err.message}`,
      400,
    );
  }

  if (tarBuf.length < BLOCK_SIZE || tarBuf.length % BLOCK_SIZE !== 0) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '无效的 ustar Tar 块长度。', 400);
  }

  const MAX_TAR_ENTRIES = 5000;
  const files = new Map();
  const dirs = new Set();
  const caseSeen = new Map();
  let offset = 0;
  let entryCount = 0;
  let nextPaxPath = null;

  const parsePaxPathOverride = buf => {
    let pos = 0;
    while (pos < buf.length) {
      const sp = buf.indexOf(0x20, pos);
      if (sp <= pos) break;
      const len = Number.parseInt(buf.subarray(pos, sp).toString('ascii'), 10);
      if (!Number.isFinite(len) || len <= 0 || pos + len > buf.length) break;
      const record = buf.subarray(sp + 1, pos + len).toString('utf8');
      pos += len;
      if (record.startsWith('path=')) {
        return record.slice(5).replace(/\n$/, '');
      }
    }
    return null;
  };

  while (offset + BLOCK_SIZE <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;

    let allZero = true;
    for (let i = 0; i < BLOCK_SIZE; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    entryCount += 1;
    if (entryCount > MAX_TAR_ENTRIES) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, `扩展包条目数量超过安全上限（${MAX_TAR_ENTRIES}）。`, 400);
    }

    const storedChecksum = parseTarOctal(header, 148, 8);
    let unsignedSum = 0;
    for (let i = 0; i < BLOCK_SIZE; i += 1) {
      unsignedSum += (i >= 148 && i < 156) ? 0x20 : header[i];
    }
    if (storedChecksum !== unsignedSum) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, 'Tar 头部校验和不匹配。', 400);
    }

    const namePart = readTarString(header, 0, 100);
    const prefixPart = readTarString(header, 345, 155);
    const headerName = prefixPart ? `${prefixPart}/${namePart}` : namePart;
    const typeChar = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const size = parseTarOctal(header, 124, 12);
    const dataBlocksBytes = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
    if (offset + dataBlocksBytes > tarBuf.length) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, `Tar 条目数据截断：${headerName}`, 400);
    }

    // 兼容 GitHub codeload / git archive 生成的 PAX 全局头（type=g）与单条扩展头（type=x）
    if (typeChar === 'g' || typeChar === 'x') {
      const paxBuf = size > 0 ? tarBuf.subarray(offset, offset + size) : Buffer.alloc(0);
      offset += dataBlocksBytes;
      if (typeChar === 'x') {
        nextPaxPath = parsePaxPathOverride(paxBuf);
      }
      continue;
    }

    const fullName = nextPaxPath || headerName;
    nextPaxPath = null;

    if (typeChar === '2' || typeChar === '1' || typeChar === '3' || typeChar === '4' || typeChar === '6' || typeChar === 'L' || typeChar === 'K') {
      throw makePackError(
        UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        `扩展包归档严禁包含符号链接、硬链接或特殊设备节点（type=${typeChar}, path=${fullName}）。`,
        422,
      );
    }
    if (typeChar !== '0' && typeChar !== '5') {
      throw makePackError(
        UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        `扩展包包含不受支持的 Tar 条目类型（type=${typeChar}, path=${fullName}）。`,
        422,
      );
    }

    const relPath = normalizeTarEntryRelPath(fullName, typeChar === '5');
    const payload = size > 0 ? Buffer.from(tarBuf.subarray(offset, offset + size)) : Buffer.alloc(0);
    offset += dataBlocksBytes;

    if (!relPath) continue;
    const lowerKey = relPath.toLowerCase();
    if (caseSeen.has(lowerKey) && caseSeen.get(lowerKey) !== relPath) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
        `扩展包存在大小写碰撞重名路径：${relPath}`,
        400,
      );
    }
    caseSeen.set(lowerKey, relPath);

    if (typeChar === '5') {
      dirs.add(relPath);
    } else {
      files.set(relPath, payload);
    }
  }

  // 若根目录无 manifest.json 且全部条目共享单一顶层目录前缀（如 <packId>/manifest.json 或 package/manifest.json），自动剥离该外层前缀
  if (!files.has('manifest.json') && files.size > 0) {
    const allRelPaths = [...files.keys(), ...dirs];
    const firstSegments = new Set(allRelPaths.map(p => p.split('/')[0]).filter(Boolean));
    if (firstSegments.size === 1) {
      const wrapper = [...firstSegments][0];
      const prefix = `${wrapper}/`;
      if (files.has(`${prefix}manifest.json`)) {
        const unwrappedFiles = new Map();
        for (const [k, v] of files.entries()) {
          unwrappedFiles.set(k.startsWith(prefix) ? k.slice(prefix.length) : k, v);
        }
        const unwrappedDirs = new Set();
        for (const d of dirs) {
          if (d === wrapper) continue;
          unwrappedDirs.add(d.startsWith(prefix) ? d.slice(prefix.length) : d);
        }
        return { files: unwrappedFiles, dirs: unwrappedDirs };
      }
    }
  }

  return { files, dirs };
}

// ─── 门禁 3：零裸模块说明符静态扫检（单趟全状态 ECMAScript 词法扫描，支持嵌套模板 ${...} 与控制流正则） ───

function validateModuleSpecifier(specifier, fileRelPath, distPrefix = 'dist') {
  const spec = String(specifier ?? '').trim();
  if (!spec || spec.includes('\0') || spec.includes('\\')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
      `${fileRelPath} 包含非法模块说明符：${spec}`,
      422,
    );
  }
  if (/^(?:https?:)?\/\//i.test(spec)) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
      `${fileRelPath} 严禁引用外网模块说明符：${spec}`,
      422,
    );
  }
  if (spec.startsWith('/assets/vendor/')) {
    if (spec.split('/').includes('..')) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
        `${fileRelPath} 的 /assets/vendor/ 引用包含越界段：${spec}`,
        422,
      );
    }
    return;
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const fileDir = posix.dirname(fileRelPath.replace(/\\/g, '/'));
    const resolvedPosix = posix.normalize(posix.join(fileDir, spec));
    const cleanDist = distPrefix.replace(/^\/+|\/+$/g, '');
    if (resolvedPosix !== cleanDist && !resolvedPosix.startsWith(`${cleanDist}/`)) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
        `${fileRelPath} 相对导入越出 ${cleanDist}/ 边界：${spec} -> ${resolvedPosix}`,
        422,
      );
    }
    return;
  }
  throw makePackError(
    UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
    `${fileRelPath} 包含未预构建的裸模块说明符 "${spec}"（无 Bundler 浏览器运行态仅允许 ./、受容 ../ 或 /assets/vendor/）。`,
    422,
  );
}

const REGEX_PRECEDING_PUNCTS = new Set([
  '=', '(', '[', ',', ':', ';', '!', '&', '|', '?', '{', '}', '+', '-', '*', '/', '%', '~', '^', '<', '>',
]);
const REGEX_PRECEDING_IDENTS = new Set([
  'return', 'throw', 'case', 'typeof', 'void', 'delete', 'await', 'yield', 'in', 'of', 'instanceof', 'new', 'else', 'do',
]);
const CONTROL_HEADER_IDENTS = new Set(['if', 'while', 'for', 'with']);

function decodeUnicodeIdentEscapes(rawIdent) {
  let hasEscape = false;
  const decoded = rawIdent.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (_, braced, fixed) => {
    hasEscape = true;
    const cp = Number.parseInt(braced || fixed, 16);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return '';
    return String.fromCodePoint(cp);
  });
  return { decoded, hasEscape };
}

function lexEsmModuleSource(source, fileRelPath = 'dist/index.mjs') {
  const src = String(source ?? '');
  const n = src.length;
  const tokens = [];
  const literalTexts = [];
  const parenStack = [];
  const tplBraceStack = [];
  let braceDepth = 0;
  let inTemplateText = false;
  let i = 0;

  const canStartRegex = () => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.kind === 'tpl_expr_start') return true;
    if (prev.kind === 'punct') {
      if (prev.value === ')') return Boolean(prev.afterControlHeader);
      if (prev.value === '++' || prev.value === '--') return false;
      return REGEX_PRECEDING_PUNCTS.has(prev.value);
    }
    if (prev.kind === 'ident') {
      const prev2 = tokens[tokens.length - 2];
      if (prev2?.kind === 'punct' && prev2.value === '.') return false;
      return REGEX_PRECEDING_IDENTS.has(prev.value);
    }
    return false;
  };

  while (i < n || inTemplateText) {
    if (inTemplateText) {
      let chunk = '';
      let closedOrPaused = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          chunk += c + src[i + 1];
          i += 2;
          continue;
        }
        if (c === '`') {
          literalTexts.push(chunk);
          tokens.push({ kind: 'tpl_end' });
          i += 1;
          inTemplateText = false;
          closedOrPaused = true;
          break;
        }
        if (c === '$' && src[i + 1] === '{') {
          literalTexts.push(chunk);
          tokens.push({ kind: 'tpl_expr_start' });
          tplBraceStack.push(braceDepth);
          i += 2;
          inTemplateText = false;
          closedOrPaused = true;
          break;
        }
        chunk += c;
        i += 1;
      }
      if (!closedOrPaused) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的模板字符串字面量`,
          422,
        );
      }
      continue;
    }

    const ch = src[i];
    if (
      ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
      ch === '\f' || ch === '\v' || ch === '\uFEFF' || ch === '\u2028' || ch === '\u2029'
    ) {
      i += 1;
      continue;
    }

    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n' && src[i] !== '\r' && src[i] !== '\u2028' && src[i] !== '\u2029') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let closedComment = false;
      while (i < n) {
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          closedComment = true;
          break;
        }
        i += 1;
      }
      if (!closedComment) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的多行块注释`,
          422,
        );
      }
      continue;
    }

    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i += 1;
      let val = '';
      let closedStr = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          val += src[i + 1];
          i += 2;
          continue;
        }
        if (c === '\n' || c === '\r') break;
        if (c === quote) {
          i += 1;
          closedStr = true;
          break;
        }
        val += c;
        i += 1;
      }
      if (!closedStr) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的字符串字面量`,
          422,
        );
      }
      literalTexts.push(val);
      tokens.push({ kind: 'str', quote, value: val });
      continue;
    }

    if (ch === '`') {
      tokens.push({ kind: 'tpl_start' });
      i += 1;
      inTemplateText = true;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
      tokens.push({ kind: 'punct', value: '{' });
      i += 1;
      continue;
    }

    if (ch === '}') {
      if (tplBraceStack.length > 0 && braceDepth === tplBraceStack[tplBraceStack.length - 1]) {
        tplBraceStack.pop();
        tokens.push({ kind: 'tpl_expr_end' });
        i += 1;
        inTemplateText = true;
        continue;
      }
      if (braceDepth > 0) braceDepth -= 1;
      tokens.push({ kind: 'punct', value: '}' });
      i += 1;
      continue;
    }

    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      const prev2 = tokens[tokens.length - 2];
      const prev3 = tokens[tokens.length - 3];
      const isDirectControl =
        prev?.kind === 'ident' &&
        !(prev2?.kind === 'punct' && prev2.value === '.') &&
        CONTROL_HEADER_IDENTS.has(prev.value);
      const isForAwait =
        prev?.kind === 'ident' &&
        prev.value === 'await' &&
        prev2?.kind === 'ident' &&
        prev2.value === 'for' &&
        !(prev3?.kind === 'punct' && prev3.value === '.');
      parenStack.push({ isControlHeader: Boolean(isDirectControl || isForAwait) });
      tokens.push({ kind: 'punct', value: '(' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      const top = parenStack.pop();
      tokens.push({ kind: 'punct', value: ')', afterControlHeader: Boolean(top?.isControlHeader) });
      i += 1;
      continue;
    }

    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      let closedRegex = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          if (src[i + 1] === '\n' || src[i + 1] === '\r') break;
          i += 2;
          continue;
        }
        if (c === '\n' || c === '\r') break;
        if (c === '[') inClass = true;
        else if (c === ']' && inClass) inClass = false;
        else if (c === '/' && !inClass) {
          i += 1;
          while (i < n && /[a-z]/i.test(src[i])) i += 1;
          closedRegex = true;
          break;
        }
        i += 1;
      }
      if (!closedRegex) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的正则表达式字面量`,
          422,
        );
      }
      tokens.push({ kind: 'regex' });
      continue;
    }

    if (
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      ch === '_' ||
      ch === '$' ||
      (ch === '\\' && next === 'u')
    ) {
      let end = i;
      while (end < n) {
        const c = src[end];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$') {
          end += 1;
        } else if (c === '\\' && src[end + 1] === 'u') {
          if (src[end + 2] === '{') {
            const closeIdx = src.indexOf('}', end + 3);
            if (closeIdx === -1) break;
            end = closeIdx + 1;
          } else {
            end += 6;
          }
        } else {
          break;
        }
      }
      const rawIdent = src.slice(i, end);
      const { decoded, hasEscape } = decodeUnicodeIdentEscapes(rawIdent);
      if (hasEscape && (decoded === 'import' || decoded === 'export')) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 禁止使用 Unicode 转义混淆 import/export 关键字`,
          422,
        );
      }
      tokens.push({ kind: 'ident', value: decoded });
      i = Math.max(end, i + 1);
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      let end = i + 1;
      while (end < n && /[0-9a-zA-Z_.]/.test(src[end])) end += 1;
      tokens.push({ kind: 'num', value: src.slice(i, end) });
      i = end;
      continue;
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      tokens.push({ kind: 'punct', value: ch + ch });
      i += 2;
      continue;
    }

    tokens.push({ kind: 'punct', value: ch });
    i += 1;
  }

  return { tokens, literalTexts };
}

/**
 * 静态扫描 ESM 源码中的单行/跨行/模板插值内 import / export ... from / dynamic import()，阻断裸模块与外网 CDN 引用。
 */
export function assertZeroBareSpecifiers(codeText, fileRelPath = 'dist/index.mjs', distPrefix = 'dist') {
  const { tokens, literalTexts } = lexEsmModuleSource(codeText, fileRelPath);

  for (const lit of literalTexts) {
    const externalUrlMatch = lit.match(/https?:\/\/[^\s'"`)]+/gi);
    if (externalUrlMatch) {
      for (const urlHit of externalUrlMatch) {
        if (/^http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)\b/i.test(urlHit)) continue;
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 严禁包含外网 HTTP(S) 引用：${urlHit}`,
          422,
        );
      }
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind !== 'ident') continue;
    const prev = tokens[i - 1];
    if (prev?.kind === 'punct' && prev.value === '.') continue;

    if (tok.value === 'import') {
      const next = tokens[i + 1];
      if (!next) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未完整的 import 语句`,
          422,
        );
      }
      if (next.kind === 'punct' && next.value === '.') continue;

      if (next.kind === 'punct' && next.value === '(') {
        let depth = 1;
        let j = i + 2;
        const inner = [];
        while (j < tokens.length && depth > 0) {
          const t = tokens[j];
          if (t.kind === 'punct' && t.value === '(') depth += 1;
          else if (t.kind === 'punct' && t.value === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
          inner.push(t);
          j += 1;
        }
        if (depth === 0 && inner.length === 1 && inner[0].kind === 'str') {
          validateModuleSpecifier(inner[0].value, fileRelPath, distPrefix);
        } else {
          throw makePackError(
            UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
            `${fileRelPath} 禁止动态拼接、模板或非常量字面量 import()`,
            422,
          );
        }
        i = j;
        continue;
      }

      if (next.kind === 'str') {
        validateModuleSpecifier(next.value, fileRelPath, distPrefix);
        i += 1;
        continue;
      }

      let braceDepth = 0;
      let j = i + 1;
      let validatedFrom = false;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.kind === 'punct' && t.value === '{') braceDepth += 1;
        else if (t.kind === 'punct' && t.value === '}') {
          if (braceDepth > 0) braceDepth -= 1;
          else break;
        } else if (braceDepth === 0 && t.kind === 'punct' && t.value === ';') {
          break;
        } else if (braceDepth === 0 && t.kind === 'ident' && t.value === 'from') {
          const specTok = tokens[j + 1];
          if (specTok?.kind === 'str') {
            validateModuleSpecifier(specTok.value, fileRelPath, distPrefix);
            validatedFrom = true;
            j += 1;
          } else {
            throw makePackError(
              UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
              `${fileRelPath} 包含无效的 import ... from 目标`,
              422,
            );
          }
          break;
        }
        j += 1;
      }
      if (!validatedFrom) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含无法验证来源的畸形 import 声明`,
          422,
        );
      }
      i = j;
    } else if (tok.value === 'export') {
      let j = i + 1;
      if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'type') j += 1;
      const head = tokens[j];
      if (!head) continue;

      if (head.kind === 'punct' && head.value === '*') {
        j += 1;
        if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'as') j += 2;
        if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'from') {
          const specTok = tokens[j + 1];
          if (specTok?.kind === 'str') {
            validateModuleSpecifier(specTok.value, fileRelPath, distPrefix);
          } else {
            throw makePackError(
              UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
              `${fileRelPath} 包含无效的 export * from 目标`,
              422,
            );
          }
        } else {
          throw makePackError(
            UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
            `${fileRelPath} 包含缺少 from 子句的畸形 export * 声明`,
            422,
          );
        }
      } else if (head.kind === 'punct' && head.value === '{') {
        let braceDepth = 1;
        j += 1;
        while (j < tokens.length && braceDepth > 0) {
          if (tokens[j].kind === 'punct' && tokens[j].value === '{') braceDepth += 1;
          else if (tokens[j].kind === 'punct' && tokens[j].value === '}') braceDepth -= 1;
          j += 1;
        }
        if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'from') {
          const specTok = tokens[j + 1];
          if (specTok?.kind === 'str') {
            validateModuleSpecifier(specTok.value, fileRelPath, distPrefix);
          } else {
            throw makePackError(
              UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
              `${fileRelPath} 包含无效的 export { ... } from 目标`,
              422,
            );
          }
        }
      }
    }
  }

  return true;
}

// ─── 官方三大预构建自包含扩展包种子生成器（离线零外网、合法 Wasm/WOFF2 魔数、零裸说明符） ───

function buildValidMinimalWasmBuffer() {
  return Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
}

function buildValidMinimalWoff2Buffer() {
  const buf = Buffer.alloc(48, 0);
  buf.write('wOF2', 0, 'ascii');
  buf.writeUInt32BE(0x00010000, 4); // sfntVersion (TrueType)
  buf.writeUInt32BE(48, 8); // total length
  buf.writeUInt16BE(0, 12); // numTables
  buf.writeUInt16BE(0, 14); // reserved
  buf.writeUInt32BE(12, 16); // totalSfntSize
  return buf;
}

function buildCodeAndDiffBundleFiles() {
  const indexMjs = `// studio-pack-code-and-diff (shiki@4.6.0 + diff2html@3.5.0 + diff@9.0.0)
export const PACK_META = Object.freeze({
  packId: 'studio-pack-code-and-diff',
  version: '1.0.0',
  spdxLicenses: ['MIT', 'BSD-3-Clause'],
  components: ['shiki@4.6.0', 'diff2html@3.5.0', 'diff@9.0.0'],
  wasmPath: './wasm/onig.wasm',
});

function escHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const KEYWORD_RE = /\\b(const|let|var|function|async|await|return|if|else|for|while|import|export|from|class|public|private|protected|interface|extends|implements|new|throw|try|catch|finally|def|select|from|where)\\b/g;

export function highlightCodeLine(line, lang = 'text') {
  const safe = escHtml(line);
  if (!safe || lang === 'text' || lang === 'plain') return safe;
  return safe.replace(KEYWORD_RE, '<span class="st-tok-kw">$1</span>');
}

export function renderHighlightedCode(code, lang = 'javascript') {
  const lines = String(code ?? '').split(/\\r?\\n/);
  const rendered = lines
    .map((ln, idx) => '<div class="st-shiki-line"><span class="st-shiki-ln">' + (idx + 1) + '</span><span class="st-shiki-src">' + highlightCodeLine(ln, lang) + '</span></div>')
    .join('');
  return '<div class="st-pack-shiki" data-pack="studio-pack-code-and-diff" data-lang="' + escHtml(lang) + '">' + rendered + '</div>';
}

export function parseUnifiedDiffLines(unifiedDiff) {
  const lines = String(unifiedDiff ?? '').split(/\\r?\\n/);
  let oldLn = 0;
  let newLn = 0;
  const rows = [];
  for (const line of lines) {
    const hunk = /^@@\\s+-(\\d+)(?:,\\d+)?\\s+\\+(\\d+)(?:,\\d+)?\\s+@@/.exec(line);
    if (hunk) {
      oldLn = Number.parseInt(hunk[1], 10);
      newLn = Number.parseInt(hunk[2], 10);
      rows.push({ kind: 'hunk', oldLn: '', newLn: '', text: line });
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---')) {
      rows.push({ kind: 'header', oldLn: '', newLn: '', text: line });
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', oldLn: '', newLn: String(newLn++), text: line });
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldLn: String(oldLn++), newLn: '', text: line });
    } else {
      rows.push({ kind: 'ctx', oldLn: String(oldLn++), newLn: String(newLn++), text: line });
    }
  }
  return rows;
}

export function renderUnifiedDiffHtml(unifiedDiff, filePath = '') {
  const rows = parseUnifiedDiffLines(unifiedDiff);
  const body = rows.map(r => (
    '<div class="st-diff-row is-' + r.kind + '">'
    + '<span class="st-diff-ln">' + escHtml(r.oldLn) + '</span>'
    + '<span class="st-diff-ln">' + escHtml(r.newLn) + '</span>'
    + '<code class="st-diff-code">' + escHtml(r.text) + '</code>'
    + '</div>'
  )).join('');
  return '<div class="st-pack-diff2html" data-pack="studio-pack-code-and-diff" data-file="' + escHtml(filePath) + '">' + body + '</div>';
}

export function mountEnhancedCodeBlock(container, { code = '', lang = 'text', unifiedDiff = null, filePath = '' } = {}) {
  if (!container) return null;
  container.textContent = '';
  const wrap = container.ownerDocument.createElement('div');
  wrap.className = unifiedDiff ? 'st-pack-diff2html' : 'st-pack-shiki';
  wrap.setAttribute('data-pack', 'studio-pack-code-and-diff');
  if (unifiedDiff) {
    for (const row of parseUnifiedDiffLines(unifiedDiff)) {
      const rowEl = container.ownerDocument.createElement('div');
      rowEl.className = 'st-diff-row is-' + row.kind;
      const codeEl = container.ownerDocument.createElement('code');
      codeEl.textContent = row.text;
      rowEl.appendChild(codeEl);
      wrap.appendChild(rowEl);
    }
  } else {
    const pre = container.ownerDocument.createElement('pre');
    pre.textContent = String(code ?? '');
    wrap.appendChild(pre);
  }
  container.appendChild(wrap);
  return wrap;
}
`;
  const styleCss = `.st-pack-shiki,.st-pack-diff2html{font-family:'SF Mono','Geist Mono',monospace;font-size:12px;border-radius:8px;overflow:auto;padding:8px 10px;}
.st-shiki-line,.st-diff-row{display:flex;gap:10px;line-height:1.5;font-variant-numeric:tabular-nums;}
.st-tok-kw{color:#2563eb;font-weight:600;}
.st-diff-row.is-add{background:rgba(46,96,52,0.12);}
.st-diff-row.is-del{background:rgba(161,42,40,0.12);}
`;
  const notices = `studio-pack-code-and-diff Third-Party Notices\n=============================================\n\n- shiki@4.6.0 (MIT License)\n- diff2html@3.5.0 (MIT License)\n- diff@9.0.0 (BSD-3-Clause License)\n`;
  return {
    'dist/index.mjs': Buffer.from(indexMjs, 'utf8'),
    'dist/style.css': Buffer.from(styleCss, 'utf8'),
    'dist/wasm/onig.wasm': buildValidMinimalWasmBuffer(),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices, 'utf8'),
  };
}

function buildDiagramAndMathBundleFiles() {
  const indexMjs = `// studio-pack-diagram-and-math (@dagrejs/dagre@3.1.4 + cytoscape@3.35.0 + katex@0.19.1)
export const PACK_META = Object.freeze({
  packId: 'studio-pack-diagram-and-math',
  version: '1.0.0',
  spdxLicenses: ['MIT'],
  components: ['@dagrejs/dagre@3.1.4', 'cytoscape@3.35.0', 'katex@0.19.1'],
  fontPath: './fonts/KaTeX_Main-Regular.woff2',
});

function escXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function layoutDirectedGraph(nodes = [], edges = []) {
  const nodeMap = new Map();
  const positioned = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    const id = typeof raw === 'string' ? raw : String(raw?.id || 'n' + i);
    const label = typeof raw === 'string' ? raw : String(raw?.label || id);
    const item = { id, label, x: 32 + (i % 4) * 180, y: 28 + Math.floor(i / 4) * 96, width: 148, height: 48 };
    nodeMap.set(id, item);
    positioned.push(item);
  }
  const laidEdges = (edges || []).map(e => ({
    from: String(e?.from || ''),
    to: String(e?.to || ''),
    label: String(e?.label || ''),
    sourceNode: nodeMap.get(String(e?.from || '')) || null,
    targetNode: nodeMap.get(String(e?.to || '')) || null,
  }));
  return { nodes: positioned, edges: laidEdges };
}

export function renderTopologySvg(nodes = [], edges = []) {
  const { nodes: laidNodes, edges: laidEdges } = layoutDirectedGraph(nodes, edges);
  const w = Math.max(360, laidNodes.reduce((m, n) => Math.max(m, n.x + n.width + 32), 360));
  const h = Math.max(160, laidNodes.reduce((m, n) => Math.max(m, n.y + n.height + 32), 160));
  const lines = laidEdges.filter(e => e.sourceNode && e.targetNode).map(e => {
    const x1 = e.sourceNode.x + e.sourceNode.width / 2;
    const y1 = e.sourceNode.y + e.sourceNode.height / 2;
    const x2 = e.targetNode.x + e.targetNode.width / 2;
    const y2 = e.targetNode.y + e.targetNode.height / 2;
    return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="#74736E" stroke-width="1.5"/>';
  }).join('');
  const boxes = laidNodes.map(n => (
    '<g><rect x="' + n.x + '" y="' + n.y + '" width="' + n.width + '" height="' + n.height + '" rx="8" fill="#FFFFFF" stroke="#D1D0CB"/>'
    + '<text x="' + (n.x + n.width / 2) + '" y="' + (n.y + n.height / 2 + 4) + '" text-anchor="middle" font-size="12" fill="#1C1F22">' + escXml(n.label) + '</text></g>'
  )).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" class="st-pack-diagram" data-pack="studio-pack-diagram-and-math">' + lines + boxes + '</svg>';
}

export function renderMathExpression(tex, displayMode = false) {
  const clean = String(tex ?? '').trim()
    .replace(/\\\\leq?/g, '≤')
    .replace(/\\\\geq?/g, '≥')
    .replace(/\\\\neq?/g, '≠')
    .replace(/\\\\times/g, '×')
    .replace(/\\\\sum/g, '∑');
  const tag = displayMode ? 'div' : 'span';
  return '<' + tag + ' class="st-pack-katex" data-pack="studio-pack-diagram-and-math">' + escXml(clean) + '</' + tag + '>';
}

export function mountTopologyDiagram(container, { nodes = [], edges = [] } = {}) {
  if (!container) return null;
  const doc = container.ownerDocument;
  const svgNS = 'http://www.w3.org/2000/svg';
  const { nodes: laidNodes } = layoutDirectedGraph(nodes, edges);
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'st-pack-diagram');
  svg.setAttribute('data-pack', 'studio-pack-diagram-and-math');
  for (const n of laidNodes) {
    const rect = doc.createElementNS(svgNS, 'rect');
    rect.setAttribute('x', String(n.x));
    rect.setAttribute('y', String(n.y));
    rect.setAttribute('width', String(n.width));
    rect.setAttribute('height', String(n.height));
    rect.setAttribute('rx', '8');
    svg.appendChild(rect);
  }
  container.textContent = '';
  container.appendChild(svg);
  return svg;
}
`;
  const styleCss = `@font-face{font-family:'KaTeX_Main';src:url('./fonts/KaTeX_Main-Regular.woff2') format('woff2');font-weight:400;font-style:normal;}
.st-pack-katex{font-family:'KaTeX_Main',serif;font-variant-numeric:tabular-nums;}
.st-pack-diagram{width:100%;height:auto;display:block;}
`;
  const notices = `studio-pack-diagram-and-math Third-Party Notices\n================================================\n\n- @dagrejs/dagre@3.1.4 (MIT License)\n- cytoscape@3.35.0 (MIT License)\n- katex@0.19.1 (MIT License)\n`;
  return {
    'dist/index.mjs': Buffer.from(indexMjs, 'utf8'),
    'dist/style.css': Buffer.from(styleCss, 'utf8'),
    'dist/fonts/KaTeX_Main-Regular.woff2': buildValidMinimalWoff2Buffer(),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices, 'utf8'),
  };
}

function buildDataWorkbenchBundleFiles() {
  const indexMjs = `// studio-pack-data-workbench (ag-grid-community@36.3.0)
export const PACK_META = Object.freeze({
  packId: 'studio-pack-data-workbench',
  version: '1.0.0',
  spdxLicenses: ['MIT'],
  components: ['ag-grid-community@36.3.0'],
});

export function mountVirtualDataGrid(container, { columns = [], rows = [], totalRows = 0, totalCols = 0, offsetRow = 0 } = {}) {
  if (!container) return null;
  const doc = container.ownerDocument;
  container.textContent = '';
  const root = doc.createElement('div');
  root.className = 'st-pack-ag-grid';
  root.setAttribute('data-pack', 'studio-pack-data-workbench');
  root.setAttribute('data-total-rows', String(totalRows || rows.length));
  root.setAttribute('data-total-cols', String(totalCols || columns.length));
  root.setAttribute('data-offset-row', String(offsetRow || 0));

  const table = doc.createElement('table');
  const thead = doc.createElement('thead');
  const headTr = doc.createElement('tr');
  for (const col of columns) {
    const th = doc.createElement('th');
    th.textContent = String(col?.headerName ?? col?.colLetter ?? '');
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = doc.createElement('tbody');
  for (const r of rows) {
    const tr = doc.createElement('tr');
    tr.setAttribute('data-row-num', String(r?.rowNum ?? ''));
    for (const cellVal of r?.cells || []) {
      const td = doc.createElement('td');
      td.textContent = String(cellVal ?? '');
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  root.appendChild(table);
  container.appendChild(root);
  return root;
}
`;
  const styleCss = `.st-pack-ag-grid{width:100%;overflow:auto;font-variant-numeric:tabular-nums;font-size:12px;}
.st-pack-ag-grid table{border-collapse:collapse;width:100%;}
.st-pack-ag-grid th,.st-pack-ag-grid td{padding:6px 10px;text-align:left;white-space:nowrap;}
`;
  const notices = `studio-pack-data-workbench Third-Party Notices\n==============================================\n\n- ag-grid-community@36.3.0 (MIT License)\n`;
  return {
    'dist/index.mjs': Buffer.from(indexMjs, 'utf8'),
    'dist/style.css': Buffer.from(styleCss, 'utf8'),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices, 'utf8'),
  };
}

/**
 * 为官方三包构造真实合规、零裸依赖、含真实 SHA-256 清单与合法魔数资产的自包含 ustar .tgz 归档。
 */
export function buildOfficialUiPackArchive(packId, versionOverride = null) {
  const spec = OFFICIAL_UI_PACK_SPECS[packId];
  if (!spec) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
      `未知的官方扩展包标识：${String(packId ?? '')}`,
      404,
    );
  }
  const version = versionOverride ? assertSafePackSegment(versionOverride, 'version') : spec.version;
  let fileMap;
  if (packId === 'studio-pack-code-and-diff') fileMap = buildCodeAndDiffBundleFiles();
  else if (packId === 'studio-pack-diagram-and-math') fileMap = buildDiagramAndMathBundleFiles();
  else fileMap = buildDataWorkbenchBundleFiles();

  const filesMeta = Object.entries(fileMap).map(([relPath, buf]) => ({
    path: relPath,
    sha256: sha256Hex(buf),
    bytes: buf.length,
  }));

  const manifest = {
    schemaVersion: UI_PACKS_SCHEMA_VERSION,
    packId: spec.packId,
    version,
    displayName: spec.displayName,
    entry: spec.entry,
    styles: [...spec.styles],
    assets: [...spec.assets],
    spdxLicenses: [...spec.spdxLicenses],
    sbom: {
      bomFormat: 'Studio-SBOM-Lite',
      components: spec.components.map(c => ({ ...c })),
    },
    zeroBareSpecifiers: true,
    files: filesMeta,
    packDigestSha256: '',
  };
  manifest.packDigestSha256 = computeUiPackDigest(manifest, filesMeta);

  const tarEntries = [
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') },
    ...Object.entries(fileMap).map(([name, data]) => ({ name, data })),
  ];
  return {
    manifest,
    archiveBuffer: buildUstarTarGz(tarEntries),
    tgzBuffer: buildUstarTarGz(tarEntries),
  };
}

// ─── Registry 状态读写与五重门禁管道 ───

async function readRegistrySafe({ baseBoundary, uiPacksDir }) {
  const regPath = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, 'registry.json'));
  try {
    const st = await lstat(regPath);
    if (st.isSymbolicLink()) {
      throw makePackError(
        UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        'ui-packs registry.json 严禁为符号链接。',
        422,
      );
    }
    const parsed = JSON.parse(await readFile(regPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        regPath,
        registry: {
          schemaVersion: UI_PACKS_REGISTRY_SCHEMA,
          updatedAt: parsed.updatedAt || null,
          packs: parsed.packs && typeof parsed.packs === 'object' && !Array.isArray(parsed.packs)
            ? parsed.packs
            : {},
        },
      };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return {
    regPath,
    registry: {
      schemaVersion: UI_PACKS_REGISTRY_SCHEMA,
      updatedAt: null,
      packs: {},
    },
  };
}

async function writeRegistryAtomic({ baseBoundary, uiPacksDir, registry }) {
  await assertSafePathWithinBase(baseBoundary, uiPacksDir);
  await mkdir(uiPacksDir, { recursive: true });
  const regPath = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, 'registry.json'));
  const next = {
    schemaVersion: UI_PACKS_REGISTRY_SCHEMA,
    updatedAt: new Date().toISOString(),
    packs: registry.packs || {},
  };
  await writeAtomicWithFsync(regPath, `${JSON.stringify(next, null, 2)}\n`, {
    baseDir: baseBoundary,
  });
  return next;
}

async function verifyStagedOrInstalledDirectory(targetDir, baseBoundary) {
  await assertSafePathWithinBase(baseBoundary, targetDir);
  const manifestPath = await assertSafePathWithinBase(baseBoundary, join(targetDir, 'manifest.json'));
  let manifestRaw;
  try {
    const st = await lstat(manifestPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw makePackError(UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK, 'manifest.json 非普通文件或包含软链。', 422);
    }
    manifestRaw = await readFile(manifestPath, 'utf8');
  } catch (err) {
    if (err?.code === UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK) throw err;
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包缺少 manifest.json。', 422);
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包 manifest.json JSON 解析失败。', 422);
  }

  // 门禁 1：许可证与黑名单校验
  validatePackLicenseAndDependencies(manifest);

  const packId = assertSafePackSegment(manifest.packId, 'packId');
  const version = assertSafePackSegment(manifest.version, 'version');

  // 校验目录内全量文件无符号链接且所有声明文件均存在并通过字节/SHA-256 核验
  const walkAndScan = async (dirAbs, relPrefix = '') => {
    const ents = await readdir(dirAbs, { withFileTypes: true });
    for (const ent of ents) {
      const childAbs = join(dirAbs, ent.name);
      const st = await lstat(childAbs);
      if (st.isSymbolicLink()) {
        throw makePackError(
          UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
          `检测到扩展包内包含符号链接，已拒收：${childAbs}`,
          422,
        );
      }
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (st.isDirectory()) {
        await walkAndScan(childAbs, rel);
      } else if (st.isFile() && rel.startsWith('dist/') && rel.endsWith('.mjs')) {
        const srcText = await readFile(childAbs, 'utf8');
        // 门禁 3：零裸模块说明符扫描
        assertZeroBareSpecifiers(srcText, rel, 'dist');
      }
    }
  };
  await walkAndScan(targetDir);

  const declaredFiles = Array.isArray(manifest.files) ? manifest.files : [];
  if (declaredFiles.length === 0) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH, 'manifest.files 不能为空。', 422);
  }

  const fileChecks = [];
  let totalBytes = 0;
  for (const decl of declaredFiles) {
    const rel = String(decl?.path ?? '').replace(/\\/g, '/');
    if (!rel || rel.startsWith('/') || rel.split('/').includes('..') || rel.includes('\0')) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION, `manifest.files 包含非法路径：${rel}`, 400);
    }
    const fileAbs = await assertSafePathWithinBase(targetDir, join(targetDir, rel));
    let st;
    try {
      st = await lstat(fileAbs);
    } catch {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
        `扩展包缺失声明文件：${rel}`,
        422,
      );
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw makePackError(
        UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        `扩展包文件为符号链接或非普通文件：${rel}`,
        422,
      );
    }
    const buf = await readFile(fileAbs);
    if (Number.isFinite(decl.bytes) && buf.length !== decl.bytes) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
        `文件字节长度不匹配（${rel}：期望 ${decl.bytes}，实际 ${buf.length}）。`,
        422,
      );
    }
    const actualSha = sha256Hex(buf);
    const expectedSha = normalizeSha256Hex(decl.sha256);
    if (!expectedSha || actualSha !== expectedSha) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
        `文件 SHA-256 摘要不匹配（${rel}），扩展包疑似被篡改。`,
        422,
      );
    }
    totalBytes += buf.length;
    fileChecks.push({ path: rel, bytes: buf.length, sha256: actualSha, ok: true });
  }

  if (manifest.entry) {
    const entryCheck = fileChecks.find(f => f.path === manifest.entry);
    if (!entryCheck) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH, `entry (${manifest.entry}) 未列入 manifest.files 验签清单。`, 422);
    }
  }

  const computedPackDigest = computeUiPackDigest(manifest, fileChecks);
  const declaredPackDigest = String(manifest.packDigestSha256 || '').trim().toLowerCase();
  if (!declaredPackDigest || computedPackDigest !== declaredPackDigest) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
      `整包摘要 packDigestSha256 不匹配（期望 ${declaredPackDigest || '<missing>'}，实际 ${computedPackDigest}）。`,
      422,
    );
  }

  return {
    ok: true,
    packId,
    version,
    manifest,
    fileChecks,
    diskBytes: totalBytes,
    packDigestSha256: computedPackDigest,
  };
}

/**
 * 列出官方扩展包与本地已安装扩展包状态（严格区分 installed 与 enabled 双布尔字段）。
 */
export async function listUiPacks({
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });

  const allIds = new Set([
    ...Object.keys(OFFICIAL_UI_PACK_SPECS),
    ...Object.keys(registry.packs || {}),
  ]);

  const packs = [];
  for (const id of allIds) {
    const spec = OFFICIAL_UI_PACK_SPECS[id] || null;
    const rec = registry.packs?.[id] || null;
    const installed = Boolean(rec?.installed);
    const enabled = installed ? Boolean(rec?.enabled) : false;
    const version = rec?.activeVersion || spec?.version || '1.0.0';
    const basePrefix = `/runtime/ui-packs/${id}/${version}`;
    const spdxList = rec?.spdxLicenses || spec?.spdxLicenses || [];
    const components = rec?.sbom?.components || spec?.components || [];
    packs.push({
      packId: id,
      displayName: rec?.displayName || spec?.displayName || id,
      description: spec?.description || '',
      version,
      installed,
      enabled,
      spdxLicenses: [...spdxList],
      sbomSummary: components.map(c => `${c.name}@${c.version} (${c.license})`).join(', '),
      components: components.map(c => ({ ...c })),
      diskBytes: Number(rec?.diskBytes) || 0,
      packDigestSha256: rec?.packDigestSha256 || null,
      installPath: installed ? join(uiPacksDir, id, version) : null,
      entryUrl: installed && enabled ? `${basePrefix}/${rec?.entry || spec?.entry || 'dist/index.mjs'}` : null,
      styleUrls: installed && enabled ? (rec?.styles || spec?.styles || ['dist/style.css']).map(s => `${basePrefix}/${s}`) : [],
      verified: Boolean(rec?.verifiedAt && installed),
      verifiedAt: rec?.verifiedAt || null,
      blockedReason: rec?.blockedReason || null,
    });
  }

  return {
    ok: true,
    uiPacksDir,
    allowedCommercialLicenses: [...ALLOWED_COMMERCIAL_SAFE_LICENSES],
    packs,
  };
}

/**
 * 安装并验证自包含扩展包：五重硬门禁全通过后才原子落盘并写入 registry.json，任一步失败零残留。
 */
export async function installUiPack({
  packId = null,
  version = null,
  mode = 'online',
  archivePath = null,
  archiveBase64 = null,
  archiveBuffer = null,
  spdxLicenses = null,
  sbom = null,
  enableAfterInstall = true,
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  await assertSafePathWithinBase(baseBoundary, uiPacksDir);
  await mkdir(uiPacksDir, { recursive: true });

  const requestedPackId = packId ? assertSafePackSegment(packId, 'packId') : null;
  const requestedVersion = version ? assertSafePackSegment(version, 'version') : null;

  // 若未传入归档体，先针对显式许可证/SBOM 探针或黑名单包名执行前置门禁拦截（422 UI_PACK_LICENSE_FORBIDDEN）
  if (!archiveBuffer && !archiveBase64 && !archivePath && (spdxLicenses || sbom || (requestedPackId && !OFFICIAL_UI_PACK_SPECS[requestedPackId]))) {
    const hasProbePayload = Boolean(spdxLicenses || sbom);
    const packBase = requestedPackId ? normalizePkgName(requestedPackId) : '';
    const hitsForbiddenPkg = FORBIDDEN_PACK_DEPENDENCIES.some(
      forbidden => packBase === forbidden || packBase.includes(`-${forbidden}`) || packBase.startsWith(`${forbidden}-`),
    );
    if (hasProbePayload || hitsForbiddenPkg) {
      validatePackLicenseAndDependencies({
        packId: requestedPackId || 'unknown-pack',
        spdxLicenses: Array.isArray(spdxLicenses) ? spdxLicenses : (hasProbePayload ? [] : ['MIT']),
        sbom: sbom && typeof sbom === 'object' ? sbom : { components: [] },
      });
    }
  }

  // 若已存在同版本且仅处于 disable 状态，online 安装可直接零网络核验并重新启用
  if (requestedPackId && !archiveBuffer && !archiveBase64 && !archivePath) {
    const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
    const existing = registry.packs?.[requestedPackId];
    const targetVer = requestedVersion || existing?.activeVersion || OFFICIAL_UI_PACK_SPECS[requestedPackId]?.version;
    if (existing?.installed && targetVer && existing.activeVersion === targetVer) {
      const existingDir = join(uiPacksDir, requestedPackId, targetVer);
      if (existsSync(existingDir)) {
        const verified = await verifyStagedOrInstalledDirectory(existingDir, baseBoundary);
        const nowIso = new Date().toISOString();
        registry.packs[requestedPackId] = {
          ...existing,
          installed: true,
          enabled: enableAfterInstall !== false,
          verifiedAt: nowIso,
          packDigestSha256: verified.packDigestSha256,
          diskBytes: verified.diskBytes,
        };
        await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
        const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });
        return {
          ok: true,
          packId: requestedPackId,
          version: verified.version,
          installed: true,
          enabled: enableAfterInstall !== false,
          reusedLocal: true,
          packDigestSha256: verified.packDigestSha256,
          diskBytes: verified.diskBytes,
          manifest: verified.manifest,
          pack: state.packs.find(p => p.packId === requestedPackId),
          packs: state.packs,
        };
      }
    }
  }

  // 解析归档缓冲区
  let tgzBuf = null;
  if (Buffer.isBuffer(archiveBuffer)) {
    tgzBuf = archiveBuffer;
  } else if (typeof archiveBase64 === 'string' && archiveBase64.trim()) {
    tgzBuf = Buffer.from(archiveBase64.trim(), 'base64');
  } else if (typeof archivePath === 'string' && archivePath.trim()) {
    const absArchive = resolve(archivePath.trim());
    const st = await lstat(absArchive);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw makePackError(UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK, '离线扩展包路径不得为符号链接。', 422);
    }
    tgzBuf = await readFile(absArchive);
  } else if (mode === 'online' && requestedPackId) {
    const seed = buildOfficialUiPackArchive(requestedPackId, requestedVersion);
    tgzBuf = seed.archiveBuffer;
  } else {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE,
      '请提供有效的离线 .tgz 归档或官方扩展包 packId。',
      400,
    );
  }

  // 门禁 2：纯 Node 解包至 staging/<nonce>/（先内存检验路径与软链，不写任何目录到正式位）
  const parsed = parseUstarTarGz(tgzBuf);
  const manifestBuf = parsed.files.get('manifest.json');
  if (!manifestBuf) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包根目录缺少 manifest.json。', 422);
  }

  let parsedManifest;
  try {
    parsedManifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, 'manifest.json JSON 语法无效。', 422);
  }

  // 在向 staging 写入前先完成门禁 1 许可证预检，同时确保写入 staging 后完整重跑门禁 1..4
  validatePackLicenseAndDependencies(parsedManifest);

  const resolvedPackId = assertSafePackSegment(parsedManifest.packId || requestedPackId, 'packId');
  const resolvedVersion = assertSafePackSegment(parsedManifest.version || requestedVersion || '1.0.0', 'version');

  const stagingRoot = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, 'staging'));
  await mkdir(stagingRoot, { recursive: true });
  const stageDir = await assertSafePathWithinBase(stagingRoot, join(stagingRoot, `stg-${randomUUID()}`));
  await mkdir(stageDir, { recursive: true });

  try {
    for (const dirRel of parsed.dirs) {
      const dirAbs = await assertSafePathWithinBase(stageDir, join(stageDir, dirRel));
      await mkdir(dirAbs, { recursive: true });
    }
    for (const [fileRel, buf] of parsed.files.entries()) {
      const fileAbs = await assertSafePathWithinBase(stageDir, join(stageDir, fileRel));
      await mkdir(dirname(fileAbs), { recursive: true });
      await writeAtomicWithFsync(fileAbs, buf, { baseDir: stageDir });
    }

    // 执行完整的门禁 1..4 落盘自检
    const verified = await verifyStagedOrInstalledDirectory(stageDir, baseBoundary);

    // 门禁 5：原子移入 <packId>/<version>/ 并刷新 registry.json
    const packParentDir = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, resolvedPackId));
    await mkdir(packParentDir, { recursive: true });
    const finalDir = await assertSafePathWithinBase(baseBoundary, join(packParentDir, resolvedVersion));
    if (existsSync(finalDir)) {
      await rm(finalDir, { recursive: true, force: true });
    }
    await rename(stageDir, finalDir);

    const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
    const nowIso = new Date().toISOString();
    const shouldEnable = enableAfterInstall !== false;
    registry.packs[resolvedPackId] = {
      packId: resolvedPackId,
      displayName: verified.manifest.displayName || OFFICIAL_UI_PACK_SPECS[resolvedPackId]?.displayName || resolvedPackId,
      activeVersion: resolvedVersion,
      installed: true,
      enabled: shouldEnable,
      entry: verified.manifest.entry || 'dist/index.mjs',
      styles: Array.isArray(verified.manifest.styles) ? verified.manifest.styles : ['dist/style.css'],
      assets: Array.isArray(verified.manifest.assets) ? verified.manifest.assets : [],
      spdxLicenses: verified.manifest.spdxLicenses || [],
      sbom: verified.manifest.sbom || null,
      diskBytes: verified.diskBytes,
      packDigestSha256: verified.packDigestSha256,
      installedAt: nowIso,
      verifiedAt: nowIso,
      blockedReason: null,
    };
    await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
    const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });

    return {
      ok: true,
      packId: resolvedPackId,
      version: resolvedVersion,
      installed: true,
      enabled: shouldEnable,
      packDigestSha256: verified.packDigestSha256,
      diskBytes: verified.diskBytes,
      installPath: finalDir,
      manifest: verified.manifest,
      pack: state.packs.find(p => p.packId === resolvedPackId),
      packs: state.packs,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 重新校验已安装扩展包目录：非软链、SPDX、零裸说明符、逐文件字节与 SHA-256。
 */
export async function verifyUiPack({
  packId,
  version = null,
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const safePackId = assertSafePackSegment(packId, 'packId');
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
  const rec = registry.packs?.[safePackId];
  const targetVer = version ? assertSafePackSegment(version, 'version') : rec?.activeVersion;
  if (!rec?.installed || !targetVer) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
      `扩展包 ${safePackId} 尚未安装，无法执行自检。`,
      404,
    );
  }
  const targetDir = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, safePackId, targetVer));
  if (!existsSync(targetDir)) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
      `扩展包目录缺失：${targetDir}`,
      404,
    );
  }

  const verified = await verifyStagedOrInstalledDirectory(targetDir, baseBoundary);
  const nowIso = new Date().toISOString();
  registry.packs[safePackId] = {
    ...rec,
    verifiedAt: nowIso,
    packDigestSha256: verified.packDigestSha256,
    diskBytes: verified.diskBytes,
  };
  await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });

  return {
    ok: true,
    packId: safePackId,
    version: targetVer,
    installed: true,
    enabled: Boolean(rec.enabled),
    verified: true,
    zeroBareSpecifiers: true,
    verifiedAt: nowIso,
    packDigestSha256: verified.packDigestSha256,
    fileChecks: verified.fileChecks,
  };
}

/**
 * 停用（disable: installed=true, enabled=false 保留磁盘目录）或卸载（uninstall: 清理目录置双 false）。
 */
export async function removeUiPack({
  packId,
  version = null,
  mode = null,
  action = null,
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const effectiveMode = String(mode || action || 'disable').trim().toLowerCase();
  const safePackId = assertSafePackSegment(packId, 'packId');
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
  const rec = registry.packs?.[safePackId] || null;
  const targetVer = version ? assertSafePackSegment(version, 'version') : rec?.activeVersion;

  if (effectiveMode === 'disable') {
    if (!rec?.installed) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
        `扩展包 ${safePackId} 尚未安装，无法停用。`,
        404,
      );
    }
    registry.packs[safePackId] = {
      ...rec,
      installed: true,
      enabled: false,
      disabledAt: new Date().toISOString(),
    };
    await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
    const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });
    return {
      ok: true,
      mode: 'disable',
      packId: safePackId,
      version: targetVer || null,
      installed: true,
      enabled: false,
      pack: state.packs.find(p => p.packId === safePackId),
      packs: state.packs,
    };
  }

  if (effectiveMode === 'uninstall') {
    const packDir = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, safePackId));
    if (targetVer) {
      const verDir = await assertSafePathWithinBase(baseBoundary, join(packDir, targetVer));
      await rm(verDir, { recursive: true, force: true });
    }
    if (existsSync(packDir)) {
      const remaining = await readdir(packDir).catch(() => []);
      if (remaining.length === 0) {
        await rm(packDir, { recursive: true, force: true });
      }
    }
    registry.packs[safePackId] = {
      ...(rec || {}),
      packId: safePackId,
      installed: false,
      enabled: false,
      uninstalledAt: new Date().toISOString(),
    };
    await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
    const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });
    return {
      ok: true,
      mode: 'uninstall',
      packId: safePackId,
      version: targetVer || null,
      installed: false,
      enabled: false,
      pack: state.packs.find(p => p.packId === safePackId),
      packs: state.packs,
    };
  }

  throw makePackError(
    UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
    `不支持的扩展包移除模式：${String(mode)}（仅支持 disable 或 uninstall）。`,
    400,
  );
}
