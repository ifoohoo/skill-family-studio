// @requirement REQ-STUDIO-028
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// 通用软件工程项目（非技能族）从模板预演与受控建项落盘模块。

import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { digestDocument } from 'skill-family-contracts';
import { digestBytes, writeFileAtomic } from 'skill-family-harness-node';
import { applyWorkbenchProfile } from '../guided-workbench/profiles.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  KEBAB_ID_RE,
  SENSITIVE_SEGMENTS,
  SENSITIVE_SYSTEM_PREFIXES,
  computeSafeAllowedParentRoots,
  httpErr,
  isWithinDir,
  normalizeSafeSingleLineName,
} from './shared.mjs';

const execFileAsync = promisify(execFile);

const PYTHON_RESERVED_SLUGS = new Set([
  'false', 'none', 'true', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
  'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise',
  'return', 'try', 'while', 'with', 'yield', 'match', 'case', 'type',
  'test', 'tests', 'site', 'sys', 'os', 'io', 're', 'json', 'logging',
]);

export const SOFTWARE_STARTER_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'software-web-starter',
    kind: 'software',
    title: '通用 Web 应用工程',
    badge: 'Node / Web',
    recommendedFor: '前端页面、本地控制台或前后端一体 Web 业务项目',
    summary: '含静态页、Node 服务入口、原生冒烟测试、.gitignore 与 Web 工程追溯画像。',
    profileSpecs: Object.freeze(['software-engineering:web']),
    runtimeKind: 'node',
  }),
  Object.freeze({
    id: 'software-cli-starter',
    kind: 'software',
    title: '命令行与工具库工程',
    badge: 'Node / CLI',
    recommendedFor: '自动化脚本、开发者工具包或命令行客户端',
    summary: '含可执行 bin 入口、模块库源码、原生冒烟测试、.gitignore 与 CLI 工程追溯画像。',
    profileSpecs: Object.freeze(['software-engineering:cli']),
    runtimeKind: 'node',
  }),
  Object.freeze({
    id: 'software-api-starter',
    kind: 'software',
    title: '后端 API 服务工程',
    badge: 'Node / API',
    recommendedFor: 'HTTP 接口服务、微服务或数据聚合后端',
    summary: '含本地回环 HTTP 路由骨架、健康检查测试、.gitignore 与 API 工程追溯画像。',
    profileSpecs: Object.freeze(['software-engineering:api']),
    runtimeKind: 'node',
  }),
  Object.freeze({
    id: 'software-python-starter',
    kind: 'software',
    title: 'Python 应用与脚本工程',
    badge: 'Python',
    recommendedFor: '数据处理、自动化脚本或 Python 业务服务（配远端测试收据闭环）',
    summary: '含 pyproject.toml、src 包结构、pytest 冒烟用例、.gitignore 与工程追溯画像。',
    profileSpecs: Object.freeze(['software-engineering:cli']),
    runtimeKind: 'python',
  }),
]);

export function isSoftwareStarterTemplateId(templateId) {
  return SOFTWARE_STARTER_TEMPLATES.some(t => t.id === templateId);
}

export function listSoftwareStarterTemplates() {
  return SOFTWARE_STARTER_TEMPLATES.map(t => ({
    id: t.id,
    kind: t.kind,
    title: t.title,
    badge: t.badge,
    recommendedFor: t.recommendedFor,
    summary: t.summary,
    profileSpecs: [...t.profileSpecs],
    runtimeKind: t.runtimeKind,
    hasBlueprint: false,
  }));
}

function toPythonPackageSlug(projectId) {
  const slug = String(projectId || '').trim().replace(/-/g, '_');
  if (!/^[a-z][a-z0-9_]{0,48}$/.test(slug) || PYTHON_RESERVED_SLUGS.has(slug)) {
    throw httpErr(
      400,
      'INVALID_PYTHON_PACKAGE_SLUG',
      `项目标识 "${projectId}" 派生的 Python 包名 "${slug}" 为保留字或冲突模块名，请更换其他标识（例如 my-data-tool）。`,
    );
  }
  return slug;
}

async function resolveSoftwareTargetLocation({ workspaceRoot, parentDir = '..', projectId, allowedRoots = [] }) {
  if (typeof projectId !== 'string' || !KEBAB_ID_RE.test(projectId.trim())) {
    throw httpErr(400, 'INVALID_PROJECT_ID', '项目标识（projectId）必须为小写短横线格式（例如 my-web-app）。');
  }
  const cleanId = projectId.trim();
  const rawParent = typeof parentDir === 'string' && parentDir.trim() ? parentDir.trim() : '..';
  if (rawParent.includes('\0')) {
    throw httpErr(400, 'INVALID_PARENT_DIR', '父目录路径包含非法空字节。');
  }
  const { wsReal, allowedParentReals } = await computeSafeAllowedParentRoots(workspaceRoot, allowedRoots);
  const candidateParentAbs = path.isAbsolute(rawParent) ? path.resolve(rawParent) : path.resolve(wsReal, rawParent);
  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (candidateParentAbs === prefix || candidateParentAbs.startsWith(`${prefix}/`)) {
      throw httpErr(403, 'SENSITIVE_PATH_FORBIDDEN', '禁止在受保护系统目录下创建项目。');
    }
  }
  let parentStat;
  try {
    parentStat = await lstat(candidateParentAbs);
  } catch {
    throw httpErr(400, 'PARENT_NOT_FOUND', '指定的父目录尚不存在，请先选择已存在的本地工作区目录。');
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw httpErr(400, 'PARENT_NOT_PLAIN_DIRECTORY', '父目录必须是普通本地目录（拒绝软链接或非目录路径）。');
  }
  const parentReal = await realpath(candidateParentAbs);
  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (parentReal === prefix || parentReal.startsWith(`${prefix}/`)) {
      throw httpErr(403, 'SENSITIVE_PATH_FORBIDDEN', '禁止在受保护系统目录下创建项目。');
    }
  }
  if (parentReal.split(path.sep).filter(Boolean).some(seg => SENSITIVE_SEGMENTS.has(seg))) {
    throw httpErr(403, 'SENSITIVE_SEGMENT_FORBIDDEN', '目标父目录包含敏感凭据或缓存路径段，已拒绝访问。');
  }
  if (!allowedParentReals.some(base => isWithinDir(parentReal, base))) {
    throw httpErr(403, 'PARENT_OUTSIDE_ALLOWED_ROOTS', '目标父目录超出当前 Studio 工作区允许创建的目录边界。');
  }

  const targetAbs = path.join(parentReal, cleanId);
  let targetState = 'not_created_yet';
  let existingEntryCount = 0;
  try {
    const tStat = await lstat(targetAbs);
    if (tStat.isSymbolicLink() || !tStat.isDirectory()) {
      targetState = 'not_plain_directory';
    } else {
      const entries = await readdir(targetAbs);
      existingEntryCount = entries.length;
      targetState = entries.length === 0 ? 'empty_directory' : 'non_empty_refused';
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw httpErr(400, 'TARGET_STAT_FAILED', `无法检查目标路径状态：${err?.code || 'UNKNOWN'}`);
    }
  }
  const relFromWs = path.relative(wsReal, targetAbs).split(path.sep).join('/');
  const portableDisplayPath = relFromWs && !relFromWs.startsWith('../..') && !path.isAbsolute(relFromWs)
    ? relFromWs
    : sanitizePublicText(targetAbs);

  return {
    wsReal,
    parentReal,
    allowedParentReals,
    workspaceDirName: cleanId,
    targetAbs,
    portableDisplayPath,
    targetState,
    existingEntryCount,
    targetReady: targetState === 'not_created_yet' || targetState === 'empty_directory',
  };
}

function buildCommonSoftwareGovernanceFiles({ projectId, projectName, template, seedArtifactGraph }) {
  const today = new Date().toISOString().slice(0, 10);
  const gitignore = [
    'node_modules/',
    'dist/',
    'coverage/',
    '__pycache__/',
    '*.py[cod]',
    '.pytest_cache/',
    '.venv/',
    '.skill-family-studio/',
    '.runs/',
    '.DS_Store',
    '.env',
    '.env.*',
    '',
  ].join('\n');

  const readme = [
    `# ${projectName}`,
    '',
    `> 由 Skill Family Studio 按「${template.title}」起步骨架创建（项目标识：\`${projectId}\`）。`,
    '',
    '## 快速开始',
    '',
    template.runtimeKind === 'python'
      ? '- 远端或隔离环境运行测试：`pytest -o junit_family=xunit1 --junitxml=remote-junit.xml`'
      : '- 运行冒烟测试：`npm test`',
    '',
  ].join('\n');

  const agentsMd = [
    `# ${projectName} 协作约定`,
    '',
    '- 需求与设计演进统一记录在 `artifacts/` 下，变更前请核对关联规格与测试。',
    '- 未经用户明确确认，严禁自动执行 `git push`、`git tag` 或远端发布操作。',
    '',
  ].join('\n');

  const files = [
    { path: '.gitignore', fileClass: 'handwritten', content: gitignore },
    { path: 'README.md', fileClass: 'handwritten', content: readme },
    { path: 'AGENTS.md', fileClass: 'handwritten', content: agentsMd },
  ];

  if (seedArtifactGraph) {
    const reqContent = [
      '---',
      'id: REQ-001',
      `title: ${projectName} 初始核心能力`,
      `summary: 定义 ${projectName} 的首批目标场景、范围边界与可验证验收标准。`,
      'status: open',
      `date: ${today}`,
      'demand_kind: business',
      'disposition: retained',
      '---',
      '',
      `# REQ-001 ${projectName} 初始核心能力`,
      '',
      '## 一、背景与目标',
      '',
      `明确 ${projectName} 的核心使用场景与最小可用闭环。`,
      '',
      '## 二、验收标准',
      '',
      '1. 主路径可通过自动化冒烟测试验证。',
      '',
    ].join('\n');
    files.push({ path: 'artifacts/requirements/REQ-001.md', fileClass: 'handwritten', content: reqContent });
  }
  return files;
}

function buildTemplateSourceFiles({ projectId, projectName, template }) {
  if (template.id === 'software-python-starter') {
    const pkgSlug = toPythonPackageSlug(projectId);
    return [
      {
        path: 'pyproject.toml',
        fileClass: 'handwritten',
        content: [
          '[build-system]',
          'requires = ["setuptools>=68"]',
          'build-backend = "setuptools.build_meta"',
          '',
          '[project]',
          `name = "${projectId}"`,
          'version = "0.1.0"',
          `description = "${projectName}"`,
          'requires-python = ">=3.10"',
          '',
          '[tool.pytest.ini_options]',
          'testpaths = ["tests"]',
          '',
        ].join('\n'),
      },
      { path: `src/${pkgSlug}/__init__.py`, fileClass: 'handwritten', content: 'from .main import greet\n\n__all__ = ["greet"]\n' },
      {
        path: `src/${pkgSlug}/main.py`,
        fileClass: 'handwritten',
        content: `def greet(name: str = "${projectName}") -> str:\n    return f"Hello, {name}!"\n`,
      },
      {
        path: 'tests/test_smoke.py',
        fileClass: 'handwritten',
        content: `from ${pkgSlug}.main import greet\n\n\ndef test_greet_smoke():\n    assert "${projectName}" in greet()\n`,
      },
    ];
  }

  const pkgJson = {
    name: projectId,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: projectName,
    scripts: {
      test: 'node --test test/*.test.mjs',
      'test:smoke': 'node --test test/smoke.test.mjs',
    },
    ...(template.id === 'software-cli-starter' ? { bin: { [projectId]: `./bin/${projectId}.mjs` } } : {}),
  };

  const files = [
    { path: 'package.json', fileClass: 'handwritten', content: `${JSON.stringify(pkgJson, null, 2)}\n` },
  ];

  if (template.id === 'software-web-starter') {
    files.push(
      {
        path: 'src/index.mjs',
        fileClass: 'handwritten',
        content: `export function renderGreeting(name = '${projectName}') {\n  return \`<h1>\${name}</h1>\`;\n}\n`,
      },
      {
        path: 'src/web/index.html',
        fileClass: 'handwritten',
        content: `<!doctype html>\n<html lang="zh-CN">\n<head><meta charset="utf-8" /><title>${projectName}</title></head>\n<body><main id="app"><h1>${projectName}</h1></main></body>\n</html>\n`,
      },
      {
        path: 'test/smoke.test.mjs',
        fileClass: 'handwritten',
        content: `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { renderGreeting } from '../src/index.mjs';\n\ntest('renderGreeting outputs project title', () => {\n  assert.match(renderGreeting(), /${projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/);\n});\n`,
      },
    );
  } else if (template.id === 'software-cli-starter') {
    files.push(
      {
        path: 'src/index.mjs',
        fileClass: 'handwritten',
        content: `export function formatCliBanner(name = '${projectName}') {\n  return \`\${name} ready\`;\n}\n`,
      },
      {
        path: `bin/${projectId}.mjs`,
        fileClass: 'handwritten',
        content: "#!/usr/bin/env node\nimport { formatCliBanner } from '../src/index.mjs';\nconsole.log(formatCliBanner());\n",
      },
      {
        path: 'test/smoke.test.mjs',
        fileClass: 'handwritten',
        content: "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { formatCliBanner } from '../src/index.mjs';\n\ntest('CLI banner smoke', () => {\n  assert.ok(formatCliBanner().includes('ready'));\n});\n",
      },
    );
  } else {
    files.push(
      {
        path: 'src/server.mjs',
        fileClass: 'handwritten',
        content: "export function handleHealth() {\n  return { ok: true, status: 'healthy' };\n}\n",
      },
      {
        path: 'test/smoke.test.mjs',
        fileClass: 'handwritten',
        content: "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { handleHealth } from '../src/server.mjs';\n\ntest('API health smoke', () => {\n  assert.deepEqual(handleHealth(), { ok: true, status: 'healthy' });\n});\n",
      },
    );
  }
  return files;
}

export async function previewSoftwareTemplateScaffold({
  workspaceRoot = '.',
  parentDir = '..',
  projectId,
  projectName,
  templateId = 'software-web-starter',
  seedArtifactGraph = true,
  initGitRepo = true,
  allowedRoots = [],
} = {}) {
  const template = SOFTWARE_STARTER_TEMPLATES.find(t => t.id === templateId);
  if (!template) {
    throw httpErr(400, 'UNKNOWN_WIZARD_TEMPLATE', `未知的软件工程模板标识：${String(templateId)}`);
  }
  const location = await resolveSoftwareTargetLocation({ workspaceRoot, parentDir, projectId, allowedRoots });
  const cleanId = location.workspaceDirName;
  const safeProjectName = normalizeSafeSingleLineName(projectName, cleanId);
  const seedFlag = seedArtifactGraph !== false;
  const gitFlag = initGitRepo !== false;

  const sourceFiles = [
    ...buildCommonSoftwareGovernanceFiles({ projectId: cleanId, projectName: safeProjectName, template, seedArtifactGraph: seedFlag }),
    ...buildTemplateSourceFiles({ projectId: cleanId, projectName: safeProjectName, template }),
  ];

  const previewFiles = sourceFiles.map(f => ({
    path: f.path,
    fileClass: f.fileClass,
    source: 'software-starter',
    sha256: digestBytes(Buffer.from(f.content, 'utf8')),
    bytes: Buffer.byteLength(f.content, 'utf8'),
  }));

  if (seedFlag) {
    previewFiles.push(
      { path: 'artifact-profiles/project.yaml', fileClass: 'managed', source: 'workbench-profile-apply', sha256: null, bytes: 0 },
      { path: 'artifact-graph.config.yaml', fileClass: 'managed', source: 'workbench-profile-apply', sha256: null, bytes: 0 },
    );
  }

  const planDigest = digestDocument({
    schemaVersion: 1,
    kind: 'skill-family-studio.software-scaffold-plan',
    project: { projectId: cleanId, projectName: safeProjectName },
    templateId: template.id,
    profileSpecs: [...template.profileSpecs],
    seedArtifactGraph: seedFlag,
    initGitRepo: gitFlag,
    targetDisplayPath: location.portableDisplayPath,
    files: previewFiles.map(f => ({ path: f.path, fileClass: f.fileClass, sha256: f.sha256 })),
  });

  return {
    ok: true,
    templateKind: 'software',
    project: { projectId: cleanId, projectName: safeProjectName, profileSpecs: [...template.profileSpecs] },
    workspaceDirName: cleanId,
    template: {
      id: template.id,
      kind: 'software',
      title: template.title,
      badge: template.badge,
      profileSpecs: [...template.profileSpecs],
      hasBlueprint: false,
    },
    seedArtifactGraph: seedFlag,
    initGitRepo: gitFlag,
    target: {
      displayPath: location.portableDisplayPath,
      workspaceDirName: cleanId,
      state: location.targetState,
      existingEntryCount: location.existingEntryCount,
      ready: location.targetReady,
    },
    counts: {
      totalFiles: previewFiles.length,
      foundationManaged: previewFiles.filter(f => f.fileClass === 'managed').length,
      handwritten: previewFiles.filter(f => f.fileClass === 'handwritten').length,
      overlayFiles: 0,
    },
    planDigest,
    files: previewFiles,
    _sourceFiles: sourceFiles,
    _location: location,
  };
}

export async function executeSoftwareTemplateScaffold({
  workspaceRoot = '.',
  parentDir = '..',
  projectId,
  projectName,
  templateId = 'software-web-starter',
  seedArtifactGraph = true,
  initGitRepo = true,
  expectedPlanDigest,
  hitlConfirmed = false,
  allowedRoots = [],
} = {}) {
  if (hitlConfirmed !== true) {
    throw httpErr(400, 'HITL_CONFIRMATION_REQUIRED', '缺少人工显式确认（hitlConfirmed: true），已拒绝创建项目。');
  }
  if (typeof expectedPlanDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectedPlanDigest.trim())) {
    throw httpErr(400, 'PLAN_DIGEST_REQUIRED', '缺少有效的 64 位十六进制 expectedPlanDigest 预演摘要。');
  }
  const preview = await previewSoftwareTemplateScaffold({
    workspaceRoot,
    parentDir,
    projectId,
    projectName,
    templateId,
    seedArtifactGraph,
    initGitRepo,
    allowedRoots,
  });
  if (preview.planDigest !== expectedPlanDigest.trim()) {
    throw httpErr(409, 'PLAN_DIGEST_MISMATCH', '当前提交参数与已确认的预演摘要不一致，请重新预演后再确认执行。');
  }
  const loc = preview._location;
  if (!loc.targetReady) {
    throw httpErr(409, 'TARGET_NOT_EMPTY', `目标路径不可创建骨架（当前状态：${loc.targetState}，已有条目 ${loc.existingEntryCount} 个）。`);
  }

  // 防 symlink TOCTOU：已存在则 lstat 确认非软链且为空；不存在则非递归 mkdir 原子占位
  try {
    const st = await lstat(loc.targetAbs);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw httpErr(409, 'TARGET_SYMLINK_FORBIDDEN', '目标目录为符号链接或非普通目录，已拒绝写入。');
    }
    const existing = await readdir(loc.targetAbs);
    if (existing.length > 0) {
      throw httpErr(409, 'TARGET_NOT_EMPTY', '目标目录已非空，已拒绝覆盖写入。');
    }
  } catch (err) {
    if (err?.statusCode) throw err;
    if (err?.code !== 'ENOENT') throw httpErr(400, 'TARGET_STAT_FAILED', `无法检查目标路径：${err?.code || 'UNKNOWN'}`);
    await mkdir(loc.targetAbs);
  }

  const targetReal = await realpath(loc.targetAbs);
  if (!loc.allowedParentReals.some(base => isWithinDir(targetReal, base))) {
    throw httpErr(403, 'TARGET_OUTSIDE_ALLOWED_ROOTS', '目标目录解析后超出允许目录边界，已中止写入。');
  }

  for (const file of preview._sourceFiles) {
    await writeFileAtomic(targetReal, file.path, file.content);
  }

  let profileApplyResult = null;
  if (preview.seedArtifactGraph) {
    profileApplyResult = await applyWorkbenchProfile({
      repoReal: targetReal,
      specs: preview.template.profileSpecs,
      projectId: preview.project.projectId,
      projectName: preview.project.projectName,
      syncGraphConfig: true,
    });
  }

  let gitInitStatus = 'disabled';
  if (preview.initGitRepo) {
    try {
      await execFileAsync('git', ['init'], {
        cwd: targetReal,
        timeout: 4000,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(targetReal), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      });
      gitInitStatus = 'initialized';
    } catch {
      gitInitStatus = 'skipped_no_git';
    }
  }

  return {
    ok: true,
    templateKind: 'software',
    project: preview.project,
    workspaceDirName: preview.workspaceDirName,
    templateId: preview.template.id,
    profileSpecs: preview.template.profileSpecs,
    seedArtifactGraph: preview.seedArtifactGraph,
    initGitRepo: preview.initGitRepo,
    gitInitStatus,
    planDigest: preview.planDigest,
    targetReal,
    targetDisplayPath: loc.portableDisplayPath,
    profileApplied: Boolean(profileApplyResult?.ok),
    writtenFileCount: preview.counts.totalFiles,
  };
}
