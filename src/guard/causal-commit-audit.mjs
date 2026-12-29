// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// 受控 Git 提交区间全量变更审计：固定 liveHead、线性无合并祖先链、已提交变更归属与同口径原始字节 SHA-256 核验。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

function buildGitEnv(repoReal) {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/local/bin',
    HOME: process.env.HOME || '',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CEILING_DIRECTORIES: dirname(resolve(String(repoReal || '.'))),
  };
}

function gitFilePathMode(paths = []) {
  return paths;
}

export async function runReadonlyGitBuffer(repoReal, args, { timeoutMs = 8000 } = {}) {
  try {
    const res = await execFileAsync(
      'git',
      ['--no-optional-locks', '-c', 'core.quotePath=false', ...args],
      {
        cwd: resolve(String(repoReal || '.')),
        timeout: timeoutMs,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: 'buffer',
        env: buildGitEnv(repoReal),
      },
    );
    return { ok: true, stdout: Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(String(res.stdout || '')), stderr: '' };
  } catch (err) {
    return {
      ok: false,
      stdout: Buffer.isBuffer(err?.stdout) ? err.stdout : Buffer.from(String(err?.stdout || '')),
      stderr: String(err?.stderr || err?.message || ''),
      code: typeof err?.code === 'number' ? err.code : 1,
    };
  }
}

export async function readFixedGitHead(repoReal) {
  const res = await runReadonlyGitBuffer(repoReal, ['rev-parse', 'HEAD'], { timeoutMs: 4000 });
  if (!res.ok) return { ok: false, head: null };
  const head = res.stdout.toString('utf8').trim();
  if (!/^[0-9a-f]{40,64}$/i.test(head)) return { ok: false, head: null };
  return { ok: true, head };
}

export async function readGitCommitBlobBuffer(repoReal, rev, relPath) {
  const p = String(relPath || '').trim();
  if (!p || p.includes('\0')) return { exists: false, bytes: null };
  const res = await runReadonlyGitBuffer(repoReal, ['show', `${rev}:${p}`], { timeoutMs: 8000 });
  if (!res.ok) return { exists: false, bytes: null };
  return { exists: true, bytes: res.stdout };
}

export function sha256RawBytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function normalizeCommitEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const p = String(raw.path ?? raw.relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.includes('\0') || p.startsWith('/') || p.split('/').includes('..')) return null;
  const kind = String(raw.kind || raw.changeKind || '').toLowerCase();
  const status = String(raw.status || '').toUpperCase();
  const rawSha = raw.sha256 !== undefined ? raw.sha256 : raw.digest;
  const deleted = raw.deleted === true
    || kind === 'deleted'
    || status.includes('D')
    || raw.digest === '<deleted>';
  let sha256 = null;
  if (!deleted) {
    const clean = String(rawSha ?? '').trim().toLowerCase().replace(/^sha256:/, '');
    sha256 = /^[0-9a-f]{64}$/.test(clean) ? clean : null;
  }
  return {
    path: p,
    status: status || (deleted ? 'D' : 'M'),
    changeKind: deleted ? 'deleted' : (kind || (status.includes('A') ? 'added' : 'modified')),
    deleted,
    sha256,
  };
}

export function parseNameStatusZ(buf) {
  const tokens = String(buf || '').split('\0').filter(t => t.length > 0);
  const out = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const status = tokens[i].trim();
    const path = tokens[i + 1];
    if (!path) break;
    const cleanPath = String(path).trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanPath) continue;
    const changeKind = status.startsWith('D') ? 'deleted' : status.startsWith('A') ? 'added' : 'modified';
    out.push({ path: cleanPath, status, changeKind });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

export function isCommitWhitelistPath(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return p === '.artifact-inbox' || p.startsWith('.artifact-inbox/')
    || p === '.runs' || p.startsWith('.runs/')
    || p === '.skill-family-studio' || p.startsWith('.skill-family-studio/');
}

export async function auditCommittedRange({
  repoReal,
  baseHead,
  liveHead,
  controlledEntries = [],
  recordedHead = null,
  requireRecordedHead = true,
} = {}) {
  const absRepo = resolve(String(repoReal || '.'));
  const fail = (reason, extra = {}) => ({
    ok: false,
    reason,
    baseHead: baseHead || null,
    liveHead: liveHead || null,
    recordedHead: recordedHead || null,
    historyRewritten: false,
    mergeCommit: false,
    notAncestor: false,
    changed: [],
    attributed: [],
    whitelisted: [],
    unattributed: [],
    hashMismatches: [],
    ...extra,
  });
  const rawBase = typeof baseHead === 'string' ? baseHead.trim() : '';
  const rawLive = typeof liveHead === 'string' ? liveHead.trim() : '';
  const cleanBase = /^[0-9a-f]{40,64}$/i.test(rawBase) ? rawBase : '';
  const cleanLive = /^[0-9a-f]{40,64}$/i.test(rawLive) ? rawLive : '';
  if (!cleanBase || !cleanLive) {
    return fail('HEAD_UNREADABLE', { historyRewritten: true });
  }
  const recordedClean = typeof recordedHead === 'string' && recordedHead.trim() ? recordedHead.trim() : null;
  if (requireRecordedHead && recordedClean && recordedClean !== cleanLive) {
    return fail('RECORDED_HEAD_MISMATCH', { recordedHead: recordedClean });
  }
  const ancRes = await runReadonlyGitBuffer(absRepo, ['merge-base', '--is-ancestor', cleanBase, cleanLive], { timeoutMs: 5000 });
  if (!ancRes.ok) {
    return fail('NOT_ANCESTOR_OR_REWRITTEN', { notAncestor: true, historyRewritten: true });
  }
  const mergesRes = await runReadonlyGitBuffer(absRepo, ['rev-list', '--merges', `${cleanBase}..${cleanLive}`], { timeoutMs: 8000 });
  if (!mergesRes.ok) {
    return fail('RANGE_UNREADABLE', { historyRewritten: true });
  }
  const mergeCommits = mergesRes.stdout.toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (mergeCommits.length > 0) {
    return fail('MERGE_COMMIT_IN_RANGE', { mergeCommit: true, historyRewritten: true });
  }
  const diffRes = await runReadonlyGitBuffer(absRepo, ['diff', '--name-status', '-z', '--no-renames', `${cleanBase}..${cleanLive}`], { timeoutMs: 10000 });
  if (!diffRes.ok) {
    return fail('DIFF_UNREADABLE', { historyRewritten: true });
  }
  const changed = parseNameStatusZ(diffRes.stdout.toString('utf8'));
  const entryMap = new Map();
  for (const raw of (Array.isArray(controlledEntries) ? controlledEntries : [])) {
    const entry = normalizeCommitEntry(raw);
    if (entry) entryMap.set(entry.path, entry);
  }
  const attributed = [];
  const whitelisted = [];
  const unattributed = [];
  const hashMismatches = [];
  for (const ch of changed) {
    if (isCommitWhitelistPath(ch.path)) {
      whitelisted.push(ch);
      continue;
    }
    const expected = entryMap.get(ch.path) || null;
    if (!expected) {
      unattributed.push(ch);
      continue;
    }
    const blob = await readGitCommitBlobBuffer(absRepo, cleanLive, ch.path);
    if (expected.deleted) {
      const verified = !blob.exists;
      const rec = { path: ch.path, status: ch.status, changeKind: ch.changeKind, expected, verified };
      attributed.push(rec);
      if (!verified) hashMismatches.push({ path: ch.path, expected: expected.sha256, actual: 'exists', reason: 'DELETED_PATH_STILL_EXISTS' });
      continue;
    }
    if (!expected.sha256) {
      const rec = { path: ch.path, status: ch.status, changeKind: ch.changeKind, expected, verified: false };
      attributed.push(rec);
      hashMismatches.push({ path: ch.path, expected: null, actual: null, reason: 'MISSING_EXPECTED_SHA256' });
      continue;
    }
    if (!blob.exists) {
      const rec = { path: ch.path, status: ch.status, changeKind: ch.changeKind, expected, verified: false };
      attributed.push(rec);
      hashMismatches.push({ path: ch.path, expected: expected.sha256, actual: null, reason: 'COMMITTED_PATH_MISSING' });
      continue;
    }
    const actualSha = sha256RawBytes(blob.bytes);
    const verified = actualSha === expected.sha256;
    attributed.push({ path: ch.path, status: ch.status, changeKind: ch.changeKind, expected, verified });
    if (!verified) {
      hashMismatches.push({ path: ch.path, expected: expected.sha256, actual: actualSha, reason: 'SHA256_MISMATCH' });
    }
  }
  return {
    ok: unattributed.length === 0 && hashMismatches.length === 0,
    reason: unattributed.length > 0 ? 'COMMITTED_UNATTRIBUTED' : (hashMismatches.length > 0 ? 'SHA256_MISMATCH' : null),
    baseHead: cleanBase,
    liveHead: cleanLive,
    recordedHead: recordedClean,
    historyRewritten: false,
    mergeCommit: false,
    notAncestor: false,
    changed,
    attributed,
    whitelisted,
    unattributed,
    hashMismatches,
  };
}

export function collectControlledCommitEntries(...sources) {
  const out = [];
  const seen = new Set();
  for (const src of sources) {
    for (const raw of (Array.isArray(src) ? src : [])) {
      const entry = normalizeCommitEntry(raw);
      if (!entry || seen.has(entry.path)) continue;
      seen.add(entry.path);
      out.push(entry);
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function collectMatchingControlledCommitEntries(repoRecordsList, commitBaseHead, liveHeadStart) {
  if (!Array.isArray(repoRecordsList) || !commitBaseHead || !liveHeadStart) return [];
  const entries = [];
  for (const rec of repoRecordsList) {
    if (!rec || typeof rec !== 'object') continue;
    if (rec.action !== 'controlled_git_commit' && !rec.controlledGitCommit) continue;
    const recRecordedHead = rec.recordedHead || rec.controlledGitCommit?.recordedHead || null;
    const recBaseHead = rec.baseHead || rec.parentHead || rec.controlledGitCommit?.baseHead || null;
    const recAncestors = Array.isArray(rec.ancestors) ? rec.ancestors : [];
    if (recRecordedHead === liveHeadStart && (recBaseHead === commitBaseHead || recAncestors.includes(commitBaseHead))) {
      const recEntries = Array.isArray(rec.commitEntries)
        ? rec.commitEntries
        : (Array.isArray(rec.controlledGitCommit?.entries) ? rec.controlledGitCommit.entries : []);
      if (recEntries.length > 0) entries.push(...recEntries);
    }
  }
  return entries;
}

export { gitFilePathMode };
