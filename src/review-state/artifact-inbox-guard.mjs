// @requirement REQ-STUDIO-045
// @spec SPEC-STUDIO-20261227-2
// 审阅入口 `.artifact-inbox/` 路径 fail-closed 守卫：相对/绝对、.. 穿越、符号链接、URL 编码与混合分隔符变体。

import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

function makeInboxGuardErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function decodeGuardPathVariants(raw) {
  const variants = [];
  let cur = String(raw ?? '');
  variants.push(cur);
  for (let i = 0; i < 4; i += 1) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      variants.push(next);
      cur = next;
    } catch {
      break;
    }
  }
  return variants;
}

function normalizeGuardLexicalPath(raw) {
  const posix = String(raw ?? '').replace(/\\/g, '/');
  let cleaned = posix;
  while (cleaned.startsWith('./')) cleaned = cleaned.slice(2);
  const driveMatch = /^([A-Za-z]:)(\/.*)?$/.exec(cleaned);
  const isAbs = cleaned.startsWith('/') || cleaned.startsWith('//') || Boolean(driveMatch);
  const stripped = driveMatch ? (driveMatch[2] || '/') : cleaned;
  const stack = [];
  for (const seg of stripped.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!isAbs) stack.push('..');
      continue;
    }
    stack.push(seg);
  }
  const prefix = driveMatch ? driveMatch[1].toLowerCase() + ':' : '';
  const collapsed = `${prefix}${isAbs ? '/' : ''}${stack.join('/')}`;
  return { isAbs, collapsed, segments: stack };
}

function isPathInsideBase(baseReal, candidateAbs) {
  const rel = relative(baseReal, candidateAbs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function lexicalPathTargetsRepoInbox(raw, repoReal) {
  const repoInboxAbs = resolve(repoReal, '.artifact-inbox');
  for (const variant of decodeGuardPathVariants(raw)) {
    const norm = normalizeGuardLexicalPath(variant);
    if (!norm.collapsed) continue;
    const segments = norm.segments;
    if (!segments.some(seg => String(seg).toLowerCase() === '.artifact-inbox')) continue;
    let candidateAbs;
    if (norm.isAbs) {
      const drive = /^[A-Za-z]:/.test(norm.collapsed) ? norm.collapsed.slice(2) : norm.collapsed;
      candidateAbs = resolve(drive);
    } else {
      candidateAbs = resolve(repoReal, norm.collapsed);
    }
    if (isPathInsideBase(repoInboxAbs, candidateAbs)) return true;
    if (segments.some(seg => String(seg).toLowerCase() === '.artifact-inbox')) {
      // 命中收件箱目录段一律按 fail-closed 处理，避免跨平台盘符/相对路径绕过。
      return true;
    }
  }
  return false;
}

async function resolveRealOrExistingAncestor(absPath) {
  let cur = resolve(absPath);
  const tail = [];
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      await lstat(cur);
      const real = await realpath(cur).catch(() => cur);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return absPath;
      tail.push(basename(cur));
      cur = parent;
    }
  }
  return absPath;
}

export async function isArtifactInboxTargetPath(repoReal, rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  const rawRepo = resolve(String(repoReal || '.'));
  const repoRealResolved = await realpath(rawRepo).catch(() => rawRepo);
  if (lexicalPathTargetsRepoInbox(rawPath, rawRepo) || lexicalPathTargetsRepoInbox(rawPath, repoRealResolved)) {
    return true;
  }
  const firstDecoded = decodeGuardPathVariants(rawPath)[decodeGuardPathVariants(rawPath).length - 1].replace(/\\/g, '/');
  const candidateAbs = isAbsolute(firstDecoded) || /^[A-Za-z]:\//.test(firstDecoded)
    ? resolve(firstDecoded.replace(/^[A-Za-z]:/, ''))
    : resolve(rawRepo, firstDecoded);
  const candidateReal = await resolveRealOrExistingAncestor(candidateAbs);
  const inboxLex = join(rawRepo, '.artifact-inbox');
  const inboxReal = await realpath(inboxLex).catch(() => join(repoRealResolved, '.artifact-inbox'));
  return isPathInsideBase(inboxLex, candidateAbs)
    || isPathInsideBase(inboxReal, candidateReal)
    || isPathInsideBase(inboxLex, candidateReal);
}

export async function assertNoArtifactInboxTargets(repoReal, targets = []) {
  const paths = [];
  const collect = value => {
    if (typeof value === 'string') {
      paths.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const key of ['relPath', 'path', 'filePath', 'file']) {
        if (typeof value[key] === 'string') paths.push(value[key]);
      }
    }
  };
  collect(targets);
  for (const p of paths) {
    if (await isArtifactInboxTargetPath(repoReal, p)) {
      throw makeInboxGuardErr(403, 'ARTIFACT_INBOX_PATH_FORBIDDEN', '审阅入口禁止访问或归档项目收件箱（.artifact-inbox/）路径，已 fail-closed 拒止。');
    }
  }
}
