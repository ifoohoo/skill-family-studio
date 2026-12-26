// @requirement REQ-STUDIO-029
// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @spec SPEC-STUDIO-20261227
// 物理信息隔离的无先验盲测（blindwalk）与公开文档可用性（doc_usability）服务端托管隔离、白名单复制、形态分流与 sft-runs.json 强绑定归档模块。

import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';

const VALID_MODES = new Set(['blindwalk_zero_prior', 'doc_usability']);
const VALID_VERDICTS = new Set(['PASS', 'CONDITIONAL_PASS', 'INCONCLUSIVE', 'FAIL', 'BLOCKED']);

export const MAX_ISOLATED_EXPOSED_FILES = 64;
export const MAX_ISOLATED_SINGLE_FILE_BYTES = 256 * 1024;
export const MAX_ISOLATED_TOTAL_BYTES = 2 * 1024 * 1024;
export const DEFAULT_ISOLATED_TTL_MS = 2 * 60 * 60 * 1000;

const FALLBACK_EXCLUDED_DOC_SEGMENTS = new Set([
  'adr', 'design', 'architecture', 'internal', 'plans', 'specs', 'superpowers', 'drafts', 'archive',
]);

const PUBLIC_RELEASE_EXCLUDED_SEGMENTS = new Set([
  ...FALLBACK_EXCLUDED_DOC_SEGMENTS,
  'src', 'lib', 'bin', 'scripts', 'test', 'tests', '__tests__', 'fixtures', 'e2e',
  'artifacts', 'dist', 'build', 'rendered', 'out', 'coverage', 'node_modules',
  '.git', '.github', '.release-skill', '.skill-family-studio', '.runs', '.tmp', '.cache',
]);

const ALLOWED_PUBLIC_DOC_EXTS = new Set(['.md', '.mdx', '.txt']);

/** @type {Map<string, any>} */
const isolatedUsabilityRegistry = new Map();

function makeErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function normalizeMode(rawMode) {
  const norm = rawMode === 'doc-usability' || rawMode === 'doc_usability'
    ? 'doc_usability'
    : 'blindwalk_zero_prior';
  return VALID_MODES.has(norm) ? norm : 'blindwalk_zero_prior';
}

function isPathInsideOrEqual(candidatePath, basePath) {
  if (!candidatePath || !basePath) return false;
  const rel = relative(resolve(basePath), resolve(candidatePath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function safeRemoveTree(dirPath) {
  if (!dirPath) return;
  try {
    const st = await lstat(dirPath);
    if (st.isDirectory()) {
      const restore = async (cur) => {
        await chmod(cur, 0o700).catch(() => {});
        const ents = await readdir(cur, { withFileTypes: true }).catch(() => []);
        for (const ent of ents) {
          const p = join(cur, ent.name);
          const childSt = await lstat(p).catch(() => null);
          if (!childSt || childSt.isSymbolicLink()) continue;
          if (childSt.isDirectory()) await restore(p);
          else await chmod(p, 0o600).catch(() => {});
        }
      };
      await restore(dirPath);
    }
    await rm(dirPath, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

export async function cleanupExpiredIsolatedUsabilityEntries({ nowMs = Date.now() } = {}) {
  const removed = [];
  for (const [token, entry] of [...isolatedUsabilityRegistry.entries()]) {
    const expMs = Date.parse(entry.expiresAt || '');
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      isolatedUsabilityRegistry.delete(token);
      removed.push(token);
      await safeRemoveTree(entry.isolatedDirReal);
    }
  }
  return { removedCount: removed.length, removedTokens: removed };
}

export async function clearIsolatedUsabilityRegistryForTests({ removeDirs = true } = {}) {
  const dirs = [];
  for (const entry of isolatedUsabilityRegistry.values()) {
    if (entry?.isolatedDirReal) dirs.push(entry.isolatedDirReal);
  }
  isolatedUsabilityRegistry.clear();
  if (removeDirs) {
    for (const dir of dirs) {
      await safeRemoveTree(dir);
    }
  }
}

export function getIsolatedUsabilityEntry(isolatedToken, { nowMs = Date.now() } = {}) {
  const token = typeof isolatedToken === 'string' ? isolatedToken.trim() : '';
  if (!token) return null;
  const entry = isolatedUsabilityRegistry.get(token);
  if (!entry) return null;
  const expMs = Date.parse(entry.expiresAt || '');
  if (Number.isFinite(expMs) && expMs <= nowMs) {
    isolatedUsabilityRegistry.delete(token);
    void safeRemoveTree(entry.isolatedDirReal);
    return null;
  }
  return entry;
}

export function bindIsolatedUsabilitySession(isolatedToken, { repoRootReal = null, repoId = null, sessionId, runId } = {}) {
  const entry = getIsolatedUsabilityEntry(isolatedToken);
  if (!entry) {
    throw makeErr(409, 'ISOLATED_TOKEN_INVALID_OR_EXPIRED', '隔离评测令牌无效或已过期，请重新制备隔离评测环境。');
  }
  if (repoRootReal && resolve(repoRootReal) !== resolve(entry.repoRootReal)) {
    throw makeErr(409, 'ISOLATED_REPO_MISMATCH', '隔离评测令牌与当前目标仓库不匹配，已拒绝绑定。');
  }
  const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  const cleanRunId = typeof runId === 'string' ? runId.trim() : '';
  if (!cleanSessionId || !cleanRunId) {
    throw makeErr(400, 'ISOLATED_RUN_BINDING_REQUIRED', '绑定隔离评测会话需要有效的 sessionId 与 runId。');
  }
  if (entry.sessionId && entry.sessionId !== cleanSessionId) {
    throw makeErr(409, 'ISOLATED_STATELESS_SESSION_REQUIRED', '该隔离评测令牌已绑定过独立会话，禁止复用或劫持。');
  }
  entry.sessionId = cleanSessionId;
  entry.runId = cleanRunId;
  if (repoId && !entry.repoId) entry.repoId = String(repoId).trim().slice(0, 160);
  return entry;
}

export function updateIsolatedUsabilityRuntimeState(
  isolatedToken,
  { isolationLevel, sandboxTier, isolationViolated, violationReason, violationTarget, sessionId, runId } = {},
) {
  const entry = getIsolatedUsabilityEntry(isolatedToken);
  if (!entry) return null;
  if (typeof sessionId === 'string' && sessionId.trim() && !entry.sessionId) entry.sessionId = sessionId.trim();
  if (typeof runId === 'string' && runId.trim() && !entry.runId) entry.runId = runId.trim();
  if (typeof isolationLevel === 'string' && isolationLevel.trim()) entry.isolationLevel = isolationLevel.trim();
  if (typeof sandboxTier === 'string' && sandboxTier.trim()) entry.sandboxTier = sandboxTier.trim();
  if (isolationViolated === true) {
    entry.isolationViolated = true;
    if (violationReason) entry.violationReason = String(violationReason).slice(0, 300);
    if (violationTarget) entry.violationTarget = String(violationTarget).slice(0, 300);
  }
  return entry;
}

export function markIsolatedUsabilityViolation(isolatedToken, { reason = 'out_of_bounds_tool_access', target = '' } = {}) {
  return updateIsolatedUsabilityRuntimeState(isolatedToken, {
    isolationViolated: true,
    violationReason: reason,
    violationTarget: target,
  });
}

async function resolveDedicatedIsolatedParentDir({ runtimeBaseDir = null, forbiddenRoots = [] } = {}) {
  const normalizedForbidden = [];
  for (const r of forbiddenRoots) {
    if (typeof r !== 'string' || !r.trim()) continue;
    const abs = resolve(r.trim());
    normalizedForbidden.push(abs);
    const real = await realpath(abs).catch(() => null);
    if (real && real !== abs) normalizedForbidden.push(real);
  }
  const tmpReal = await realpath(tmpdir()).catch(() => resolve(tmpdir()));
  const candidates = [];
  if (typeof runtimeBaseDir === 'string' && runtimeBaseDir.trim()) {
    const rtAbs = resolve(runtimeBaseDir.trim());
    candidates.push(join(dirname(rtAbs), 'isolated-blindwalk-roots'));
  }
  candidates.push(join(tmpReal, 'sfs-isolated-blindwalk-roots'));

  for (const cand of candidates) {
    const absCand = resolve(cand);
    const overlapsForbidden = normalizedForbidden.some(
      (f) => isPathInsideOrEqual(absCand, f) || isPathInsideOrEqual(f, absCand),
    );
    if (overlapsForbidden) continue;
    await mkdir(absCand, { recursive: true, mode: 0o700 });
    await chmod(absCand, 0o700);
    return await realpath(absCand);
  }
  const fallback = join(tmpReal, `sfs-iso-root-${process.pid}`);
  await mkdir(fallback, { recursive: true, mode: 0o700 });
  await chmod(fallback, 0o700);
  return await realpath(fallback);
}

async function assertNoSymlinkChain(absRepo, relPosixPath) {
  const cleanRel = String(relPosixPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleanRel || cleanRel === '.' || cleanRel.split('/').includes('..')) {
    throw makeErr(400, 'INVALID_PUBLIC_DOC_PATH', `非法的公开文档相对路径：${relPosixPath}`);
  }
  const segments = cleanRel.split('/').filter(Boolean);
  let cur = absRepo;
  for (const seg of segments) {
    cur = join(cur, seg);
    const st = await lstat(cur);
    if (st.isSymbolicLink()) {
      throw makeErr(400, 'SYMLINK_FORBIDDEN', `公开文档隔离复制拒绝符号链接路径：${cleanRel}`);
    }
  }
  const finalStat = await lstat(cur);
  return { absPath: cur, stat: finalStat, relPath: segments.join('/') };
}

function hasExcludedSegment(relPosixPath, excludedSet) {
  const segments = String(relPosixPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;
    if (seg.startsWith('.')) return true;
    if (!isLast && excludedSet.has(seg.toLowerCase())) return true;
  }
  return false;
}

function isAllowedDocExtension(relPosixPath) {
  return ALLOWED_PUBLIC_DOC_EXTS.has(extname(String(relPosixPath || '')).toLowerCase());
}

async function collectMarkdownFilesInDir(absRepo, relDir, { excludedSegments, excludedPrefixes = [] } = {}) {
  const cleanDir = String(relDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleanDir) return [];
  const check = await assertNoSymlinkChain(absRepo, cleanDir).catch((err) => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });
  if (!check || !check.stat.isDirectory()) return [];

  const found = [];
  const walk = async (curAbs, curRel) => {
    const ents = await readdir(curAbs, { withFileTypes: true });
    for (const ent of ents) {
      const name = ent.name;
      const childRel = curRel ? `${curRel}/${name}` : name;
      const childAbs = join(curAbs, name);
      if (excludedPrefixes.some((pref) => childRel === pref || childRel.startsWith(`${pref}/`))) {
        continue;
      }
      if (name.startsWith('.')) continue;
      const st = await lstat(childAbs);
      if (st.isSymbolicLink()) {
        throw makeErr(400, 'SYMLINK_FORBIDDEN', `公开文档目录包含符号链接，已拒绝：${childRel}`);
      }
      if (st.isDirectory()) {
        if (excludedSegments.has(name.toLowerCase())) continue;
        await walk(childAbs, childRel);
      } else if (st.isFile() && isAllowedDocExtension(name)) {
        found.push(childRel);
      }
    }
  };
  await walk(check.absPath, cleanDir);
  return found;
}

async function resolvePublicReleaseWhitelist(absRepo) {
  const manifestPath = join(absRepo, 'public-release.json');
  let manifestStat = null;
  try {
    manifestStat = await lstat(manifestPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  if (manifestStat.isSymbolicLink()) {
    throw makeErr(400, 'SYMLINK_FORBIDDEN', 'public-release.json 不得为符号链接。');
  }
  if (!manifestStat.isFile()) return null;

  let parsed;
  try {
    parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch {
    throw makeErr(400, 'INVALID_PUBLIC_RELEASE_MANIFEST', 'public-release.json 解析失败，无法确定公开文档白名单。');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw makeErr(400, 'INVALID_PUBLIC_RELEASE_MANIFEST', 'public-release.json 内容无效。');
  }

  const repoEntries = [];
  if (Array.isArray(parsed.repos) && parsed.repos.length > 0) {
    for (const r of parsed.repos) {
      if (r && typeof r === 'object') repoEntries.push(r);
    }
  } else {
    repoEntries.push(parsed);
  }

  const candidateSet = new Set();
  const excludedPrefixes = [];

  for (const entry of repoEntries) {
    const srcBase = typeof entry.source === 'string' && entry.source.trim() && entry.source.trim() !== '.'
      ? entry.source.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      : '';
    const prefixPath = (p) => {
      const clean = String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
      if (!clean) return '';
      return srcBase && !clean.startsWith(`${srcBase}/`) ? `${srcBase}/${clean}` : clean;
    };

    const site = entry.site && typeof entry.site === 'object' ? entry.site : null;
    if (site?.target) {
      const tPref = prefixPath(site.target);
      if (tPref) excludedPrefixes.push(tPref);
    }

    const collectWhitelistEntry = async (rawItem) => {
      const norm = prefixPath(rawItem);
      if (!norm) return;
      if (norm.endsWith('/**') || norm.endsWith('/*')) {
        const baseDir = norm.replace(/\/\*\*?$/, '');
        if (!baseDir || hasExcludedSegment(`${baseDir}/x.md`, PUBLIC_RELEASE_EXCLUDED_SEGMENTS)) return;
        if (excludedPrefixes.some((pref) => baseDir === pref || baseDir.startsWith(`${pref}/`))) return;
        const files = await collectMarkdownFilesInDir(absRepo, baseDir, {
          excludedSegments: PUBLIC_RELEASE_EXCLUDED_SEGMENTS,
          excludedPrefixes,
        });
        for (const f of files) candidateSet.add(f);
        return;
      }
      if (!isAllowedDocExtension(norm) || hasExcludedSegment(norm, PUBLIC_RELEASE_EXCLUDED_SEGMENTS)) return;
      if (excludedPrefixes.some((pref) => norm === pref || norm.startsWith(`${pref}/`))) return;
      const checked = await assertNoSymlinkChain(absRepo, norm).catch((err) => {
        if (err?.code === 'ENOENT') return null;
        throw err;
      });
      if (checked?.stat?.isFile()) candidateSet.add(checked.relPath);
    };

    const allDeclared = [
      ...(Array.isArray(site?.publicReadmePaths) ? site.publicReadmePaths : []),
      ...(Array.isArray(entry.publicReadmePaths) ? entry.publicReadmePaths : []),
      ...(Array.isArray(entry.publicDocs) ? entry.publicDocs : []),
      ...(Array.isArray(entry.publicFiles) ? entry.publicFiles : []),
      ...(Array.isArray(parsed.publicDocs) ? parsed.publicDocs : []),
      ...(Array.isArray(parsed.publicFiles) ? parsed.publicFiles : []),
      ...(typeof site?.dir === 'string' && site.dir.trim() ? [`${site.dir.trim().replace(/\/+$/, '')}/**`] : []),
      ...(Array.isArray(site?.coverage?.inputs) ? site.coverage.inputs : []),
    ];
    for (const rawItem of allDeclared) {
      await collectWhitelistEntry(rawItem);
    }
  }

  return [...candidateSet].sort();
}

async function resolveFallbackPublicDocWhitelist(absRepo) {
  const candidates = new Set();

  // 1. 根目录 README.md
  const readmeCheck = await assertNoSymlinkChain(absRepo, 'README.md').catch((err) => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });
  if (readmeCheck?.stat?.isFile()) {
    candidates.add('README.md');
  }

  // 2. skills/*/SKILL.md
  const skillsDirCheck = await assertNoSymlinkChain(absRepo, 'skills').catch((err) => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });
  if (skillsDirCheck?.stat?.isDirectory()) {
    const skillDirs = await readdir(skillsDirCheck.absPath, { withFileTypes: true });
    for (const ent of skillDirs) {
      if (ent.name.startsWith('.')) continue;
      const skillRel = `skills/${ent.name}`;
      const subCheck = await assertNoSymlinkChain(absRepo, skillRel);
      if (!subCheck.stat.isDirectory()) continue;
      const skillMdCheck = await assertNoSymlinkChain(absRepo, `${skillRel}/SKILL.md`).catch((err) => {
        if (err?.code === 'ENOENT') return null;
        throw err;
      });
      if (skillMdCheck?.stat?.isFile()) {
        candidates.add(skillMdCheck.relPath);
      }
    }
  }

  // 3. 公开 docs/**/*.md（显式排除 adr/design/architecture/internal/plans/specs/superpowers/drafts/archive 与隐藏目录）
  const docsFiles = await collectMarkdownFilesInDir(absRepo, 'docs', {
    excludedSegments: FALLBACK_EXCLUDED_DOC_SEGMENTS,
  });
  for (const f of docsFiles) {
    if (extname(f).toLowerCase() === '.md') {
      candidates.add(f);
    }
  }

  return [...candidates].sort();
}

function scrubIsolatedDocContent(rawText, { absRepo, rawRepoReal, userHomeDir, extraSecrets = [] } = {}) {
  let text = String(rawText ?? '');
  const repoCandidates = [...new Set([absRepo, rawRepoReal].filter(Boolean).map((p) => resolve(p)))];
  for (const repoPath of repoCandidates) {
    const posixPath = repoPath.split(sep).join('/');
    for (const variant of new Set([repoPath, posixPath])) {
      if (variant && variant.length > 1) {
        text = text.split(variant).join('<REPO_ROOT>');
      }
    }
  }
  const homeCandidates = [...new Set([userHomeDir, homedir()].filter(Boolean).map((p) => resolve(p)))];
  for (const homePath of homeCandidates) {
    const posixHome = homePath.split(sep).join('/');
    for (const variant of new Set([homePath, posixHome])) {
      if (variant && variant.length > 1) {
        text = text.split(variant).join('<HOME>');
      }
    }
  }
  text = sanitizePublicText(text);
  text = maskSensitiveLiterals(text, { extraSecrets, endpointTier: 'public' });
  return text;
}

function detectRepoHasWebUi(absRepo) {
  const webMarkers = [
    'index.html',
    join('public', 'index.html'),
    join('src', 'ui'),
    'vite.config.js',
    'vite.config.mjs',
    'vite.config.ts',
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
  ];
  return webMarkers.some((rel) => existsSync(join(absRepo, rel)));
}

function buildIsolatedUsabilityPrompt({ mode, cleanUrl, productForm, taskBrief, exposedFiles }) {
  const briefLine = taskBrief ? [`走查目标：${String(taskBrief).trim().slice(0, 600)}`] : [];
  if (mode === 'blindwalk_zero_prior') {
    return [
      '你正在物理隔离的无先验工作目录中执行【零先验用户体验盲测】，严禁读取项目源码、仓外运行态或内部架构文档。',
      ...(cleanUrl ? [`本地预览地址：${cleanUrl}`] : []),
      ...briefLine,
      '请记录每一步点击前预期与点击后真实感知差异，按 P0/P1/P2 分级汇总发现并给出真实裁决。',
    ].join('\n\n');
  }

  if (productForm === 'cli_or_skill') {
    return [
      '你正在物理隔离的工作目录中执行【命令行与技能公开文档可用性走查（doc_usability）】，仅可参照当前隔离目录内已提供的公开文档与技能说明书（如 README.md、SKILL.md、公开 docs），严禁读取项目源码、内部设计文档、仓外运行态或历史对话。',
      ...(exposedFiles.length > 0 ? [`当前隔离目录可用公开文档（共 ${exposedFiles.length} 份）：${exposedFiles.join('、')}`] : []),
      ...briefLine,
      '当前产品为纯 CLI / Skill 形态（无 Web UI 预览地址），无需且不强求浏览器页面点击；请完全站在首次接触该工具的外部用户视角，检查安装前置条件、命令/参数示例、技能触发边界、排障说明是否存在缺失、歧义或断层，按 P0/P1/P2 分级汇总发现并给出真实裁决。',
      '【重要边界声明】本评测仅核验公开文档与技能说明可用性，不得替代 A 类界面零先验用户体验盲测。',
    ].join('\n\n');
  }

  return [
    '你正在物理隔离的工作目录中执行【照文档可用性验证（doc_usability）】，仅可参照当前隔离目录中的公开使用说明在浏览器实操，严禁读取项目源码、内部设计文档、仓外运行态或历史对话。',
    ...(cleanUrl ? [`本地预览地址：${cleanUrl}`] : []),
    ...(exposedFiles.length > 0 ? [`当前隔离目录可用公开文档（共 ${exposedFiles.length} 份）：${exposedFiles.join('、')}`] : []),
    ...briefLine,
    '请严格对照公开使用说明执行操作，记录每一步点击前预期与点击后真实感知差异，按 P0/P1/P2 分级汇总发现并给出真实裁决。',
    '【重要边界声明】本评测仅核验公开文档可用性，不得替代 A 类界面零先验用户体验盲测。',
  ].join('\n\n');
}

/**
 * 创建服务端托管的物理隔离评测工作区（0700 独立父目录 + TTL 回收 + 仅下发 isolatedToken）。
 */
export async function prepareIsolatedUsabilityWorkspace({
  repoReal,
  repoId = null,
  mode = 'blindwalk_zero_prior',
  previewUrl = '',
  taskBrief = '',
  runtimeBaseDir = null,
  homeDir = null,
  registeredRepoRoots = [],
  hasWebUi = null,
  extraSecrets = [],
  ttlMs = DEFAULT_ISOLATED_TTL_MS,
} = {}) {
  await cleanupExpiredIsolatedUsabilityEntries();

  const cleanMode = normalizeMode(mode);
  const cleanUrl = String(previewUrl || '').trim();
  if (cleanUrl && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{2,5})?(?:\/[^\s]*)?$/i.test(cleanUrl)) {
    throw makeErr(400, 'INVALID_PREVIEW_URL', '仅允许传入本地回环预览地址（http://127.0.0.1:<port> 或 localhost）。');
  }

  const rawRepoResolved = resolve(repoReal);
  const absRepo = await realpath(rawRepoResolved).catch(() => rawRepoResolved);
  const forbiddenRoots = [
    absRepo,
    rawRepoResolved,
    ...(Array.isArray(registeredRepoRoots) ? registeredRepoRoots : []),
    ...(runtimeBaseDir ? [runtimeBaseDir] : []),
  ];

  const parentDir = await resolveDedicatedIsolatedParentDir({
    runtimeBaseDir,
    forbiddenRoots,
  });
  const isolatedDir = await mkdtemp(join(parentDir, `iso-${cleanMode}-`));
  await chmod(isolatedDir, 0o700);
  const isolatedDirReal = await realpath(isolatedDir);

  let guideSha256 = null;
  const exposedFiles = [];
  let whitelistSource = 'none';

  try {
    if (cleanMode === 'doc_usability') {
      const fromManifest = await resolvePublicReleaseWhitelist(absRepo);
      let candidateRelPaths;
      if (fromManifest !== null) {
        whitelistSource = 'public-release.json';
        candidateRelPaths = fromManifest;
      } else {
        whitelistSource = 'fallback_readme_skills_docs';
        candidateRelPaths = await resolveFallbackPublicDocWhitelist(absRepo);
      }

      if (candidateRelPaths.length > MAX_ISOLATED_EXPOSED_FILES) {
        throw makeErr(
          400,
          'ISOLATED_DOCS_FILE_COUNT_EXCEEDED',
          `公开文档数量超出隔离评测上限（实际 ${candidateRelPaths.length} 个，上限 ${MAX_ISOLATED_EXPOSED_FILES} 个），已整体拒绝启动，不作静默截断。`,
        );
      }

      const manifestDigestEntries = [];
      let rawTotalBytes = 0;
      const verifiedEntries = [];

      // 快速预扫：先做符号链接链与单文件/总 raw 体积 fail-fast，避免对注定超限的大文件浪费脱敏耗时
      for (const relPath of candidateRelPaths) {
        const checked = await assertNoSymlinkChain(absRepo, relPath);
        if (!checked.stat.isFile()) continue;
        if (checked.stat.size > MAX_ISOLATED_SINGLE_FILE_BYTES) {
          throw makeErr(
            400,
            'ISOLATED_DOCS_SINGLE_FILE_TOO_LARGE',
            `公开文档 ${relPath} 体积超出单文件上限（${checked.stat.size} 字节 > ${MAX_ISOLATED_SINGLE_FILE_BYTES} 字节），已整体拒绝启动，不作静默截断。`,
          );
        }
        rawTotalBytes += checked.stat.size;
        if (rawTotalBytes > MAX_ISOLATED_TOTAL_BYTES) {
          throw makeErr(
            400,
            'ISOLATED_DOCS_TOTAL_SIZE_EXCEEDED',
            `公开文档总体积超出隔离评测上限（已达 ${rawTotalBytes} 字节 > ${MAX_ISOLATED_TOTAL_BYTES} 字节），已整体拒绝启动，不作静默截断。`,
          );
        }
        verifiedEntries.push({ relPath, checked });
      }

      let totalBytes = 0;
      const userHomeDir = typeof homeDir === 'string' && homeDir.trim() ? homeDir.trim() : homedir();

      for (const { relPath, checked } of verifiedEntries) {
        const rawContent = await readFile(checked.absPath, 'utf8');
        const scrubbed = scrubIsolatedDocContent(rawContent, {
          absRepo,
          rawRepoReal: rawRepoResolved,
          userHomeDir,
          extraSecrets,
        });
        const buf = Buffer.from(scrubbed, 'utf8');
        if (buf.length > MAX_ISOLATED_SINGLE_FILE_BYTES) {
          throw makeErr(
            400,
            'ISOLATED_DOCS_SINGLE_FILE_TOO_LARGE',
            `公开文档 ${relPath} 脱敏后体积超出单文件上限（${buf.length} 字节 > ${MAX_ISOLATED_SINGLE_FILE_BYTES} 字节），已整体拒绝启动，不作静默截断。`,
          );
        }
        totalBytes += buf.length;
        if (totalBytes > MAX_ISOLATED_TOTAL_BYTES) {
          throw makeErr(
            400,
            'ISOLATED_DOCS_TOTAL_SIZE_EXCEEDED',
            `公开文档总体积超出隔离评测上限（已达 ${totalBytes} 字节 > ${MAX_ISOLATED_TOTAL_BYTES} 字节），已整体拒绝启动，不作静默截断。`,
          );
        }
        const destPath = join(isolatedDirReal, relPath);
        await mkdir(dirname(destPath), { recursive: true, mode: 0o700 });
        await writeFile(destPath, buf);
        const fileSha256 = createHash('sha256').update(buf).digest('hex');
        exposedFiles.push(relPath);
        manifestDigestEntries.push({ relPath, sha256: fileSha256 });
      }

      if (manifestDigestEntries.length > 0) {
        manifestDigestEntries.sort((a, b) => (a.relPath < b.relPath ? -1 : (a.relPath > b.relPath ? 1 : 0)));
        const digestPayload = manifestDigestEntries.map((m) => `${m.relPath}:${m.sha256}`).join('\n');
        guideSha256 = createHash('sha256').update(digestPayload, 'utf8').digest('hex');
      }
    }
  } catch (err) {
    await safeRemoveTree(isolatedDirReal);
    throw err;
  }

  const repoHasWebUi = typeof hasWebUi === 'boolean' ? hasWebUi : detectRepoHasWebUi(absRepo);
  const productForm = cleanUrl ? 'web_ui' : (repoHasWebUi ? 'web_ui_no_preview' : 'cli_or_skill');
  const prompt = buildIsolatedUsabilityPrompt({
    mode: cleanMode,
    cleanUrl,
    productForm,
    taskBrief,
    exposedFiles,
  });

  const nowMs = Date.now();
  const safeTtlMs = Math.max(1000, Number(ttlMs) || DEFAULT_ISOLATED_TTL_MS);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + safeTtlMs).toISOString();
  const isolatedToken = `iso-${nowMs.toString(36)}-${randomBytes(16).toString('hex')}`;

  isolatedUsabilityRegistry.set(isolatedToken, {
    isolatedToken,
    isolatedDirReal,
    repoId: repoId ? String(repoId).trim().slice(0, 160) : null,
    repoRootReal: absRepo,
    mode: cleanMode,
    whitelistSource,
    productForm,
    exposedFiles: [...exposedFiles],
    guideSha256,
    sessionId: null,
    runId: null,
    isolationLevel: null,
    sandboxTier: null,
    isolationViolated: false,
    violationReason: null,
    violationTarget: null,
    createdAt,
    expiresAt,
  });

  // 严禁向前端暴露 isolatedWorkDir 绝对路径，也不再返回 addDirs
  return {
    ok: true,
    mode: cleanMode,
    isolatedToken,
    whitelistSource,
    productForm,
    exposedFiles,
    sourceCodeIsolated: true,
    guideSha256,
    expiresAt,
    prompt,
  };
}

export async function recordIsolatedUsabilityRun({
  repoReal,
  isolatedToken = null,
  sessionId = null,
  runId = null,
  verdict = null,
  p0Count = 0,
  p1Count = 0,
  summary = '',
  skillMdSha256 = null,
  uiSourceDigest = null,
  hitlConfirmed = false,
} = {}) {
  if (hitlConfirmed !== true) {
    throw makeErr(400, 'HITL_CONFIRMATION_REQUIRED', '写入仓内测试运行收据需要人工确认（hitlConfirmed: true）。');
  }

  const cleanToken = typeof isolatedToken === 'string' ? isolatedToken.trim() : '';
  const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  const cleanRunId = typeof runId === 'string' ? runId.trim() : '';
  if (!cleanToken || !cleanSessionId || !cleanRunId) {
    throw makeErr(
      400,
      'ISOLATED_RUN_BINDING_REQUIRED',
      '归档隔离评测收据必须提供有效的 isolatedToken、sessionId 与 runId 三元绑定凭据，拒绝孤立自填。',
    );
  }

  const cleanVerdict = typeof verdict === 'string' ? verdict.trim().toUpperCase() : '';
  if (!cleanVerdict) {
    throw makeErr(400, 'VERDICT_REQUIRED', '必须显式指定评测裁决（verdict 为必填项，禁止默认 PASS 兜底）。');
  }
  if (!VALID_VERDICTS.has(cleanVerdict)) {
    throw makeErr(400, 'INVALID_VERDICT', `无效的评测裁决："${cleanVerdict}"。`);
  }

  const regEntry = getIsolatedUsabilityEntry(cleanToken);
  if (!regEntry) {
    throw makeErr(409, 'ISOLATED_TOKEN_INVALID_OR_EXPIRED', '隔离评测令牌无效或已过期，拒绝归档。');
  }

  const absRepo = await realpath(resolve(repoReal)).catch(() => resolve(repoReal));
  if (resolve(regEntry.repoRootReal) !== resolve(absRepo)) {
    throw makeErr(409, 'ISOLATED_REPO_MISMATCH', '隔离评测令牌归属仓库与当前仓库不一致，拒绝归档。');
  }
  if (!regEntry.sessionId || !regEntry.runId || regEntry.sessionId !== cleanSessionId || regEntry.runId !== cleanRunId) {
    throw makeErr(
      409,
      'ISOLATED_RUN_BINDING_MISMATCH',
      '提交的 sessionId / runId 与服务端托管的隔离评测会话绑定不一致，拒绝归档。',
    );
  }

  if (regEntry.isolationViolated === true) {
    throw makeErr(
      409,
      'ISOLATION_VIOLATED',
      '该隔离评测会话已发生越界访问熔断（isolationViolated=true），服务端硬拦截归档至 sft-runs.json。',
    );
  }

  const effectiveIsolationLevel = regEntry.isolationLevel || 'cwd_only';
  const effectiveSandboxTier = regEntry.sandboxTier || 'none';
  if (effectiveIsolationLevel !== 'os_sandbox_read_deny' && cleanVerdict === 'PASS') {
    throw makeErr(
      409,
      'ISOLATION_LEVEL_DEGRADED',
      `当前隔离会话隔离等级已降级为 ${effectiveIsolationLevel}（未启用 OS 级读拒止），服务端硬拦截写入 PASS；仅允许登记 CONDITIONAL_PASS、INCONCLUSIVE 或 FAIL。`,
    );
  }

  const p0 = Math.max(0, Number(p0Count) || 0);
  const p1 = Math.max(0, Number(p1Count) || 0);
  if (cleanVerdict === 'PASS' && (p0 > 0 || p1 > 0)) {
    throw makeErr(409, 'PASS_WITH_OPEN_FINDINGS', '存在未清零的 P0 或 P1 发现时禁止登记为 PASS。');
  }

  const cleanMode = regEntry.mode;
  const tokenDigest = createHash('sha256').update(cleanToken, 'utf8').digest('hex');
  const relPath = 'artifacts/tests/sft-runs.json';
  const entry = {
    runId: regEntry.runId,
    sessionId: regEntry.sessionId,
    mode: cleanMode,
    layer: cleanMode === 'blindwalk_zero_prior' ? 'ux-cognitive' : 'doc-usability',
    coverageClass: 'indirect',
    verdict: cleanVerdict,
    isolationLevel: effectiveIsolationLevel,
    sandboxTier: effectiveSandboxTier,
    isolationViolated: false,
    productForm: regEntry.productForm || null,
    p0Count: p0,
    p1Count: p1,
    summary: String(summary || '').trim().slice(0, 600),
    bindings: {
      isolatedTokenDigest: tokenDigest,
      ...(skillMdSha256 ? { skillMdSha256: String(skillMdSha256).slice(0, 64) } : {}),
      ...(uiSourceDigest ? { uiSourceDigest: String(uiSourceDigest).slice(0, 64) } : {}),
      ...(regEntry.guideSha256 ? { guideSha256: regEntry.guideSha256 } : {}),
    },
    recordedAt: new Date().toISOString(),
  };

  await defaultWriteLeaseManager.withWriteLease(
    absRepo,
    async () => {
      const fullPath = join(absRepo, relPath);
      let doc = { schemaVersion: 1, runs: [] };
      if (existsSync(fullPath)) {
        try {
          const parsed = JSON.parse(await readFile(fullPath, 'utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            doc = { ...parsed, runs: Array.isArray(parsed.runs) ? [...parsed.runs] : [] };
          }
        } catch {}
      }
      doc.runs.push(entry);
      await mkdir(join(absRepo, 'artifacts', 'tests'), { recursive: true });
      await writeFileAtomic(absRepo, relPath, `${JSON.stringify(doc, null, 2)}\n`);
    },
    { owner: 'blindwalk:record-run' },
  );

  return { ok: true, relPath, entry };
}
