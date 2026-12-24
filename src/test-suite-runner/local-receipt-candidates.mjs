// @requirement REQ-STUDIO-037
// @spec SPEC-STUDIO-WORKFLOW-AND-PERF-20261224
// 阶段④ 仓内本地测试收据候选白名单扫描与安全直导读取（零任意路径、零软链、防 TOCTOU）。

import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const LOCAL_RECEIPT_MAX_BYTES = 2 * 1024 * 1024;
export const LOCAL_RECEIPT_SNIFF_BYTES = 512;
export const LOCAL_RECEIPT_MAX_CANDIDATES = 20;
export const LOCAL_RECEIPT_MAX_DEPTH = 2;
export const LOCAL_RECEIPT_RUNS_TOP_RE = /(?:junit|pytest|test[-_]?results?|sft[-_]?receipt|remote[-_]?receipt).*\.(?:xml|json)$/i;
const ALLOWED_DIR_PREFIXES = Object.freeze(['test-results', 'reports', '.runs/pytest', '.runs/test-receipts']);

function makeCandidateError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

export function normalizeCandidateRelPath(raw) {
  const s = String(raw ?? '').trim().replace(/\\/g, '/');
  if (!s || s.includes('\0') || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.endsWith('/')) return null;
  const segs = s.split('/').filter(Boolean);
  if (segs.length === 0) return null;
  if (segs.some(seg => seg === '.' || seg === '..' || seg.length > 180)) return null;
  return segs.join('/');
}

export function isExcludedCandidateRelPath(normRel) {
  const lower = String(normRel || '').toLowerCase();
  const segs = lower.split('/');
  if (lower.startsWith('.runs/release-testing/') || lower === '.runs/release-testing') return true;
  if (segs.some(seg => seg === 'node_modules' || seg === '.git' || seg === 'artifacts')) return true;
  return false;
}

export function classifyCandidateRelPath(rawRelPath) {
  const norm = normalizeCandidateRelPath(rawRelPath);
  if (!norm) return { ok: false, reason: 'invalid_path', relPath: '' };
  if (isExcludedCandidateRelPath(norm)) return { ok: false, reason: 'excluded_path', relPath: norm };
  const segs = norm.split('/');
  const base = segs[segs.length - 1] || '';
  if (!/\.(?:xml|json)$/i.test(base)) return { ok: false, reason: 'unsupported_extension', relPath: norm };
  if (segs.length === 2 && segs[0] === '.runs') {
    if (!LOCAL_RECEIPT_RUNS_TOP_RE.test(segs[1])) return { ok: false, reason: 'runs_name_mismatch', relPath: norm };
    return { ok: true, relPath: norm, root: '.runs' };
  }
  for (const root of ALLOWED_DIR_PREFIXES) {
    const rootSegs = root.split('/');
    if (segs.length <= rootSegs.length) continue;
    if (!rootSegs.every((rs, idx) => segs[idx] === rs)) continue;
    const relDepth = segs.length - rootSegs.length;
    if (relDepth > LOCAL_RECEIPT_MAX_DEPTH) return { ok: false, reason: 'max_depth_exceeded', relPath: norm };
    return { ok: true, relPath: norm, root };
  }
  return { ok: false, reason: 'outside_allowlist', relPath: norm };
}

export function sniffLocalReceiptContent(rawContent, { headOnly = false } = {}) {
  const full = String(rawContent ?? '');
  const head = headOnly ? full.slice(0, LOCAL_RECEIPT_SNIFF_BYTES) : full;
  const trimmed = head.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) return { ok: false, code: 'INVALID_REMOTE_RECEIPT', message: '候选收据文件内容为空。' };
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(full.slice(0, LOCAL_RECEIPT_SNIFF_BYTES)) || (!headOnly && /<!(?:DOCTYPE|ENTITY)\b/i.test(full))) {
    return { ok: false, code: 'UNSAFE_XML_DTD', message: '候选收据包含 DOCTYPE 或 ENTITY 声明，已拒绝。' };
  }
  if (trimmed.startsWith('<')) {
    if (!/<testsuites?\b/i.test(trimmed)) {
      return { ok: false, code: 'INVALID_REMOTE_RECEIPT', message: 'XML 候选收据缺少 testsuite 或 testsuites 根标签。' };
    }
    return { ok: true, format: 'junit_xml' };
  }
  if (trimmed.startsWith('{')) {
    if (!/"(?:runs|items|status|passed|failed|skipped|total|coveredFiles|failedCases|summary|verdict|e2eArtifactCoverage)"\s*:/.test(trimmed)) {
      return { ok: false, code: 'INVALID_REMOTE_RECEIPT', message: 'JSON 候选收据缺少测试收据字段。' };
    }
    return { ok: true, format: 'sft_json' };
  }
  return { ok: false, code: 'INVALID_REMOTE_RECEIPT', message: '候选收据既不是 JUnit XML 也不是 SFT JSON。' };
}

async function openNoFollowRegular(absPath) {
  return await open(absPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
}

async function sniffCandidateFile(absPath, lstatStat, realRoot) {
  if (!lstatStat || lstatStat.isSymbolicLink() || !lstatStat.isFile()) return null;
  if (lstatStat.size > LOCAL_RECEIPT_MAX_BYTES) return null;
  let realFile = '';
  try {
    realFile = await realpath(absPath);
  } catch {
    return null;
  }
  if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${sep}`) && !realFile.startsWith(`${realRoot}/`)) return null;
  let fh = null;
  try {
    fh = await openNoFollowRegular(absPath);
    const fst = await fh.stat();
    if (!fst.isFile() || fst.nlink > 1 || fst.dev !== lstatStat.dev || fst.ino !== lstatStat.ino) return null;
    const buf = Buffer.alloc(Math.min(LOCAL_RECEIPT_SNIFF_BYTES, fst.size));
    if (buf.length > 0) await fh.read(buf, 0, buf.length, 0);
    const sniff = sniffLocalReceiptContent(buf.toString('utf8'), { headOnly: true });
    if (!sniff.ok) return null;
    return {
      relPath: '',
      format: sniff.format,
      sizeBytes: Number(fst.size) || 0,
      mtimeMs: Number(lstatStat.mtimeMs) || 0,
      mtimeIso: new Date(Number(lstatStat.mtimeMs) || Date.now()).toISOString(),
    };
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function walkAllowedDir(realRoot, rootRel, maxDepth) {
  const out = [];
  const rootAbs = join(realRoot, ...rootRel.split('/'));
  let rootStat;
  try { rootStat = await lstat(rootAbs); } catch { return out; }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return out;
  const walk = async (dirAbs, relPrefix, depth) => {
    let entries;
    try { entries = await readdir(dirAbs, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const abs = join(dirAbs, ent.name);
      const rel = `${relPrefix}/${ent.name}`;
      let st;
      try { st = await lstat(abs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (isExcludedCandidateRelPath(rel)) continue;
        if (depth < maxDepth) await walk(abs, rel, depth + 1);
        continue;
      }
      if (!st.isFile()) continue;
      if (depth > maxDepth) continue;
      if (isExcludedCandidateRelPath(rel)) continue;
      if (!/\.(?:xml|json)$/i.test(ent.name)) continue;
      const meta = await sniffCandidateFile(abs, st, realRoot);
      if (meta) {
        meta.relPath = rel;
        out.push(meta);
      }
    }
  };
  await walk(rootAbs, rootRel, 1);
  return out;
}

export async function listLocalReceiptCandidates({ repoReal }) {
  const rootReal = await realpath(resolve(String(repoReal || '.')));
  const collected = [];
  for (const rootRel of ALLOWED_DIR_PREFIXES) {
    const items = await walkAllowedDir(rootReal, rootRel, LOCAL_RECEIPT_MAX_DEPTH);
    collected.push(...items);
  }
  // .runs 顶层收据（深度 0）
  const runsAbs = join(rootReal, '.runs');
  const runsStat = await lstat(runsAbs).catch(() => null);
  if (runsStat && !runsStat.isSymbolicLink() && runsStat.isDirectory()) {
    const ents = await readdir(runsAbs, { withFileTypes: true }).catch(() => []);
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      if (!ent.isFile() || !LOCAL_RECEIPT_RUNS_TOP_RE.test(ent.name)) continue;
      const abs = join(runsAbs, ent.name);
      const rel = `.runs/${ent.name}`;
      let st;
      try { st = await lstat(abs); } catch { continue; }
      if (st.isSymbolicLink() || !st.isFile() || isExcludedCandidateRelPath(rel)) continue;
      const meta = await sniffCandidateFile(abs, st, rootReal);
      if (meta) {
        meta.relPath = rel;
        collected.push(meta);
      }
    }
  }
  const seen = new Set();
  const deduped = [];
  for (const item of collected) {
    if (!item || seen.has(item.relPath)) continue;
    seen.add(item.relPath);
    deduped.push(item);
  }
  deduped.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.relPath.localeCompare(b.relPath));
  return deduped.slice(0, LOCAL_RECEIPT_MAX_CANDIDATES);
}

export async function readLocalReceiptCandidate({ repoReal, candidateRelPath }) {
  const rootReal = await realpath(resolve(String(repoReal || '.')));
  const cls = classifyCandidateRelPath(candidateRelPath);
  if (!cls.ok) {
    throw makeCandidateError(
      cls.reason === 'invalid_path' ? 400 : 403,
      'CANDIDATE_PATH_FORBIDDEN',
      `候选收据路径不在安全白名单内（${cls.reason}）。`,
    );
  }
  const segs = cls.relPath.split('/');
  let cursor = rootReal;
  let preStat = null;
  for (let idx = 0; idx < segs.length; idx += 1) {
    cursor = join(cursor, segs[idx]);
    let st;
    try { st = await lstat(cursor); } catch {
      throw makeCandidateError(404, 'CANDIDATE_NOT_FOUND', '候选收据文件不存在。');
    }
    if (st.isSymbolicLink()) {
      throw makeCandidateError(403, 'SYMLINK_FORBIDDEN', '候选收据路径严禁包含符号链接。');
    }
    if (idx < segs.length - 1) {
      if (!st.isDirectory()) throw makeCandidateError(400, 'CANDIDATE_PATH_FORBIDDEN', '候选收据父路径必须为常规目录。');
    } else {
      if (!st.isFile()) throw makeCandidateError(400, 'CANDIDATE_NOT_REGULAR_FILE', '候选收据必须为常规文件。');
      preStat = st;
    }
  }
  const realCandidate = await realpath(cursor).catch(() => '');
  const relToRoot = realCandidate ? relative(rootReal, realCandidate) : '';
  if (!realCandidate || !relToRoot || relToRoot.startsWith('..') || isAbsolute(relToRoot)
    || (realCandidate !== rootReal && !realCandidate.startsWith(`${rootReal}${sep}`) && !realCandidate.startsWith(`${rootReal}/`))) {
    throw makeCandidateError(403, 'CANDIDATE_OUT_OF_ROOT', '候选收据真实路径越出受管仓库边界。');
  }
  if (preStat.size > LOCAL_RECEIPT_MAX_BYTES) {
    throw makeCandidateError(413, 'REMOTE_RECEIPT_TOO_LARGE', '候选收据体积超过 2MB 上限，已拒绝解析。');
  }
  if (preStat.nlink > 1) {
    throw makeCandidateError(403, 'HARDLINK_FORBIDDEN', '候选收据严禁为硬链接文件。');
  }
  let fh = null;
  try {
    try {
      fh = await openNoFollowRegular(cursor);
    } catch (err) {
      if (err && (err.code === 'ELOOP' || err.code === 'EMLINK')) {
        throw makeCandidateError(403, 'SYMLINK_FORBIDDEN', '候选收据路径严禁包含符号链接。');
      }
      throw makeCandidateError(400, 'CANDIDATE_OPEN_FAILED', '候选收据打开失败。');
    }
    const fst = await fh.stat();
    if (!fst.isFile()) throw makeCandidateError(400, 'CANDIDATE_NOT_REGULAR_FILE', '候选收据必须为常规文件。');
    if (fst.nlink > 1) throw makeCandidateError(403, 'HARDLINK_FORBIDDEN', '候选收据严禁为硬链接文件。');
    if (fst.dev !== preStat.dev || fst.ino !== preStat.ino) {
      throw makeCandidateError(409, 'CANDIDATE_IDENTITY_MISMATCH', '候选收据在打开前后身份不一致，疑似并发替换，已拒绝。');
    }
    if (fst.size > LOCAL_RECEIPT_MAX_BYTES) {
      throw makeCandidateError(413, 'REMOTE_RECEIPT_TOO_LARGE', '候选收据体积超过 2MB 上限，已拒绝解析。');
    }
    const content = await fh.readFile('utf8');
    if (Buffer.byteLength(content, 'utf8') > LOCAL_RECEIPT_MAX_BYTES) {
      throw makeCandidateError(413, 'REMOTE_RECEIPT_TOO_LARGE', '候选收据体积超过 2MB 上限，已拒绝解析。');
    }
    const sniff = sniffLocalReceiptContent(content, { headOnly: false });
    if (!sniff.ok) throw makeCandidateError(400, sniff.code, sniff.message);
    return {
      relPath: cls.relPath,
      format: sniff.format,
      content,
      sizeBytes: Number(fst.size) || 0,
      mtimeMs: Number(preStat.mtimeMs) || 0,
    };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}
