// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-019
// @feature STU017
// @feature STU022
// @scenario S-022
// @scenario S-027

/**
 * 多宿主同步诚实分级（supported / manual / unsupported）、受管脱敏副本降级与冲突中止。
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rm, symlink, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { assertSafePathWithinBase, normalizeSliceId, writeAtomicWithFsync } from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  SKILLPACK_ERROR_CODES,
  isBlacklistedPath,
  isTextFilePath,
  makePackError,
  mergePackExtraSecrets,
} from './policy.mjs';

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
