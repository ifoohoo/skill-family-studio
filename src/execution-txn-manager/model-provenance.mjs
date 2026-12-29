// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// L2 写集模型溯源账本：记录每个文件最近写入的真实 authorHostId / authorModelId / authorModelFamily / authorModelLineage，供异构独立审阅唯一核验。

import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertSafePathWithinBase,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';

const PROVENANCE_SCHEMA_VERSION = 1;
const MAX_FAMILIES_PER_FILE = 8;
const MAX_LINEAGES_PER_FILE = 8;
const PLACEHOLDER_MODEL_TOKENS = new Set(['', 'auto', 'default', 'none', 'unknown']);

let _cachedInferrersPromise = null;

export async function loadDriverModelInferrers() {
  if (!_cachedInferrersPromise) {
    _cachedInferrersPromise = (async () => {
      try {
        const localPath = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
        if (existsSync(localPath)) {
          const mod = await import(pathToFileURL(localPath).href);
          if (typeof mod?.inferModelFamily === 'function') {
            return {
              inferModelFamily: mod.inferModelFamily,
              inferModelLineage: typeof mod.inferModelLineage === 'function' ? mod.inferModelLineage : mod.inferModelFamily,
            };
          }
        }
      } catch {}
      try {
        const pkg = await import('skill-family-execution-driver');
        if (typeof pkg?.inferModelFamily === 'function') {
          return {
            inferModelFamily: pkg.inferModelFamily,
            inferModelLineage: typeof pkg.inferModelLineage === 'function' ? pkg.inferModelLineage : pkg.inferModelFamily,
          };
        }
      } catch {}
      return {
        inferModelFamily: () => null,
        inferModelLineage: () => null,
      };
    })();
  }
  return _cachedInferrersPromise;
}

export function normalizeValidAuthorModelId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_MODEL_TOKENS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

export function normalizeProvenanceToken(raw) {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (!lower || PLACEHOLDER_MODEL_TOKENS.has(lower)) return null;
  return lower;
}

async function readProvenanceStoreRaw(layout) {
  const filePath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.runtimeDir, 'model-provenance.json'),
  );
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return { filePath, files: {} };
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') {
      return { filePath, files: { ...parsed.files } };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { filePath, files: {} };
  }
  return { filePath, files: {} };
}

export async function recordTxnModelProvenance({
  layout,
  txnId,
  changes = [],
  authorHostId = null,
  authorModelId = null,
  authorModelFamily = null,
  authorModelLineage = null,
} = {}) {
  if (!layout || !Array.isArray(changes) || changes.length === 0) return null;
  const { inferModelFamily, inferModelLineage } = await loadDriverModelInferrers();

  const cleanHostId = typeof authorHostId === 'string' && authorHostId.trim() && authorHostId.trim().toLowerCase() !== 'auto'
    ? authorHostId.trim()
    : null;
  const cleanModelId = normalizeValidAuthorModelId(authorModelId);
  const explicitLineage = normalizeProvenanceToken(authorModelLineage);
  const rawExplicitFamily = normalizeProvenanceToken(authorModelFamily);
  const explicitFamily = rawExplicitFamily ? rawExplicitFamily.split(':')[0] : null;

  const inferredLineage = (cleanHostId || cleanModelId)
    ? normalizeProvenanceToken(inferModelLineage(cleanHostId, cleanModelId))
    : null;
  const inferredFamily = (cleanHostId || cleanModelId)
    ? normalizeProvenanceToken(inferModelFamily(cleanHostId, cleanModelId))
    : null;

  const normLineage = explicitLineage
    || inferredLineage
    || (explicitFamily ? (normalizeProvenanceToken(inferModelLineage(null, explicitFamily)) || explicitFamily) : null);
  const normFamily = explicitFamily
    || (normLineage ? normLineage.split(':')[0] : null)
    || inferredFamily;

  const { filePath, files } = await readProvenanceStoreRaw(layout);
  const now = new Date().toISOString();
  for (const ch of changes) {
    if (!ch || !ch.relPath) continue;
    const prev = files[ch.relPath] && typeof files[ch.relPath] === 'object' ? files[ch.relPath] : {};
    const prevFamilies = Array.isArray(prev.families)
      ? prev.families.map(normalizeProvenanceToken).filter(Boolean).map(f => f.split(':')[0])
      : [];
    const nextFamilies = normFamily
      ? [...new Set([...prevFamilies, normFamily])].slice(-MAX_FAMILIES_PER_FILE)
      : prevFamilies;

    const prevLineages = Array.isArray(prev.lineages)
      ? prev.lineages.map(normalizeProvenanceToken).filter(Boolean)
      : [];
    if (prevLineages.length === 0) {
      const legacyPrevHost = typeof prev.lastHostId === 'string' && prev.lastHostId.trim() ? prev.lastHostId.trim() : null;
      const legacyPrevModel = normalizeValidAuthorModelId(prev.lastModelId);
      const legacyPrevFam = normalizeProvenanceToken(prev.lastModelFamily);
      const seededPrevLin = normalizeProvenanceToken(prev.lastModelLineage)
        || ((legacyPrevHost || legacyPrevModel) ? normalizeProvenanceToken(inferModelLineage(legacyPrevHost, legacyPrevModel)) : null)
        || legacyPrevFam;
      if (seededPrevLin) prevLineages.push(seededPrevLin);
    }
    const nextLineages = normLineage
      ? [...new Set([...prevLineages, normLineage])].slice(-MAX_LINEAGES_PER_FILE)
      : prevLineages;

    const prevHistory = Array.isArray(prev.history) ? prev.history.filter(e => e && typeof e === 'object') : [];
    const nextHistory = [
      ...prevHistory,
      {
        txnId: String(txnId || ''),
        hostId: cleanHostId,
        modelId: cleanModelId,
        family: normFamily,
        lineage: normLineage,
        at: now,
      },
    ].slice(-20);

    files[ch.relPath] = {
      lastTxnId: String(txnId || ''),
      lastHostId: cleanHostId || prev.lastHostId || null,
      lastModelId: cleanModelId || prev.lastModelId || null,
      lastModelFamily: normFamily || prev.lastModelFamily || null,
      lastModelLineage: normLineage || prev.lastModelLineage || null,
      families: nextFamilies,
      lineages: nextLineages,
      history: nextHistory,
      ...(prev.baselineArchivedAt ? { baselineArchivedAt: prev.baselineArchivedAt } : {}),
      updatedAt: now,
    };
  }
  const doc = {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    rootDigest: layout.rootDigest,
    updatedAt: now,
    files,
  };
  await writeAtomicWithFsync(filePath, `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

export async function resetFileModelProvenanceBaseline({
  rootReal,
  relPaths = [],
  runtimeBaseDir = null,
  homeDir = null,
  archivedAt = null,
} = {}) {
  if (!rootReal || !Array.isArray(relPaths) || relPaths.length === 0) return null;
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: rootReal, homeDir, runtimeBaseDir });
  const { filePath, files } = await readProvenanceStoreRaw(layout);
  const now = typeof archivedAt === 'string' && archivedAt.trim() ? archivedAt.trim() : new Date().toISOString();
  let changed = false;
  for (const rawP of relPaths) {
    const p = String(rawP || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!p) continue;
    const prev = files[p] && typeof files[p] === 'object' ? files[p] : null;
    if (!prev) continue;
    files[p] = {
      ...prev,
      baselineArchivedAt: now,
    };
    changed = true;
  }
  if (!changed) return null;
  const doc = {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    rootDigest: layout.rootDigest,
    updatedAt: now,
    files,
  };
  await writeAtomicWithFsync(filePath, `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

export async function readFileModelProvenance({
  rootReal,
  relPaths = [],
  runtimeBaseDir = null,
  homeDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: rootReal, homeDir, runtimeBaseDir });
  const { inferModelLineage } = await loadDriverModelInferrers();
  const { files } = await readProvenanceStoreRaw(layout);
  const byFile = {};
  const allFamilies = new Set();
  const allLineages = new Set();
  const wanted = Array.isArray(relPaths) && relPaths.length > 0 ? relPaths : Object.keys(files);
  for (const rawP of wanted) {
    const p = String(rawP || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!p) continue;
    const rec = files[p] || null;
    if (rec && typeof rec === 'object') {
      const baselineMs = typeof rec.baselineArchivedAt === 'string' ? Date.parse(rec.baselineArchivedAt) : NaN;
      const hasBaseline = Number.isFinite(baselineMs);
      const historyList = Array.isArray(rec.history) ? rec.history.filter(e => e && typeof e === 'object') : [];
      const postBaselineHistory = hasBaseline
        ? historyList.filter(e => {
            const t = typeof e.at === 'string' ? Date.parse(e.at) : NaN;
            return Number.isFinite(t) && t > baselineMs;
          })
        : [];
      const updatedMs = typeof rec.updatedAt === 'string' ? Date.parse(rec.updatedAt) : NaN;
      const updatedAfterBaseline = hasBaseline && Number.isFinite(updatedMs) && updatedMs > baselineMs;

      // 若目标文件曾完成独立 PASS 归档（baselineArchivedAt 存在），则仅按归档之后的本轮写入统计作者模型族，
      // 防止早期历史已发布版本中的旧作者族污染本轮异构独立复核判定（IDEA-0184）。
      if (hasBaseline && postBaselineHistory.length > 0) {
        const roundLineages = new Set();
        const roundFamilies = new Set();
        let lastEntry = postBaselineHistory[postBaselineHistory.length - 1];
        for (const h of postBaselineHistory) {
          const hLin = normalizeProvenanceToken(h.lineage)
            || ((h.hostId || h.modelId) ? normalizeProvenanceToken(inferModelLineage(h.hostId, h.modelId)) : null)
            || normalizeProvenanceToken(h.family);
          const hFam = normalizeProvenanceToken(h.family)?.split(':')[0] || (hLin ? hLin.split(':')[0] : null);
          if (hLin) roundLineages.add(hLin);
          if (hFam) roundFamilies.add(hFam);
        }
        const scopedRec = {
          ...rec,
          lastTxnId: lastEntry?.txnId || rec.lastTxnId,
          lastHostId: lastEntry?.hostId || rec.lastHostId || null,
          lastModelId: lastEntry?.modelId || rec.lastModelId || null,
          lastModelFamily: normalizeProvenanceToken(lastEntry?.family)?.split(':')[0] || rec.lastModelFamily || null,
          lastModelLineage: normalizeProvenanceToken(lastEntry?.lineage) || rec.lastModelLineage || null,
          families: [...roundFamilies],
          lineages: [...roundLineages],
        };
        byFile[p] = scopedRec;
        for (const lin of roundLineages) {
          allLineages.add(lin);
          const base = lin.split(':')[0];
          if (base) allFamilies.add(base);
        }
        for (const fam of roundFamilies) allFamilies.add(fam);
        continue;
      }
      if (hasBaseline && updatedAfterBaseline) {
        const recHost = typeof rec.lastHostId === 'string' && rec.lastHostId.trim() ? rec.lastHostId.trim() : null;
        const recModel = normalizeValidAuthorModelId(rec.lastModelId);
        const derivedLastLin = normalizeProvenanceToken(rec.lastModelLineage)
          || ((recHost || recModel) ? normalizeProvenanceToken(inferModelLineage(recHost, recModel)) : null)
          || normalizeProvenanceToken(rec.lastModelFamily);
        const lastFam = normalizeProvenanceToken(rec.lastModelFamily)?.split(':')[0] || (derivedLastLin ? derivedLastLin.split(':')[0] : null);
        byFile[p] = {
          ...rec,
          families: lastFam ? [lastFam] : [],
          lineages: derivedLastLin ? [derivedLastLin] : [],
        };
        if (derivedLastLin) allLineages.add(derivedLastLin);
        if (lastFam) allFamilies.add(lastFam);
        continue;
      }

      byFile[p] = rec;
      const fileLineages = new Set();
      for (const lin of (Array.isArray(rec.lineages) ? rec.lineages : [])) {
        const cleanLin = normalizeProvenanceToken(lin);
        if (cleanLin) fileLineages.add(cleanLin);
      }
      const explicitLastLin = normalizeProvenanceToken(rec.lastModelLineage);
      const recHost = typeof rec.lastHostId === 'string' && rec.lastHostId.trim() ? rec.lastHostId.trim() : null;
      const recModel = normalizeValidAuthorModelId(rec.lastModelId);
      const derivedLastLin = explicitLastLin
        || ((recHost || recModel) ? normalizeProvenanceToken(inferModelLineage(recHost, recModel)) : null);
      if (derivedLastLin) fileLineages.add(derivedLastLin);

      const representedBases = new Set([...fileLineages].map(l => l.split(':')[0]));
      const rawFamilies = [
        ...(Array.isArray(rec.families) ? rec.families : []),
        ...(rec.lastModelFamily ? [rec.lastModelFamily] : []),
      ];
      for (const fam of rawFamilies) {
        const cleanFam = normalizeProvenanceToken(fam);
        if (!cleanFam) continue;
        const base = cleanFam.split(':')[0];
        if (base) allFamilies.add(base);
        if (base && !representedBases.has(base)) {
          fileLineages.add(cleanFam);
        }
      }
      for (const lin of fileLineages) {
        allLineages.add(lin);
        const base = lin.split(':')[0];
        if (base) allFamilies.add(base);
      }
    }
  }
  return {
    byFile,
    authorFamilies: [...allFamilies],
    authorLineages: [...allLineages],
  };
}
