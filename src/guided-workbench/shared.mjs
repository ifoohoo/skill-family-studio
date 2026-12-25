// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 引导式工作台底层共享常量、路径安全守卫、草稿沙箱与受控进程执行器。

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { resolveContained } from 'skill-family-harness-node';
import { sanitizePublicText } from '../markdown-render.mjs';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';

export const WORKBENCH_SLICE_COLUMNS = Object.freeze([
  Object.freeze({ id: 'story_req', title: '诉求与故事', description: '原始需求与用户故事角色/行动/价值定义' }),
  Object.freeze({ id: 'scenario_design', title: '场景与设计', description: 'GWT 验收场景与架构设计规格' }),
  Object.freeze({ id: 'impl_skill', title: '实现与技能', description: '代码实现模块与 SKILL.md 技能指令' }),
  Object.freeze({ id: 'test_receipt', title: '测试与收据', description: '单测/集成测试/Web E2E 与 sft 运行收据' }),
  Object.freeze({ id: 'review_lock', title: '独立审阅锁', description: '独立审阅 SHA-256 核销与版本锁同步状态' }),
]);

export const WORKBENCH_SLICE_STATES = Object.freeze({
  planned: { id: 'planned', label: '规划中', dot: '⚪', tone: 'zinc' },
  in_progress: { id: 'in_progress', label: '进行中', dot: '🔵', tone: 'indigo' },
  pending_review: { id: 'pending_review', label: '待复审', dot: '🟣', tone: 'purple' },
  verified: { id: 'verified', label: '🟢 已核验', dot: '🟢', tone: 'emerald' },
  needs_sync: { id: 'needs_sync', label: '🟠 待增量同步', dot: '🟠', tone: 'amber' },
});

export const ALLOWED_STAGE_ACTIONS = Object.freeze({
  artifact_validate: Object.freeze({
    id: 'artifact_validate',
    title: '图谱与链接确定性校验 (artifact-graph validate)',
    description: '对当前项目执行结构化制品图谱扫描、Frontmatter 与代码注解核验。',
    kind: 'cli',
    mutatesWorkspace: false,
  }),
  version_lock_refresh: Object.freeze({
    id: 'version_lock_refresh',
    title: '刷新追溯版本锁 (version-lock refresh)',
    description: '基于当前工作区内容安全刷新 artifacts/traceability-version-lock.json 摘要锁。',
    kind: 'cli',
    mutatesWorkspace: true,
  }),
  semantic_triage: Object.freeze({
    id: 'semantic_triage',
    title: '语义变更分流体检 (semantic triage)',
    description: '区分纯润色（免重审刷锁）与实质语义/结构变更（需增量同步下游）。',
    kind: 'api',
    mutatesWorkspace: false,
  }),
  sft_validate_plan: Object.freeze({
    id: 'sft_validate_plan',
    title: '校验测试方案与执行收据 (sft-test-plan / sft-runs)',
    description: '核验测试设计方案与 sft-runs.json 证据文件实时 SHA-256 一致性。',
    kind: 'api',
    mutatesWorkspace: false,
  }),
  sop_reverse_preview: Object.freeze({
    id: 'sop_reverse_preview',
    title: 'SOP 草稿逆推预演 (sop-reverse scan + validate)',
    description: '在隔离临时沙箱中将对话或 SOP 草稿逆推为需求、故事与 GWT 场景候选。',
    kind: 'cli',
    mutatesWorkspace: false,
  }),
  dsh_headless_trial: Object.freeze({
    id: 'dsh_headless_trial',
    title: '无头隔离沙箱最小样例试跑（DeepSeek Harness）',
    description: '在禁网临时沙箱运行受控样例试跑并封存 SessionTraceBundle 证据链。',
    kind: 'api',
    mutatesWorkspace: false,
  }),
  foundation_core_check: Object.freeze({
    id: 'foundation_core_check',
    title: 'Foundation 闭世界核验 (coreCheck)',
    description: '只读核验闭世界文件登记表与受管文件摘要锁一致性。',
    kind: 'api',
    mutatesWorkspace: false,
  }),
  project_synth: Object.freeze({
    id: 'project_synth',
    title: '同步生成受管工程配置 (pnpm run synth)',
    description: '在 L2 单仓写租约下执行 projen synth 同步受管配置文件。',
    kind: 'cli',
    mutatesWorkspace: true,
  }),
  foundation_relock: Object.freeze({
    id: 'foundation_relock',
    title: '刷新受管文件摘要锁 (Foundation relock)',
    description: '在 L2 单仓写租约下重新锁定 skill-family.managed-file-lock.json。',
    kind: 'api',
    mutatesWorkspace: true,
  }),
  deps_install_controlled: Object.freeze({
    id: 'deps_install_controlled',
    title: '受控安装/同步项目依赖 (pnpm/npm install)',
    description: '经人工显式确认后持 L2 写租约安装或同步项目依赖（透传本机代理）。',
    kind: 'cli',
    mutatesWorkspace: true,
    requiresHitl: true,
  }),
  public_package_build: Object.freeze({
    id: 'public_package_build',
    title: '构建公开包与多宿主投影 (pnpm run build)',
    description: '在 L2 单仓写租约下执行项目声明的 build 脚本。',
    kind: 'cli',
    mutatesWorkspace: true,
  }),
  docs_site_check: Object.freeze({
    id: 'docs_site_check',
    title: '公开文档站只读门禁检查 (doc-render check)',
    description: '在隔离临时目录校验公开文档站配置、版面与过时限制词（零外部写入）。',
    kind: 'cli',
    mutatesWorkspace: false,
  }),
  docs_site_refresh_lock: Object.freeze({
    id: 'docs_site_refresh_lock',
    title: '刷新公开文档站覆盖锁 (refresh-coverage)',
    description: '经人工二次确认后持 L2 写租约刷新 site-coverage-lock.json。',
    kind: 'cli',
    mutatesWorkspace: true,
    requiresHitl: true,
  }),
  skill_family_audit: Object.freeze({
    id: 'skill_family_audit',
    title: '独立规范符合性审计 (skill-family-audit)',
    description: '调用本机已安装的 skill-family-audit 执行只读符合性或发布门禁审计。',
    kind: 'cli',
    mutatesWorkspace: false,
  }),
});

export const WORKBENCH_SANDBOX_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.worktrees',
  '.tmp',
  '.cache',
  '.skill-family-studio',
  '.runs',
  '_archives',
  '_worktrees',
  '_runs',
]);

export function redactAbsoluteRepoPaths(text, repoReal = '', extraPaths = []) {
  let out = String(text ?? '');
  const targets = [repoReal, ...(Array.isArray(extraPaths) ? extraPaths : [extraPaths])].filter(Boolean);
  for (const rawTarget of targets) {
    const strTarget = String(rawTarget);
    const normReal = strTarget.replace(/\\/g, '/');
    const resolved = resolve(strTarget).replace(/\\/g, '/');
    for (const candidate of [strTarget, normReal, resolved]) {
      if (candidate && candidate.length > 1) {
        out = out.split(candidate).join('.');
      }
    }
  }
  return sanitizePublicText(out);
}

export function sanitizeProfileCheckReport(rawReport, repoReal = '', extraPaths = []) {
  const sanitizeEntries = arr => (Array.isArray(arr) ? arr : []).map(item => ({
    ...(item && typeof item === 'object' ? item : {}),
    ...(item?.path !== undefined ? { path: redactAbsoluteRepoPaths(item.path, repoReal, extraPaths) } : {}),
    ...(item?.message !== undefined ? { message: redactAbsoluteRepoPaths(item.message, repoReal, extraPaths) } : {}),
  }));
  return {
    ...(rawReport && typeof rawReport === 'object' ? rawReport : {}),
    root: '.',
    errors: sanitizeEntries(rawReport?.errors),
    warnings: sanitizeEntries(rawReport?.warnings),
  };
}

export async function resolveWorkbenchOverlayDir(draftFilesOverlayDir, { createIfMissing = false } = {}) {
  if (typeof draftFilesOverlayDir !== 'string' || !draftFilesOverlayDir.trim()) {
    return null;
  }
  const abs = resolve(draftFilesOverlayDir.trim());
  let st = null;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error(`无法安全访问草稿叠加目录：${err?.message || abs}`), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
  }
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Object.assign(new Error('草稿叠加目录不能为符号链接或非目录路径。'), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    return realpath(abs);
  }
  if (!createIfMissing) return null;
  // 创建前检查已存在祖先段不含软链（跳过系统级 /tmp、/var 根目录别名）
  let parentCursor = dirname(abs);
  while (parentCursor && parentCursor !== dirname(parentCursor)) {
    try {
      const pSt = await lstat(parentCursor);
      if (pSt.isSymbolicLink()) {
        const realP = await realpath(parentCursor);
        if (realP !== parentCursor && !parentCursor.startsWith('/tmp') && !parentCursor.startsWith('/var')) {
          throw Object.assign(new Error(`草稿叠加目录祖先包含符号链接：${parentCursor}`), {
            statusCode: 400,
            code: 'SYMLINK_FORBIDDEN',
          });
        }
      }
      break;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        parentCursor = dirname(parentCursor);
        continue;
      }
      throw err;
    }
  }
  await mkdir(abs, { recursive: true });
  return realpath(abs);
}

export async function copyTreeRejectingSymlinks(srcDir, destDir) {
  const entries = await readdir(srcDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (WORKBENCH_SANDBOX_SKIP_DIRS.has(ent.name) || ent.name === '.DS_Store') continue;
    const srcPath = join(srcDir, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`沙箱合并拒绝符号链接文件：${ent.name}`), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    const destPath = join(destDir, ent.name);
    if (st.isDirectory()) {
      await mkdir(destPath, { recursive: true });
      await copyTreeRejectingSymlinks(srcPath, destPath);
    } else if (st.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

export async function prepareWorkbenchDraftSandbox(repoReal, overlayReal) {
  const sandboxContainer = await realpath(await mkdtemp(join(tmpdir(), 'sfs-wb-draft-')));
  const sandboxWorkDir = join(sandboxContainer, basename(repoReal) || 'repo');
  try {
    await mkdir(sandboxWorkDir, { recursive: true });
    await copyTreeRejectingSymlinks(repoReal, sandboxWorkDir);
    if (overlayReal) {
      await copyTreeRejectingSymlinks(overlayReal, sandboxWorkDir);
    }
    const nmSrc = join(repoReal, 'node_modules');
    const nmDest = join(sandboxWorkDir, 'node_modules');
    if (existsSync(nmSrc) && !existsSync(nmDest)) {
      const nmReal = await realpath(nmSrc).catch(() => null);
      if (nmReal) {
        await symlink(nmReal, nmDest, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
      }
    }
    return {
      sandboxContainer,
      sandboxWorkDir,
      cleanup: () => rm(sandboxContainer, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(sandboxContainer, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export function sanitizeSafeSegment(raw, fallback) {
  const s = String(raw ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s || s === '.' || s === '..') return fallback;
  return s.slice(0, 64);
}

export function normalizeRelPath(raw) {
  return String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export async function isRegularNonSymlink(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function isContainedNonSymlinkFile(repoReal, relPath) {
  const clean = normalizeRelPath(relPath);
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return false;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function hasNonSymlinkGitRoot(repoReal) {
  if (!repoReal) return false;
  try {
    const st = await lstat(join(repoReal, '.git'));
    return !st.isSymbolicLink() && (st.isDirectory() || st.isFile());
  } catch {
    return false;
  }
}

const execFileAsync = promisify(execFile);

export async function hasDirtyArtifactGraphConfigInGit(repoReal) {
  if (!repoReal) return false;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['status', '--porcelain', '--', 'artifact-graph.config.yaml'],
      {
        cwd: repoReal,
        env: buildStudioChildEnv({ PATH: process.env.PATH || '', HOME: process.env.HOME || '', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }),
        timeout: 3000,
        maxBuffer: 64 * 1024,
      },
    );
    return String(stdout || '').trim().length > 0;
  } catch {
    return false;
  }
}

export async function resolveVersionLockRefreshArgs(
  repoReal,
  {
    lockPath = 'artifacts/traceability-version-lock.json',
    rootFlagValue = '.',
    removeOrphans = false,
    refreshAll = false,
  } = {},
) {
  let modeFlags;
  if (refreshAll === true) {
    modeFlags = ['--all'];
  } else {
    const [hasLock, hasGit] = await Promise.all([
      isContainedNonSymlinkFile(repoReal, lockPath),
      hasNonSymlinkGitRoot(repoReal),
    ]);
    const dirtyConfig = hasLock && hasGit ? await hasDirtyArtifactGraphConfigInGit(repoReal) : false;
    modeFlags = hasLock && hasGit && !dirtyConfig ? ['--changed-only', '--worktree'] : ['--all'];
  }
  const orphanFlags = removeOrphans === true ? ['--remove-orphans'] : [];
  return ['version-lock', 'refresh', ...modeFlags, ...orphanFlags, '--root', rootFlagValue];
}

export async function assertNoSymlinkAncestors(repoReal, relPath) {
  const abs = await resolveContained(repoReal, relPath);
  let cur = dirname(abs);
  while (cur !== repoReal && cur.length > repoReal.length) {
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink() || (await realpath(cur)) !== cur) {
        throw new Error(`路径包含符号链接祖先目录（${relPath}），已拒绝写入。`);
      }
      break;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        cur = dirname(cur);
        continue;
      }
      throw err;
    }
  }
  return abs;
}

export async function resolveStreamingProcessRunner() {
  try {
    const pkgDriver = await import('skill-family-execution-driver');
    if (typeof pkgDriver?.spawnBoundedCliProcess === 'function') return pkgDriver.spawnBoundedCliProcess;
  } catch {}
  try {
    const localSrc = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
    if (await isRegularNonSymlink(localSrc)) {
      const localDriver = await import(pathToFileURL(localSrc).href);
      if (typeof localDriver?.spawnBoundedCliProcess === 'function') return localDriver.spawnBoundedCliProcess;
    }
  } catch {}
  return function runBoundedFallback({ command, args, cwd, env, timeoutMs = 60000, onStdoutChunk = null, onStderrChunk = null }) {
    return new Promise((resolveProc, rejectProc) => {
      const child = spawn(command, args, { cwd, env: buildStudioChildEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
      const outDec = new StringDecoder('utf8');
      const errDec = new StringDecoder('utf8');
      const streamOutDec = typeof onStdoutChunk === 'function' ? new StringDecoder('utf8') : null;
      const streamErrDec = typeof onStderrChunk === 'function' ? new StringDecoder('utf8') : null;
      let stdoutText = '';
      let stderrText = '';
      let timedOut = false;
      let killTimer = null;
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGTERM'); } catch {}
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
        }, 2000);
        killTimer.unref?.();
      }, timeoutMs);
      timer.unref?.();
      child.stdout.on('data', chunk => {
        if (Buffer.byteLength(stdoutText, 'utf8') < 2 * 1024 * 1024) stdoutText += outDec.write(chunk);
        if (streamOutDec) {
          const t = streamOutDec.write(chunk);
          if (t) { try { onStdoutChunk(t); } catch {} }
        }
      });
      child.stderr.on('data', chunk => {
        if (Buffer.byteLength(stderrText, 'utf8') < 512 * 1024) stderrText += errDec.write(chunk);
        if (streamErrDec) {
          const t = streamErrDec.write(chunk);
          if (t) { try { onStderrChunk(t); } catch {} }
        }
      });
      child.on('error', err => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); rejectProc(err); });
      child.on('close', code => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        if (streamOutDec) {
          const tail = streamOutDec.end();
          if (tail) { try { onStdoutChunk(tail); } catch {} }
        }
        if (streamErrDec) {
          const tail = streamErrDec.end();
          if (tail) { try { onStderrChunk(tail); } catch {} }
        }
        stdoutText += outDec.end();
        stderrText += errDec.end();
        resolveProc({ exitCode: typeof code === 'number' ? code : (timedOut ? 124 : 1), timedOut, stdoutText, stderrText });
      });
    });
  };
}

export function maskWorkbenchValueDeep(val, extraSecrets = [], seen = new Set()) {
  if (typeof val === 'string') {
    return extraSecrets.length > 0 ? maskSensitiveLiterals(val, { extraSecrets }) : val;
  }
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  if (Array.isArray(val)) return val.map(v => maskWorkbenchValueDeep(v, extraSecrets, seen));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = maskWorkbenchValueDeep(v, extraSecrets, seen);
  }
  return out;
}
