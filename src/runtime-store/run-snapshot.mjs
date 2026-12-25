// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 受控会话起止快照采集：HEAD、dirtyHash 与 .runs hash；所有只读 Git 强制 GIT_OPTIONAL_LOCKS=0。

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from './canonical-json.mjs';

const READONLY_GIT_ENV = Object.freeze({
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
});

function runGitReadOnly(repoReal, args, env = READONLY_GIT_ENV) {
  try {
    return execFileSync('git', args, {
      cwd: repoReal,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, GIT_OPTIONAL_LOCKS: '0' },
      maxBuffer: 8 * 1024 * 1024,
      timeout: 10000,
    });
  } catch {
    return null;
  }
}

/**
 * 严格按 Git porcelain v1 -z 规范解析：R/C 条目先读目标路径，再读一个 NUL 分隔的源路径字段，
 * 不把源路径误当作下一条记录。返回按 target 路径字典序稳定的记录数组。
 */
export function parsePorcelainV1Z(rawText) {
  const text = String(rawText ?? '');
  if (!text) return [];
  const fields = text.split('\0');
  const entries = [];
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (!field) continue;
    const status = field.slice(0, 2);
    const targetPath = field.slice(3);
    if (!targetPath) continue;
    let sourcePath = null;
    const hasRenameOrCopy = status.includes('R') || status.includes('C');
    if (hasRenameOrCopy) {
      sourcePath = fields[i + 1] ?? null;
      i += 1;
    }
    entries.push({ status, path: targetPath, ...(sourcePath !== null ? { sourcePath } : {}) });
  }
  return entries;
}

function digestRepoFile(repoReal, relPath) {
  try {
    const abs = join(repoReal, relPath);
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
      return { kind: 'symlink', digest: sha256Hex(Buffer.from(readFileSync(abs, 'utf8'), 'utf8')) };
    }
    if (!st.isFile()) return { kind: 'deleted', digest: '<deleted>' };
    return { kind: 'file', digest: sha256Hex(readFileSync(abs)) };
  } catch {
    return { kind: 'deleted', digest: '<deleted>' };
  }
}

export function computeDirtyHashEntries(repoReal, parsedEntries) {
  const normalized = [];
  for (const entry of parsedEntries) {
    const normalizedPath = entry.path.replace(/\\/g, '/');
    if (normalizedPath === '.skill-family-studio' || normalizedPath.startsWith('.skill-family-studio/')) continue;
    const targetInfo = digestRepoFile(repoReal, entry.path);
    normalized.push({
      path: normalizedPath,
      status: entry.status,
      ...(entry.sourcePath !== null && entry.sourcePath !== undefined
        ? { sourcePath: entry.sourcePath.replace(/\\/g, '/') }
        : {}),
      kind: targetInfo.kind,
      digest: targetInfo.digest,
    });
  }
  normalized.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.status < b.status ? -1 : 1));
  return normalized;
}

export function captureDirtyHash(repoReal, env = READONLY_GIT_ENV) {
  const out = runGitReadOnly(repoReal, ['status', '--porcelain=v1', '-z', '-uall'], env);
  if (out === null) {
    return { dirtyHash: null, entries: [], dirtyEntries: [], statusReadable: false };
  }
  const entries = parsePorcelainV1Z(out);
  const hashed = computeDirtyHashEntries(repoReal, entries);
  return {
    dirtyHash: `sha256:${sha256Hex(Buffer.from(canonicalJson(hashed), 'utf8'))}`,
    entries,
    dirtyEntries: hashed,
    statusReadable: true,
  };
}

export function captureRunsSnapshot(repoReal) {
  const runsRoot = join(repoReal, '.runs');
  const files = [];
  const walk = (dirAbs, relPrefix) => {
    let ents;
    try {
      ents = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of ents) {
      if (ent.name === '.skill-family-studio') continue;
      const abs = join(dirAbs, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(abs, rel);
      } else if (st.isFile()) {
        let contentDigest = null;
        try {
          contentDigest = sha256Hex(readFileSync(abs));
        } catch {
          contentDigest = null;
        }
        files.push({ path: rel, size: st.size, contentSha256: contentDigest });
      }
    }
  };
  walk(runsRoot, '');
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const runsHash = `sha256:${sha256Hex(Buffer.from(canonicalJson(files), 'utf8'))}`;
  return { runsHash, files };
}

export function captureRunsHash(repoReal) {
  return captureRunsSnapshot(repoReal).runsHash;
}

/**
 * 采集受控会话快照。任何单字段读取失败时对应字段为 null，不伪造通过。
 */
export function captureRepoSnapshot(repoReal, { env = READONLY_GIT_ENV, runId = null } = {}) {
  const headOut = runGitReadOnly(repoReal, ['rev-parse', 'HEAD'], env);
  const head = headOut && headOut.trim() ? headOut.trim() : null;
  const dirty = captureDirtyHash(repoReal, env);
  const runs = captureRunsSnapshot(repoReal);
  return {
    head,
    dirtyHash: dirty.dirtyHash,
    runsHash: runs.runsHash,
    capturedAt: new Date().toISOString(),
    ...(runId ? { runId: String(runId) } : {}),
    dirtyEntries: dirty.dirtyEntries,
    runsEntries: runs.files,
  };
}

export { READONLY_GIT_ENV };
