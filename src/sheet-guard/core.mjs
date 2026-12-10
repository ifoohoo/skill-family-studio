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

// 表格守卫核心常量、XML/ZIP 底层编解码与纯 Node .xlsx 构建器

import { StringDecoder } from 'node:string_decoder';
import { crc32, createInflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib';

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
export const ID_CARD_RE = /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b|\b[1-9]\d{7}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}\b/g;
export const BANK_CARD_RE = /\b(?:62|4\d|5[1-5])\d{14,17}\b/g;
export const MOBILE_RE = /\b1[3-9]\d{9}\b/g;

export function makeGuardError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

export function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

export function encodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function parseXmlAttrs(attrString) {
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

export async function readZipCentralDirectory(fh, fileSize) {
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

export async function readZipEntryBuffer(fh, entry, tracker) {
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
export async function streamEntryXmlChunks(fh, entry, tracker, onXmlChunk, { chunkSize = 8192 } = {}) {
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

export function normalizeTargetRelPath(rawTarget) {
  const cleaned = String(rawTarget ?? '').trim().replace(/\\/g, '/');
  if (!cleaned) return '';
  if (cleaned.startsWith('/xl/')) return cleaned.slice(1);
  if (cleaned.startsWith('/')) return cleaned.slice(1);
  if (cleaned.startsWith('xl/')) return cleaned;
  return `xl/${cleaned}`;
}

export function parseWorkbookXmlAndRels(workbookXml, relsXml) {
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

export function colLettersToIndex(ref) {
  const letters = String(ref || '').replace(/\d+/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

export function colIndexToLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function parseNumericLiteral(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const cleaned = String(val ?? '').replace(/[¥$,，\s]/g, '');
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) return Number(cleaned);
  return null;
}

export function roundWithPrecision(num, precision = 2) {
  const f = 10 ** precision;
  return Math.round(num * f) / f;
}

export function isSensitiveLiteralValue(val) {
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

// ─── 纯 Node 标准库最小合法 .xlsx 构建器（供测试、签字导出与增量回退导出共享复用） ───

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
