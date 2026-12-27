// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { stringify as stringifyYaml } from 'yaml';
import { assertSafePathWithinBase } from '../app-installer.mjs';
import { listEvalVaultCases, upsertEvalVaultCase } from '../blind-eval-runner.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  buildStudioChildEnv,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  deriveSafeProjectSlug,
  isDirNoFollow,
  isRegularFileNoFollow,
  loadExecutionDriver,
  readManagedReplyFromTrace,
  sanitizeSegment,
  updatePreferencesSafe,
} from './environment.mjs';
import {
  assertSafeChatOrSampleInput,
  buildManagedSessionMetadata,
  maskStructuredDeep,
  resolveHostForExecution,
  resolveSecurityContext,
} from './sandbox.mjs';
import { readExploreSessionFileSafe, resolveUnifiedExploreSessionStorage } from './explore-chat.mjs';

export function tryParseJsonPayload(rawText) {
  const raw = String(rawText ?? '').trim();
  if (!raw) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // 扫描提取首个括号平衡且可解析的 JSON 对象，兼容前后说明文字或相邻多段 JSON
  }
  const sources = fenced ? [candidate, raw] : [raw];
  for (const src of sources) {
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') {
        if (depth === 0) start = i;
        depth += 1;
      } else if (ch === '}') {
        if (depth > 0) {
          depth -= 1;
          if (depth === 0 && start >= 0) {
            try {
              const parsed = JSON.parse(src.slice(start, i + 1));
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
            } catch {
              // 忽略非 JSON 花括号片段，继续扫描后续平衡对象
            }
            start = -1;
          }
        }
      }
    }
  }
  return null;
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

export function buildFourQuestionsSkillMd({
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

export async function hasPackageTestScriptInRoot(repoReal, overlayReal = null) {
  for (const base of [overlayReal, repoReal].filter(Boolean)) {
    const pkgPath = join(base, 'package.json');
    if (await isRegularFileNoFollow(pkgPath)) {
      try {
        const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        if (typeof pkg?.scripts?.test === 'string' && pkg.scripts.test.trim()) {
          return true;
        }
      } catch {}
      return false;
    }
  }
  return false;
}

export async function hasAnyNodeTestFileInRoot(repoReal, overlayReal = null) {
  for (const base of [overlayReal, repoReal].filter(Boolean)) {
    const testDir = join(base, 'test');
    if (await isDirNoFollow(testDir)) {
      const entries = await readdir(testDir, { withFileTypes: true }).catch(() => []);
      if (entries.some(e => e.isFile() && !e.isSymbolicLink() && /\.test\.mjs$/i.test(e.name))) {
        return true;
      }
    }
  }
  return false;
}

function buildSkillContractTestSource() {
  return `import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

async function collectSkillMdFiles() {
  const results = [];
  const skillsDir = join(ROOT_DIR, 'skills');
  if (existsSync(join(skillsDir, 'SKILL.md'))) {
    results.push(join(skillsDir, 'SKILL.md'));
  }
  const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const candidate = join(skillsDir, ent.name, 'SKILL.md');
    if (existsSync(candidate)) results.push(candidate);
  }
  return results;
}

test('SKILL.md 契约校验：存在非空主文件、Frontmatter 合法且不含明文密钥', async () => {
  const skillFiles = await collectSkillMdFiles();
  assert.ok(skillFiles.length > 0, '项目中必须至少包含一份 skills/**/SKILL.md');

  for (const filePath of skillFiles) {
    const raw = await readFile(filePath, 'utf8');
    assert.ok(raw.trim().length > 0, \`SKILL.md 不能为空：\${filePath}\`);

    const fmMatch = /^---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n([\\s\\S]*)$/.exec(raw);
    assert.ok(fmMatch, \`SKILL.md 必须包含合法的 YAML frontmatter：\${filePath}\`);

    const fmRaw = fmMatch[1];
    assert.match(fmRaw, /(?:^|\\n)name:\\s*\\S+/, 'Frontmatter 必须包含非空 name 字段');
    assert.match(fmRaw, /(?:^|\\n)description:\\s*\\S+/, 'Frontmatter 必须包含非空 description 字段');
    assert.equal(/\\bsk-[A-Za-z0-9_-]{8,}\\b/.test(raw), false, 'SKILL.md 严禁包含明文 sk- 密钥');
  }
});
`;
}

export async function ensureNewSkillVerificationScaffold({
  targetWriteRoot,
  repoRealForLayout,
  overlayReal = null,
  homeDir = null,
  runtimeBaseDir = null,
  meta = {},
  extraSecrets = [],
  endpointTier = 'public_cloud',
} = {}) {
  const createdRelPaths = [];
  const hasPkgTest = await hasPackageTestScriptInRoot(repoRealForLayout, overlayReal);
  const hasTestFiles = await hasAnyNodeTestFileInRoot(repoRealForLayout, overlayReal);

  if (!hasPkgTest && !hasTestFiles) {
    let existingPkg = null;
    for (const base of [overlayReal, repoRealForLayout].filter(Boolean)) {
      const pkgPath = join(base, 'package.json');
      if (await isRegularFileNoFollow(pkgPath)) {
        try {
          existingPkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        } catch {}
        break;
      }
    }
    const pkgObj = {
      name: existingPkg?.name || sanitizeSegment(meta.slug, 'custom-skill'),
      version: existingPkg?.version || '0.1.0',
      private: existingPkg?.private ?? true,
      ...(existingPkg && typeof existingPkg === 'object' ? existingPkg : {}),
      type: 'module',
      scripts: {
        ...(existingPkg?.scripts && typeof existingPkg.scripts === 'object' ? existingPkg.scripts : {}),
        test: 'node --test test/skill-contract.test.mjs',
        'test:smoke': 'node --test test/skill-contract.test.mjs',
      },
    };
    await writeFileAtomic(targetWriteRoot, 'package.json', `${JSON.stringify(pkgObj, null, 2)}\n`);
    await writeFileAtomic(targetWriteRoot, 'test/skill-contract.test.mjs', buildSkillContractTestSource());
    createdRelPaths.push('package.json', 'test/skill-contract.test.mjs');
  }

  const existingCases = await listEvalVaultCases({
    workspaceRoot: repoRealForLayout,
    homeDir,
    runtimeBaseDir,
  }).catch(() => ({ totalCount: 0 }));
  let seededEvalCase = false;
  if ((existingCases?.totalCount || 0) === 0) {
    const safeTitle = maskSensitiveLiterals(String(meta.title || meta.slug || '新技能'), { extraSecrets, endpointTier });
    await upsertEvalVaultCase({
      workspaceRoot: repoRealForLayout,
      homeDir,
      runtimeBaseDir,
      caseId: 'initial-skill-contract-case',
      sliceId: 'primary-slice',
      sampleId: 'INIT-CASE-01',
      title: `${safeTitle} 初始合规边界样例`,
      originalExcerpt: `按「${safeTitle}」业务规范核对标准合规输入并输出结构化结论。`,
      sampleInput: '标准合规业务输入：关键字段齐全、符合业务边界且遵守不做限制。',
      endpointTier,
      extraSecrets,
      resetDraftEval: false,
    });
    seededEvalCase = true;
  }

  return {
    createdRelPaths,
    seededEvalCase,
  };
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
  runtimeBaseDir = null,
  workspaceRoot = '.',
  extraSecrets = [],
  mockRunner = null,
  rawTranscript = '',
} = {}) {
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const cleanRaw = String(rawTranscript ?? '').trim();
  if (cleanRaw) {
    assertSafeChatOrSampleInput(cleanRaw, maskOpts);
  }

  const { paths, layout } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
  });
  const safeSessionId = sanitizeSegment(sessionId, `exp-${Date.now().toString(36)}`);
  const loaded = await readExploreSessionFileSafe(layout, safeSessionId, { legacyPaths: paths });

  let messages = Array.isArray(loaded?.session?.messages) ? loaded.session.messages : [];
  if (messages.length === 0 && cleanRaw) {
    messages = [{ role: 'user', content: maskSensitiveLiterals(cleanRaw, maskOpts), at: new Date().toISOString() }];
  } else {
    messages = maskStructuredDeep(messages, maskOpts);
  }
  if (messages.length === 0) {
    throw Object.assign(new Error('未找到可提炼的探索对话记录，请先在对话窗口完成至少一轮试做。'), { statusCode: 400 });
  }

  const firstUserText = messages.find(m => m.role === 'user')?.content || '';
  const inferredTitle = String(title ?? '').trim()
    || firstUserText.split(/[。\n!?！？]/)[0].trim().slice(0, 28)
    || '自动化业务助手技能';

  const parentDir = await validateAllowedDistillParentDir(targetParentDir, paths, allowedParentRoots);

  const distillPrompt = maskSensitiveLiterals([
    '请把以下探索对话提炼成一个可复用的技能草稿，严格返回 JSON 对象：',
    '{ "title": string, "summary": string, "steps": [{ "stepNumber": number, "title": string, "detail": string, "output": string }], "skillMarkdown"?: string }',
    '要求：步骤控制在 3–5 步，全部使用自然专业中文，不要包含内部编码术语。',
    JSON.stringify(messages, null, 2),
  ].join('\n\n'), maskOpts);

  let driver = null;
  let resolvedExec = null;
  if (typeof mockRunner !== 'function') {
    driver = await loadExecutionDriver();
    resolvedExec = await resolveHostForExecution(hostId, driver, { homeDir, env: process.env });
    if (!resolvedExec.hostId) {
      throw Object.assign(
        new Error(resolvedExec.preferredHostUnavailable
          ? `当前显式锁定的宿主 ${resolvedExec.preferredHostId} 暂不可用，已失败关闭，不会静默切换其他引擎。`
          : '当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness（dsh） 后再提炼技能草稿。'),
        { statusCode: 503, code: 'NO_AVAILABLE_HOST', hostResolvedFrom: resolvedExec.hostResolvedFrom || 'auto', preferredHostId: resolvedExec.preferredHostId || 'auto', preferredHostUnavailable: Boolean(resolvedExec.preferredHostUnavailable) },
      );
    }
  }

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
    const tmpBase = await realpath(tmpdir());
    const sandboxDir = await mkdtemp(join(tmpBase, 'sfs-distill-ws-'));
    const traceDir = await mkdtemp(join(tmpBase, 'sfs-distill-tr-'));
    try {
      const bundleId = `sfs-distill-${Date.now().toString(36)}`;
      const sessionMeta = buildManagedSessionMetadata(projectSlug || safeSessionId, bundleId);
      await driver.runManagedHostCliSession({
        hostId: resolvedExec.hostId,
        prompt: distillPrompt,
        workspaceRoot: sandboxDir,
        traceOutputDir: traceDir,
        bundleId,
        subject: sessionMeta.subject,
        attempt: sessionMeta.attempt,
        sourceEnv: buildStudioChildEnv(process.env),
        cliEnvInitScript: resolvedExec.cliEnvInitScript || undefined,
        cliEnvHomeDir: homeDir || undefined,
        extraArgs: resolvedExec.hostId === 'claude-code' ? ['--tools', ''] : [],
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

  distilled = maskStructuredDeep(distilled, maskOpts);
  const resolvedTitle = maskSensitiveLiterals(String(distilled?.title || inferredTitle).trim() || inferredTitle, maskOpts);
  const summary = maskSensitiveLiterals(String(
    distilled?.summary || `将「${resolvedTitle}」的多轮试做经验固化为稳定可复用的跨宿主技能。`,
  ).trim(), maskOpts);
  const rawSteps = Array.isArray(distilled?.steps) && distilled.steps.length > 0
    ? distilled.steps
    : buildFallbackStepsFromTranscript(messages, resolvedTitle);
  const steps = rawSteps.slice(0, 5).map((s, idx) => ({
    stepNumber: Number(s?.stepNumber) || (idx + 1),
    title: maskSensitiveLiterals(String(s?.title || `步骤 ${idx + 1}`).trim(), maskOpts),
    detail: maskSensitiveLiterals(String(s?.detail || '完成对应业务核对与整理动作。').trim(), maskOpts),
    output: maskSensitiveLiterals(String(s?.output || '结构化输出').trim(), maskOpts),
  }));

  const sampleInput = maskSensitiveLiterals(messages.find(m => m.sampleText)?.sampleText || '', maskOpts);
  const skillRelPath = `skills/${projectSlug}/SKILL.md`;
  let skillMd = typeof distilled?.skillMarkdown === 'string' && distilled.skillMarkdown.includes('## 一、')
    ? stripTrailingSlashInBackticks(distilled.skillMarkdown)
    : buildFourQuestionsSkillMd({ slug: projectSlug, title: resolvedTitle, summary, steps, sampleInput });
  skillMd = maskSensitiveLiterals(skillMd, maskOpts);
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
  const exploreContextDoc = maskStructuredDeep({
    schemaVersion: 1,
    sessionId: safeSessionId,
    projectSlug,
    title: resolvedTitle,
    summary,
    steps,
    sampleInput,
    messages,
  }, maskOpts);

  await writeFileAtomic(projectRoot, 'artifact-graph.config.yaml', graphConfigText);
  await writeFileAtomic(projectRoot, 'artifact-profiles/project.yaml', projectYamlText);
  await writeFileAtomic(projectRoot, 'agent-methods.yaml', agentMethodsText);
  await writeFileAtomic(projectRoot, skillRelPath, skillMd);

  const scaffoldOut = await ensureNewSkillVerificationScaffold({
    targetWriteRoot: projectRoot,
    repoRealForLayout: projectRoot,
    homeDir,
    runtimeBaseDir,
    meta: { slug: projectSlug, title: resolvedTitle, summary, sampleInput },
    extraSecrets: securityCtx.secretLiterals,
    endpointTier: securityCtx.endpointTier,
  });

  const draftLayout = await resolveStudioRuntimeLayout({ workspaceRoot: projectRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(draftLayout);
  await writeAtomicWithFsync(draftLayout.exploratoryDraftFile, `${JSON.stringify(exploreContextDoc, null, 2)}\n`, {
    baseDir: draftLayout.safeBaseBoundary,
  });

  await updatePreferencesSafe({ homeDir }, (preferences) => {
    preferences.lastWorkspaceRoot = projectRoot;
    return preferences;
  });

  return {
    ok: true,
    sessionId: safeSessionId,
    projectSlug,
    projectRoot,
    skillPath: skillRelPath,
    title: resolvedTitle,
    summary,
    steps,
    seededEvalCase: scaffoldOut.seededEvalCase,
    createdFiles: [
      'artifact-graph.config.yaml',
      'artifact-profiles/project.yaml',
      'agent-methods.yaml',
      skillRelPath,
      ...scaffoldOut.createdRelPaths,
    ],
  };
}
