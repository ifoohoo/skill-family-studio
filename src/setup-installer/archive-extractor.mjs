// @requirement REQ-STUDIO-007
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU022
// @scenario S-015
// @scenario S-027
// 官方插件归档流式拉取、防 tar-slip/符号链接校验与原子解压挂载模块。

import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { parseUstarTarGz } from '../ui-packs-manager.mjs';
import { DEFAULT_STEP_TIMEOUT_MS, MAX_ARCHIVE_BYTES } from './whitelist-and-plan.mjs';

export async function defaultFetchArchiveBuffer(url, { signal, timeoutMs = DEFAULT_STEP_TIMEOUT_MS } = {}) {
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  const combinedSignal = (signal && timeoutSignal && typeof AbortSignal.any === 'function')
    ? AbortSignal.any([signal, timeoutSignal])
    : (signal || timeoutSignal);
  const res = await fetch(url, { signal: combinedSignal, redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`下载官方插件归档失败（HTTP ${res.status}）`);
  }
  if (!res.body) {
    throw new Error('下载官方插件归档失败：响应体为空。');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_ARCHIVE_BYTES) {
      throw new Error('官方插件归档超出大小上限（25 MiB），已中止提取。');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function assertNoSymlinkAncestors(baseDir, relSegments) {
  let cur = resolve(baseDir);
  for (const seg of relSegments) {
    cur = join(cur, seg);
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`拒绝写入符号链接目标目录：${seg}`);
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      throw err;
    }
  }
}

/**
 * 使用既有 parseUstarTarGz 安全提取完整官方插件归档至 <hostHome>/plugins/managed/<pluginId>
 * 并为技能目录建立安全挂载（保留完整插件目录，不断裂 SKILL.md -> ../scripts/ 相对引用）。
 */
export async function extractFullPluginArchiveSafely({
  tgzBuffer,
  pluginSpec,
  hostHomeDir,
}) {
  const parsed = parseUstarTarGz(tgzBuffer);
  const managedBase = join(hostHomeDir, 'plugins', 'managed');
  const skillsBase = join(hostHomeDir, 'skills');
  await assertNoSymlinkAncestors(hostHomeDir, ['plugins', 'managed']);
  await assertNoSymlinkAncestors(hostHomeDir, ['skills']);
  await mkdir(managedBase, { recursive: true });
  await mkdir(skillsBase, { recursive: true });
  await assertSafePathWithinBase(hostHomeDir, managedBase);
  await assertSafePathWithinBase(hostHomeDir, skillsBase);

  const stageDir = await mkdtemp(join(managedBase, `.stage-${pluginSpec.pluginId}-`));
  const finalDir = join(managedBase, pluginSpec.pluginId);
  await assertSafePathWithinBase(managedBase, finalDir);
  let backupDir = null;

  try {
    // 识别顶层归档目录前缀（如 repo-main/）及可选 archiveSubdir
    const allFileKeys = [...parsed.files.keys()];
    if (allFileKeys.length === 0) {
      throw new Error('归档内无有效文件。');
    }
    const firstSegs = new Set(allFileKeys.map(k => k.split('/')[0]));
    const stripRoot = firstSegs.size === 1 ? `${[...firstSegs][0]}/` : '';
    const subPrefix = pluginSpec.archiveSubdir && pluginSpec.archiveSubdir !== '.'
      ? `${pluginSpec.archiveSubdir.replace(/^\/+|\/+$/g, '')}/`
      : '';

    let extractedCount = 0;
    for (const [rawRel, contentBuf] of parsed.files.entries()) {
      let rel = stripRoot && rawRel.startsWith(stripRoot) ? rawRel.slice(stripRoot.length) : rawRel;
      if (subPrefix) {
        if (!rel.startsWith(subPrefix)) continue;
        rel = rel.slice(subPrefix.length);
      }
      if (!rel || rel.endsWith('/')) continue;
      const destFile = resolve(stageDir, rel);
      await assertSafePathWithinBase(stageDir, destFile);
      await mkdir(dirname(destFile), { recursive: true });
      await writeFile(destFile, contentBuf);
      extractedCount += 1;
    }

    if (extractedCount === 0) {
      throw new Error(`归档中未找到插件子目录 ${pluginSpec.archiveSubdir}。`);
    }

    // 原子备份替换：先移走旧目录至临时备份，再移入新目录，失败时无损回滚
    try {
      await lstat(finalDir);
      backupDir = `${finalDir}.bak-${Date.now()}`;
      await rename(finalDir, backupDir);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    try {
      await rename(stageDir, finalDir);
    } catch (swapErr) {
      if (backupDir) {
        await rename(backupDir, finalDir).catch(() => {});
        backupDir = null;
      }
      throw swapErr;
    }

    // 挂载完整插件包内所有包含 SKILL.md 的技能子目录（保留 ../scripts/ 相对引用；win32 使用 junction 免管理员权限）
    const mountedSkills = [];
    const mountedSet = new Set();
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    for (const rootFolder of ['skills', 'skills-src']) {
      const containerDir = join(finalDir, rootFolder);
      let entries = [];
      try {
        entries = await readdir(containerDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || mountedSet.has(ent.name)) continue;
        const skillDir = join(containerDir, ent.name);
        try {
          const st = await lstat(join(skillDir, 'SKILL.md'));
          if (!st.isFile()) continue;
        } catch {
          continue;
        }
        const linkPath = join(skillsBase, ent.name);
        await assertSafePathWithinBase(skillsBase, linkPath);
        await rm(linkPath, { recursive: true, force: true });
        await symlink(skillDir, linkPath, symlinkType);
        mountedSet.add(ent.name);
        mountedSkills.push(ent.name);
      }
    }

    if (backupDir) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
      backupDir = null;
    }

    return { ok: true, extractedCount, mountedSkills };
  } catch (err) {
    if (backupDir) {
      await rm(finalDir, { recursive: true, force: true }).catch(() => {});
      await rename(backupDir, finalDir).catch(() => {});
    }
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
