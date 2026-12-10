// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// 仓外 task-bindings.json 持久化读写与三维确定性自动绑定评分算法。

import { lstat, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import {
  TIME_WINDOW_BUFFER_MS,
  makeBindingError,
  normalizeRelativeWritePath,
} from './constants-and-metrics.mjs';

function emptyBindingsStore() {
  return {
    schemaVersion: 1,
    manualBindings: {},
    archivedSessionIds: [],
    splitHalfGroups: {},
    retriedBatches: {},
    modelTierOverrides: {},
    taskOvernightPolicies: {},
    completedSplitTaskIds: [],
    releasedMilestoneIds: [],
    anchorPrimaryIndex: {},
    updatedAt: null,
  };
}

export async function readTaskBindingsStore({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null } = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const storePath = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.runtimeDir, 'task-bindings.json'));
  try {
    const st = await lstat(storePath);
    if (st.isSymbolicLink()) {
      throw makeBindingError('SYMLINK_FORBIDDEN', 'task-bindings.json 严禁为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(storePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { layout, storePath, store: { ...emptyBindingsStore(), ...parsed } };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return { layout, storePath, store: emptyBindingsStore() };
}

export async function writeTaskBindingsStore({ layout, storePath, store }) {
  await ensureStudioRuntimeDirs(layout);
  const next = {
    ...emptyBindingsStore(),
    ...store,
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(storePath, `${JSON.stringify(next, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return next;
}

function computeWriteSetScore(sessionWritePaths, taskExpectedPaths, rootReal) {
  const sPaths = [...new Set((sessionWritePaths || []).map(p => normalizeRelativeWritePath(p, rootReal)).filter(Boolean))];
  const tPaths = [...new Set((taskExpectedPaths || []).map(p => normalizeRelativeWritePath(p, rootReal)).filter(Boolean))];
  if (sPaths.length === 0 || tPaths.length === 0) return 0;

  let exactHits = 0;
  let patternHits = 0;
  let hitScore = 0;
  for (const sp of sPaths) {
    if (tPaths.includes(sp)) {
      exactHits += 1;
      hitScore += 1;
      continue;
    }
    const sDir = posix.dirname(sp);
    const hasGlobOrDirPrefix = tPaths.some(tp => {
      if (tp.endsWith('/**')) return sp.startsWith(tp.slice(0, -2));
      if (tp.endsWith('/*')) return sp.startsWith(tp.slice(0, -1));
      if (!/\.[a-z0-9]{1,8}$/i.test(tp)) {
        const cleanDir = tp.replace(/\/+$/, '');
        return Boolean(cleanDir) && sp.startsWith(`${cleanDir}/`);
      }
      return false;
    });
    if (hasGlobOrDirPrefix) {
      patternHits += 1;
      hitScore += 0.85;
      continue;
    }
    const hasSameDirSibling = tPaths.some(tp => {
      const tDir = posix.dirname(tp);
      return sDir !== '.' && tDir !== '.' && (sDir === tDir || sDir.startsWith(`${tDir}/`) || tDir.startsWith(`${sDir}/`));
    });
    if (hasSameDirSibling) hitScore += 0.15;
  }

  if (hitScore <= 0) return 0;
  const denom = Math.max(Math.min(sPaths.length, tPaths.length), Math.ceil(sPaths.length * 0.5));
  const rawRatio = Math.min(1, hitScore / Math.max(1, denom));
  if (exactHits >= 2 || exactHits + patternHits >= 2) {
    return Math.min(60, Math.max(52, Math.round(rawRatio * 60)));
  }
  return Math.min(60, Math.round(rawRatio * 60));
}

function computeTimeWindowScore(session, task) {
  const sStart = Date.parse(session.startedAt || '');
  const sEnd = Date.parse(session.updatedAt || session.startedAt || '');
  const tStart = Date.parse(task.activeFrom || '');
  const tEnd = Date.parse(task.activeTo || task.activeFrom || '');
  if (!Number.isFinite(sStart) || !Number.isFinite(tStart)) return 0;

  const sMin = Math.min(sStart, Number.isFinite(sEnd) ? sEnd : sStart);
  const sMax = Math.max(sStart, Number.isFinite(sEnd) ? sEnd : sStart);
  const tMin = Math.min(tStart, Number.isFinite(tEnd) ? tEnd : tStart) - TIME_WINDOW_BUFFER_MS;
  const tMax = Math.max(tStart, Number.isFinite(tEnd) ? tEnd : tStart) + TIME_WINDOW_BUFFER_MS;

  const overlapStart = Math.max(sMin, tMin);
  const overlapEnd = Math.min(sMax, tMax);
  if (overlapEnd < overlapStart) return 0;

  const sessionSpan = Math.max(1, sMax - sMin);
  const overlapRatio = Math.min(1, Math.max(0.5, (overlapEnd - overlapStart) / sessionSpan));
  return Math.min(30, Math.round(overlapRatio * 30));
}

export function doesSessionMatchExplicitTaskId(session, task) {
  const tid = String(task.taskId || '').trim();
  if (!tid) return false;
  if (session.taskId === tid) return true;
  if (Array.isArray(session.taskIds) && session.taskIds.includes(tid)) return true;
  if (Array.isArray(session.tags) && session.tags.includes(tid)) return true;
  const textBlob = `${session.prompt || ''}\n${session.duty || ''}\n${session.name || ''}`;
  const escaped = tid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:\\[|\\b)${escaped}(?:\\]|\\b)`, 'i');
  return re.test(textBlob);
}

export function scoreSessionToTask(session, task, workspaceRootReal = null) {
  const matchedSignals = [];
  let rawScore = 0;
  const explicitTaskIdMatch = doesSessionMatchExplicitTaskId(session, task);
  if (explicitTaskIdMatch) {
    matchedSignals.push('task_id');
    rawScore += 100;
  }
  const writeScore = computeWriteSetScore(session.writePaths, task.expectedWritePaths, workspaceRootReal);
  if (writeScore > 0) {
    matchedSignals.push('write_set');
    rawScore += writeScore;
  }
  const timeScore = computeTimeWindowScore(session, task);
  if (timeScore > 0) {
    matchedSignals.push('time_window');
    rawScore += timeScore;
  }
  return {
    explicitTaskIdMatch,
    score: Math.min(100, rawScore),
    matchedSignals,
  };
}
