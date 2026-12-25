// @requirement REQ-STUDIO-039
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261224-2
// @spec SPEC-STUDIO-20261225
// 护栏模式解析与按仓 guard-state.json 状态读写（v0.19.0 默认模式切换为 enforce，显式 observe 兼容）。

import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const GUARD_STATE_SCHEMA_VERSION = 1;

export function parseGuardConfigMode(repoRoot) {
  try {
    const cfgPath = join(resolve(String(repoRoot)), 'artifact-graph.config.yaml');
    const text = readFileSync(cfgPath, 'utf8');
    const lines = text.split(/\r?\n/);
    let inGuardSection = false;
    for (const rawLine of lines) {
      const line = rawLine.replace(/#.*$/, '');
      if (!line.trim()) continue;
      const indent = line.match(/^\s*/)[0].length;
      if (indent === 0) {
        const topMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
        if (topMatch) {
          const key = topMatch[1].toLowerCase();
          const value = topMatch[2].trim().toLowerCase();
          inGuardSection = ['guard', 'studioguard', 'studio_guard', 'workflowguard', 'workflow_guard'].includes(key);
          if (['guardmode', 'guard_mode', 'workflowguardmode'].includes(key) && value) {
            if (value.includes('enforce')) return 'enforce';
            if (value.includes('observe')) return 'observe';
          }
          if (inGuardSection && value) {
            if (value.includes('enforce')) return 'enforce';
            if (value.includes('observe')) return 'observe';
          }
          continue;
        }
      }
      if (!inGuardSection) continue;
      const modeMatch = /^\s*mode\s*:\s*([A-Za-z0-9_-]+)\s*$/.exec(line);
      if (modeMatch) {
        const val = modeMatch[1].toLowerCase();
        if (val.includes('enforce')) return 'enforce';
        if (val.includes('observe')) return 'observe';
      }
    }
  } catch {
    // 无配置文件或不可读时使用已发布默认 enforce（公开包运行期不强依赖仓库签收文件）
  }
  return 'enforce';
}

export const DEFAULT_GUARD_MODE = 'enforce';

export async function readGuardState({ runtimeDir, repoId = null, repoRealpath = null } = {}) {
  const stateFile = join(resolve(String(runtimeDir)), 'guard-state.json');
  const st = await lstat(stateFile).catch(() => null);
  if (!st) {
    return {
      schemaVersion: GUARD_STATE_SCHEMA_VERSION,
      repoId,
      repoRealpath,
      enabled: true,
      mode: repoRealpath ? parseGuardConfigMode(repoRealpath) : 'enforce',
      updatedAt: null,
      updatedBy: null,
      defaulted: true,
    };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw Object.assign(new Error('护栏状态文件不可读或非普通文件。'), { code: 'GUARD_STATE_UNREADABLE' });
  }
  let raw;
  try {
    raw = await readFile(stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('护栏状态不是 JSON 对象');
    }
    return {
      schemaVersion: GUARD_STATE_SCHEMA_VERSION,
      repoId: parsed.repoId || repoId,
      repoRealpath: parsed.repoRealpath || repoRealpath,
      enabled: parsed.enabled !== false,
      mode: parsed.mode === 'observe'
        ? 'observe'
        : (parsed.mode === 'enforce' ? 'enforce' : (repoRealpath ? parseGuardConfigMode(repoRealpath) : 'enforce')),
      updatedAt: parsed.updatedAt || null,
      updatedBy: parsed.updatedBy || null,
      defaulted: false,
    };
  } catch (err) {
    throw Object.assign(new Error(`护栏状态不可读：${err?.message || '解析失败'}`), {
      code: 'GUARD_STATE_UNREADABLE',
    });
  }
}

export async function writeGuardStateFile(runtimeDir, state) {
  const target = join(resolve(String(runtimeDir)), 'guard-state.json');
  const tmp = join(resolve(String(runtimeDir)), `.guard-state.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  const raw = `${JSON.stringify(state, null, 2)}\n`;
  await writeFile(tmp, raw, { mode: 0o600 });
  try {
    await rename(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  return state;
}

