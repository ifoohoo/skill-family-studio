// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

// UI 扩展包 Registry 状态读写与五重门禁安装、校验、停用/卸载生命周期管理

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  writeAtomicWithFsync,
} from '../runtime-store/core.mjs';
import { assertZeroBareSpecifiers } from './bare-specifier-lex.mjs';
import {
  ALLOWED_COMMERCIAL_SAFE_LICENSES,
  FORBIDDEN_PACK_DEPENDENCIES,
  OFFICIAL_UI_PACK_SPECS,
  UI_PACKS_REGISTRY_SCHEMA,
  UI_PACK_ERROR_CODES,
  assertSafePackSegment,
  computeUiPackDigest,
  makePackError,
  normalizeSha256Hex,
  resolveUiPacksBaseDir,
  sha256Hex,
} from './core.mjs';
import {
  normalizePkgName,
  parseUstarTarGz,
  validatePackLicenseAndDependencies,
} from './license-and-archive.mjs';
import { buildOfficialUiPackArchive } from './official-bundles.mjs';

async function readRegistrySafe({ baseBoundary, uiPacksDir }) {
  const regPath = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, 'registry.json'));
  try {
    const st = await lstat(regPath);
    if (st.isSymbolicLink()) {
      throw makePackError(
        UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        'ui-packs registry.json 严禁为符号链接。',
        422,
      );
    }
    const parsed = JSON.parse(await readFile(regPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        regPath,
        registry: {
          schemaVersion: UI_PACKS_REGISTRY_SCHEMA,
          updatedAt: parsed.updatedAt || null,
          packs: parsed.packs && typeof parsed.packs === 'object' && !Array.isArray(parsed.packs)
            ? parsed.packs
            : {},
        },
      };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return {
    regPath,
    registry: {
      schemaVersion: UI_PACKS_REGISTRY_SCHEMA,
      updatedAt: null,
      packs: {},
    },
  };
}

async function writeRegistryAtomic({ baseBoundary, uiPacksDir, registry }) {
  await assertSafePathWithinBase(baseBoundary, uiPacksDir);
  await mkdir(uiPacksDir, { recursive: true });
  const regPath = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, 'registry.json'));
  const next = {
    schemaVersion: UI_PACKS_REGISTRY_SCHEMA,
    updatedAt: new Date().toISOString(),
    packs: registry.packs || {},
  };
  await writeAtomicWithFsync(regPath, `${JSON.stringify(next, null, 2)}\n`, {
    baseDir: baseBoundary,
  });
  return next;
}

async function verifyStagedOrInstalledDirectory(targetDir, baseBoundary) {
  await assertSafePathWithinBase(baseBoundary, targetDir);
  const manifestPath = await assertSafePathWithinBase(baseBoundary, join(targetDir, 'manifest.json'));
  let manifestRaw;
  try {
    const st = await lstat(manifestPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw makePackError(UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK, 'manifest.json 非普通文件或包含软链。', 422);
    }
    manifestRaw = await readFile(manifestPath, 'utf8');
  } catch (err) {
    if (err?.code === UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK) throw err;
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包缺少 manifest.json。', 422);
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包 manifest.json JSON 解析失败。', 422);
  }

  // 门禁 1：许可证与黑名单校验
  validatePackLicenseAndDependencies(manifest);

  const packId = assertSafePackSegment(manifest.packId, 'packId');
  const version = assertSafePackSegment(manifest.version, 'version');

  // 校验目录内全量文件无符号链接且所有声明文件均存在并通过字节/SHA-256 核验
  const walkAndScan = async (dirAbs, relPrefix = '') => {
    const ents = await readdir(dirAbs, { withFileTypes: true });
    for (const ent of ents) {
      const childAbs = join(dirAbs, ent.name);
      const st = await lstat(childAbs);
      if (st.isSymbolicLink()) {
        throw makePackError(
          UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
          `检测到扩展包内包含符号链接，已拒收：${childAbs}`,
          422,
        );
      }
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (st.isDirectory()) {
        await walkAndScan(childAbs, rel);
      } else if (st.isFile() && rel.startsWith('dist/') && rel.endsWith('.mjs')) {
        const srcText = await readFile(childAbs, 'utf8');
        // 门禁 3：零裸模块说明符扫描
        assertZeroBareSpecifiers(srcText, rel, 'dist');
      }
    }
  };
  await walkAndScan(targetDir);

  const declaredFiles = Array.isArray(manifest.files) ? manifest.files : [];
  if (declaredFiles.length === 0) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH, 'manifest.files 不能为空。', 422);
  }

  const fileChecks = [];
  let totalBytes = 0;
  for (const decl of declaredFiles) {
    const rel = String(decl?.path ?? '').replace(/\\/g, '/');
    if (!rel || rel.startsWith('/') || rel.split('/').includes('..') || rel.includes('\0')) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION, `manifest.files 包含非法路径：${rel}`, 400);
    }
    const fileAbs = await assertSafePathWithinBase(targetDir, join(targetDir, rel));
    let st;
    try {
      st = await lstat(fileAbs);
    } catch {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
        `扩展包缺失声明文件：${rel}`,
        422,
      );
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw makePackError(
        UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        `扩展包文件为符号链接或非普通文件：${rel}`,
        422,
      );
    }
    const buf = await readFile(fileAbs);
    if (Number.isFinite(decl.bytes) && buf.length !== decl.bytes) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
        `文件字节长度不匹配（${rel}：期望 ${decl.bytes}，实际 ${buf.length}）。`,
        422,
      );
    }
    const actualSha = sha256Hex(buf);
    const expectedSha = normalizeSha256Hex(decl.sha256);
    if (!expectedSha || actualSha !== expectedSha) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
        `文件 SHA-256 摘要不匹配（${rel}），扩展包疑似被篡改。`,
        422,
      );
    }
    totalBytes += buf.length;
    fileChecks.push({ path: rel, bytes: buf.length, sha256: actualSha, ok: true });
  }

  if (manifest.entry) {
    const entryCheck = fileChecks.find(f => f.path === manifest.entry);
    if (!entryCheck) {
      throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH, `entry (${manifest.entry}) 未列入 manifest.files 验签清单。`, 422);
    }
  }

  const computedPackDigest = computeUiPackDigest(manifest, fileChecks);
  const declaredPackDigest = String(manifest.packDigestSha256 || '').trim().toLowerCase();
  if (!declaredPackDigest || computedPackDigest !== declaredPackDigest) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_DIGEST_MISMATCH,
      `整包摘要 packDigestSha256 不匹配（期望 ${declaredPackDigest || '<missing>'}，实际 ${computedPackDigest}）。`,
      422,
    );
  }

  return {
    ok: true,
    packId,
    version,
    manifest,
    fileChecks,
    diskBytes: totalBytes,
    packDigestSha256: computedPackDigest,
  };
}

/**
 * 列出官方扩展包与本地已安装扩展包状态（严格区分 installed 与 enabled 双布尔字段）。
 */
export async function listUiPacks({
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });

  const allIds = new Set([
    ...Object.keys(OFFICIAL_UI_PACK_SPECS),
    ...Object.keys(registry.packs || {}),
  ]);

  const packs = [];
  for (const id of allIds) {
    const spec = OFFICIAL_UI_PACK_SPECS[id] || null;
    const rec = registry.packs?.[id] || null;
    const installed = Boolean(rec?.installed);
    const enabled = installed ? Boolean(rec?.enabled) : false;
    const version = rec?.activeVersion || spec?.version || '1.0.0';
    const basePrefix = `/runtime/ui-packs/${id}/${version}`;
    const spdxList = rec?.spdxLicenses || spec?.spdxLicenses || [];
    const components = rec?.sbom?.components || spec?.components || [];
    packs.push({
      packId: id,
      displayName: rec?.displayName || spec?.displayName || id,
      description: spec?.description || '',
      version,
      installed,
      enabled,
      spdxLicenses: [...spdxList],
      sbomSummary: components.map(c => `${c.name}@${c.version} (${c.license})`).join(', '),
      components: components.map(c => ({ ...c })),
      diskBytes: Number(rec?.diskBytes) || 0,
      packDigestSha256: rec?.packDigestSha256 || null,
      installPath: installed ? join(uiPacksDir, id, version) : null,
      entryUrl: installed && enabled ? `${basePrefix}/${rec?.entry || spec?.entry || 'dist/index.mjs'}` : null,
      styleUrls: installed && enabled ? (rec?.styles || spec?.styles || ['dist/style.css']).map(s => `${basePrefix}/${s}`) : [],
      verified: Boolean(rec?.verifiedAt && installed),
      verifiedAt: rec?.verifiedAt || null,
      blockedReason: rec?.blockedReason || null,
    });
  }

  return {
    ok: true,
    uiPacksDir,
    allowedCommercialLicenses: [...ALLOWED_COMMERCIAL_SAFE_LICENSES],
    packs,
  };
}

/**
 * 安装并验证自包含扩展包：五重硬门禁全通过后才原子落盘并写入 registry.json，任一步失败零残留。
 */
export async function installUiPack({
  packId = null,
  version = null,
  mode = 'online',
  archivePath = null,
  archiveBase64 = null,
  archiveBuffer = null,
  spdxLicenses = null,
  sbom = null,
  enableAfterInstall = true,
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  await assertSafePathWithinBase(baseBoundary, uiPacksDir);
  await mkdir(uiPacksDir, { recursive: true });

  const requestedPackId = packId ? assertSafePackSegment(packId, 'packId') : null;
  const requestedVersion = version ? assertSafePackSegment(version, 'version') : null;

  // 若未传入归档体，先针对显式许可证/SBOM 探针或黑名单包名执行前置门禁拦截（422 UI_PACK_LICENSE_FORBIDDEN）
  if (!archiveBuffer && !archiveBase64 && !archivePath && (spdxLicenses || sbom || (requestedPackId && !OFFICIAL_UI_PACK_SPECS[requestedPackId]))) {
    const hasProbePayload = Boolean(spdxLicenses || sbom);
    const packBase = requestedPackId ? normalizePkgName(requestedPackId) : '';
    const hitsForbiddenPkg = FORBIDDEN_PACK_DEPENDENCIES.some(
      forbidden => packBase === forbidden || packBase.includes(`-${forbidden}`) || packBase.startsWith(`${forbidden}-`),
    );
    if (hasProbePayload || hitsForbiddenPkg) {
      validatePackLicenseAndDependencies({
        packId: requestedPackId || 'unknown-pack',
        spdxLicenses: Array.isArray(spdxLicenses) ? spdxLicenses : (hasProbePayload ? [] : ['MIT']),
        sbom: sbom && typeof sbom === 'object' ? sbom : { components: [] },
      });
    }
  }

  // 若已存在同版本且仅处于 disable 状态，online 安装可直接零网络核验并重新启用
  if (requestedPackId && !archiveBuffer && !archiveBase64 && !archivePath) {
    const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
    const existing = registry.packs?.[requestedPackId];
    const targetVer = requestedVersion || existing?.activeVersion || OFFICIAL_UI_PACK_SPECS[requestedPackId]?.version;
    if (existing?.installed && targetVer && existing.activeVersion === targetVer) {
      const existingDir = join(uiPacksDir, requestedPackId, targetVer);
      if (existsSync(existingDir)) {
        const verified = await verifyStagedOrInstalledDirectory(existingDir, baseBoundary);
        const nowIso = new Date().toISOString();
        registry.packs[requestedPackId] = {
          ...existing,
          installed: true,
          enabled: enableAfterInstall !== false,
          verifiedAt: nowIso,
          packDigestSha256: verified.packDigestSha256,
          diskBytes: verified.diskBytes,
        };
        await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
        const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });
        return {
          ok: true,
          packId: requestedPackId,
          version: verified.version,
          installed: true,
          enabled: enableAfterInstall !== false,
          reusedLocal: true,
          packDigestSha256: verified.packDigestSha256,
          diskBytes: verified.diskBytes,
          manifest: verified.manifest,
          pack: state.packs.find(p => p.packId === requestedPackId),
          packs: state.packs,
        };
      }
    }
  }

  // 解析归档缓冲区
  let tgzBuf = null;
  if (Buffer.isBuffer(archiveBuffer)) {
    tgzBuf = archiveBuffer;
  } else if (typeof archiveBase64 === 'string' && archiveBase64.trim()) {
    tgzBuf = Buffer.from(archiveBase64.trim(), 'base64');
  } else if (typeof archivePath === 'string' && archivePath.trim()) {
    const absArchive = resolve(archivePath.trim());
    const st = await lstat(absArchive);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw makePackError(UI_PACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK, '离线扩展包路径不得为符号链接。', 422);
    }
    tgzBuf = await readFile(absArchive);
  } else if (mode === 'online' && requestedPackId) {
    const seed = buildOfficialUiPackArchive(requestedPackId, requestedVersion);
    tgzBuf = seed.archiveBuffer;
  } else {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE,
      '请提供有效的离线 .tgz 归档或官方扩展包 packId。',
      400,
    );
  }

  // 门禁 2：纯 Node 解包至 staging/<nonce>/（先内存检验路径与软链，不写任何目录到正式位）
  const parsed = parseUstarTarGz(tgzBuf);
  const manifestBuf = parsed.files.get('manifest.json');
  if (!manifestBuf) {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, '扩展包根目录缺少 manifest.json。', 422);
  }

  let parsedManifest;
  try {
    parsedManifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    throw makePackError(UI_PACK_ERROR_CODES.UI_PACK_INVALID_ARCHIVE, 'manifest.json JSON 语法无效。', 422);
  }

  // 在向 staging 写入前先完成门禁 1 许可证预检，同时确保写入 staging 后完整重跑门禁 1..4
  validatePackLicenseAndDependencies(parsedManifest);

  const resolvedPackId = assertSafePackSegment(parsedManifest.packId || requestedPackId, 'packId');
  const resolvedVersion = assertSafePackSegment(parsedManifest.version || requestedVersion || '1.0.0', 'version');

  const stagingRoot = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, 'staging'));
  await mkdir(stagingRoot, { recursive: true });
  const stageDir = await assertSafePathWithinBase(stagingRoot, join(stagingRoot, `stg-${randomUUID()}`));
  await mkdir(stageDir, { recursive: true });

  try {
    for (const dirRel of parsed.dirs) {
      const dirAbs = await assertSafePathWithinBase(stageDir, join(stageDir, dirRel));
      await mkdir(dirAbs, { recursive: true });
    }
    for (const [fileRel, buf] of parsed.files.entries()) {
      const fileAbs = await assertSafePathWithinBase(stageDir, join(stageDir, fileRel));
      await mkdir(dirname(fileAbs), { recursive: true });
      await writeAtomicWithFsync(fileAbs, buf, { baseDir: stageDir });
    }

    // 执行完整的门禁 1..4 落盘自检
    const verified = await verifyStagedOrInstalledDirectory(stageDir, baseBoundary);

    // 门禁 5：原子移入 <packId>/<version>/ 并刷新 registry.json
    const packParentDir = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, resolvedPackId));
    await mkdir(packParentDir, { recursive: true });
    const finalDir = await assertSafePathWithinBase(baseBoundary, join(packParentDir, resolvedVersion));
    if (existsSync(finalDir)) {
      await rm(finalDir, { recursive: true, force: true });
    }
    await rename(stageDir, finalDir);

    const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
    const nowIso = new Date().toISOString();
    const shouldEnable = enableAfterInstall !== false;
    registry.packs[resolvedPackId] = {
      packId: resolvedPackId,
      displayName: verified.manifest.displayName || OFFICIAL_UI_PACK_SPECS[resolvedPackId]?.displayName || resolvedPackId,
      activeVersion: resolvedVersion,
      installed: true,
      enabled: shouldEnable,
      entry: verified.manifest.entry || 'dist/index.mjs',
      styles: Array.isArray(verified.manifest.styles) ? verified.manifest.styles : ['dist/style.css'],
      assets: Array.isArray(verified.manifest.assets) ? verified.manifest.assets : [],
      spdxLicenses: verified.manifest.spdxLicenses || [],
      sbom: verified.manifest.sbom || null,
      diskBytes: verified.diskBytes,
      packDigestSha256: verified.packDigestSha256,
      installedAt: nowIso,
      verifiedAt: nowIso,
      blockedReason: null,
    };
    await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
    const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });

    return {
      ok: true,
      packId: resolvedPackId,
      version: resolvedVersion,
      installed: true,
      enabled: shouldEnable,
      packDigestSha256: verified.packDigestSha256,
      diskBytes: verified.diskBytes,
      installPath: finalDir,
      manifest: verified.manifest,
      pack: state.packs.find(p => p.packId === resolvedPackId),
      packs: state.packs,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 重新校验已安装扩展包目录：非软链、SPDX、零裸说明符、逐文件字节与 SHA-256。
 */
export async function verifyUiPack({
  packId,
  version = null,
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const safePackId = assertSafePackSegment(packId, 'packId');
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
  const rec = registry.packs?.[safePackId];
  const targetVer = version ? assertSafePackSegment(version, 'version') : rec?.activeVersion;
  if (!rec?.installed || !targetVer) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
      `扩展包 ${safePackId} 尚未安装，无法执行自检。`,
      404,
    );
  }
  const targetDir = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, safePackId, targetVer));
  if (!existsSync(targetDir)) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
      `扩展包目录缺失：${targetDir}`,
      404,
    );
  }

  const verified = await verifyStagedOrInstalledDirectory(targetDir, baseBoundary);
  const nowIso = new Date().toISOString();
  registry.packs[safePackId] = {
    ...rec,
    verifiedAt: nowIso,
    packDigestSha256: verified.packDigestSha256,
    diskBytes: verified.diskBytes,
  };
  await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });

  return {
    ok: true,
    packId: safePackId,
    version: targetVer,
    installed: true,
    enabled: Boolean(rec.enabled),
    verified: true,
    zeroBareSpecifiers: true,
    verifiedAt: nowIso,
    packDigestSha256: verified.packDigestSha256,
    fileChecks: verified.fileChecks,
  };
}

/**
 * 停用（disable: installed=true, enabled=false 保留磁盘目录）或卸载（uninstall: 清理目录置双 false）。
 */
export async function removeUiPack({
  packId,
  version = null,
  mode = null,
  action = null,
  homeDir = null,
  uiPacksBaseDir = null,
  runtimeBaseDir = null,
} = {}) {
  const effectiveMode = String(mode || action || 'disable').trim().toLowerCase();
  const safePackId = assertSafePackSegment(packId, 'packId');
  const { baseBoundary, uiPacksDir } = resolveUiPacksBaseDir({ homeDir, uiPacksBaseDir, runtimeBaseDir });
  const { registry } = await readRegistrySafe({ baseBoundary, uiPacksDir });
  const rec = registry.packs?.[safePackId] || null;
  const targetVer = version ? assertSafePackSegment(version, 'version') : rec?.activeVersion;

  if (effectiveMode === 'disable') {
    if (!rec?.installed) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
        `扩展包 ${safePackId} 尚未安装，无法停用。`,
        404,
      );
    }
    registry.packs[safePackId] = {
      ...rec,
      installed: true,
      enabled: false,
      disabledAt: new Date().toISOString(),
    };
    await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
    const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });
    return {
      ok: true,
      mode: 'disable',
      packId: safePackId,
      version: targetVer || null,
      installed: true,
      enabled: false,
      pack: state.packs.find(p => p.packId === safePackId),
      packs: state.packs,
    };
  }

  if (effectiveMode === 'uninstall') {
    const packDir = await assertSafePathWithinBase(baseBoundary, join(uiPacksDir, safePackId));
    if (targetVer) {
      const verDir = await assertSafePathWithinBase(baseBoundary, join(packDir, targetVer));
      await rm(verDir, { recursive: true, force: true });
    }
    if (existsSync(packDir)) {
      const remaining = await readdir(packDir).catch(() => []);
      if (remaining.length === 0) {
        await rm(packDir, { recursive: true, force: true });
      }
    }
    registry.packs[safePackId] = {
      ...(rec || {}),
      packId: safePackId,
      installed: false,
      enabled: false,
      uninstalledAt: new Date().toISOString(),
    };
    await writeRegistryAtomic({ baseBoundary, uiPacksDir, registry });
    const state = await listUiPacks({ homeDir, uiPacksBaseDir, runtimeBaseDir });
    return {
      ok: true,
      mode: 'uninstall',
      packId: safePackId,
      version: targetVer || null,
      installed: false,
      enabled: false,
      pack: state.packs.find(p => p.packId === safePackId),
      packs: state.packs,
    };
  }

  throw makePackError(
    UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
    `不支持的扩展包移除模式：${String(mode)}（仅支持 disable 或 uninstall）。`,
    400,
  );
}
