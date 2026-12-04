// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-019
// @feature STU017
// @feature STU022
// @scenario S-022
// @scenario S-027

import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { resolveContained } from 'skill-family-harness-node';
import {
  assertSafePathWithinBase,
  createDefaultSliceState,
  ensureStudioRuntimeDirs,
  loadBoundCredentialSecrets,
  normalizeSliceId,
  publishReleaseSnapshot,
  readCurrentReleasePointer,
  readReleaseManifest,
  readUiState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeUiState,
} from './runtime-store.mjs';
import { buildDeterministicZipBuffer, maskSensitiveLiterals } from './sheet-guard.mjs';

export const SKILLPACK_ERROR_CODES = Object.freeze({
  SYMLINK_FORBIDDEN_IN_PACK: 'SYMLINK_FORBIDDEN_IN_PACK',
  PACK_CONTAINMENT_VIOLATION: 'PACK_CONTAINMENT_VIOLATION',
  PACK_FORBIDDEN_PATH: 'PACK_FORBIDDEN_PATH',
  PACK_SECRET_DETECTED: 'PACK_SECRET_DETECTED',
  PACK_DIGEST_MISMATCH: 'PACK_DIGEST_MISMATCH',
  PACK_INVALID_ARCHIVE: 'PACK_INVALID_ARCHIVE',
  HOST_MOUNT_CONFLICT: 'HOST_MOUNT_CONFLICT',
  INVALID_RUNTIME_LLM: 'INVALID_RUNTIME_LLM',
});

export const VALID_RUNTIME_LLM_VALUES = Object.freeze(['none', 'required']);
export const SUPPORTED_RUNTIME_LLM_HOSTS = Object.freeze([
  'claude-code',
  'codex',
  'kimi-code',
  'deepseek-harness',
]);
export const RUNTIME_LLM_INSTALL_GUIDE = Object.freeze({
  summary: '本资产运行时依赖本地已安装并登录的受支持智能体 CLI（不托管外部 API Key），请安装以下 4 类 CLI 之一后运行。',
  hosts: Object.freeze([
    Object.freeze({ hostId: 'claude-code', cliBinary: 'claude', displayName: 'Claude Code', installHint: 'npm install -g @anthropic-ai/claude-code && claude login' }),
    Object.freeze({ hostId: 'codex', cliBinary: 'codex', displayName: 'Codex CLI', installHint: 'npm install -g @openai/codex && codex login' }),
    Object.freeze({ hostId: 'kimi-code', cliBinary: 'kimi', displayName: 'Kimi Code CLI', installHint: '安装 kimi CLI 并完成本机登录授权' }),
    Object.freeze({ hostId: 'deepseek-harness', cliBinary: 'dsh', displayName: 'DeepSeek Harness (DSH)', installHint: '安装 dsh CLI 并配置本地受管运行环境' }),
  ]),
});

export function validateRuntimeLlmDeclaration(rawRuntimeLlm) {
  if (rawRuntimeLlm === undefined || rawRuntimeLlm === null || rawRuntimeLlm === '') {
    throw makePackError(
      SKILLPACK_ERROR_CODES.INVALID_RUNTIME_LLM,
      '缺少必填的 runtimeLlm 声明；发布清单必须显式声明 "none" 或 "required"。',
      422,
    );
  }
  const normalized = typeof rawRuntimeLlm === 'string' ? rawRuntimeLlm.trim().toLowerCase() : '';
  if (!VALID_RUNTIME_LLM_VALUES.includes(normalized)) {
    throw makePackError(
      SKILLPACK_ERROR_CODES.INVALID_RUNTIME_LLM,
      `无效的 runtimeLlm 声明："${String(rawRuntimeLlm)}"；发布清单仅允许 "none" 或 "required"。`,
      422,
    );
  }
  return normalized;
}

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.mjs',
  '.js',
  '.ts',
  '.css',
  '.html',
  '.svg',
  '.txt',
  '.bpmn',
  '.xml',
  '.sh',
  '.csv',
]);

const ALLOWED_EXACT_PATHS = new Set([
  'skillpack.manifest.json',
  'plugin.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.kimi-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
  '.codebuddy-plugin/plugin.json',
  'webapp/schema.json',
  'presets/intranet-model.json',
]);

const ALLOWED_PATH_PATTERNS = [
  /^skills\/[a-z0-9][a-z0-9_-]{0,62}\/SKILL\.md$/,
  /^skills\/[a-z0-9][a-z0-9_-]{0,62}\/(?:references|scripts|templates)\/.+$/,
  /^webapp\/(?:dist|src)\/.+$/,
  /^artifacts\/(?:requirements|stories|scenarios)\/.+$/,
  /^artifacts\/processes\/(?:bpmn|cards|activities|meetings)\/.+$/,
];

const BLACKLISTED_TOP_DIRS = new Set([
  'runtime',
  'appdata',
  'private-samples',
  'eval-vault',
  'build-env',
  '.skill-family-studio',
  '.git',
  'node_modules',
  '.runs',
  '.release-skill',
]);

const SECRET_LITERAL_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  /"(?:realApiKey|apiKey|secret|password|adminToken|submitterToken|ephemeralToken)"\s*:\s*"(?![\s*<])[^"\s]{8,}"/,
  /(?:DEEPSEEK|OPENAI|ANTHROPIC|KIMI|MOONSHOT)_API_KEY\s*[:=]\s*["']?(?!\$\{|<)[A-Za-z0-9_-]{12,}/,
];

function makePackError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function normalizePackRelPath(rawPath) {
  return String(rawPath ?? '').replace(/\\/g, '/').normalize('NFC').replace(/^\/+/, '');
}

function isBlacklistedPath(relPath) {
  const norm = normalizePackRelPath(relPath);
  const segs = norm.split('/').filter(Boolean);
  if (segs.length === 0) return true;
  if (segs.some(s => BLACKLISTED_TOP_DIRS.has(s))) return true;
  const leaf = segs[segs.length - 1];
  if (leaf === '.env' || leaf.startsWith('.env.')) return true;
  if (/\.(?:pem|key|p12|pfx)$/i.test(leaf)) return true;
  if (leaf === 'auth.json' || /id_rsa/i.test(leaf)) return true;
  return false;
}

function isAllowlistedPath(relPath) {
  const norm = normalizePackRelPath(relPath);
  if (isBlacklistedPath(norm)) return false;
  if (ALLOWED_EXACT_PATHS.has(norm)) return true;
  return ALLOWED_PATH_PATTERNS.some(re => re.test(norm));
}

function isTextFilePath(relPath) {
  return TEXT_EXTENSIONS.has(extname(relPath).toLowerCase());
}

function normalizeFileBytesForPack(relPath, rawBuf) {
  if (!isTextFilePath(relPath)) return rawBuf;
  const normalizedStr = rawBuf.toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalizedStr, 'utf8');
}

function assertNoSecretLiterals(relPath, buf) {
  if (!isTextFilePath(relPath)) return;
  const text = buf.toString('utf8');
  for (const re of SECRET_LITERAL_PATTERNS) {
    if (re.test(text)) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_SECRET_DETECTED,
        `文件 ${relPath} 包含疑似明文密钥或私钥字面量，已物理阻断打包。`,
        400,
      );
    }
  }
}

function sanitizeIntranetPreset(preset) {
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) {
    throw makePackError(SKILLPACK_ERROR_CODES.PACK_FORBIDDEN_PATH, '内网模型预置配置须为对象。', 400);
  }
  const forbiddenPresetKeys = new Set([
    'apiKey',
    'realApiKey',
    'token',
    'secret',
    'password',
    'authHeader',
    'authorization',
  ]);
  for (const k of Object.keys(preset)) {
    if (forbiddenPresetKeys.has(k) && preset[k]) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.PACK_SECRET_DETECTED,
        `内网随包配置禁止携带密钥字段：${k}`,
        400,
      );
    }
  }
  const text = JSON.stringify(preset, null, 2);
  assertNoSecretLiterals('presets/intranet-model.json', Buffer.from(text, 'utf8'));
  return {
    endpointTier: preset.endpointTier || 'intranet_private',
    endpointUrl: String(preset.endpointUrl || preset.baseUrl || ''),
    modelId: String(preset.modelId || preset.model || ''),
    authMethod: preset.authMethod || 'user_token_on_first_run',
  };
}

function computePackDigestSha256({
  schemaVersion = '1.0',
  packId,
  version,
  packType,
  runtimeLlm,
  lockedRules,
  authorDisplayName,
  intranetModelPreset = null,
  files = [],
}) {
  const canonicalPayload = {
    schemaVersion,
    packId,
    version,
    packType,
    runtimeLlm: String(runtimeLlm ?? ''),
    lockedRules: Boolean(lockedRules),
    authorDisplayName: String(authorDisplayName || ''),
    credentialFreeVerified: true,
    intranetModelPreset: intranetModelPreset || null,
    files: files.map(f => ({
      path: f.path,
      sha256: f.sha256,
      bytes: f.bytes,
      executable: Boolean(f.executable),
    })),
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(canonicalPayload), 'utf8').digest('hex')}`;
}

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

async function mergePackExtraSecrets({ extraSecrets = [], homeDir = null, runtimeBaseDir = null } = {}) {
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  return [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];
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

// ─── 安全 ZIP 解析与 Zip-Slip / 软链 / 摘要验签 ───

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

// ─── 多宿主同步诚实分级（supported / manual / unsupported） ───

async function directoryContainsAnyExtraSecret(srcDir, extraSecrets = []) {
  if (!Array.isArray(extraSecrets) || extraSecrets.length === 0) return false;
  const checkSecrets = extraSecrets.filter(s => typeof s === 'string' && s.trim().length >= 4);
  if (checkSecrets.length === 0) return false;

  const walk = async absDir => {
    const ents = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      if (isBlacklistedPath(ent.name) || ent.isSymbolicLink()) continue;
      const full = join(absDir, ent.name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (await walk(full)) return true;
      } else if (st.isFile() && isTextFilePath(ent.name)) {
        const text = await readFile(full, 'utf8').catch(() => '');
        if (maskSensitiveLiterals(text, { extraSecrets: checkSecrets }) !== text) {
          return true;
        }
      }
    }
    return false;
  };
  return walk(srcDir);
}

async function copyDirControlled(srcDir, destDir, rootBoundary, extraSecrets = []) {
  await mkdir(destDir, { recursive: true });
  const ents = await readdir(srcDir, { withFileTypes: true });
  const copied = [];
  for (const ent of ents) {
    if (isBlacklistedPath(ent.name)) continue;
    const srcPath = join(srcDir, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw makePackError(
        SKILLPACK_ERROR_CODES.SYMLINK_FORBIDDEN_IN_PACK,
        `同步副本发现符号链接，已拒绝：${srcPath}`,
        400,
      );
    }
    const destPath = await assertSafePathWithinBase(rootBoundary, join(destDir, ent.name));
    if (st.isDirectory()) {
      copied.push(...await copyDirControlled(srcPath, destPath, rootBoundary, extraSecrets));
    } else if (st.isFile()) {
      let bytes;
      if (isTextFilePath(ent.name)) {
        const rawText = await readFile(srcPath, 'utf8');
        const cleanedText = maskSensitiveLiterals(rawText, { extraSecrets });
        bytes = Buffer.from(cleanedText, 'utf8');
        await writeAtomicWithFsync(destPath, bytes, { baseDir: rootBoundary });
      } else {
        await copyFile(srcPath, destPath);
        bytes = await readFile(destPath);
      }
      copied.push({
        path: destPath,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
  }
  return copied;
}

async function mountOrFallbackCopy({
  targetPath,
  sourceRealPath,
  rootBoundary,
  simulateWindowsNoSymlink = false,
  extraSecrets = [],
  forceManagedCopy = false,
}) {
  await mkdir(dirname(targetPath), { recursive: true });
  let existingSt = null;
  try {
    existingSt = await lstat(targetPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  if (existingSt) {
    if (existingSt.isSymbolicLink()) {
      await unlink(targetPath);
    } else if (existingSt.isDirectory() && existsSync(join(targetPath, '.studio-sync-manifest.json'))) {
      await rm(targetPath, { recursive: true, force: true });
    } else {
      throw makePackError(
        SKILLPACK_ERROR_CODES.HOST_MOUNT_CONFLICT,
        `目标宿主目录已存在非受管目录，已安全中止以避免覆盖：${targetPath}`,
        409,
      );
    }
  }

  const shouldTrySymlink = process.platform !== 'win32' && !simulateWindowsNoSymlink && !forceManagedCopy;
  if (shouldTrySymlink) {
    try {
      await symlink(sourceRealPath, targetPath, 'dir');
      return { mode: 'symlink', targetPath };
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
    }
  }

  // Windows 无特权或检测到待清洗凭据字面量时安全降级为闭世界受管脱敏副本同步 + 来源指纹清单
  const copiedFiles = await copyDirControlled(sourceRealPath, targetPath, rootBoundary, extraSecrets);
  const manifestPath = join(targetPath, '.studio-sync-manifest.json');
  await writeAtomicWithFsync(
    manifestPath,
    `${JSON.stringify({
      schemaVersion: 1,
      mode: 'managed_copy',
      sourceRealPath: maskSensitiveLiterals(String(sourceRealPath), { extraSecrets }),
      syncedAt: new Date().toISOString(),
      files: copiedFiles,
    }, null, 2)}\n`,
    { baseDir: rootBoundary },
  );
  return { mode: 'managed_copy', targetPath };
}

/**
 * 诚实分级本地多宿主同步：
 * - antigravity / deepseek-harness: supported（POSIX 无密钥命中的干净目录保留软链挂载；Windows 或含待擦除密钥降级为受管脱敏副本）
 * - claude-code / codex / kimi / qoder / codebuddy / cursor: 视包类型返回 manual（附中文引导）或 unsupported
 * - 其他未知/不兼容宿主: unsupported（绝不伪报成功）
 */
export async function syncSkillToLocalHosts({
  repoReal,
  slug = null,
  packType = 'skill_assistant',
  homeDir = homedir(),
  runtimeBaseDir = null,
  hostTargetsRoot = null,
  targetHosts = ['antigravity', 'deepseek-harness', 'claude-code', 'codex', 'kimi'],
  simulateWindowsNoSymlink = false,
  extraSecrets = [],
} = {}) {
  const mergedSecrets = await mergePackExtraSecrets({ extraSecrets, homeDir, runtimeBaseDir });
  const maskSync = str => maskSensitiveLiterals(String(str ?? ''), { extraSecrets: mergedSecrets });

  const canonicalRepo = await realpath(resolve(String(repoReal || '.')));
  let resolvedSlug = slug;
  if (!resolvedSlug) {
    const pluginPath = join(canonicalRepo, 'plugin.json');
    if (existsSync(pluginPath)) {
      const pJson = JSON.parse(await readFile(pluginPath, 'utf8'));
      resolvedSlug = pJson?.name || basename(canonicalRepo);
    } else {
      resolvedSlug = basename(canonicalRepo);
    }
  }
  resolvedSlug = normalizeSliceId(resolvedSlug);

  const targetBase = resolve(String(hostTargetsRoot || homeDir));
  const skillSourceDir = join(canonicalRepo, 'skills', resolvedSlug);
  const hasSkillMd = existsSync(join(skillSourceDir, 'SKILL.md'));
  const hasPluginJson = existsSync(join(canonicalRepo, 'plugin.json'));

  const repoHasSecrets = await directoryContainsAnyExtraSecret(canonicalRepo, mergedSecrets);
  const skillHasSecrets = hasSkillMd
    ? await directoryContainsAnyExtraSecret(skillSourceDir, mergedSecrets)
    : false;

  const hostResults = [];

  for (const hostId of targetHosts) {
    if (hostId === 'antigravity') {
      if (!hasPluginJson || !hasSkillMd) {
        hostResults.push({
          hostId,
          status: packType === 'internal_webapp' ? 'unsupported' : 'manual',
          mode: null,
          reason: maskSync('当前包为纯小网页或缺少 plugin.json / SKILL.md，无法作为技能插件挂载。'),
        });
        continue;
      }
      const mountPath = join(targetBase, '.gemini', 'config', 'plugins', resolvedSlug);
      const res = await mountOrFallbackCopy({
        targetPath: mountPath,
        sourceRealPath: canonicalRepo,
        rootBoundary: targetBase,
        simulateWindowsNoSymlink,
        extraSecrets: mergedSecrets,
        forceManagedCopy: repoHasSecrets,
      });
      hostResults.push({
        hostId,
        status: 'supported',
        mode: res.mode,
        targetPath: res.targetPath,
      });
      continue;
    }

    if (hostId === 'deepseek-harness') {
      if (!hasSkillMd) {
        hostResults.push({
          hostId,
          status: 'unsupported',
          mode: null,
          reason: maskSync('缺少 skills/<slug>/SKILL.md，不支持同步到 DeepSeek Harness。'),
        });
        continue;
      }
      const mountPath = join(targetBase, '.dsh', 'skills', resolvedSlug);
      const res = await mountOrFallbackCopy({
        targetPath: mountPath,
        sourceRealPath: skillSourceDir,
        rootBoundary: targetBase,
        simulateWindowsNoSymlink,
        extraSecrets: mergedSecrets,
        forceManagedCopy: skillHasSecrets,
      });
      hostResults.push({
        hostId,
        status: 'supported',
        mode: res.mode,
        targetPath: res.targetPath,
      });
      continue;
    }

    if (['claude-code', 'codex', 'kimi', 'qoder', 'codebuddy', 'workbuddy', 'cursor'].includes(hostId)) {
      if (packType === 'internal_webapp' || !hasSkillMd) {
        hostResults.push({
          hostId,
          status: 'unsupported',
          mode: null,
          reason: maskSync(`宿主 ${hostId} 不支持直接加载纯小网页运行包（请通过浏览器打开或导为常驻包）。`),
        });
        continue;
      }
      hostResults.push({
        hostId,
        status: 'manual',
        mode: 'manual_import',
        targetPath: canonicalRepo,
        manualSteps: [
          `1. 在 ${hostId} 插件管理面板选择“从本地目录安装”`,
          `2. 指向路径：${maskSync(canonicalRepo)}`,
          '3. 重新加载工作区会话即可启用',
        ],
      });
      continue;
    }

    hostResults.push({
      hostId,
      status: 'unsupported',
      mode: null,
      reason: maskSync(`尚未支持宿主 ${hostId} 的自动或引导同步。`),
    });
  }

  return {
    ok: true,
    slug: resolvedSlug,
    packType,
    hosts: hostResults,
    mountedPaths: hostResults.filter(h => h.status === 'supported').map(h => h.targetPath),
  };
}
