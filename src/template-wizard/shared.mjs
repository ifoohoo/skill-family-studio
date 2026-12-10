// @feature STU008
// @scenario S-013
// 模板建项向导基础常量、错误构造与安全路径/名称校验辅助模块。

import { realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export const KEBAB_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const CONTROL_OR_NEWLINE_RE = /[\u0000-\u001f\u007f]/;

export const SENSITIVE_SYSTEM_PREFIXES = [
  '/etc',
  '/private/etc',
  '/System',
  '/Library',
  '/var/root',
  '/private/var/root',
  '/root',
];

export const SENSITIVE_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'keychains',
  'node_modules',
]);

export function httpErr(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

export function normalizeSafeSingleLineName(projectName, fallbackId) {
  if (projectName !== undefined && projectName !== null && typeof projectName !== 'string') {
    throw httpErr(400, 'INVALID_PROJECT_NAME', '项目中文/展示名称（projectName）必须为单行字符串。');
  }
  const raw = typeof projectName === 'string' ? projectName : '';
  if (CONTROL_OR_NEWLINE_RE.test(raw)) {
    throw httpErr(400, 'INVALID_PROJECT_NAME', '项目展示名称（projectName）不得包含换行符或控制字符。');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 120) {
    throw httpErr(400, 'INVALID_PROJECT_NAME', '项目展示名称（projectName）长度不得超过 120 个字符。');
  }
  return trimmed || fallbackId;
}

export function isWithinDir(candidateReal, baseReal) {
  if (candidateReal === baseReal) return true;
  const rel = path.relative(baseReal, candidateReal);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function computeSafeAllowedParentRoots(workspaceRoot, allowedRoots = []) {
  const wsReal = await realpath(path.resolve(workspaceRoot));
  const homeReal = await realpath(homedir()).catch(() => homedir());
  const tmpReal = await realpath(tmpdir()).catch(() => tmpdir());
  const out = [wsReal];

  const immediateParent = path.dirname(wsReal);
  if (
    immediateParent &&
    immediateParent !== '/' &&
    immediateParent !== homeReal &&
    immediateParent !== tmpReal &&
    immediateParent !== path.dirname(tmpReal) &&
    !SENSITIVE_SYSTEM_PREFIXES.some(p => immediateParent === p || immediateParent.startsWith(`${p}/`))
  ) {
    out.push(immediateParent);
  }

  for (const extra of allowedRoots || []) {
    if (typeof extra !== 'string' || !extra.trim()) continue;
    try {
      const r = await realpath(path.resolve(extra));
      if (!out.includes(r)) out.push(r);
    } catch {
      // ignore non-existent extra root
    }
  }
  return { wsReal, allowedParentReals: out };
}
