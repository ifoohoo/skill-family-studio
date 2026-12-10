// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

// 跨版本热升级、增量记录导出与双重强制回退守卫逻辑。

import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  assertSafePathWithinBase,
  evaluateRollbackSafety,
  normalizeSliceId,
  publishReleaseSnapshot,
  readCurrentReleasePointer,
  readReleaseManifest,
  switchCurrentReleasePointer,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { buildSimpleXlsxBuffer } from '../sheet-guard.mjs';
import { WEBAPP_ERROR_CODES } from './protocol.mjs';

export function findDeltaRecords(store, { activeReleaseId, newFieldsOnlyInActiveRelease, watermarkIso }) {
  const watermarkMs = watermarkIso ? Date.parse(watermarkIso) : Number.NaN;
  const newFields = new Set(newFieldsOnlyInActiveRelease || []);
  const deltaFieldsFound = new Set();

  const deltaRecords = (store.records || []).filter(rec => {
    if (rec.releaseId === activeReleaseId) {
      return true;
    }
    const createdMs = Date.parse(rec.createdAt || '');
    const updatedMs = Date.parse(rec.updatedAt || '');
    if (Number.isFinite(watermarkMs)) {
      if ((Number.isFinite(createdMs) && createdMs >= watermarkMs) || (Number.isFinite(updatedMs) && updatedMs >= watermarkMs)) {
        return true;
      }
    }
    for (const f of newFields) {
      const val = rec?.data?.[f];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        deltaFieldsFound.add(f);
        return true;
      }
    }
    return false;
  });

  for (const rec of deltaRecords) {
    for (const f of newFields) {
      const val = rec?.data?.[f];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        deltaFieldsFound.add(f);
      }
    }
  }

  return {
    deltaRecords,
    deltaFieldNames: [...deltaFieldsFound],
  };
}

/**
 * 跨版本热升级：备份 store.json -> 写新版本快照 -> 短排空在途请求 -> 原子切换 current-release.json。
 */
export async function performHotUpgradeWebapp({
  layout,
  store,
  state,
  params,
  drainInFlight,
}) {
  const {
    newReleaseId,
    sourceDir = null,
    files = null,
    contractVersion = 2,
    requiredUpstreamContracts = {},
    dependsOnSliceIds = [],
    schemaFields = null,
    newFieldsOnlyInActiveRelease = null,
    appSchemaVersion = null,
    drainMs = 3000,
  } = params;

  const backupPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.appdataBackupsDir, `pre-${newReleaseId}.bak.json`),
  );
  await writeAtomicWithFsync(backupPath, `${JSON.stringify(store, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  const nextSchemaFields = Array.isArray(schemaFields) ? [...schemaFields] : [...state.schemaFields];
  const addedFields = Array.isArray(newFieldsOnlyInActiveRelease)
    ? [...newFieldsOnlyInActiveRelease]
    : nextSchemaFields.filter(f => !state.schemaFields.includes(f));
  const nextAppSchemaVersion = Number(appSchemaVersion) || (state.appSchemaVersion + 1);

  const published = await publishReleaseSnapshot({
    workspaceRoot: state.workspaceRoot,
    homeDir: state.homeDir,
    runtimeBaseDir: state.runtimeBaseDir,
    releaseId: newReleaseId,
    sliceId: state.sliceId,
    sourceDir,
    files: files || { 'webapp/schema.json': JSON.stringify({ fields: nextSchemaFields }, null, 2) },
    contractVersion,
    requiredUpstreamContracts,
    dependsOnSliceIds,
    appSchemaVersion: nextAppSchemaVersion,
    metadata: {
      schemaFields: nextSchemaFields,
      newFieldsOnlyInActiveRelease: addedFields,
    },
  });

  await drainInFlight(drainMs);

  return {
    nextSchemaFields,
    addedFields,
    nextAppSchemaVersion,
    activeReleaseId: published.releaseId,
    activatedAt: published.manifest.createdAt,
    response: {
      ok: true,
      upgradedTo: published.releaseId,
      backupPath,
      preservedRecordCount: store.records.length,
      schemaFields: [...nextSchemaFields],
      newFieldsOnlyInActiveRelease: [...addedFields],
      pointer: published.pointer,
    },
  };
}

/**
 * 导出新版启用以来的增量登记记录 .xlsx 并签发不可伪造 SHA-256 导出回执。
 */
export async function performExportDeltaXlsx({
  layout,
  store,
  state,
  watermarkAt = null,
  issuedDeltaReceipts,
}) {
  const { deltaRecords, deltaFieldNames } = findDeltaRecords(store, {
    activeReleaseId: state.activeReleaseId,
    newFieldsOnlyInActiveRelease: state.newFieldsOnlyInActiveRelease,
    watermarkIso: watermarkAt || state.activatedAt,
  });

  const headers = ['记录ID', '回执码', '版本', '创建时间', ...state.schemaFields];
  const rows = deltaRecords.map(r => [
    r.id,
    r.receiptCode,
    r.releaseId || '',
    r.createdAt || '',
    ...state.schemaFields.map(f => r.data?.[f] ?? ''),
  ]);

  const xlsxBuffer = buildSimpleXlsxBuffer([{ name: '增量登记记录', headers, rows }]);
  const sha256 = createHash('sha256').update(xlsxBuffer).digest('hex');
  const receipt = {
    receiptId: `delta-${randomUUID().slice(0, 8)}`,
    sha256,
    recordCount: deltaRecords.length,
    recordIds: deltaRecords.map(r => r.id),
    deltaFieldNames,
    activeReleaseId: state.activeReleaseId,
    generatedAt: new Date().toISOString(),
  };
  issuedDeltaReceipts.set(sha256, receipt);

  const receiptPath = join(layout.appdataBackupsDir, `${receipt.receiptId}.json`);
  await writeAtomicWithFsync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  return { ok: true, xlsxBuffer, receipt, receiptPath };
}

/**
 * 版本回退双重强制门禁：先核验跨模块下游兼容，再核验新版新增增量数据是否已导出回执。
 */
export async function performPreflightRollback({
  store,
  state,
  params,
  issuedDeltaReceipts,
}) {
  const {
    targetReleaseId,
    sliceId = state.sliceId,
    slicesById = {},
    deltaExportReceipt = null,
    deltaExportConfirmed = null,
  } = params;

  const targetSliceId = normalizeSliceId(sliceId);
  const pointer = await readCurrentReleasePointer({
    workspaceRoot: state.workspaceRoot,
    homeDir: state.homeDir,
    runtimeBaseDir: state.runtimeBaseDir,
  });
  const targetManifest = await readReleaseManifest({
    workspaceRoot: state.workspaceRoot,
    homeDir: state.homeDir,
    runtimeBaseDir: state.runtimeBaseDir,
    releaseId: targetReleaseId,
  });

  let watermark = state.activatedAt;
  try {
    const activeRelId = pointer?.slices?.[targetSliceId]?.verifiedReleaseId || state.activeReleaseId;
    if (activeRelId && activeRelId !== targetReleaseId) {
      const activeManifest = await readReleaseManifest({
        workspaceRoot: state.workspaceRoot,
        homeDir: state.homeDir,
        runtimeBaseDir: state.runtimeBaseDir,
        releaseId: activeRelId,
      });
      watermark = pointer?.slices?.[targetSliceId]?.activatedAt || activeManifest.createdAt || watermark;
    }
  } catch {}

  const { deltaRecords, deltaFieldNames } = findDeltaRecords(store, {
    activeReleaseId: state.activeReleaseId,
    newFieldsOnlyInActiveRelease: state.newFieldsOnlyInActiveRelease,
    watermarkIso: watermark,
  });
  const incrementalRecordCount = deltaRecords.length;

  const safety = evaluateRollbackSafety({
    slicesById,
    currentReleaseSlices: pointer.slices || {},
    targetSliceId,
    targetContractVersion: Number(targetManifest.contractVersion) || 1,
    targetRequiredUpstreamContracts: targetManifest.requiredUpstreamContracts || {},
    incrementalRecordCount,
  });

  if (safety.blockedByDownstream || safety.incompatibleUpstreams.length > 0) {
    return {
      ok: false,
      allowed: false,
      statusCode: 409,
      code: WEBAPP_ERROR_CODES.ROLLBACK_DOWNSTREAM_INCOMPATIBLE,
      safety,
      incrementalRecordCount,
      deltaFieldNames,
      message: `下游模块依赖当前契约版本，禁止单模块盲目回退至 ${targetReleaseId}。`,
    };
  }

  if (incrementalRecordCount > 0) {
    const receiptSha = deltaExportReceipt?.sha256 || (typeof deltaExportReceipt === 'string' ? deltaExportReceipt : null);
    const issued = receiptSha ? issuedDeltaReceipts.get(receiptSha) : null;
    const receiptValid = Boolean(
      issued
      && issued.recordCount >= incrementalRecordCount
      && deltaExportConfirmed !== false,
    );
    if (!receiptValid) {
      return {
        ok: false,
        allowed: false,
        statusCode: 409,
        code: WEBAPP_ERROR_CODES.ROLLBACK_DELTA_EXPORT_REQUIRED,
        safety,
        incrementalRecordCount,
        deltaFieldNames,
        message: `检测到新版期间新增 ${incrementalRecordCount} 条登记数据，请先一键导出增量 Excel 再安全退回。`,
      };
    }
  }

  return {
    ok: true,
    allowed: true,
    statusCode: 200,
    safety,
    incrementalRecordCount,
    deltaFieldNames,
    targetManifest,
  };
}

/**
 * 执行经双重预检放行的安全回退，备份 appdata 并原子切换 current-release.json。
 */
export async function performExecuteRollback({
  layout,
  store,
  state,
  targetReleaseId,
  sliceId,
}) {
  const backupPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.appdataBackupsDir, `pre-rollback-${targetReleaseId}.bak.json`),
  );
  await writeAtomicWithFsync(backupPath, `${JSON.stringify(store, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  const switched = await switchCurrentReleasePointer({
    workspaceRoot: state.workspaceRoot,
    homeDir: state.homeDir,
    runtimeBaseDir: state.runtimeBaseDir,
    sliceId: normalizeSliceId(sliceId),
    targetReleaseId,
  });

  return {
    switched,
    backupPath,
  };
}
