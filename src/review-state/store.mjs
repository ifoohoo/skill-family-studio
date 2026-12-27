// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

/**
 * 审阅台账安全读写、清洗归一化与凭据字面量脱敏持久化。
 */

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  loadBoundCredentialSecrets,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  DEFAULT_STUDIO_REVIEWS_PATH,
  FORBIDDEN_OBJECT_KEYS,
  LEGACY_WORKBENCH_REVIEWS_PATH,
  VALID_DECISION_STATUSES,
  VALID_DISPOSITIONS,
  cleanString,
  emptyReviewStore,
  normalizeLegacyTargetKey,
} from './targets.mjs';

function sanitizeParsedStore(parsed, defaultPrimaryRepoId = null) {
  const decisions = Object.create(null);
  const rawDecisions = parsed?.decisions && typeof parsed.decisions === 'object' && !Array.isArray(parsed.decisions)
    ? parsed.decisions
    : {};
  for (const [k, v] of Object.entries(rawDecisions)) {
    if (FORBIDDEN_OBJECT_KEYS.has(k) || !v || typeof v !== 'object') continue;
    try {
      const qKey = normalizeLegacyTargetKey(k, defaultPrimaryRepoId);
      decisions[qKey] = {
        target: qKey,
        status: VALID_DECISION_STATUSES.has(v.status) ? v.status : 'pending',
        dispositionIntent: VALID_DISPOSITIONS.has(v.dispositionIntent ?? '') ? (v.dispositionIntent ?? '') : '',
        note: cleanString(v.note, 1000),
        ...(typeof v.pendingRevisionRunId === 'string' && v.pendingRevisionRunId.trim()
          ? { pendingRevisionRunId: cleanString(v.pendingRevisionRunId, 120) }
          : {}),
        ...(typeof v.pendingRevisionTxnId === 'string' && v.pendingRevisionTxnId.trim()
          ? { pendingRevisionTxnId: cleanString(v.pendingRevisionTxnId, 120) }
          : {}),
        ...(typeof v.lastCommittedTxnId === 'string' && v.lastCommittedTxnId.trim()
          ? { lastCommittedTxnId: cleanString(v.lastCommittedTxnId, 120) }
          : {}),
        ...(typeof v.contentSha256 === 'string' && v.contentSha256.trim()
          ? { contentSha256: cleanString(v.contentSha256, 80) }
          : {}),
        ...(VALID_DECISION_STATUSES.has(v.priorDecisionStatus)
          ? { priorDecisionStatus: v.priorDecisionStatus }
          : {}),
        updatedAt: v.updatedAt ?? null,
      };
    } catch {}
  }
  const annotations = [];
  for (const rawAnn of Array.isArray(parsed?.annotations) ? parsed.annotations : []) {
    if (!rawAnn || typeof rawAnn !== 'object') continue;
    try {
      const qTarget = normalizeLegacyTargetKey(rawAnn.target, defaultPrimaryRepoId);
      const body = cleanString(rawAnn.body ?? rawAnn.text, 4000);
      if (!body) continue;
      annotations.push({
        id: cleanString(rawAnn.id, 80) || `ann-${randomUUID().slice(0, 12)}`,
        target: qTarget,
        anchor: cleanString(rawAnn.anchor, 160) || null,
        quote: cleanString(rawAnn.quote, 1000) || null,
        body,
        author: cleanString(rawAnn.author, 80) || '审阅者',
        resolved: Boolean(rawAnn.resolved),
        createdAt: rawAnn.createdAt ?? null,
        updatedAt: rawAnn.updatedAt ?? null,
      });
    } catch {}
  }
  return {
    schemaVersion: 2,
    updatedAt: parsed?.updatedAt ?? null,
    decisions,
    annotations,
  };
}

async function resolveExplicitReviewPath(root, reviewsPath) {
  if (!isAbsolute(reviewsPath)) {
    return {
      isRootContained: true,
      absPath: await resolveContained(root, reviewsPath),
      baseDir: null,
    };
  }
  const absTarget = resolve(reviewsPath);
  const candidates = [resolve(root), tmpdir(), homedir()];
  const realCandidates = await Promise.all(candidates.map(p => realpath(p).catch(() => resolve(p))));
  for (const base of [...new Set([...candidates, ...realCandidates])]) {
    try {
      await assertSafePathWithinBase(base, absTarget);
      return { isRootContained: false, absPath: absTarget, baseDir: base };
    } catch {}
  }
  throw Object.assign(new Error(`审阅台账路径超出允许目录边界：${reviewsPath}`), { statusCode: 403 });
}

export async function readStudioReviewStore(
  root,
  {
    reviewsPath = undefined,
    homeDir = null,
    runtimeBaseDir = null,
    legacyFallbackRoot = null,
    defaultPrimaryRepoId = null,
  } = {},
) {
  const useExplicitPath = Boolean(reviewsPath && reviewsPath !== DEFAULT_STUDIO_REVIEWS_PATH);
  if (useExplicitPath) {
    try {
      const target = await resolveExplicitReviewPath(root, reviewsPath);
      await lstat(target.absPath);
      const raw = target.isRootContained
        ? await readFileContained(root, reviewsPath, { encoding: 'utf8' })
        : await readFile(target.absPath, 'utf8');
      return sanitizeParsedStore(JSON.parse(raw), defaultPrimaryRepoId);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  } else {
    try {
      const layout = await resolveStudioRuntimeLayout({ workspaceRoot: root, homeDir, runtimeBaseDir });
      await assertSafePathWithinBase(layout.safeBaseBoundary, layout.reviewsFile);
      const st = await lstat(layout.reviewsFile);
      if (!st.isSymbolicLink() && st.isFile()) {
        const raw = await readFile(layout.reviewsFile, 'utf8');
        return sanitizeParsedStore(JSON.parse(raw), defaultPrimaryRepoId);
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    try {
      const legacyStudioAbs = await resolveContained(root, DEFAULT_STUDIO_REVIEWS_PATH);
      const lst = await lstat(legacyStudioAbs);
      if (!lst.isSymbolicLink() && lst.isFile()) {
        const raw = await readFileContained(root, DEFAULT_STUDIO_REVIEWS_PATH, { encoding: 'utf8' });
        return sanitizeParsedStore(JSON.parse(raw), defaultPrimaryRepoId);
      }
    } catch {}
  }

  for (const candidateRoot of [root, legacyFallbackRoot].filter(Boolean)) {
    try {
      const legAbs = await resolveContained(candidateRoot, LEGACY_WORKBENCH_REVIEWS_PATH);
      await lstat(legAbs);
      const raw = await readFileContained(candidateRoot, LEGACY_WORKBENCH_REVIEWS_PATH, { encoding: 'utf8' });
      return sanitizeParsedStore(JSON.parse(raw), defaultPrimaryRepoId);
    } catch {}
  }
  return emptyReviewStore();
}

export async function writeStudioReviewStore(
  root,
  store,
  {
    reviewsPath = undefined,
    homeDir = null,
    runtimeBaseDir = null,
    extraSecrets = [],
  } = {},
) {
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];
  const maskText = val => (val === null || val === undefined
    ? val
    : maskSensitiveLiterals(String(val), { extraSecrets: mergedSecrets }));

  const plainDecisions = {};
  for (const [k, v] of Object.entries(store.decisions ?? {})) {
    if (FORBIDDEN_OBJECT_KEYS.has(k) || !v || typeof v !== 'object') continue;
    plainDecisions[k] = {
      ...v,
      note: maskText(v.note ?? ''),
    };
  }
  const cleanAnnotations = (Array.isArray(store.annotations) ? store.annotations : []).map(ann => {
    if (!ann || typeof ann !== 'object') return ann;
    return {
      ...ann,
      ...(ann.anchor ? { anchor: maskText(ann.anchor) } : {}),
      ...(ann.quote ? { quote: maskText(ann.quote) } : {}),
      body: maskText(ann.body ?? ''),
      author: maskText(ann.author || '审阅者'),
    };
  });
  const payload = {
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    decisions: plainDecisions,
    annotations: cleanAnnotations,
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const useExplicitPath = Boolean(reviewsPath && reviewsPath !== DEFAULT_STUDIO_REVIEWS_PATH);
  if (useExplicitPath) {
    const target = await resolveExplicitReviewPath(root, reviewsPath);
    await mkdir(dirname(target.absPath), { recursive: true });
    if (target.isRootContained) {
      await writeFileAtomic(root, reviewsPath, serialized);
    } else {
      await writeAtomicWithFsync(target.absPath, serialized, { baseDir: target.baseDir });
    }
  } else {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot: root, homeDir, runtimeBaseDir });
    await ensureStudioRuntimeDirs(layout);
    await writeAtomicWithFsync(layout.reviewsFile, serialized, { baseDir: layout.safeBaseBoundary });
  }
  return payload;
}
