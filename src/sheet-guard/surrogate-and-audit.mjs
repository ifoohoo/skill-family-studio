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

// 阶段 3 假数字替身生成器、私有原件锁存、成组单据核验与签字留痕导出

import { createHash, randomUUID } from 'node:crypto';
import { open as fsOpen } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store/core.mjs';
import {
  buildSimpleXlsxBuffer,
  parseNumericLiteral,
  parseWorkbookXmlAndRels,
  readZipCentralDirectory,
  readZipEntryBuffer,
  roundWithPrecision,
} from './core.mjs';
import {
  maskPublicCloudNumericLiterals,
  maskSensitiveLiterals,
} from './redaction.mjs';
import {
  hydrateRowCells,
  readRowsFromEntryStreaming,
  resolveSharedStringsByIndices,
} from './workbook-scan.mjs';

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

// ─── 阶段 4：成组单据归集核验与签字留痕导出 ───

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
