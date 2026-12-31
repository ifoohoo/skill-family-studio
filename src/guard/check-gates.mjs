// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { discoverStudioRepos, inspectProjectRepo } from '../ecosystem.mjs';
import { readStudioReviewStore } from '../review-state.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import {
  buildRepoSlicedReviewSummary,
  buildScopedReviewStore,
  evaluateReviewItemEffectiveStatus,
  hasValidIndependentReviewReceipt,
} from '../server/http-security.mjs';
import {
  CHECK_GATES_SCHEMA_VERSION,
  buildCausalAcceptance,
} from './causal-acceptance.mjs';

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/@~^+-]+$/;
const SINGLE_PATH_KEYS = [
  'target', 'targetPath', 'artifactPath', 'file', 'filePath',
  'path', 'relPath', 'document', 'sourcePath', 'reviewedPath', 'uid',
];
const LIST_PATH_KEYS = [
  'targets', 'targetPaths', 'artifactPaths', 'files', 'coveredFiles',
  'reviewedFiles', 'items', 'artifacts', 'scope',
];
const MAP_PATH_KEYS = ['fileHashes', 'targetHashes', 'hashes', 'sha256ByPath', 'artifactsByPath'];
const RECEIPT_FILE_KEYS = ['reviewFile', 'receiptPath', 'sourceFile', 'file', 'path'];

const normalizeRelPath = (raw) => (typeof raw === 'string'
  ? raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  : '');

function isSafeGitRef(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > 200 || s.startsWith('-') || s.startsWith('/')) return false;
  if (s.endsWith('/') || s.endsWith('.lock') || s.includes('..') || s.includes('@{') || s.includes('//')) return false;
  return SAFE_GIT_REF_RE.test(s);
}

function decodeGitPathLine(line) {
  const trimmed = String(line ?? '').trim();
  if (!trimmed) return '';
  if (!(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) return normalizeRelPath(trimmed);
  const inner = trimmed.slice(1, -1);
  const esc = { n: 10, r: 13, t: 9, '\\': 92, '"': 34 };
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\' && i + 1 < inner.length) {
      const oct = inner.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) { bytes.push(Number.parseInt(oct, 8)); i += 3; continue; }
      if (Object.hasOwn(esc, inner[i + 1])) { bytes.push(esc[inner[i + 1]]); i += 1; continue; }
    }
    for (const b of Buffer.from(inner[i], 'utf8')) bytes.push(b);
  }
  return normalizeRelPath(Buffer.from(bytes).toString('utf8'));
}

function collectGitChangedPaths(repoReal, baseRef) {
  const paths = new Set();
  const runGit = (args) => execFileSync('git', args, {
    cwd: repoReal,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
  const addLines = (out) => {
    for (const line of String(out ?? '').split(/\r?\n/)) {
      const norm = decodeGitPathLine(line);
      if (norm) paths.add(norm);
    }
  };
  addLines(runGit(['--no-pager', 'diff', '--name-only', `${baseRef}...HEAD`]));
  addLines(runGit(['--no-pager', 'diff', '--name-only']));
  addLines(runGit(['--no-pager', 'diff', '--name-only', '--cached']));
  addLines(runGit(['--no-pager', 'ls-files', '--others', '--exclude-standard']));
  return paths;
}

function extractReceiptTargets(obj, outSet) {
  if (!obj || typeof obj !== 'object') return;
  for (const key of SINGLE_PATH_KEYS) {
    const norm = normalizeRelPath(obj[key]);
    if (norm) outSet.add(norm);
  }
  for (const key of LIST_PATH_KEYS) {
    if (!Array.isArray(obj[key])) continue;
    for (const entry of obj[key]) {
      if (typeof entry === 'string') { const n = normalizeRelPath(entry); if (n) outSet.add(n); }
      else if (entry && typeof entry === 'object') extractReceiptTargets(entry, outSet);
    }
  }
  for (const key of MAP_PATH_KEYS) {
    const m = obj[key];
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    for (const k of Object.keys(m)) { const n = normalizeRelPath(k); if (n) outSet.add(n); }
  }
}

async function listReviewReceiptFiles(repoReal) {
  const reviewsRoot = join(repoReal, 'artifacts', 'reviews');
  const stRoot = await lstat(reviewsRoot).catch(() => null);
  if (!stRoot || stRoot.isSymbolicLink() || !stRoot.isDirectory()) return [];
  const results = [];
  const walk = async (dirAbs, depth = 0) => {
    if (depth > 4) return;
    const ents = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      const full = join(dirAbs, ent.name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) await walk(full, depth + 1);
      else if (st.isFile() && ent.name.endsWith('.review.json')) {
        results.push({ absPath: full, relPath: normalizeRelPath(relative(repoReal, full)) });
      }
    }
  };
  await walk(reviewsRoot, 0);
  return results;
}

async function findMockedActiveReceipts(repoReal, activeItems) {
  if (!Array.isArray(activeItems) || activeItems.length === 0) return [];
  const activeTargets = new Set();
  const activeReceiptFiles = new Set();
  for (const item of activeItems) {
    for (const raw of [item?.path, item?.target, item?.uid]) {
      const norm = normalizeRelPath(raw);
      if (norm) activeTargets.add(norm);
    }
    for (const k of RECEIPT_FILE_KEYS) {
      const rf = normalizeRelPath(item?.independentReview?.[k]);
      if (rf) activeReceiptFiles.add(rf);
    }
  }

  const mockedPaths = [];
  for (const { absPath, relPath } of await listReviewReceiptFiles(repoReal)) {
    let parsed;
    try { parsed = JSON.parse(await readFile(absPath, 'utf8')); } catch { continue; }
    if (!parsed || typeof parsed !== 'object') continue;

    let matched = false;
    if (parsed.mockedForTest === true) {
      if (activeReceiptFiles.has(relPath) || parsed.scope === 'all' || parsed.target === '*') {
        matched = true;
      } else {
        const covered = new Set();
        extractReceiptTargets(parsed, covered);
        matched = [...covered].some(p => activeTargets.has(p));
      }
    } else {
      for (const listKey of LIST_PATH_KEYS) {
        if (!Array.isArray(parsed[listKey])) continue;
        for (const entry of parsed[listKey]) {
          if (!entry || typeof entry !== 'object' || entry.mockedForTest !== true) continue;
          const entryTargets = new Set();
          extractReceiptTargets(entry, entryTargets);
          if ([...entryTargets].some(p => activeTargets.has(p))) { matched = true; break; }
        }
        if (matched) break;
      }
    }
    if (matched) mockedPaths.push(relPath);
  }
  return [...new Set(mockedPaths)].sort();
}

function selectTargetRepoRecord(discovery, repo) {
  if (!discovery?.byId || discovery.byId.size === 0) return null;
  if (typeof repo === 'string' && repo.trim()) {
    const wanted = repo.trim();
    if (discovery.byId.has(wanted)) return discovery.byId.get(wanted);
    for (const rec of discovery.byId.values()) {
      if (rec.name === wanted || rec.packageName === wanted) return rec;
    }
    return null;
  }
  if (discovery.primaryRepoId && discovery.byId.has(discovery.primaryRepoId)) {
    return discovery.byId.get(discovery.primaryRepoId);
  }
  return discovery.byId.values().next().value ?? null;
}

function failGate(code, error, extras = {}) {
  return {
    schemaVersion: CHECK_GATES_SCHEMA_VERSION,
    ok: false, exitCode: 2, code, error,
    repoId: null, repoTier: null, baseRef: null,
    blocked: true, blockingCount: 1, activeTotal: 0,
    humanPendingCount: 0, missingIndependentReceiptCount: 0,
    unreviewedPaths: [], missingIndependentReceiptPaths: [], mockedReceiptPaths: [],
    runtimeFreshness: null,
    ...extras,
  };
}

const RUNTIME_FRESHNESS_PROBE_TIMEOUT_MS = 300;

function probeLocalHealthPort(port, timeoutMs) {
  return new Promise(resolveProbe => {
    let settled = false;
    let timer = null;
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveProbe(value);
    };
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            done(res.statusCode === 200 && parsed && typeof parsed === 'object' ? parsed : null);
          } catch {
            done(null);
          }
        });
        res.on('error', () => done(null));
      },
    );
    req.on('error', () => done(null));
    req.on('timeout', () => {
      try { req.destroy(); } catch {}
      done(null);
    });
    timer = setTimeout(() => {
      try { req.destroy(); } catch {}
      done(null);
    }, timeoutMs);
    req.end();
  });
}

export async function probeRuntimeFreshness(layout, { timeoutMs = RUNTIME_FRESHNESS_PROBE_TIMEOUT_MS } = {}) {
  const indexFile = layout?.daemonIndexFile;
  if (!indexFile) return null;
  try {
    const st = await lstat(indexFile).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) return null;
    const idx = JSON.parse(await readFile(indexFile, 'utf8'));
    if (!idx || typeof idx !== 'object') return null;
    const rootDigest = layout?.rootDigest ? String(layout.rootDigest) : '';
    if (!rootDigest || String(idx.rootDigest || '') !== rootDigest) return null;
    const port = Number(idx.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    const boundedTimeout = Math.max(50, Math.min(RUNTIME_FRESHNESS_PROBE_TIMEOUT_MS, Number(timeoutMs) || RUNTIME_FRESHNESS_PROBE_TIMEOUT_MS));
    const health = await probeLocalHealthPort(port, boundedTimeout);
    if (!health || health.ok !== true) return null;
    if (String(health.rootDigest || '') !== rootDigest) return null;
    const freshness = health.runtimeFreshness;
    if (!freshness || freshness.stale !== true) return null;
    return {
      stale: true,
      changedCount: Number(freshness.changedCount || 0),
      hint: '检测到运行中的工作台源码已更新，请重启本地工作台守护进程以加载最新代码。',
    };
  } catch {
    return null;
  }
}

export async function runCheckGates({
  root = '.',
  repo = null,
  baseRef = null,
  scanRoots = 'none',
  homeDir = undefined,
  runtimeBaseDir = null,
  env = process.env,
  runId = null,
} = {}) {
  const hasBaseRef = baseRef !== null && baseRef !== undefined && String(baseRef).trim() !== '';
  const cleanBaseRef = hasBaseRef ? String(baseRef).trim() : null;
  if (hasBaseRef && !isSafeGitRef(cleanBaseRef)) {
    return failGate('INVALID_BASE_REF', `非法的 baseRef 参数：${cleanBaseRef}`, { baseRef: cleanBaseRef });
  }

  const rootAbs = resolve(String(root || '.'));
  const normalizedHomeDir = homeDir === undefined ? null : homeDir;
  const discovery = await discoverStudioRepos(rootAbs, { scanRoots, env, homeDir: normalizedHomeDir, runtimeBaseDir });
  const record = selectTargetRepoRecord(discovery, repo);
  if (!record) {
    return failGate(
      'REPO_NOT_FOUND',
      repo ? `未找到目标仓库：${repo}` : `未在工作区发现受管仓库：${rootAbs}`,
      { baseRef: cleanBaseRef },
    );
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: rootAbs, homeDir: normalizedHomeDir, runtimeBaseDir });
  const runtimeFreshness = await probeRuntimeFreshness(layout).catch(() => null);
  const emptyScanDir = await mkdtemp(join(tmpdir(), 'studio-check-gates-'));
  let inspected;
  try {
    inspected = await inspectProjectRepo(record, emptyScanDir, { runtimeDir: layout.runtimeDir });
  } finally {
    await rm(emptyScanDir, { recursive: true, force: true }).catch(() => {});
  }

  const snapshot = inspected?.publicSnapshot || {};
  const repoReal = record.realPath;
  const repoTier = snapshot.repoTier ?? record.repoTier ?? null;
  const rawReviewItems = Array.isArray(snapshot.reviewItems) ? snapshot.reviewItems : [];

  let effectiveReviewItems = rawReviewItems;
  if (cleanBaseRef) {
    let changedPathSet;
    try {
      changedPathSet = collectGitChangedPaths(repoReal, cleanBaseRef);
    } catch (err) {
      return failGate(
        'BASE_REF_DIFF_FAILED',
        `计算 baseRef 差异失败（${cleanBaseRef}）：${err?.message || 'git diff 异常'}`,
        { repoId: record.id, repoTier, baseRef: cleanBaseRef },
      );
    }
    effectiveReviewItems = rawReviewItems.map(item => {
      if (!item || typeof item !== 'object') return item;
      if (item.isMachineContract || item.reviewScope === 'reference' || item.isTestSpec) return item;
      const normPath = normalizeRelPath(item.path);
      return { ...item, reviewScope: normPath && changedPathSet.has(normPath) ? 'active' : 'baseline' };
    });
  }

  const store = await readStudioReviewStore(rootAbs, {
    homeDir: normalizedHomeDir, runtimeBaseDir, defaultPrimaryRepoId: record.id,
  });
  const summary = buildRepoSlicedReviewSummary({
    store, repoId: record.id, repoReal,
    totalReviewItems: effectiveReviewItems.length,
    reviewItems: effectiveReviewItems,
    repoTier,
  });

  const activeItems = effectiveReviewItems.filter(
    item => item && typeof item === 'object'
      && !item.isMachineContract && item.reviewScope !== 'reference'
      && !item.isTestSpec && item.reviewScope !== 'baseline',
  );
  const { slicedDecisions, scopedStore } = buildScopedReviewStore({ store, repoId: record.id, repoReal });
  const isSupportTier = summary.repoTier === 'support';
  const unreviewedPaths = [];
  const missingIndependentReceiptPathSet = new Set();
  for (const item of activeItems) {
    const { eff } = evaluateReviewItemEffectiveStatus(item, record.id, scopedStore, slicedDecisions);
    const labelPath = normalizeRelPath(item.path || item.target || item.uid);
    if (isSupportTier) {
      const hasStrict = hasValidIndependentReviewReceipt(item, { strictIndependent: true });
      if (eff !== 'approved' && labelPath) unreviewedPaths.push(labelPath);
      if (!hasStrict && labelPath) missingIndependentReceiptPathSet.add(labelPath);
    } else {
      const hasPass = hasValidIndependentReviewReceipt(item, { strictIndependent: false });
      if (eff !== 'approved' && !(eff === 'pending' && hasPass) && labelPath) unreviewedPaths.push(labelPath);
    }
  }
  const missingIndependentReceiptPaths = [...missingIndependentReceiptPathSet];

  const humanPendingCount = unreviewedPaths.length;
  const blockingCount = summary.unreviewedBlockingCount + summary.unresolvedAnnotationsCount;
  const mockedReceiptPaths = await findMockedActiveReceipts(repoReal, activeItems);
  const basePayload = {
    repoId: record.id, repoTier: summary.repoTier, baseRef: cleanBaseRef,
    activeTotal: summary.activeTotal, humanPendingCount,
    missingIndependentReceiptCount: summary.missingIndependentReceiptCount,
    unreviewedPaths, missingIndependentReceiptPaths, mockedReceiptPaths, summary,
    runtimeFreshness,
  };
  let causalAcceptance;
  try {
    const repoRuntimeLayout = await resolveStudioRuntimeLayout({
      workspaceRoot: repoReal,
      homeDir: normalizedHomeDir,
      runtimeBaseDir,
    });
    causalAcceptance = await buildCausalAcceptance({
      repoReal,
      repoId: record.id,
      runtimeDir: repoRuntimeLayout.runtimeDir,
      homeDir: normalizedHomeDir,
      runtimeBaseDir,
      runId: runId !== null && runId !== undefined && String(runId).trim() !== '' ? String(runId).trim() : null,
    });
  } catch {
    causalAcceptance = null;
  }
  const causalVerdict = causalAcceptance?.verdict || 'UNKNOWN';
  const ordinaryBlocked = Boolean(summary.hasUnreviewedBlocking);
  const mockedBlocked = mockedReceiptPaths.length > 0;
  const effectiveBlockingCount = Math.max(blockingCount, mockedBlocked ? mockedReceiptPaths.length : 0);

  if (causalVerdict === 'UNMANAGED_EDITS') {
    return {
      schemaVersion: CHECK_GATES_SCHEMA_VERSION,
      ok: false, exitCode: 20, code: 'UNMANAGED_EDITS',
      blocked: true, blockingCount: Math.max(effectiveBlockingCount, 1),
      error: '因果核收硬标 UNMANAGED_EDITS：发现受控会话区间外改动、越界写入或护栏不可读异常，独立退出码 20 优先于普通门禁失败。',
      ...basePayload,
      causalAcceptance,
    };
  }
  if (mockedBlocked) {
    return {
      schemaVersion: CHECK_GATES_SCHEMA_VERSION,
      ok: false, exitCode: 2, code: 'MOCKED_REVIEW_RECEIPT_FORBIDDEN',
      error: `检测到覆盖活跃受审目标的沙箱模拟收据（mockedForTest=true），门禁拒绝放行：${mockedReceiptPaths.join(', ')}`,
      blocked: true, blockingCount: effectiveBlockingCount,
      ...basePayload,
      causalAcceptance,
    };
  }
  if (causalVerdict === 'UNKNOWN') {
    return {
      schemaVersion: CHECK_GATES_SCHEMA_VERSION,
      ok: false, exitCode: 2, code: 'CAUSAL_ACCEPTANCE_UNKNOWN',
      error: '因果核收证据不完整或不可判定（UNKNOWN），门禁不得放行。',
      blocked: true, blockingCount: Math.max(effectiveBlockingCount, 1),
      ...basePayload,
      causalAcceptance,
    };
  }
  return {
    schemaVersion: CHECK_GATES_SCHEMA_VERSION,
    ok: !ordinaryBlocked, exitCode: ordinaryBlocked ? 2 : 0,
    code: ordinaryBlocked ? 'REVIEW_GATE_BLOCKED' : 'GATES_PASSED',
    blocked: ordinaryBlocked, blockingCount: effectiveBlockingCount, ...basePayload,
    causalAcceptance,
  };
}
