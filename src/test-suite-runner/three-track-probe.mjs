// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段 ④ 三轨验证探针与仓外复核结论持久化：基于内容 SHA-256 防假绿，严守非 Web / 非技能族零污染与受审仓零写入

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { computePathDigest } from '../runtime-store.mjs';
import { isInsideBase, readJsonSafeNoFollow } from './shared.mjs';

const UI_SOURCE_EXT_RE = /\.(?:mjs|js|ts|jsx|tsx|css|html)$/i;
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', '.runs', 'dist', 'build', 'coverage']);

async function isRegularContainedFile(baseReal, absPath) {
  try {
    const st = await lstat(absPath);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    const realTarget = await realpath(absPath);
    return isInsideBase(baseReal, realTarget);
  } catch {
    return false;
  }
}

async function readContainedPackageScripts(baseReal, pkgAbsPath) {
  if (!await isRegularContainedFile(baseReal, pkgAbsPath)) return null;
  try {
    const parsed = JSON.parse(await readFile(pkgAbsPath, 'utf8'));
    return parsed?.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : null;
  } catch {
    return null;
  }
}

export async function hasExplicitWebVerifyContract(repoReal) {
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  if (await isRegularContainedFile(baseReal, join(baseReal, 'web-usability.json'))) {
    return { hasContract: true, hasWebUsability: true, hasVisualSignoffScript: false, hasVisualReceipt: false };
  }
  let hasVisualSignoffScript = false;
  const rootScripts = await readContainedPackageScripts(baseReal, join(baseReal, 'package.json'));
  if (typeof rootScripts?.['test:visual-signoff'] === 'string' && rootScripts['test:visual-signoff'].trim()) {
    hasVisualSignoffScript = true;
  }
  if (!hasVisualSignoffScript) {
    try {
      const pkgsDir = join(baseReal, 'packages');
      const st = await lstat(pkgsDir);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const subs = await readdir(pkgsDir, { withFileTypes: true });
        for (const sub of subs) {
          if (!sub.isDirectory() || sub.isSymbolicLink() || sub.name.startsWith('.')) continue;
          const subScripts = await readContainedPackageScripts(baseReal, join(pkgsDir, sub.name, 'package.json'));
          if (typeof subScripts?.['test:visual-signoff'] === 'string' && subScripts['test:visual-signoff'].trim()) {
            hasVisualSignoffScript = true;
            break;
          }
        }
      }
    } catch {}
  }
  const hasVisualReceipt = await isRegularContainedFile(baseReal, join(baseReal, '.runs/release-testing/visual-signoff-receipt.json'));
  const hasWebUsability = await isRegularContainedFile(baseReal, join(baseReal, 'web-usability.json'));
  return {
    hasContract: Boolean(hasWebUsability || hasVisualSignoffScript || hasVisualReceipt),
    hasWebUsability,
    hasVisualSignoffScript,
    hasVisualReceipt,
  };
}

/**
 * 后端单一事实源：严格判定当前仓是否合资格展示技能族 Web 三轨验证视图。
 * 强制排除 unconfigured、profile-config-invalid、非技能族 Profile 模式（§3.5）与无显式 Web 验证契约的纯 CLI/文档仓（Phase2-1）。
 */
export async function isThreeTrackEligible(repoReal, profileContext) {
  if (!repoReal || !profileContext || typeof profileContext !== 'object') return false;
  if (profileContext.exitGatePolicy !== 'skill-family-three-truth') return false;
  if (profileContext.hasSkillFamilyPack === false) return false;
  const contract = await hasExplicitWebVerifyContract(repoReal);
  return contract.hasContract;
}

export async function resolveThreeTrackReviewsPath(runtimeDir, repoReal) {
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const repoDigest = computePathDigest(baseReal);
  const rtBase = resolve(String(runtimeDir));
  return join(rtBase, 'three-track', repoDigest, 'reviews.json');
}

async function resolveUiSourceDirs(baseReal, explicitRelPaths = null) {
  const candidates = [];
  if (Array.isArray(explicitRelPaths) && explicitRelPaths.length > 0) {
    for (const rel of explicitRelPaths) {
      const cleaned = String(rel || '').trim().replace(/^\/+/, '');
      if (cleaned && !cleaned.split('/').includes('..')) candidates.push(cleaned);
    }
  } else {
    candidates.push('src/ui');
    try {
      const pkgsDir = join(baseReal, 'packages');
      const st = await lstat(pkgsDir);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const subs = await readdir(pkgsDir, { withFileTypes: true });
        for (const sub of subs.sort((a, b) => a.name.localeCompare(b.name))) {
          if (sub.isDirectory() && !sub.isSymbolicLink() && !sub.name.startsWith('.')) {
            candidates.push(`packages/${sub.name}/src/ui`);
          }
        }
      }
    } catch {}
  }
  const existing = [];
  for (const rel of [...new Set(candidates)]) {
    const abs = join(baseReal, rel);
    try {
      const st = await lstat(abs);
      if (st.isSymbolicLink()) continue;
      const realSub = await realpath(abs);
      if (isInsideBase(baseReal, realSub)) {
        existing.push({ abs: realSub, isDir: st.isDirectory(), isFile: st.isFile() });
      }
    } catch {}
  }
  return existing;
}

/**
 * 与 sft visual-signoff 严格同源的 UI 源码内容 SHA-256 摘要：
 * 收集 .mjs/.js/.ts/.jsx/.tsx/.css/.html 常规非软链文件，按 POSIX relPath 排序，对 `${relPath}:${fileSha256}` 以 `\n` 拼接求 SHA-256。
 */
export async function computeUiSourceContentDigest(repoReal, uiSourcePaths = null) {
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const roots = await resolveUiSourceDirs(baseReal, uiSourcePaths);
  const fileSet = new Set();

  const walk = async dirAbs => {
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_SCAN_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
      const full = join(dirAbs, ent.name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile() && UI_SOURCE_EXT_RE.test(ent.name)) {
        const realFile = await realpath(full).catch(() => null);
        if (realFile && isInsideBase(baseReal, realFile)) fileSet.add(realFile);
      }
    }
  };

  for (const r of roots) {
    if (r.isDir) await walk(r.abs);
    else if (r.isFile && UI_SOURCE_EXT_RE.test(r.abs)) fileSet.add(r.abs);
  }
  if (fileSet.size === 0) return null;

  const rows = [];
  for (const absFile of fileSet) {
    try {
      const bytes = await readFile(absFile);
      const rel = relative(baseReal, absFile).split('\\').join('/');
      const sha = createHash('sha256').update(bytes).digest('hex');
      rows.push(`${rel}:${sha}`);
    } catch {}
  }
  if (rows.length === 0) return null;
  rows.sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

async function scanPngFilesDigest(baseReal, relDir) {
  const absDir = join(baseReal, relDir);
  let realDir;
  try {
    const st = await lstat(absDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return { frameCount: 0, digest: null };
    realDir = await realpath(absDir);
    if (!isInsideBase(baseReal, realDir)) return { frameCount: 0, digest: null };
  } catch {
    return { frameCount: 0, digest: null };
  }

  const rows = [];
  const walkPng = async curDir => {
    let entries;
    try {
      entries = await readdir(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
      const full = join(curDir, ent.name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walkPng(full);
      } else if (st.isFile() && /\.png$/i.test(ent.name)) {
        const realFile = await realpath(full).catch(() => null);
        if (!realFile || !isInsideBase(baseReal, realFile)) continue;
        const bytes = await readFile(realFile).catch(() => null);
        if (!bytes) continue;
        const rel = relative(realDir, realFile).split('\\').join('/');
        const sha = createHash('sha256').update(bytes).digest('hex');
        rows.push(`${rel}:${sha}`);
      }
    }
  };
  await walkPng(realDir);
  if (rows.length === 0) return { frameCount: 0, digest: null };
  rows.sort();
  return {
    frameCount: rows.length,
    digest: createHash('sha256').update(rows.join('\n')).digest('hex'),
  };
}

function sanitizeStoredTrackReview(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.track !== 'track2' && raw.track !== 'track3') return null;
  if (raw.verdict !== 'passed' && raw.verdict !== 'needs_fix') return null;
  const p0Count = Number.isInteger(raw.p0Count) && raw.p0Count >= 0 ? raw.p0Count : 0;
  const p1Count = Number.isInteger(raw.p1Count) && raw.p1Count >= 0 ? raw.p1Count : 0;
  const p2Count = Number.isInteger(raw.p2Count) && raw.p2Count >= 0 ? raw.p2Count : 0;
  return {
    track: raw.track,
    verdict: raw.verdict,
    p0Count,
    p1Count,
    p2Count,
    summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 240) : '',
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId.trim().slice(0, 80) : null,
    uiSourceDigest: typeof raw.uiSourceDigest === 'string' && /^[a-f0-9]{64}$/i.test(raw.uiSourceDigest) ? raw.uiSourceDigest : null,
    screenshotsDigest: typeof raw.screenshotsDigest === 'string' && /^[a-f0-9]{64}$/i.test(raw.screenshotsDigest) ? raw.screenshotsDigest : null,
    frameCount: Number.isInteger(raw.frameCount) && raw.frameCount >= 0 ? raw.frameCount : 0,
    recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : null,
  };
}

export async function readStoredThreeTrackReviews(runtimeDir, repoReal) {
  if (!runtimeDir || !repoReal) return { track2: null, track3: null };
  const filePath = await resolveThreeTrackReviewsPath(runtimeDir, repoReal);
  const parsed = await readJsonSafeNoFollow(resolve(String(runtimeDir)), filePath);
  if (!parsed || typeof parsed !== 'object') return { track2: null, track3: null };
  return {
    track2: sanitizeStoredTrackReview(parsed.track2),
    track3: sanitizeStoredTrackReview(parsed.track3),
  };
}

export async function probeThreeTrackSummary({
  repoReal,
  runtimeDir,
  profileContext,
  liveStatus = null,
} = {}) {
  if (!repoReal || !profileContext || profileContext.exitGatePolicy !== 'skill-family-three-truth' || profileContext.hasSkillFamilyPack === false) {
    return { eligible: false };
  }
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const contract = await hasExplicitWebVerifyContract(baseReal);
  if (!contract.hasContract) {
    return { eligible: false };
  }

  const visualReceiptRel = '.runs/release-testing/visual-signoff-receipt.json';
  const visualReceipt = await readJsonSafeNoFollow(baseReal, join(baseReal, visualReceiptRel));
  const explicitUiPaths = Array.isArray(visualReceipt?.uiSourcePaths) && visualReceipt.uiSourcePaths.length > 0
    ? visualReceipt.uiSourcePaths
    : null;
  const [currentUiSourceDigest, signoffShots, wuShots, stored] = await Promise.all([
    computeUiSourceContentDigest(baseReal, explicitUiPaths),
    scanPngFilesDigest(baseReal, '.runs/release-testing/visual-signoff-frames'),
    scanPngFilesDigest(baseReal, '.runs/web-usability'),
    readStoredThreeTrackReviews(runtimeDir, baseReal),
  ]);

  const visualPresent = Boolean(visualReceipt && typeof visualReceipt === 'object');
  const visualOk = Boolean(visualReceipt?.ok === true);
  const findingCount = Number(visualReceipt?.findingCount ?? (Array.isArray(visualReceipt?.findings) ? visualReceipt.findings.length : 0));
  const violationsCount = Number(visualReceipt?.violationsCount ?? (Array.isArray(visualReceipt?.violations) ? visualReceipt.violations.length : 0));
  const receiptFrames = Array.isArray(visualReceipt?.verifiedFrames)
    ? visualReceipt.verifiedFrames
    : (Array.isArray(visualReceipt?.frames) ? visualReceipt.frames : []);
  const frameCount = Number(visualReceipt?.frameCount ?? (receiptFrames.length || signoffShots.frameCount));
  const coveredStates = (() => {
    if (Number.isInteger(visualReceipt?.coveredStates) && visualReceipt.coveredStates > 0) return visualReceipt.coveredStates;
    const routes = new Set();
    for (const f of receiptFrames) {
      if (f?.route) routes.add(String(f.route));
    }
    const rbv = visualReceipt?.matrix?.routesByViewport;
    if (rbv && typeof rbv === 'object') {
      for (const arr of Object.values(rbv)) {
        if (Array.isArray(arr)) arr.forEach(r => { if (r) routes.add(String(r)); });
      }
    }
    if (routes.size === 0 && Array.isArray(visualReceipt?.matrix?.routes)) {
      visualReceipt.matrix.routes.forEach(r => { if (r) routes.add(String(r)); });
    }
    return routes.size;
  })();
  const viewportCount = Array.isArray(visualReceipt?.matrix?.viewports) ? visualReceipt.matrix.viewports.length : 0;
  const actualDigest = typeof visualReceipt?.actualUiSourceDigest === 'string' ? visualReceipt.actualUiSourceDigest : null;
  const expectedDigest = typeof visualReceipt?.expectedUiSourceDigest === 'string' ? visualReceipt.expectedUiSourceDigest : null;
  // Carbon P1-1: 强制与当前磁盘实时 UI 源码哈希比对，杜绝静态收据自比假绿
  const digestConsistent = Boolean(
    visualPresent
    && actualDigest
    && currentUiSourceDigest
    && actualDigest === currentUiSourceDigest
    && (!expectedDigest || expectedDigest === actualDigest),
  );
  const requiresVisualSignoff = Boolean(contract.hasVisualSignoffScript || visualPresent);
  const visualPassed = Boolean(visualPresent && visualOk && findingCount === 0 && violationsCount === 0 && digestConsistent);
  const visualStale = Boolean(visualPresent && (!digestConsistent || !visualOk || findingCount > 0 || violationsCount > 0));

  const testsPassed = Boolean(liveStatus?.hasValidPassReceipt === true && liveStatus?.dirtySinceLastPass === false);
  const testsFailed = Boolean(liveStatus?.latestReceipt?.status === 'failed');
  const testsDirty = Boolean(liveStatus?.hasValidPassReceipt === true && liveStatus?.dirtySinceLastPass === true);
  const track1Passed = Boolean(testsPassed && (!requiresVisualSignoff || visualPassed));
  const track1Status = testsFailed
    ? 'failed'
    : (testsDirty
      ? 'tests_dirty'
      : (testsPassed && requiresVisualSignoff && !visualPassed
        ? (visualPresent ? 'visual_stale' : 'visual_pending')
        : (track1Passed ? 'passed' : 'pending')));

  const t2 = stored.track2;
  const t2Stale = Boolean(t2 && (!currentUiSourceDigest || t2.uiSourceDigest !== currentUiSourceDigest));
  const t2Status = !t2
    ? 'pending'
    : (t2Stale
      ? 'stale'
      : (t2.verdict === 'passed' && t2.p0Count === 0 && t2.p1Count === 0 ? 'passed' : 'needs_fix'));

  const track1FrameCount = signoffShots.frameCount;
  const track2FrameCount = wuShots.frameCount;
  const availableFrameCount = track1FrameCount + track2FrameCount;
  const t3 = stored.track3;
  const t3Stale = Boolean(
    t3 && (
      !currentUiSourceDigest
      || t3.uiSourceDigest !== currentUiSourceDigest
      || (signoffShots.digest && t3.screenshotsDigest !== signoffShots.digest)
    ),
  );
  const t3Status = availableFrameCount === 0
    ? 'no_frames'
    : (!t3
      ? 'pending'
      : (t3Stale
        ? 'stale'
        : (t3.verdict === 'passed' && t3.p0Count === 0 && t3.p1Count === 0 ? 'passed' : 'needs_fix')));

  return {
    eligible: true,
    hasWebUsabilityContract: contract.hasWebUsability,
    hasVisualSignoffContract: requiresVisualSignoff,
    currentUiSourceDigest,
    currentSignoffScreenshotsDigest: signoffShots.digest,
    track1: {
      status: track1Status,
      passed: track1Passed,
      testsPassed,
      testsDirty,
      visualPresent,
      visualPassed,
      visualStale,
      digestConsistent,
      frameCount,
      coveredStates,
      viewportCount,
      findingCount,
      violationsCount,
      verifiedAt: visualReceipt?.verifiedAt || null,
      receiptDigestShort: typeof visualReceipt?.receiptDigest === 'string' ? visualReceipt.receiptDigest.slice(0, 12) : null,
    },
    track2: {
      status: t2Status,
      stale: t2Stale,
      record: t2,
      walkthroughFrameCount: track2FrameCount,
    },
    track3: {
      status: t3Status,
      stale: t3Stale,
      record: t3,
      availableFrameCount,
      track1FrameCount,
      track2FrameCount,
      screenshotsDirRel: track1FrameCount > 0 ? '.runs/release-testing/visual-signoff-frames' : null,
    },
  };
}

export async function recordThreeTrackReview({
  repoReal,
  runtimeDir,
  profileContext,
  liveStatus = null,
  track,
  verdict,
  p0Count = 0,
  p1Count = 0,
  p2Count = 0,
  summary = '',
  sessionId = null,
} = {}) {
  if (track !== 'track2' && track !== 'track3') {
    return { ok: false, statusCode: 400, code: 'INVALID_TRACK', error: '复核轨道仅支持 track2 或 track3。' };
  }
  if (verdict !== 'passed' && verdict !== 'needs_fix') {
    return { ok: false, statusCode: 400, code: 'INVALID_VERDICT', error: '复核结论仅支持 passed（通过）或 needs_fix（需整改）。' };
  }
  const p0 = Number(p0Count);
  const p1 = Number(p1Count);
  const p2 = Number(p2Count);
  if (!Number.isInteger(p0) || p0 < 0 || !Number.isInteger(p1) || p1 < 0 || !Number.isInteger(p2) || p2 < 0) {
    return { ok: false, statusCode: 400, code: 'INVALID_COUNTS', error: 'P0 / P1 / P2 数量必须为非负整数。' };
  }
  if (verdict === 'passed' && (p0 > 0 || p1 > 0)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'CANNOT_PASS_WITH_OPEN_ISSUES',
      error: '存在未清零的 P0 或 P1 问题时，禁止登记为「已通过」。',
    };
  }
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const probeBefore = await probeThreeTrackSummary({ repoReal: baseReal, runtimeDir, profileContext, liveStatus });
  if (!probeBefore.eligible) {
    return {
      ok: false,
      statusCode: 409,
      code: 'THREE_TRACK_NOT_ELIGIBLE',
      error: '当前项目未声明 Web 三轨验证契约，不支持登记三轨复核结论。',
    };
  }
  if (track === 'track3' && probeBefore.track3.availableFrameCount === 0) {
    return {
      ok: false,
      statusCode: 409,
      code: 'NO_SCREENSHOTS_AVAILABLE',
      error: '当前暂无可用高清实拍截图，禁止空审登记视觉复核结论；请先运行自动化版面巡检。',
    };
  }

  const filePath = await resolveThreeTrackReviewsPath(runtimeDir, baseReal);
  const existing = await readStoredThreeTrackReviews(runtimeDir, baseReal);
  const nextRecord = {
    track,
    verdict,
    p0Count: p0,
    p1Count: p1,
    p2Count: p2,
    summary: String(summary || '').trim().slice(0, 240),
    sessionId: typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim().slice(0, 80) : null,
    uiSourceDigest: probeBefore.currentUiSourceDigest,
    screenshotsDigest: track === 'track3' ? probeBefore.currentSignoffScreenshotsDigest : null,
    frameCount: track === 'track3' ? probeBefore.track3.availableFrameCount : probeBefore.track2.walkthroughFrameCount,
    recordedAt: new Date().toISOString(),
  };
  const nextDoc = {
    schemaVersion: 1,
    track2: track === 'track2' ? nextRecord : existing.track2,
    track3: track === 'track3' ? nextRecord : existing.track3,
  };
  await mkdir(dirname(filePath), { recursive: true });
  await writeFileAtomic(dirname(filePath), 'reviews.json', `${JSON.stringify(nextDoc, null, 2)}\n`);
  const threeTrackSummary = await probeThreeTrackSummary({ repoReal: baseReal, runtimeDir, profileContext, liveStatus });
  return { ok: true, record: nextRecord, threeTrackSummary };
}
