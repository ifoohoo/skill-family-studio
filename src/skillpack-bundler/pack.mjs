// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-019
// @feature STU017
// @feature STU022
// @scenario S-022
// @scenario S-027

/**
 * 闭世界白名单打包 .skillpack（跨平台 NFC + LF 归一化、禁软链、物理剔除私密目录与凭据）。
 */

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { normalizeSliceId, writeAtomicWithFsync } from '../runtime-store.mjs';
import { buildDeterministicZipBuffer, maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  RUNTIME_LLM_INSTALL_GUIDE,
  SKILLPACK_ERROR_CODES,
  SUPPORTED_RUNTIME_LLM_HOSTS,
  assertNoSecretLiterals,
  computePackDigestSha256,
  isAllowlistedPath,
  isBlacklistedPath,
  isTextFilePath,
  makePackError,
  mergePackExtraSecrets,
  normalizeFileBytesForPack,
  normalizePackRelPath,
  sanitizeIntranetPreset,
  validateRuntimeLlmDeclaration,
} from './policy.mjs';

async function collectAllowlistedEntriesFromDir(sourceDir, { strictBlacklistReject = false } = {}) {
  const srcAbs = resolve(String(sourceDir));
  const rootSt = await lstat(srcAbs);
  if (rootSt.isSymbolicLink()) {
    throw makePackError(
      SKILLPACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
      `源目录本身为符号链接，已拒绝打包：${srcAbs}`,
      400,
    );
  }

  const collected = [];
  const excludedBlacklistedPaths = [];

  async function walk(dirAbs, relPrefix = '') {
    const ents = await readdir(dirAbs, { withFileTypes: true });
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const ent of ents) {
      const childAbs = join(dirAbs, ent.name);
      const relRaw = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const relNorm = normalizePackRelPath(relRaw);
      const st = await lstat(childAbs);

      if (isBlacklistedPath(relNorm)) {
        if (strictBlacklistReject) {
          throw makePackError(
            SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH,
            `命中物理黑名单禁止打包路径：${relNorm}`,
            400,
          );
        }
        excludedBlacklistedPaths.push(relNorm);
        continue;
      }

      if (st.isSymbolicLink()) {
        throw makePackError(
          SKILLPACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
          `打包路径包含符号链接，已拒绝：${relNorm}`,
          400,
        );
      }

      if (st.isDirectory()) {
        await walk(childAbs, relRaw);
      } else if (st.isFile()) {
        if (!isAllowlistedPath(relNorm) || relNorm === 'skillpack.manifest.json' || relNorm === 'presets/intranet-model.json') {
          continue;
        }
        const rawBytes = await readFile(childAbs);
        const executable = process.platform === 'win32'
          ? relNorm.endsWith('.sh')
          : Boolean((st.mode & 0o111) !== 0);
        collected.push({
          relPath: relNorm,
          rawBytes,
          executable,
        });
      }
    }
  }

  await walk(srcAbs);
  return { collected, excludedBlacklistedPaths };
}

/**
 * 闭世界白名单打包 .skillpack（跨平台 NFC + LF 归一化、lstat 禁软链、物理剔除私密目录与凭据，并按 extraSecrets 全字段擦除）。
 */
export async function packSkillpack({
  sourceDir = null,
  files = null,
  packId = 'studio-skillpack',
  version = '1.0.0',
  packType = 'skill_assistant',
  runtimeLlm = undefined,
  lockedRules = false,
  authorDisplayName = '规则制定人',
  includeIntranetPreset = false,
  intranetModelPreset = null,
  outputPath = null,
  strictBlacklistReject = false,
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const resolvedRuntimeLlm = validateRuntimeLlmDeclaration(runtimeLlm);
  const mergedSecrets = await mergePackExtraSecrets({ extraSecrets, homeDir, runtimeBaseDir });
  const maskPackText = str => maskSensitiveLiterals(String(str ?? ''), { extraSecrets: mergedSecrets });
  const candidates = [];
  const excludedBlacklistedPaths = [];

  if (sourceDir) {
    const dirRes = await collectAllowlistedEntriesFromDir(sourceDir, { strictBlacklistReject });
    candidates.push(...dirRes.collected);
    excludedBlacklistedPaths.push(...dirRes.excludedBlacklistedPaths);
  }

  if (files && typeof files === 'object' && !Array.isArray(files)) {
    for (const [rawPath, item] of Object.entries(files)) {
      const relNorm = normalizePackRelPath(rawPath);
      if (isBlacklistedPath(relNorm)) {
        throw makePackError(
          SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH,
          `显式传入的黑名单路径禁止进入 .skillpack：${relNorm}`,
          400,
        );
      }
      if (!isAllowlistedPath(relNorm) || relNorm === 'skillpack.manifest.json') {
        throw makePackError(
          SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH,
          `路径不在闭世界白名单内：${relNorm}`,
          400,
        );
      }
      const rawBytes = Buffer.isBuffer(item)
        ? item
        : (item && typeof item === 'object' && item.data !== undefined
          ? (Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data), 'utf8'))
          : Buffer.from(String(item ?? ''), 'utf8'));
      const executable = Boolean(item && typeof item === 'object' ? item.executable : relNorm.endsWith('.sh'));
      candidates.push({ relPath: relNorm, rawBytes, executable });
    }
  }

  let sanitizedPreset = null;
  if (includeIntranetPreset && intranetModelPreset) {
    sanitizedPreset = sanitizeIntranetPreset(intranetModelPreset);
    sanitizedPreset = {
      ...sanitizedPreset,
      endpointUrl: maskPackText(sanitizedPreset.endpointUrl),
      modelId: maskPackText(sanitizedPreset.modelId),
    };
    candidates.push({
      relPath: 'presets/intranet-model.json',
      rawBytes: Buffer.from(`${JSON.stringify(sanitizedPreset, null, 2)}\n`, 'utf8'),
      executable: false,
    });
  }

  // 检测 NFC 路径及大小写碰撞，并按 Unicode 码点字典序排序
  const seenLower = new Set();
  const normalizedEntries = [];
  for (const item of candidates) {
    const normPath = normalizePackRelPath(item.relPath);
    const low = normPath.toLowerCase();
    if (seenLower.has(low)) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_CONTAINMENT_VIOLATION,
        `检测到路径大小写或 Unicode 归一化碰撞：${normPath}`,
        400,
      );
    }
    seenLower.add(low);

    let packedBytes = normalizeFileBytesForPack(normPath, item.rawBytes);
    assertNoSecretLiterals(normPath, packedBytes);
    if (isTextFilePath(normPath)) {
      packedBytes = Buffer.from(maskPackText(packedBytes.toString('utf8')), 'utf8');
    }
    const sha256 = createHash('sha256').update(packedBytes).digest('hex');

    normalizedEntries.push({
      path: normPath,
      data: packedBytes,
      sha256,
      bytes: packedBytes.length,
      executable: Boolean(item.executable),
    });
  }

  normalizedEntries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const manifestFiles = normalizedEntries.map(e => ({
    path: e.path,
    sha256: e.sha256,
    bytes: e.bytes,
    executable: e.executable,
  }));

  const safePackId = normalizeSliceId(packId);
  const manifestBase = {
    schemaVersion: '1.0',
    packId: safePackId,
    version: maskPackText(version || '1.0.0'),
    packType: String(packType || 'skill_assistant'),
    runtimeLlm: resolvedRuntimeLlm,
    ...(resolvedRuntimeLlm === 'required'
      ? {
          supportedCliHosts: [...SUPPORTED_RUNTIME_LLM_HOSTS],
          cliInstallGuidance: RUNTIME_LLM_INSTALL_GUIDE,
        }
      : {}),
    lockedRules: Boolean(lockedRules),
    authorDisplayName: maskPackText(authorDisplayName || '规则制定人'),
    credentialFreeVerified: true,
    ...(sanitizedPreset ? { intranetModelPreset: sanitizedPreset } : {}),
    files: manifestFiles,
  };
  const packDigestSha256 = computePackDigestSha256(manifestBase);
  const manifest = {
    ...manifestBase,
    packDigestSha256,
  };

  const zipFiles = [
    ...normalizedEntries.map(e => ({
      name: e.path,
      data: e.data,
      executable: e.executable,
    })),
    {
      name: 'skillpack.manifest.json',
      data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
      executable: false,
    },
  ];
  zipFiles.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const zipBuffer = buildDeterministicZipBuffer(zipFiles);

  if (outputPath) {
    const absOut = resolve(String(outputPath));
    await writeAtomicWithFsync(absOut, zipBuffer, { baseDir: dirname(absOut) });
  }

  return {
    ok: true,
    packId: safePackId,
    version: manifest.version,
    runtimeLlm: resolvedRuntimeLlm,
    ...(resolvedRuntimeLlm === 'required' ? { cliInstallGuidance: RUNTIME_LLM_INSTALL_GUIDE } : {}),
    packDigestSha256,
    manifest,
    excludedBlacklistedPaths,
    zipBuffer,
    outputPath: outputPath ? resolve(String(outputPath)) : null,
  };
}
