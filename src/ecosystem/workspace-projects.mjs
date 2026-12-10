// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 工作区项目注册、注销与自定义元数据仓外覆写管理

import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import {
  exists,
  portableRepoRef,
  readJsonSafeContained,
  validateSafeLocalRepoPath,
} from './shared.mjs';

export const STUDIO_WORKSPACE_PROJECTS_PATH = '.skill-family-studio/workspace-projects.json';

function formatRuntimeProjectsDisplayPath(rootDigest) {
  return [String.fromCharCode(126), `.skill-family-studio/runtime/${rootDigest}/workspace-projects.json`].join('/');
}

async function readOutOfRepoJsonSafe(layout, filePath) {
  try {
    await assertSafePathWithinBase(layout.safeBaseBoundary, filePath);
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function loadWorkspaceProjectOverrides(workspaceRoot, { homeDir = null, runtimeBaseDir = null } = {}) {
  let rootReal;
  try { rootReal = await realpath(resolve(workspaceRoot)); } catch { return { storagePath: STUDIO_WORKSPACE_PROJECTS_PATH, extraRepos: [], excludedRepos: [], repoMeta: {} }; }
  const hasWsJson = await exists(join(rootReal, '.studio-workspace.json'));
  const wsDoc = hasWsJson ? await readJsonSafeContained(rootReal, '.studio-workspace.json') : null;
  const legacyLocalDoc = await readJsonSafeContained(rootReal, STUDIO_WORKSPACE_PROJECTS_PATH);
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: rootReal, homeDir, runtimeBaseDir });
  const outOfRepoDoc = await readOutOfRepoJsonSafe(layout, layout.workspaceProjectsFile);
  const storageDisplay = formatRuntimeProjectsDisplayPath(layout.rootDigest);

  const rawExtra = [
    ...(Array.isArray(wsDoc?.extraRepos) ? wsDoc.extraRepos : []),
    ...(Array.isArray(legacyLocalDoc?.extraRepos) ? legacyLocalDoc.extraRepos : []),
    ...(Array.isArray(outOfRepoDoc?.extraRepos) ? outOfRepoDoc.extraRepos : []),
  ];
  const rawExcl = [
    ...(Array.isArray(wsDoc?.excludedRepos) ? wsDoc.excludedRepos : []),
    ...(Array.isArray(legacyLocalDoc?.excludedRepos) ? legacyLocalDoc.excludedRepos : []),
    ...(Array.isArray(outOfRepoDoc?.excludedRepos) ? outOfRepoDoc.excludedRepos : []),
  ];
  const repoMeta = {};
  for (const src of [wsDoc?.repoMeta, legacyLocalDoc?.repoMeta, outOfRepoDoc?.repoMeta]) {
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      for (const [k, v] of Object.entries(src)) {
        if (['__proto__', 'constructor', 'prototype'].includes(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
        repoMeta[k] = { ...(Object.hasOwn(repoMeta, k) ? repoMeta[k] : {}), ...v };
      }
    }
  }
  return {
    rootReal,
    storagePath: storageDisplay,
    extraRepos: [...new Set(rawExtra.map(s => String(s ?? '').trim()).filter(Boolean))],
    excludedRepos: [...new Set(rawExcl.map(s => String(s ?? '').trim()).filter(Boolean))],
    repoMeta,
  };
}

async function mutateWorkspaceProjectOverrides(workspaceRoot, mutator, { homeDir = null, runtimeBaseDir = null } = {}) {
  const rootReal = await realpath(resolve(workspaceRoot));
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: rootReal, homeDir, runtimeBaseDir });
  const storageDisplay = formatRuntimeProjectsDisplayPath(layout.rootDigest);
  const existing = (await readOutOfRepoJsonSafe(layout, layout.workspaceProjectsFile))
    || (await readJsonSafeContained(rootReal, STUDIO_WORKSPACE_PROJECTS_PATH))
    || { schemaVersion: 1, extraRepos: [], excludedRepos: [], repoMeta: {} };
  if (!Array.isArray(existing.extraRepos)) existing.extraRepos = [];
  if (!Array.isArray(existing.excludedRepos)) existing.excludedRepos = [];
  if (!existing.repoMeta || typeof existing.repoMeta !== 'object' || Array.isArray(existing.repoMeta)) {
    existing.repoMeta = {};
  }
  await mutator(existing, rootReal, storageDisplay);
  existing.updatedAt = new Date().toISOString();
  await ensureStudioRuntimeDirs(layout);
  await writeAtomicWithFsync(layout.workspaceProjectsFile, `${JSON.stringify(existing, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return { storagePath: storageDisplay, doc: existing, inRepoWrite: false };
}

export async function registerStudioRepo(workspaceRoot, input = {}, { homeDir = null, runtimeBaseDir = null } = {}) {
  const rawPath = String(input.repoPath ?? '').trim();
  if (!rawPath || rawPath.includes('\0')) {
    throw Object.assign(new Error('请提供有效的本地仓库目录路径。'), { statusCode: 400 });
  }
  const rootReal = await realpath(resolve(workspaceRoot));
  const targetReal = await validateSafeLocalRepoPath(rawPath, rootReal);
  const allowUnconfigured = Boolean(input.allowUnconfigured);
  if (!allowUnconfigured && !(await exists(join(targetReal, 'artifact-graph.config.yaml')))) {
    throw Object.assign(new Error('目标目录缺少 artifact-graph.config.yaml；请确认路径指向技能族或受管制品仓库根目录。'), { statusCode: 400 });
  }

  const ref = portableRepoRef(rootReal, targetReal);
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : '';
  const groupLabel = typeof input.groupLabel === 'string' ? input.groupLabel.trim().slice(0, 80) : '';
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : '';
  const effHome = input.homeDir ?? homeDir;
  const effBase = input.runtimeBaseDir ?? runtimeBaseDir;

  const saved = await mutateWorkspaceProjectOverrides(workspaceRoot, async doc => {
    doc.excludedRepos = doc.excludedRepos.filter(x => {
      try { return resolve(rootReal, x) !== targetReal && x !== targetReal && x !== ref; } catch { return true; }
    });
    const alreadyInExtra = doc.extraRepos.some(x => {
      try { return resolve(rootReal, x) === targetReal || x === targetReal || x === ref; } catch { return false; }
    });
    if (!alreadyInExtra) doc.extraRepos.push(ref);
    if (title || groupLabel || description) {
      const prev = Object.hasOwn(doc.repoMeta, ref) ? doc.repoMeta[ref] : {};
      doc.repoMeta[ref] = {
        ...prev,
        ...(title ? { title } : {}),
        ...(groupLabel ? { groupLabel } : {}),
        ...(description ? { description } : {}),
      };
    }
  }, { homeDir: effHome, runtimeBaseDir: effBase });
  return { ok: true, repoPath: sanitizePublicText(ref), realPath: targetReal, storagePath: saved.storagePath, inRepoWrite: false };
}

export async function unregisterStudioRepo(workspaceRoot, input = {}, catalog = null, { homeDir = null, runtimeBaseDir = null } = {}) {
  const repoId = String(typeof input === 'string' ? input : (input.repoId ?? '')).trim();
  if (!repoId) throw Object.assign(new Error('请指定要移除的 repoId。'), { statusCode: 400 });
  const rec = catalog?.byId?.get(repoId);
  if (!rec) throw Object.assign(new Error(`未找到指定的项目仓库：${repoId}`), { statusCode: 404 });
  const allowEmpty = Boolean(
    (input && typeof input === 'object' && input.allowEmpty)
    || rec.configStatus === 'unconfigured'
    || rec.repoRole === 'uninitialized',
  );
  if (catalog.count <= 1 && !allowEmpty) {
    throw Object.assign(new Error('当前仅剩最后 1 个项目，不可全部清空；如需切换请先添加其他项目。'), { statusCode: 400 });
  }
  const rootReal = await realpath(resolve(workspaceRoot));
  const ref = portableRepoRef(rootReal, rec.realPath);
  const effHome = (input && typeof input === 'object' ? input.homeDir : null) ?? homeDir;
  const effBase = (input && typeof input === 'object' ? input.runtimeBaseDir : null) ?? runtimeBaseDir;

  const saved = await mutateWorkspaceProjectOverrides(workspaceRoot, async doc => {
    const matchesTarget = x => {
      if (x === repoId || x === ref || x === rec.realPath) return true;
      try { return resolve(rootReal, x) === rec.realPath; } catch { return false; }
    };
    const wasExtra = doc.extraRepos.some(matchesTarget);
    doc.extraRepos = doc.extraRepos.filter(x => !matchesTarget(x));
    if (!wasExtra && !doc.excludedRepos.some(matchesTarget)) {
      doc.excludedRepos.push(ref);
    }
  }, { homeDir: effHome, runtimeBaseDir: effBase });
  return { ok: true, removedRepoId: repoId, storagePath: saved.storagePath, inRepoWrite: false };
}

export async function updateStudioRepoMeta(workspaceRoot, input = {}, catalog = null, { homeDir = null, runtimeBaseDir = null } = {}) {
  const repoId = String(input.repoId ?? '').trim();
  if (!repoId) throw Object.assign(new Error('请指定要编辑的 repoId。'), { statusCode: 400 });
  const rec = catalog?.byId?.get(repoId);
  if (!rec) throw Object.assign(new Error(`未找到指定的项目仓库：${repoId}`), { statusCode: 404 });

  const rootReal = await realpath(resolve(workspaceRoot));
  const ref = portableRepoRef(rootReal, rec.realPath);
  const effHome = input.homeDir ?? homeDir;
  const effBase = input.runtimeBaseDir ?? runtimeBaseDir;

  if (input.reset === true) {
    const saved = await mutateWorkspaceProjectOverrides(workspaceRoot, async doc => {
      for (const k of [ref, repoId, rec.realPath]) {
        if (k && Object.hasOwn(doc.repoMeta, k)) delete doc.repoMeta[k];
      }
    }, { homeDir: effHome, runtimeBaseDir: effBase });
    return { ok: true, repoId, reset: true, storagePath: saved.storagePath, inRepoWrite: false };
  }

  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : undefined;
  const groupLabel = typeof input.groupLabel === 'string' ? input.groupLabel.trim().slice(0, 80) : undefined;
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : undefined;

  const saved = await mutateWorkspaceProjectOverrides(workspaceRoot, async doc => {
    const key = Object.hasOwn(doc.repoMeta, ref)
      ? ref
      : (Object.hasOwn(doc.repoMeta, repoId) ? repoId : ref);
    const prev = Object.hasOwn(doc.repoMeta, key) && doc.repoMeta[key] && typeof doc.repoMeta[key] === 'object'
      ? doc.repoMeta[key]
      : {};
    const nextMeta = { ...prev };
    if (title !== undefined) {
      if (title) nextMeta.title = title;
      else delete nextMeta.title;
    }
    if (groupLabel !== undefined) {
      if (groupLabel) nextMeta.groupLabel = groupLabel;
      else delete nextMeta.groupLabel;
    }
    if (description !== undefined) {
      if (description) nextMeta.description = description;
      else delete nextMeta.description;
    }
    if (Object.keys(nextMeta).length > 0) doc.repoMeta[key] = nextMeta;
    else delete doc.repoMeta[key];
  }, { homeDir: effHome, runtimeBaseDir: effBase });
  return { ok: true, repoId, reset: false, storagePath: saved.storagePath, inRepoWrite: false };
}
