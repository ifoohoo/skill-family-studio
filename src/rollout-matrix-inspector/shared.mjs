// @feature STU005
// 横展追踪矩阵共享常量、安全受控文件读取、Frontmatter 解析与矩阵单元格构造器。

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { sanitizePublicText, stripYamlFrontmatter } from '../markdown-render.mjs';

export const ROLLOUT_MATRIX_COLUMNS = Object.freeze([
  Object.freeze({
    id: 'dual_host_mount',
    title: 'AGY + DSH 双宿主挂载',
    shortTitle: '1. 双宿主挂载',
    description: '核验仓内源技能投影与 AGY / DSH 双宿主本机挂载就绪度',
  }),
  Object.freeze({
    id: 'active_profile_clean',
    title: '现役图谱清淤与画像',
    shortTitle: '2. 图谱与画像',
    description: '核验 artifact-graph.config.yaml 入图制品洁净度、版本锁与项目画像',
  }),
  Object.freeze({
    id: 'skill_four_questions',
    title: '技能四问与宿主中立',
    shortTitle: '3. 技能四问',
    description: '核验 SKILL.md 中文描述、宿主中立表述及四问结构完整性',
  }),
  Object.freeze({
    id: 'story_scenario_chain',
    title: '诉求、故事与 GWT 场景',
    shortTitle: '4. 诉求故事场景',
    description: '核验入图制品中的需求、用户故事与 GWT 验收场景链路',
  }),
  Object.freeze({
    id: 'chinese_expression',
    title: '现役制品中文表达',
    shortTitle: '5. 中文表达',
    description: '核验现役入图文档的定稿状态、中文表达洁净度与审签核销覆盖',
  }),
  Object.freeze({
    id: 'test_design_receipt',
    title: '测试方案与行为收据',
    shortTitle: '6. 测试与收据',
    description: '核验正式测试设计制品、确定性执行收据及混合 Web 工程端到端测试闭环',
  }),
  Object.freeze({
    id: 'independent_review',
    title: '独立审阅哈希对齐',
    shortTitle: '7. 独立审阅',
    description: '重算 artifacts/reviews/*.review.json 目标文件实时 SHA-256 并比对设计覆盖率',
  }),
]);

export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'test',
  'tests',
  'fixtures',
  '.evidence',
  '.artifacts',
  'dist',
  'coverage',
  '.runs',
  'versions',
]);

export const PASSING_REVIEW_TOKENS = new Set([
  'PASS',
  'PASS_WITH_RESIDUAL_MINOR',
  'APPROVE',
  'APPROVED',
  'PASSED',
  'SUCCEEDED',
]);

export async function isContainedFile(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return false;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function isContainedDir(repoReal, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return false;
  try {
    const abs = await resolveContained(repoReal, clean);
    const st = await lstat(abs);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

export async function readContainedText(repoReal, relPath) {
  if (!(await isContainedFile(repoReal, relPath))) return null;
  try {
    return await readFileContained(repoReal, relPath, { encoding: 'utf8' });
  } catch {
    return null;
  }
}

export async function readContainedJson(repoReal, relPath) {
  const raw = await readContainedText(repoReal, relPath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function sha256ContainedFile(repoReal, relPath) {
  if (!(await isContainedFile(repoReal, relPath))) return null;
  try {
    const abs = await resolveContained(repoReal, relPath);
    const buf = await readFile(abs);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

export async function statFileFollowSymlink(absPath) {
  try {
    const st = await stat(absPath);
    return st.isFile();
  } catch {
    return false;
  }
}

export async function statDirFollowSymlink(absPath) {
  try {
    const st = await stat(absPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

export async function listChildDirsContained(repoReal, relDir) {
  if (!(await isContainedDir(repoReal, relDir))) return [];
  try {
    const abs = await resolveContained(repoReal, relDir);
    const entries = await readdir(abs, { withFileTypes: true });
    return entries
      .filter(e => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
      .map(e => e.name)
      .sort();
  } catch {
    return [];
  }
}

export function parseFrontmatterSafe(rawText) {
  const stripped = stripYamlFrontmatter(rawText);
  if (!stripped.hasFrontmatter) {
    return { frontmatter: {}, body: stripped.body, hasFrontmatter: false };
  }
  let parsed = {};
  try {
    const yamlObj = parseYaml(stripped.frontmatterRaw);
    if (yamlObj && typeof yamlObj === 'object' && !Array.isArray(yamlObj)) {
      parsed = yamlObj;
    }
  } catch {
    for (const line of stripped.frontmatterRaw.split('\n')) {
      const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      if (['__proto__', 'constructor', 'prototype'].includes(m[1])) continue;
      parsed[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return { frontmatter: parsed, body: stripped.body, hasFrontmatter: true };
}

export function pathHasSkippedSegment(relPath) {
  return relPath.split('/').some(seg => SKIP_DIRS.has(seg));
}

export function isSafeSingleSegment(raw) {
  const s = String(raw ?? '').trim();
  return Boolean(s && s !== '.' && s !== '..' && /^[A-Za-z0-9._-]+$/.test(s));
}

export async function walkRepoRelFiles(repoReal, relDir = '', depth = 0, out = []) {
  if (depth > 10 || out.length > 5000) return out;
  const abs = relDir ? await resolveContained(repoReal, relDir).catch(() => null) : repoReal;
  if (!abs) return out;
  const entries = await readdir(abs, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    if (
      ent.name === 'node_modules'
      || ent.name === '.git'
      || ent.name === '.evidence'
      || ent.name === '.artifacts'
      || ent.name === '.runs'
      || ent.name === 'dist'
      || ent.name === 'coverage'
    ) continue;
    const nextRel = relDir ? `${relDir}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      await walkRepoRelFiles(repoReal, nextRel, depth + 1, out);
    } else if (ent.isFile()) {
      out.push(nextRel);
    }
  }
  return out;
}

export function makeCell({ columnId, status, dot, badgeTone, shortLabel, detail, metrics = {}, evidencePaths = [] }) {
  return {
    columnId,
    status,
    dot,
    badgeTone,
    shortLabel: sanitizePublicText(shortLabel),
    detail: sanitizePublicText(detail),
    metrics,
    evidencePaths: evidencePaths.slice(0, 12).map(p => sanitizePublicText(p)),
  };
}
