// @feature STU003
// 运行态桥接共享常量、路径边界校验、受限文件读取与脱敏工具

import { lstatSync, realpathSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { sanitizePublicText } from '../markdown-render.mjs';

export const STUDIO_RUNTIME_REGISTRY_PATH = '.skill-family-studio/runtime-registry.json';
export const FOUNDATION_RUNTIME_REGISTRY_PATH = '.artifacts/runtime-monitor/registry.json';
export const LEGACY_RUNTIME_REGISTRY_PATH = 'artifacts/runtime-monitor/registry.json';
export const DEFAULT_LOCK_WARN_MS = 30_000;
export const MAX_RUNTIME_FILE_BYTES = 8 * 1024 * 1024;

const SENSITIVE_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc', '.git-credentials', 'keychains']);
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', 'dist', '.cache', '.venv', '__pycache__']);
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasSensitiveSegment(pathVal) {
  return String(pathVal ?? '').split(/[\\/]+/).some(seg => {
    const low = seg.toLowerCase();
    return SENSITIVE_SEGMENTS.has(low) || low === '.env' || low.startsWith('.env.');
  });
}

function canonicalAncestorSync(targetAbs) {
  let cur = resolve(targetAbs);
  const tail = [];
  while (true) {
    try {
      lstatSync(cur);
      const realBase = realpathSync(cur);
      return tail.length ? resolve(realBase, ...tail.reverse()) : realBase;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw Object.assign(new Error(`无法核验监控路径：${err.message}`), { statusCode: 403 });
    }
    const parent = dirname(cur);
    if (parent === cur) return tail.length ? resolve(cur, ...tail.reverse()) : cur;
    tail.push(basename(cur));
    cur = parent;
  }
}

function isWithin(candidateAbs, rootAbs) {
  if (!rootAbs) return false;
  return candidateAbs === rootAbs || candidateAbs.startsWith(rootAbs.endsWith(sep) ? rootAbs : `${rootAbs}${sep}`);
}

export function resolveRuntimeTargetPath(root, inputPath, { allowedRoots = [], strict = false } = {}) {
  if (!inputPath || typeof inputPath !== 'string') return null;
  const trimmed = inputPath.trim();
  if (!trimmed) return null;
  const fail = msg => {
    if (strict) throw Object.assign(new Error(msg), { statusCode: 403 });
    return null;
  };
  if (trimmed.includes('\0') || trimmed.split(/[\\/]+/).includes('..')) {
    return fail(`监控目标路径禁止包含 ".." 上级跳转或控制字符：${trimmed}`);
  }
  if (hasSensitiveSegment(trimmed)) {
    return fail(`已拒绝注册或读取敏感隐藏目录路径：${trimmed}`);
  }
  const baseRoot = resolve(root || '.');
  const rawCandidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(baseRoot, trimmed);
  let canonical;
  let canonicalBase;
  try {
    canonical = canonicalAncestorSync(rawCandidate);
    canonicalBase = canonicalAncestorSync(baseRoot);
  } catch (err) {
    return fail(err.message);
  }
  if (hasSensitiveSegment(canonical)) return fail(`已拒绝注册或读取敏感隐藏目录路径：${trimmed}`);
  if (!isAbsolute(trimmed) && !isWithin(canonical, canonicalBase)) {
    return fail(`相对监控路径超出当前工作区根目录边界：${trimmed}`);
  }
  const roots = [baseRoot, tmpdir(), ...allowedRoots].map(r => {
    try { return canonicalAncestorSync(resolve(r)); } catch { return null; }
  }).filter(Boolean);
  if (!roots.some(r => isWithin(canonical, r))) {
    return fail(`监控目标路径超出允许观测的根目录边界：${trimmed}`);
  }
  return canonical;
}

export function shortDisplayPath(fullPath) {
  const clean = sanitizePublicText(String(fullPath ?? ''));
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return clean;
  return `…/${parts.slice(-3).join('/')}`;
}

export async function safeLstat(p) {
  try { return await lstat(p); } catch { return null; }
}

export async function readTextBoundedSafe(p, maxBytes = MAX_RUNTIME_FILE_BYTES) {
  try {
    const st = await safeLstat(p);
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) return null;
    return await readFile(p, 'utf8');
  } catch {
    return null;
  }
}

export async function safeJson(p, maxBytes = MAX_RUNTIME_FILE_BYTES) {
  try {
    const raw = await readTextBoundedSafe(p, maxBytes);
    if (raw === null) return { ok: false };
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

export async function walkBounded(rootDir, maxDepth = 3, accept = null) {
  const out = [];
  async function visit(dir, d) {
    if (d > maxDepth || out.length >= 120) return;
    let ents = [];
    try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const full = join(dir, e.name);
      if (e.isDirectory() && !SKIP_SCAN_DIRS.has(e.name) && !e.name.startsWith('.')) await visit(full, d + 1);
      else if (e.isFile() && (!accept || accept(e.name))) out.push(full);
    }
  }
  await visit(rootDir, 0);
  return out;
}

export function sanitizeDeep(val) {
  if (typeof val === 'string') return sanitizePublicText(val);
  if (Array.isArray(val)) return val.map(sanitizeDeep);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = sanitizeDeep(v);
    return out;
  }
  return val;
}
