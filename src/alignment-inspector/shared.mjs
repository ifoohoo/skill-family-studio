// @feature STU005
// 跨仓双向对齐检查器共享工具：路径受控读取、SHA-256 摘要、glob 转换与制品摘要解析。

import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { extractArtifactBrief, sanitizePublicText } from '../markdown-render.mjs';

export const UID_TYPE_LABELS = Object.freeze({
  story: '用户故事',
  lifecycle_story: '需求故事',
  lifecycle: '生命周期讲解',
  requirement: '需求总纲',
  feature: '详细设计',
  scenario: '验收场景',
  domain_model: '领域模型',
  design_doc: '架构设计',
  adr: '架构决策',
  implementation: '源码实现',
  test: '测试验证',
});

export const SKIP_SCAN_DIRS = new Set([
  '.git', 'node_modules', 'dist', '.artifact-graph', '.artifacts', '.runs',
  '.release-skill', '.cache', '.skill-family-studio', '.worktrees', '.tmp', 'target', 'site',
]);

export function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

export function inferCodeFromUid(uid, relPath) {
  const s = String(uid ?? '').trim();
  if (s.includes(':')) {
    const tail = s.split(':').slice(1).join(':').trim();
    if (tail && !tail.includes('/')) return tail;
  }
  const stem = relPath ? basename(String(relPath), extname(String(relPath))) : '';
  return stem || s || '';
}

export function inferTypeLabelFromUid(uid, fallback = '受管制品') {
  const prefix = String(uid ?? '').split(':')[0];
  return UID_TYPE_LABELS[prefix] || fallback;
}

export async function resolveEntityBriefContained(repoReal, relPath, { uid = '', fallbackTitle = '', defaultTypeLabel = '' } = {}, cache = new Map()) {
  const cleanRel = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const code = inferCodeFromUid(uid, cleanRel);
  const typeLabel = inferTypeLabelFromUid(uid, defaultTypeLabel || '受管制品');
  const cacheKey = `${repoReal || ''}::${cleanRel}::${uid || ''}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  let rawText = '';
  if (repoReal && cleanRel && !cleanRel.startsWith('/') && !cleanRel.split('/').includes('..')) {
    try {
      rawText = await readFileContained(repoReal, cleanRel, { encoding: 'utf8' });
    } catch {}
  }
  const brief = extractArtifactBrief({
    rawText,
    fallbackTitle: fallbackTitle || code || (cleanRel ? basename(cleanRel) : ''),
    code,
    typeLabel,
    path: cleanRel,
  });
  const res = {
    title: sanitizePublicText(brief.title || fallbackTitle || code || '未命名制品'),
    summary: brief.summary,
    code,
    typeLabel,
    path: cleanRel,
  };
  cache.set(cacheKey, res);
  return res;
}

export async function existsFile(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function readJsonContainedSafe(repoReal, relPath) {
  try {
    const abs = await resolveContained(repoReal, relPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = await readFileContained(repoReal, relPath, { encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function sha256FilePrefixed(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return null;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const bytes = await readFileContained(repoReal, clean);
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  } catch {
    return null;
  }
}

export function globToRegExp(pattern) {
  const clean = String(pattern ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        if (clean[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      out += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const end = clean.indexOf('}', i + 1);
      if (end > i) {
        const parts = clean.slice(i + 1, end).split(',').map(p => p.replace(/[.+^${}()|[\]\\]/g, '\\$&'));
        out += `(?:${parts.join('|')})`;
        i = end + 1;
      } else {
        out += '\\{';
        i += 1;
      }
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  out += '$';
  return new RegExp(out);
}

export async function listRepoFiles(repoReal) {
  const files = [];
  async function walk(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (SKIP_SCAN_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile()) files.push(relative(repoReal, full).split('\\').join('/'));
    }
  }
  await walk(repoReal);
  return files.sort();
}

export async function resolveRelativeRepo(baseRepoReal, relRepoPath, catalog) {
  const raw = String(relRepoPath ?? '').trim();
  if (!raw || raw.includes('\0')) return null;
  const candidate = resolve(baseRepoReal, raw);
  let targetReal;
  try {
    targetReal = await realpath(candidate);
  } catch {
    return null;
  }
  if (catalog?.byId) {
    for (const rec of catalog.byId.values()) {
      if (rec.realPath === targetReal) {
        return { repoId: rec.id, name: rec.name, realPath: rec.realPath, inCatalog: true };
      }
    }
  }
  if (await existsFile(join(targetReal, 'artifact-graph.config.yaml'))) {
    return { repoId: null, name: targetReal.split('/').pop(), realPath: targetReal, inCatalog: false };
  }
  return null;
}

export async function inspectContainedFile(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return { status: 'unsafe', relPath: clean };
  }
  let abs;
  try {
    abs = await resolveContained(repoReal, clean);
  } catch {
    return { status: 'unsafe', relPath: clean };
  }
  let st;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing', relPath: clean };
    return { status: 'unsafe', relPath: clean };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { status: 'unsafe', relPath: clean };
  }
  try {
    const bytes = await readFileContained(repoReal, clean);
    return { status: 'ok', relPath: clean, bytes };
  } catch {
    return { status: 'unsafe', relPath: clean };
  }
}

export async function verifyDigestRefContained(repoReal, ref) {
  if (!isPlainObject(ref) || typeof ref.path !== 'string' || typeof ref.sha256 !== 'string') {
    return false;
  }
  const expectedHex = ref.sha256.trim();
  if (!/^[a-f0-9]{64}$/.test(expectedHex)) return false;
  const actualPrefixed = await sha256FilePrefixed(repoReal, ref.path);
  return actualPrefixed === `sha256:${expectedHex}`;
}
