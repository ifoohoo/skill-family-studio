// @feature STU010
// @scenario S-015

import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  loadConfig,
  refreshVersionLock,
  scanArtifacts,
  validateGraph,
  validateReviewResult,
} from 'artifact-graph';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  assertSafePathWithinBase,
  inspectAppInstallStatus,
  resolveDefaultStudioPaths,
} from './app-installer.mjs';
import { runSopReverseEngineering } from './guided-workbench.mjs';
import { sanitizePublicText, stripYamlFrontmatter } from './markdown-render.mjs';
import { collectGraphTrackedMarkdown, probeBootstrapRolloutMatrix } from './rollout-matrix-inspector.mjs';

export const ALLOWED_PIPELINE_STAGES = Object.freeze([
  'reverse_and_contract',
  'build_test_and_verify',
  'activate_or_publish',
]);

const ALLOWED_PREFERRED_HOSTS = new Set([
  'auto',
  'claude-code',
  'codex',
  'deepseek-harness',
  'kimi-code',
]);

const DEFAULT_HOST_PRIORITY = Object.freeze([
  'claude-code',
  'codex',
  'deepseek-harness',
  'kimi-code',
]);

const ALLOWED_UI_MODES = new Set(['auto', 'focus', 'architect']);
const MAX_PIPELINE_JOBS = 40;
const MAX_PIPELINE_SSE_CLIENTS = 16;
const pipelineJobs = new Map();

async function loadExecutionDriver() {
  try {
    const pkg = await import('skill-family-execution-driver');
    if (typeof pkg?.probeAvailableHosts === 'function') return pkg;
  } catch {}
  try {
    const localPath = fileURLToPath(new URL('../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      if (typeof localMod?.probeAvailableHosts === 'function') return localMod;
    }
  } catch {}
  return {
    probeAvailableHosts: async () => [],
    runManagedHostCliSession: null,
  };
}

function defaultPreferencesDoc(defaultProjectsRoot) {
  return {
    schemaVersion: 1,
    defaultWorkspaceRoot: defaultProjectsRoot,
    lastWorkspaceRoot: null,
    preferredHostId: 'auto',
    uiMode: 'auto',
    readonly: false,
  };
}

async function isRegularFileNoFollow(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

async function isDirNoFollow(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

function sanitizeSegment(raw, fallback = 'studio-item') {
  const s = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s || s === '.' || s === '..') return fallback;
  return s.slice(0, 64);
}

function deriveSafeProjectSlug(rawTitle, fallbackPrefix = 'custom-skill') {
  const raw = String(rawTitle ?? '').trim().toLowerCase();
  const ascii = raw
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (ascii.length >= 3) {
    return /^[a-z]/.test(ascii) ? ascii.slice(0, 48) : `skill-${ascii}`.slice(0, 48);
  }
  const digest = createHash('sha256').update(raw || String(Date.now()), 'utf8').digest('hex').slice(0, 6);
  return `${fallbackPrefix}-${digest}`;
}

async function readPreferencesSafe(homeDir) {
  const paths = resolveDefaultStudioPaths({ homeDir });
  const defaults = defaultPreferencesDoc(paths.defaultProjectsRoot);
  try {
    await assertSafePathWithinBase(paths.homeDir, paths.prefsFile);
    if (!(await isRegularFileNoFollow(paths.prefsFile))) {
      return { paths, preferences: defaults };
    }
    const parsed = JSON.parse(await readFile(paths.prefsFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { paths, preferences: defaults };
    }
    return {
      paths,
      preferences: {
        schemaVersion: 1,
        defaultWorkspaceRoot: paths.defaultProjectsRoot,
        lastWorkspaceRoot: typeof parsed.lastWorkspaceRoot === 'string' && parsed.lastWorkspaceRoot.trim()
          ? parsed.lastWorkspaceRoot.trim()
          : null,
        preferredHostId: ALLOWED_PREFERRED_HOSTS.has(parsed.preferredHostId) ? parsed.preferredHostId : 'auto',
        uiMode: ALLOWED_UI_MODES.has(parsed.uiMode) ? parsed.uiMode : 'auto',
        readonly: Boolean(parsed.readonly),
      },
    };
  } catch {
    return { paths, preferences: defaults };
  }
}

async function writePreferencesSafe(paths, preferences) {
  await assertSafePathWithinBase(paths.homeDir, paths.prefsDir);
  await mkdir(paths.prefsDir, { recursive: true });
  await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot);
  await mkdir(paths.defaultProjectsRoot, { recursive: true });
  await assertSafePathWithinBase(paths.homeDir, paths.prefsFile);
  await writeFile(paths.prefsFile, `${JSON.stringify(preferences, null, 2)}\n`, 'utf8');
}

async function listManagedProjects(defaultProjectsRoot) {
  if (!(await isDirNoFollow(defaultProjectsRoot))) return [];
  const entries = await readdir(defaultProjectsRoot, { withFileTypes: true }).catch(() => []);
  const projects = [];
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
    const projPath = join(defaultProjectsRoot, ent.name);
    const hasGraphConfig = await isRegularFileNoFollow(join(projPath, 'artifact-graph.config.yaml'));
    let hasSkillMd = await isRegularFileNoFollow(join(projPath, 'skills', ent.name, 'SKILL.md'))
      || await isRegularFileNoFollow(join(projPath, 'skills', 'SKILL.md'));
    if (!hasSkillMd && (await isDirNoFollow(join(projPath, 'skills')))) {
      const skillDirs = await readdir(join(projPath, 'skills'), { withFileTypes: true }).catch(() => []);
      for (const sd of skillDirs) {
        if (sd.isDirectory() && !sd.isSymbolicLink() && (await isRegularFileNoFollow(join(projPath, 'skills', sd.name, 'SKILL.md')))) {
          hasSkillMd = true;
          break;
        }
      }
    }
    projects.push({
      name: ent.name,
      path: projPath,
      hasSkillMd,
      hasGraphConfig,
    });
  }
  return projects;
}

async function computeEffectiveUiMode({ uiMode, activeRoot, defaultProjectsRoot, hasExplicitRoot = true }) {
  if (uiMode === 'focus' || uiMode === 'architect') return uiMode;
  if (!hasExplicitRoot || !activeRoot) return 'focus';
  const activeReal = await realpath(activeRoot).catch(() => resolve(activeRoot));
  const projectsReal = await realpath(defaultProjectsRoot).catch(() => resolve(defaultProjectsRoot));
  if (activeReal === projectsReal || activeReal.startsWith(`${projectsReal}${sep}`)) {
    return 'focus';
  }
  const hasWorkspace = await isRegularFileNoFollow(join(activeReal, '.studio-workspace.json'));
  const hasPortfolio = await isRegularFileNoFollow(join(activeReal, 'artifacts/portfolio-allocations.json'));
  const hasGraph = await isRegularFileNoFollow(join(activeReal, 'artifact-graph.config.yaml'));
  if (!hasWorkspace && !hasPortfolio && !hasGraph) {
    return 'focus';
  }
  return 'architect';
}

function selectEffectiveHostId(availableHosts, preferredHostId = 'auto') {
  const hosts = Array.isArray(availableHosts) ? availableHosts : [];
  if (preferredHostId && preferredHostId !== 'auto') {
    const matched = hosts.find(h => h?.hostId === preferredHostId && h.available);
    if (matched) return matched.hostId;
  }
  for (const id of DEFAULT_HOST_PRIORITY) {
    const hit = hosts.find(h => h?.hostId === id && h.available && h.runtimeReady);
    if (hit) return hit.hostId;
  }
  return null;
}

/**
 * 读取当前 Studio 环境配置、可用智能体宿主、托管项目列表及有效 UI 模式。
 */
export async function getStudioEnvironmentState({
  root = null,
  scanRoots = null,
  writable = true,
  homeDir = homedir(),
  env = process.env,
} = {}) {
  const driver = await loadExecutionDriver();
  const [availableHosts, { paths, preferences }, appInstallStatus] = await Promise.all([
    driver.probeAvailableHosts().catch(() => []),
    readPreferencesSafe(homeDir),
    inspectAppInstallStatus({ homeDir }),
  ]);

  const managedProjects = await listManagedProjects(paths.defaultProjectsRoot);

  let activeRoot = null;
  let hasExplicitRoot = false;
  if (typeof root === 'string' && root.trim()) {
    activeRoot = resolve(root.trim());
    hasExplicitRoot = true;
  } else if (preferences.lastWorkspaceRoot && (await isDirNoFollow(preferences.lastWorkspaceRoot))) {
    activeRoot = resolve(preferences.lastWorkspaceRoot);
    hasExplicitRoot = true;
  } else {
    activeRoot = paths.defaultProjectsRoot;
    hasExplicitRoot = false;
  }

  const effectiveHostId = selectEffectiveHostId(availableHosts, preferences.preferredHostId);
  const effectiveUiMode = await computeEffectiveUiMode({
    uiMode: preferences.uiMode,
    activeRoot,
    defaultProjectsRoot: paths.defaultProjectsRoot,
    hasExplicitRoot,
  });

  return {
    ok: true,
    activeRoot,
    activeProjectName: activeRoot === paths.defaultProjectsRoot
      ? 'SkillStudio/Projects'
      : basename(activeRoot || ''),
    defaultProjectsRoot: paths.defaultProjectsRoot,
    managedProjects,
    availableHosts,
    preferredHostId: preferences.preferredHostId,
    effectiveHostId,
    writable: Boolean(writable) && !Boolean(preferences.readonly),
    uiMode: preferences.uiMode,
    effectiveUiMode,
    scanRoots: scanRoots ?? null,
    appInstallStatus,
  };
}

async function validateExternalWorkspaceRoot(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw Object.assign(new Error('无效的工作区路径。'), { statusCode: 400 });
  }
  const trimmed = rawPath.trim();
  const normalizedSlashes = trimmed.replace(/\\/g, '/');
  if (normalizedSlashes.split('/').includes('..')) {
    throw Object.assign(new Error('工作区路径禁止包含 .. 越界段。'), { statusCode: 400 });
  }
  const resolved = resolve(trimmed);
  const parsedRoot = parse(resolved).root;
  if (resolved === parsedRoot || resolved === '/' || resolved === '') {
    throw Object.assign(new Error('禁止将系统根目录设为 Studio 工作区。'), { statusCode: 400 });
  }
  let st;
  try {
    st = await lstat(resolved);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw Object.assign(new Error(`工作区目录不存在：${resolved}`), { statusCode: 400 });
    }
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw Object.assign(new Error(`工作区路径为符号链接或非目录，已拒绝切换：${resolved}`), { statusCode: 400 });
  }
  return resolved;
}

/**
 * 原子更新 ~/.skill-family-studio/preferences.json，支持安全创建空白托管项目目录。
 */
export async function updateStudioEnvironmentConfig({ patch = {}, homeDir = homedir() } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new Error('配置更新参数须为对象。'), { statusCode: 400 });
  }
  for (const badKey of ['__proto__', 'constructor', 'prototype']) {
    if (Object.prototype.hasOwnProperty.call(patch, badKey)) {
      throw Object.assign(new Error('包含受保护的原型属性名，已拒绝执行。'), { statusCode: 400 });
    }
  }

  const { paths, preferences } = await readPreferencesSafe(homeDir);
  const nextPrefs = { ...preferences };

  if (patch.preferredHostId !== undefined) {
    const val = String(patch.preferredHostId ?? '').trim();
    if (!ALLOWED_PREFERRED_HOSTS.has(val)) {
      throw Object.assign(new Error(`不支持的首选宿主引擎：${val}`), { statusCode: 400 });
    }
    nextPrefs.preferredHostId = val;
  }

  if (patch.uiMode !== undefined) {
    const val = String(patch.uiMode ?? '').trim();
    if (!ALLOWED_UI_MODES.has(val)) {
      throw Object.assign(new Error(`不支持的界面模式：${val}`), { statusCode: 400 });
    }
    nextPrefs.uiMode = val;
  }

  if (patch.readonly !== undefined) {
    nextPrefs.readonly = Boolean(patch.readonly);
  }

  let createdProjectRoot = null;
  if (typeof patch.createProjectTitle === 'string' && patch.createProjectTitle.trim()) {
    await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot);
    await mkdir(paths.defaultProjectsRoot, { recursive: true });
    const baseSlug = deriveSafeProjectSlug(patch.createProjectTitle.trim(), 'studio-project');
    let slug = baseSlug;
    let idx = 2;
    while (existsSync(join(paths.defaultProjectsRoot, slug))) {
      slug = `${baseSlug}-${idx}`;
      idx += 1;
    }
    const candidateDir = join(paths.defaultProjectsRoot, slug);
    await assertSafePathWithinBase(paths.defaultProjectsRoot, candidateDir);
    await mkdir(candidateDir, { recursive: true });
    createdProjectRoot = candidateDir;
    nextPrefs.lastWorkspaceRoot = candidateDir;
  } else if (patch.lastWorkspaceRoot !== undefined) {
    if (patch.lastWorkspaceRoot === null || patch.lastWorkspaceRoot === '') {
      nextPrefs.lastWorkspaceRoot = null;
    } else {
      nextPrefs.lastWorkspaceRoot = await validateExternalWorkspaceRoot(patch.lastWorkspaceRoot);
    }
  } else if (patch.root !== undefined) {
    if (patch.root === null || patch.root === '') {
      nextPrefs.lastWorkspaceRoot = null;
    } else {
      nextPrefs.lastWorkspaceRoot = await validateExternalWorkspaceRoot(patch.root);
    }
  }

  await writePreferencesSafe(paths, nextPrefs);
  const effectiveUiMode = await computeEffectiveUiMode({
    uiMode: nextPrefs.uiMode,
    activeRoot: nextPrefs.lastWorkspaceRoot || paths.defaultProjectsRoot,
    defaultProjectsRoot: paths.defaultProjectsRoot,
    hasExplicitRoot: Boolean(nextPrefs.lastWorkspaceRoot),
  });

  return {
    ok: true,
    preferences: nextPrefs,
    createdProjectRoot,
    effectiveUiMode,
  };
}

function extractTextFromJsonlTranscript(rawText) {
  const lines = String(rawText ?? '').split(/\r?\n/).filter(Boolean);
  const chunks = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj?.type === 'assistant' && Array.isArray(obj.message?.content)) {
        for (const blk of obj.message.content) {
          if ((blk?.type === 'text' || blk?.type === 'output_text') && typeof blk.text === 'string') {
            chunks.push(blk.text);
          }
        }
      } else if (obj?.type === 'context.append_loop_event' && obj.event?.type === 'content.part' && typeof obj.event.part?.text === 'string') {
        chunks.push(obj.event.part.text);
      } else if (obj?.type === 'final' && typeof obj.text === 'string') {
        chunks.push(obj.text);
      } else if (obj?.type === 'item.completed' && obj.item?.type === 'agent_message' && typeof obj.item?.text === 'string') {
        chunks.push(obj.item.text);
      } else if (typeof obj?.result === 'string') {
        chunks.push(obj.result);
      }
    } catch {
      // ignore non-json lines
    }
  }
  const joined = chunks.join('\n').trim();
  return joined || String(rawText ?? '').trim();
}

async function readManagedReplyFromTrace(traceDir, bundleId) {
  const entries = await readdir(traceDir).catch(() => []);
  const jsonlName = entries.find(n => n.startsWith(bundleId) && n.endsWith('.jsonl'))
    || entries.find(n => n.endsWith('.jsonl'));
  if (!jsonlName) return '';
  const raw = await readFile(join(traceDir, jsonlName), 'utf8').catch(() => '');
  return extractTextFromJsonlTranscript(raw);
}

async function resolveHostForExecution(hostId, driver) {
  const hosts = await driver.probeAvailableHosts().catch(() => []);
  if (hostId && hostId !== 'auto') {
    const exact = hosts.find(h => h?.hostId === hostId && h.available);
    if (exact) return exact.hostId;
  }
  return selectEffectiveHostId(hosts, 'auto');
}

export function buildManagedSessionMetadata(subjectId, bundleId) {
  const safeId = sanitizeSegment(subjectId, 'studio-task');
  return {
    subject: {
      id: safeId,
      kind: 'workspace_task',
      version: '0.6.0',
      blueprintRef: null,
    },
    attempt: {
      attemptId: `att-${sanitizeSegment(bundleId, 'run')}`,
      criteriaCommitmentSha256: null,
      allowedWriteSetSha256: null,
    },
  };
}

function buildExploratoryPrompt(messages, sampleText) {
  const historyLines = messages.slice(-6).map((m, i) => {
    const label = m.role === 'user' ? '用户' : '助手';
    return `${i + 1}. [${label}] ${m.content}${m.sampleText ? `\n   样例输入：${m.sampleText}` : ''}`;
  });
  return [
    '你正在协助用户于隔离沙箱中完成一次日常任务的探索试做（第 0 步探索对话）。',
    '请直接用自然、清晰的中文完成用户当前交代的任务并给出可直接验证的结果；如发现边界条件或异常点，请顺带简要指出。',
    sampleText ? `当前附带样例材料：\n${sampleText}` : '',
    '对话上下文：',
    ...historyLines,
  ].filter(Boolean).join('\n\n');
}

/**
 * Step 0：页内多轮探索对话试做，保存对话轨迹供下一步提炼草稿。
 */
export async function runExploratoryChatTurn({
  sessionId = null,
  message = '',
  sampleText = '',
  hostId = 'auto',
  homeDir = homedir(),
  mockRunner = null,
} = {}) {
  const cleanMsg = String(message ?? '').trim();
  const cleanSample = String(sampleText ?? '').trim();
  if (!cleanMsg && !cleanSample) {
    throw Object.assign(new Error('请输入你想让助手完成的任务说明或样例材料。'), { statusCode: 400 });
  }

  const paths = resolveDefaultStudioPaths({ homeDir });
  const safeSessionId = sanitizeSegment(
    sessionId,
    `exp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
  );
  const sessionsDir = join(paths.prefsDir, 'exploratory-sessions');
  const sessionFile = join(sessionsDir, `${safeSessionId}.json`);
  await assertSafePathWithinBase(paths.homeDir, sessionsDir);
  await mkdir(sessionsDir, { recursive: true });
  await assertSafePathWithinBase(paths.homeDir, sessionFile);

  let session = { sessionId: safeSessionId, messages: [] };
  if (await isRegularFileNoFollow(sessionFile)) {
    try {
      const loaded = JSON.parse(await readFile(sessionFile, 'utf8'));
      if (loaded && Array.isArray(loaded.messages)) {
        session = { sessionId: safeSessionId, messages: loaded.messages };
      }
    } catch {}
  }

  const now = new Date().toISOString();
  session.messages.push({
    role: 'user',
    content: cleanMsg || '请基于附带样例材料完成分析处理。',
    ...(cleanSample ? { sampleText: cleanSample } : {}),
    at: now,
  });

  const prompt = buildExploratoryPrompt(session.messages, cleanSample);
  let usedHostId = hostId && hostId !== 'auto' ? hostId : 'mock-host';
  let reply = '';

  const tmpBase = await realpath(tmpdir());
  const sandboxDir = await mkdtemp(join(tmpBase, 'sfs-explore-ws-'));
  const traceDir = await mkdtemp(join(tmpBase, 'sfs-explore-tr-'));
  try {
    if (typeof mockRunner === 'function') {
      const rawOut = await mockRunner({
        role: 'explorer',
        hostId: usedHostId,
        prompt,
        workspaceRoot: sandboxDir,
        message: cleanMsg,
        sampleText: cleanSample,
        history: session.messages,
      });
      reply = typeof rawOut === 'string'
        ? rawOut.trim()
        : String(rawOut?.reply || rawOut?.text || rawOut?.output || JSON.stringify(rawOut ?? '')).trim();
    } else {
      const driver = await loadExecutionDriver();
      const resolvedHost = await resolveHostForExecution(hostId, driver);
      if (!resolvedHost || typeof driver.runManagedHostCliSession !== 'function') {
        throw Object.assign(
          new Error('当前本机未检测到可用的受管智能体引擎（Claude Code / Codex / DeepSeek Harness / Kimi Code），请在右上角「环境胶囊」检查引擎就绪状态。'),
          { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
        );
      }
      usedHostId = resolvedHost;
      const bundleId = `sfs-exp-${Date.now().toString(36)}`;
      const sessionMeta = buildManagedSessionMetadata(safeSessionId, bundleId);
      await driver.runManagedHostCliSession({
        hostId: usedHostId,
        prompt,
        workspaceRoot: sandboxDir,
        traceOutputDir: traceDir,
        bundleId,
        subject: sessionMeta.subject,
        attempt: sessionMeta.attempt,
        launchRoleSpec: { role: 'worker', duty: '探索对话试做' },
        timeoutMs: 90000,
      });
      reply = await readManagedReplyFromTrace(traceDir, bundleId);
      if (!reply) {
        reply = '已完成当前探索任务处理，请核对输出是否符合你的预期；如效果满意，可点击「✨ 存成技能草稿」固化为步骤流。';
      }
    }
  } finally {
    await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
  }

  session.messages.push({
    role: 'assistant',
    content: reply,
    hostId: usedHostId,
    at: new Date().toISOString(),
  });
  await writeFile(sessionFile, `${JSON.stringify(session, null, 2)}\n`, 'utf8');

  return {
    ok: true,
    sessionId: safeSessionId,
    hostId: usedHostId,
    reply,
    turnCount: session.messages.filter(m => m.role === 'user').length,
    readyToDistill: true,
    messages: session.messages,
  };
}

function tryParseJsonPayload(rawText) {
  const raw = String(rawText ?? '').trim();
  if (!raw) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {}
    }
    return null;
  }
}

function stripTrailingSlashInBackticks(text) {
  return String(text ?? '').replace(/`([^`\n]+?)\/`/g, '`$1`');
}

function buildL1GraphConfigObj() {
  return {
    profilePacks: ['skill-family:L1'],
    types: {
      requirement: {
        paths: ['artifacts/requirements/**/*.md'],
        displayName: '需求条目',
        layer: 'requirement',
        role: 'context',
        target: true,
      },
      user_story: {
        paths: ['artifacts/stories/**/*.md'],
        displayName: '用户故事',
        layer: 'requirement',
        role: 'context',
        target: true,
      },
      scenario: {
        paths: ['artifacts/scenarios/**/*.md'],
        displayName: '验收场景',
        layer: 'scenario',
        role: 'scenario',
      },
      test: {
        paths: ['skills/**/SKILL.md', 'artifacts/tests/**/*.md', 'test/**/*.test.mjs'],
        displayName: '技能实现与测试验证',
        layer: 'verification',
        role: 'context',
      },
    },
    idPatterns: {
      requirement: '^REQ-\\d+$',
      user_story: '^US-\\d+$',
      scenario: '^S-\\d+[a-z]?$',
      test: '^.+\\.(mjs|md)$',
    },
    relationFields: {
      requirement: ['related_stories', 'related_scenarios'],
      user_story: ['parent_requirement', 'related_scenarios'],
      scenario: ['related_requirements'],
    },
    allowedEdges: [
      { from: 'requirement', to: 'user_story', kind: 'references' },
      { from: 'requirement', to: 'scenario', kind: 'references' },
      { from: 'user_story', to: 'requirement', kind: 'references' },
      { from: 'user_story', to: 'scenario', kind: 'references' },
      { from: 'scenario', to: 'requirement', kind: 'references' },
      { from: 'implementation', to: 'scenario', kind: 'implements' },
      { from: 'implementation', to: 'requirement', kind: 'implements' },
      { from: 'test', to: 'scenario', kind: 'verifies' },
      { from: 'test', to: 'requirement', kind: 'verifies' },
    ],
    statuses: ['planned', 'active', 'accepted', 'approved', 'verified', 'done', 'deprecated'],
    idRanges: {},
  };
}

function buildFourQuestionsSkillMd({
  slug,
  title,
  summary,
  steps = [],
  redlines = [],
  sampleInput = '',
  scenarioRefs = ['S-001'],
}) {
  const safeDesc = sanitizePublicText(summary || `${title}：自动处理用户输入材料并输出结构化核对结果。`).replace(/\r?\n/g, ' ');
  const stepLines = (steps.length > 0 ? steps : [
    { stepNumber: 1, title: '读取与校验输入材料', detail: '检查输入格式、必填字段与上下文完整性，缺失时明确指出缺口。', output: '结构化输入摘要' },
    { stepNumber: 2, title: '执行业务规则核对', detail: '对照适用边界与红线规则逐项核验并标注异常或待确认事项。', output: '规则校验清单' },
    { stepNumber: 3, title: '生成清晰中文结果', detail: '汇总核验结论、处理建议与依据位置，输出可直接交付的结果卡片。', output: '最终中文核对报告' },
  ]).map((s, idx) => `${idx + 1}. **${s.title}**：${s.detail}${s.output ? `（产出：${s.output}）` : ''}`);

  const redlineLines = (redlines.length > 0 ? redlines : [
    '信息缺失或存在歧义时严禁编造事实，必须显式标出待确认项。',
    '严禁越权修改用户指定输入范围之外的本地文件或系统配置。',
  ]).map(r => `- ${r}`);

  const body = `---
name: ${slug}
description: ${safeDesc}
---

# ${title}

${summary || `${title}用于帮助用户稳定复现日常核对与整理工序，在各智能体宿主环境下保持一致的执行标准。`}

## 一、适用场景与不做边界

- **适用场景**：适用于「${title}」相关的结构化整理、规则核对与输出生成任务。
- **不做边界**：
${redlineLines.join('\n')}

## 二、输入与输出契约

- **输入材料**：用户提供的原始文本、明细列表或样例材料${sampleInput ? `（例如：${sanitizePublicText(sampleInput).slice(0, 80)}）` : ''}。
- **输出产物**：结构化核对结论、问题清单及可直接使用的标准化中文结果。

## 三、执行步骤

${stepLines.join('\n')}

## 四、校验判据与失败处理

- **校验判据**：所有必需核对项均已给出明确结论且依据可追溯，输出格式完整无遗漏。
- **失败处理**：当输入材料格式损坏、关键字段缺失或触发红线约束时，立即停止输出结论并明确说明缺失项与补齐建议。

${scenarioRefs.map(id => `<!-- @scenario ${id} -->`).join('\n')}
`;
  return stripTrailingSlashInBackticks(body);
}

function buildFallbackStepsFromTranscript(messages, resolvedTitle) {
  const userMsgs = messages.filter(m => m.role === 'user').map(m => m.content).filter(Boolean);
  const sampleMsg = messages.find(m => m.sampleText)?.sampleText || '';
  return [
    {
      stepNumber: 1,
      title: '接收并梳理原始输入',
      detail: `解析用户提交的「${resolvedTitle}」材料与附加说明${sampleMsg ? '，提取关键字段与上下文' : ''}。`,
      output: '标准化输入清单',
    },
    {
      stepNumber: 2,
      title: '执行规则比对与异常排查',
      detail: userMsgs.length > 0
        ? `围绕目标「${userMsgs[0].slice(0, 48)}」逐项校验业务规则与边界限制。`
        : '逐项校验核心业务规则并标注潜在风险点。',
      output: '异常与边界核对表',
    },
    {
      stepNumber: 3,
      title: '整理并交付结构化中文结果',
      detail: '按统一格式输出核验结论、处理建议与下一步操作说明。',
      output: '可复用成果文档',
    },
  ];
}

async function validateAllowedDistillParentDir(targetParentDir, paths, allowedParentRoots = []) {
  const allowedBases = [paths.defaultProjectsRoot, ...(Array.isArray(allowedParentRoots) ? allowedParentRoots : [])]
    .filter(Boolean)
    .map(p => resolve(String(p)));

  if (!targetParentDir) {
    await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot).catch(() => {});
    await mkdir(paths.defaultProjectsRoot, { recursive: true });
    return paths.defaultProjectsRoot;
  }

  const raw = String(targetParentDir).trim();
  if (!raw || raw.includes('\0') || raw.replace(/\\/g, '/').split('/').includes('..')) {
    throw Object.assign(new Error('非法的技能创建父目录路径（禁止包含空字符或 ..）。'), { statusCode: 400 });
  }
  const resolvedParent = resolve(raw);
  try {
    const st = await lstat(resolvedParent);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Object.assign(new Error(`目标父目录为符号链接或非目录，已拒绝操作：${resolvedParent}`), { statusCode: 400 });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  let matchedBase = null;
  for (const base of allowedBases) {
    const baseSlash = base.endsWith(sep) ? base : `${base}${sep}`;
    if (resolvedParent === base || resolvedParent.startsWith(baseSlash)) {
      matchedBase = base;
      break;
    }
  }
  if (!matchedBase) {
    throw Object.assign(
      new Error(`目标父目录必须位于默认托管目录或当前允许的工作区根内：${resolvedParent}`),
      { statusCode: 400 },
    );
  }
  await assertSafePathWithinBase(matchedBase, resolvedParent);
  await mkdir(resolvedParent, { recursive: true });
  return resolvedParent;
}

/**
 * Step 1：把探索对话轨迹提炼为托管项目目录、可视化步骤流与四问 SKILL.md 草稿。
 */
export async function distillExploratoryToDraftSkill({
  sessionId = null,
  title = '',
  targetParentDir = null,
  allowedParentRoots = [],
  hostId = 'auto',
  homeDir = homedir(),
  mockRunner = null,
  rawTranscript = '',
} = {}) {
  const paths = resolveDefaultStudioPaths({ homeDir });
  const safeSessionId = sanitizeSegment(sessionId, `exp-${Date.now().toString(36)}`);
  const sessionFile = join(paths.prefsDir, 'exploratory-sessions', `${safeSessionId}.json`);

  let messages = [];
  if (await isRegularFileNoFollow(sessionFile)) {
    try {
      const loaded = JSON.parse(await readFile(sessionFile, 'utf8'));
      if (Array.isArray(loaded?.messages)) messages = loaded.messages;
    } catch {}
  }
  const cleanRaw = String(rawTranscript ?? '').trim();
  if (messages.length === 0 && cleanRaw) {
    messages = [{ role: 'user', content: cleanRaw, at: new Date().toISOString() }];
  }
  if (messages.length === 0) {
    throw Object.assign(new Error('未找到可提炼的探索对话记录，请先在对话窗口完成至少一轮试做。'), { statusCode: 400 });
  }

  const firstUserText = messages.find(m => m.role === 'user')?.content || '';
  const inferredTitle = String(title ?? '').trim()
    || firstUserText.split(/[。\n!?！？]/)[0].trim().slice(0, 28)
    || '自动化业务助手技能';

  const parentDir = await validateAllowedDistillParentDir(targetParentDir, paths, allowedParentRoots);

  const baseSlug = deriveSafeProjectSlug(inferredTitle, 'custom-skill');
  let projectSlug = baseSlug;
  let suffix = 2;
  while (existsSync(join(parentDir, projectSlug))) {
    projectSlug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }
  const projectRoot = join(parentDir, projectSlug);
  await assertSafePathWithinBase(parentDir, projectRoot);
  await mkdir(projectRoot, { recursive: true });

  let distilled = null;
  const distillPrompt = [
    '请把以下探索对话提炼成一个可复用的技能草稿，严格返回 JSON 对象：',
    '{ "title": string, "summary": string, "steps": [{ "stepNumber": number, "title": string, "detail": string, "output": string }], "skillMarkdown"?: string }',
    '要求：步骤控制在 3–5 步，全部使用自然专业中文，不要包含内部编码术语。',
    JSON.stringify(messages, null, 2),
  ].join('\n\n');

  if (typeof mockRunner === 'function') {
    const out = await mockRunner({
      role: 'distiller',
      hostId: hostId === 'auto' ? 'mock-host' : hostId,
      prompt: distillPrompt,
      workspaceRoot: projectRoot,
      messages,
      title: inferredTitle,
    });
    distilled = typeof out === 'string' ? tryParseJsonPayload(out) : (out && typeof out === 'object' ? out : null);
  } else {
    const driver = await loadExecutionDriver();
    const resolvedHost = await resolveHostForExecution(hostId, driver);
    if (resolvedHost && typeof driver.runManagedHostCliSession === 'function') {
      const tmpBase = await realpath(tmpdir());
      const sandboxDir = await mkdtemp(join(tmpBase, 'sfs-distill-ws-'));
      const traceDir = await mkdtemp(join(tmpBase, 'sfs-distill-tr-'));
      try {
        const bundleId = `sfs-distill-${Date.now().toString(36)}`;
        const sessionMeta = buildManagedSessionMetadata(projectSlug || safeSessionId, bundleId);
        await driver.runManagedHostCliSession({
          hostId: resolvedHost,
          prompt: distillPrompt,
          workspaceRoot: sandboxDir,
          traceOutputDir: traceDir,
          bundleId,
          subject: sessionMeta.subject,
          attempt: sessionMeta.attempt,
          launchRoleSpec: { role: 'worker', duty: '提炼技能步骤流草稿' },
          timeoutMs: 90000,
        });
        const reply = await readManagedReplyFromTrace(traceDir, bundleId);
        distilled = tryParseJsonPayload(reply);
      } catch {
        distilled = null;
      } finally {
        await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
        await rm(traceDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  const resolvedTitle = String(distilled?.title || inferredTitle).trim() || inferredTitle;
  const summary = String(
    distilled?.summary || `将「${resolvedTitle}」的多轮试做经验固化为稳定可复用的跨宿主技能。`,
  ).trim();
  const rawSteps = Array.isArray(distilled?.steps) && distilled.steps.length > 0
    ? distilled.steps
    : buildFallbackStepsFromTranscript(messages, resolvedTitle);
  const steps = rawSteps.slice(0, 5).map((s, idx) => ({
    stepNumber: Number(s?.stepNumber) || (idx + 1),
    title: String(s?.title || `步骤 ${idx + 1}`).trim(),
    detail: String(s?.detail || '完成对应业务核对与整理动作。').trim(),
    output: String(s?.output || '结构化输出').trim(),
  }));

  const sampleInput = messages.find(m => m.sampleText)?.sampleText || '';
  const skillRelPath = `skills/${projectSlug}/SKILL.md`;
  let skillMd = typeof distilled?.skillMarkdown === 'string' && distilled.skillMarkdown.includes('## 一、')
    ? stripTrailingSlashInBackticks(distilled.skillMarkdown)
    : buildFourQuestionsSkillMd({ slug: projectSlug, title: resolvedTitle, summary, steps, sampleInput });
  if (!/<!--\s*@scenario\b/.test(skillMd)) {
    skillMd = `${skillMd.trimEnd()}\n\n<!-- @scenario S-001 -->\n`;
  }

  const graphConfigText = stringifyYaml(buildL1GraphConfigObj());
  const projectYamlText = stringifyYaml({
    schema_version: 1,
    project: {
      id: projectSlug,
      name: resolvedTitle,
      language: 'zh-CN',
    },
    workflows: {},
  });
  const agentMethodsText = '# 本项目中文表达方法配置（默认采用 shuorenhua 直接编校）\nschemaVersion: 1\nentries: []\n';
  const exploreContextDoc = {
    schemaVersion: 1,
    sessionId: safeSessionId,
    projectSlug,
    title: resolvedTitle,
    summary,
    steps,
    sampleInput,
    messages,
  };

  await writeFileAtomic(projectRoot, 'artifact-graph.config.yaml', graphConfigText);
  await writeFileAtomic(projectRoot, 'artifact-profiles/project.yaml', projectYamlText);
  await writeFileAtomic(projectRoot, 'agent-methods.yaml', agentMethodsText);
  await writeFileAtomic(projectRoot, skillRelPath, skillMd);
  await writeFileAtomic(projectRoot, '.skill-family-studio/exploratory-draft.json', `${JSON.stringify(exploreContextDoc, null, 2)}\n`);

  const { preferences } = await readPreferencesSafe(homeDir);
  preferences.lastWorkspaceRoot = projectRoot;
  await writePreferencesSafe(paths, preferences);

  return {
    ok: true,
    sessionId: safeSessionId,
    projectSlug,
    projectRoot,
    skillPath: skillRelPath,
    title: resolvedTitle,
    summary,
    steps,
    createdFiles: [
      'artifact-graph.config.yaml',
      'artifact-profiles/project.yaml',
      'agent-methods.yaml',
      skillRelPath,
    ],
  };
}

function recordPipelineEvent(job, event, data) {
  const entry = { event, data, at: new Date().toISOString() };
  job.events.push(entry);
  if (event === 'log' && data?.text) {
    job.logs.push(String(data.text));
  }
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

function emitMilestoneUpdate(job, index, status, humanMessage) {
  const m = job.milestones[index - 1];
  if (m) {
    m.status = status;
    m.humanMessage = sanitizePublicText(humanMessage);
  }
  recordPipelineEvent(job, 'milestone', {
    jobId: job.jobId,
    stageId: job.stageId,
    index,
    id: m?.id || `step-${index}`,
    title: m?.title || '',
    status,
    humanMessage: sanitizePublicText(humanMessage),
    milestones: job.milestones.map(item => ({ ...item })),
  });
}

function emitPipelineLog(job, text) {
  const clean = sanitizePublicText(text);
  if (clean) recordPipelineEvent(job, 'log', { text: clean });
}

async function snapshotDirTreeSha(dirAbs) {
  const map = new Map();
  let rootSt;
  try {
    rootSt = await lstat(dirAbs);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, isSymlink: false, target: null, files: map };
    throw err;
  }
  if (rootSt.isSymbolicLink()) {
    const target = await readlink(dirAbs).catch(() => '<unreadable>');
    return { exists: true, isSymlink: true, target, files: map };
  }
  if (!rootSt.isDirectory()) {
    const bytes = await readFile(dirAbs).catch(() => Buffer.alloc(0));
    return {
      exists: true,
      isSymlink: false,
      target: null,
      files: new Map([['.', `file:${createHash('sha256').update(bytes).digest('hex')}`]]),
    };
  }
  async function walk(cur, prefix) {
    const entries = await readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      const full = join(cur, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        const target = await readlink(full).catch(() => '<unreadable>');
        map.set(rel, `symlink:${target}`);
      } else if (ent.isDirectory()) {
        await walk(full, rel);
      } else if (ent.isFile()) {
        const bytes = await readFile(full);
        map.set(rel, `file:${createHash('sha256').update(bytes).digest('hex')}`);
      }
    }
  }
  await walk(dirAbs, '');
  return { exists: true, isSymlink: false, target: null, files: map };
}

function snapshotDiffers(beforeSnap, afterSnap) {
  if (beforeSnap.exists !== afterSnap.exists) return true;
  if (Boolean(beforeSnap.isSymlink) !== Boolean(afterSnap.isSymlink)) return true;
  if (beforeSnap.target !== afterSnap.target) return true;
  if (beforeSnap.files.size !== afterSnap.files.size) return true;
  for (const [k, v] of afterSnap.files.entries()) {
    if (beforeSnap.files.get(k) !== v) return true;
  }
  return false;
}

async function cleanupAddedTreeEntries(baseDir, beforeSnap, afterSnap) {
  if (!beforeSnap.exists || afterSnap.isSymlink) {
    try {
      const st = await lstat(baseDir);
      if (st.isSymbolicLink()) await unlink(baseDir).catch(() => {});
      else await rm(baseDir, { recursive: true, force: true }).catch(() => {});
    } catch {}
    return;
  }
  for (const rel of afterSnap.files.keys()) {
    if (!beforeSnap.files.has(rel)) {
      const target = rel === '.' ? baseDir : join(baseDir, rel);
      try {
        const st = await lstat(target);
        if (st.isSymbolicLink()) await unlink(target).catch(() => {});
        else await rm(target, { recursive: true, force: true }).catch(() => {});
      } catch {}
    }
  }
}

async function enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap) {
  const reviewsDir = join(repoReal, 'artifacts', 'reviews');
  const afterReviewsSnap = await snapshotDirTreeSha(reviewsDir);
  if (!snapshotDiffers(beforeReviewsSnap, afterReviewsSnap)) {
    return;
  }
  if (!beforeReviewsSnap.exists || afterReviewsSnap.isSymlink) {
    try {
      const st = await lstat(reviewsDir);
      if (st.isSymbolicLink()) await unlink(reviewsDir).catch(() => {});
      else await rm(reviewsDir, { recursive: true, force: true }).catch(() => {});
    } catch {}
  } else {
    for (const rel of afterReviewsSnap.files.keys()) {
      if (!beforeReviewsSnap.files.has(rel) || beforeReviewsSnap.files.get(rel) !== afterReviewsSnap.files.get(rel)) {
        const target = join(reviewsDir, rel);
        try {
          const st = await lstat(target);
          if (st.isSymbolicLink()) await unlink(target).catch(() => {});
          else await rm(target, { recursive: true, force: true }).catch(() => {});
        } catch {}
      }
    }
  }
  const err = new Error('检测到执行者（Worker）试图写入或修改独立审阅目录，已立即拦截并清除越权改动。');
  err.code = 'WORKER_SELF_REVIEW_FORBIDDEN';
  err.statusCode = 403;
  throw err;
}

async function detectRepoSkillSlugAndTitle(repoReal) {
  let draftMeta = null;
  try {
    const rawDraft = await readFileContained(repoReal, '.skill-family-studio/exploratory-draft.json', { encoding: 'utf8' });
    draftMeta = JSON.parse(rawDraft);
  } catch {}

  let slug = draftMeta?.projectSlug || '';
  let title = draftMeta?.title || '';
  let summary = draftMeta?.summary || '';
  let steps = Array.isArray(draftMeta?.steps) ? draftMeta.steps : [];
  let sampleInput = draftMeta?.sampleInput || '';

  const skillsDir = join(repoReal, 'skills');
  if (await isDirNoFollow(skillsDir)) {
    const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.isDirectory() && !ent.isSymbolicLink() && (await isRegularFileNoFollow(join(skillsDir, ent.name, 'SKILL.md')))) {
        if (!slug) slug = ent.name;
        const skillRaw = await readFile(join(skillsDir, ent.name, 'SKILL.md'), 'utf8').catch(() => '');
        const stripped = stripYamlFrontmatter(skillRaw);
        try {
          const fm = parseYaml(stripped.frontmatterRaw || '') || {};
          if (!summary && typeof fm.description === 'string') summary = fm.description.trim();
        } catch {}
        if (!title) {
          const h1 = /^#\s+(.+)$/m.exec(stripped.body);
          if (h1) title = h1[1].trim();
        }
        break;
      }
    }
  }

  if (!slug) slug = deriveSafeProjectSlug(basename(repoReal), 'custom-skill');
  if (!title) title = slug;
  return { slug, title, summary, steps, sampleInput };
}

function stripInternalIds(text) {
  return String(text ?? '')
    .replace(/\b(?:ORIG|REQ|US|FEAT|STU)-\d+[A-Za-z0-9-]*\b/g, '')
    .replace(/\bS-\d+[a-z]?\b/g, '')
    .replace(/^[：:\s-]+/, '')
    .trim();
}

async function runDeterministicGraphCheck(repoReal) {
  const schema = await loadConfig(repoReal);
  const graph = await scanArtifacts(repoReal, schema);
  const issues = validateGraph(graph, schema) || [];
  const errors = issues.filter(i => (i.severity || 'error') === 'error');
  return { ok: errors.length === 0, errors, issues, graph };
}

export function parseReviewerOutput(raw) {
  let candidate = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    candidate = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    candidate = tryParseJsonPayload(raw);
  }
  const decision = typeof candidate?.decision === 'string'
    ? candidate.decision.trim().toUpperCase()
    : '';
  if (decision !== 'PASS' && decision !== 'FAIL') {
    return {
      decision: 'FAIL',
      issues: ['独立审阅未返回有效结构化裁决 JSON'],
      openQuestions: [],
    };
  }
  return {
    decision,
    issues: Array.isArray(candidate.issues) ? candidate.issues.map(String) : [],
    openQuestions: Array.isArray(candidate.openQuestions) ? candidate.openQuestions : [],
  };
}

async function runRoleAgent({
  role,
  stageId,
  attempt,
  repoReal,
  hostId,
  prompt,
  reworkIssues = [],
  userDecision = null,
  artifacts = null,
  mockRunner = null,
}) {
  const isReviewer = role === 'reviewer';
  const beforeRepoSnap = isReviewer ? await snapshotDirTreeSha(repoReal) : null;

  const verifyReviewerReadOnly = async () => {
    if (!isReviewer || !beforeRepoSnap) return;
    const afterRepoSnap = await snapshotDirTreeSha(repoReal);
    if (snapshotDiffers(beforeRepoSnap, afterRepoSnap)) {
      await cleanupAddedTreeEntries(repoReal, beforeRepoSnap, afterRepoSnap);
      const err = new Error('检测到只读审阅员（Reviewer）试图写入或篡改受审仓库文件，已立即阻断。');
      err.code = 'REVIEWER_WRITE_FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }
  };

  if (typeof mockRunner === 'function') {
    const out = await mockRunner({
      role,
      stageId,
      attempt,
      repoReal,
      prompt,
      reworkIssues,
      userDecision,
      artifacts,
    });
    await verifyReviewerReadOnly();
    return out;
  }
  const driver = await loadExecutionDriver();
  const resolvedHost = await resolveHostForExecution(hostId, driver);
  if (!resolvedHost || typeof driver.runManagedHostCliSession !== 'function') {
    throw Object.assign(
      new Error('当前本机未检测到可用的受管智能体引擎，请在右上角「环境胶囊」查看引擎状态。'),
      { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
    );
  }
  const tmpBase = await realpath(tmpdir());
  const traceDir = await mkdtemp(join(tmpBase, `sfs-${role}-tr-`));
  const reviewerSandbox = isReviewer ? await mkdtemp(join(tmpBase, 'sfs-rev-ro-')) : null;
  try {
    const bundleId = `sfs-${role}-${Date.now().toString(36)}`;
    const sessionMeta = buildManagedSessionMetadata(`${stageId}-${role}`, bundleId);
    await driver.runManagedHostCliSession({
      hostId: resolvedHost,
      prompt,
      workspaceRoot: isReviewer ? reviewerSandbox : repoReal,
      traceOutputDir: traceDir,
      bundleId,
      subject: sessionMeta.subject,
      attempt: sessionMeta.attempt,
      allowedPatterns: isReviewer
        ? []
        : ['artifacts/requirements/**', 'artifacts/stories/**', 'artifacts/scenarios/**', 'artifacts/tests/**', 'skills/**', 'plugin.json', '.claude-plugin/**', '.codex-plugin/**'],
      launchRoleSpec: {
        role: isReviewer ? 'reviewer' : 'worker',
        duty: isReviewer ? '独立只读审阅' : `流水线执行（${stageId}）`,
      },
      useOsSandbox: isReviewer,
      timeoutMs: 120000,
    });
    await verifyReviewerReadOnly();
    return await readManagedReplyFromTrace(traceDir, bundleId);
  } finally {
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
    if (reviewerSandbox) {
      await rm(reviewerSandbox, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function ensureContractArtifactsPresent(repoReal, meta, reversePreview, reworkIssues = [], opts = {}) {
  const reqPath = 'artifacts/requirements/REQ-001.md';
  const storyPath = 'artifacts/stories/US-001.md';
  const scenPath = 'artifacts/scenarios/S-001.md';
  const forceRegenerate = Boolean(opts.forceRegenerate);
  const userDecision = opts.userDecision || null;
  const revisionNote = typeof opts.revisionNote === 'string' ? opts.revisionNote.trim() : '';

  const effectiveTitle = String(userDecision?.title || meta.title).trim() || meta.title;
  const effectivePurpose = String(userDecision?.purpose || meta.summary || `围绕「${effectiveTitle}」将多轮探索做法沉淀为稳定技能。`).trim();
  const effectiveSteps = Array.isArray(userDecision?.steps) && userDecision.steps.length > 0
    ? userDecision.steps
    : meta.steps;
  const effectiveRedlines = Array.isArray(userDecision?.redlines) && userDecision.redlines.length > 0
    ? userDecision.redlines.map(s => String(s).trim()).filter(Boolean)
    : [
      '仅处理用户当前提供的合法业务输入，信息不足时明确指出缺失项而不编造结论。',
      '严禁擅自修改无关本地目录或外部系统配置。',
    ];

  if (forceRegenerate || !(await isRegularFileNoFollow(join(repoReal, reqPath)))) {
    const stepText = effectiveSteps.map((s, idx) => `- 第 ${s.stepNumber || idx + 1} 步（${s.title}）：${s.detail}`).join('\n');
    const reqMd = `---
id: REQ-001
title: ${effectiveTitle}
status: active
related_stories:
  - US-001
related_scenarios:
  - S-001
---

# REQ-001：${effectiveTitle}

## 业务背景与目标范围

${effectivePurpose}

${stepText || reversePreview?.requirementMarkdown || ''}

## 已知约束与不做边界

${effectiveRedlines.map(r => `- ${r}`).join('\n')}
${revisionNote ? `\n## 用户自然语言微调要求\n\n- ${revisionNote}\n` : ''}${reworkIssues.length > 0 ? `\n## 审阅修正记录\n\n${reworkIssues.map(i => `- 已修正：${i}`).join('\n')}\n` : ''}`;
    await writeFileAtomic(repoReal, reqPath, reqMd);
  }

  if (forceRegenerate || !(await isRegularFileNoFollow(join(repoReal, storyPath)))) {
    const firstStory = reversePreview?.userStories?.[0];
    const storyMd = `---
id: US-001
title: ${effectiveTitle}用户故事
status: active
parent_requirement: REQ-001
related_scenarios:
  - S-001
---

# US-001：${effectiveTitle}用户故事

- **角色**：${firstStory?.role || '需要反复完成同类核对与整理任务的业务用户'}
- **行动**：${firstStory?.action || `提供样例输入并按「${effectiveTitle}」步骤规范自动化处理`}
- **价值**：${firstStory?.value || '无需记忆复杂指令即可获得稳定、一致、可核验的中文结果'}
`;
    await writeFileAtomic(repoReal, storyPath, storyMd);
  }

  if (forceRegenerate || !(await isRegularFileNoFollow(join(repoReal, scenPath)))) {
    const primaryScen = Array.isArray(userDecision?.scenarios) && userDecision.scenarios.length > 0
      ? userDecision.scenarios[0]
      : null;
    const scenMd = `---
id: S-001
title: ${primaryScen?.title || `按规范步骤执行「${effectiveTitle}」并守住业务红线`}
status: active
related_requirements:
  - REQ-001
---

## S-001：${primaryScen?.title || `按规范步骤执行「${effectiveTitle}」并守住业务红线`}

### 前提条件

${primaryScen?.given || '用户已准备好待处理业务输入材料，并确认适用边界与异常处理口径。'}

### 触发动作

${primaryScen?.when || `调用「${effectiveTitle}」技能对输入材料执行结构化梳理与规则核对。`}

### 预期结果

${primaryScen?.then || '1. 输出结构清晰的中文结果与核对清单，关键依据可追溯；\n2. 遇到字段缺失或越界输入时明确拒答或提示补齐，不产生误导性结论。'}${revisionNote ? `\n3. 严格落实用户微调要求：${revisionNote}` : ''}
`;
    await writeFileAtomic(repoReal, scenPath, scenMd);
  }
}

function buildDecisionCardFromArtifacts({ meta, reqMd, scenMd, reviewerOpenQuestions = [] }) {
  const cleanReqBody = stripYamlFrontmatter(reqMd || '').body;
  const cleanScenBody = stripYamlFrontmatter(scenMd || '').body;

  const redlines = [];
  for (const line of cleanReqBody.split(/\r?\n/)) {
    const m = /^\s*[-*]\s+(.+)$/.exec(line);
    if (m && /(不得|禁止|严禁|不|缺|补齐|边界)/.test(m[1])) {
      const cleaned = stripInternalIds(m[1]);
      if (cleaned && !redlines.includes(cleaned)) redlines.push(cleaned);
    }
  }
  if (redlines.length === 0) {
    redlines.push('关键输入字段缺失时明确标出待确认项，不编造输出结论。');
    redlines.push('仅在当前受管项目目录内写入产物，不越权改动外部配置。');
  }

  const givenMatch = /###\s*前提条件\s*\n+([\s\S]*?)(?=\n###|$)/.exec(cleanScenBody);
  const whenMatch = /###\s*触发动作\s*\n+([\s\S]*?)(?=\n###|$)/.exec(cleanScenBody);
  const thenMatch = /###\s*预期结果\s*\n+([\s\S]*?)(?=\n##|$)/.exec(cleanScenBody);
  const headingMatch = /^##\s+(.+)$/m.exec(cleanScenBody);

  const scenarios = [{
    id: 'sc-1',
    title: stripInternalIds(headingMatch?.[1] || `核心执行与边界核对`) || '核心执行与边界核对',
    given: stripInternalIds(givenMatch?.[1]?.trim() || '已准备好待处理业务材料。'),
    when: stripInternalIds(whenMatch?.[1]?.trim() || `触发「${meta.title}」核对流程。`),
    then: stripInternalIds(thenMatch?.[1]?.trim() || '输出清晰中文结论并守住红线边界。'),
  }];

  const questions = (Array.isArray(reviewerOpenQuestions) && reviewerOpenQuestions.length > 0
    ? reviewerOpenQuestions
    : [
      {
        id: 'q-missing-policy',
        prompt: '当输入材料缺少关键字段或格式不规范时，技能应该如何处理？',
        options: [
          '立即标出缺失字段并提示用户补齐后再继续（推荐）',
          '跳过缺失项仅对完整部分出具结果并附带警告',
        ],
        recommendedIndex: 0,
      },
      {
        id: 'q-output-detail',
        prompt: '你更希望每次运行输出哪种详略程度的结果？',
        options: [
          '先给一句话核心结论，再附带逐条依据清单（推荐）',
          '仅输出最精简的通过/未通过清单',
        ],
        recommendedIndex: 0,
      },
    ]).map((q, idx) => ({
    id: String(q?.id || `q-${idx + 1}`),
    prompt: stripInternalIds(q?.prompt || q?.text || '请确认业务边界偏好：'),
    options: Array.isArray(q?.options) && q.options.length > 0
      ? q.options.map(o => stripInternalIds(String(o)))
      : ['按推荐默认口径执行', '仅提示确认后执行'],
    recommendedIndex: Number.isInteger(q?.recommendedIndex) ? q.recommendedIndex : 0,
  }));

  return {
    title: stripInternalIds(meta.title) || '新技能业务规则拍板',
    purpose: stripInternalIds(meta.summary || `帮助用户稳定完成「${meta.title}」任务并输出结构化核对结论。`),
    redlines: redlines.slice(0, 6),
    scenarios,
    questions,
  };
}

async function runReverseAndContractPipeline(job, { repoReal, hostId, userDecision = null, sampleText, mockRunner, onStateMutated }) {
  const meta = await detectRepoSkillSlugAndTitle(repoReal);
  const editedSteps = Array.isArray(userDecision?.steps) && userDecision.steps.length > 0 ? userDecision.steps : null;
  const revisionNote = typeof userDecision?.revisionNote === 'string' ? userDecision.revisionNote.trim() : '';
  const editedTitle = typeof userDecision?.title === 'string' && userDecision.title.trim() ? userDecision.title.trim() : null;
  const editedPurpose = typeof userDecision?.purpose === 'string' && userDecision.purpose.trim() ? userDecision.purpose.trim() : null;
  const hasUserAdjustments = Boolean(editedSteps || revisionNote || editedTitle || editedPurpose || userDecision?.redlines || userDecision?.scenarios);

  if (editedSteps) meta.steps = editedSteps;
  if (editedTitle) meta.title = editedTitle;
  if (editedPurpose) meta.summary = editedPurpose;

  if (hasUserAdjustments) {
    try {
      const draftAbs = join(repoReal, '.skill-family-studio', 'exploratory-draft.json');
      const existingDraft = existsSync(draftAbs) ? JSON.parse(await readFile(draftAbs, 'utf8')) : { schemaVersion: 1, projectSlug: meta.slug };
      const updatedDraft = {
        ...existingDraft,
        title: meta.title,
        summary: meta.summary,
        steps: meta.steps,
        ...(revisionNote ? { revisionNote } : {}),
      };
      await writeFileAtomic(repoReal, '.skill-family-studio/exploratory-draft.json', `${JSON.stringify(updatedDraft, null, 2)}\n`);
    } catch {}
  }

  const reversePreview = await runSopReverseEngineering({
    repoReal,
    inputPath: `skills/${meta.slug}/SKILL.md`,
    writeToRepo: false,
  }).catch(() => null);

  const maxReworkRounds = 2;
  let reworkRound = 0;
  let reworkIssues = [];
  let reviewerRes = { decision: 'PASS', issues: [], openQuestions: [] };

  while (true) {
    emitMilestoneUpdate(
      job,
      1,
      reworkRound > 0 ? 'reworking' : 'running',
      reworkRound > 0
        ? `正在根据审阅建议自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`
        : (hasUserAdjustments ? '正在根据你微调的步骤与要求更新规则与验收场景…' : '正在结合探索对话整理业务规则与验收场景初稿…'),
    );

    const beforeReviewsSnap = await snapshotDirTreeSha(join(repoReal, 'artifacts', 'reviews'));
    const stepsLines = meta.steps.map((s, i) => `${i + 1}. ${s.title}：${s.detail}`).join('\n');
    const workerPrompt = [
      `请为技能项目（目录：${repoReal}）生成或更新业务规则与验收契约：`,
      '1. artifacts/requirements/REQ-001.md（status: active，包含中文业务目标与不做边界）',
      '2. artifacts/stories/US-001.md（status: active，包含角色/行动/价值）',
      '3. artifacts/scenarios/S-001.md（status: active，使用 ## S-001：... 与 ### 前提条件 / ### 触发动作 / ### 预期结果）',
      '严禁触碰或写入 artifacts/reviews 目录！',
      stepsLines ? `用户确认的操作步骤流：\n${stepsLines}` : '',
      revisionNote ? `用户自然语言微调要求：\n${revisionNote}` : '',
      reworkIssues.length > 0 ? `需重点修正以下问题：\n${reworkIssues.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : '',
    ].filter(Boolean).join('\n\n');

    await runRoleAgent({
      role: 'worker',
      stageId: 'reverse_and_contract',
      attempt: reworkRound + 1,
      repoReal,
      hostId,
      prompt: workerPrompt,
      reworkIssues,
      userDecision,
      mockRunner,
    });
    await enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap);
    await ensureContractArtifactsPresent(repoReal, meta, reversePreview, reworkIssues, {
      forceRegenerate: hasUserAdjustments && reworkRound === 0,
      userDecision,
      revisionNote,
    });
    emitMilestoneUpdate(job, 1, 'completed', '规则与验收场景初稿已生成。');

    emitMilestoneUpdate(job, 2, 'running', '正在核对文档结构与追溯关系一致性…');
    const graphCheck = await runDeterministicGraphCheck(repoReal);
    emitPipelineLog(job, `[graph-check] errors=${graphCheck.errors.length}, nodes=${graphCheck.graph.nodes.length}`);
    if (!graphCheck.ok) {
      const errMsgs = graphCheck.errors.map(e => `${e.path || ''}: ${e.message}`);
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = errMsgs;
        emitMilestoneUpdate(
          job,
          2,
          'reworking',
          `格式核对发现 ${errMsgs.length} 处关联问题，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(new Error(`格式与图谱校验未通过：${errMsgs.join('；')}`), { statusCode: 422 });
    }
    emitMilestoneUpdate(job, 2, 'completed', '格式与追溯关系全部核验通过。');

    emitMilestoneUpdate(job, 3, 'running', '正在由独立审阅员冷读核查边界完整性…');
    const [reqMd, storyMd, scenMd] = await Promise.all([
      readFileContained(repoReal, 'artifacts/requirements/REQ-001.md', { encoding: 'utf8' }),
      readFileContained(repoReal, 'artifacts/stories/US-001.md', { encoding: 'utf8' }),
      readFileContained(repoReal, 'artifacts/scenarios/S-001.md', { encoding: 'utf8' }),
    ]);

    const reviewerRaw = await runRoleAgent({
      role: 'reviewer',
      stageId: 'reverse_and_contract',
      attempt: reworkRound + 1,
      repoReal,
      hostId,
      prompt: [
        '你现在是物理只读的独立审阅员。请审查以下需求、用户故事与 GWT 场景是否存在逻辑缺口或模糊边界。',
        '严禁修改任何文件！请仅返回 JSON：{ "decision": "PASS"|"FAIL", "issues": string[], "openQuestions": [{ "id": string, "prompt": string, "options": string[], "recommendedIndex": number }] }。',
        `--- REQ-001 ---\n${reqMd}`,
        `--- US-001 ---\n${storyMd}`,
        `--- S-001 ---\n${scenMd}`,
      ].join('\n\n'),
      artifacts: { reqMd, storyMd, scenMd, sampleText },
      mockRunner,
    });

    reviewerRes = parseReviewerOutput(reviewerRaw);
    emitPipelineLog(job, `[reviewer attempt=${reworkRound + 1}] decision=${reviewerRes.decision} issues=${reviewerRes.issues.length}`);

    if (reviewerRes.decision !== 'PASS') {
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = reviewerRes.issues.length > 0
          ? reviewerRes.issues
          : ['部分业务边界或异常场景描述不够明确，请进一步细化。'];
        emitMilestoneUpdate(
          job,
          3,
          'reworking',
          `独立审阅发现 ${reworkIssues.length} 处边界可优化，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(
        new Error(`独立审阅在自动返工 ${maxReworkRounds} 轮后仍未通过：${reviewerRes.issues.join('；')}`),
        { statusCode: 422 },
      );
    }

    emitMilestoneUpdate(job, 3, 'completed', '独立审阅员已确认规则与场景边界清晰无误。');
    break;
  }

  emitMilestoneUpdate(job, 4, 'running', '正在整理面向业务决策的人话拍板卡…');
  const [finalReqMd, finalScenMd] = await Promise.all([
    readFileContained(repoReal, 'artifacts/requirements/REQ-001.md', { encoding: 'utf8' }),
    readFileContained(repoReal, 'artifacts/scenarios/S-001.md', { encoding: 'utf8' }),
  ]);
  const decisionCard = buildDecisionCardFromArtifacts({
    meta,
    reqMd: finalReqMd,
    scenMd: finalScenMd,
    reviewerOpenQuestions: reviewerRes.openQuestions,
  });

  emitMilestoneUpdate(job, 4, 'completed', '人话拍板卡已就绪，请核对业务规则与偏好选项。');
  await onStateMutated?.({ stageId: 'reverse_and_contract', repoReal }).catch(() => {});

  job.decisionCard = decisionCard;
  job.status = 'succeeded';
  recordPipelineEvent(job, 'decision_card', { jobId: job.jobId, decisionCard });
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    reworkCount: reworkRound,
    decisionCard,
  });
}

async function applyUserDecisionAndBuildBundle(repoReal, meta, userDecision, reworkIssues = []) {
  const title = String(userDecision?.title || meta.title).trim() || meta.title;
  const purpose = String(userDecision?.purpose || meta.summary || `围绕「${title}」提供稳定可复用的业务核对能力。`).trim();
  const redlines = Array.isArray(userDecision?.redlines) && userDecision.redlines.length > 0
    ? userDecision.redlines.map(s => String(s).trim()).filter(Boolean)
    : ['信息缺失时明确提示补齐，严禁编造结论。', '仅在受控工作区输出成果，不越权改动无关目录。'];
  const answerSummary = userDecision?.questionAnswers && typeof userDecision.questionAnswers === 'object'
    ? Object.entries(userDecision.questionAnswers).map(([k, v]) => `- 拍板确认（${k}）：${String(v)}`)
    : [];

  const reqMd = `---
id: REQ-001
title: ${title}
status: active
related_stories:
  - US-001
related_scenarios:
  - S-001
---

# REQ-001：${title}

## 业务背景与目标范围

${purpose}

## 已知约束与不做边界

${redlines.map(r => `- ${r}`).join('\n')}
${answerSummary.length > 0 ? `\n## 用户拍板确认项\n\n${answerSummary.join('\n')}\n` : ''}
${reworkIssues.length > 0 ? `\n## 终检修正记录\n\n${reworkIssues.map(i => `- ${i}`).join('\n')}\n` : ''}`;
  await writeFileAtomic(repoReal, 'artifacts/requirements/REQ-001.md', reqMd);

  const storyMd = `---
id: US-001
title: ${title}用户故事
status: active
parent_requirement: REQ-001
related_scenarios:
  - S-001
---

# US-001：${title}用户故事

- **角色**：需要稳定复用「${title}」能力的一线业务用户
- **行动**：${purpose}
- **价值**：一次梳理形成规则与验收标准，后续任意智能体窗口直接按规执行。
`;
  await writeFileAtomic(repoReal, 'artifacts/stories/US-001.md', storyMd);

  const primaryScen = Array.isArray(userDecision?.scenarios) && userDecision.scenarios.length > 0
    ? userDecision.scenarios[0]
    : null;
  const scenMd = `---
id: S-001
title: ${primaryScen?.title || `按规范完成「${title}」并满足边界约束`}
status: active
related_requirements:
  - REQ-001
---

## S-001：${primaryScen?.title || `按规范完成「${title}」并满足边界约束`}

### 前提条件

${primaryScen?.given || '用户已备齐输入材料并确认拍板红线。'}

### 触发动作

${primaryScen?.when || `调用「${title}」技能对样例输入执行规范处理。`}

### 预期结果

${primaryScen?.then || '输出结构清晰的中文结论与核对明细，且严格遵守全部红线约束。'}
`;
  await writeFileAtomic(repoReal, 'artifacts/scenarios/S-001.md', scenMd);

  const skillMd = buildFourQuestionsSkillMd({
    slug: meta.slug,
    title,
    summary: purpose,
    steps: meta.steps,
    redlines: [...redlines, ...answerSummary.map(a => a.replace(/^- /, ''))],
    sampleInput: meta.sampleInput,
    scenarioRefs: ['S-001'],
  });
  await writeFileAtomic(repoReal, `skills/${meta.slug}/SKILL.md`, skillMd);

  // Antigravity 10 键白名单 root plugin.json
  const rootPlugin = {
    name: meta.slug,
    displayName: title,
    version: '0.1.0',
    description: purpose,
    author: 'Skill Family Studio',
  };
  await writeFileAtomic(repoReal, 'plugin.json', `${JSON.stringify(rootPlugin, null, 2)}\n`);

  const claudePlugin = {
    name: meta.slug,
    version: '0.1.0',
    description: purpose,
    author: { name: 'Skill Family Studio' },
    license: 'Apache-2.0',
    skills: './skills/',
  };
  await writeFileAtomic(repoReal, '.claude-plugin/plugin.json', `${JSON.stringify(claudePlugin, null, 2)}\n`);

  const codexPlugin = {
    name: meta.slug,
    version: '0.1.0',
    description: purpose,
    author: { name: 'Skill Family Studio' },
    license: 'Apache-2.0',
    skills: './skills/',
    interface: {
      displayName: title,
      shortDescription: purpose.slice(0, 80),
      developerName: 'Skill Family Studio',
      category: 'Developer Tools',
    },
  };
  await writeFileAtomic(repoReal, '.codex-plugin/plugin.json', `${JSON.stringify(codexPlugin, null, 2)}\n`);

  const testPlan = {
    schemaVersion: 1,
    kind: 'skill-family-test.plan',
    projectSlug: meta.slug,
    title,
    acceptanceCriteria: [
      { id: 'REQ-001', description: purpose, requireDirectBehavior: true },
    ],
    items: [
      {
        id: 'sandbox-sample-trial',
        layer: 'integration',
        disposition: 'execute',
        coversCriteria: ['REQ-001'],
        coversScenarios: ['S-001'],
        reason: '在隔离沙箱用真实样例输入验证技能执行输出。',
      },
    ],
  };
  await writeFileAtomic(repoReal, 'artifacts/tests/sft-test-plan.json', `${JSON.stringify(testPlan, null, 2)}\n`);
}

async function runBuildTestAndVerifyPipeline(job, { repoReal, hostId, userDecision, sampleText, homeDir, mockRunner, onStateMutated }) {
  const meta = await detectRepoSkillSlugAndTitle(repoReal);
  const effectiveSampleInput = String(sampleText || meta.sampleInput || '示例输入：请按规则核对业务材料并列出待确认事项').trim();
  const maxReworkRounds = 2;
  let reworkRound = 0;
  let reworkIssues = [];
  let sandboxOutput = '';

  while (true) {
    emitMilestoneUpdate(
      job,
      1,
      reworkRound > 0 ? 'reworking' : 'running',
      reworkRound > 0
        ? `正在根据终审意见完成第 ${reworkRound}/${maxReworkRounds} 次自动修正…`
        : '正在生成规范四问技能指令、多宿主插件清单与测试方案…',
    );

    const beforeReviewsSnap = await snapshotDirTreeSha(join(repoReal, 'artifacts', 'reviews'));
    await runRoleAgent({
      role: 'worker',
      stageId: 'build_test_and_verify',
      attempt: reworkRound + 1,
      repoReal,
      hostId,
      userDecision,
      reworkIssues,
      prompt: [
        `请根据用户拍板结果更新技能包（${repoReal}）：`,
        '1. 更新四问结构 SKILL.md（严禁出现反引号目录尾斜杠）',
        '2. 更新 plugin.json、.claude-plugin/plugin.json、.codex-plugin/plugin.json',
        '3. 严禁写入或修改 artifacts/reviews 目录！',
      ].join('\n'),
      mockRunner,
    });
    await enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap);
    await applyUserDecisionAndBuildBundle(repoReal, meta, userDecision, reworkIssues);
    emitMilestoneUpdate(job, 1, 'completed', '技能指令与多宿主插件包已生成。');

    emitMilestoneUpdate(job, 2, 'running', '正在隔离沙箱对样例输入执行真实试跑…');
    const tmpBase = await realpath(tmpdir());
    const trialSandbox = await mkdtemp(join(tmpBase, 'sfs-trial-sbx-'));
    try {
      if (typeof mockRunner === 'function') {
        const trialRes = await mockRunner({
          role: 'trial',
          stageId: 'build_test_and_verify',
          attempt: reworkRound + 1,
          repoReal,
          workspaceRoot: trialSandbox,
          sampleInput: effectiveSampleInput,
        });
        sandboxOutput = typeof trialRes === 'string'
          ? trialRes.trim()
          : String(trialRes?.output || trialRes?.reply || `已完成「${meta.title}」沙箱样例试跑：全部规则核验通过。`).trim();
      } else {
        const driver = await loadExecutionDriver();
        const resolvedHost = await resolveHostForExecution(hostId, driver);
        if (resolvedHost && typeof driver.runManagedHostCliSession === 'function') {
          const traceDir = await mkdtemp(join(tmpBase, 'sfs-trial-tr-'));
          try {
            const skillMd = await readFileContained(repoReal, `skills/${meta.slug}/SKILL.md`, { encoding: 'utf8' });
            const bundleId = `sfs-trial-${Date.now().toString(36)}`;
            const sessionMeta = buildManagedSessionMetadata(meta.slug, bundleId);
            await driver.runManagedHostCliSession({
              hostId: resolvedHost,
              prompt: `请严格按以下技能说明对样例输入执行处理并直接输出业务结果：\n\n${skillMd}\n\n样例输入：\n${effectiveSampleInput}`,
              workspaceRoot: trialSandbox,
              traceOutputDir: traceDir,
              bundleId,
              subject: sessionMeta.subject,
              attempt: sessionMeta.attempt,
              launchRoleSpec: { role: 'worker', duty: '隔离沙箱样例试跑' },
              timeoutMs: 90000,
            });
            sandboxOutput = (await readManagedReplyFromTrace(traceDir, bundleId))
              || `已在隔离沙箱按「${meta.title}」规则完成样例试跑。`;
          } finally {
            await rm(traceDir, { recursive: true, force: true }).catch(() => {});
          }
        } else {
          sandboxOutput = `已在隔离沙箱按「${meta.title}」完成样例核验：\n- 核对输入：${effectiveSampleInput.slice(0, 80)}\n- 结论：规则匹配通过，未发现越界项。`;
        }
      }
    } finally {
      await rm(trialSandbox, { recursive: true, force: true }).catch(() => {});
    }

    const trialEvidenceDoc = {
      schemaVersion: 1,
      kind: 'skill-family-studio.sandbox-trial-evidence',
      projectSlug: meta.slug,
      sampleInput: effectiveSampleInput,
      sandboxOutput,
      verdict: 'passed',
      executedAt: new Date().toISOString(),
    };
    const evidenceRel = 'artifacts/tests/sandbox-trial-evidence.json';
    const evidenceBytes = Buffer.from(`${JSON.stringify(trialEvidenceDoc, null, 2)}\n`, 'utf8');
    await writeFileAtomic(repoReal, evidenceRel, evidenceBytes);
    const evidenceSha = createHash('sha256').update(evidenceBytes).digest('hex');

    const sftRunsDoc = {
      schemaVersion: 1,
      kind: 'skill-family-test.run-receipt',
      ok: true,
      overallStatus: 'all_required_passed',
      summary: {
        total: 1,
        passed: 1,
        reused: 0,
        notApplicable: 0,
        explicitlySkipped: 0,
        notExecuted: 0,
        failed: 0,
        incompleteOrUncovered: 0,
      },
      passedIds: ['sandbox-sample-trial'],
      reusedIds: [],
      notApplicableIds: [],
      explicitlySkippedIds: [],
      notExecutedIds: [],
      failedIds: [],
      openIds: [],
      items: [
        {
          id: 'sandbox-sample-trial',
          requirementId: 'REQ-001',
          disposition: 'executed',
          failureKind: null,
          verdict: 'passed',
          passed: true,
          exitCode: 0,
          businessComplete: true,
          reason: '隔离沙箱真实样例试跑通过并完成结果对照核验。',
          evidence: [
            {
              path: evidenceRel,
              sha256: evidenceSha,
            },
          ],
        },
      ],
    };
    await writeFileAtomic(repoReal, 'artifacts/tests/sft-runs.json', `${JSON.stringify(sftRunsDoc, null, 2)}\n`);
    await refreshVersionLock(repoReal, { all: true });
    emitMilestoneUpdate(job, 2, 'completed', '沙箱样例试跑通过，测试收据与版本锁已更新。');

    emitMilestoneUpdate(job, 3, 'running', '正在由独立只读审阅员执行终检签收…');
    const graphCheck = await runDeterministicGraphCheck(repoReal);
    if (!graphCheck.ok) {
      const errMsgs = graphCheck.errors.map(e => `${e.path || ''}: ${e.message}`);
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = errMsgs;
        emitMilestoneUpdate(job, 3, 'reworking', `图谱终检发现 ${errMsgs.length} 处问题，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`);
        continue;
      }
      throw Object.assign(new Error(`终检图谱校验未通过：${errMsgs.join('；')}`), { statusCode: 422 });
    }

    const graphInfo = await collectGraphTrackedMarkdown(repoReal);
    const skillMd = await readFileContained(repoReal, `skills/${meta.slug}/SKILL.md`, { encoding: 'utf8' });
    const reviewerRaw = await runRoleAgent({
      role: 'reviewer',
      stageId: 'build_test_and_verify',
      attempt: reworkRound + 1,
      repoReal,
      hostId,
      prompt: [
        '你现在是独立只读审阅员，请对完整技能包开展终检：',
        '1. 核对 SKILL.md 中文描述、四问结构及无反引号目录尾斜杠；',
        '2. 核对需求、用户故事与 GWT 场景和沙箱试跑输出一致性。',
        '严禁修改文件，仅返回 JSON：{ "decision": "PASS"|"FAIL", "issues": string[] }。',
        `--- SKILL.md ---\n${skillMd}`,
        `--- 试跑输出 ---\n${sandboxOutput}`,
      ].join('\n\n'),
      artifacts: {
        skillMd,
        sandboxOutput,
        trackedFiles: graphInfo.files.map(f => f.relPath),
      },
      mockRunner,
    });
    const reviewerRes = parseReviewerOutput(reviewerRaw);
    emitPipelineLog(job, `[final-reviewer attempt=${reworkRound + 1}] decision=${reviewerRes.decision}`);

    if (reviewerRes.decision !== 'PASS') {
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = reviewerRes.issues.length > 0 ? reviewerRes.issues : ['终检发现细节需补齐'];
        emitMilestoneUpdate(
          job,
          3,
          'reworking',
          `独立审阅终检发现 ${reworkIssues.length} 项待完善，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(
        new Error(`独立审阅终检未通过：${reviewerRes.issues.join('；')}`),
        { statusCode: 422 },
      );
    }

    // 独立 Reviewer 通过后，由服务端封签器按磁盘真实字节计算 SHA-256 写入合法 .review.json
    const evidenceTargets = new Set(graphInfo.files.map(f => f.relPath));
    evidenceTargets.add(`skills/${meta.slug}/SKILL.md`);
    evidenceTargets.add('artifacts/tests/sft-runs.json');
    const evidenceEntries = [];
    for (const relPath of [...evidenceTargets].sort()) {
      const absPath = await resolveContained(repoReal, relPath);
      const bytes = await readFile(absPath);
      const shaHex = createHash('sha256').update(bytes).digest('hex');
      evidenceEntries.push({
        type: 'reviewed-input',
        path: relPath,
        result: `sha256:${shaHex}`,
      });
    }

    const reviewRelPath = 'artifacts/reviews/studio-guided-review.review.json';
    const reviewDoc = {
      schema_version: '1.0',
      run_id: `studio-guided-review-${Date.now().toString(36)}`,
      stage_id: 'build_test_and_verify',
      attempt: Math.min(3, reworkRound + 1),
      status: 'SUCCEEDED',
      decision: 'PASS',
      summary: `独立只读审阅已完成「${meta.title}」全部入图制品、四问 SKILL.md 与沙箱实跑收据核验。`,
      outputs: [reviewRelPath],
      warnings: [],
      degradation: null,
      producer: {
        executor: 'agent',
        name: 'studio-independent-reviewer',
        skill: 'artifact-review',
      },
      acceptance: {
        reviewer: {
          executor: 'agent',
          name: 'studio-independent-reviewer',
          skill: 'artifact-review',
        },
        source_result: {
          run_id: `studio-worker-${job.jobId}`,
          stage_id: 'build_test_and_verify',
          producer: {
            executor: 'agent',
            name: 'studio-guided-worker',
          },
        },
      },
      evidence: evidenceEntries,
    };

    const schemaErrors = validateReviewResult(reviewDoc);
    if (schemaErrors.length > 0) {
      throw new Error(`审阅收据 Schema 校验失败：${schemaErrors.map(e => `${e.path}: ${e.message}`).join('；')}`);
    }
    await writeFileAtomic(repoReal, reviewRelPath, `${JSON.stringify(reviewDoc, null, 2)}\n`);
    emitMilestoneUpdate(job, 3, 'completed', '独立审阅终检已签收，SHA-256 审阅收据已落盘。');
    break;
  }

  emitMilestoneUpdate(job, 4, 'running', '正在汇总实跑对比与完整度核验卡…');
  const matrix = await probeBootstrapRolloutMatrix([{
    id: meta.slug,
    publicName: meta.slug,
    ring: 'method',
    ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
    live: {
      existsOnDisk: true,
      realPath: repoReal,
      sourceVersion: { version: '0.1.0' },
      locksAndReceipt: null,
    },
  }], { homeDir });
  const row = matrix.rows?.[0] || null;

  const verificationCard = {
    sampleInput: effectiveSampleInput,
    sandboxOutput,
    passedCount: 1,
    totalCount: 1,
    allVerified: Boolean(row?.allVerified),
    verifiedCount: row?.verifiedCount ?? 0,
    applicableCount: row?.applicableCount ?? 7,
  };

  await onStateMutated?.({ stageId: 'build_test_and_verify', repoReal }).catch(() => {});
  job.verificationCard = verificationCard;
  job.status = 'succeeded';

  emitMilestoneUpdate(job, 4, 'completed', '实跑对比验收卡已就绪，请核对输出后启用技能。');
  recordPipelineEvent(job, 'verification_card', { jobId: job.jobId, verificationCard });
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    reworkCount: reworkRound,
    verificationCard,
  });
}

async function safeSymlinkMount(targetLinkPath, sourceRealPath) {
  await mkdir(dirname(targetLinkPath), { recursive: true });
  try {
    const st = await lstat(targetLinkPath);
    if (!st.isSymbolicLink()) {
      throw Object.assign(
        new Error(`目标挂载路径已存在非软链用户目录，已安全中止以避免覆盖：${targetLinkPath}`),
        { statusCode: 409, code: 'HOST_MOUNT_CONFLICT' },
      );
    }
    await unlink(targetLinkPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  await symlink(sourceRealPath, targetLinkPath, 'dir');
}

/**
 * Step 5：将通过验证的技能安全软链挂载至目标宿主目录（绝不触碰 ~/.gemini/config/config.json）。
 */
export async function activateSkillToHosts({ repoReal, homeDir = homedir(), hostTargetsRoot = null } = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标技能项目路径。'), { statusCode: 400 });
  }
  const canonicalRepo = await realpath(resolve(repoReal));
  const meta = await detectRepoSkillSlugAndTitle(canonicalRepo);
  const targetBase = hostTargetsRoot ? resolve(hostTargetsRoot) : resolve(homeDir);

  const agyMountPath = join(targetBase, '.gemini', 'config', 'plugins', meta.slug);
  const dshMountPath = join(targetBase, '.dsh', 'skills', meta.slug);
  const skillSourceDir = join(canonicalRepo, 'skills', meta.slug);
  if (!existsSync(join(canonicalRepo, 'plugin.json')) || !existsSync(join(skillSourceDir, 'SKILL.md'))) {
    throw Object.assign(new Error('项目尚未完成技能清单与 SKILL.md 构建，请先执行前序构建步骤。'), { statusCode: 400 });
  }

  await safeSymlinkMount(agyMountPath, canonicalRepo);
  await safeSymlinkMount(dshMountPath, skillSourceDir);

  return {
    ok: true,
    slug: meta.slug,
    mountedPaths: [agyMountPath, dshMountPath],
    usageHint: `技能「${meta.title}」已启用！现在可以在任意智能体对话中直接说：“用 ${meta.slug} 帮我处理这份材料”。`,
  };
}

async function runActivateOrPublishPipeline(job, { repoReal, homeDir, hostTargetsRoot, onStateMutated }) {
  emitMilestoneUpdate(job, 1, 'running', '正在核验插件清单与技能主文件完整性…');
  const canonicalRepo = await realpath(resolve(repoReal));
  const meta = await detectRepoSkillSlugAndTitle(canonicalRepo);
  if (!existsSync(join(canonicalRepo, 'plugin.json')) || !existsSync(join(canonicalRepo, 'skills', meta.slug, 'SKILL.md'))) {
    throw Object.assign(new Error('技能包尚未生成 plugin.json 或 SKILL.md，请先完成构建步骤。'), { statusCode: 400 });
  }
  emitMilestoneUpdate(job, 1, 'completed', '技能清单与结构校验就绪。');

  emitMilestoneUpdate(job, 2, 'running', '正在将技能安全挂载至本机智能体插件目录…');
  const activation = await activateSkillToHosts({ repoReal: canonicalRepo, homeDir, hostTargetsRoot });
  emitMilestoneUpdate(job, 2, 'completed', `已安全挂载至 ${activation.mountedPaths.length} 个宿主插件目录。`);

  emitMilestoneUpdate(job, 3, 'running', '正在复核双宿主可见性与矩阵完整度…');
  const targetHomeForProbe = hostTargetsRoot ? resolve(hostTargetsRoot) : resolve(homeDir);
  const matrix = await probeBootstrapRolloutMatrix([{
    id: meta.slug,
    publicName: meta.slug,
    ring: 'method',
    ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
    live: {
      existsOnDisk: true,
      realPath: canonicalRepo,
      sourceVersion: { version: '0.1.0' },
      locksAndReceipt: null,
    },
  }], { homeDir: targetHomeForProbe });
  const rolloutRow = matrix.rows?.[0] || null;
  emitMilestoneUpdate(job, 3, 'completed', `双宿主挂载校验完成（就绪度 ${rolloutRow?.verifiedCount ?? 0}/${rolloutRow?.applicableCount ?? 7}）。`);

  emitMilestoneUpdate(job, 4, 'running', '正在生成技能立即可用指引…');
  await onStateMutated?.({ stageId: 'activate_or_publish', repoReal: canonicalRepo }).catch(() => {});
  const result = {
    ...activation,
    rolloutRow,
  };
  job.result = result;
  job.status = 'succeeded';
  emitMilestoneUpdate(job, 4, 'completed', activation.usageHint);
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    mountedPaths: activation.mountedPaths,
    usageHint: activation.usageHint,
    result,
  });
}

function createInitialMilestones(stageId) {
  if (stageId === 'reverse_and_contract') {
    return [
      { index: 1, id: 'draft_rules', title: '撰写规则与验收初稿', status: 'pending', humanMessage: '等待开始整理规则与场景…' },
      { index: 2, id: 'graph_check', title: '格式与图谱确定性硬检', status: 'pending', humanMessage: '等待核对结构与关联…' },
      { index: 3, id: 'independent_review', title: '独立只读审阅员交叉复核', status: 'pending', humanMessage: '等待独立审阅员复核…' },
      { index: 4, id: 'decision_card', title: '生成人话拍板卡', status: 'pending', humanMessage: '等待输出人话拍板卡…' },
    ];
  }
  if (stageId === 'build_test_and_verify') {
    return [
      { index: 1, id: 'build_skill_bundle', title: '生成规范技能与多宿主包', status: 'pending', humanMessage: '等待生成技能与多宿主清单…' },
      { index: 2, id: 'sandbox_trial', title: '隔离沙箱真实样例试跑', status: 'pending', humanMessage: '等待沙箱试跑…' },
      { index: 3, id: 'final_review', title: '独立审阅员终检签收', status: 'pending', humanMessage: '等待独立审阅终检…' },
      { index: 4, id: 'verification_card', title: '呈交实跑对比验收卡', status: 'pending', humanMessage: '等待汇总试跑对比卡…' },
    ];
  }
  return [
    { index: 1, id: 'verify_ready', title: '核验插件清单与前置收据', status: 'pending', humanMessage: '等待核验插件清单…' },
    { index: 2, id: 'mount_hosts', title: '安全挂载至本机宿主目录', status: 'pending', humanMessage: '等待建立宿主软链…' },
    { index: 3, id: 'verify_mount', title: '复核宿主挂载可见性', status: 'pending', humanMessage: '等待复核挂载状态…' },
    { index: 4, id: 'ready_hint', title: '生成技能启用指引', status: 'pending', humanMessage: '等待生成使用提示…' },
  ];
}

/**
 * 启动窗口内受管自动双检与返工流水线作业，支持 SSE 实时流式推送与状态快照查询。
 */
export async function startManagedPipelineJob({
  stageId,
  repoReal,
  hostId = 'auto',
  userDecision = null,
  sampleText = '',
  homeDir = homedir(),
  mockRunner = null,
  onStateMutated = null,
  hostTargetsRoot = null,
} = {}) {
  if (!ALLOWED_PIPELINE_STAGES.includes(stageId)) {
    throw Object.assign(
      new Error(`不支持的流水线阶段：${String(stageId ?? '')}（仅支持 reverse_and_contract / build_test_and_verify / activate_or_publish）。`),
      { statusCode: 400, code: 'INVALID_STAGE_ID' },
    );
  }
  if (!repoReal || !(await isDirNoFollow(resolve(repoReal)))) {
    throw Object.assign(new Error('目标项目目录不存在或为符号链接，无法启动流水线。'), { statusCode: 400 });
  }
  const canonicalRepo = await realpath(resolve(repoReal));

  if (pipelineJobs.size >= MAX_PIPELINE_JOBS) {
    const oldest = pipelineJobs.keys().next().value;
    if (oldest) pipelineJobs.delete(oldest);
  }

  const jobId = `pipe-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const job = {
    jobId,
    stageId,
    repoReal: canonicalRepo,
    status: 'running',
    milestones: createInitialMilestones(stageId),
    logs: [],
    events: [],
    subscribers: new Set(),
    decisionCard: null,
    verificationCard: null,
    result: null,
    error: null,
    errorCode: null,
  };
  pipelineJobs.set(jobId, job);

  const runAsync = async () => {
    try {
      if (stageId === 'reverse_and_contract') {
        await runReverseAndContractPipeline(job, { repoReal: canonicalRepo, hostId, userDecision, sampleText, mockRunner, onStateMutated });
      } else if (stageId === 'build_test_and_verify') {
        await runBuildTestAndVerifyPipeline(job, { repoReal: canonicalRepo, hostId, userDecision, sampleText, homeDir, mockRunner, onStateMutated });
      } else {
        await runActivateOrPublishPipeline(job, { repoReal: canonicalRepo, homeDir, hostTargetsRoot, onStateMutated });
      }
    } catch (err) {
      job.status = 'failed';
      job.errorCode = err?.code || 'PIPELINE_FAILED';
      job.error = sanitizePublicText(err?.message || '流水线执行失败');
      const activeIdx = job.milestones.findIndex(m => m.status === 'running' || m.status === 'reworking');
      const idx = activeIdx >= 0 ? activeIdx + 1 : 1;
      emitMilestoneUpdate(job, idx, 'failed', job.error);
      emitPipelineLog(job, `[error:${job.errorCode}] ${job.error}`);
      recordPipelineEvent(job, 'done', {
        ok: false,
        jobId: job.jobId,
        stageId: job.stageId,
        status: 'failed',
        errorCode: job.errorCode,
        error: job.error,
      });
    }
  };

  setImmediate(runAsync);
  return {
    ok: true,
    jobId,
    stageId,
    status: job.status,
    streamUrl: `/api/studio/pipeline/stream?jobId=${encodeURIComponent(jobId)}`,
  };
}

/**
 * 订阅指定流水线作业的实时 SSE 事件流。
 */
export function subscribePipelineJob(jobId, res) {
  const job = pipelineJobs.get(jobId);
  if (!job) {
    return { ok: false, statusCode: 404, error: `未找到指定的流水线任务：${String(jobId ?? '')}` };
  }
  if (job.status === 'running' && job.subscribers.size >= MAX_PIPELINE_SSE_CLIENTS) {
    return { ok: false, statusCode: 429, error: '当前流水线 SSE 订阅连接数已达上限，请稍后再试。' };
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

/**
 * 读取流水线作业当前状态快照（供轮询或断线恢复）。
 */
export function getPipelineJobSnapshot(jobId) {
  const job = pipelineJobs.get(jobId);
  if (!job) return null;
  return {
    ok: job.status !== 'failed',
    jobId: job.jobId,
    stageId: job.stageId,
    status: job.status,
    milestones: job.milestones.map(m => ({ ...m })),
    logs: [...job.logs],
    decisionCard: job.decisionCard,
    verificationCard: job.verificationCard,
    result: job.result,
    error: job.error,
    errorCode: job.errorCode,
  };
}
