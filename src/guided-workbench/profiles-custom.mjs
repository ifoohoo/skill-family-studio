// @requirement REQ-STUDIO-027
// @feature STU009
// @feature STU022
// @scenario S-027
// 仓库内自定义 Profile Pack（profilePacks.customPaths）零 TOCTOU 加载、校验、注册表装配与读—并—写配置保留

import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createProfilePackRegistry,
  normalizeProfilePacksDeclaration,
  validateProfilePack,
} from 'artifact-graph';
import { readFileContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { isContainedNonSymlinkFile } from './shared.mjs';

export const MAX_CUSTOM_PROFILE_PACK_BYTES = 512 * 1024;
const CUSTOM_PACK_SCAN_DIRS = Object.freeze([
  'packs',
  'artifact-profiles',
  'artifact-profiles/packs',
]);

export function normalizeSafeCustomPackPath(rawPath) {
  const cleaned = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cleaned) return { ok: false, code: 'EMPTY_CUSTOM_PACK_PATH', message: '自定义画像包路径不能为空。' };
  if (cleaned.includes('\0') || cleaned.startsWith('/') || /^[A-Za-z]:\//.test(cleaned)) {
    return { ok: false, code: 'INVALID_CUSTOM_PACK_PATH', message: `路径 "${cleaned}" 必须为仓库内相对路径。` };
  }
  const segs = cleaned.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', message: `路径 "${cleaned}" 包含非法相对路径段，已拒绝。` };
  }
  if (!/\.json$/i.test(cleaned)) {
    return { ok: false, code: 'INVALID_CUSTOM_PACK_EXT', message: `自定义画像包 "${cleaned}" 必须为 .json 文件。` };
  }
  return { ok: true, path: cleaned };
}

/**
 * 零 TOCTOU：通过 readFileContained 直接读取受控字节并校验体积、JSON 与 artifact-graph Profile Pack Schema。
 */
export async function loadContainedCustomProfilePack(repoReal, rawPath) {
  const norm = normalizeSafeCustomPackPath(rawPath);
  if (!norm.ok) return { ok: false, path: String(rawPath ?? ''), code: norm.code, message: norm.message };
  if (!repoReal) {
    return { ok: false, path: norm.path, code: 'MISSING_REPO_ROOT', message: '缺少目标仓库根目录，无法读取自定义画像包。' };
  }
  const exists = await isContainedNonSymlinkFile(repoReal, norm.path);
  if (!exists) {
    return { ok: false, path: norm.path, code: 'CUSTOM_PACK_NOT_FOUND', message: `未找到仓库内常规文件 "${norm.path}"（已跳过软链接或越界路径）。` };
  }
  let buf;
  try {
    buf = await readFileContained(repoReal, norm.path);
  } catch {
    return { ok: false, path: norm.path, code: 'CUSTOM_PACK_READ_FAILED', message: `无法安全读取自定义画像包 "${norm.path}"。` };
  }
  if (Buffer.byteLength(buf) > MAX_CUSTOM_PROFILE_PACK_BYTES) {
    return {
      ok: false,
      path: norm.path,
      code: 'CUSTOM_PACK_TOO_LARGE',
      message: `自定义画像包 "${norm.path}" 超过 ${Math.round(MAX_CUSTOM_PROFILE_PACK_BYTES / 1024)}KB 上限，已拒绝加载。`,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(buf).toString('utf8'));
  } catch {
    return {
      ok: false,
      path: norm.path,
      code: 'CUSTOM_PACK_INVALID_JSON',
      message: `自定义画像包 "${norm.path}" 不是合法 JSON 文档。`,
    };
  }
  const validation = validateProfilePack(parsed);
  if (!validation?.valid) {
    const errDetail = Array.isArray(validation?.errors) && validation.errors.length > 0
      ? validation.errors.slice(0, 3).join('；')
      : '不符合 artifact-graph Profile Pack Schema 规范';
    return {
      ok: false,
      path: norm.path,
      code: 'CUSTOM_PACK_SCHEMA_INVALID',
      message: `自定义画像包 "${norm.path}" Schema 校验未通过：${errDetail}`,
    };
  }
  const tierIds = Object.keys(parsed.tiers || {});
  const defaultTier = parsed.defaultTier || tierIds[0] || 'standard';
  return {
    ok: true,
    path: norm.path,
    pack: parsed,
    meta: {
      path: norm.path,
      id: parsed.id,
      version: parsed.version || '1.0.0',
      title: parsed.title || parsed.id,
      summary: parsed.summary || '',
      defaultTier,
      tiers: tierIds.map(t => ({
        id: t,
        spec: `${parsed.id}:${t}`,
        title: parsed.tiers?.[t]?.title || t,
      })),
    },
  };
}

export async function discoverRepoCustomProfilePacks(repoReal) {
  const empty = {
    candidates: [],
    declaredCustomPaths: [],
    declaredCustomDirs: [],
    declaredSpecs: [],
    rawProfilePacks: null,
  };
  if (!repoReal) return empty;

  let declaredCustomPaths = [];
  let declaredCustomDirs = [];
  let declaredSpecs = [];
  let rawProfilePacks = null;
  if (await isContainedNonSymlinkFile(repoReal, 'artifact-graph.config.yaml')) {
    const rawCfg = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' }).catch(() => null);
    if (rawCfg) {
      try {
        const parsedCfg = parseYaml(rawCfg);
        if (parsedCfg && typeof parsedCfg === 'object' && parsedCfg.profilePacks !== undefined) {
          rawProfilePacks = parsedCfg.profilePacks;
          const norm = normalizeProfilePacksDeclaration(parsedCfg.profilePacks, { validateBuiltInRefs: false });
          declaredCustomPaths = [...new Set(norm.customFilePaths || [])];
          declaredCustomDirs = [...new Set(norm.customDirs || [])];
          declaredSpecs = [...new Set(norm.specs || [])];
        }
      } catch {}
    }
  }

  const candidatePathSet = new Set(declaredCustomPaths);
  const scanDirs = [...new Set([...CUSTOM_PACK_SCAN_DIRS, ...declaredCustomDirs])];
  for (const dirRel of scanDirs) {
    const safeCheck = dirRel.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!safeCheck || safeCheck.startsWith('/') || safeCheck.split('/').includes('..')) continue;
    const dirAbs = join(repoReal, safeCheck);
    let entries;
    try {
      const st = await lstat(dirAbs);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isFile() || !/\.json$/i.test(ent.name)) continue;
      candidatePathSet.add(`${safeCheck}/${ent.name}`);
    }
  }

  const candidates = [];
  for (const relPath of [...candidatePathSet].sort()) {
    const loaded = await loadContainedCustomProfilePack(repoReal, relPath);
    if (loaded.ok) {
      candidates.push({
        valid: true,
        declared: declaredCustomPaths.includes(relPath),
        ...loaded.meta,
        errors: [],
      });
    } else if (declaredCustomPaths.includes(relPath)) {
      candidates.push({
        valid: false,
        declared: true,
        path: relPath,
        id: null,
        title: relPath,
        summary: '',
        defaultTier: null,
        tiers: [],
        errors: [{ code: loaded.code, path: relPath, message: loaded.message }],
      });
    }
  }

  return {
    candidates,
    declaredCustomPaths,
    declaredCustomDirs,
    declaredSpecs,
    rawProfilePacks,
  };
}

export async function buildProfilePackRegistryWithCustom(repoReal, customPaths = []) {
  const registry = createProfilePackRegistry();
  const loadedPacks = [];
  const errors = [];
  const cleanPaths = [...new Set((Array.isArray(customPaths) ? customPaths : []).map(p => String(p || '').trim()).filter(Boolean))];

  for (const relPath of cleanPaths) {
    const loaded = await loadContainedCustomProfilePack(repoReal, relPath);
    if (!loaded.ok) {
      errors.push({ code: loaded.code, path: loaded.path, message: loaded.message });
      continue;
    }
    try {
      registry.register(loaded.pack);
      loadedPacks.push(loaded.meta);
    } catch (err) {
      errors.push({
        code: 'CUSTOM_PACK_REGISTER_FAILED',
        path: loaded.path,
        message: err?.message || `注册自定义画像包 "${loaded.path}" 失败。`,
      });
    }
  }
  return { registry, loadedPacks, errors, validCustomPaths: loadedPacks.map(p => p.path) };
}

/**
 * R1 读—并—写合并规则：
 * - 保留已有对象格式的未识别附加键、customDirs 与 packs[] 中的 { id, tier, path } 对象条目；
 * - 只有当原声明为数组且无任何 customPaths / customDirs 时才保持简洁数组格式。
 */
export function mergeProfilePacksConfigNode(existingRaw, { specs = [], customPaths = null } = {}) {
  const cleanSpecs = [...new Set((Array.isArray(specs) ? specs : []).map(s => String(s || '').trim()).filter(Boolean))];
  const normExisting = existingRaw !== undefined
    ? normalizeProfilePacksDeclaration(existingRaw, { validateBuiltInRefs: false })
    : { specs: [], customFilePaths: [], customDirs: [], errors: [] };

  const wasObject = Boolean(existingRaw && typeof existingRaw === 'object' && !Array.isArray(existingRaw));
  const existingCustomPaths = Array.isArray(existingRaw?.customPaths)
    ? existingRaw.customPaths.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  const existingCustomDirs = Array.isArray(existingRaw?.customDirs)
    ? existingRaw.customDirs.map(s => String(s || '').trim()).filter(Boolean)
    : normExisting.customDirs;

  const existingPackEntries = Array.isArray(existingRaw)
    ? existingRaw
    : (Array.isArray(existingRaw?.packs) ? existingRaw.packs : []);
  const objectEntryBySpec = new Map();
  for (const entry of existingPackEntries) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.id === 'string') {
      const sp = typeof entry.tier === 'string' && entry.tier.trim()
        ? `${entry.id.trim()}:${entry.tier.trim()}`
        : entry.id.trim();
      objectEntryBySpec.set(sp, { ...entry });
    }
  }

  const effectiveCustomPaths = Array.isArray(customPaths)
    ? [...new Set(customPaths.map(s => String(s || '').trim()).filter(Boolean))]
    : existingCustomPaths;

  const mergedPacks = cleanSpecs.map(sp => (objectEntryBySpec.has(sp) ? objectEntryBySpec.get(sp) : sp));
  const shouldUseObject = wasObject || effectiveCustomPaths.length > 0 || existingCustomDirs.length > 0;

  if (!shouldUseObject) {
    return mergedPacks;
  }

  const out = {};
  if (wasObject) {
    for (const [k, v] of Object.entries(existingRaw)) {
      if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue;
      if (k === 'customPaths' || k === 'customDirs' || k === 'packs') continue;
      out[k] = v;
    }
  }
  if (effectiveCustomPaths.length > 0) out.customPaths = effectiveCustomPaths;
  if (existingCustomDirs.length > 0) out.customDirs = [...new Set(existingCustomDirs)];
  out.packs = mergedPacks;
  return out;
}

/**
 * E3：为自定义画像包引入的新类型从 allowedEdges 派生基础关联字段，避免成为孤立节点。
 */
export function deriveRelationFieldsForCustomComposed(composed, existingRelationFields = {}) {
  const out = { ...(existingRelationFields && typeof existingRelationFields === 'object' ? existingRelationFields : {}) };
  const edges = Array.isArray(composed?.allowedEdges) ? composed.allowedEdges : [];
  for (const edge of edges) {
    const fromType = String(edge?.from || '').trim();
    const toType = String(edge?.to || '').trim();
    if (!fromType || !toType || fromType === '*' || toType === '*') continue;
    const fieldName = toType.endsWith('s') ? `related_${toType}` : `related_${toType}s`;
    if (!Array.isArray(out[fromType])) {
      out[fromType] = [];
    }
    if (!out[fromType].includes(fieldName)) {
      out[fromType] = [...out[fromType], fieldName];
    }
  }
  return out;
}
