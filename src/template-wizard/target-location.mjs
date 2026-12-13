// @feature STU008
// @scenario S-013
// 模板建项目标路径安全解析与目录状态检测模块。

import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  KEBAB_ID_RE,
  SENSITIVE_SEGMENTS,
  SENSITIVE_SYSTEM_PREFIXES,
  computeSafeAllowedParentRoots,
  httpErr,
  isWithinDir,
} from './shared.mjs';

export async function resolveWizardTargetLocation({
  workspaceRoot,
  parentDir = '..',
  projectId,
  allowedRoots = [],
}) {
  if (typeof projectId !== 'string' || !KEBAB_ID_RE.test(projectId.trim())) {
    throw httpErr(400, 'INVALID_PROJECT_ID', '项目标识（projectId）必须为小写短横线格式（例如 my-domain-skill）。');
  }
  const cleanId = projectId.trim();
  if (cleanId.endsWith('-workspace')) {
    const exampleWsDir = `${'my-domain-skill'}${'-workspace'}`;
    throw httpErr(
      400,
      'INVALID_PROJECT_ID',
      `项目标识（projectId）请填写不带 -workspace 后缀的产品短标识（例如 my-domain-skill），系统会自动生成 ${exampleWsDir} 工作区目录。`,
    );
  }
  const rawParent = typeof parentDir === 'string' && parentDir.trim() ? parentDir.trim() : '..';
  if (rawParent.includes('\0')) {
    throw httpErr(400, 'INVALID_PARENT_DIR', '父目录路径包含非法空字节。');
  }

  const { wsReal, allowedParentReals } = await computeSafeAllowedParentRoots(workspaceRoot, allowedRoots);
  const candidateParentAbs = path.isAbsolute(rawParent)
    ? path.resolve(rawParent)
    : path.resolve(wsReal, rawParent);

  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (candidateParentAbs === prefix || candidateParentAbs.startsWith(`${prefix}/`)) {
      throw httpErr(403, 'SENSITIVE_PATH_FORBIDDEN', '禁止在受保护系统目录下创建项目。');
    }
  }

  let parentStat;
  try {
    parentStat = await lstat(candidateParentAbs);
  } catch {
    throw httpErr(400, 'PARENT_NOT_FOUND', '指定的父目录尚不存在，请先选择已存在的本地工作区目录。');
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw httpErr(400, 'PARENT_NOT_PLAIN_DIRECTORY', '父目录必须是普通本地目录（拒绝软链接或非目录路径）。');
  }

  const parentReal = await realpath(candidateParentAbs);
  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (parentReal === prefix || parentReal.startsWith(`${prefix}/`)) {
      throw httpErr(403, 'SENSITIVE_PATH_FORBIDDEN', '禁止在受保护系统目录下创建项目。');
    }
  }
  const segments = parentReal.split(path.sep).filter(Boolean);
  if (segments.some(seg => SENSITIVE_SEGMENTS.has(seg))) {
    throw httpErr(403, 'SENSITIVE_SEGMENT_FORBIDDEN', '目标父目录包含敏感凭据或缓存路径段，已拒绝访问。');
  }
  if (!allowedParentReals.some(base => isWithinDir(parentReal, base))) {
    throw httpErr(
      403,
      'PARENT_OUTSIDE_ALLOWED_ROOTS',
      '目标父目录超出当前 Studio 工作区允许创建的目录边界（仅允许当前目录、直接上级工作区或显式授权目录）。',
    );
  }

  const workspaceDirName = `${cleanId}-workspace`;
  const targetAbs = path.join(parentReal, workspaceDirName);
  let targetState = 'not_created_yet';
  let existingEntryCount = 0;
  try {
    const tStat = await lstat(targetAbs);
    if (tStat.isSymbolicLink() || !tStat.isDirectory()) {
      targetState = 'not_plain_directory';
    } else {
      const entries = await readdir(targetAbs);
      existingEntryCount = entries.length;
      targetState = entries.length === 0 ? 'empty_directory' : 'non_empty_refused';
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw httpErr(400, 'TARGET_STAT_FAILED', `无法检查目标路径状态：${err?.code || 'UNKNOWN'}`);
    }
  }

  const relFromWs = path.relative(wsReal, targetAbs).split(path.sep).join('/');
  const portableDisplayPath = relFromWs && !relFromWs.startsWith('../..') && !path.isAbsolute(relFromWs)
    ? relFromWs
    : sanitizePublicText(targetAbs);

  return {
    wsReal,
    parentReal,
    workspaceDirName,
    targetAbs,
    portableDisplayPath,
    targetState,
    existingEntryCount,
    targetReady: targetState === 'not_created_yet' || targetState === 'empty_directory',
  };
}
