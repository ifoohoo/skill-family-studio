// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

// 门禁 1（SPDX 宽松商用许可证白名单与禁用依赖拦截）与门禁 2（纯 Node ustar Tar 构建及防穿越/拒软链解析）

import { gunzipSync, gzipSync } from 'node:zlib';
import {
  ALLOWED_COMMERCIAL_SAFE_LICENSES,
  FORBIDDEN_PACK_DEPENDENCIES,
  UI_PACK_ERROR_CODES,
  makePackError,
} from './core.mjs';

const ALLOWED_COMMERCIAL_SET = new Set(ALLOWED_COMMERCIAL_SAFE_LICENSES);
const FORBIDDEN_LICENSE_TOKEN_RE = /^(?:EPL-\d|GPL(?:-\d|\+|$)|AGPL(?:-\d|\+|$)|LGPL(?:-\d|\+|$)|SSPL(?:-\d|\+|$)|UNKNOWN$|UNLICENSED$|NONE$|NOASSERTION$)/i;
const MAX_GUNZIP_BYTES = 64 * 1024 * 1024;
const BLOCK_SIZE = 512;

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

export function normalizePkgName(rawName) {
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
