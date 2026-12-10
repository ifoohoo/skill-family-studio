// @requirement REQ-STUDIO-022
// @feature STU024
// @scenario S-029
// Web 体验盲测桥接共享常量、路径安全校验、摘要与 Glob 匹配工具

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_PKG_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const WORKSPACE_ROOT = path.resolve(STUDIO_PKG_ROOT, '..', '..');

export const SUPPORTED_WEB_USABILITY_STAGES = Object.freeze([
  'reverse_and_contract',
  'build_test_and_verify',
  'activate_or_publish',
]);

export const WEB_USABILITY_GATE_MODES = Object.freeze([
  'off',
  'advisory',
  'required-p0',
]);

export const WEB_USABILITY_DISPOSITION_STATUSES = Object.freeze([
  'fixed-pending-rerun',
  'false-positive-waived',
]);

export const WEB_USABILITY_REQUIRED_ALLOW_DECISIONS = Object.freeze([
  'ALLOW',
  'PASS_WITH_WAIVER',
  'SKIPPED_NOT_EVALUATED',
]);

export const WEB_USABILITY_THREE_COLUMNS = Object.freeze({
  P0: { severity: 'P0', label: '会卡死/误操作', shortLabel: 'P0 阻断', tone: 'rose' },
  P1: { severity: 'P1', label: '会看懵/找半天', shortLabel: 'P1 偏航', tone: 'amber' },
  P2: { severity: 'P2', label: '仅界面观感', shortLabel: 'P2 观感', tone: 'zinc' },
});

export const SAFE_SEGMENT_RE = /^[a-z0-9][a-z0-9._-]*$/;
export const SAFE_RUN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,96}$/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const IGNORED_DIGEST_DIRS = new Set(['.git', 'node_modules', '.runs', '.evidence', '.artifacts']);
export const FORBIDDEN_WALKER_SPECS = new Set(['mock', 'l-a', 'l-b', 'l-d', 'la', 'lb', 'ld', 'interactive', 'manual']);

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isSafeIdSegment(value) {
  return typeof value === 'string' && SAFE_SEGMENT_RE.test(value) && value !== '.' && value !== '..';
}

export function isAbsolutePathLike(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\\\')) return true;
  if (WINDOWS_DRIVE_RE.test(trimmed)) return true;
  if (/^file:\/\//i.test(trimmed)) return true;
  return path.isAbsolute(trimmed) || path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed);
}

export function isPathContainedWithin(rootDir, candidatePath) {
  try {
    const realRoot = realpathSync(rootDir);
    const realCandidate = realpathSync(candidatePath);
    const rel = path.relative(realRoot, realCandidate);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

export function sha256Hex(input) {
  const hash = createHash('sha256');
  hash.update(typeof input === 'string' ? Buffer.from(input, 'utf8') : input);
  return hash.digest('hex');
}

export function hashFileHex(filePath) {
  return sha256Hex(readFileSync(filePath));
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function globSegmentToRegExp(segment) {
  let out = '^';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$+?.()|[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function matchSegments(patternSegments, pIdx, pathSegments, sIdx) {
  if (pIdx === patternSegments.length && sIdx === pathSegments.length) return true;
  if (pIdx === patternSegments.length) return false;
  const seg = patternSegments[pIdx];
  if (seg === '**') {
    if (matchSegments(patternSegments, pIdx + 1, pathSegments, sIdx)) return true;
    if (sIdx < pathSegments.length) {
      return matchSegments(patternSegments, pIdx, pathSegments, sIdx + 1);
    }
    return false;
  }
  if (sIdx >= pathSegments.length) return false;
  if (!globSegmentToRegExp(seg).test(pathSegments[sIdx])) return false;
  return matchSegments(patternSegments, pIdx + 1, pathSegments, sIdx + 1);
}

export function matchGlob(pattern, relPosixPath) {
  const normPattern = toPosix(String(pattern)).replace(/^\.\//, '');
  const normPath = toPosix(String(relPosixPath)).replace(/^\.\//, '');
  const patternSegments = normPattern.split('/').filter(Boolean);
  const pathSegments = normPath.split('/').filter(Boolean);
  return matchSegments(patternSegments, 0, pathSegments, 0);
}

export function listFilesRecursive(rootDir) {
  if (!existsSync(rootDir)) return [];
  const results = [];
  function walk(absDir, relBase) {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relBase === '' ? entry.name : `${relBase}/${entry.name}`;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIGEST_DIRS.has(entry.name)) continue;
        walk(abs, rel);
      } else if (entry.isFile()) {
        results.push({ rel, abs });
      }
    }
  }
  walk(rootDir, '');
  return results;
}

export function tryParseJsonOutput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}
