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

// 阶段 1 & 2：零读取工作表目录解析、流式行/共享字符串读取与工作表表头敏感扫描

import { open as fsOpen } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import {
  BANK_CARD_RE,
  ID_CARD_RE,
  MOBILE_RE,
  SENSITIVE_HEADER_RE,
  SHEET_GUARD_ERROR_CODES,
  colLettersToIndex,
  decodeXmlEntities,
  makeGuardError,
  normalizeTargetRelPath,
  parseWorkbookXmlAndRels,
  parseXmlAttrs,
  readZipCentralDirectory,
  readZipEntryBuffer,
  streamEntryXmlChunks,
} from './core.mjs';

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

export async function readRowsFromEntryStreaming(fh, entry, tracker, maxRow = 3) {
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

export async function resolveSharedStringsByIndices(fh, ssEntry, tracker, neededIndices) {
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

export function hydrateRowCells(rows, sharedMap) {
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
