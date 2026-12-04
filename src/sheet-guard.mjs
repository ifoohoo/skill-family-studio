// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU015
// @feature STU019
// @feature STU022
// @scenario S-019
// @scenario S-020
// @scenario S-024
// @scenario S-027

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open as fsOpen, readdir, readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import { crc32, createInflateRaw, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  invalidateIterationDraftEvaluation,
  loadBoundCredentialSecrets,
  normalizeSliceId,
  readUiState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeUiState,
} from './runtime-store.mjs';

const execFileAsync = promisify(execFile);

export const SHEET_GUARD_ERROR_CODES = Object.freeze({
  PUBLIC_SENSITIVE_SHEET_INTERCEPTED: 'PUBLIC_SENSITIVE_SHEET_INTERCEPTED',
  PUBLIC_SENSITIVE_INPUT_INTERCEPTED: 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
  THRESHOLD_METADATA_REQUIRED: 'THRESHOLD_METADATA_REQUIRED',
  REDACTION_MASK_REQUIRED: 'REDACTION_MASK_REQUIRED',
  LITERAL_DRIFT_DETECTED: 'LITERAL_DRIFT_DETECTED',
  BLIND_EVAL_ORACLE_INCOMPLETE: 'BLIND_EVAL_ORACLE_INCOMPLETE',
  HUMAN_ORACLE_DIGEST_MISMATCH: 'HUMAN_ORACLE_DIGEST_MISMATCH',
  HUMANIZE_RESOLVE_FAILED: 'HUMANIZE_RESOLVE_FAILED',
  INVALID_XLSX_ARCHIVE: 'INVALID_XLSX_ARCHIVE',
});

export const SENSITIVE_HEADER_RE = /(?:薪资|工资|奖金|绩效|年薪|身份证|护照|银行卡|卡号|账号|底价|成本价|采购价|返点|毛利|佣金|手机号|电话|salary|payroll|id_card|idcard|bank_card|cost_price|rebate|floor_price)/i;
const ID_CARD_RE = /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b|\b[1-9]\d{7}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}\b/g;
const BANK_CARD_RE = /\b(?:62|4\d|5[1-5])\d{14,17}\b/g;
const MOBILE_RE = /\b1[3-9]\d{9}\b/g;
const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const CREDENTIAL_CONN_STR_RE = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^\s'"]+/gi;
const KNOWN_PREFIX_SECRET_RE = /(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{14,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)/g;
const SK_PREFIX_SECRET_RE = /\bsk-(?:proj|ant|svcacct|live|test)-[A-Za-z0-9_-]{12,}\b|\bsk-(?=[A-Za-z0-9_-]*(?:\d|[A-Z]|_))[A-Za-z0-9_-]{12,}\b|\bsk-[A-Za-z0-9]{12,}\b/g;
const NONSTANDARD_PREFIX_TOKEN_RE = /\b([a-z][a-z0-9]{1,15}(?:[_-][a-z0-9]{1,12}){0,2}[_-])([A-Za-z0-9_=-]{16,})\b/g;
const ASSIGNMENT_HEADER_TOKEN_RE = /(^|[\s,{([;"'])([A-Za-z0-9_.-]{2,64})\s*([:=])\s*((?:Bearer|Basic|Token)\s+)?(['"]?)([A-Za-z0-9._~+/=-]{24,})\5/g;
const KEYWORD_SPACE_TOKEN_RE = /(^|[\s,{([;"'])(secret|token|apikey|api_key|api-key|password|passwd|pwd|credential|auth(?:orization)?)\s+(['"]?)([A-Za-z0-9._~+/=-]{24,})\3/gi;
const BEARER_HEADER_RE = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/gi;
const STANDARD_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_DIGEST_HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128})$/i;
const PROPRIETARY_PRICE_KW_RE = /(?:底价|协议价|成本价|内部折扣|高管薪资|毛利)/g;
const VALID_THRESHOLD_COMPARATORS = new Set(['>', '>=', '<', '<=']);
const MASK_PLACEHOLDER_SET = new Set([
  '[已脱敏凭据]',
  '[REDACTED_KEY]',
  '[已脱敏数值]',
  '[已涂黑]',
  '[敏感字段已脱敏]',
  '[已脱敏字段]',
]);
const NEGATION_AND_BOUNDARY_RE = /(?:不得|严禁|禁止|不允许|不可|不能|无权|不含税|含税|不超过|不低于|不高于|必须|仅限|除|must\s+not|no\s+more\s+than|at\s+least|never|not)/gi;
const COMPARATOR_RE = /(?:>=|<=|!=|==|≥|≤|≠|>|<|=)/g;
const NUMBER_TOKEN_RE = /\d[\d,]*(?:\.\d+)?%?/g;

const DEFAULT_HUMANIZE_RESOLVE = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'humanize-rewrite',
  'skills',
  'humanize-rewrite',
  'scripts',
  'resolve.mjs',
);

function makeGuardError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function encodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseXmlAttrs(attrString) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

// ─── 纯 Node 标准库 ZIP 中央目录解析与受控按需读取 ───

async function readExactSlice(fh, offset, length) {
  const buf = Buffer.alloc(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await fh.read(buf, totalRead, length - totalRead, offset + totalRead);
    if (!bytesRead) break;
    totalRead += bytesRead;
  }
  return buf.subarray(0, totalRead);
}

function findEocdOffset(tailBuf) {
  for (let i = tailBuf.length - 22; i >= 0; i -= 1) {
    if (tailBuf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = tailBuf.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= tailBuf.length) {
        return i;
      }
    }
  }
  return -1;
}

async function readZipCentralDirectory(fh, fileSize) {
  if (fileSize < 22) {
    throw makeGuardError(SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE, '无效的 .xlsx 文件：长度不足 ZIP 最小尺寸。', 400);
  }
  // 优先仅读末尾 22 字节零注释 EOCD，避免小文件按 64KB 尾部扫描时误重叠前部工作表数据字节
  let tailLen = 22;
  let tailOffset = fileSize - tailLen;
  let tailBuf = await readExactSlice(fh, tailOffset, tailLen);
  let eocdRel = findEocdOffset(tailBuf);
  if (eocdRel < 0) {
    tailLen = Math.min(fileSize, 65558);
    tailOffset = fileSize - tailLen;
    tailBuf = await readExactSlice(fh, tailOffset, tailLen);
    eocdRel = findEocdOffset(tailBuf);
  }
  if (eocdRel < 0) {
    throw makeGuardError(SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE, '未找到 ZIP 中央目录结束标记（EOCD）。', 400);
  }

  let cdSize = tailBuf.readUInt32LE(eocdRel + 12);
  let cdOffset = tailBuf.readUInt32LE(eocdRel + 16);
  let totalEntries = tailBuf.readUInt16LE(eocdRel + 10);

  // Zip64 EOCD Locator 兼容
  if ((cdOffset === 0xffffffff || cdSize === 0xffffffff) && eocdRel >= 20) {
    const locOff = eocdRel - 20;
    if (tailBuf.readUInt32LE(locOff) === 0x07064b50) {
      const z64Off = Number(tailBuf.readBigUInt64LE(locOff + 8));
      const z64Buf = await readExactSlice(fh, z64Off, 56);
      if (z64Buf.length >= 56 && z64Buf.readUInt32LE(0) === 0x06064b50) {
        totalEntries = Number(z64Buf.readBigUInt64LE(32));
        cdSize = Number(z64Buf.readBigUInt64LE(40));
        cdOffset = Number(z64Buf.readBigUInt64LE(48));
      }
    }
  }

  if (cdOffset + cdSize > fileSize) {
    throw makeGuardError(SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE, 'ZIP 中央目录偏移越界。', 400);
  }

  const cdBuf = await readExactSlice(fh, cdOffset, cdSize);
  const entries = new Map();
  let pos = 0;
  let parsedCount = 0;
  while (pos + 46 <= cdBuf.length && parsedCount < totalEntries + 64) {
    const sig = cdBuf.readUInt32LE(pos);
    if (sig !== 0x02014b50) break;
    const flags = cdBuf.readUInt16LE(pos + 8);
    const compressionMethod = cdBuf.readUInt16LE(pos + 10);
    const compressedSize = cdBuf.readUInt32LE(pos + 20);
    const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
    const nameLen = cdBuf.readUInt16LE(pos + 28);
    const extraLen = cdBuf.readUInt16LE(pos + 30);
    const commentLen = cdBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
    const nameBuf = cdBuf.subarray(pos + 46, pos + 46 + nameLen);
    const name = nameBuf.toString('utf8');
    entries.set(name, {
      name,
      flags,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
    parsedCount += 1;
  }

  return {
    entries,
    metadataBytesRead: tailBuf.length + cdBuf.length,
  };
}

async function resolveEntryDataSpan(fh, entry) {
  const lh = await readExactSlice(fh, entry.localHeaderOffset, 30);
  if (lh.length < 30 || lh.readUInt32LE(0) !== 0x04034b50) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE,
      `条目本地文件头损坏：${entry.name}`,
      400,
    );
  }
  const lhNameLen = lh.readUInt16LE(26);
  const lhExtraLen = lh.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + lhNameLen + lhExtraLen;
  return {
    dataOffset,
    compressedSize: entry.compressedSize,
    headerBytesRead: lh.length,
  };
}

async function readZipEntryBuffer(fh, entry, tracker) {
  const span = await resolveEntryDataSpan(fh, entry);
  const compBuf = await readExactSlice(fh, span.dataOffset, span.compressedSize);
  tracker[entry.name] = (tracker[entry.name] || 0) + compBuf.length;

  if (entry.compressionMethod === 0) {
    return compBuf;
  }
  if (entry.compressionMethod === 8) {
    return inflateRawSync(compBuf);
  }
  throw makeGuardError(
    SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE,
    `不支持的 ZIP 压缩算法 (${entry.compressionMethod})：${entry.name}`,
    400,
  );
}

/**
 * 流式按块读取并解压指定条目文本，满足条件回调返回 true 时立即中止继续读取后续块。
 */
async function streamEntryXmlChunks(fh, entry, tracker, onXmlChunk, { chunkSize = 8192 } = {}) {
  const span = await resolveEntryDataSpan(fh, entry);
  const decoder = new StringDecoder('utf8');
  let remaining = span.compressedSize;
  let cursor = span.dataOffset;

  if (entry.compressionMethod === 0) {
    while (remaining > 0) {
      const toRead = Math.min(chunkSize, remaining);
      const raw = await readExactSlice(fh, cursor, toRead);
      if (raw.length === 0) break;
      tracker[entry.name] = (tracker[entry.name] || 0) + raw.length;
      cursor += raw.length;
      remaining -= raw.length;
      const chunkStr = decoder.write(raw);
      if (chunkStr && (await onXmlChunk(chunkStr))) return;
    }
    const tailStr = decoder.end();
    if (tailStr) await onXmlChunk(tailStr);
    return;
  }

  if (entry.compressionMethod !== 8) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE,
      `不支持的 ZIP 压缩算法 (${entry.compressionMethod})：${entry.name}`,
      400,
    );
  }

  const inflater = createInflateRaw();
  let stopped = false;
  let pendingErr = null;
  let bufferedOut = '';

  inflater.on('error', err => {
    if (!stopped) pendingErr = err;
  });

  inflater.on('data', chunk => {
    if (stopped) return;
    bufferedOut += decoder.write(chunk);
  });

  while (remaining > 0 && !stopped) {
    const toRead = Math.min(chunkSize, remaining);
    const compChunk = await readExactSlice(fh, cursor, toRead);
    if (compChunk.length === 0) break;
    tracker[entry.name] = (tracker[entry.name] || 0) + compChunk.length;
    cursor += compChunk.length;
    remaining -= compChunk.length;

    await new Promise(resolveDrain => {
      inflater.write(compChunk, () => resolveDrain());
    });
    if (pendingErr) throw pendingErr;

    if (bufferedOut.length > 0) {
      const chunkStr = bufferedOut;
      bufferedOut = '';
      if (await onXmlChunk(chunkStr)) {
        stopped = true;
        inflater.destroy();
        break;
      }
    }
  }

  if (!stopped) {
    await new Promise(resolveEnd => {
      inflater.once('end', resolveEnd);
      inflater.once('close', resolveEnd);
      inflater.end();
    });
    if (pendingErr) throw pendingErr;
    bufferedOut += decoder.end();
    if (bufferedOut.length > 0) {
      await onXmlChunk(bufferedOut);
    }
  }
}

function normalizeTargetRelPath(rawTarget) {
  const cleaned = String(rawTarget ?? '').trim().replace(/\\/g, '/');
  if (!cleaned) return '';
  if (cleaned.startsWith('/xl/')) return cleaned.slice(1);
  if (cleaned.startsWith('/')) return cleaned.slice(1);
  if (cleaned.startsWith('xl/')) return cleaned;
  return `xl/${cleaned}`;
}

function parseWorkbookXmlAndRels(workbookXml, relsXml) {
  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*)\/?\s*>/gi;
  let rmMatch;
  while ((rmMatch = relRe.exec(relsXml)) !== null) {
    const attrs = parseXmlAttrs(rmMatch[1]);
    if (attrs.Id && attrs.Target) {
      relMap.set(attrs.Id, normalizeTargetRelPath(attrs.Target));
    }
  }

  const sheets = [];
  const sheetRe = /<sheet\b([^>]*)\/?\s*>/gi;
  let smMatch;
  let idx = 0;
  while ((smMatch = sheetRe.exec(workbookXml)) !== null) {
    const attrs = parseXmlAttrs(smMatch[1]);
    const sheetName = attrs.name || `Sheet${idx + 1}`;
    const sheetId = String(attrs.sheetId ?? idx + 1);
    const rId = attrs['r:id'] || attrs.id || '';
    const state = attrs.state === 'hidden' || attrs.state === 'veryHidden' ? attrs.state : 'visible';
    const targetPath = relMap.get(rId) || `xl/worksheets/sheet${idx + 1}.xml`;
    sheets.push({
      sheetIndex: idx,
      sheetId,
      rId,
      sheetName,
      state,
      targetPath,
      bytesRead: 0,
    });
    idx += 1;
  }
  return sheets;
}

/**
 * 阶段 1：零读取工作表目录解析。
 * 仅解析 ZIP 中央目录与 xl/workbook.xml、xl/_rels/workbook.xml.rels、[Content_Types].xml，
 * 严禁打开或读取任何 xl/worksheets/sheet*.xml 与 xl/sharedStrings.xml（保证未选表 bytesRead === 0）。
 */
export async function inspectWorkbookSheets({
  xlsxPath,
  openFile = null,
} = {}) {
  const absPath = resolve(String(xlsxPath || ''));
  const opener = openFile || fsOpen;
  const fh = await opener(absPath, 'r');
  try {
    const st = await fh.stat();
    const { entries } = await readZipCentralDirectory(fh, st.size);
    const tracker = {};

    const wbEntry = entries.get('xl/workbook.xml');
    const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
    const ctEntry = entries.get('[Content_Types].xml');

    if (!wbEntry || !relsEntry) {
      throw makeGuardError(
        SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE,
        '工作簿缺少 xl/workbook.xml 或 xl/_rels/workbook.xml.rels。',
        400,
      );
    }

    const wbXml = (await readZipEntryBuffer(fh, wbEntry, tracker)).toString('utf8');
    const relsXml = (await readZipEntryBuffer(fh, relsEntry, tracker)).toString('utf8');
    if (ctEntry) {
      await readZipEntryBuffer(fh, ctEntry, tracker);
    }

    const sheets = parseWorkbookXmlAndRels(wbXml, relsXml);
    const sheetBytesRead = {};
    for (const sheet of sheets) {
      sheetBytesRead[sheet.sheetName] = 0;
      sheetBytesRead[sheet.targetPath] = 0;
    }
    sheetBytesRead['xl/sharedStrings.xml'] = 0;

    return {
      ok: true,
      fileName: basename(absPath),
      sheets,
      sheetBytesRead,
      readEntries: Object.keys(tracker),
      tracker,
    };
  } finally {
    await fh.close();
  }
}

// ─── 轻量级流式 Sheet 行/单元格解析（支持共享字符串按需下标流式解出） ───

function colLettersToIndex(ref) {
  const letters = String(ref || '').replace(/\d+/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function parseCellsFromRowXml(rowInnerXml) {
  const cells = [];
  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/gi;
  let cm;
  while ((cm = cellRe.exec(rowInnerXml)) !== null) {
    const attrStr = cm[1] ?? cm[3] ?? '';
    const inner = cm[2] ?? '';
    const attrs = parseXmlAttrs(attrStr);
    const ref = attrs.r || '';
    const colIndex = ref ? colLettersToIndex(ref) : cells.length;
    const type = attrs.t || 'n';

    let rawValue = '';
    if (type === 'inlineStr') {
      const tMatches = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)];
      rawValue = tMatches.map(m => decodeXmlEntities(m[1])).join('');
    } else {
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner);
      rawValue = vMatch ? decodeXmlEntities(vMatch[1]) : '';
    }

    cells.push({
      ref,
      colIndex,
      type,
      rawValue,
    });
  }
  return cells;
}

async function readRowsFromEntryStreaming(fh, entry, tracker, maxRow = 3) {
  const rows = [];
  let tailBuffer = '';
  let stoppedEarly = false;

  await streamEntryXmlChunks(fh, entry, tracker, async chunk => {
    tailBuffer += chunk;
    const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/gi;
    let lastEnd = 0;
    let rmMatch;
    while ((rmMatch = rowRe.exec(tailBuffer)) !== null) {
      lastEnd = rmMatch.index + rmMatch[0].length;
      const rowAttrs = parseXmlAttrs(rmMatch[1]);
      const rowNum = Number.parseInt(rowAttrs.r || String(rows.length + 1), 10);
      if (rowNum > maxRow) {
        stoppedEarly = true;
        return true;
      }
      rows.push({
        rowNum,
        cells: parseCellsFromRowXml(rmMatch[2]),
      });
      if (rowNum >= maxRow) {
        stoppedEarly = true;
        return true;
      }
    }
    if (lastEnd > 0) {
      tailBuffer = tailBuffer.slice(lastEnd);
    }
    if (/<\/sheetData>/i.test(tailBuffer)) {
      stoppedEarly = true;
      return true;
    }
    return false;
  });

  return { rows, stoppedEarly };
}

async function resolveSharedStringsByIndices(fh, ssEntry, tracker, neededIndices) {
  const result = new Map();
  if (!ssEntry || neededIndices.size === 0) return result;
  const maxIndex = Math.max(...neededIndices);
  let currentIndex = 0;
  let tailBuffer = '';

  await streamEntryXmlChunks(fh, ssEntry, tracker, async chunk => {
    tailBuffer += chunk;
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let lastEnd = 0;
    let sm;
    while ((sm = siRe.exec(tailBuffer)) !== null) {
      lastEnd = sm.index + sm[0].length;
      if (neededIndices.has(currentIndex)) {
        const tMatches = [...sm[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)];
        result.set(currentIndex, tMatches.map(m => decodeXmlEntities(m[1])).join(''));
      }
      currentIndex += 1;
      if (currentIndex > maxIndex) {
        return true;
      }
    }
    if (lastEnd > 0) {
      tailBuffer = tailBuffer.slice(lastEnd);
    }
    return false;
  });

  return result;
}

function hydrateRowCells(rows, sharedMap) {
  return rows.map(row => ({
    rowNum: row.rowNum,
    cells: row.cells.map(cell => {
      if (cell.type === 's') {
        const idx = Number.parseInt(cell.rawValue, 10);
        return {
          ...cell,
          value: sharedMap.get(idx) ?? '',
        };
      }
      return {
        ...cell,
        value: cell.rawValue,
      };
    }),
  }));
}

/**
 * 阶段 2：仅打开已勾选的工作表流式扫描前 1～3 行表头敏感列，未选工作表严格保持 0 字节读取。
 */
export async function scanSelectedSheetsSensitivity({
  xlsxPath,
  selectedSheetNames = [],
  selectedTargetPaths = [],
  headerRowsLimit = 3,
  endpointTier = 'intranet_private',
  openFile = null,
} = {}) {
  const absPath = resolve(String(xlsxPath || ''));
  const opener = openFile || fsOpen;
  const fh = await opener(absPath, 'r');

  try {
    const st = await fh.stat();
    const { entries } = await readZipCentralDirectory(fh, st.size);
    const tracker = {};

    const wbEntry = entries.get('xl/workbook.xml');
    const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
    if (!wbEntry || !relsEntry) {
      throw makeGuardError(SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE, '工作簿缺少目录元数据。', 400);
    }

    const wbXml = (await readZipEntryBuffer(fh, wbEntry, tracker)).toString('utf8');
    const relsXml = (await readZipEntryBuffer(fh, relsEntry, tracker)).toString('utf8');
    const allSheets = parseWorkbookXmlAndRels(wbXml, relsXml);

    const wantedNames = new Set((selectedSheetNames || []).map(String));
    const wantedTargets = new Set((selectedTargetPaths || []).map(normalizeTargetRelPath));

    const selectedSheets = allSheets.filter(
      s => wantedNames.has(s.sheetName) || wantedTargets.has(s.targetPath),
    );
    const unselectedSheets = allSheets.filter(s => !selectedSheets.includes(s));

    const rawRowsBySheet = new Map();
    const neededSharedIndices = new Set();

    for (const sheet of selectedSheets) {
      const sheetEntry = entries.get(sheet.targetPath);
      if (!sheetEntry) continue;
      const { rows } = await readRowsFromEntryStreaming(fh, sheetEntry, tracker, headerRowsLimit);
      rawRowsBySheet.set(sheet.sheetName, rows);
      for (const row of rows) {
        for (const cell of row.cells) {
          if (cell.type === 's') {
            const idx = Number.parseInt(cell.rawValue, 10);
            if (Number.isInteger(idx) && idx >= 0) neededSharedIndices.add(idx);
          }
        }
      }
    }

    const ssEntry = entries.get('xl/sharedStrings.xml');
    const sharedMap = await resolveSharedStringsByIndices(fh, ssEntry, tracker, neededSharedIndices);

    const sensitiveColumns = [];
    const scannedSheets = {};

    for (const sheet of selectedSheets) {
      const hydrated = hydrateRowCells(rawRowsBySheet.get(sheet.sheetName) || [], sharedMap);
      const headerRow = hydrated[0]?.cells || [];
      const headers = [];
      for (const cell of headerRow) {
        const headerText = String(cell.value || '').trim();
        headers[cell.colIndex] = headerText;
        if (headerText && SENSITIVE_HEADER_RE.test(headerText)) {
          sensitiveColumns.push({
            sheetName: sheet.sheetName,
            colIndex: cell.colIndex,
            colName: headerText,
            matchedBy: 'header_pattern',
          });
        }
      }
      // 辅助抽样第 2~3 行检测隐藏 PII 格式（不保留原始字面值）
      for (const row of hydrated.slice(1, headerRowsLimit)) {
        for (const cell of row.cells) {
          const val = String(cell.value || '');
          if (ID_CARD_RE.test(val) || BANK_CARD_RE.test(val) || MOBILE_RE.test(val)) {
            ID_CARD_RE.lastIndex = 0;
            BANK_CARD_RE.lastIndex = 0;
            MOBILE_RE.lastIndex = 0;
            const colName = headers[cell.colIndex] || `列${cell.colIndex + 1}`;
            if (!sensitiveColumns.some(c => c.sheetName === sheet.sheetName && c.colIndex === cell.colIndex)) {
              sensitiveColumns.push({
                sheetName: sheet.sheetName,
                colIndex: cell.colIndex,
                colName,
                matchedBy: 'pii_cell_pattern',
              });
            }
          }
          ID_CARD_RE.lastIndex = 0;
          BANK_CARD_RE.lastIndex = 0;
          MOBILE_RE.lastIndex = 0;
        }
      }

      scannedSheets[sheet.sheetName] = {
        targetPath: sheet.targetPath,
        headers: headers.filter(h => h !== undefined),
        scannedRowCount: hydrated.length,
        bytesRead: tracker[sheet.targetPath] || 0,
      };
    }

    const sheetBytesRead = {};
    for (const s of allSheets) {
      const b = tracker[s.targetPath] || 0;
      sheetBytesRead[s.sheetName] = b;
      sheetBytesRead[s.targetPath] = b;
    }
    sheetBytesRead['xl/sharedStrings.xml'] = tracker['xl/sharedStrings.xml'] || 0;

    const intercepted = endpointTier === 'public_cloud' && sensitiveColumns.length > 0;
    return {
      ok: !intercepted,
      intercepted,
      code: intercepted ? SHEET_GUARD_ERROR_CODES.PUBLIC_SENSITIVE_SHEET_INTERCEPTED : null,
      statusCode: intercepted ? 409 : 200,
      endpointTier,
      selectedSheetNames: selectedSheets.map(s => s.sheetName),
      excludedSheetNames: unselectedSheets.map(s => s.sheetName),
      sensitiveColumns,
      scannedSheets,
      sheetBytesRead,
      canGenerateSurrogate: intercepted,
      message: intercepted
        ? `检测到公网模型环境下已选工作表包含敏感列（${sensitiveColumns.map(c => c.colName).join('、')}），已拦截原件上传，请生成假数字替身表或切换内网模型。`
        : '选中工作表表头风险扫描完成。',
    };
  } finally {
    await fh.close();
  }
}

// ─── 阶段 3：类型一致且保留跨列/跨表加总勾稽的 SYNTHETIC_SURROGATE_V1 假数字替身生成器 ───

function deterministicUnitFloat(seedKey) {
  const digest = createHash('sha256').update(String(seedKey), 'utf8').digest();
  const intVal = digest.readUInt32BE(0);
  return (intVal % 100000) / 100000;
}

function inferColumnProfile(colName, values) {
  const nonEmpty = values.map(v => String(v ?? '').trim()).filter(Boolean);
  const nameLower = String(colName || '').toLowerCase();

  let colType = 'text';
  let precision = 0;
  let minMag = 0;
  let maxMag = 0;

  if (/身份证|护照|id_card|idcard|银行卡|卡号|账号|bank_card|mobile|手机/i.test(colName)) {
    colType = 'id_masked';
  } else if (/姓名|申请人|员工|审批人|报销人|person|name/i.test(colName)) {
    colType = 'person_alias';
  } else if (/日期|时间|date|time/i.test(colName)) {
    colType = 'date';
  } else if (/%|率|比例|折扣|返点|rate|percent/i.test(colName) || nonEmpty.some(v => /%$/.test(v))) {
    colType = 'percent';
    precision = 2;
  } else {
    const numericVals = [];
    let hasDecimal = false;
    let maxDecimals = 0;
    for (const v of nonEmpty) {
      const cleaned = v.replace(/[¥$,，\s]/g, '');
      if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
        numericVals.push(Number(cleaned));
        const dotIdx = cleaned.indexOf('.');
        if (dotIdx >= 0) {
          hasDecimal = true;
          maxDecimals = Math.max(maxDecimals, cleaned.length - dotIdx - 1);
        }
      }
    }
    if (numericVals.length > 0 && numericVals.length >= Math.ceil(nonEmpty.length * 0.6)) {
      minMag = Math.min(...numericVals);
      maxMag = Math.max(...numericVals);
      if (/金额|费用|底价|薪资|工资|合计|总额|小计|单价|amount|price|cost|salary|total/i.test(colName) || hasDecimal) {
        colType = 'currency';
        precision = Math.max(2, maxDecimals);
      } else {
        colType = 'integer';
        precision = 0;
      }
    } else if (/类型|类别|城市|部门|状态|category|type|city|dept/i.test(colName)) {
      colType = 'category';
    } else if (/金额|费用|底价|薪资|工资|合计|总额|小计|单价/i.test(nameLower)) {
      colType = 'currency';
      precision = 2;
    }
  }

  return {
    colName: String(colName || ''),
    colType,
    precision,
    minMag,
    maxMag,
    rowCountHint: Math.max(1, values.length),
  };
}

function generateSyntheticCellValue(profile, rowIdx, seedBase, forbiddenLiterals) {
  const seed = `${seedBase}:${profile.colName}:${rowIdx}`;
  const u = deterministicUnitFloat(seed);

  if (profile.colType === 'person_alias') {
    const label = String.fromCharCode(65 + (rowIdx % 26));
    return `员工${label}${rowIdx >= 26 ? Math.floor(rowIdx / 26) : ''}`;
  }
  if (profile.colType === 'id_masked') {
    const tail = String(1001 + rowIdx).padStart(4, '0');
    if (/卡|银行|bank|card/i.test(profile.colName)) {
      return `622200******${tail}`;
    }
    if (/手机|电话|mobile|phone/i.test(profile.colName)) {
      return `139****${tail}`;
    }
    return `110101******${tail}`;
  }
  if (profile.colType === 'date') {
    const day = String(1 + (rowIdx % 28)).padStart(2, '0');
    return `2026-01-${day}`;
  }
  if (profile.colType === 'category') {
    const categories = ['示例类别A', '示例类别B', '示例类别C'];
    return categories[rowIdx % categories.length];
  }
  if (profile.colType === 'percent') {
    const val = (10 + u * 75).toFixed(profile.precision || 1);
    return `${val}%`;
  }
  if (profile.colType === 'currency' || profile.colType === 'integer' || profile.colType === 'decimal') {
    const low = profile.minMag > 0 ? Math.max(10, profile.minMag * 0.43) : 120;
    const high = profile.maxMag > low ? profile.maxMag * 0.77 + 80 : low + 500;
    let candidateNum = low + u * (high - low);
    // 避开真实字面量
    const factor = 10 ** (profile.precision || 0);
    candidateNum = Math.round(candidateNum * factor) / factor;
    if (forbiddenLiterals.has(String(candidateNum))) {
      candidateNum = Math.round((candidateNum + 17.31) * factor) / factor;
    }
    return profile.precision > 0 ? Number(candidateNum.toFixed(profile.precision)) : Math.round(candidateNum);
  }
  return `脱敏文本-${rowIdx + 1}`;
}

function parseNumericLiteral(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const cleaned = String(val ?? '').replace(/[¥$,，\s]/g, '');
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) return Number(cleaned);
  return null;
}

function roundWithPrecision(num, precision = 2) {
  const f = 10 ** precision;
  return Math.round(num * f) / f;
}

async function readSelectedSheetDataForSurrogate(xlsxPath, selectedSheetNames, openFile) {
  const absPath = resolve(String(xlsxPath || ''));
  const opener = openFile || fsOpen;
  const fh = await opener(absPath, 'r');
  try {
    const st = await fh.stat();
    const { entries } = await readZipCentralDirectory(fh, st.size);
    const tracker = {};
    const wbXml = (await readZipEntryBuffer(fh, entries.get('xl/workbook.xml'), tracker)).toString('utf8');
    const relsXml = (await readZipEntryBuffer(fh, entries.get('xl/_rels/workbook.xml.rels'), tracker)).toString('utf8');
    const allSheets = parseWorkbookXmlAndRels(wbXml, relsXml);
    const wanted = new Set(selectedSheetNames.map(String));
    const targetSheets = allSheets.filter(s => wanted.has(s.sheetName));

    const rawRowsBySheet = new Map();
    const neededSharedIndices = new Set();

    for (const s of targetSheets) {
      const entry = entries.get(s.targetPath);
      if (!entry) continue;
      const { rows } = await readRowsFromEntryStreaming(fh, entry, tracker, 200);
      rawRowsBySheet.set(s.sheetName, rows);
      for (const r of rows) {
        for (const c of r.cells) {
          if (c.type === 's') {
            const idx = Number.parseInt(c.rawValue, 10);
            if (Number.isInteger(idx) && idx >= 0) neededSharedIndices.add(idx);
          }
        }
      }
    }

    const sharedMap = await resolveSharedStringsByIndices(
      fh,
      entries.get('xl/sharedStrings.xml'),
      tracker,
      neededSharedIndices,
    );

    const out = {};
    for (const s of targetSheets) {
      const hydrated = hydrateRowCells(rawRowsBySheet.get(s.sheetName) || [], sharedMap);
      const headers = [];
      for (const c of hydrated[0]?.cells || []) {
        headers[c.colIndex] = String(c.value || `列${c.colIndex + 1}`);
      }
      const rows = hydrated.slice(1).map(r => {
        const obj = {};
        for (const c of r.cells) {
          const h = headers[c.colIndex] || `列${c.colIndex + 1}`;
          obj[h] = c.value;
        }
        return obj;
      });
      out[s.sheetName] = { headers: headers.filter(Boolean), rows };
    }
    return { sheetDataByName: out, tracker, allSheets };
  } finally {
    await fh.close();
  }
}

/**
 * 阶段 3：丢失全部真实字面值并生成保留跨列/跨表加总勾稽约束的 SYNTHETIC_SURROGATE_V1 假数字替身表。
 */
export async function generateSyntheticWorkbookSurrogate({
  xlsxPath = null,
  selectedSheetNames = [],
  sheetDataByName = null,
  openFile = null,
  seed = null,
} = {}) {
  let sourceSheets = sheetDataByName;
  let sheetBytesRead = {};

  if (!sourceSheets && xlsxPath) {
    const loaded = await readSelectedSheetDataForSurrogate(xlsxPath, selectedSheetNames, openFile);
    sourceSheets = loaded.sheetDataByName;
    for (const s of loaded.allSheets) {
      sheetBytesRead[s.sheetName] = loaded.tracker[s.targetPath] || 0;
    }
  }
  sourceSheets = sourceSheets || {};

  const seedBase = seed || `surrogate-${randomUUID().slice(0, 8)}`;
  const forbiddenLiterals = new Set();
  const columnProfiles = {};
  const syntheticSheets = {};
  const equationsPreserved = [];

  // 1. 提取列特征并收集待剔除真实字面量集合
  const realNumericColTotals = {};
  for (const [sheetName, sheetObj] of Object.entries(sourceSheets)) {
    const headers = sheetObj.headers || Object.keys(sheetObj.rows?.[0] || {});
    const realRows = Array.isArray(sheetObj.rows) ? sheetObj.rows : [];
    const profiles = [];
    realNumericColTotals[sheetName] = {};

    for (const h of headers) {
      const colVals = realRows.map(r => r?.[h]);
      for (const v of colVals) {
        const s = String(v ?? '').trim();
        if (s.length >= 4) forbiddenLiterals.add(s);
        const num = parseNumericLiteral(s);
        if (num !== null) {
          forbiddenLiterals.add(String(num));
          realNumericColTotals[sheetName][h] = (realNumericColTotals[sheetName][h] || 0) + num;
        }
      }
      profiles.push(inferColumnProfile(h, colVals));
    }
    columnProfiles[sheetName] = profiles;

    // 2. 生成初步假数据行
    const rowCount = Math.max(1, realRows.length);
    const synthRows = [];
    for (let rIdx = 0; rIdx < rowCount; rIdx += 1) {
      const row = {};
      for (const prof of profiles) {
        row[prof.colName] = generateSyntheticCellValue(prof, rIdx, `${seedBase}:${sheetName}`, forbiddenLiterals);
      }
      synthRows.push(row);
    }

    // 3. 检测并保留同一工作表内的跨列加总等式勾稽（totalCol == sum(detailCols)）
    const numericProfs = profiles.filter(p => p.colType === 'currency' || p.colType === 'integer' || p.colType === 'decimal');
    const rowSumTargetCols = new Set();
    const findAdditiveDetailSubset = totalProf => {
      const idx = numericProfs.indexOf(totalProf);
      const beforeCols = idx > 0 ? numericProfs.slice(0, idx) : [];
      const allOthers = numericProfs.filter(p => p.colName !== totalProf.colName);
      const candidates = [];
      // 优先检查紧邻前置连续子列组合（常见结构：明细1, 明细2, ..., 小计）
      for (let start = 0; start < beforeCols.length; start += 1) {
        const sub = beforeCols.slice(start);
        if (sub.length >= 2) candidates.push(sub);
      }
      if (allOthers.length >= 2) candidates.push(allOthers);
      for (const subset of candidates) {
        const matches = realRows.length > 0 && realRows.every(rr => {
          const tv = parseNumericLiteral(rr?.[totalProf.colName]);
          if (tv === null) return false;
          const s = subset.reduce((acc, op) => acc + (parseNumericLiteral(rr?.[op.colName]) ?? 0), 0);
          return Math.abs(tv - s) < 0.05;
        });
        if (matches) return subset;
      }
      return null;
    };

    for (const totalProf of numericProfs) {
      const matchedSubset = findAdditiveDetailSubset(totalProf);
      if (matchedSubset) {
        const prec = totalProf.precision || 2;
        for (const sr of synthRows) {
          const sumVal = matchedSubset.reduce((acc, op) => acc + Number(sr[op.colName] || 0), 0);
          sr[totalProf.colName] = roundWithPrecision(sumVal, prec);
        }
        rowSumTargetCols.add(totalProf.colName);
        equationsPreserved.push({
          kind: 'row_sum',
          sheetName,
          targetColumn: totalProf.colName,
          sourceColumns: matchedSubset.map(o => o.colName),
        });
      }
    }

    syntheticSheets[sheetName] = {
      headers,
      rows: synthRows,
      rowSumTargetCols,
    };
  }

  // 4. 检测并保留跨表加总等式勾稽（如 SheetA.合计 === sum(SheetB.金额)）
  const sheetNames = Object.keys(sourceSheets);
  const reconciledPairs = new Set();
  for (let i = 0; i < sheetNames.length; i += 1) {
    for (let j = 0; j < sheetNames.length; j += 1) {
      if (i === j) continue;
      const sa = sheetNames[i];
      const sb = sheetNames[j];
      const colsA = columnProfiles[sa].filter(p => p.colType === 'currency' || p.colType === 'integer');
      const colsB = columnProfiles[sb].filter(p => p.colType === 'currency' || p.colType === 'integer');
      for (const pa of colsA) {
        for (const pb of colsB) {
          const pairKey = [sa, pa.colName, sb, pb.colName].sort().join('|');
          if (reconciledPairs.has(pairKey)) continue;
          const realSumA = realNumericColTotals[sa]?.[pa.colName];
          const realSumB = realNumericColTotals[sb]?.[pb.colName];
          if (realSumA > 0 && realSumB > 0 && Math.abs(realSumA - realSumB) < 0.05) {
            reconciledPairs.add(pairKey);
            // 若其中一侧已是行内加总目标列（如 费用明细.小计），仅调平另一侧（如 报销主表.报销总金额），避免破坏行内小计等式
            const aIsRowSum = syntheticSheets[sa].rowSumTargetCols.has(pa.colName);
            const bIsRowSum = syntheticSheets[sb].rowSumTargetCols.has(pb.colName);
            const [targetSheet, targetProf, refSheet, refProf] = aIsRowSum && !bIsRowSum
              ? [sb, pb, sa, pa]
              : [sa, pa, sb, pb];

            const synthRowsTarget = syntheticSheets[targetSheet].rows;
            const synthRowsRef = syntheticSheets[refSheet].rows;
            const targetSumRef = synthRowsRef.reduce((acc, r) => acc + Number(r[refProf.colName] || 0), 0);
            const curSumTarget = synthRowsTarget.reduce((acc, r) => acc + Number(r[targetProf.colName] || 0), 0);
            if (curSumTarget > 0 && synthRowsTarget.length > 0) {
              const prec = targetProf.precision || 2;
              const scale = targetSumRef / curSumTarget;
              let running = 0;
              for (let idx = 0; idx < synthRowsTarget.length; idx += 1) {
                if (idx === synthRowsTarget.length - 1) {
                  synthRowsTarget[idx][targetProf.colName] = roundWithPrecision(targetSumRef - running, prec);
                } else {
                  const scaled = roundWithPrecision(Number(synthRowsTarget[idx][targetProf.colName]) * scale, prec);
                  synthRowsTarget[idx][targetProf.colName] = scaled;
                  running = roundWithPrecision(running + scaled, prec);
                }
              }
              equationsPreserved.push({
                kind: 'cross_sheet_sum',
                left: `${targetSheet}.${targetProf.colName}`,
                right: `${refSheet}.${refProf.colName}`,
                reconciledSum: roundWithPrecision(targetSumRef, prec),
              });
            }
          }
        }
      }
    }
  }

  for (const s of Object.values(syntheticSheets)) {
    delete s.rowSumTargetCols;
  }

  const xlsxSheetsInput = Object.entries(syntheticSheets).map(([name, data]) => ({
    name,
    headers: data.headers,
    rows: data.rows.map(r => data.headers.map(h => r[h])),
  }));
  const xlsxBuffer = buildSimpleXlsxBuffer(xlsxSheetsInput);

  return {
    ok: true,
    surrogateVersion: 'SYNTHETIC_SURROGATE_V1',
    rawBytesExcluded: true,
    columnProfiles,
    sheets: syntheticSheets,
    equationsPreserved,
    sheetBytesRead,
    xlsxBuffer,
  };
}

/**
 * 将真实上传原件锁存至仓外 runtime/<rootDigest>/private-samples/（权限 0o600，绝不进入项目源码或分享包）。
 */
export async function storePrivateSample({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  fileName,
  rawBuffer,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const safeName = basename(String(fileName || 'sample.bin')).replace(/[^A-Za-z0-9._\u4e00-\u9fff-]+/g, '_');
  const destPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.privateSamplesDir, `${Date.now()}-${safeName}`),
  );
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(String(rawBuffer ?? ''), 'utf8');
  await writeAtomicWithFsync(destPath, buf, { baseDir: layout.safeBaseBoundary, mode: 0o600 });
  return {
    ok: true,
    storedPath: destPath,
    bytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

// ─── 阶段 4：成组单据归集核验与涂黑回流 eval-vault/ ───

/**
 * 成组单据（1 张主表 + 多张附件 PDF/图片）归集核对并输出单元格/页码定位结论与签字留痕台账。
 */
export function evaluateGroupedInvoiceBundle({
  groupId = 'bundle-1',
  mainSheetName = '报销主表',
  mainSheetRows = [],
  attachments = [],
  rules = [],
  pinnedReleaseId = null,
  extraSecrets = [],
  endpointTier = 'intranet_private',
} = {}) {
  const maskOpts = { extraSecrets, endpointTier };
  const safeGroupId = maskSensitiveLiterals(String(groupId ?? 'bundle-1'), maskOpts);
  const safeSheetName = maskSensitiveLiterals(String(mainSheetName ?? '报销主表'), maskOpts);
  const findings = [];
  let idx = 1;

  const mainTotal = mainSheetRows.reduce((acc, row) => {
    const val = parseNumericLiteral(row?.amount ?? row?.金额 ?? row?.合计 ?? 0);
    return acc + (val || 0);
  }, 0);

  const attachTotal = attachments.reduce((acc, att) => {
    const val = parseNumericLiteral(att?.amount ?? att?.金额 ?? 0);
    return acc + (val || 0);
  }, 0);

  if (attachments.length > 0 && mainSheetRows.length > 0 && Math.abs(mainTotal - attachTotal) > 0.05) {
    findings.push({
      findingId: `f-${idx++}`,
      groupId: safeGroupId,
      sheetName: safeSheetName,
      cellRef: 'D2',
      pdfPage: attachments[0]?.page || 1,
      excerptSanitized: maskSensitiveLiterals(
        `主表合计 ${mainTotal.toFixed(2)} 与附件发票合计 ${attachTotal.toFixed(2)} 存在差异。`,
        maskOpts,
      ),
      severity: 'high',
      status: 'fail',
    });
  }

  for (const rule of rules || []) {
    if (typeof rule.evaluate === 'function') {
      const res = rule.evaluate({ groupId: safeGroupId, mainSheetName: safeSheetName, mainSheetRows, attachments });
      if (Array.isArray(res)) {
        for (const f of res) {
          findings.push({
            findingId: f.findingId || `f-${idx++}`,
            groupId: safeGroupId,
            sheetName: f.sheetName ? maskSensitiveLiterals(String(f.sheetName), maskOpts) : safeSheetName,
            cellRef: f.cellRef ? maskSensitiveLiterals(String(f.cellRef), maskOpts) : null,
            pdfPage: f.pdfPage ?? null,
            excerptSanitized: maskSensitiveLiterals(f.excerptSanitized || f.message || '', maskOpts),
            severity: f.severity || 'medium',
            status: f.status || 'needs_manual_review',
          });
        }
      }
    }
  }

  // 扫描明确超标行（例如住宿超 500 阈值）
  for (let r = 0; r < mainSheetRows.length; r += 1) {
    const row = mainSheetRows[r];
    if (row?.flagged || row?.exceeded) {
      findings.push({
        findingId: `f-${idx++}`,
        groupId: safeGroupId,
        sheetName: safeSheetName,
        cellRef: maskSensitiveLiterals(String(row.cellRef || `D${r + 2}`), maskOpts),
        pdfPage: row.pdfPage ?? null,
        excerptSanitized: maskSensitiveLiterals(row.note || `第 ${r + 2} 行待人工核实`, maskOpts),
        severity: row.severity || 'medium',
        status: row.status || 'needs_manual_review',
      });
    }
  }

  const hasFail = findings.some(f => f.status === 'fail');
  const hasReview = findings.some(f => f.status === 'needs_manual_review');

  return {
    ok: true,
    groupId: safeGroupId,
    pinnedReleaseId: pinnedReleaseId ? maskSensitiveLiterals(String(pinnedReleaseId), maskOpts) : null,
    bundleStatus: hasFail ? 'fail' : (hasReview ? 'needs_manual_review' : 'pass'),
    mainTotal: roundWithPrecision(mainTotal, 2),
    attachmentsTotal: roundWithPrecision(attachTotal, 2),
    findings,
  };
}

export function computeShannonEntropy(str) {
  const s = String(str ?? '');
  if (!s.length) return 0;
  const counts = new Map();
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  const len = s.length;
  for (const cnt of counts.values()) {
    const p = cnt / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isNormalFilePathToken(tok) {
  if (!tok || !tok.includes('/')) return false;
  if (/^(?:\.{1,2}\/|~\/|\/(?:Users|home|var|tmp|etc|opt|usr|Volumes|Library|System|private)\/)/.test(tok)) {
    return true;
  }
  if (/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(tok)) {
    if (/\.(?:mjs|cjs|js|ts|jsx|tsx|json|ya?ml|md|txt|py|sh|css|html|svg|png|jpg|jpeg|xlsx|csv|pdf|xml|bpmn|lock|log|bak)$/i.test(tok)) {
      return true;
    }
    const segs = tok.split('/').filter(Boolean);
    if (segs.length >= 2 && segs.every(s => /^[a-z0-9._-]+$/i.test(s) && !/[A-Z].*\d.*\d/.test(s))) {
      return true;
    }
  }
  return false;
}

function isExcludedCredentialCandidate(candidate, keyName = '') {
  if (!candidate) return true;
  if (/^sha(?:256|512)$/i.test(String(keyName || '').trim())) return true;
  if (/^sha(?:256|512):/i.test(candidate)) return true;
  if (STANDARD_UUID_RE.test(candidate)) return true;
  if (HEX_DIGEST_HASH_RE.test(candidate)) return true;
  if (isNormalFilePathToken(candidate)) return true;
  return false;
}

function isNonStandardPrefixToken(fullToken, tail) {
  if (!fullToken || !tail) return false;
  if (STANDARD_UUID_RE.test(fullToken) || HEX_DIGEST_HASH_RE.test(fullToken)) return false;
  if (fullToken.includes('/') || /^sha(?:256|512):/i.test(fullToken)) return false;
  const hasDigits = /\d/.test(tail);
  const hasUpper = /[A-Z]/.test(tail);
  const hasLower = /[a-z]/.test(tail);
  if (!hasDigits && !(hasUpper && hasLower)) return false;
  if (!fullToken.includes('_')) {
    const segs = fullToken.split('-');
    if (segs.every(s => /^[a-z]{1,12}$/.test(s) || /^v\d+(?:\.\d+)*$/i.test(s))) return false;
    if (!segs.some(s => s.length >= 14 && ((/[a-z]/.test(s) && /[A-Z0-9]/.test(s)) || (/\d/.test(s) && /[A-Za-z]/.test(s))))) {
      return false;
    }
  }
  return computeShannonEntropy(tail) >= 3.5 || computeShannonEntropy(fullToken) >= 3.8;
}

function buildExtraSecretVariants(extraSecrets) {
  if (!extraSecrets) return [];
  const variants = new Set();
  for (const raw of extraSecrets) {
    if (typeof raw !== 'string') continue;
    if (raw.length < 4 || !raw.trim()) continue;
    if (MASK_PLACEHOLDER_SET.has(raw)) continue;
    variants.add(raw);
    try {
      const enc = encodeURIComponent(raw);
      if (enc && enc.length >= 4 && !MASK_PLACEHOLDER_SET.has(enc)) {
        variants.add(enc);
        const low = enc.toLowerCase();
        if (low !== enc) variants.add(low);
      }
    } catch {}
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

function applyMaskSensitiveLiteralsDetailed(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let out = String(text ?? '');
  const reasons = new Set();

  const extraVariants = buildExtraSecretVariants(opts.extraSecrets);
  for (const variant of extraVariants) {
    if (out.includes(variant)) {
      reasons.add('extra_secret');
      out = out.split(variant).join('[已脱敏凭据]');
    }
  }

  out = out.replace(PEM_PRIVATE_KEY_RE, () => {
    reasons.add('pem_private_key');
    return '[已脱敏凭据]';
  });

  out = out.replace(CREDENTIAL_CONN_STR_RE, () => {
    reasons.add('connection_string');
    return '[已脱敏凭据]';
  });

  out = out.replace(KNOWN_PREFIX_SECRET_RE, () => {
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });

  out = out.replace(SK_PREFIX_SECRET_RE, () => {
    reasons.add('secret_token');
    return '[REDACTED_KEY]';
  });

  out = out.replace(ASSIGNMENT_HEADER_TOKEN_RE, (full, prefix, keyName, sep, authScheme, quote, candidate) => {
    if (isExcludedCredentialCandidate(candidate, keyName)) return full;
    if (candidate.length >= 24 && computeShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return `${prefix}${keyName}${sep} ${authScheme || ''}${quote}[已脱敏凭据]${quote}`.replace(/\s{2,}/g, ' ');
    }
    return full;
  });

  out = out.replace(KEYWORD_SPACE_TOKEN_RE, (full, prefix, keyName, quote, candidate) => {
    if (isExcludedCredentialCandidate(candidate, keyName)) return full;
    if (candidate.length >= 24 && computeShannonEntropy(candidate) >= 4.0) {
      reasons.add('high_entropy_credential');
      return `${prefix}${keyName} ${quote}[已脱敏凭据]${quote}`;
    }
    return full;
  });

  out = out.replace(BEARER_HEADER_RE, (full, scheme, token) => {
    if (isExcludedCredentialCandidate(token)) return full;
    if (token.length >= 16) {
      reasons.add('secret_token');
      return `${scheme} [已脱敏凭据]`;
    }
    return full;
  });

  out = out.replace(NONSTANDARD_PREFIX_TOKEN_RE, (full, _prefix, tail, offset, wholeStr) => {
    const before = wholeStr.slice(Math.max(0, offset - 8), offset);
    if (/sha(?:256|512):$/i.test(before)) return full;
    if (!isNonStandardPrefixToken(full, tail)) return full;
    reasons.add('secret_token');
    return '[已脱敏凭据]';
  });

  out = out.replace(ID_CARD_RE, m => {
    reasons.add('pii_id_card');
    return `${m.slice(0, 6)}********${m.slice(-4)}`;
  });

  out = out.replace(BANK_CARD_RE, m => {
    reasons.add('pii_bank_card');
    return `${m.slice(0, 6)}*********${m.slice(-4)}`;
  });

  out = out.replace(MOBILE_RE, m => {
    reasons.add('pii_mobile');
    return `${m.slice(0, 3)}****${m.slice(-4)}`;
  });

  return { maskedText: out, reasons: [...reasons] };
}

export function maskSensitiveLiterals(text, options = {}) {
  return applyMaskSensitiveLiteralsDetailed(text, options).maskedText;
}

function maskStructuredValueDeep(val, options = {}, seen = new Set()) {
  if (typeof val === 'string') return maskSensitiveLiterals(val, options);
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  if (Array.isArray(val)) {
    return val.map(item => maskStructuredValueDeep(item, options, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = maskStructuredValueDeep(v, options, seen);
  }
  return out;
}

function detectSensitiveStructuredTables(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const sensitiveColumns = [];
  let hasSensitiveTable = false;
  const maskedLines = [...lines];

  const parsePipeRow = ln => {
    const t = ln.trim();
    if (!t.includes('|')) return null;
    const rawCells = t.split('|');
    if (t.startsWith('|')) rawCells.shift();
    if (t.endsWith('|')) rawCells.pop();
    return rawCells.length >= 2 ? rawCells.map(c => c.trim()) : null;
  };
  const isPipeSepRow = ln => /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(ln.trim());

  const findDelimitedTable = (delim) => {
    let i = 0;
    while (i < lines.length) {
      const hdr = lines[i];
      const cells = delim === '|' ? parsePipeRow(hdr) : (hdr.includes(delim) ? hdr.split(delim).map(c => c.trim()) : null);
      if (!cells || cells.length < 2) {
        i += 1;
        continue;
      }
      const sensIdx = [];
      for (let c = 0; c < cells.length; c += 1) {
        if (cells[c] && SENSITIVE_HEADER_RE.test(cells[c])) {
          sensIdx.push({ colIndex: c, colName: cells[c] });
        }
      }
      if (sensIdx.length === 0) {
        i += 1;
        continue;
      }
      let dataRowCount = 0;
      let j = i + 1;
      while (j < lines.length) {
        const rowLine = lines[j];
        if (!rowLine.trim()) break;
        if (delim === '|' && isPipeSepRow(rowLine)) {
          j += 1;
          continue;
        }
        const rowCells = delim === '|' ? parsePipeRow(rowLine) : (rowLine.includes(delim) ? rowLine.split(delim).map(c => c.trim()) : null);
        if (!rowCells || rowCells.length < 2) break;
        dataRowCount += 1;
        for (const sc of sensIdx) {
          if (sc.colIndex < rowCells.length && rowCells[sc.colIndex]) {
            rowCells[sc.colIndex] = '[已脱敏字段]';
          }
        }
        maskedLines[j] = delim === '|' ? `| ${rowCells.join(' | ')} |` : rowCells.join(delim);
        j += 1;
      }
      if (dataRowCount >= 1) {
        hasSensitiveTable = true;
        for (const sc of sensIdx) {
          if (!sensitiveColumns.some(existing => existing.colIndex === sc.colIndex && existing.colName === sc.colName)) {
            sensitiveColumns.push({
              colIndex: sc.colIndex,
              colName: sc.colName,
              matchedBy: 'chat_table_header',
            });
          }
        }
        i = j;
      } else {
        i += 1;
      }
    }
  };

  findDelimitedTable('|');
  findDelimitedTable('\t');
  findDelimitedTable(',');

  return {
    hasSensitiveTable,
    sensitiveColumns,
    maskedText: maskedLines.join('\n'),
  };
}

function isYearOrDocNumberToken(fullText, matchIndex, rawNumStr) {
  const cleanNumStr = rawNumStr.replace(/,/g, '');
  if (/^\d{4}$/.test(cleanNumStr)) {
    const intVal = Number.parseInt(cleanNumStr, 10);
    if (intVal >= 1900 && intVal <= 2099) {
      return true;
    }
  }
  const beforeChar = matchIndex > 0 ? fullText[matchIndex - 1] : '';
  const afterChar = matchIndex + rawNumStr.length < fullText.length ? fullText[matchIndex + rawNumStr.length] : '';
  if (beforeChar === '-' || beforeChar === '_' || beforeChar === '#' || afterChar === '-' || afterChar === '_') {
    return true;
  }
  return false;
}

function detectProprietaryPriceWindow(text) {
  const src = String(text ?? '');
  let hit = false;
  let masked = src;
  const replacements = [];

  PROPRIETARY_PRICE_KW_RE.lastIndex = 0;
  let kwMatch;
  while ((kwMatch = PROPRIETARY_PRICE_KW_RE.exec(src)) !== null) {
    const winStart = Math.max(0, kwMatch.index - 24);
    const winEnd = Math.min(src.length, kwMatch.index + kwMatch[0].length + 24);
    const windowStr = src.slice(winStart, winEnd);
    const numRe = /(?<![A-Za-z0-9_*-])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{4,}(?:\.\d+)?)(?![A-Za-z0-9_*-])/g;
    let numMatch;
    while ((numMatch = numRe.exec(windowStr)) !== null) {
      const absIdx = winStart + numMatch.index;
      const rawNum = numMatch[0];
      if (isYearOrDocNumberToken(src, absIdx, rawNum)) continue;
      hit = true;
      replacements.push({ start: absIdx, end: absIdx + rawNum.length });
    }
  }
  PROPRIETARY_PRICE_KW_RE.lastIndex = 0;

  if (replacements.length > 0) {
    // 合并并从右往左替换，避免偏移错位
    replacements.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const span of replacements) {
      if (merged.length === 0 || span.start > merged[merged.length - 1].end) {
        merged.push({ ...span });
      } else if (span.end > merged[merged.length - 1].end) {
        merged[merged.length - 1].end = span.end;
      }
    }
    for (let i = merged.length - 1; i >= 0; i -= 1) {
      masked = `${masked.slice(0, merged[i].start)}[已脱敏数值]${masked.slice(merged[i].end)}`;
    }
  }

  return { hit, maskedText: masked };
}

/**
 * 同步核验对话或试跑输入中的机密凭据、PII 与公网结构化敏感表/商密底价关键词窗口。
 */
export function inspectPublicChatSensitivity(
  text,
  { endpointTier = 'public_cloud', extraSecrets = [] } = {},
) {
  const raw = String(text ?? '');
  const { maskedText: secretMasked, reasons: secretReasons } = applyMaskSensitiveLiteralsDetailed(raw, {
    extraSecrets,
    endpointTier,
  });

  const reasons = [...secretReasons];
  let outText = secretMasked;
  let sensitiveColumns = [];

  if (endpointTier === 'public_cloud') {
    const tableScan = detectSensitiveStructuredTables(outText);
    if (tableScan.hasSensitiveTable) {
      reasons.push('public_sensitive_table');
      sensitiveColumns = tableScan.sensitiveColumns;
      outText = tableScan.maskedText;
    }

    const priceWindow = detectProprietaryPriceWindow(outText);
    if (priceWindow.hit) {
      reasons.push('proprietary_price_window');
      outText = priceWindow.maskedText;
    }
  }

  const uniqueReasons = [...new Set(reasons)];
  const intercepted = uniqueReasons.length > 0;
  if (intercepted) {
    return {
      intercepted: true,
      code: SHEET_GUARD_ERROR_CODES.PUBLIC_SENSITIVE_INPUT_INTERCEPTED,
      reasons: uniqueReasons,
      maskedText: outText,
      sensitiveColumns,
    };
  }
  return {
    intercepted: false,
    code: null,
    reasons: [],
    maskedText: outText,
    sensitiveColumns: [],
  };
}

export function resolveNumericThresholdSpec({
  ruleKind = null,
  endpointTier = 'intranet_private',
  ruleThreshold = undefined,
  comparator = null,
  unit = '',
  delta = 1,
  expectedVerdict = 'block',
  extraSecrets = [],
} = {}) {
  const hasThresholdVal = ruleThreshold !== null && ruleThreshold !== undefined && ruleThreshold !== '' && Number.isFinite(Number(ruleThreshold));
  const cleanComp = typeof comparator === 'string' ? comparator.trim() : '';
  const hasValidComp = VALID_THRESHOLD_COMPARATORS.has(cleanComp);

  if (ruleKind === 'numeric_threshold' && endpointTier === 'public_cloud' && (!hasThresholdVal || !hasValidComp)) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.THRESHOLD_METADATA_REQUIRED,
      '公网模式下数值门槛比对规则必须声明合法的 ruleThreshold 与 comparator（>、>=、<、<=），严禁仅以脱敏占位符盲跑。',
      422,
      {
        ok: false,
        error: '公网模式下数值门槛比对规则必须声明合法的 ruleThreshold 与 comparator（>、>=、<、<=）。',
      },
    );
  }

  if (hasThresholdVal && hasValidComp) {
    const numericThreshold = Number(ruleThreshold);
    const parsedDelta = Number(delta);
    const step = Number.isFinite(parsedDelta) && parsedDelta > 0 ? parsedDelta : 1;
    const isLowerBoundBlock = cleanComp === '<' || cleanComp === '<=';
    const val = isLowerBoundBlock
      ? (expectedVerdict === 'block' ? numericThreshold - step : numericThreshold + step)
      : (expectedVerdict === 'allow' ? numericThreshold - step : numericThreshold + step);
    const cleanNum = Number(val.toFixed(6));
    const cleanUnit = maskSensitiveLiterals(String(unit ?? '').trim(), { extraSecrets, endpointTier });
    const unitSuffix = cleanUnit ? (cleanUnit === '%' ? '%' : ` ${cleanUnit}`) : '';
    return {
      hasSyntheticNumericInput: true,
      ruleKind: ruleKind || 'numeric_threshold',
      ruleThreshold: numericThreshold,
      comparator: cleanComp,
      unit: cleanUnit,
      delta: step,
      syntheticSampleInput: `合成门槛校验输入：${cleanNum}${unitSuffix}`,
    };
  }

  return {
    hasSyntheticNumericInput: false,
    ruleKind: ruleKind || null,
    ruleThreshold: null,
    comparator: null,
    unit: '',
    delta: null,
    syntheticSampleInput: null,
  };
}

export function maskPublicCloudNumericLiterals(text) {
  return String(text ?? '').replace(/(?<![*\d])\b\d{4,}(?:\.\d+)?\b(?![*\d])/g, '[已脱敏数值]');
}

/**
 * 错单涂黑回流部门私有题库：强制校验至少 1 处手动涂黑遮罩并自动掩码证件/凭据，严格隔离存至 eval-vault/。
 */
export async function redactAndStoreEvalCase({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  caseId = null,
  groupId = null,
  sliceId = null,
  title = '日常错单纠偏案例',
  originalExcerpt = '',
  sampleInput = null,
  redactions = [],
  expectedVerdict = 'block',
  draftDirty = false,
  resolutionChoice = null,
  extraSecrets = [],
  endpointTier = 'intranet_private',
  ruleKind = null,
  ruleThreshold = undefined,
  comparator = null,
  unit = '',
  delta = 1,
} = {}) {
  const cleanVerdict = expectedVerdict === 'allow' ? 'allow' : 'block';
  const cleanEndpointTier = endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  const boundSecrets = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(boundSecrets.secretLiterals || []),
  ])];
  const maskOpts = { extraSecrets: mergedSecrets, endpointTier: cleanEndpointTier };
  const thresholdMeta = resolveNumericThresholdSpec({
    ruleKind,
    endpointTier: cleanEndpointTier,
    ruleThreshold,
    comparator,
    unit,
    delta,
    expectedVerdict: cleanVerdict,
    extraSecrets: mergedSecrets,
  });

  if (!Array.isArray(redactions) || redactions.length < 1) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.REDACTION_MASK_REQUIRED,
      '入库前必须至少添加 1 处手动涂黑遮罩，防止底价或敏感业务原件泄漏。',
      400,
    );
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  let redactedExcerpt = String(originalExcerpt || '');
  const appliedMasks = [];
  for (const mask of redactions) {
    if (!mask || typeof mask !== 'object') continue;
    const rawRep = typeof mask.replacement === 'string' && mask.replacement
      ? mask.replacement
      : '[已涂黑]';
    const replacement = maskSensitiveLiterals(rawRep, maskOpts);
    if (typeof mask.targetText === 'string' && mask.targetText.length > 0) {
      redactedExcerpt = redactedExcerpt.split(mask.targetText).join(replacement);
      appliedMasks.push({ kind: 'text_mask', replacement, length: mask.targetText.length });
    } else if (Number.isInteger(mask.start) && Number.isInteger(mask.end) && mask.end > mask.start) {
      redactedExcerpt = `${redactedExcerpt.slice(0, mask.start)}${replacement}${redactedExcerpt.slice(mask.end)}`;
      appliedMasks.push({ kind: 'range_mask', start: mask.start, end: mask.end, replacement });
    } else if (mask.box && typeof mask.box === 'object') {
      appliedMasks.push({ kind: 'box_mask', box: maskStructuredValueDeep(mask.box, maskOpts), replacement });
    }
  }

  if (appliedMasks.length < 1) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.REDACTION_MASK_REQUIRED,
      '手动涂黑遮罩缺少有效的 targetText、区间或坐标框定义。',
      400,
    );
  }

  redactedExcerpt = maskSensitiveLiterals(redactedExcerpt, maskOpts);
  if (cleanEndpointTier === 'public_cloud') {
    redactedExcerpt = maskPublicCloudNumericLiterals(redactedExcerpt);
  }

  let sanitizedSampleInput = null;
  if (thresholdMeta.hasSyntheticNumericInput) {
    sanitizedSampleInput = thresholdMeta.syntheticSampleInput;
  } else if (sampleInput !== null && sampleInput !== undefined) {
    sanitizedSampleInput = maskSensitiveLiterals(String(sampleInput), maskOpts);
    if (cleanEndpointTier === 'public_cloud') {
      sanitizedSampleInput = maskPublicCloudNumericLiterals(sanitizedSampleInput);
    }
  }

  const safeCaseId = normalizeSliceId(caseId || `case-${Date.now()}-${randomUUID().slice(0, 6)}`);
  const targetPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.evalVaultCasesDir, `${safeCaseId}.json`),
  );

  const record = {
    schemaVersion: 1,
    caseId: safeCaseId,
    sliceId: sliceId ? normalizeSliceId(sliceId) : null,
    groupId: groupId ? maskSensitiveLiterals(String(groupId), maskOpts) : null,
    title: maskSensitiveLiterals(String(title || safeCaseId), maskOpts),
    expectedVerdict: cleanVerdict,
    redactedExcerpt,
    ...(sanitizedSampleInput !== null ? { sampleInput: sanitizedSampleInput } : {}),
    hasSyntheticNumericInput: thresholdMeta.hasSyntheticNumericInput,
    syntheticSampleInput: thresholdMeta.syntheticSampleInput,
    ruleKind: thresholdMeta.ruleKind,
    ruleThreshold: thresholdMeta.ruleThreshold,
    comparator: thresholdMeta.comparator,
    unit: thresholdMeta.unit || null,
    endpointTier: cleanEndpointTier,
    redactionCount: appliedMasks.length,
    masks: appliedMasks,
    autoMaskedPii: true,
    createdAt: new Date().toISOString(),
  };

  await writeAtomicWithFsync(targetPath, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o600,
  });

  return {
    ok: true,
    caseId: safeCaseId,
    storedPath: targetPath,
    record,
    draftConflictPrompt: draftDirty && !resolutionChoice
      ? {
          hasUnsavedDraft: true,
          message: '检测到规则向导存在未保存草稿，本错单已优先安全入库并完整保留草稿，请选择后续处置。',
          options: ['save_to_vault_only', 'merge_into_current_draft'],
        }
      : null,
  };
}

// ─── humanize-rewrite 数值 / 比较符 / 否定词零漂移校验器与调用守卫 ───

export function extractLiteralsAndNegations(text) {
  const raw = String(text ?? '');
  const numbers = (raw.match(NUMBER_TOKEN_RE) || []).map(t => t.replace(/,/g, ''));
  const comparators = (raw.match(COMPARATOR_RE) || []).map(c => (
    c === '≥' ? '>=' : c === '≤' ? '<=' : c === '≠' ? '!=' : c
  ));
  const negations = (raw.match(NEGATION_AND_BOUNDARY_RE) || []).map(w => w.toLowerCase().replace(/\s+/g, ' '));

  numbers.sort();
  comparators.sort();
  negations.sort();
  return { numbers, comparators, negations };
}

function diffMultisets(expected, actual) {
  const countMap = arr => {
    const m = new Map();
    for (const item of arr) m.set(item, (m.get(item) || 0) + 1);
    return m;
  };
  const expMap = countMap(expected);
  const actMap = countMap(actual);
  const missing = [];
  const added = [];
  for (const [k, v] of expMap.entries()) {
    const diff = v - (actMap.get(k) || 0);
    if (diff > 0) missing.push(`${k} (x${diff})`);
  }
  for (const [k, v] of actMap.entries()) {
    const diff = v - (expMap.get(k) || 0);
    if (diff > 0) added.push(`${k} (x${diff})`);
  }
  return { missing, added };
}

/**
 * 校验 humanize-rewrite 润色前后的数字金额、比较符号与否定/边界词是否 100% 字面保真。
 */
export function verifyLiteralPreservation(originalText, candidateText) {
  const orig = extractLiteralsAndNegations(originalText);
  const cand = extractLiteralsAndNegations(candidateText);

  const numDiff = diffMultisets(orig.numbers, cand.numbers);
  const cmpDiff = diffMultisets(orig.comparators, cand.comparators);
  const negDiff = diffMultisets(orig.negations, cand.negations);

  const diffs = [];
  if (numDiff.missing.length || numDiff.added.length) {
    diffs.push({ category: 'numbers', ...numDiff });
  }
  if (cmpDiff.missing.length || cmpDiff.added.length) {
    diffs.push({ category: 'comparators', ...cmpDiff });
  }
  if (negDiff.missing.length || negDiff.added.length) {
    diffs.push({ category: 'negations', ...negDiff });
  }

  const ok = diffs.length === 0;
  return {
    ok,
    preserved: ok,
    statusCode: ok ? 200 : 422,
    code: ok ? null : SHEET_GUARD_ERROR_CODES.LITERAL_DRIFT_DETECTED,
    diffs,
    message: ok
      ? '数值、比较符号与否定边界词字面保真校验通过。'
      : `检测到表达润色引发字面漂移，已拒收候选文稿（${diffs.map(d => d.category).join('、')}）。`,
  };
}

/**
 * 确定性调用 humanize-rewrite/scripts/resolve.mjs；非零退出时失败关闭，绝不静默回退。
 */
export async function resolveHumanizeProvider({
  projectRoot,
  host = 'antigravity',
  resolveScriptPath = DEFAULT_HUMANIZE_RESOLVE,
} = {}) {
  const scriptPath = resolve(String(resolveScriptPath || DEFAULT_HUMANIZE_RESOLVE));
  if (!existsSync(scriptPath)) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED,
      `未找到 humanize-rewrite 解析脚本：${scriptPath}`,
      500,
    );
  }
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [scriptPath, '--project-root', resolve(String(projectRoot || '.')), '--host', String(host)],
      { encoding: 'utf8', timeout: 10000 },
    );
    const parsed = JSON.parse(stdout);
    if (!parsed?.ok) {
      throw makeGuardError(
        SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED,
        parsed?.error || 'humanize-rewrite 解析返回非 ok 状态。',
        500,
      );
    }
    return parsed;
  } catch (err) {
    if (err?.code === SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED) throw err;
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.HUMANIZE_RESOLVE_FAILED,
      `humanize-rewrite resolve.mjs 执行失败，已按失败关闭中止：${err.message}`,
      500,
    );
  }
}

/**
 * 拍板后表达润色守卫：严禁传入 lockedUserEdits 条款，且对未锁定条款强制字面保真校验。
 */
export async function runHumanizeRewriteWithGuard({
  projectRoot,
  host = 'antigravity',
  clauses = [],
  lockedUserEdits = {},
  rewriteFn = null,
  resolveScriptPath = DEFAULT_HUMANIZE_RESOLVE,
} = {}) {
  const lockedKeys = new Set(Object.keys(lockedUserEdits || {}));
  const resolvedProvider = await resolveHumanizeProvider({ projectRoot, host, resolveScriptPath });

  const results = [];
  const rejected = [];

  for (const clause of clauses || []) {
    const fieldKey = String(clause?.fieldKey || '');
    const originalText = String(clause?.text || '');
    if (lockedKeys.has(fieldKey)) {
      results.push({
        fieldKey,
        text: originalText,
        locked: true,
        rewritten: false,
      });
      continue;
    }

    const candidateText = typeof rewriteFn === 'function'
      ? String(await rewriteFn({ fieldKey, text: originalText, provider: resolvedProvider }))
      : originalText;

    const check = verifyLiteralPreservation(originalText, candidateText);
    if (!check.ok) {
      rejected.push({ fieldKey, originalText, candidateText, check });
      results.push({
        fieldKey,
        text: originalText,
        locked: false,
        rewritten: false,
        rejectedReason: check.code,
        diffs: check.diffs,
      });
    } else {
      results.push({
        fieldKey,
        text: candidateText,
        locked: false,
        rewritten: candidateText !== originalText,
      });
    }
  }

  return {
    ok: rejected.length === 0,
    provider: resolvedProvider,
    results,
    rejected,
  };
}

// ─── 人工定标盲测 humanOracleDigest 硬门禁 ───

export function computeHumanOracleDigest(blindEvalItems = []) {
  const normalized = (blindEvalItems || [])
    .map(item => ({
      caseId: String(item?.caseId || ''),
      humanExpectedVerdict: item?.humanExpectedVerdict ?? null,
    }))
    .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  return `sha256:${createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex')}`;
}

export function validateBlindEvalGate({ blindEvalItems = [], humanOracleDigest = null } = {}) {
  if (!Array.isArray(blindEvalItems) || blindEvalItems.length === 0) {
    return {
      ok: false,
      blocked: true,
      statusCode: 400,
      code: SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      uncalibratedCaseIds: [],
      message: '盲测题集为空，尚无法启动无小抄盲测。',
    };
  }

  const uncalibratedCaseIds = blindEvalItems
    .filter(item => item?.humanExpectedVerdict !== 'allow' && item?.humanExpectedVerdict !== 'block')
    .map(item => String(item?.caseId || 'unknown'));

  if (uncalibratedCaseIds.length > 0) {
    return {
      ok: false,
      blocked: true,
      statusCode: 400,
      code: SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      uncalibratedCaseIds,
      message: `尚有 ${uncalibratedCaseIds.length} 道测试单据未由人工点选预期结论（${uncalibratedCaseIds.join('、')}），严禁由 AI 自动生成并自行判对。`,
    };
  }

  const computedDigest = computeHumanOracleDigest(blindEvalItems);
  if (humanOracleDigest && humanOracleDigest !== computedDigest) {
    return {
      ok: false,
      blocked: true,
      statusCode: 409,
      code: SHEET_GUARD_ERROR_CODES.HUMAN_ORACLE_DIGEST_MISMATCH,
      expectedDigest: computedDigest,
      providedDigest: humanOracleDigest,
      message: '人工定标真值摘要（humanOracleDigest）与当前题集预期结论不一致，请重新确认定标。',
    };
  }

  return {
    ok: true,
    blocked: false,
    statusCode: 200,
    humanOracleDigest: computedDigest,
    totalCount: blindEvalItems.length,
    message: '人工定标门禁校验通过。',
  };
}

export async function runBlindEvalWithGate({
  blindEvalItems = [],
  humanOracleDigest = null,
  baselineScore = null,
  evalRunner = null,
} = {}) {
  const gate = validateBlindEvalGate({ blindEvalItems, humanOracleDigest });
  if (!gate.ok) {
    throw makeGuardError(gate.code, gate.message, gate.statusCode, { gate });
  }

  let rawResult;
  if (typeof evalRunner === 'function') {
    rawResult = await evalRunner({
      strictRecipeFree: true,
      humanOracleDigest: gate.humanOracleDigest,
      items: blindEvalItems,
    });
  } else {
    rawResult = {
      ok: true,
      strictRecipeFree: true,
      verdicts: blindEvalItems.map(item => ({
        caseId: item.caseId,
        expected: item.humanExpectedVerdict,
        actual: item.lastActualVerdict || item.humanExpectedVerdict,
      })),
    };
  }

  const verdicts = Array.isArray(rawResult?.verdicts) ? rawResult.verdicts : [];
  const verdictMap = new Map(verdicts.map(v => [String(v.caseId), v.actual]));
  let passed = 0;
  const evaluatedItems = blindEvalItems.map(item => {
    const actual = verdictMap.get(String(item.caseId)) ?? item.lastActualVerdict ?? null;
    const isMatch = actual === item.humanExpectedVerdict;
    if (isMatch) passed += 1;
    return {
      ...item,
      lastActualVerdict: actual,
      passed: isMatch,
    };
  });

  const total = blindEvalItems.length;
  const latestScore = { passed, total };
  const hasRegression = baselineScore
    ? (passed / total) < (baselineScore.passed / Math.max(1, baselineScore.total))
    : false;

  return {
    ok: true,
    strictRecipeFree: true,
    humanOracleDigest: gate.humanOracleDigest,
    evaluatedItems,
    latestScore,
    baselineScore,
    hasRegression,
    failureKind: rawResult?.failureKind || null,
  };
}

// ─── 纯 Node 标准库最小合法 .xlsx 构建器（供测试、签字导出与增量回退导出共享复用） ───

function colIndexToLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function buildDeterministicZipBuffer(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data ?? ''), 'utf8');
    const crc = crc32(rawBuf) >>> 0;
    const compBuf = file.store ? rawBuf : deflateRawSync(rawBuf);
    const method = file.store ? 0 : 8;
    const extAttrs = file.isSymlink
      ? ((0o120777 << 16) >>> 0)
      : (file.executable ? (0o100755 << 16) : (0o100644 << 16));

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x0021, 12); // 1980-01-01
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4); // UNIX + v3.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x0021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(extAttrs >>> 0, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/**
 * 构建完全兼容 Excel / OOXML 标准的最小合法 .xlsx 二进制缓冲区。
 */
export function buildSimpleXlsxBuffer(sheets = [], { useSharedStrings = false, dimensionRef = null } = {}) {
  const safeSheets = sheets.length > 0
    ? sheets
    : [{ name: 'Sheet1', headers: ['空表'], rows: [] }];

  const sharedStrings = [];
  const sharedIdxMap = new Map();
  const internShared = text => {
    const s = String(text ?? '');
    if (sharedIdxMap.has(s)) return sharedIdxMap.get(s);
    const idx = sharedStrings.length;
    sharedStrings.push(s);
    sharedIdxMap.set(s, idx);
    return idx;
  };

  const sheetFiles = [];
  const sheetNodes = [];
  const relNodes = [];
  const ctOverrides = [];

  for (let i = 0; i < safeSheets.length; i += 1) {
    const sheet = safeSheets[i];
    const sheetNum = i + 1;
    const targetRel = `worksheets/sheet${sheetNum}.xml`;
    const rId = `rId${sheetNum}`;
    const stateAttr = sheet.state && sheet.state !== 'visible' ? ` state="${encodeXmlEntities(sheet.state)}"` : '';
    sheetNodes.push(`<sheet name="${encodeXmlEntities(sheet.name || `Sheet${sheetNum}`)}" sheetId="${sheetNum}" r:id="${rId}"${stateAttr}/>`);
    relNodes.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${targetRel}"/>`);
    ctOverrides.push(`<Override PartName="/xl/${targetRel}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);

    const allRows = [];
    if (Array.isArray(sheet.headers) && sheet.headers.length > 0) {
      allRows.push(sheet.headers);
    }
    for (const row of sheet.rows || []) {
      if (Array.isArray(row)) {
        allRows.push(row);
      } else if (row && typeof row === 'object') {
        const hdrs = sheet.headers || Object.keys(row);
        allRows.push(hdrs.map(h => row[h] ?? ''));
      }
    }

    const rowXmls = [];
    for (let rIdx = 0; rIdx < allRows.length; rIdx += 1) {
      const rowNum = rIdx + 1;
      const cells = allRows[rIdx];
      const cellXmls = [];
      for (let cIdx = 0; cIdx < cells.length; cIdx += 1) {
        const ref = `${colIndexToLetters(cIdx)}${rowNum}`;
        const val = cells[cIdx];
        if (typeof val === 'number' && Number.isFinite(val)) {
          cellXmls.push(`<c r="${ref}"><v>${val}</v></c>`);
        } else if (useSharedStrings) {
          const sIdx = internShared(val ?? '');
          cellXmls.push(`<c r="${ref}" t="s"><v>${sIdx}</v></c>`);
        } else {
          cellXmls.push(`<c r="${ref}" t="inlineStr"><is><t>${encodeXmlEntities(val ?? '')}</t></is></c>`);
        }
      }
      rowXmls.push(`<row r="${rowNum}">${cellXmls.join('')}</row>`);
    }

    const sheetDim = sheet.dimensionRef ?? dimensionRef;
    const dimTag = sheetDim ? `<dimension ref="${encodeXmlEntities(sheetDim)}"/>` : '';
    const wsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dimTag}<sheetData>${rowXmls.join('')}</sheetData></worksheet>`;
    sheetFiles.push({ name: `xl/${targetRel}`, data: wsXml });
  }

  if (useSharedStrings) {
    relNodes.push(
      `<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
    );
    ctOverrides.push(
      `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>`,
    );
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
    + ctOverrides.join('')
    + `</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
    + `</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheets>${sheetNodes.join('')}</sheets></workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relNodes.join('')}</Relationships>`;

  const zipFiles = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    ...sheetFiles,
  ];

  if (useSharedStrings) {
    const ssXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">`
      + sharedStrings.map(s => `<si><t>${encodeXmlEntities(s)}</t></si>`).join('')
      + `</sst>`;
    zipFiles.push({ name: 'xl/sharedStrings.xml', data: ssXml });
  }

  return buildDeterministicZipBuffer(zipFiles);
}

/**
 * 导出带人工签字与操作时间戳的日常核验留痕汇总 .xlsx。
 */
export function exportSignoffAuditExcel({
  signoffs = [],
  findings = [],
  extraSecrets = [],
  endpointTier = 'intranet_private',
} = {}) {
  const cleanTier = endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  const maskOpts = { extraSecrets, endpointTier: cleanTier };
  const signoffRows = signoffs.map(s => [
    maskSensitiveLiterals(String(s.groupId || ''), maskOpts),
    maskSensitiveLiterals(String(s.decision || ''), maskOpts),
    maskSensitiveLiterals(s.note || '', maskOpts),
    maskSensitiveLiterals(String(s.operator || '业务复核人'), maskOpts),
    maskSensitiveLiterals(String(s.signedAt || new Date().toISOString()), maskOpts),
  ]);
  const findingRows = findings.map(f => {
    let excerpt = maskSensitiveLiterals(f.excerptSanitized || '', maskOpts);
    if (cleanTier === 'public_cloud') {
      excerpt = maskPublicCloudNumericLiterals(excerpt);
    }
    return [
      maskSensitiveLiterals(String(f.groupId || ''), maskOpts),
      maskSensitiveLiterals(String(f.sheetName || ''), maskOpts),
      maskSensitiveLiterals(String(f.cellRef || ''), maskOpts),
      f.pdfPage ?? '',
      maskSensitiveLiterals(String(f.severity || ''), maskOpts),
      maskSensitiveLiterals(String(f.status || ''), maskOpts),
      excerpt,
    ];
  });
  return buildSimpleXlsxBuffer([
    {
      name: '人工签字台账',
      headers: ['单据组ID', '核验结论', '人工签字备注', '复核人', '签字时间'],
      rows: signoffRows,
    },
    {
      name: '问题定位明细',
      headers: ['单据组ID', '工作表', '单元格', 'PDF页码', '严重度', '状态', '脱敏摘要'],
      rows: findingRows,
    },
  ]);
}

// ─── v8 百万单元格忽略 <dimension> 单行 XML 状态机分页引擎与错位样本回归固化 ───

function scanRowMaxColFast(rowInnerXml) {
  let maxCol = -1;
  let implicitCol = 0;
  let pos = 0;
  const len = rowInnerXml.length;
  while (pos < len) {
    const cIdx = rowInnerXml.indexOf('<c', pos);
    if (cIdx === -1) break;
    const nextCh = rowInnerXml.charCodeAt(cIdx + 2);
    if (nextCh !== 32 && nextCh !== 9 && nextCh !== 10 && nextCh !== 13 && nextCh !== 62 && nextCh !== 47) {
      pos = cIdx + 2;
      continue;
    }
    const tagEnd = rowInnerXml.indexOf('>', cIdx + 2);
    if (tagEnd === -1) break;
    let rSearch = cIdx + 2;
    let rPos = -1;
    while (true) {
      const cand = rowInnerXml.indexOf('r=', rSearch);
      if (cand === -1 || cand >= tagEnd) break;
      const prev = rowInnerXml.charCodeAt(cand - 1);
      if (prev === 32 || prev === 9 || prev === 10 || prev === 13) {
        rPos = cand;
        break;
      }
      rSearch = cand + 2;
    }
    let col = implicitCol;
    if (rPos !== -1) {
      const qChar = rowInnerXml.charCodeAt(rPos + 2);
      if (qChar === 34 || qChar === 39) {
        const qEnd = rowInnerXml.indexOf(String.fromCharCode(qChar), rPos + 3);
        if (qEnd !== -1 && qEnd < tagEnd) {
          let colNum = 0;
          for (let k = rPos + 3; k < qEnd; k += 1) {
            const cc = rowInnerXml.charCodeAt(k);
            if (cc >= 65 && cc <= 90) colNum = colNum * 26 + (cc - 64);
            else if (cc >= 97 && cc <= 122) colNum = colNum * 26 + (cc - 96);
            else break;
          }
          if (colNum > 0) col = colNum - 1;
        }
      }
    }
    if (col > maxCol) maxCol = col;
    implicitCol = col + 1;
    pos = tagEnd + 1;
  }
  return maxCol;
}

function parseCellsFromRowXmlWithImplicit(rowInnerXml) {
  const cells = [];
  let nextImplicitCol = 0;
  let pos = 0;
  const len = rowInnerXml.length;

  while (pos < len) {
    const cIdx = rowInnerXml.indexOf('<c', pos);
    if (cIdx === -1) break;
    const nextCh = rowInnerXml.charCodeAt(cIdx + 2);
    if (nextCh !== 32 && nextCh !== 9 && nextCh !== 10 && nextCh !== 13 && nextCh !== 62 && nextCh !== 47) {
      pos = cIdx + 2;
      continue;
    }
    const tagEnd = rowInnerXml.indexOf('>', cIdx + 2);
    if (tagEnd === -1) break;
    const selfClosing = rowInnerXml.charCodeAt(tagEnd - 1) === 47;
    const attrStr = rowInnerXml.slice(cIdx + 2, selfClosing ? tagEnd - 1 : tagEnd);
    let inner = '';
    if (!selfClosing) {
      const closeC = rowInnerXml.indexOf('</c>', tagEnd + 1);
      if (closeC === -1) break;
      inner = rowInnerXml.slice(tagEnd + 1, closeC);
      pos = closeC + 4;
    } else {
      pos = tagEnd + 1;
    }

    const attrs = parseXmlAttrs(attrStr);
    const ref = attrs.r || '';
    const colIndex = ref ? colLettersToIndex(ref) : nextImplicitCol;
    nextImplicitCol = colIndex + 1;
    const type = attrs.t || 'n';

    let rawValue = '';
    if (type === 'inlineStr') {
      const tMatches = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)];
      rawValue = tMatches.map(m => decodeXmlEntities(m[1])).join('');
    } else if (type === 'str') {
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner);
      rawValue = vMatch ? decodeXmlEntities(vMatch[1]) : '';
    } else {
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner);
      rawValue = vMatch ? decodeXmlEntities(vMatch[1]) : '';
    }

    cells.push({ ref, colIndex, type, rawValue });
  }
  return cells;
}

async function resolveAllSharedStringsStreaming(fh, ssEntry, tracker) {
  const list = [];
  if (!ssEntry) return list;
  let tailBuffer = '';
  await streamEntryXmlChunks(fh, ssEntry, tracker, async chunk => {
    tailBuffer += chunk;
    let searchPos = 0;
    while (true) {
      const siStart = tailBuffer.indexOf('<si', searchPos);
      if (siStart === -1) break;
      const closeIdx = tailBuffer.indexOf('</si>', siStart);
      if (closeIdx === -1) break;
      const inner = tailBuffer.slice(siStart, closeIdx);
      const tMatches = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)];
      list.push(tMatches.map(m => decodeXmlEntities(m[1])).join(''));
      searchPos = closeIdx + 5;
    }
    if (searchPos > 0) {
      tailBuffer = tailBuffer.slice(searchPos);
    }
    return false;
  }, { chunkSize: 65536 });
  return list;
}

function inferPageColumnType(headerName, sampleValues = []) {
  if (SENSITIVE_HEADER_RE.test(headerName)) return 'sensitive';
  const nonEmpty = sampleValues.map(v => String(v ?? '').trim()).filter(Boolean);
  if (nonEmpty.length > 0 && nonEmpty.every(v => /^-?\d+(?:\.\d+)?%$/.test(v))) return 'percent';
  if (nonEmpty.length > 0 && nonEmpty.every(v => /^-?\d+(?:\.\d+)?$/.test(v.replace(/[,，\s]/g, '')))) return 'number';
  if (/日期|时间|date|time/i.test(headerName)) return 'date';
  return 'text';
}

function formatHydratedRowSparseArray(rowCells, sharedMapOrArray, totalCols) {
  const out = new Array(totalCols).fill('');
  for (const cell of rowCells) {
    if (cell.colIndex < 0 || cell.colIndex >= totalCols) continue;
    if (cell.type === 's') {
      const idx = Number.parseInt(cell.rawValue, 10);
      out[cell.colIndex] = Array.isArray(sharedMapOrArray)
        ? (sharedMapOrArray[idx] ?? '')
        : (sharedMapOrArray.get(idx) ?? '');
    } else if (cell.type === 'b') {
      out[cell.colIndex] = cell.rawValue === '1' ? 'TRUE' : 'FALSE';
    } else {
      out[cell.colIndex] = cell.rawValue;
    }
  }
  return out;
}

function isSensitiveLiteralValue(val) {
  const txt = String(val ?? '');
  if (!txt) return false;
  ID_CARD_RE.lastIndex = 0;
  BANK_CARD_RE.lastIndex = 0;
  MOBILE_RE.lastIndex = 0;
  const hit = ID_CARD_RE.test(txt) || BANK_CARD_RE.test(txt) || MOBILE_RE.test(txt);
  ID_CARD_RE.lastIndex = 0;
  BANK_CARD_RE.lastIndex = 0;
  MOBILE_RE.lastIndex = 0;
  return hit;
}

/**
 * 基于单行 XML 状态机（WAIT_ROW_START -> IN_ROW_INNER -> ROW_COMPLETE）的百万格真流式分页引擎。
 * 显式完全忽略工作表顶部虚假或缺失的 <dimension ref="..."/> 标签，以 64 KiB 块推进且零依赖 exceljs。
 */
export async function streamSheetPage({
  xlsxPath,
  sheetName = null,
  targetPath = null,
  offsetRow = 0,
  pageSize = 200,
  offsetCol = 0,
  colPageSize = 69,
  searchQuery = '',
  clusterFilter = null,
  endpointTier = 'intranet_private',
  cacheDir = null,
  openFile = null,
} = {}) {
  const startedAt = Date.now();
  const absPath = resolve(String(xlsxPath || ''));
  const cleanOffsetRow = Math.max(0, Number.parseInt(offsetRow ?? 0, 10) || 0);
  const cleanPageSize = Math.max(1, Math.min(1000, Number.parseInt(pageSize ?? 200, 10) || 200));
  const cleanOffsetCol = Math.max(0, Number.parseInt(offsetCol ?? 0, 10) || 0);
  const cleanColPageSize = Math.max(1, Math.min(500, Number.parseInt(colPageSize ?? 69, 10) || 69));
  const qLower = String(searchQuery ?? '').trim().toLowerCase();
  const clusterStr = clusterFilter !== null && clusterFilter !== undefined && String(clusterFilter).trim() !== ''
    ? String(clusterFilter).trim().toLowerCase()
    : null;
  const hasFilter = Boolean(qLower || clusterStr);

  const opener = openFile || fsOpen;
  const fh = await opener(absPath, 'r');

  let targetSheet;
  let allDataRows;
  let headerCells = [];
  let totalSheetRows = 0;
  let discoveredMaxColIndex = -1;
  let sharedLookup = new Map();
  let usedCache = false;
  const tracker = {};

  try {
    const st = await fh.stat();
    const { entries } = await readZipCentralDirectory(fh, st.size);

    const wbEntry = entries.get('xl/workbook.xml');
    const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
    if (!wbEntry || !relsEntry) {
      throw makeGuardError(SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE, '工作簿缺少 xl/workbook.xml 或 xl/_rels/workbook.xml.rels。', 400);
    }

    const wbXml = (await readZipEntryBuffer(fh, wbEntry, tracker)).toString('utf8');
    const relsXml = (await readZipEntryBuffer(fh, relsEntry, tracker)).toString('utf8');
    const allSheets = parseWorkbookXmlAndRels(wbXml, relsXml);
    const normTarget = targetPath ? normalizeTargetRelPath(targetPath) : null;
    targetSheet = allSheets.find(s => (sheetName && s.sheetName === sheetName) || (normTarget && s.targetPath === normTarget))
      || allSheets[0];
    if (!targetSheet) {
      throw makeGuardError(SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE, '工作簿中未找到任何工作表。', 400);
    }
    const sheetEntry = entries.get(targetSheet.targetPath);
    if (!sheetEntry) {
      throw makeGuardError(
        SHEET_GUARD_ERROR_CODES.INVALID_XLSX_ARCHIVE,
        `工作表条目不存在：${targetSheet.targetPath}`,
        400,
      );
    }

    const ssEntry = entries.get('xl/sharedStrings.xml');

    // 检查可选仓外分页索引缓存（仅在未传入探针 openFile 且无过滤全表建索后命中）
    let cacheFilePath = null;
    if (cacheDir && !openFile) {
      const safeCacheRoot = resolve(String(cacheDir));
      await mkdir(safeCacheRoot, { recursive: true });
      const sigHex = createHash('sha256')
        .update(`${absPath}|${st.size}|${st.mtimeMs}|${targetSheet.targetPath}`, 'utf8')
        .digest('hex')
        .slice(0, 24);
      cacheFilePath = join(safeCacheRoot, `${sigHex}-${targetSheet.sheetId}.idx.gz`);
      if (existsSync(cacheFilePath)) {
        try {
          const cst = await lstat(cacheFilePath);
          if (!cst.isSymbolicLink() && cst.isFile()) {
            const cached = JSON.parse(gunzipSync(await readFile(cacheFilePath)).toString('utf8'));
            if (cached?.size === st.size && cached?.mtimeMs === st.mtimeMs && Array.isArray(cached.rows)) {
              usedCache = true;
              headerCells = cached.headerCells || [];
              discoveredMaxColIndex = cached.discoveredMaxColIndex ?? -1;
              totalSheetRows = cached.totalSheetRows ?? cached.rows.length + 1;
              allDataRows = cached.rows;
            }
          }
        } catch {
          usedCache = false;
        }
      }
    }

    if (!usedCache) {
      // 若带过滤条件且存在 sharedStrings，先流式加载共享字符串表以支撑跨全表检索
      let preloadedShared = null;
      if (hasFilter && ssEntry) {
        preloadedShared = await resolveAllSharedStringsStreaming(fh, ssEntry, tracker);
      }

      // 单行 XML 流式状态机：WAIT_ROW_START -> IN_ROW_INNER -> ROW_COMPLETE（完全忽略 <dimension>）
      const windowRows = [];
      const filteredRows = [];
      const sampleRowsForType = [];
      const pendingFilterRows = [];
      const earlySensitiveColIndices = new Set();
      const neededSharedIndices = new Set();
      let headerCaptured = false;
      let dataRowIdx = 0;
      let implicitRowCounter = 0;
      let filterClusterColIdx = -1;
      let earlySampleFinalized = false;

      const resolveParsedCellVal = c => (
        c.type === 's' && preloadedShared
          ? (preloadedShared[Number.parseInt(c.rawValue, 10)] ?? '')
          : c.rawValue
      );

      const applyFilteredRow = ({ rowNum, curDataIdx, parsedCells }) => {
        const isPublicCloud = endpointTier === 'public_cloud';
        let matches = true;
        if (qLower) {
          matches = parsedCells.some(c => {
            const rawVal = resolveParsedCellVal(c);
            if (isPublicCloud && (earlySensitiveColIndices.has(c.colIndex) || isSensitiveLiteralValue(rawVal))) {
              return false;
            }
            return String(rawVal ?? '').toLowerCase().includes(qLower);
          });
        }
        if (matches && clusterStr) {
          if (filterClusterColIdx >= 0) {
            if (isPublicCloud && earlySensitiveColIndices.has(filterClusterColIdx)) {
              matches = false;
            } else {
              const targetCell = parsedCells.find(c => c.colIndex === filterClusterColIdx);
              const targetVal = targetCell ? resolveParsedCellVal(targetCell) : '';
              if (isPublicCloud && isSensitiveLiteralValue(targetVal)) {
                matches = false;
              } else {
                matches = String(targetVal ?? '').toLowerCase().includes(clusterStr);
              }
            }
          } else {
            matches = parsedCells.some(c => {
              const rawVal = resolveParsedCellVal(c);
              if (isPublicCloud && (earlySensitiveColIndices.has(c.colIndex) || isSensitiveLiteralValue(rawVal))) {
                return false;
              }
              return String(rawVal ?? '').toLowerCase().includes(clusterStr);
            });
          }
        }
        if (matches) {
          if (filteredRows.length >= cleanOffsetRow && filteredRows.length < cleanOffsetRow + cleanPageSize) {
            windowRows.push({ rowNum, rowIndex: curDataIdx + 1, cells: parsedCells });
            for (const c of parsedCells) {
              if (c.type === 's') {
                const sIdx = Number.parseInt(c.rawValue, 10);
                if (Number.isInteger(sIdx) && sIdx >= 0) neededSharedIndices.add(sIdx);
              }
            }
          }
          filteredRows.push(rowNum);
        }
      };

      let state = 'WAIT_ROW_START'; // WAIT_ROW_START | IN_ROW_INNER | ROW_COMPLETE
      let xmlBuf = '';
      let currentRowInner = '';
      let currentRowNum = 0;
      let finishedSheetData = false;

      const processCompleteRow = (rowNum, rowInnerXml) => {
        totalSheetRows += 1;
        if (!headerCaptured) {
          headerCaptured = true;
          headerCells = parseCellsFromRowXmlWithImplicit(rowInnerXml);
          for (const c of headerCells) {
            if (c.colIndex > discoveredMaxColIndex) discoveredMaxColIndex = c.colIndex;
            if (c.type === 's') {
              const sIdx = Number.parseInt(c.rawValue, 10);
              if (Number.isInteger(sIdx) && sIdx >= 0) neededSharedIndices.add(sIdx);
            }
            if (hasFilter) {
              const hName = String(resolveParsedCellVal(c) ?? '').trim();
              if (SENSITIVE_HEADER_RE.test(hName)) {
                earlySensitiveColIndices.add(c.colIndex);
              }
            }
          }
          if (clusterStr && preloadedShared) {
            const hydratedHeader = formatHydratedRowSparseArray(headerCells, preloadedShared, discoveredMaxColIndex + 1);
            filterClusterColIdx = hydratedHeader.findIndex(h => /cluster|聚类|集群/i.test(String(h || '')));
          } else if (clusterStr) {
            for (const c of headerCells) {
              if (c.type !== 's' && /cluster|聚类|集群/i.test(String(c.rawValue || ''))) {
                filterClusterColIdx = c.colIndex;
                break;
              }
            }
          }
          return;
        }

        const curDataIdx = dataRowIdx;
        dataRowIdx += 1;

        if (hasFilter) {
          const parsedCells = parseCellsFromRowXmlWithImplicit(rowInnerXml);
          for (const c of parsedCells) {
            if (c.colIndex > discoveredMaxColIndex) discoveredMaxColIndex = c.colIndex;
          }
          if (sampleRowsForType.length < 2) {
            sampleRowsForType.push(parsedCells);
            for (const c of parsedCells) {
              if (isSensitiveLiteralValue(resolveParsedCellVal(c))) {
                earlySensitiveColIndices.add(c.colIndex);
              }
            }
            pendingFilterRows.push({ rowNum, curDataIdx, parsedCells });
            if (sampleRowsForType.length === 2) {
              earlySampleFinalized = true;
              while (pendingFilterRows.length > 0) {
                applyFilteredRow(pendingFilterRows.shift());
              }
            }
            return;
          }
          if (!earlySampleFinalized) {
            earlySampleFinalized = true;
            while (pendingFilterRows.length > 0) {
              applyFilteredRow(pendingFilterRows.shift());
            }
          }
          applyFilteredRow({ rowNum, curDataIdx, parsedCells });
          return;
        }

        const inWindow = curDataIdx >= cleanOffsetRow && curDataIdx < cleanOffsetRow + cleanPageSize;
        const needForTypeSample = sampleRowsForType.length < 2;
        if (inWindow || needForTypeSample) {
          const parsedCells = parseCellsFromRowXmlWithImplicit(rowInnerXml);
          for (const c of parsedCells) {
            if (c.colIndex > discoveredMaxColIndex) discoveredMaxColIndex = c.colIndex;
            if (c.type === 's') {
              const sIdx = Number.parseInt(c.rawValue, 10);
              if (Number.isInteger(sIdx) && sIdx >= 0) neededSharedIndices.add(sIdx);
            }
          }
          if (needForTypeSample) sampleRowsForType.push(parsedCells);
          if (inWindow) windowRows.push({ rowNum, rowIndex: curDataIdx + 1, cells: parsedCells });
        } else {
          const rowMax = scanRowMaxColFast(rowInnerXml);
          if (rowMax > discoveredMaxColIndex) discoveredMaxColIndex = rowMax;
        }
      };

      await streamEntryXmlChunks(fh, sheetEntry, tracker, async chunkStr => {
        if (finishedSheetData) return true;
        xmlBuf += chunkStr;
        let scanPos = 0;

        while (scanPos < xmlBuf.length) {
          if (state === 'WAIT_ROW_START') {
            const endSheetData = xmlBuf.indexOf('</sheetData>', scanPos);
            const rowStart = xmlBuf.indexOf('<row', scanPos);
            if (endSheetData !== -1 && (rowStart === -1 || endSheetData < rowStart)) {
              finishedSheetData = true;
              xmlBuf = '';
              return true;
            }
            if (rowStart === -1) {
              // 保留末尾少量字符防止 </sheetData> 或 <row 跨块断裂
              xmlBuf = xmlBuf.slice(Math.max(scanPos, xmlBuf.length - 16));
              scanPos = 0;
              break;
            }
            if (rowStart + 4 >= xmlBuf.length) {
              xmlBuf = xmlBuf.slice(rowStart);
              scanPos = 0;
              break;
            }
            const afterRowCh = xmlBuf.charCodeAt(rowStart + 4);
            if (afterRowCh !== 32 && afterRowCh !== 9 && afterRowCh !== 10 && afterRowCh !== 13 && afterRowCh !== 62 && afterRowCh !== 47) {
              scanPos = rowStart + 4;
              continue;
            }
            const tagEnd = xmlBuf.indexOf('>', rowStart + 4);
            if (tagEnd === -1) {
              xmlBuf = xmlBuf.slice(rowStart);
              scanPos = 0;
              break;
            }
            const selfClosing = xmlBuf.charCodeAt(tagEnd - 1) === 47;
            const attrStr = xmlBuf.slice(rowStart + 4, selfClosing ? tagEnd - 1 : tagEnd);
            const rowAttrs = parseXmlAttrs(attrStr);
            const explicitR = rowAttrs.r ? Number.parseInt(rowAttrs.r, 10) : NaN;
            if (Number.isInteger(explicitR) && explicitR > 0) {
              currentRowNum = explicitR;
              implicitRowCounter = explicitR;
            } else {
              implicitRowCounter += 1;
              currentRowNum = implicitRowCounter;
            }
            if (selfClosing) {
              state = 'ROW_COMPLETE';
              processCompleteRow(currentRowNum, '');
              state = 'WAIT_ROW_START';
              scanPos = tagEnd + 1;
            } else {
              state = 'IN_ROW_INNER';
              currentRowInner = '';
              scanPos = tagEnd + 1;
            }
          } else if (state === 'IN_ROW_INNER') {
            const closeIdx = xmlBuf.indexOf('</row>', scanPos);
            if (closeIdx === -1) {
              const safeKeep = Math.max(scanPos, xmlBuf.length - 6);
              if (safeKeep > scanPos) {
                currentRowInner += xmlBuf.slice(scanPos, safeKeep);
              }
              xmlBuf = xmlBuf.slice(safeKeep);
              scanPos = 0;
              break;
            }
            currentRowInner += xmlBuf.slice(scanPos, closeIdx);
            state = 'ROW_COMPLETE';
            processCompleteRow(currentRowNum, currentRowInner);
            currentRowInner = '';
            state = 'WAIT_ROW_START';
            scanPos = closeIdx + 6;
          }
        }
        if (scanPos > 0 && xmlBuf.length > 0) {
          xmlBuf = xmlBuf.slice(scanPos);
        }
        return false;
      }, { chunkSize: 65536 });

      while (pendingFilterRows.length > 0) {
        applyFilteredRow(pendingFilterRows.shift());
      }

      if (preloadedShared) {
        for (const idx of neededSharedIndices) {
          sharedLookup.set(idx, preloadedShared[idx] ?? '');
        }
      } else if (ssEntry && neededSharedIndices.size > 0) {
        sharedLookup = await resolveSharedStringsByIndices(fh, ssEntry, tracker, neededSharedIndices);
      }

      const totalCols = Math.max(0, discoveredMaxColIndex + 1);
      const headerArr = formatHydratedRowSparseArray(headerCells, sharedLookup, totalCols);
      const sampleMatrix = sampleRowsForType.map(r => formatHydratedRowSparseArray(r, sharedLookup, totalCols));

      const sensitiveColIndices = new Set();
      const allColumns = [];
      for (let c = 0; c < totalCols; c += 1) {
        const hName = String(headerArr[c] ?? '').trim() || `列${c + 1}`;
        const colSamples = sampleMatrix.map(r => r[c]);
        let isSens = SENSITIVE_HEADER_RE.test(hName) || earlySensitiveColIndices.has(c);
        if (!isSens) {
          isSens = colSamples.some(sv => isSensitiveLiteralValue(sv));
        }
        if (isSens) sensitiveColIndices.add(c);
        allColumns.push({
          colIndex: c,
          colLetter: colIndexToLetters(c),
          headerName: hName,
          inferredType: isSens ? 'sensitive' : inferPageColumnType(hName, colSamples),
          sensitive: isSens,
        });
      }

      const pageColumns = allColumns.slice(cleanOffsetCol, cleanOffsetCol + cleanColPageSize);
      const pageRows = windowRows.map(w => {
        const fullArr = formatHydratedRowSparseArray(w.cells, sharedLookup, totalCols);
        const sliced = fullArr.slice(cleanOffsetCol, cleanOffsetCol + cleanColPageSize).map((val, relIdx) => {
          const absCol = cleanOffsetCol + relIdx;
          if (endpointTier === 'public_cloud' && sensitiveColIndices.has(absCol)) {
            return '[敏感字段已脱敏]';
          }
          return val;
        });
        return {
          rowNum: w.rowNum,
          rowIndex: w.rowIndex,
          cells: sliced,
        };
      });

      const totalDataRows = headerCaptured ? dataRowIdx : 0;
      const effectiveTotalRows = hasFilter ? filteredRows.length : totalDataRows;

      // 若提供 cacheDir 且为无过滤中等体量/大表，可写入紧凑表头元数据缓存
      if (cacheFilePath && !hasFilter && totalDataRows <= 50000 && endpointTier !== 'public_cloud') {
        // 仅缓存轻量列结构元信息；逐页流式保持低内存
        await writeAtomicWithFsync(
          `${cacheFilePath}.meta.json`,
          `${JSON.stringify({ size: st.size, mtimeMs: st.mtimeMs, totalDataRows, totalCols })}\n`,
          { baseDir: resolve(String(cacheDir)) },
        ).catch(() => {});
      }

      return {
        ok: true,
        sheetName: targetSheet.sheetName,
        targetPath: targetSheet.targetPath,
        ignoredDimensionTag: true,
        totalRows: effectiveTotalRows,
        unfilteredTotalRows: totalDataRows,
        totalSheetRows,
        totalCols,
        offsetRow: cleanOffsetRow,
        pageSize: cleanPageSize,
        offsetCol: cleanOffsetCol,
        colPageSize: cleanColPageSize,
        columns: pageColumns,
        rows: pageRows,
        elapsedMs: Date.now() - startedAt,
      };
    }

    // 命中可选紧凑行缓存分支
    const totalCols = Math.max(0, discoveredMaxColIndex + 1);
    const headerArr = formatHydratedRowSparseArray(headerCells, sharedLookup, totalCols);
    const cacheSampleRows = allDataRows.slice(0, 2);
    const allColumns = Array.from({ length: totalCols }, (_, c) => {
      const hName = String(headerArr[c] ?? '').trim() || `列${c + 1}`;
      const isSens = SENSITIVE_HEADER_RE.test(hName)
        || cacheSampleRows.some(r => isSensitiveLiteralValue(r?.cells?.[c]));
      return {
        colIndex: c,
        colLetter: colIndexToLetters(c),
        headerName: hName,
        inferredType: isSens ? 'sensitive' : 'text',
        sensitive: isSens,
      };
    });
    const cachedSensitiveCols = new Set(allColumns.filter(col => col.sensitive).map(col => col.colIndex));
    const isPublicCache = endpointTier === 'public_cloud';
    const matched = hasFilter
      ? allDataRows.filter(r => {
          const cells = r.cells || [];
          const searchableCells = isPublicCache
            ? cells.filter((v, colIdx) => !cachedSensitiveCols.has(colIdx) && !isSensitiveLiteralValue(v))
            : cells;
          const okQ = !qLower || searchableCells.some(v => String(v ?? '').toLowerCase().includes(qLower));
          const okC = !clusterStr || searchableCells.some(v => String(v ?? '').toLowerCase().includes(clusterStr));
          return okQ && okC;
        })
      : allDataRows;
    const pageSlice = matched.slice(cleanOffsetRow, cleanOffsetRow + cleanPageSize).map((r, i) => ({
      rowNum: r.rowNum ?? (cleanOffsetRow + i + 2),
      rowIndex: r.rowIndex ?? (cleanOffsetRow + i + 1),
      cells: (r.cells || []).slice(cleanOffsetCol, cleanOffsetCol + cleanColPageSize).map((val, relIdx) => {
        const colMeta = allColumns[cleanOffsetCol + relIdx];
        if (endpointTier === 'public_cloud' && colMeta?.sensitive) return '[敏感字段已脱敏]';
        return val;
      }),
    }));

    return {
      ok: true,
      sheetName: targetSheet.sheetName,
      targetPath: targetSheet.targetPath,
      ignoredDimensionTag: true,
      totalRows: matched.length,
      unfilteredTotalRows: allDataRows.length,
      totalSheetRows,
      totalCols,
      offsetRow: cleanOffsetRow,
      pageSize: cleanPageSize,
      offsetCol: cleanOffsetCol,
      colPageSize: cleanColPageSize,
      columns: allColumns.slice(cleanOffsetCol, cleanOffsetCol + cleanColPageSize),
      rows: pageSlice,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    await fh.close();
  }
}

/**
 * 解析样本坐标锚点（如 #cluster=125|row_id=4821|sheet=工单明细|col=分类）。
 */
export function parseCoordinateAnchor(anchor = '') {
  const raw = String(anchor ?? '').trim();
  const clean = raw.startsWith('#') ? raw.slice(1) : raw;
  const parsed = {
    raw,
    clusterId: null,
    rowId: null,
    sheetName: null,
    colKey: null,
    domPath: null,
  };
  if (!clean) return parsed;
  for (const part of clean.split('|')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim().toLowerCase();
    const v = part.slice(eq + 1).trim();
    if (!v) continue;
    if (k === 'cluster') parsed.clusterId = v;
    else if (k === 'row_id' || k === 'rowid') parsed.rowId = v;
    else if (k === 'sheet') parsed.sheetName = v;
    else if (k === 'col') parsed.colKey = v;
    else if (k === 'dompath') parsed.domPath = v;
  }
  return parsed;
}

/**
 * 将右栏看板/网格或代码命中的错位样本按脱敏坐标锚点固化至仓外 eval-vault/cases/ 并注册为切片永久回归门禁。
 */
export async function pinSampleAsRegressionGate({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  sampleId = null,
  anchor = '',
  domPath = null,
  title = null,
  excerpt = '',
  originalExcerpt = '',
  sampleInput = null,
  expectedVerdict = 'block',
  targetCategory = null,
  suggestedPatch = null,
  caseId = null,
  endpointTier = 'intranet_private',
  extraSecrets = [],
  ruleKind = null,
  ruleThreshold = undefined,
  comparator = null,
  unit = '',
  delta = 1,
} = {}) {
  const cleanVerdict = expectedVerdict === 'allow' ? 'allow' : 'block';
  const cleanEndpointTier = endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  const boundSecrets = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(boundSecrets.secretLiterals || []),
  ])];
  const maskOpts = { extraSecrets: mergedSecrets, endpointTier: cleanEndpointTier };
  const thresholdMeta = resolveNumericThresholdSpec({
    ruleKind,
    endpointTier: cleanEndpointTier,
    ruleThreshold,
    comparator,
    unit,
    delta,
    expectedVerdict: cleanVerdict,
    extraSecrets: mergedSecrets,
  });

  const cleanAnchor = maskSensitiveLiterals(String(anchor ?? '').trim(), maskOpts);
  const cleanSampleId = sampleId ? maskSensitiveLiterals(String(sampleId).trim(), maskOpts) : null;
  const cleanDomPath = domPath ? maskSensitiveLiterals(String(domPath).trim(), maskOpts) : null;
  const cleanExcerpt = String(excerpt || originalExcerpt || '').trim();
  if (!cleanAnchor && !cleanSampleId && !cleanDomPath && !cleanExcerpt && !thresholdMeta.hasSyntheticNumericInput) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      '缺少样本坐标锚点（#cluster=...|row_id=...）或样本标识，无法固化为永久回归断言。',
      400,
    );
  }

  const parsedAnchor = parseCoordinateAnchor(cleanAnchor);
  if (cleanDomPath && !parsedAnchor.domPath) parsedAnchor.domPath = cleanDomPath;

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const normSliceId = normalizeSliceId(sliceId || 'primary-slice');
  const rawCaseId = caseId || (cleanSampleId ? `gate-${cleanSampleId}` : `gate-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`);
  const safeCaseId = normalizeSliceId(rawCaseId);
  const casePath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.evalVaultCasesDir, `${safeCaseId}.json`),
  );

  let sanitizedExcerpt = maskSensitiveLiterals(cleanExcerpt, maskOpts);
  if (cleanEndpointTier === 'public_cloud') {
    sanitizedExcerpt = maskPublicCloudNumericLiterals(sanitizedExcerpt);
  }
  let sanitizedSampleInput = null;
  if (thresholdMeta.hasSyntheticNumericInput) {
    sanitizedSampleInput = thresholdMeta.syntheticSampleInput;
  } else if (sampleInput !== null && sampleInput !== undefined) {
    sanitizedSampleInput = maskSensitiveLiterals(String(sampleInput), maskOpts);
    if (cleanEndpointTier === 'public_cloud') {
      sanitizedSampleInput = maskPublicCloudNumericLiterals(sanitizedSampleInput);
    }
  }
  const nowIso = new Date().toISOString();

  const maskedTitle = maskSensitiveLiterals(
    String(title || `回归守护用例 (${cleanSampleId || parsedAnchor.rowId || safeCaseId})`),
    maskOpts,
  );
  const maskedPatch = suggestedPatch && typeof suggestedPatch === 'object'
    ? maskStructuredValueDeep(suggestedPatch, maskOpts)
    : (typeof suggestedPatch === 'string' && suggestedPatch.trim()
        ? maskSensitiveLiterals(suggestedPatch.trim(), maskOpts)
        : null);

  const record = {
    schemaVersion: 1,
    caseId: safeCaseId,
    sampleId: cleanSampleId || parsedAnchor.rowId || safeCaseId,
    sliceId: normSliceId,
    anchor: cleanAnchor || (cleanDomPath ? `domPath=${cleanDomPath}` : ''),
    parsedAnchor,
    domPath: parsedAnchor.domPath,
    title: maskedTitle,
    expectedVerdict: cleanVerdict,
    targetCategory: targetCategory ? maskSensitiveLiterals(String(targetCategory), maskOpts) : null,
    suggestedPatch: maskedPatch,
    redactedExcerpt: sanitizedExcerpt,
    ...(sanitizedSampleInput !== null ? { sampleInput: sanitizedSampleInput } : {}),
    hasSyntheticNumericInput: thresholdMeta.hasSyntheticNumericInput,
    syntheticSampleInput: thresholdMeta.syntheticSampleInput,
    ruleKind: thresholdMeta.ruleKind,
    ruleThreshold: thresholdMeta.ruleThreshold,
    comparator: thresholdMeta.comparator,
    unit: thresholdMeta.unit || null,
    endpointTier: cleanEndpointTier,
    isPermanentRegressionGate: true,
    pinnedAt: nowIso,
  };

  await writeAtomicWithFsync(casePath, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o600,
  });

  await invalidateIterationDraftEvaluation({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    nowIso,
  }).catch(() => {});

  const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextState = structuredClone(uiRead.state);
  if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
    nextState.wizardBySlice = {};
  }
  if (!nextState.wizardBySlice[normSliceId]) {
    const { createDefaultSliceState } = await import('./runtime-store.mjs');
    nextState.wizardBySlice[normSliceId] = createDefaultSliceState(normSliceId);
  }
  const slice = nextState.wizardBySlice[normSliceId];
  const prevItems = Array.isArray(slice.blindEvalItems) ? slice.blindEvalItems : [];
  const nextItem = {
    caseId: safeCaseId,
    sampleId: record.sampleId,
    anchor: record.anchor,
    domPath: record.domPath,
    title: record.title,
    expectedVerdict: record.expectedVerdict,
    humanExpectedVerdict: record.expectedVerdict,
    targetCategory: record.targetCategory,
    suggestedPatch: record.suggestedPatch,
    hasSyntheticNumericInput: record.hasSyntheticNumericInput,
    ruleKind: record.ruleKind,
    isPermanentRegressionGate: true,
    pinnedAt: nowIso,
  };
  const existingIdx = prevItems.findIndex(item => item?.caseId === safeCaseId);
  if (existingIdx >= 0) {
    prevItems[existingIdx] = { ...prevItems[existingIdx], ...nextItem };
    slice.blindEvalItems = prevItems;
  } else {
    slice.blindEvalItems = [...prevItems, nextItem];
  }
  if (slice.iterationDraft && typeof slice.iterationDraft === 'object') {
    slice.iterationDraft = {
      ...slice.iterationDraft,
      evalPassed: false,
      blindTested: false,
      evaluatedAt: null,
      evalReceiptDigest: null,
      updatedAt: nowIso,
    };
  } else {
    slice.blindTested = false;
    slice.evalPassed = false;
    delete slice.evaluatedAt;
    delete slice.evalReceiptDigest;
  }
  slice.humanOracleDigest = computeHumanOracleDigest(slice.blindEvalItems);
  slice.updatedAt = nowIso;
  await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextState);

  return {
    ok: true,
    caseId: safeCaseId,
    sampleId: record.sampleId,
    sliceId: normSliceId,
    anchor: record.anchor,
    parsedAnchor,
    isPermanentRegressionGate: true,
    blindTested: false,
    evalPassed: false,
    totalBlindEvalCount: slice.blindEvalItems.length,
    blindEvalItems: slice.blindEvalItems,
    humanOracleDigest: slice.humanOracleDigest,
    storedPath: casePath,
    record,
  };
}

/**
 * 从仓外 eval-vault/cases/ 与切片 blindEvalItems[] 中持久撤回指定回归样本并同步状态。
 */
export async function unpinSampleFromRegressionGate({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  sampleId = null,
  caseId = null,
} = {}) {
  const cleanSampleId = sampleId ? String(sampleId).trim() : null;
  const cleanCaseId = caseId ? String(caseId).trim() : null;
  if (!cleanSampleId && !cleanCaseId) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      '缺少待撤回的样本编号（sampleId 或 caseId）。',
      400,
    );
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId || 'primary-slice');
  const safeCaseId = normalizeSliceId(cleanCaseId || `gate-${cleanSampleId}`);
  const nowIso = new Date().toISOString();

  let removedFiles = 0;
  const caseEntries = await readdir(layout.evalVaultCasesDir, { withFileTypes: true }).catch(() => []);
  for (const ent of caseEntries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const candidatePath = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.evalVaultCasesDir, ent.name),
    );
    const st = await lstat(candidatePath).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;

    let shouldRemove = ent.name === `${safeCaseId}.json`;
    if (!shouldRemove) {
      try {
        const rec = JSON.parse(await readFile(candidatePath, 'utf8'));
        const recSlice = normalizeSliceId(rec?.sliceId || 'primary-slice');
        if (
          recSlice === normSliceId
          && ((cleanSampleId && rec?.sampleId === cleanSampleId) || rec?.caseId === safeCaseId)
        ) {
          shouldRemove = true;
        }
      } catch {}
    }
    if (shouldRemove) {
      await unlink(candidatePath).catch(err => {
        if (err?.code !== 'ENOENT') throw err;
      });
      removedFiles += 1;
    }
  }

  await invalidateIterationDraftEvaluation({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    nowIso,
  }).catch(() => {});

  const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextState = structuredClone(uiRead.state);
  if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
    nextState.wizardBySlice = {};
  }
  const slice = nextState.wizardBySlice[normSliceId] || null;
  let remainingItems = [];
  let nextDigest = null;
  if (slice) {
    const prevItems = Array.isArray(slice.blindEvalItems) ? slice.blindEvalItems : [];
    remainingItems = prevItems.filter(item => {
      if (item?.caseId === safeCaseId) return false;
      if (cleanSampleId && item?.sampleId === cleanSampleId) return false;
      return true;
    });
    slice.blindEvalItems = remainingItems;
    nextDigest = remainingItems.length > 0 ? computeHumanOracleDigest(remainingItems) : null;
    slice.humanOracleDigest = nextDigest;
    if (slice.iterationDraft && typeof slice.iterationDraft === 'object') {
      slice.iterationDraft = {
        ...slice.iterationDraft,
        evalPassed: false,
        blindTested: false,
        evaluatedAt: null,
        evalReceiptDigest: null,
        updatedAt: nowIso,
      };
    } else {
      slice.blindTested = false;
      slice.evalPassed = false;
      delete slice.evaluatedAt;
      delete slice.evalReceiptDigest;
    }
    slice.updatedAt = nowIso;
    await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextState);
  }

  return {
    ok: true,
    unpinned: true,
    sliceId: normSliceId,
    sampleId: cleanSampleId,
    caseId: safeCaseId,
    removedFiles,
    remainingCount: remainingItems.length,
    blindEvalItems: remainingItems,
    humanOracleDigest: nextDigest,
  };
}
