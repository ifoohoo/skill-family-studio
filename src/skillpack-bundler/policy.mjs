// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-019
// @feature STU017
// @feature STU022
// @scenario S-022
// @scenario S-027

/**
 * .skillpack 闭世界白名单/黑名单策略、密钥检测、runtimeLlm 声明校验与包摘要计算。
 */

import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { loadBoundCredentialSecrets } from '../runtime-store.mjs';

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

export function makePackError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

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

export function normalizePackRelPath(rawPath) {
  return String(rawPath ?? '').replace(/\\/g, '/').normalize('NFC').replace(/^\/+/, '');
}

export function isBlacklistedPath(relPath) {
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

export function isAllowlistedPath(relPath) {
  const norm = normalizePackRelPath(relPath);
  if (isBlacklistedPath(norm)) return false;
  if (ALLOWED_EXACT_PATHS.has(norm)) return true;
  return ALLOWED_PATH_PATTERNS.some(re => re.test(norm));
}

export function isTextFilePath(relPath) {
  return TEXT_EXTENSIONS.has(extname(relPath).toLowerCase());
}

export function normalizeFileBytesForPack(relPath, rawBuf) {
  if (!isTextFilePath(relPath)) return rawBuf;
  const normalizedStr = rawBuf.toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalizedStr, 'utf8');
}

export function assertNoSecretLiterals(relPath, buf) {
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

export function sanitizeIntranetPreset(preset) {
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

export function computePackDigestSha256({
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

export async function mergePackExtraSecrets({ extraSecrets = [], homeDir = null, runtimeBaseDir = null } = {}) {
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  return [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];
}
