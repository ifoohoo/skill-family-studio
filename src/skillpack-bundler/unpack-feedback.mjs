// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-019
// @feature STU017
// @feature STU022
// @scenario S-022
// @scenario S-027

/**
 * 安全 ZIP 解析（防 Zip-Slip、软链、碰撞、摘要验签）、导入释放及锁定消费者错单反馈导出。
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { resolveContained } from 'skill-family-harness-node';
import {
  createDefaultSliceState,
  ensureStudioRuntimeDirs,
  normalizeSliceId,
  publishReleaseSnapshot,
  readCurrentReleasePointer,
  readReleaseManifest,
  readUiState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeUiState,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  RUNTIME_LLM_INSTALL_GUIDE,
  SKILLPACK_ERROR_CODES,
  assertNoSecretLiterals,
  computePackDigestSha256,
  isAllowlistedPath,
  isBlacklistedPath,
  makePackError,
  mergePackExtraSecrets,
  validateRuntimeLlmDeclaration,
} from './policy.mjs';

function findZipEocd(buf) {
  const minOffset = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= buf.length) return i;
    }
  }
  return -1;
}

/**
 * 校验归档条目路径防 Zip-Slip、盘符、空字节、绝对路径与越界。
 */
export async function resolveContainedPackPath(stagingDir, rawEntryPath) {
  const entry = String(rawEntryPath ?? '');
  if (!entry || entry.includes('\0')) {
    throw makePackError(SKILLPACK_ERROR_CODES.PACK_CONTAINMENT_VIOLATION, 'ZIP 条目包含空字节或空路径。', 400);
  }
  if (/^[A-Za-z]:/.test(entry) || entry.startsWith('/') || entry.startsWith('\\')) {
    throw makePackError(
      SKILLPACK_ERROR_CODES.PACK_CONTAINMENT_VIOLATION,
      `ZIP 条目含绝对路径或盘符前缀，已拦截 Zip-Slip：${entry}`,
      400,
    );
  }
  const slashNorm = entry.replace(/\\/g, '/').normalize('NFC');
  const segs = slashNorm.split('/');
  if (segs.some(s => s === '..' || s === '.' || s === '')) {
    throw makePackError(
      SKILLPACK_ERROR_CODES.PACK_CONTAINMENT_VIOLATION,
      `ZIP 条目含非法相对目录段，已拦截 Zip-Slip：${entry}`,
      400,
    );
  }
  const resolvedBase = resolve(String(stagingDir || '.'));
  const resolvedCandidate = resolve(resolvedBase, slashNorm);
  const baseWithSlash = resolvedBase.endsWith('/') || resolvedBase.endsWith('\\') ? resolvedBase : `${resolvedBase}/`;
  if (resolvedCandidate !== resolvedBase && !resolvedCandidate.startsWith(baseWithSlash)) {
    throw makePackError(
      SKILLPACK_ERROR_CODES.PACK_CONTAINMENT_VIOLATION,
      `ZIP 条目路径越界，已拦截：${entry}`,
      400,
    );
  }
  const resolvedTarget = existsSync(resolvedBase)
    ? await resolveContained(resolvedBase, slashNorm)
    : resolvedCandidate;
  return { normPath: slashNorm, resolvedTarget };
}

/**
 * 在内存中零写入解析并完整校验 .skillpack ZIP 字节流（防 Zip-Slip、软链、碰撞、篡改与秘密泄漏）。
 */
export async function inspectSkillpackBuffer(zipBuffer, { stagingDir = resolve(homedir(), '.skill-family-studio', '_pack-verify') } = {}) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  if (buf.length < 22) {
    throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, '无效的 .skillpack ZIP 文件：长度过小。', 400);
  }
  const eocdOff = findZipEocd(buf);
  if (eocdOff < 0) {
    throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, '未找到 ZIP 中央目录结束标记（EOCD）。', 400);
  }

  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  const totalEntries = buf.readUInt16LE(eocdOff + 10);
  if (cdOffset + cdSize > eocdOff) {
    throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, 'ZIP 中央目录边界损坏。', 400);
  }

  const seenLower = new Set();
  const extracted = new Map();
  let pos = cdOffset;

  for (let idx = 0; idx < totalEntries && pos + 46 <= cdOffset + cdSize; idx += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, 'ZIP 中央目录条目头签名损坏。', 400);
    }
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttrs = buf.readUInt32LE(pos + 38);
    const localOff = buf.readUInt32LE(pos + 42);
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    // 校验外部属性是否标记为 POSIX 符号链接 (0o120000)
    const unixMode = (extAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        `归档包含符号链接条目，已拒绝导入：${rawName}`,
        400,
      );
    }

    // 忽略纯目录条目末尾斜杠检查前先禁绝穿越/盘符
    if (rawName.endsWith('/')) {
      const dirClean = rawName.slice(0, -1);
      if (dirClean) await resolveContainedPackPath(stagingDir, dirClean);
      continue;
    }

    const { normPath } = await resolveContainedPackPath(stagingDir, rawName);
    const low = normPath.toLowerCase();
    if (seenLower.has(low)) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_CONTAINMENT_VIOLATION,
        `归档包含重复碰撞路径：${normPath}`,
        400,
      );
    }
    seenLower.add(low);

    if (isBlacklistedPath(normPath)) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH,
        `归档夹带受禁私有/凭据路径，已拦截导入：${normPath}`,
        400,
      );
    }
    if (!isAllowlistedPath(normPath)) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH,
        `归档包含非白名单路径：${normPath}`,
        400,
      );
    }

    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, `本地文件头损坏：${normPath}`, 400);
    }
    const lhNameLen = buf.readUInt16LE(localOff + 26);
    const lhExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > buf.length) {
      throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, `条目数据越界：${normPath}`, 400);
    }
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const rawData = method === 0
      ? Buffer.from(compData)
      : (method === 8 ? inflateRawSync(compData) : null);
    if (!rawData) {
      throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, `不支持的压缩方式 (${method})：${normPath}`, 400);
    }
    if (rawData.length !== uncompSize || (crc32(rawData) >>> 0) !== expectedCrc) {
      throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, `CRC32 或长度校验失败：${normPath}`, 400);
    }
    assertNoSecretLiterals(normPath, rawData);
    extracted.set(normPath, rawData);
  }

  const manifestBuf = extracted.get('skillpack.manifest.json');
  if (!manifestBuf) {
    throw makePackError(SKILLPACK_ERROR_CODES.PACK_INVALID_ARCHIVE, '归档缺少顶层 skillpack.manifest.json。', 400);
  }
  const manifest = JSON.parse(manifestBuf.toString('utf8'));
  validateRuntimeLlmDeclaration(manifest.runtimeLlm);
  const expectedDigest = computePackDigestSha256(manifest);
  if (manifest.packDigestSha256 !== expectedDigest) {
    throw makePackError(
      SKILLPACK_ERROR_CODES.PACK_DIGEST_MISMATCH,
      `整包摘要 packDigestSha256 验签失败（expected ${expectedDigest}，got ${manifest.packDigestSha256}）。`,
      400,
    );
  }

  const manifestPaths = new Set();
  for (const entrySpec of manifest.files || []) {
    const fileBuf = extracted.get(entrySpec.path);
    if (!fileBuf) {
      throw makePackError(SKILLPACK_ERROR_CODES.PACK_DIGEST_MISMATCH, `缺失清单声明文件：${entrySpec.path}`, 400);
    }
    const actualSha = createHash('sha256').update(fileBuf).digest('hex');
    if (actualSha !== entrySpec.sha256 || fileBuf.length !== entrySpec.bytes) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_DIGEST_MISMATCH,
        `文件 ${entrySpec.path} 摘要或字节数与清单不符。`,
        400,
      );
    }
    manifestPaths.add(entrySpec.path);
  }

  for (const entryPath of extracted.keys()) {
    if (entryPath !== 'skillpack.manifest.json' && !manifestPaths.has(entryPath)) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH,
        `归档存在未登记在 manifest.files 的额外文件：${entryPath}`,
        400,
      );
    }
  }

  return {
    ok: true,
    manifest,
    packDigestSha256: manifest.packDigestSha256,
    files: extracted,
  };
}

/**
 * 校验并安全导入 .skillpack 至仓外 releases/<newReleaseId>/，保留 appdata/ 并落盘锁定消费态。
 */
export async function unpackAndInstallSkillpack({
  zipBuffer = null,
  packPath = null,
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  newReleaseId = null,
  sliceId = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const rawBuf = zipBuffer
    ? (Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer))
    : await readFile(resolve(String(packPath || '')));

  // 1. 零写入全量核验（任何软链/Zip-Slip/黑名单/摘要失配直接拒收，绝不污染 releases/ 或工作区）
  const stagingVerifyDir = join(layout.stagingDir, `pack-verify-${randomUUID().slice(0, 6)}`);
  const verified = await inspectSkillpackBuffer(rawBuf, { stagingDir: stagingVerifyDir });
  const manifest = verified.manifest;
  const targetSliceId = normalizeSliceId(sliceId || manifest.packId || 'primary-slice');

  // 2. 检测本地是否已存在同 packId 旧版以生成升级摘要（保留 appdata/）
  const prevPointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const prevReleaseId = prevPointer?.slices?.[targetSliceId]?.verifiedReleaseId || null;
  let prevManifest = null;
  if (prevReleaseId) {
    prevManifest = await readReleaseManifest({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      releaseId: prevReleaseId,
    }).catch(() => null);
  }

  const releaseId = newReleaseId || `rel-${targetSliceId}-${manifest.version}-${manifest.packDigestSha256.slice(7, 13)}`;
  const filesMap = {};
  for (const [relPath, fileBuf] of verified.files.entries()) {
    filesMap[relPath] = fileBuf;
  }

  const prevContractVer = Number(prevManifest?.contractVersion) || 0;
  const published = await publishReleaseSnapshot({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    releaseId,
    sliceId: targetSliceId,
    files: filesMap,
    contractVersion: prevContractVer + 1,
    metadata: {
      packId: manifest.packId,
      packVersion: manifest.version,
      packType: manifest.packType,
      runtimeLlm: manifest.runtimeLlm || 'none',
      lockedRules: Boolean(manifest.lockedRules),
      packDigestSha256: manifest.packDigestSha256,
      ...(manifest.intranetModelPreset ? { intranetModelPreset: manifest.intranetModelPreset } : {}),
    },
  });

  // 3. 若锁定规则，写入 consumerLockMode = 'locked_consumer' 至仓外 ui-state.json（并保持已有 appdata/ 原封不动）
  const { state: currentUi } = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextWizardBySlice = { ...(currentUi.wizardBySlice || {}) };
  if (!nextWizardBySlice[targetSliceId]) {
    nextWizardBySlice[targetSliceId] = createDefaultSliceState(targetSliceId, {
      displayName: manifest.packId || targetSliceId,
      verifiedReleaseId: published.releaseId,
    });
  } else {
    nextWizardBySlice[targetSliceId] = {
      ...nextWizardBySlice[targetSliceId],
      verifiedReleaseId: published.releaseId,
    };
  }
  const preservedLockMode = currentUi.consumerLockMode === 'locked_consumer'
    ? 'locked_consumer'
    : (manifest.lockedRules ? 'locked_consumer' : 'editable');
  const nextUiState = {
    ...currentUi,
    consumerLockMode: preservedLockMode,
    triView: preservedLockMode === 'locked_consumer' ? 'run' : currentUi.triView,
    activeWizardSliceId: currentUi.activeWizardSliceId || targetSliceId,
    wizardBySlice: nextWizardBySlice,
  };
  await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextUiState);

  return {
    ok: true,
    packId: manifest.packId,
    version: manifest.version,
    runtimeLlm: manifest.runtimeLlm || 'none',
    ...(manifest.runtimeLlm === 'required'
      ? { cliInstallGuidance: manifest.cliInstallGuidance || RUNTIME_LLM_INSTALL_GUIDE }
      : {}),
    sliceId: targetSliceId,
    releaseId: published.releaseId,
    releaseDir: published.releaseDir,
    lockedRules: Boolean(manifest.lockedRules),
    consumerLockMode: nextUiState.consumerLockMode,
    intranetModelPreset: manifest.intranetModelPreset || null,
    upgradeDiff: {
      isUpgrade: Boolean(prevReleaseId),
      previousReleaseId: prevReleaseId,
      previousVersion: prevManifest?.metadata?.packVersion || null,
      newVersion: manifest.version,
      preservedAppdata: true,
    },
  };
}

/**
 * 锁定态下同事导出脱敏错单反馈包 (.feedback.json)，强制要求涂黑且全字段擦除 PII/凭据/extraSecrets。
 */
export async function exportLockedConsumerFeedback({
  originalExcerpt = '',
  redactions = [],
  caseTitle = '锁定规则疑似错判反馈',
  bundleId = null,
  packId = null,
  outputPath = null,
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  if (!Array.isArray(redactions) || redactions.length < 1) {
    throw makePackError(
      'REDACTION_MASK_REQUIRED',
      '导出错单反馈前至少需要添加 1 处手动涂黑遮罩。',
      400,
    );
  }
  const mergedSecrets = await mergePackExtraSecrets({ extraSecrets, homeDir, runtimeBaseDir });
  const maskFbText = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets: mergedSecrets });

  let sanitized = String(originalExcerpt || '');
  for (const r of redactions) {
    if (r?.targetText) {
      sanitized = sanitized.split(r.targetText).join(maskFbText(r.replacement || '[已涂黑]'));
    }
  }
  sanitized = maskFbText(sanitized);

  const feedback = {
    schemaVersion: '1.0',
    kind: 'locked_consumer_feedback',
    packId: packId ? maskFbText(packId) : null,
    bundleId: bundleId ? maskFbText(bundleId) : null,
    caseTitle: maskFbText(caseTitle),
    redactedExcerpt: sanitized,
    redactionCount: redactions.length,
    exportedAt: new Date().toISOString(),
  };

  if (outputPath) {
    const abs = resolve(String(outputPath));
    await writeAtomicWithFsync(abs, `${JSON.stringify(feedback, null, 2)}\n`, {
      baseDir: dirname(abs),
    });
  }
  return { ok: true, feedback, outputPath: outputPath ? resolve(String(outputPath)) : null };
}
