// @feature STU004
// @feature STU005
// @feature STU007
// 全生命周期协同探针底层常量、受控文件/Git 原语与三环映射构建

import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { readFileContained, resolveContained } from 'skill-family-harness-node';

const execFileAsync = promisify(execFile);

export const DEFAULT_LIFECYCLE_REGISTRY_REL = 'artifacts/requirements-data/lifecycle-ecosystem.registry.json';
export const DEFAULT_LIFECYCLE_MODEL_REL = 'artifacts/domain-models/DM-002.json';

export const FOUNDATION_PKG_NAMES = Object.freeze([
  'skill-family-contracts',
  'skill-family-harness-node',
  'skill-family-engineering-kit',
]);

export const RING_SHORT_META = Object.freeze({
  core: { ring: 'core', label: '内环核心', badgeTone: 'indigo', enterSwimlane: true },
  method: { ring: 'method', label: '可插拔方法', badgeTone: 'emerald', enterSwimlane: true },
  consumer: { ring: 'consumer', label: '下游消费样本', badgeTone: 'zinc', enterSwimlane: false },
  retired: { ring: 'retired', label: '已退役归并', badgeTone: 'amber', enterSwimlane: false },
  'external-tool': { ring: 'external-tool', label: '外部工具依赖', badgeTone: 'purple', enterSwimlane: false },
});

export async function existsDir(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

export async function existsContainedFile(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return false;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function readTextContainedSafe(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return null;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    return await readFileContained(repoReal, clean, { encoding: 'utf8' });
  } catch {
    return null;
  }
}

export async function readJsonContainedSafe(repoReal, relPath) {
  const raw = await readTextContainedSafe(repoReal, relPath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function listSubpackageNames(repoReal) {
  try {
    const pkgsAbs = await resolveContained(repoReal, 'packages');
    const st = await lstat(pkgsAbs);
    if (st.isSymbolicLink() || !st.isDirectory()) return [];
    const entries = await readdir(pkgsAbs, { withFileTypes: true });
    return entries
      .filter(e => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.'))
      .map(e => e.name)
      .sort();
  } catch {
    return [];
  }
}

export async function runGitReadOnly(repoReal, args) {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-optional-locks', '-C', repoReal, ...args],
      {
        timeout: 3500,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      },
    );
    return { ok: true, stdout: String(stdout ?? '').trim() };
  } catch {
    return { ok: false, stdout: '' };
  }
}

export function isPlaceholderVersion(ver) {
  const s = String(ver ?? '').trim();
  if (!s) return true;
  return /^0\.0\.0(?:-|$)/.test(s);
}

export function lookupProbedRepo(probedByKey, key) {
  if (!key) return null;
  return probedByKey.get(key) || probedByKey.get(basename(String(key))) || null;
}

export async function checkAnyFileInTargets(targets, relCandidates) {
  const hits = [];
  for (const t of targets) {
    if (!t.live?.realPath) continue;
    for (const rel of relCandidates) {
      if (await existsContainedFile(t.live.realPath, rel)) {
        hits.push(`${t.publicName}/${rel}`);
        break;
      }
    }
  }
  return hits;
}

export function buildLifecycleRingMap(registry) {
  const ringDefs = {};
  for (const r of registry?.rings || []) {
    if (!r || typeof r.id !== 'string') continue;
    const base = RING_SHORT_META[r.id] || { ring: r.id, label: r.label || r.id, badgeTone: r.badgeTone || 'zinc', enterSwimlane: false };
    ringDefs[r.id] = {
      id: r.id,
      ring: r.id,
      label: base.label,
      fullLabel: r.label || base.label,
      badgeTone: r.badgeTone || base.badgeTone,
      enterSwimlane: Boolean(r.enterSwimlane && (r.id === 'core' || r.id === 'method')),
      boundaryRule: r.boundaryRule || '',
    };
  }
  for (const [k, v] of Object.entries(RING_SHORT_META)) {
    if (!ringDefs[k]) ringDefs[k] = { id: k, ...v, fullLabel: v.label, boundaryRule: '' };
  }

  const ringByRepoName = {};
  for (const repo of registry?.repositories || []) {
    if (!repo || typeof repo !== 'object') continue;
    const meta = ringDefs[repo.ring] || RING_SHORT_META.consumer;
    const badge = {
      ring: meta.ring,
      label: meta.label,
      fullLabel: meta.fullLabel,
      tone: meta.badgeTone,
      enterSwimlane: meta.enterSwimlane,
    };
    const keys = [
      repo.id,
      repo.name,
      repo.publicName,
      typeof repo.repoRef === 'string' && repo.repoRef.trim() && repo.repoRef !== '.'
        ? basename(repo.repoRef.trim())
        : null,
    ].filter(Boolean);
    for (const k of keys) {
      if (!['__proto__', 'constructor', 'prototype'].includes(k)) {
        ringByRepoName[k] = badge;
      }
    }
  }
  return { ringDefs, ringByRepoName };
}
