// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// 因果验收主运行记录选择辅助：按 runId 精确命中或按 startedAt/终态时间/runId 字典序选择唯一主记录。
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

function normalizeRealPath(raw) {
  if (!raw) return '';
  return resolve(String(raw)).replace(/\\/g, '/').replace(/\/+$/, '');
}

function parseTimeMs(raw) {
  if (!raw) return null;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

function compareRecords(a, b) {
  const sa = parseTimeMs(a?.startedAt) ?? -Infinity;
  const sb = parseTimeMs(b?.startedAt) ?? -Infinity;
  if (sa !== sb) return sb - sa;
  const ea = parseTimeMs(a?.endedAt ?? a?.finishedAt) ?? -Infinity;
  const eb = parseTimeMs(b?.endedAt ?? b?.finishedAt) ?? -Infinity;
  if (ea !== eb) return eb - ea;
  return String(a?.runId || '').localeCompare(String(b?.runId || ''));
}

async function readJsonFileSafe(absPath) {
  try {
    const st = await lstat(absPath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFile(absPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function listRepoRunRecordsRaw(runtimeDir) {
  if (!runtimeDir) return [];
  const dir = join(resolve(String(runtimeDir)), 'run-records');
  let ents;
  try {
    ents = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const records = [];
  for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const rec = await readJsonFileSafe(join(dir, ent.name));
    if (rec && typeof rec === 'object') records.push(rec);
  }
  return records;
}

export async function selectPrimaryRunRecord({
  runtimeDir = null,
  repoId = null,
  repoRealpath = null,
  runId = null,
  records = null,
} = {}) {
  const all = Array.isArray(records) ? records : await listRepoRunRecordsRaw(runtimeDir);
  const normRepo = repoRealpath ? normalizeRealPath(repoRealpath) : null;
  const matchesRepo = (rec) => {
    if (!rec || typeof rec !== 'object') return false;
    if (repoId) {
      if (!rec.repoId || String(rec.repoId) !== String(repoId)) return false;
    }
    if (normRepo) {
      if (!rec.repoRealpath) return false;
      if (normalizeRealPath(rec.repoRealpath) !== normRepo) return false;
    }
    return true;
  };
  const repoRecords = all.filter(matchesRepo);
  if (runId !== null && runId !== undefined && String(runId).trim() !== '') {
    const requested = String(runId).trim();
    if (!SAFE_RUN_ID_RE.test(requested) || requested.includes('..')) {
      return { primaryRecord: null, selectionReason: 'REQUESTED_RUN_ID_INVALID', requestedRunId: requested, recordCount: repoRecords.length };
    }
    let rec = all.find(r => r?.runId === requested) || null;
    if (!rec && runtimeDir) {
      rec = await readJsonFileSafe(join(resolve(String(runtimeDir)), 'run-records', `${requested}.json`));
    }
    if (!rec) {
      return { primaryRecord: null, selectionReason: 'REQUESTED_RUN_ID_NOT_FOUND', requestedRunId: requested, recordCount: repoRecords.length };
    }
    if (!matchesRepo(rec)) {
      return { primaryRecord: null, selectionReason: 'REQUESTED_RUN_ID_REPO_MISMATCH', requestedRunId: requested, recordCount: repoRecords.length };
    }
    return { primaryRecord: rec, repoRecords, selectionReason: 'REQUESTED_RUN_ID', requestedRunId: requested, recordCount: repoRecords.length };
  }
  if (repoRecords.length === 0) {
    return { primaryRecord: null, repoRecords: [], selectionReason: 'NO_RECORDS', requestedRunId: null, recordCount: 0 };
  }
  const sorted = [...repoRecords].sort(compareRecords);
  return { primaryRecord: sorted[0], repoRecords: sorted, selectionReason: 'LATEST_RECORD', requestedRunId: null, recordCount: repoRecords.length };
}
