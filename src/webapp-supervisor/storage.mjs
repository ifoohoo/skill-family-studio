// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

// 子网页守护进程认证凭据持久化与 store.json 原子读写。

import { randomBytes } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { WEBAPP_ERROR_CODES, hashTokenWithSalt, makeAppError } from './protocol.mjs';

export async function ensureSupervisorLayout({ workspaceRoot, homeDir, runtimeBaseDir, currentLayout }) {
  const layout = currentLayout || await resolveStudioRuntimeLayout({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
  });
  await ensureStudioRuntimeDirs(layout);
  return layout;
}

export async function initSupervisorAuth({ layout, authPath, rawSubmitterToken, rawAdminToken }) {
  await assertSafePathWithinBase(layout.safeBaseBoundary, authPath);

  if (!rawSubmitterToken || !rawAdminToken) {
    const existingSt = await lstat(authPath).catch(() => null);
    if (existingSt && existingSt.isFile() && !existingSt.isSymbolicLink() && !rawSubmitterToken && !rawAdminToken) {
      try {
        const parsed = JSON.parse(await readFile(authPath, 'utf8'));
        if (parsed?.submitterTokenHash && parsed?.adminTokenHash) {
          return {
            authRecord: parsed,
            rawSubmitterToken,
            rawAdminToken,
          };
        }
      } catch {}
    }
  }

  const resolvedSubmitter = rawSubmitterToken || `sub-${randomBytes(16).toString('hex')}`;
  const resolvedAdmin = rawAdminToken || `adm-${randomBytes(16).toString('hex')}`;
  const submitterSalt = randomBytes(16).toString('hex');
  const adminSalt = randomBytes(16).toString('hex');

  const authRecord = {
    schemaVersion: 1,
    submitterSalt,
    submitterTokenHash: hashTokenWithSalt(resolvedSubmitter, submitterSalt),
    adminSalt,
    adminTokenHash: hashTokenWithSalt(resolvedAdmin, adminSalt),
    updatedAt: new Date().toISOString(),
  };

  await writeAtomicWithFsync(authPath, `${JSON.stringify(authRecord, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o600,
  });

  return {
    authRecord,
    rawSubmitterToken: resolvedSubmitter,
    rawAdminToken: resolvedAdmin,
  };
}

export async function readStoreRaw({ layout, storePath, appSchemaVersion }) {
  await assertSafePathWithinBase(layout.safeBaseBoundary, storePath);
  try {
    const st = await lstat(storePath);
    if (st.isSymbolicLink()) {
      throw makeAppError(WEBAPP_ERROR_CODES.INVALID_REQUEST, 'store.json 禁止为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(storePath, 'utf8'));
    return {
      schemaVersion: Number(parsed?.schemaVersion) || appSchemaVersion,
      records: Array.isArray(parsed?.records) ? parsed.records : [],
      updatedAt: parsed?.updatedAt || null,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        schemaVersion: appSchemaVersion,
        records: [],
        updatedAt: null,
      };
    }
    throw err;
  }
}

export async function writeStoreRaw({ layout, storePath, appSchemaVersion, store }) {
  const next = {
    schemaVersion: appSchemaVersion,
    records: Array.isArray(store.records) ? store.records : [],
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(storePath, `${JSON.stringify(next, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return next;
}
