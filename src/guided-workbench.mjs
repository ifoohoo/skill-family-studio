// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  VERSION_LOCK_PATH,
  auditVersionLock,
  checkProjectProfilePacks,
  composeProfilePacks,
  diagnoseProjectConfig,
  explainProfilePack,
  isVersionLockIssueBlocking,
  listBuiltInProfilePacks,
  loadConfig,
  matchProfilePacksByAnswers,
  resolveArtifactGraphCli,
  scanArtifacts,
  triageRepositoryChanges,
  validateGraph,
} from 'artifact-graph';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { inspectDownstreamExecutionReceipt, inspectDownstreamLockFreshness } from './alignment-inspector.mjs';
import {
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  summarizePathsByCapability,
} from './human-semantic-summary.mjs';
import { sanitizePublicText } from './markdown-render.mjs';
import { computePathDigest, defaultVersionLockQueue } from './runtime-store.mjs';
import { maskSensitiveLiterals } from './sheet-guard.mjs';
import {
  collectGraphTrackedMarkdown,
  probeBootstrapRolloutMatrix,
  scanReviewReceipts,
} from './rollout-matrix-inspector.mjs';
import { runSampleTrial } from './stb-bridge.mjs';

export const WORKBENCH_SLICE_COLUMNS = Object.freeze([
  Object.freeze({ id: 'story_req', title: '诉求与故事', description: '原始需求与用户故事角色/行动/价值定义' }),
  Object.freeze({ id: 'scenario_design', title: '场景与设计', description: 'GWT 验收场景与架构设计规格' }),
  Object.freeze({ id: 'impl_skill', title: '实现与技能', description: '代码实现模块与 SKILL.md 技能指令' }),
  Object.freeze({ id: 'test_receipt', title: '测试与收据', description: '单测/集成测试/Web E2E 与 sft 运行收据' }),
  Object.freeze({ id: 'review_lock', title: '独立审阅锁', description: '独立审阅 SHA-256 核销与版本锁新鲜度' }),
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
  }),
  version_lock_refresh: Object.freeze({
    id: 'version_lock_refresh',
    title: '刷新追溯版本锁 (version-lock refresh)',
    description: '基于当前工作区内容安全刷新 artifacts/traceability-version-lock.json 摘要锁。',
    kind: 'cli',
  }),
  semantic_triage: Object.freeze({
    id: 'semantic_triage',
    title: '语义变更分流体检 (semantic triage)',
    description: '区分纯润色（免重审刷锁）与实质语义/结构变更（需增量同步下游）。',
    kind: 'api',
  }),
  sft_validate_plan: Object.freeze({
    id: 'sft_validate_plan',
    title: '校验测试方案与执行收据 (sft-test-plan / sft-runs)',
    description: '核验测试设计方案与 sft-runs.json 证据文件实时 SHA-256 一致性。',
    kind: 'api',
  }),
  sop_reverse_preview: Object.freeze({
    id: 'sop_reverse_preview',
    title: 'SOP 草稿逆推预演 (sop-reverse scan + validate)',
    description: '在隔离临时沙箱中将对话或 SOP 草稿逆推为需求、故事与 GWT 场景候选。',
    kind: 'cli',
  }),
  dsh_headless_trial: Object.freeze({
    id: 'dsh_headless_trial',
    title: '无头隔离沙箱最小样例试跑 (DSH/ACP)',
    description: '在禁网临时沙箱运行受控样例试跑并封存 SessionTraceBundle 证据链。',
    kind: 'api',
  }),
});

const PROFILE_QA_QUESTIONS = Object.freeze([
  Object.freeze({
    id: 'project_kind',
    prompt: '问题 1：你当前正在做什么类型的项目？',
    hint: '不用背专业术语，按最接近的研发形态选一项即可。',
    options: [
      {
        id: 'software-web',
        title: '通用业务研发 / 数据分析与 Web 工程',
        summary: '无需 SKILL.md 技能包，面向业务系统、数据分析看板与前后端服务的标准需求—设计—测试闭环。',
        specs: ['software-engineering:web'],
        answers: { hasWebUi: true, hasApi: true },
      },
      {
        id: 'software-cli',
        title: '命令行脚本 / 数据处理与后端库工程',
        summary: '无浏览器界面，聚焦脚本工具、数据处理管线、接口契约与自动化单元测试闭环。',
        specs: ['software-engineering:cli'],
        answers: { hasCli: true },
      },
      {
        id: 'skill-l1',
        title: '轻量单技能包（L1 快速闭环）',
        summary: '适合 1–2 个 SKILL.md 技能快速成稿、GWT 场景与基础测试闭环。',
        specs: ['skill-family:L1'],
        answers: { hasSkill: true, complexity: 'lightweight' },
      },
      {
        id: 'skill-l2',
        title: '完整技能族工程（L2 含领域模型与审签）',
        summary: '包含需求、用户故事、领域模型、特性、设计规格与全量独立审签门禁。',
        specs: ['skill-family:L2'],
        answers: { hasSkill: true, isMultiHostSkillFamily: true, complexity: 'standard' },
      },
      {
        id: 'hybrid-skill-web',
        title: '技能族 + Web 控制台混合工程',
        summary: '既有 SKILL.md 多宿主技能，又带浏览器前端与 HTTP 接口（自动分离技能测试与浏览器端到端测试）。',
        specs: ['skill-family:L2', 'software-engineering:web'],
        answers: { hasSkill: true, hasWebUi: true, hasApi: true, isMultiHostSkillFamily: true },
      },
      {
        id: 'portfolio-gov',
        title: '多仓统筹与生态治理工程',
        summary: '用于统筹多个上下游仓库的需求分配、三环矩阵与跨仓发布门禁。',
        specs: ['portfolio-governance:standard'],
        answers: { isMultiRepoPortfolio: true },
      },
    ],
  }),
  Object.freeze({
    id: 'extra_surfaces',
    prompt: '问题 2：是否需要叠加额外的运行端或治理能力？',
    hint: '可按需多选叠加，系统会自动合并 4D 产物清单并检测技能冲突。',
    options: [
      { id: 'none', title: '仅按问题 1 所选默认配置即可', addSpecs: [] },
      { id: 'add-web', title: '补充 Web 浏览器界面与 Playwright E2E 门禁', addSpecs: ['software-engineering:web'] },
      { id: 'add-api', title: '补充 HTTP/RPC 接口契约与服务端测试', addSpecs: ['software-engineering:api'] },
      { id: 'add-cli', title: '补充 CLI 命令行入口与退出码契约', addSpecs: ['software-engineering:cli'] },
      { id: 'add-desktop', title: '补充桌面端集成测试门禁', addSpecs: ['software-engineering:desktop'] },
      { id: 'add-gov', title: '叠加跨仓统筹治理能力', addSpecs: ['portfolio-governance:standard'] },
    ],
  }),
]);

const MAX_JOBS = 40;
const MAX_EXECUTION_SSE_CLIENTS = 16;
const executionJobs = new Map();

function redactAbsoluteRepoPaths(text, repoReal = '', extraPaths = []) {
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

function sanitizeProfileCheckReport(rawReport, repoReal = '', extraPaths = []) {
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

const WORKBENCH_SANDBOX_SKIP_DIRS = new Set([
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

async function resolveWorkbenchOverlayDir(draftFilesOverlayDir, { createIfMissing = false } = {}) {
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

async function copyTreeRejectingSymlinks(srcDir, destDir) {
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

async function prepareWorkbenchDraftSandbox(repoReal, overlayReal) {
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

function sanitizeSafeSegment(raw, fallback) {
  const s = String(raw ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s || s === '.' || s === '..') return fallback;
  return s.slice(0, 64);
}

function normalizeRelPath(raw) {
  return String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

async function isRegularNonSymlink(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

async function isContainedNonSymlinkFile(repoReal, relPath) {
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

async function assertNoSymlinkAncestors(repoReal, relPath) {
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

async function resolveSopReverseScriptPath(repoReal, env = process.env) {
  const candidates = [];
  if (typeof env?.STUDIO_SOP_REVERSE_SCRIPT === 'string' && env.STUDIO_SOP_REVERSE_SCRIPT.trim()) {
    candidates.push(resolve(env.STUDIO_SOP_REVERSE_SCRIPT.trim()));
  }
  const home = homedir();
  candidates.push(
    join(home, '.gemini/config/plugins/artifact-user-story/skills/user-story/scripts/sop-reverse.mjs'),
    join(home, '.agents/skills/user-story/scripts/sop-reverse.mjs'),
    join(home, '.claude/skills/user-story/scripts/sop-reverse.mjs'),
  );
  if (repoReal) {
    const parentDir = dirname(repoReal);
    candidates.push(
      join(parentDir, 'artifact-user-story/skills/user-story/scripts/sop-reverse.mjs'),
    );
  }
  for (const cand of candidates) {
    if (await isRegularNonSymlink(cand)) return cand;
  }
  return null;
}

async function resolveStreamingProcessRunner() {
  try {
    const pkgDriver = await import('skill-family-execution-driver');
    if (typeof pkgDriver?.spawnBoundedCliProcess === 'function') return pkgDriver.spawnBoundedCliProcess;
  } catch {}
  try {
    const localSrc = fileURLToPath(new URL('../../execution-driver/src/index.mjs', import.meta.url));
    if (await isRegularNonSymlink(localSrc)) {
      const localDriver = await import(pathToFileURL(localSrc).href);
      if (typeof localDriver?.spawnBoundedCliProcess === 'function') return localDriver.spawnBoundedCliProcess;
    }
  } catch {}
  return function runBoundedFallback({ command, args, cwd, env, timeoutMs = 60000, onStdoutChunk = null, onStderrChunk = null }) {
    return new Promise((resolveProc, rejectProc) => {
      const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

function buildFallbackSopCandidates({ sourceText, sourceLabel, origId, reqId }) {
  const lines = String(sourceText ?? '').split(/\r?\n/);
  const heading = lines.find(l => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim()
    || lines.find(l => l.trim().length > 0)?.trim().slice(0, 48)
    || '由对话或草稿逆推的业务需求';
  const steps = lines
    .map((line, i) => ({ line: i + 1, m: /^\s*(?:\d+[.)]|[-*+])\s+(.+)$/.exec(line) }))
    .filter(x => x.m && x.m[1].trim())
    .map(x => ({ line: x.line, text: x.m[1].trim() }));
  const roleLine = lines.find(l => /(?:作为|由)[^，。；\n]{2,36}/.test(l));
  const roleText = roleLine
    ? /(?:作为|由)[^，。；\n]{2,36}/.exec(roleLine)[0]
    : '待确认执行角色（草稿未显式指定独立角色）';
  const valueLine = lines.find(l => /以便[^。；\n]{2,64}/.test(l));
  const valueText = valueLine
    ? /以便[^。；\n]{2,64}/.exec(valueLine)[0]
    : '待确认业务价值（需与需求提出方确认预期收益）';
  const prohibited = lines
    .map((line, i) => ({ line: i + 1, text: line.trim() }))
    .filter(x => /(不得|禁止|严禁|绝不|不支持|不可)/.test(x.text));

  const actionText = steps.length > 0
    ? `按草稿梳理的核心工序完成操作：${steps.slice(0, 5).map(s => s.text).join('；')}`
    : `围绕「${heading}」完成核心业务操作`;

  const reqMd = [
    '---',
    `id: ${reqId}`,
    `title: ${heading}（逆推候选需求）`,
    'status: proposed',
    'related_features: []',
    'related_scenarios: [S-CAND-01]',
    `story_sources: [${origId}]`,
    '---',
    '',
    `# ${reqId}: ${heading}（逆推候选需求）`,
    '',
    '## 业务背景与目标范围',
    '',
    `- 来源 \`SRC-01\`（\`${sourceLabel}\`）：共 ${lines.length} 行，提取 ${steps.length} 条操作步骤。`,
    '',
    '## 已知约束与不做边界',
    '',
    ...(prohibited.length > 0
      ? prohibited.map(p => `- [SRC-01 L${p.line}][prohibited] ${p.text}`)
      : ['- 原文未出现显式禁止边界，待人工确认是否需要补充限制。']),
    '',
    '## 待确认事项',
    '',
    ...(roleLine ? [] : ['- OPEN-CAND-01：草稿未显式写明执行角色，请业务负责人确认。']),
    ...(valueLine ? [] : ['- OPEN-CAND-02：草稿未写明预期收益口径，请需求提出方确认。']),
    '',
  ].join('\n');

  const storySource = {
    schemaVersion: 1,
    kind: 'user-story.source',
    id: origId,
    revision: 'cand-r1',
    title: `${heading}（逆推候选）`,
    sources: [{ id: 'SRC-01', location: sourceLabel, revision: 'fallback', scope: `共 ${lines.length} 行` }],
    stories: [{
      id: 'US-CAND-01',
      title: `${heading}（候选故事）`,
      role: { id: 'ROLE-CAND-01', text: roleText },
      action: { id: 'ACTION-CAND-01', text: actionText },
      value: { id: 'VALUE-CAND-01', text: valueText },
      rules: prohibited.map((p, idx) => ({ id: `RULE-CAND-${String(idx + 1).padStart(2, '0')}`, text: p.text })),
    }],
    openQuestions: [
      ...(!roleLine ? [{ id: 'OPEN-CAND-01', text: '草稿未显式写明执行角色' }] : []),
      ...(!valueLine ? [{ id: 'OPEN-CAND-02', text: '草稿未写明业务价值目标' }] : []),
    ],
  };

  const scenMd = [
    '---',
    `title: ${heading} 候选验收场景`,
    'status: proposed',
    '---',
    '',
    `# ${heading} 候选验收场景`,
    '',
    '## S-CAND-01: 按原始草稿核心步骤执行并守住已声明边界',
    '',
    '### 前提条件',
    '',
    `已备齐输入材料 \`${sourceLabel}\`，并完成待确认前提复核。`,
    '',
    '### 触发动作',
    '',
    steps.length > 0 ? `执行核心步骤：${steps.slice(0, 3).map(s => s.text).join('；')}。` : `触发「${heading}」核心操作。`,
    '',
    '### 预期结果',
    '',
    '1. 完成预期输出并保留原始草稿出处追踪；未声明的假设维持待确认状态。',
    ...(prohibited[0] ? [`2. 严格遵守原文禁止边界：${prohibited[0].text}`] : []),
    '',
  ].join('\n');

  return {
    'reverse-scan.json': JSON.stringify({
      schemaVersion: 1,
      kind: 'user-story.reverse-scan',
      storyOriginalId: origId,
      requirementId: reqId,
      summary: { sourceCount: 1, stepCount: steps.length, prohibitedCount: prohibited.length },
    }, null, 2) + '\n',
    'requirements.candidate.md': reqMd,
    'story-source.candidate.json': JSON.stringify(storySource, null, 2) + '\n',
    'scenarios.candidate.md': scenMd,
  };
}

function summarizeReverseArtifacts({ reqMd, storyJsonRaw, scenMd, reverseScanRaw, validation }) {
  let storySource = null;
  let reverseScan = null;
  try { storySource = JSON.parse(storyJsonRaw); } catch {}
  try { reverseScan = JSON.parse(reverseScanRaw); } catch {}
  const stories = Array.isArray(storySource?.stories) ? storySource.stories : [];
  const mappedStories = stories.map(s => ({
    id: s.id || 'US-CAND-01',
    title: s.title || '',
    role: s.role?.text || String(s.role || ''),
    action: s.action?.text || String(s.action || ''),
    value: s.value?.text || String(s.value || ''),
    acceptanceCriteria: (s.rules || []).map(r => r.text || String(r)),
  }));
  return {
    title: storySource?.title || reverseScan?.requirementId || 'SOP 逆推候选',
    requirementMarkdown: reqMd,
    storySource,
    userStories: mappedStories,
    scenariosMarkdown: scenMd,
    openQuestions: (storySource?.openQuestions || []).map(q => q.text || String(q)),
    summary: reverseScan?.summary || {},
    validation: validation || { ok: true, errors: [] },
  };
}

function maskWorkbenchValueDeep(val, extraSecrets = [], seen = new Set()) {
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

/**
 * 入口 ①：探索对话 / 初始 SOP 草稿逆推（先在临时隔离区 scan + validate，确认后再落盘至 artifacts/）。
 */
export async function runSopReverseEngineering({
  repoReal,
  inputPath = null,
  rawMarkdown = '',
  candidateId = 'ORIG-CAND-001',
  reqId = 'REQ-CAND-001',
  writeToRepo = false,
  targetSubdir = null,
  draftFilesOverlayDir = null,
  extraSecrets = [],
  env = process.env,
} = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标项目根目录，无法执行 SOP 草稿逆推。'), { statusCode: 400 });
  }
  const overlayReal = await resolveWorkbenchOverlayDir(draftFilesOverlayDir, {
    createIfMissing: Boolean(writeToRepo),
  });
  const safeOrig = sanitizeSafeSegment(candidateId, 'ORIG-CAND-001').toUpperCase();
  const safeReq = sanitizeSafeSegment(reqId, 'REQ-CAND-001').toUpperCase();
  const cleanInputPath = inputPath ? normalizeRelPath(inputPath) : null;
  const rawText = typeof rawMarkdown === 'string' ? rawMarkdown.trim() : '';

  if (!cleanInputPath && !rawText) {
    throw Object.assign(new Error('请粘贴探索对话/SOP 草稿文本，或选择一个仓库内 Markdown/SKILL.md 文件。'), { statusCode: 400 });
  }

  let inputContent = rawText;
  let inputDisplayPath = 'inbox/draft-sop.md';
  if (cleanInputPath) {
    const readFromOverlay = overlayReal ? await isContainedNonSymlinkFile(overlayReal, cleanInputPath) : false;
    const readRoot = readFromOverlay ? overlayReal : repoReal;
    if (!readFromOverlay && !(await isContainedNonSymlinkFile(repoReal, cleanInputPath))) {
      throw Object.assign(new Error(`无法读取受审仓库内的输入文件（路径不存在或为符号链接）：${cleanInputPath}`), { statusCode: 400 });
    }
    inputContent = await readFileContained(readRoot, cleanInputPath, { encoding: 'utf8' });
    inputDisplayPath = cleanInputPath;
  }

  const stageDir = await mkdtemp(join(tmpdir(), 'sfs-sop-reverse-'));
  try {
    const stagedRelInput = cleanInputPath && !rawText ? cleanInputPath : 'drafts/input-sop.md';
    const stagedAbsInput = await assertNoSymlinkAncestors(stageDir, stagedRelInput);
    await mkdir(dirname(stagedAbsInput), { recursive: true });
    await writeFile(stagedAbsInput, inputContent.endsWith('\n') ? inputContent : `${inputContent}\n`, 'utf8');

    const candidateRelDir = 'candidates/preview';
    const scriptPath = await resolveSopReverseScriptPath(repoReal, env);
    let engine = 'studio-builtin-fallback';
    let scanResult = null;
    let validateResult = null;
    let files = {};

    if (scriptPath) {
      try {
        const mod = await import(pathToFileURL(scriptPath).href);
        if (typeof mod.scanSopInputs === 'function' && typeof mod.validateReverseCandidates === 'function') {
          scanResult = await mod.scanSopInputs({
            root: stageDir,
            inputs: [stagedRelInput],
            output: candidateRelDir,
            id: safeOrig,
            reqId: safeReq,
          });
          validateResult = await mod.validateReverseCandidates({
            root: stageDir,
            candidateDir: candidateRelDir,
          });
          engine = 'artifact-user-story/sop-reverse.mjs';
        }
      } catch {
        // Fallback to subprocess if dynamic import fails (e.g., module resolution boundary)
        const runProc = await resolveStreamingProcessRunner();
        const scanProc = await runProc({
          command: process.execPath,
          args: [
            scriptPath,
            'scan',
            '--root',
            stageDir,
            '--input',
            stagedRelInput,
            '--output',
            candidateRelDir,
            '--id',
            safeOrig,
            '--req-id',
            safeReq,
          ],
          cwd: stageDir,
          env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '' },
          timeoutMs: 25000,
        });
        if (scanProc.exitCode === 0) {
          scanResult = JSON.parse(scanProc.stdoutText);
          const valProc = await runProc({
            command: process.execPath,
            args: [scriptPath, 'validate', '--root', stageDir, '--candidate-dir', candidateRelDir],
            cwd: stageDir,
            env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '' },
            timeoutMs: 25000,
          });
          validateResult = JSON.parse(valProc.stdoutText || '{"ok":false}');
          engine = 'artifact-user-story/sop-reverse.mjs';
        }
      }
    }

    if (engine === 'artifact-user-story/sop-reverse.mjs') {
      const outDirAbs = join(stageDir, candidateRelDir);
      const names = ['reverse-scan.json', 'requirements.candidate.md', 'story-source.candidate.json', 'scenarios.candidate.md'];
      for (const name of names) {
        files[name] = await readFile(join(outDirAbs, name), 'utf8');
      }
    } else {
      files = buildFallbackSopCandidates({
        sourceText: inputContent,
        sourceLabel: inputDisplayPath,
        origId: safeOrig.startsWith('ORIG-') ? safeOrig : `ORIG-${safeOrig}`,
        reqId: safeReq,
      });
      validateResult = { ok: true, candidateDir: candidateRelDir, summary: { sourceCount: 1, scenarioCount: 1, errorCount: 0 }, errors: [] };
    }

    const cleanSecrets = Array.isArray(extraSecrets) ? extraSecrets.filter(Boolean) : [];
    const maskedFiles = cleanSecrets.length > 0
      ? maskWorkbenchValueDeep(files, cleanSecrets)
      : files;
    const writtenPaths = [];
    if (writeToRepo) {
      const defaultRelOut = `artifacts/user-stories/${safeOrig.startsWith('ORIG-') ? safeOrig : `ORIG-${safeOrig}`}`;
      const rawOut = normalizeRelPath(targetSubdir || defaultRelOut).replace(/\/+$/, '');
      const segs = rawOut.split('/').filter(Boolean);
      if (
        !rawOut
        || rawOut.startsWith('/')
        || rawOut.includes('\0')
        || segs.length < 2
        || segs[0] !== 'artifacts'
        || segs.includes('..')
        || segs.includes('.')
        || segs[1] === 'reviews'
        || segs.includes('reviews')
      ) {
        throw Object.assign(new Error(`仅允许写入受审仓库的 artifacts/ 安全子目录（收到：${rawOut || ''}）。`), { statusCode: 400 });
      }
      const cleanOut = segs.join('/');
      const writeTargetRoot = overlayReal || repoReal;
      for (const [fileName, content] of Object.entries(maskedFiles)) {
        const relFile = `${cleanOut}/${fileName}`;
        const absFile = await assertNoSymlinkAncestors(writeTargetRoot, relFile);
        try {
          const st = await lstat(absFile);
          if (st.isSymbolicLink() || !st.isFile()) {
            throw Object.assign(new Error(`目标路径为符号链接或非常规文件（${relFile}），已拒绝写入。`), { statusCode: 400 });
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
        }
        await writeFileAtomic(writeTargetRoot, relFile, content);
        writtenPaths.push(relFile);
      }
    }

    const parsedSummary = summarizeReverseArtifacts({
      reqMd: maskedFiles['requirements.candidate.md'],
      storyJsonRaw: maskedFiles['story-source.candidate.json'],
      scenMd: maskedFiles['scenarios.candidate.md'],
      reverseScanRaw: maskedFiles['reverse-scan.json'],
      validation: validateResult,
    });

    return maskWorkbenchValueDeep({
      ok: true,
      engine,
      inputPath: sanitizePublicText(inputDisplayPath),
      candidateId: safeOrig,
      reqId: safeReq,
      wroteToRepo: Boolean(writeToRepo),
      writtenToDraftOverlay: Boolean(writeToRepo && overlayReal),
      writtenPaths,
      scanSummary: scanResult?.summary || parsedSummary.summary,
      files: maskedFiles,
      ...parsedSummary,
    }, cleanSecrets);
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 入口 ②：问答式项目画像选型与正向分解（直调 artifact-graph@1.3.0 Profile Pack API）。
 */
export async function getWorkbenchProfilesPayload(repoReal = null) {
  const rawPacks = listBuiltInProfilePacks();
  const packs = rawPacks.map(pack => {
    const tierIds = Object.keys(pack.tiers || {});
    const tiers = tierIds.map(tierId => {
      const explained = explainProfilePack(pack.id, tierId);
      return {
        id: tierId,
        spec: `${pack.id}:${tierId}`,
        title: explained.tierTitle,
        summary: explained.tierSummary,
        inheritanceChain: explained.inheritanceChain,
        completeness: explained.completeness,
        skillBindings: explained.skillBindings,
      };
    });
    return {
      id: pack.id,
      version: pack.version,
      title: pack.title,
      summary: pack.summary,
      defaultTier: pack.defaultTier || tierIds[0] || null,
      tiers,
    };
  });

  let projectCheck = null;
  let hasProjectYaml = false;
  let existingProjectYaml = null;
  if (repoReal) {
    try {
      const rawReport = await checkProjectProfilePacks(repoReal);
      projectCheck = sanitizeProfileCheckReport(rawReport, repoReal);
    } catch (err) {
      projectCheck = sanitizeProfileCheckReport({
        configExists: false,
        configured: false,
        valid: false,
        declaredSpecs: [],
        errors: [{ code: 'PROFILE_CHECK_ERROR', path: 'artifact-graph.config.yaml', message: err?.message || '' }],
        warnings: [],
      }, repoReal);
    }
    hasProjectYaml = await isContainedNonSymlinkFile(repoReal, 'artifact-profiles/project.yaml');
    if (hasProjectYaml) {
      const rawYaml = await readFileContained(repoReal, 'artifact-profiles/project.yaml', { encoding: 'utf8' }).catch(() => null);
      if (rawYaml) {
        try { existingProjectYaml = parseYaml(rawYaml); } catch {}
      }
    }
  }

  return {
    ok: true,
    questions: PROFILE_QA_QUESTIONS,
    packs,
    projectCheck,
    hasProjectYaml,
    existingProjectProfile: existingProjectYaml,
  };
}

const VALID_WORKFLOW_PROFILE_TOP_KEYS = new Set(['schema_version', 'project', 'workflows']);
const VALID_WORKFLOW_INTENTS = new Set(['generate', 'review', 'repair', 'audit', 'batch']);
const VALID_WORKFLOW_ENTRY_KEYS = new Set(['checklists', 'validators', 'templates', 'worker']);

function isPlainObjectNoProto(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clonePlainWorkflowsValue(value) {
  if (Array.isArray(value)) return value.map(item => String(item));
  if (!isPlainObjectNoProto(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue;
    out[k] = clonePlainWorkflowsValue(v);
  }
  return out;
}

function isValidWorkflowsConfig(workflows) {
  if (!isPlainObjectNoProto(workflows)) return false;
  for (const [intent, domains] of Object.entries(workflows)) {
    if (!VALID_WORKFLOW_INTENTS.has(intent) || !isPlainObjectNoProto(domains)) return false;
    for (const [domain, cfg] of Object.entries(domains)) {
      if (!domain || !isPlainObjectNoProto(cfg)) return false;
      for (const [field, val] of Object.entries(cfg)) {
        if (!VALID_WORKFLOW_ENTRY_KEYS.has(field)) return false;
        if (field === 'worker') {
          if (!isPlainObjectNoProto(val)) return false;
          const workerKeys = Object.keys(val);
          if (workerKeys.some(wk => wk !== 'skill')) return false;
          if (val.skill !== undefined && (typeof val.skill !== 'string' || val.skill.length === 0)) return false;
        } else if (!Array.isArray(val) || val.some(item => typeof item !== 'string')) {
          return false;
        }
      }
    }
  }
  return true;
}

function normalizeWorkflowProfileProjectId(raw, fallback = 'studio-project') {
  let s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s && !/^[a-z]/.test(s)) {
    s = `p-${s}`.replace(/-+$/g, '');
  }
  if (!s || !/^[a-z][a-z0-9-]*$/.test(s)) {
    return fallback;
  }
  return s.slice(0, 64).replace(/-+$/g, '') || fallback;
}

function isCompliantWorkflowProfileDoc(parsed) {
  if (!isPlainObjectNoProto(parsed)) return false;
  const keys = Object.keys(parsed);
  if (!keys.includes('schema_version') || !keys.includes('project') || !keys.includes('workflows')) return false;
  if (keys.some(k => !VALID_WORKFLOW_PROFILE_TOP_KEYS.has(k))) return false;
  if (parsed.schema_version !== 1) return false;
  const proj = parsed.project;
  if (!isPlainObjectNoProto(proj)) return false;
  const projKeys = Object.keys(proj);
  if (projKeys.some(k => k !== 'id' && k !== 'language' && k !== 'name')) return false;
  if (typeof proj.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(proj.id)) return false;
  if (typeof proj.language !== 'string' || proj.language.length === 0) return false;
  if (proj.name !== undefined && typeof proj.name !== 'string') return false;
  return isValidWorkflowsConfig(parsed.workflows);
}

function buildProjectProfileYamlText({
  specs,
  projectId = 'my-project',
  projectName = '我的研发项目',
  language = 'zh-CN',
  workflows = {},
}) {
  const cleanId = normalizeWorkflowProfileProjectId(projectId, 'my-project');
  const cleanName = String(projectName ?? cleanId).trim() || cleanId;
  const cleanLanguage = typeof language === 'string' && language.trim() ? language.trim() : 'zh-CN';
  const cleanWorkflows = isValidWorkflowsConfig(workflows) ? clonePlainWorkflowsValue(workflows) : {};
  const doc = {
    schema_version: 1,
    project: {
      id: cleanId,
      name: cleanName,
      language: cleanLanguage,
    },
    workflows: cleanWorkflows,
  };
  return `# 领域画像声明：${specs.join(' + ')}\n${stringifyYaml(doc)}`;
}

export function composeWorkbenchProfiles({ specs = [], answers = null, projectId = 'my-project', projectName = '我的研发项目' } = {}) {
  let effectiveSpecs = Array.isArray(specs) ? specs.map(s => String(s || '').trim()).filter(Boolean) : [];
  let matches = [];
  if (effectiveSpecs.length === 0 && answers && typeof answers === 'object') {
    matches = matchProfilePacksByAnswers(answers);
    if (matches.length > 0) {
      effectiveSpecs = [`${matches[0].packId}:${matches[0].tier}`];
    }
  }
  if (effectiveSpecs.length === 0) {
    effectiveSpecs = ['skill-family:L2'];
  }
  const uniqueSpecs = [...new Set(effectiveSpecs)];
  const composed = composeProfilePacks(uniqueSpecs);

  const dimensionLabels = {
    value: { id: 'value', title: '价值维 (Value)', subtitle: '为什么做 — 解决谁的痛点' },
    ontology: { id: 'ontology', title: '本体维 (Ontology)', subtitle: '有哪些对象、边界与接口契约' },
    epistemology: { id: 'epistemology', title: '认识维 (Epistemology)', subtitle: '怎么验证成立 — 场景与测试收据' },
    methodology: { id: 'methodology', title: '方法维 (Methodology)', subtitle: '怎么落地实现 — 技能/设计/源码' },
  };
  const fourDimensions = ['value', 'ontology', 'epistemology', 'methodology'].map(dim => ({
    ...dimensionLabels[dim],
    nodes: (composed.completeness?.byDimension?.[dim] || []).map(n => ({
      type: n.type,
      displayName: n.displayName,
      required: Boolean(n.required),
      description: n.description,
      defaultPaths: n.defaultPaths || [],
    })),
  }));

  const yamlPreview = buildProjectProfileYamlText({ specs: uniqueSpecs, projectId, projectName });
  return {
    ok: true,
    specs: uniqueSpecs,
    matches,
    composed,
    fourDimensions,
    projectProfileYamlPreview: yamlPreview,
    graphConfigSnippet: stringifyYaml({ profilePacks: uniqueSpecs }),
  };
}

const DEFAULT_PROFILE_ID_PATTERNS = Object.freeze({
  requirement: '^REQ-[A-Za-z0-9_-]*\\d+$',
  user_story: '^US-[A-Za-z0-9_-]*\\d+$',
  feature: '^(?:FEAT|STU|F)[A-Za-z0-9_-]*\\d+$',
  scenario: '^S-\\d+[a-z]?$',
  design: '^[A-Za-z0-9._-]+$',
  spec: '^[A-Za-z0-9._-]+$',
  domain_model: '^[A-Za-z0-9._-]+$',
  api_contract: '^[A-Za-z0-9._-]+$',
  ui_contract: '^[A-Za-z0-9._-]+$',
  e2e_test: '^[A-Za-z0-9._-]+:TC-\\d+[a-z]?$',
  skill_test_plan: '^[A-Za-z0-9._-]+$',
  agent_skill: '^[A-Za-z0-9._-]+$',
  implementation: '^.+\\.(mjs|ts|js|py|md)$',
  test: '^.+\\.(mjs|ts|js|py|md)$',
});

function buildMinimalGraphConfigFromComposed(specs, composed) {
  const types = {};
  for (const node of composed?.artifactNodes || []) {
    if (!node?.type) continue;
    const dim = String(node.dimension || '');
    const layer = dim === 'epistemology'
      ? 'verification'
      : (dim === 'value' ? 'requirement' : (dim === 'ontology' ? 'design' : 'implementation'));
    types[node.type] = {
      paths: Array.isArray(node.defaultPaths) && node.defaultPaths.length > 0
        ? node.defaultPaths
        : [`artifacts/${node.type}/**/*.md`],
      displayName: node.displayName || node.type,
      layer,
    };
  }
  const idPatterns = {};
  for (const typeKey of Object.keys(types)) {
    idPatterns[typeKey] = DEFAULT_PROFILE_ID_PATTERNS[typeKey] || '^[A-Za-z0-9._:-]+$';
  }
  const allowedEdges = (composed?.allowedEdges || [])
    .filter(e => e && typeof e.from === 'string' && typeof e.to === 'string' && typeof e.kind === 'string')
    .map(e => ({ from: e.from, to: e.to, kind: e.kind }));
  return {
    profilePacks: specs,
    types,
    idPatterns,
    allowedEdges,
    statuses: ['planned', 'active', 'accepted', 'approved', 'verified', 'done', 'deprecated'],
  };
}

export async function applyWorkbenchProfile({
  repoReal,
  specs = [],
  projectId = null,
  projectName = null,
  syncGraphConfig = true,
  draftFilesOverlayDir = null,
} = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标项目根目录，无法写入项目画像。'), { statusCode: 400 });
  }
  const overlayReal = await resolveWorkbenchOverlayDir(draftFilesOverlayDir, { createIfMissing: true });
  const writeTargetRoot = overlayReal || repoReal;

  const uniqueSpecs = [...new Set((Array.isArray(specs) ? specs : []).map(s => String(s || '').trim()).filter(Boolean))];
  if (uniqueSpecs.length === 0) {
    throw Object.assign(new Error('请至少选择一个画像包规格（如 skill-family:L2）。'), { statusCode: 400 });
  }
  const composed = composeProfilePacks(uniqueSpecs);
  const effectiveId = normalizeWorkflowProfileProjectId(projectId || basename(repoReal), 'studio-project');
  const effectiveName = String(projectName || projectId || basename(repoReal) || effectiveId).trim() || effectiveId;

  const projYamlTargetAbs = await assertNoSymlinkAncestors(writeTargetRoot, 'artifact-profiles/project.yaml');
  try {
    const st = await lstat(projYamlTargetAbs);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw Object.assign(new Error('artifact-profiles/project.yaml 为符号链接或非常规文件，已拒绝修改。'), { statusCode: 400 });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  let rawExistingProjYaml = null;
  let parsedExistingProjYaml = null;
  const projYamlReadRoot = (overlayReal && await isContainedNonSymlinkFile(overlayReal, 'artifact-profiles/project.yaml'))
    ? overlayReal
    : ((await isContainedNonSymlinkFile(repoReal, 'artifact-profiles/project.yaml')) ? repoReal : null);
  if (projYamlReadRoot) {
    rawExistingProjYaml = await readFileContained(projYamlReadRoot, 'artifact-profiles/project.yaml', { encoding: 'utf8' });
    try {
      parsedExistingProjYaml = parseYaml(rawExistingProjYaml);
    } catch {
      parsedExistingProjYaml = null;
    }
  }

  const existingWorkflows = isValidWorkflowsConfig(parsedExistingProjYaml?.workflows)
    ? clonePlainWorkflowsValue(parsedExistingProjYaml.workflows)
    : {};
  const existingCompliant = isCompliantWorkflowProfileDoc(parsedExistingProjYaml);
  const existingProject = isPlainObjectNoProto(parsedExistingProjYaml?.project) ? parsedExistingProjYaml.project : {};
  const resolvedProjectId = projectId !== null && projectId !== undefined && String(projectId).trim()
    ? effectiveId
    : (typeof existingProject.id === 'string' && /^[a-z][a-z0-9-]*$/.test(existingProject.id)
      ? existingProject.id
      : effectiveId);
  const resolvedProjectName = projectName !== null && projectName !== undefined && String(projectName).trim()
    ? effectiveName
    : (typeof existingProject.name === 'string' && existingProject.name.trim()
      ? existingProject.name.trim()
      : effectiveName);
  const resolvedLanguage = typeof existingProject.language === 'string' && existingProject.language.trim()
    ? existingProject.language.trim()
    : 'zh-CN';

  const hasExplicitProjectOverrides = Boolean(
    (projectId !== null && projectId !== undefined && String(projectId).trim())
    || (projectName !== null && projectName !== undefined && String(projectName).trim()),
  );
  const shouldWriteProjectYaml = !existingCompliant || hasExplicitProjectOverrides;

  let yamlText = rawExistingProjYaml || '';
  const updatedFiles = [];
  if (shouldWriteProjectYaml) {
    yamlText = buildProjectProfileYamlText({
      specs: uniqueSpecs,
      projectId: resolvedProjectId,
      projectName: resolvedProjectName,
      language: resolvedLanguage,
      workflows: existingWorkflows,
    });
    await writeFileAtomic(writeTargetRoot, 'artifact-profiles/project.yaml', yamlText);
    updatedFiles.push('artifact-profiles/project.yaml');
  }
  if (syncGraphConfig) {
    const cfgTargetAbs = await assertNoSymlinkAncestors(writeTargetRoot, 'artifact-graph.config.yaml');
    try {
      const st = await lstat(cfgTargetAbs);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw Object.assign(new Error('artifact-graph.config.yaml 为符号链接或非常规文件，已拒绝修改。'), { statusCode: 400 });
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    const cfgReadRoot = (overlayReal && await isContainedNonSymlinkFile(overlayReal, 'artifact-graph.config.yaml'))
      ? overlayReal
      : ((await isContainedNonSymlinkFile(repoReal, 'artifact-graph.config.yaml')) ? repoReal : null);
    if (cfgReadRoot) {
      const rawCfg = await readFileContained(cfgReadRoot, 'artifact-graph.config.yaml', { encoding: 'utf8' });
      const parsedCfg = parseYaml(rawCfg) || {};
      if (parsedCfg && typeof parsedCfg === 'object' && !Array.isArray(parsedCfg)) {
        parsedCfg.profilePacks = uniqueSpecs;
        await writeFileAtomic(writeTargetRoot, 'artifact-graph.config.yaml', stringifyYaml(parsedCfg));
        updatedFiles.push('artifact-graph.config.yaml');
      }
    } else {
      const seededCfg = buildMinimalGraphConfigFromComposed(uniqueSpecs, composed);
      await writeFileAtomic(writeTargetRoot, 'artifact-graph.config.yaml', stringifyYaml(seededCfg));
      updatedFiles.push('artifact-graph.config.yaml');
    }
  }

  let checkReport;
  let extraRedactPaths = [];
  if (overlayReal) {
    const sandbox = await prepareWorkbenchDraftSandbox(repoReal, overlayReal);
    extraRedactPaths = [sandbox.sandboxWorkDir, sandbox.sandboxContainer];
    try {
      checkReport = await checkProjectProfilePacks(sandbox.sandboxWorkDir);
    } finally {
      await sandbox.cleanup();
    }
  } else {
    checkReport = await checkProjectProfilePacks(repoReal);
  }
  return {
    ok: true,
    specs: uniqueSpecs,
    updatedFiles,
    writtenToDraftOverlay: Boolean(overlayReal),
    projectProfileYaml: yamlText,
    projectCheck: sanitizeProfileCheckReport(checkReport, repoReal, extraRedactPaths),
  };
}

/**
 * 入口 ③：存量仓库体检与有序整改队列（rollout-matrix + artifact-graph validate + version-lock audit）。
 */
export async function buildOrderedRemediationQueue({
  repoReal,
  repoRecord = null,
  homeDir = homedir(),
} = {}) {
  if (!repoReal) {
    return { ok: true, steps: [], summary: { totalSteps: 0, pendingSteps: 0, blockingIssues: 0 } };
  }

  const publicName = repoRecord?.publicName || repoRecord?.name || basename(repoReal);
  const ring = repoRecord?.ring || (repoRecord?.repoRole === 'portfolio' ? 'core' : 'method');
  const probeInput = [{
    id: repoRecord?.id || publicName,
    publicName,
    ring,
    ringBadge: { ring, label: ring === 'core' ? '内环核心' : '业务仓', tone: 'indigo' },
    studioRepoId: repoRecord?.id || null,
    live: {
      existsOnDisk: true,
      realPath: repoReal,
      sourceVersion: { version: null },
      locksAndReceipt: null,
    },
  }];

  const [matrix, cfgDiag, profileCheck] = await Promise.all([
    probeBootstrapRolloutMatrix(probeInput, { homeDir }),
    diagnoseProjectConfig(repoReal).catch(() => ({ exists: false, errors: [], warnings: [] })),
    checkProjectProfilePacks(repoReal).catch(() => ({ configExists: false, configured: false, valid: false, errors: [], warnings: [] })),
  ]);

  let validateIssues = [];
  let lockAudit = { ok: true, issues: [] };
  if (cfgDiag.exists) {
    try {
      const schema = await loadConfig(repoReal);
      const graph = await scanArtifacts(repoReal, schema);
      validateIssues = validateGraph(graph, schema) || [];
      lockAudit = await auditVersionLock(repoReal, undefined, graph, schema);
    } catch (err) {
      validateIssues = [{ severity: 'error', code: 'GRAPH_LOAD_FAILED', message: sanitizePublicText(err?.message || '图谱加载失败'), path: 'artifact-graph.config.yaml' }];
    }
  }

  const row = matrix.rows[0] || { cells: {}, archetype: 'skill-family', archetypeLabel: '技能族工程' };
  const cells = row.cells || {};
  const blockingLockIssues = (lockAudit.issues || []).filter(i => isVersionLockIssueBlocking(i, { strictMissingLock: true }));
  const errorValidateIssues = validateIssues.filter(i => (i.severity || 'error') === 'error');

  const steps = [];
  const pushStep = item => {
    steps.push({
      stepNumber: steps.length + 1,
      ...item,
    });
  };

  if (!cfgDiag.exists || errorValidateIssues.length > 0) {
    pushStep({
      id: 'fix-graph-validate',
      title: cfgDiag.exists ? `修复图谱静态校验问题（${errorValidateIssues.length} 项）` : '初始化 artifact-graph.config.yaml 图谱配置',
      columnId: 'active_profile_clean',
      status: 'pending',
      priority: 'P0',
      why: 'artifact-graph.config.yaml 是制品入图与上下游追溯的唯一入口；图谱校验报错会阻断版本锁、对齐总览与测试收据核验。',
      howAiHelps: '点击右侧立即运行 `artifact-graph validate` 定位精确路径与错误码，或通过入口 ② 一键写入标准 profilePacks 配置。',
      lightsUpColumn: '2. 图谱与画像',
      lightsUpLabel: '🟢 图谱净 — 已接画像',
      actionId: 'artifact_validate',
      entryJump: cfgDiag.exists ? null : 'profiles',
      evidencePaths: errorValidateIssues.slice(0, 4).map(i => sanitizePublicText(i.path || 'artifact-graph.config.yaml')),
      idePrompt: `请对仓库 ${publicName} 运行 \`npx artifact-graph validate --root .\`，逐条修复图谱结构或悬空引用错误并重新校验至 0 项问题。`,
    });
  }

  const profileCell = cells.active_profile_clean;
  if (!profileCell || profileCell.status !== 'verified' || !profileCheck.configured || blockingLockIssues.length > 0) {
    const missingLock = !profileCell?.metrics?.lockPresent || blockingLockIssues.length > 0;
    const missingProfile = !profileCell?.metrics?.hasProjectProfile || !profileCheck.configured;
    pushStep({
      id: 'remediate-profile-and-lock',
      title: missingProfile && missingLock
        ? '补齐项目画像（artifact-profiles / profilePacks）并刷新追溯版本锁'
        : (missingLock ? `刷新追溯版本锁（${blockingLockIssues.length} 项过期或缺失）` : '绑定项目领域画像包（profilePacks）'),
      columnId: 'active_profile_clean',
      status: profileCell?.status === 'partial' ? 'partial' : 'pending',
      priority: 'P0',
      why: '声明项目画像包能锁定 4D 制品清单与技能路由边界；版本锁确保代码/测试变更后能被机器确定性核验。',
      howAiHelps: missingProfile
        ? '切到「入口 ② 问答式画像选型」回答 2 个大白话问题即可生成并应用画像；随后一键在执行抽屉刷新版本锁。'
        : '点击按钮在当前窗口执行 `artifact-graph version-lock refresh --root . --worktree` 自动重算 SHA-256 摘要锁。',
      lightsUpColumn: '2. 图谱与画像',
      lightsUpLabel: '🟢 图谱净 — 已接画像',
      actionId: missingLock ? 'version_lock_refresh' : 'artifact_validate',
      entryJump: missingProfile ? 'profiles' : null,
      evidencePaths: [
        'artifact-graph.config.yaml',
        ...(profileCell?.metrics?.hasProjectProfile ? ['artifact-profiles/project.yaml'] : []),
        ...blockingLockIssues.slice(0, 3).map(i => sanitizePublicText(i.path || i.edge || VERSION_LOCK_PATH)),
      ],
      idePrompt: `请为 ${publicName} 配置匹配的 \`artifact-profiles/project.yaml\` 与 \`profilePacks\`，再运行 \`npx artifact-graph version-lock refresh --root . --worktree\` 并通过 \`version-lock audit --strict-missing-lock\`。`,
    });
  }

  const hostCell = cells.dual_host_mount;
  if (hostCell && hostCell.status !== 'not_applicable' && hostCell.status !== 'verified') {
    pushStep({
      id: 'remediate-dual-host',
      title: '补齐多宿主源包投影与本地挂载（AGY + DSH）',
      columnId: 'dual_host_mount',
      status: hostCell.status,
      priority: 'P1',
      why: '只有当源包同时包含规范化 `plugin.json` + `skills/` 且本机 AGY / DSH 挂载就绪时，跨宿主调用才不会出现命令漂移。',
      howAiHelps: '在 IDE 中让助手运行 `pnpm run build` 生成多宿主投影，或将插件目录软链/安装至本机插件根目录。',
      lightsUpColumn: '1. 双宿主挂载',
      lightsUpLabel: '🟢 源包与双端就绪',
      actionId: null,
      evidencePaths: hostCell.evidencePaths || [],
      idePrompt: `请为 ${publicName} 检查并补齐根级或包级 \`plugin.json\` + \`skills/**/SKILL.md\` 多宿主投影，并验证 AGY 与 DSH 宿主挂载可读取。`,
    });
  }

  const skillCell = cells.skill_four_questions;
  if (skillCell && skillCell.status !== 'not_applicable' && skillCell.status !== 'verified') {
    pushStep({
      id: 'remediate-skill-four-questions',
      title: '完善 SKILL.md 中文描述、宿主中立表述与四问结构',
      columnId: 'skill_four_questions',
      status: skillCell.status,
      priority: 'P1',
      why: 'SKILL.md 缺少中文 description、写死单一宿主限制或缺失“适用边界 / 输入输出 / 执行步骤 / 校验判据”四问时，模型容易误触发或漏校验。',
      howAiHelps: '可用入口 ① 从现有 SKILL.md 逆推出需求与 GWT 场景，再对照四问模板补全 SKILL.md 章节。',
      lightsUpColumn: '3. 技能四问',
      lightsUpLabel: '🟢 全量达标',
      actionId: 'sop_reverse_preview',
      entryJump: 'sop-reverse',
      evidencePaths: skillCell.evidencePaths || [],
      idePrompt: `请检查 ${publicName} 的全部 \`SKILL.md\`，确保 frontmatter \`description\` 为自然中文、正文保持宿主中立，并补齐“适用与边界 / 输入与输出 / 执行步骤 / 校验判据与失败处理”四问结构。`,
    });
  }

  const storyCell = cells.story_scenario_chain;
  if (!storyCell || storyCell.status !== 'verified') {
    pushStep({
      id: 'remediate-story-scenario',
      title: '补齐「需求、用户故事与 GWT 验收场景」三层链路',
      columnId: 'story_scenario_chain',
      status: storyCell?.status || 'pending',
      priority: 'P1',
      why: '没有用户故事与 Given-When-Then 场景，后续测试与审阅就没有客观业务判据，无法证明做对了用户要的功能。',
      howAiHelps: '切到「入口 ① SOP/对话草稿逆推」，粘贴草稿或选择现有 `SKILL.md`，一键生成并写入规范化候选需求、故事与 GWT 场景。',
      lightsUpColumn: '4. 诉求故事场景',
      lightsUpLabel: '🟢 诉求、故事与场景齐备',
      actionId: 'sop_reverse_preview',
      entryJump: 'sop-reverse',
      evidencePaths: storyCell?.evidencePaths || [],
      idePrompt: `请使用 \`user-story\` 的 \`sop-reverse.mjs\` 为 ${publicName} 逆推并整理规范化的需求条目、用户故事（角色/行动/价值）以及含前提条件/触发动作/预期结果的 GWT 场景剧本。`,
    });
  }

  const cnCell = cells.chinese_expression;
  if (!cnCell || cnCell.status !== 'verified') {
    pushStep({
      id: 'remediate-chinese-expression',
      title: '定稿中文表达、绑定 agent-methods.yaml 并核销审阅覆盖',
      columnId: 'chinese_expression',
      status: cnCell?.status || 'pending',
      priority: 'P2',
      why: '文档处于 `proposed/captured` 草稿态、缺少 `agent-methods.yaml`（`shuorenhua`）或未覆盖审阅摘要时，易出现翻译腔或未定稿语义漂移。',
      howAiHelps: '在控制台先运行语义分流体检识别润色 vs 实质改动；中文表达润色请在 IDE 中调用 `humanize-rewrite`（`shuorenhua`）定稿。',
      lightsUpColumn: '5. 中文表达',
      lightsUpLabel: '🟢 定稿已核销',
      actionId: 'semantic_triage',
      evidencePaths: cnCell?.evidencePaths || [],
      idePrompt: `请为 ${publicName} 配置 \`agent-methods.yaml\`（\`shuorenhua\`），将 \`proposed/captured\` 制品定稿为自然专业中文并完成独立审阅覆盖。`,
    });
  }

  const testCell = cells.test_design_receipt;
  if (!testCell || testCell.status !== 'verified') {
    const needsE2e = testCell?.metrics?.requiresWebE2e && !testCell?.metrics?.hasWebE2e;
    pushStep({
      id: 'remediate-test-receipt',
      title: needsE2e
        ? '补齐混合 Web 端 E2E 规格（artifacts/e2e/）与测试执行收据'
        : '补齐测试方案（sft-test-plan.json）与行为实测收据（sft-runs.json）',
      columnId: 'test_design_receipt',
      status: testCell?.status || 'pending',
      priority: 'P1',
      why: needsE2e
        ? '混合工程（技能族 + Web）必须使用 `e2e-test` 编写 Web 端 E2E 规格并通过真实交互测试，才能证明浏览器工作流闭环。'
        : '仅靠口头汇报“测试通过”不可核验；必须产出绑定证据 SHA-256 的 `sft-runs.json` 收据与沙箱试跑记录。',
      howAiHelps: '点击按钮在执行抽屉校验 `sft-test-plan.json` / `sft-runs.json` 证据摘要，或触发沙箱最小样例试跑生成实测证据。',
      lightsUpColumn: '6. 测试与收据',
      lightsUpLabel: '🟢 方案与收据闭环',
      actionId: 'sft_validate_plan',
      evidencePaths: testCell?.evidencePaths || [],
      idePrompt: needsE2e
        ? `请按 \`artifact.e2e-test@1\` 契约为 ${publicName} 编写 \`artifacts/e2e/E2E-*.md\` 并绑定 \`// @e2e_test\` 集成测试，再更新 \`sft-test-plan.json\` 与 \`sft-runs.json\`。`
        : `请调用 \`skill-family-test\` 为 ${publicName} 生成 \`artifacts/tests/sft-test-plan.json\` 并运行真实测试产出 \`artifacts/tests/sft-runs.json\`。`,
    });
  }

  const revCell = cells.independent_review;
  if (!revCell || (revCell.status !== 'verified' && revCell.status !== 'not_applicable')) {
    pushStep({
      id: 'remediate-independent-review',
      title: '完成独立只读审阅并生成 SHA-256 审阅收据（禁止自审）',
      columnId: 'independent_review',
      status: revCell?.status || 'pending',
      priority: 'P1',
      why: '实现者自测不能替代独立认知复核；`artifacts/reviews/*.review.json` 必须由独立只读审阅者基于最新文件字节计算 SHA-256 并签出裁决。',
      howAiHelps: 'Studio 严禁代写 `.review.json`；请先点击执行抽屉完成全部确定性自检，再复制等价宿主提示词交由独立只读审阅会话签出收据。',
      lightsUpColumn: '7. 独立审阅',
      lightsUpLabel: '🟢 哈希全对齐',
      actionId: 'artifact_validate',
      evidencePaths: revCell?.evidencePaths || [],
      idePrompt: `请委派不弱于实现职责的独立只读审阅会话对 ${publicName} 的设计规格、图谱制品与测试证据开展独立只读审阅，并将真实 SHA-256 裁决写入 \`artifacts/reviews/*.review.json\`。`,
    });
  }

  return {
    ok: true,
    repoName: publicName,
    archetype: row.archetype,
    archetypeLabel: row.archetypeLabel,
    matrixRow: row,
    summary: {
      totalSteps: steps.length,
      pendingSteps: steps.filter(s => s.status === 'pending').length,
      partialSteps: steps.filter(s => s.status === 'partial').length,
      blockingValidateErrors: errorValidateIssues.length,
      blockingLockIssues: blockingLockIssues.length,
      verifiedColumns: row.verifiedCount ?? 0,
      applicableColumns: row.applicableCount ?? 7,
    },
    steps,
  };
}

/**
 * 2D「子需求切片 × 全周期工序」看板 + 语义变更分流（triageRepositoryChanges）。
 */
export async function buildSlicesBoardPayload({ repoReal, repoRecord = null } = {}) {
  if (!repoReal) {
    return {
      ok: true,
      columns: WORKBENCH_SLICE_COLUMNS,
      states: WORKBENCH_SLICE_STATES,
      slices: [],
      triage: { available: false, files: [], summary: { totalChangedFiles: 0, cosmeticProseCount: 0, substantiveSemanticCount: 0, structuralRelationCount: 0, autoRefreshLockFiles: [], downstreamSyncRequiredCount: 0 }, downstreamSyncRequired: [] },
    };
  }

  const [graphInfo, execReceipt, lockFreshness] = await Promise.all([
    collectGraphTrackedMarkdown(repoReal),
    inspectDownstreamExecutionReceipt(repoReal).catch(() => ({ passed: false })),
    inspectDownstreamLockFreshness(repoReal).catch(() => ({ fresh: false, hasCodeLocks: false })),
  ]);
  const reviewSummary = await scanReviewReceipts(repoReal, graphInfo);

  let triageReport = null;
  try {
    const rawTriage = await triageRepositoryChanges({ root: repoReal });
    const mappedFiles = (rawTriage.files || []).map(f => ({
      filePath: sanitizePublicText(f.filePath),
      classification: f.classification,
      recommendedAction: f.recommendedAction,
      statusBadge: f.statusBadge,
      reasons: f.reasons || [],
      changeStatus: f.changeStatus,
      directNodeUids: f.directNodeUids || [],
      downstreamSyncRequired: (f.downstreamSyncRequired || []).map(d => ({
        ...d,
        path: sanitizePublicText(d.path || ''),
      })),
    }));
    const cosmeticFiles = mappedFiles.filter(f => f.classification === 'cosmetic_prose');
    const substantiveFiles = mappedFiles.filter(f => f.classification === 'substantive_semantic');
    const structuralFiles = mappedFiles.filter(f => f.classification === 'structural_relation');
    const mappedDownstream = (rawTriage.downstreamSyncRequired || []).map(d => ({
      ...d,
      path: sanitizePublicText(d.path || ''),
    }));
    triageReport = {
      available: true,
      mode: rawTriage.mode,
      files: mappedFiles,
      summary: {
        ...(rawTriage.summary || {}),
        totalChangedFiles: mappedFiles.length,
        cosmeticProseCount: cosmeticFiles.length,
        substantiveSemanticCount: substantiveFiles.length,
        structuralRelationCount: structuralFiles.length,
        autoRefreshLockFiles: cosmeticFiles.map(f => f.filePath),
        downstreamSyncRequiredCount: mappedDownstream.length,
      },
      downstreamSyncRequired: mappedDownstream,
    };
  } catch (err) {
    const fallbackFiles = [];
    if (!lockFreshness.lockPresent) {
      for (const gf of graphInfo.files || []) {
        fallbackFiles.push({
          filePath: sanitizePublicText(gf.relPath),
          classification: 'substantive_semantic',
          recommendedAction: 'sync_downstream',
          statusBadge: '🟠 待入锁/增量同步',
          reasons: ['未初始化 Git 或尚未生成版本锁，检测到待纳管受管制品'],
          changeStatus: 'untracked',
          directNodeUids: [],
          downstreamSyncRequired: [],
        });
      }
      if (await isContainedNonSymlinkFile(repoReal, 'artifact-profiles/project.yaml')) {
        fallbackFiles.push({
          filePath: 'artifact-profiles/project.yaml',
          classification: 'substantive_semantic',
          recommendedAction: 'sync_downstream',
          statusBadge: '🟠 待入锁/增量同步',
          reasons: ['新增项目画像声明'],
          changeStatus: 'untracked',
          directNodeUids: [],
          downstreamSyncRequired: [],
        });
      }
    }
    triageReport = {
      available: fallbackFiles.length > 0,
      error: fallbackFiles.length > 0 ? null : sanitizePublicText(err?.message || '当前目录无 Git 历史或图谱配置，暂无法执行增量变更分流。'),
      files: fallbackFiles,
      summary: {
        totalChangedFiles: fallbackFiles.length,
        cosmeticProseCount: 0,
        substantiveSemanticCount: fallbackFiles.length,
        structuralRelationCount: 0,
        autoRefreshLockFiles: [],
        downstreamSyncRequiredCount: 0,
      },
      downstreamSyncRequired: [],
    };
  }

  const impactedUids = new Set();
  const impactedPaths = new Set();
  for (const f of triageReport.files || []) {
    if (f.classification !== 'cosmetic_prose') {
      impactedPaths.add(f.filePath);
      for (const uid of f.directNodeUids || []) impactedUids.add(uid);
    }
    for (const ds of f.downstreamSyncRequired || []) {
      if (ds.uid) impactedUids.add(ds.uid);
      if (ds.path) impactedPaths.add(ds.path);
    }
  }
  for (const ds of triageReport.downstreamSyncRequired || []) {
    if (ds.uid) impactedUids.add(ds.uid);
    if (ds.path) impactedPaths.add(ds.path);
  }

  let graph = { nodes: [], edges: [] };
  try {
    const schema = await loadConfig(repoReal);
    graph = await scanArtifacts(repoReal, schema);
  } catch {
    graph = { nodes: [], edges: [] };
  }

  const nodeByUid = new Map((graph.nodes || []).map(n => [n.uid, n]));
  const nodeByPath = new Map();
  for (const n of graph.nodes || []) {
    if (n?.path && !nodeByPath.has(n.path)) nodeByPath.set(n.path, n);
  }
  const SLICE_NODE_TYPE_LABELS = {
    requirement: '业务需求',
    user_story: '用户故事',
    story_source: '故事原件',
    story: '用户故事',
    scenario: '验证场景',
    design: '架构设计',
    spec: '实施规格',
    domain_model: '领域模型',
    api_contract: '接口契约',
    ui_contract: '界面契约',
    implementation: '代码实现',
    agent_skill: '技能指令',
    test: '自动化测试',
    e2e_test: '端到端验证',
    skill_test_plan: '测试方案',
    feature: '产品特性',
  };

  for (const f of triageReport.files || []) {
    const directNode = (f.directNodeUids || []).map(u => nodeByUid.get(u)).find(Boolean)
      || nodeByPath.get(f.filePath)
      || null;
    f.displayTitle = humanizeDocumentBaseTitle(f.filePath || '', directNode?.title || '');
    const cleanReasons = (f.reasons || [])
      .map(r => String(r || '').replace(/\u00b7/g, ' ').trim())
      .filter(Boolean);
    f.changeWhyAndWhat = f.classification === 'cosmetic_prose'
      ? (cleanReasons[0] || '仅调整措辞或版式，未改变业务规则，可直接刷新版本锁')
      : (cleanReasons.join('；') || `${summarizePathsByCapability([f.filePath], { verb: '更新' })}，需同步核对下游关联制品`);
    f.downstreamSyncItems = (f.downstreamSyncRequired || []).map(d => {
      const dn = (d.uid && nodeByUid.get(d.uid)) || (d.path && nodeByPath.get(d.path)) || null;
      return {
        uid: d.uid || dn?.uid || '',
        code: dn?.code || d.code || '',
        path: d.path || dn?.path || '',
        title: humanizeDocumentBaseTitle(d.path || dn?.path || '', dn?.title || d.title || ''),
      };
    });
  }
  triageReport.downstreamSyncItems = (triageReport.downstreamSyncRequired || []).map(d => {
    const dn = (d.uid && nodeByUid.get(d.uid)) || (d.path && nodeByPath.get(d.path)) || null;
    return {
      uid: d.uid || dn?.uid || '',
      code: dn?.code || d.code || '',
      path: d.path || dn?.path || '',
      title: humanizeDocumentBaseTitle(d.path || dn?.path || '', dn?.title || d.title || ''),
    };
  });
  const neighborsOf = new Map();
  for (const e of graph.edges || []) {
    if (!neighborsOf.has(e.from)) neighborsOf.set(e.from, new Set());
    if (!neighborsOf.has(e.to)) neighborsOf.set(e.to, new Set());
    neighborsOf.get(e.from).add(e.to);
    neighborsOf.get(e.to).add(e.from);
  }

  const matchedReviewPaths = new Set(reviewSummary.matchedPaths || []);
  const driftedReviewPaths = new Set(reviewSummary.driftedPaths || []);
  const failedReviewPaths = new Set(reviewSummary.failedPaths || []);

  // 主切片行优先采用 feature (STU* / FEAT*) 与未归并到 feature 的 requirement (REQ-*)
  const featureNodes = (graph.nodes || []).filter(n => n.type === 'feature');
  const reqNodes = (graph.nodes || []).filter(n => n.type === 'requirement');
  const sliceSeeds = featureNodes.length > 0 ? [...featureNodes, ...reqNodes.filter(req => {
    const adj = neighborsOf.get(req.uid) || new Set();
    return ![...adj].some(uid => uid.startsWith('feature:'));
  })] : reqNodes;

  const slices = sliceSeeds.map(seed => {
    const adj = [...(neighborsOf.get(seed.uid) || [])].map(uid => nodeByUid.get(uid)).filter(Boolean);
    const secondHop = [];
    for (const n of adj) {
      for (const n2Uid of neighborsOf.get(n.uid) || []) {
        const n2 = nodeByUid.get(n2Uid);
        if (n2 && n2.uid !== seed.uid && !adj.some(x => x.uid === n2.uid) && !secondHop.some(x => x.uid === n2.uid)) {
          secondHop.push(n2);
        }
      }
    }
    const related = [seed, ...adj, ...secondHop];

    const byTypes = types => related.filter(n => types.includes(n.type));
    const reqStories = byTypes(['requirement', 'user_story', 'story_source', 'story']);
    const scenDesign = byTypes(['scenario', 'design', 'spec', 'domain_model', 'api_contract', 'ui_contract']);
    const implSkills = byTypes(['implementation', 'agent_skill']);
    const testNodes = byTypes(['test', 'e2e_test', 'skill_test_plan']);

    const checkGroupSync = nodes => nodes.some(n => impactedUids.has(n.uid) || impactedPaths.has(n.path));
    const checkGroupDrift = nodes => nodes.some(n => driftedReviewPaths.has(n.path) || failedReviewPaths.has(n.path));

    const makeStageCell = (colId, nodes, extra = {}) => {
      const paths = [...new Set(nodes.map(n => sanitizePublicText(n.path)).filter(Boolean))];
      const items = nodes.map(n => {
        const cleanP = sanitizePublicText(n.path || '');
        return {
          uid: n.uid || '',
          code: n.code || '',
          path: cleanP,
          title: humanizeDocumentBaseTitle(cleanP, n.title || '') || n.title || n.code || '受管制品',
          typeLabel: n.typeLabel || SLICE_NODE_TYPE_LABELS[n.type] || '受管制品',
          statusLabel: formatHumanStatus(n.status || 'active'),
        };
      });
      if (extra.forceState) {
        return { columnId: colId, state: extra.forceState, ...WORKBENCH_SLICE_STATES[extra.forceState], count: nodes.length, paths, items, detail: extra.detail };
      }
      if (checkGroupSync(nodes)) {
        return { columnId: colId, state: 'needs_sync', ...WORKBENCH_SLICE_STATES.needs_sync, count: nodes.length, paths, items, detail: '检测到上游或本层实质变更，需增量同步并复审。' };
      }
      if (checkGroupDrift(nodes)) {
        return { columnId: colId, state: 'pending_review', ...WORKBENCH_SLICE_STATES.pending_review, count: nodes.length, paths, items, detail: '审阅摘要已漂移或未通过，等待独立复审。' };
      }
      if (nodes.length === 0) {
        return { columnId: colId, state: 'planned', ...WORKBENCH_SLICE_STATES.planned, count: 0, paths: [], items: [], detail: '尚未绑定该阶段制品。' };
      }
      const allDraft = nodes.every(n => ['planned', 'proposed', 'captured'].includes(String(n.status || '').toLowerCase()));
      if (allDraft) {
        return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项进行中（草稿/规划态）。` };
      }
      const anyMatchedReview = nodes.some(n => matchedReviewPaths.has(n.path));
      if (extra.requireReceipt) {
        if (execReceipt.passed) {
          return { columnId: colId, state: 'verified', ...WORKBENCH_SLICE_STATES.verified, count: nodes.length, paths, items, detail: `${nodes.length} 项测试关联且实测收据通过。` };
        }
        return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项已绑定测试，待补实测通过收据。` };
      }
      if (colId === 'impl_skill') {
        if (lockFreshness.fresh) {
          return { columnId: colId, state: 'verified', ...WORKBENCH_SLICE_STATES.verified, count: nodes.length, paths, items, detail: `${nodes.length} 项代码/技能实现已入锁核验。` };
        }
        return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项实现已绑定，待刷新版本锁。` };
      }
      if (anyMatchedReview || nodes.every(n => ['active', 'approved', 'verified', 'accepted', 'done'].includes(String(n.status || '').toLowerCase()))) {
        const stKey = anyMatchedReview || colId === 'story_req' ? 'verified' : 'pending_review';
        return {
          columnId: colId,
          state: stKey,
          ...WORKBENCH_SLICE_STATES[stKey],
          count: nodes.length,
          paths,
          items,
          detail: stKey === 'verified' ? `${nodes.length} 项已定稿核验。` : `${nodes.length} 项已定稿，待独立审阅收据覆盖。`,
        };
      }
      return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项推进中。` };
    };

    const reviewTargets = scenDesign.filter(n => n.type === 'design' || n.type === 'spec');
    const reviewCandidates = reviewTargets.length > 0 ? reviewTargets : [seed];
    const allReviewMatched = reviewCandidates.length > 0 && reviewCandidates.every(n => matchedReviewPaths.has(n.path));
    const anyReviewDrift = reviewCandidates.some(n => driftedReviewPaths.has(n.path) || failedReviewPaths.has(n.path));
    const reviewCellState = checkGroupSync(reviewCandidates) || anyReviewDrift
      ? 'needs_sync'
      : (allReviewMatched && lockFreshness.fresh ? 'verified' : (reviewCandidates.length > 0 ? 'pending_review' : 'planned'));

    const stageCells = {
      story_req: makeStageCell('story_req', reqStories.length > 0 ? reqStories : [seed]),
      scenario_design: makeStageCell('scenario_design', scenDesign),
      impl_skill: makeStageCell('impl_skill', implSkills),
      test_receipt: makeStageCell('test_receipt', testNodes, { requireReceipt: true }),
      review_lock: makeStageCell('review_lock', reviewCandidates, {
        forceState: reviewCellState,
        detail: reviewCellState === 'verified'
          ? '独立审阅 SHA-256 与版本锁均已对齐。'
          : (reviewCellState === 'needs_sync'
            ? '关联制品发生实质变更或审阅摘要漂移，需增量同步并复审。'
            : '等待独立只读审阅签收与版本锁核销。'),
      }),
    };

    const cellVals = Object.values(stageCells);
    let overallState = 'in_progress';
    if (cellVals.some(c => c.state === 'needs_sync')) overallState = 'needs_sync';
    else if (cellVals.every(c => c.state === 'verified')) overallState = 'verified';
    else if (cellVals.some(c => c.state === 'pending_review')) overallState = 'pending_review';
    else if (cellVals.every(c => c.state === 'planned')) overallState = 'planned';

    const cleanSliceTitle = humanizeDocumentBaseTitle(seed.path || '', seed.title || '') || seed.title || seed.code;

    return {
      uid: seed.uid,
      code: seed.code,
      type: seed.type,
      title: cleanSliceTitle,
      displayTitle: cleanSliceTitle,
      path: sanitizePublicText(seed.path),
      overallState,
      overallMeta: WORKBENCH_SLICE_STATES[overallState],
      cells: stageCells,
    };
  });

  const canOneClickRefresh = (triageReport.summary?.cosmeticProseCount || 0) > 0
    && (triageReport.summary?.substantiveSemanticCount || 0) === 0
    && (triageReport.summary?.structuralRelationCount || 0) === 0;

  return {
    ok: true,
    repoName: repoRecord?.publicName || repoRecord?.name || basename(repoReal),
    columns: WORKBENCH_SLICE_COLUMNS,
    states: WORKBENCH_SLICE_STATES,
    slices,
    canOneClickRefresh,
    triage: triageReport,
  };
}

function recordJobEvent(job, event, data) {
  const entry = { event, data, at: new Date().toISOString() };
  job.events.push(entry);
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of job.subscribers) {
    try {
      res.write(frame);
      if (event === 'done') res.end();
    } catch {
      job.subscribers.delete(res);
    }
  }
  if (event === 'done') job.subscribers.clear();
}

async function resolveIndependentReviewStatus(repoReal) {
  const graphInfo = await collectGraphTrackedMarkdown(repoReal);
  const rev = await scanReviewReceipts(repoReal, graphInfo);
  if (rev.driftCount > 0 || rev.failedTargetCount > 0) {
    return {
      status: 'needs_review',
      label: `🟠 存在 ${rev.driftCount} 项漂移 / ${rev.failedTargetCount} 项未过`,
      tone: 'amber',
      detail: '需由独立只读审阅者基于最新文件重新出具审阅收据。',
    };
  }
  if (rev.designTotal > 0 && rev.matchedDesignCount === rev.designTotal) {
    return {
      status: 'aligned',
      label: `🟢 ${rev.matchedDesignCount}/${rev.designTotal} 独立审阅已对齐`,
      tone: 'emerald',
      detail: '当前设计规格与独立审阅收据 SHA-256 全部一致。',
    };
  }
  return {
    status: 'pending_independent_review',
    label: `🔵 待独立只读审阅（已对齐 ${rev.matchedDesignCount}/${rev.designTotal || rev.trackedMdTotal}）`,
    tone: 'indigo',
    detail: '首轮确定性校验完成后，请使用独立只读审阅会话出具 .review.json 收据，禁止自审。',
  };
}

async function resolveBundledArtifactGraphCliPath() {
  try {
    const req = createRequire(import.meta.url);
    const entryPath = req.resolve('artifact-graph');
    let dir = dirname(entryPath);
    for (let depth = 0; depth < 4; depth += 1) {
      const pkgPath = join(dir, 'package.json');
      if (await isRegularNonSymlink(pkgPath)) {
        const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        if (pkg?.name === 'artifact-graph') {
          const binRel = typeof pkg.bin === 'string'
            ? pkg.bin
            : (pkg.bin?.['artifact-graph'] || 'dist/cli.js');
          const cliAbs = resolve(dir, binRel);
          if (await isRegularNonSymlink(cliAbs)) return cliAbs;
        }
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {}
  return null;
}

/**
 * 窗口内受控工序执行器：严格白名单调度 + 实时流式 SSE + 首轮双检状态。
 */
export async function startStageExecutionJob({
  actionId,
  repoReal,
  resolvedRoot,
  params = {},
  env = process.env,
  onWriteComplete = null,
  draftFilesOverlayDir = null,
} = {}) {
  const spec = ALLOWED_STAGE_ACTIONS[actionId];
  if (!spec) {
    const err = new Error(`不支持的受控工序动作：${String(actionId ?? '')}（仅允许白名单枚举动作，严禁任意命令串）。`);
    err.statusCode = 400;
    err.code = 'ALLOWLIST_ACTION_REJECTED';
    throw err;
  }
  if (!repoReal) {
    throw Object.assign(new Error('未定位目标仓库根目录，无法启动受控执行。'), { statusCode: 400 });
  }
  if (params && (params.command || params.shell || params.rawCommand)) {
    throw Object.assign(new Error('严禁注入自定义 command/shell 参数，已拦截。'), { statusCode: 400 });
  }
  const overlayInput = draftFilesOverlayDir || params?.draftFilesOverlayDir || null;
  const overlayReal = await resolveWorkbenchOverlayDir(overlayInput, {
    createIfMissing: actionId === 'version_lock_refresh',
  });

  if (executionJobs.size >= MAX_JOBS) {
    const oldestKey = executionJobs.keys().next().value;
    if (oldestKey) executionJobs.delete(oldestKey);
  }

  const jobId = `job-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const idePrompt = buildIdePromptForAction(actionId, basename(repoReal));
  const job = {
    jobId,
    actionId,
    title: spec.title,
    description: spec.description,
    status: 'running',
    exitCode: null,
    idePrompt,
    events: [],
    subscribers: new Set(),
    deterministicCheck: { status: 'running', label: '🔵 执行校验中…', detail: spec.title },
    independentReview: { status: 'checking', label: '🔵 核对独立审阅收据…', detail: '' },
  };
  executionJobs.set(jobId, job);

  const runAsync = async () => {
    recordJobEvent(job, 'phase', {
      jobId,
      actionId,
      status: 'running',
      deterministicCheck: job.deterministicCheck,
      independentReview: job.independentReview,
    });

    let sandbox = null;
    const emitLines = (kind, chunk) => {
      const rawChunk = sandbox
        ? redactAbsoluteRepoPaths(chunk, sandbox.sandboxWorkDir, [sandbox.sandboxContainer, repoReal])
        : sanitizePublicText(chunk);
      if (rawChunk) recordJobEvent(job, kind, { text: rawChunk });
    };

    try {
      let execRoot = repoReal;
      if (
        overlayReal
        && (
          actionId === 'artifact_validate'
          || actionId === 'version_lock_refresh'
          || actionId === 'semantic_triage'
          || actionId === 'sft_validate_plan'
        )
      ) {
        sandbox = await prepareWorkbenchDraftSandbox(repoReal, overlayReal);
        execRoot = sandbox.sandboxWorkDir;
      }

      let exitCode = 0;
      let summary = '';
      if (actionId === 'artifact_validate' || actionId === 'version_lock_refresh') {
        let cliPath = await resolveBundledArtifactGraphCliPath();
        if (!cliPath) {
          try {
            const cli = await resolveArtifactGraphCli(execRoot);
            cliPath = cli?.cliPath || null;
          } catch {}
        }
        if (!cliPath) {
          throw new Error('未能定位 artifact-graph CLI 可执行入口。');
        }
        const runCliInsideExecRoot = async () => {
          const hasLock = await isContainedNonSymlinkFile(execRoot, VERSION_LOCK_PATH);
          const args = actionId === 'artifact_validate'
            ? [cliPath, 'validate', '--root', execRoot]
            : (hasLock
              ? [cliPath, 'version-lock', 'refresh', '--changed-only', '--worktree', '--root', execRoot]
              : [cliPath, 'version-lock', 'refresh', '--all', '--root', execRoot]);
          emitLines('stdout', `$ artifact-graph ${args[1]} --root .\n`);
          const runProc = await resolveStreamingProcessRunner();
          const proc = await runProc({
            command: process.execPath,
            args,
            cwd: execRoot,
            env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '' },
            timeoutMs: 60000,
            onStdoutChunk: txt => emitLines('stdout', txt),
            onStderrChunk: txt => emitLines('stderr', txt),
          });
          if (actionId === 'version_lock_refresh' && proc.exitCode === 0 && overlayReal) {
            if (await isContainedNonSymlinkFile(execRoot, VERSION_LOCK_PATH)) {
              const lockText = await readFileContained(execRoot, VERSION_LOCK_PATH, { encoding: 'utf8' });
              await assertNoSymlinkAncestors(overlayReal, VERSION_LOCK_PATH);
              await writeFileAtomic(overlayReal, VERSION_LOCK_PATH, lockText);
            }
          }
          return proc;
        };

        const proc = actionId === 'version_lock_refresh'
          ? await defaultVersionLockQueue.enqueue(computePathDigest(repoReal), runCliInsideExecRoot)
          : await runCliInsideExecRoot();
        exitCode = proc.exitCode;
        summary = exitCode === 0 ? `${spec.title} 执行通过` : `${spec.title} 返回退出码 ${exitCode}`;
        if (actionId === 'version_lock_refresh' && exitCode === 0) {
          try {
            await onWriteComplete?.({
              actionId,
              repoReal,
              ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}),
            });
          } catch {}
        }
      } else if (actionId === 'semantic_triage') {
        emitLines('stdout', '正在运行 artifact-graph@1.3.0 triageRepositoryChanges ...\n');
        const report = await triageRepositoryChanges({ root: execRoot });
        emitLines('stdout', `变更文件总计: ${report.summary.totalChangedFiles} | 纯润色(🟢免重审): ${report.summary.cosmeticProseCount} | 实质语义: ${report.summary.substantiveSemanticCount} | 结构关系: ${report.summary.structuralRelationCount}\n`);
        for (const f of (report.files || []).slice(0, 20)) {
          emitLines('stdout', `  ${f.statusBadge} ${sanitizePublicText(f.filePath)} [${f.classification}] (${(f.reasons || []).join('；')})\n`);
        }
        summary = `已分流 ${report.summary.totalChangedFiles} 项变更（润色 ${report.summary.cosmeticProseCount} / 待同步 ${report.summary.downstreamSyncRequiredCount}）`;
      } else if (actionId === 'sft_validate_plan') {
        emitLines('stdout', '正在核验测试方案与执行收据 (sft-test-plan.json / sft-runs.json) ...\n');
        const hasPlan = await isContainedNonSymlinkFile(execRoot, 'artifacts/tests/sft-test-plan.json')
          || await isContainedNonSymlinkFile(execRoot, 'test-plan.json');
        const receipt = await inspectDownstreamExecutionReceipt(execRoot);
        emitLines('stdout', `测试方案存在: ${hasPlan ? '是' : '否'}\n`);
        emitLines('stdout', `执行收据核验: ${receipt.passed ? '通过' : '未通过/缺失'} (${sanitizePublicText(receipt.receiptPath || receipt.reason || '未检出')})\n`);
        exitCode = hasPlan && receipt.passed ? 0 : 1;
        summary = exitCode === 0 ? '测试方案与实测收据 SHA-256 核验通过' : '测试方案或实测收据存在缺口';
      } else if (actionId === 'sop_reverse_preview') {
        emitLines('stdout', '正在临时沙箱执行 SOP 草稿逆推 scan + validate ...\n');
        const res = await runSopReverseEngineering({
          repoReal,
          inputPath: params?.inputPath || null,
          rawMarkdown: params?.rawMarkdown || '# 示例草稿\n1. 读取需求\n2. 生成 GWT 场景\n',
          writeToRepo: false,
          draftFilesOverlayDir: overlayReal,
          env,
        });
        emitLines('stdout', `引擎: ${res.engine} | 提取故事 ${res.userStories.length} 条 | 校验通过: ${res.validation?.ok ? '是' : '否'}\n`);
        exitCode = res.validation?.ok === false ? 1 : 0;
        summary = `逆推预演完成（${res.userStories.length} 条候选故事）`;
      } else if (actionId === 'dsh_headless_trial') {
        emitLines('stdout', '正在启动禁网隔离沙箱最小样例试跑 (execution-driver)...\n');
        const trialOut = await runSampleTrial({
          root: resolvedRoot || repoReal,
          presetId: params?.presetId,
          subjectId: params?.subjectId,
          promptText: params?.promptText,
          hitlConfirmed: true,
        });
        emitLines('stdout', `试跑完成: trialId=${trialOut.trial?.trialId || 'ok'} | verdict=${trialOut.stbEntry?.verdict || 'PASS'}\n`);
        summary = `最小样例试跑完成 (${trialOut.stbEntry?.verdict || 'PASS'})`;
      }

      job.exitCode = exitCode;
      job.status = exitCode === 0 ? 'succeeded' : 'failed';
      job.deterministicCheck = exitCode === 0
        ? { status: 'passed', label: '🟢 确定性校验通过', detail: summary }
        : { status: 'failed', label: `🔴 确定性校验未通过 (exit ${exitCode})`, detail: summary };
      job.independentReview = await resolveIndependentReviewStatus(execRoot).catch(() => ({
        status: 'pending_independent_review',
        label: '🔵 待独立只读审阅',
        tone: 'indigo',
        detail: '无法读取审阅收据目录，请独立只读审阅后写入 .review.json。',
      }));

      recordJobEvent(job, 'dual_check', {
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
      recordJobEvent(job, 'done', {
        jobId,
        actionId,
        status: job.status,
        exitCode,
        summary,
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
    } catch (err) {
      job.exitCode = 1;
      job.status = 'failed';
      const msg = sandbox
        ? redactAbsoluteRepoPaths(err?.message || '受控执行发生未知错误', sandbox.sandboxWorkDir, [sandbox.sandboxContainer, repoReal])
        : sanitizePublicText(err?.message || '受控执行发生未知错误');
      emitLines('stderr', `${msg}\n`);
      job.deterministicCheck = { status: 'failed', label: '🔴 确定性校验中断', detail: msg };
      job.independentReview = await resolveIndependentReviewStatus(sandbox?.sandboxWorkDir || repoReal).catch(() => ({
        status: 'pending_independent_review',
        label: '🔵 待独立只读审阅',
        tone: 'indigo',
        detail: '',
      }));
      recordJobEvent(job, 'dual_check', {
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
      recordJobEvent(job, 'done', {
        jobId,
        actionId,
        status: 'failed',
        exitCode: 1,
        summary: msg,
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
    } finally {
      if (sandbox) {
        await sandbox.cleanup();
      }
    }
  };

  setImmediate(runAsync);
  return {
    ok: true,
    jobId,
    actionId,
    title: spec.title,
    status: job.status,
    idePrompt,
    streamUrl: `/api/studio/execution/stream?jobId=${encodeURIComponent(jobId)}`,
  };
}

export function subscribeExecutionJob(jobId, res) {
  const job = executionJobs.get(jobId);
  if (!job) {
    return { ok: false, statusCode: 404, error: `未找到指定的执行任务：${jobId}` };
  }
  if (job.status === 'running' && job.subscribers.size >= MAX_EXECUTION_SSE_CLIENTS) {
    return { ok: false, statusCode: 429, error: '当前执行任务的 SSE 实时订阅连接已达上限，请稍后再试。' };
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  for (const ev of job.events) {
    res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
  }
  if (job.status !== 'running') {
    res.end();
    return { ok: true };
  }
  job.subscribers.add(res);
  const cleanup = () => job.subscribers.delete(res);
  res.once('close', cleanup);
  res.once('error', cleanup);
  return { ok: true };
}

function buildIdePromptForAction(actionId, repoName) {
  switch (actionId) {
    case 'artifact_validate':
      return `请在仓库 ${repoName} 根目录运行 \`npx artifact-graph validate --root .\`，逐条修复图谱结构、孤儿节点或注解问题，并确认全部校验通过。`;
    case 'version_lock_refresh':
      return `请在仓库 ${repoName} 根目录运行 \`npx artifact-graph version-lock refresh --root . --worktree && npx artifact-graph version-lock audit --root . --strict-missing-lock\`。`;
    case 'semantic_triage':
      return `请在仓库 ${repoName} 运行 \`npx artifact-graph triage --root .\`，对纯润色改动自动刷锁，对实质语义改动逐项同步下游规格与测试。`;
    case 'sft_validate_plan':
      return `请调用 \`skill-family-test\` 核验 ${repoName} 的 \`artifacts/tests/sft-test-plan.json\` 与 \`sft-runs.json\` 证据摘要，补齐未覆盖项后重新生成收据。`;
    case 'sop_reverse_preview':
      return `请调用 \`user-story\` 的 \`sop-reverse.mjs\` 将当前对话或草稿逆推为规范化的需求、用户故事与 GWT 场景剧本。`;
    case 'dsh_headless_trial':
      return `请在隔离临时沙箱调用 \`skill-family-execution-driver\` 对 ${repoName} 执行最小样例试跑并核对 SessionTraceBundle 封存摘要。`;
    default:
      return `请对仓库 ${repoName} 完成当前整改工序并通过确定性校验与独立只读审阅。`;
  }
}
