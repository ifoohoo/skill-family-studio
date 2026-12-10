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

// 百万单元格忽略 <dimension> 单行 XML 状态机流式分页引擎

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open as fsOpen, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { writeAtomicWithFsync } from '../runtime-store/core.mjs';
import {
  SENSITIVE_HEADER_RE,
  SHEET_GUARD_ERROR_CODES,
  colIndexToLetters,
  colLettersToIndex,
  decodeXmlEntities,
  isSensitiveLiteralValue,
  makeGuardError,
  normalizeTargetRelPath,
  parseWorkbookXmlAndRels,
  parseXmlAttrs,
  readZipCentralDirectory,
  readZipEntryBuffer,
  streamEntryXmlChunks,
} from './core.mjs';
import { resolveSharedStringsByIndices } from './workbook-scan.mjs';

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
