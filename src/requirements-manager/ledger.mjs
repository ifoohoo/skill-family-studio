// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 仓外运行态需求台账 requirements-ledger.json 读写与仓库分桶维护

import { lstat, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertSafePathWithinBase, writeAtomicWithFsync } from '../runtime-store.mjs';
import { makeHttpError } from './shared.mjs';

export async function readRequirementsLedger(runtimeDir) {
  const empty = { schemaVersion: 1, updatedAt: null, repos: {} };
  if (!runtimeDir) return empty;
  const rtBase = resolve(String(runtimeDir));
  const ledgerFile = join(rtBase, 'requirements-ledger.json');
  try {
    await assertSafePathWithinBase(rtBase, ledgerFile);
    const st = await lstat(ledgerFile);
    if (st.isSymbolicLink() || !st.isFile()) return empty;
    const parsed = JSON.parse(await readFile(ledgerFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    return {
      schemaVersion: 1,
      updatedAt: parsed.updatedAt || null,
      repos: parsed.repos && typeof parsed.repos === 'object' && !Array.isArray(parsed.repos)
        ? parsed.repos
        : {},
    };
  } catch {
    return empty;
  }
}

export async function writeRequirementsLedger(runtimeDir, ledger) {
  if (!runtimeDir) {
    throw makeHttpError(500, '缺少仓外运行态目录 runtimeDir，无法持久化需求台账。', 'RUNTIME_DIR_MISSING');
  }
  const rtBase = resolve(String(runtimeDir));
  await assertSafePathWithinBase(rtBase, rtBase);
  const ledgerFile = join(rtBase, 'requirements-ledger.json');
  const next = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    repos: ledger?.repos && typeof ledger.repos === 'object' ? ledger.repos : {},
  };
  await writeAtomicWithFsync(ledgerFile, `${JSON.stringify(next, null, 2)}\n`, { baseDir: rtBase });
  return next;
}

export function getOrCreateRepoBucket(ledger, repoDigest, repoId) {
  if (!ledger.repos || typeof ledger.repos !== 'object') ledger.repos = {};
  if (!Object.hasOwn(ledger.repos, repoDigest) || !ledger.repos[repoDigest] || typeof ledger.repos[repoDigest] !== 'object') {
    ledger.repos[repoDigest] = {
      repoId: repoId || null,
      items: [],
      overrides: {},
    };
  }
  const bucket = ledger.repos[repoDigest];
  if (!Array.isArray(bucket.items)) bucket.items = [];
  if (!bucket.overrides || typeof bucket.overrides !== 'object' || Array.isArray(bucket.overrides)) bucket.overrides = {};
  return bucket;
}
