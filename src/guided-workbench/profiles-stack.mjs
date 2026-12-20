// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 只读技术栈信号探测、纯派生画像适用性标注与 artifact-graph 配置合成辅助（严禁使用 U+00B7）

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const SKIP_TECH_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.tox',
  'dist',
  'build',
  'coverage',
  '.skill-family-studio',
  '.runs',
  '.artifact-graph',
  '.release-skill',
]);

export const SUPPLEMENTAL_TYPE_DEFS = Object.freeze({
  requirement: {
    paths: ['artifacts/requirements/**/*.md'],
    aliases: ['requirements'],
    role: 'context',
    layer: 'requirement',
    target: true,
    displayName: '产品与业务需求',
    dimension: 'value',
  },
  user_story: {
    paths: ['artifacts/stories/**/*.md'],
    aliases: ['stories', 'user_stories'],
    role: 'context',
    layer: 'requirement',
    target: true,
    displayName: '用户故事',
    dimension: 'value',
  },
  decision: {
    paths: ['artifacts/decisions/**/*.md'],
    aliases: ['decisions', 'adr'],
    role: 'decision',
    layer: 'decision',
    displayName: '架构与方案决策',
    dimension: 'ontology',
  },
  spec: {
    paths: ['artifacts/specs/**/*.md'],
    aliases: ['specs'],
    role: 'context',
    layer: 'design',
    target: true,
    displayName: '增量实施规格',
    dimension: 'methodology',
  },
  feature: {
    paths: ['artifacts/prd/features/**/*.md'],
    aliases: ['features', 'prd-feature'],
    role: 'feature',
    layer: 'prd',
    displayName: '功能特性',
    dimension: 'value',
  },
  domain_model: {
    paths: ['artifacts/domain/**/*.md', 'artifacts/entities/**/*.md'],
    aliases: ['domain_models', 'entities'],
    role: 'context',
    layer: 'design',
    displayName: '领域模型',
    dimension: 'ontology',
  },
  scenario: {
    paths: ['artifacts/scenarios/**/*.md'],
    aliases: ['scenarios'],
    role: 'scenario',
    layer: 'scenario',
    displayName: '验收场景',
    dimension: 'epistemology',
  },
  design: {
    paths: ['artifacts/design/**/*.md'],
    aliases: ['design_docs', 'design-spec'],
    role: 'design',
    layer: 'design',
    displayName: '架构设计文档',
    dimension: 'ontology',
  },
  api_contract: {
    paths: ['artifacts/contracts/api/**/*.md'],
    aliases: ['api_contracts'],
    role: 'context',
    layer: 'design',
    displayName: '接口契约',
    dimension: 'ontology',
  },
  ui_contract: {
    paths: ['artifacts/contracts/ui/**/*.md'],
    aliases: ['ui_contracts'],
    role: 'context',
    layer: 'design',
    displayName: '界面交互契约',
    dimension: 'ontology',
  },
  cli_contract: {
    paths: ['artifacts/contracts/cli/**/*.md'],
    aliases: ['cli_contracts'],
    role: 'context',
    layer: 'design',
    displayName: 'CLI 契约',
    dimension: 'ontology',
  },
  data_contract: {
    paths: ['artifacts/contracts/data/**/*.md'],
    aliases: ['data_contracts'],
    role: 'context',
    layer: 'design',
    displayName: '数据契约',
    dimension: 'ontology',
  },
  e2e_test: {
    paths: ['artifacts/e2e/**/*.md', 'artifacts/tests/e2e/**/*.md'],
    aliases: ['e2e_tests', 'e2e-test'],
    role: 'scenario',
    layer: 'verification',
    displayName: 'Web 端 E2E 测试规格',
    dimension: 'epistemology',
  },
  skill_test_plan: {
    paths: ['artifacts/tests/plans/**/*.md'],
    aliases: ['skill_test_plans'],
    role: 'context',
    layer: 'verification',
    displayName: '技能测试方案',
    dimension: 'epistemology',
  },
  agent_skill: {
    paths: ['skills/**/SKILL.md'],
    aliases: ['agent_skills'],
    role: 'context',
    layer: 'implementation',
    displayName: '智能体技能',
    dimension: 'methodology',
  },
  test: {
    paths: ['test/**/*.test.mjs', 'test/**/*.test.js', 'test/**/*.test.ts'],
    aliases: ['tests', 'unit-test'],
    role: 'context',
    layer: 'verification',
    displayName: '自动化测试',
    dimension: 'epistemology',
  },
  implementation: {
    paths: ['src/**/*'],
    aliases: ['implementations'],
    role: 'context',
    layer: 'implementation',
    displayName: '工程实现代码',
    dimension: 'methodology',
  },
});

export const DEFAULT_RELATION_FIELDS = Object.freeze({
  requirement: ['related_stories', 'related_features', 'related_decisions', 'related_scenarios', 'related_design_docs', 'related_specs', 'carried_into'],
  user_story: ['parent_requirement', 'related_requirements', 'related_features', 'related_scenarios', 'related_design_docs'],
  decision: ['related_requirements', 'related_specs', 'related_features', 'related_scenarios', 'related_design_docs', 'related_api_contracts', 'related_ui_contracts'],
  spec: ['related_requirements', 'related_decisions', 'related_features', 'related_scenarios', 'related_design_docs', 'related_api_contracts', 'related_ui_contracts'],
  feature: ['scenarios', 'decisions', 'depends_on', 'design_docs', 'related_requirements'],
  scenario: ['关联功能', '关联决策', '关联实体', 'related_requirements', 'related_decisions', 'related_domain_models'],
  design: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_domain_models'],
  domain_model: ['related_requirements', 'related_decisions', 'related_design_docs'],
  api_contract: ['related_requirements', 'related_decisions', 'related_specs', 'related_design_docs'],
  ui_contract: ['related_requirements', 'related_decisions', 'related_specs', 'related_design_docs'],
  cli_contract: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs'],
  data_contract: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs', 'related_domain_models'],
  agent_skill: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs'],
  skill_test_plan: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs', 'related_e2e_tests'],
  e2e_test: ['test_batch', 'scope', 'ac_coverage', 'related_specs', 'related_scenarios', 'related_decisions', 'related_design_docs', 'related_domain_models', '覆盖场景', '覆盖功能'],
  test: ['@requirement', '@spec', '@scenario', '@feature', '@decision', '@domain_model', '@e2e_test'],
  implementation: ['@requirement', '@spec', '@scenario', '@feature', '@decision', '@design', '@domain_model'],
});

export const EXTENDED_ALLOWED_EDGES = Object.freeze([
  { from: 'requirement', to: 'user_story', kind: 'references' },
  { from: 'requirement', to: 'feature', kind: 'references' },
  { from: 'requirement', to: 'decision', kind: 'references' },
  { from: 'requirement', to: 'spec', kind: 'references' },
  { from: 'requirement', to: 'design', kind: 'references' },
  { from: 'requirement', to: 'scenario', kind: 'references' },
  { from: 'user_story', to: 'requirement', kind: 'references' },
  { from: 'user_story', to: 'feature', kind: 'references' },
  { from: 'user_story', to: 'scenario', kind: 'references' },
  { from: 'user_story', to: 'design', kind: 'references' },
  { from: 'decision', to: 'requirement', kind: 'references' },
  { from: 'decision', to: 'spec', kind: 'references' },
  { from: 'decision', to: 'design', kind: 'references' },
  { from: 'decision', to: 'scenario', kind: 'references' },
  { from: 'decision', to: 'feature', kind: 'references' },
  { from: 'decision', to: 'api_contract', kind: 'references' },
  { from: 'decision', to: 'ui_contract', kind: 'references' },
  { from: 'spec', to: 'requirement', kind: 'references' },
  { from: 'spec', to: 'decision', kind: 'references' },
  { from: 'spec', to: 'design', kind: 'references' },
  { from: 'spec', to: 'scenario', kind: 'references' },
  { from: 'spec', to: 'feature', kind: 'references' },
  { from: 'spec', to: 'api_contract', kind: 'references' },
  { from: 'spec', to: 'ui_contract', kind: 'references' },
  { from: 'design', to: 'requirement', kind: 'references' },
  { from: 'design', to: 'decision', kind: 'references' },
  { from: 'design', to: 'scenario', kind: 'references' },
  { from: 'design', to: 'feature', kind: 'references' },
  { from: 'design', to: 'domain_model', kind: 'references' },
  { from: 'scenario', to: 'feature', kind: 'references' },
  { from: 'scenario', to: 'decision', kind: 'references' },
  { from: 'scenario', to: 'requirement', kind: 'references' },
  { from: 'scenario', to: 'domain_model', kind: 'references' },
  { from: 'feature', to: 'scenario', kind: 'covers' },
  { from: 'feature', to: 'feature', kind: 'depends_on' },
  { from: 'feature', to: 'decision', kind: 'references' },
  { from: 'feature', to: 'design', kind: 'references' },
  { from: 'api_contract', to: 'requirement', kind: 'references' },
  { from: 'api_contract', to: 'decision', kind: 'references' },
  { from: 'api_contract', to: 'spec', kind: 'references' },
  { from: 'ui_contract', to: 'requirement', kind: 'references' },
  { from: 'ui_contract', to: 'decision', kind: 'references' },
  { from: 'ui_contract', to: 'spec', kind: 'references' },
  { from: 'cli_contract', to: 'requirement', kind: 'references' },
  { from: 'cli_contract', to: 'feature', kind: 'references' },
  { from: 'cli_contract', to: 'scenario', kind: 'references' },
  { from: 'cli_contract', to: 'decision', kind: 'references' },
  { from: 'cli_contract', to: 'spec', kind: 'references' },
  { from: 'cli_contract', to: 'design', kind: 'references' },
  { from: 'data_contract', to: 'requirement', kind: 'references' },
  { from: 'data_contract', to: 'feature', kind: 'references' },
  { from: 'data_contract', to: 'scenario', kind: 'references' },
  { from: 'data_contract', to: 'decision', kind: 'references' },
  { from: 'data_contract', to: 'spec', kind: 'references' },
  { from: 'data_contract', to: 'design', kind: 'references' },
  { from: 'data_contract', to: 'domain_model', kind: 'references' },
  { from: 'agent_skill', to: 'requirement', kind: 'references' },
  { from: 'agent_skill', to: 'feature', kind: 'references' },
  { from: 'agent_skill', to: 'scenario', kind: 'references' },
  { from: 'agent_skill', to: 'decision', kind: 'references' },
  { from: 'agent_skill', to: 'spec', kind: 'references' },
  { from: 'agent_skill', to: 'design', kind: 'references' },
  { from: 'skill_test_plan', to: 'requirement', kind: 'references' },
  { from: 'skill_test_plan', to: 'feature', kind: 'references' },
  { from: 'skill_test_plan', to: 'scenario', kind: 'references' },
  { from: 'skill_test_plan', to: 'decision', kind: 'references' },
  { from: 'skill_test_plan', to: 'spec', kind: 'references' },
  { from: 'skill_test_plan', to: 'design', kind: 'references' },
  { from: 'skill_test_plan', to: 'e2e_test', kind: 'references' },
  { from: 'implementation', to: 'requirement', kind: 'implements' },
  { from: 'implementation', to: 'spec', kind: 'implements' },
  { from: 'implementation', to: 'decision', kind: 'implements' },
  { from: 'implementation', to: 'design', kind: 'implements' },
  { from: 'implementation', to: 'scenario', kind: 'implements' },
  { from: 'implementation', to: 'feature', kind: 'implements' },
  { from: 'implementation', to: 'domain_model', kind: 'implements' },
  { from: 'test', to: 'requirement', kind: 'verifies' },
  { from: 'test', to: 'spec', kind: 'verifies' },
  { from: 'test', to: 'decision', kind: 'verifies' },
  { from: 'test', to: 'scenario', kind: 'verifies' },
  { from: 'test', to: 'feature', kind: 'verifies' },
  { from: 'test', to: 'domain_model', kind: 'verifies' },
  { from: 'test', to: 'e2e_test', kind: 'verifies' },
  { from: 'e2e_test', to: 'scenario', kind: 'verifies' },
  { from: 'e2e_test', to: 'spec', kind: 'verifies' },
  { from: 'e2e_test', to: 'feature', kind: 'verifies' },
  { from: 'e2e_test', to: 'decision', kind: 'references' },
  { from: 'e2e_test', to: 'design', kind: 'references' },
  { from: 'e2e_test', to: 'domain_model', kind: 'references' },
]);

export const FULL_DEFAULT_STATUSES = Object.freeze([
  'proposed',
  'captured',
  'open',
  'planned',
  'active',
  'accepted',
  'approved',
  'verified',
  'done',
  'deprecated',
]);

async function safeIsRegularFile(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

async function safeIsDir(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

async function readManifestHeadSafe(absPath, maxBytes = 16384) {
  try {
    if (!(await safeIsRegularFile(absPath))) return '';
    const buf = await readFile(absPath);
    return buf.subarray(0, maxBytes).toString('utf8');
  } catch {
    return '';
  }
}

/**
 * 有界只读探测目标仓库技术栈信号（仅读根清单与浅层目录结构，绝不全文 grep，零绝对路径返回）。
 */
export async function detectRepoTechSignals(repoReal) {
  const result = {
    hasJava: false,
    hasGlaf4: false,
    hasJavaOrGlaf4: false,
    hasPython: false,
    hasJsTs: false,
    hasWebUi: false,
    hasNodeTestScript: false,
    pythonTestCount: 0,
    languages: [],
    detectedPythonTestGlobs: [],
    detectedJsTestGlobs: [],
    detectedImplGlobs: [],
  };
  if (!repoReal) return result;

  const [pomText, gradleText, gradleKtsText, pkgText] = await Promise.all([
    readManifestHeadSafe(join(repoReal, 'pom.xml')),
    readManifestHeadSafe(join(repoReal, 'build.gradle')),
    readManifestHeadSafe(join(repoReal, 'build.gradle.kts')),
    readManifestHeadSafe(join(repoReal, 'package.json')),
  ]);

  if (pomText || gradleText || gradleKtsText) {
    result.hasJava = true;
    const combinedJava = `${pomText}\n${gradleText}\n${gradleKtsText}`.toLowerCase();
    if (combinedJava.includes('glaf4') || combinedJava.includes('glaf')) {
      result.hasGlaf4 = true;
    }
  }
  for (const pyManifest of ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'setup.py', 'setup.cfg']) {
    if (await safeIsRegularFile(join(repoReal, pyManifest))) {
      result.hasPython = true;
      break;
    }
  }
  if (pkgText) {
    result.hasJsTs = true;
    try {
      const pkg = JSON.parse(pkgText);
      if (pkg?.scripts && (typeof pkg.scripts.test === 'string' || typeof pkg.scripts['test:smoke'] === 'string')) {
        result.hasNodeTestScript = true;
      }
      const allDeps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
      if (allDeps.playwright || allDeps['@playwright/test'] || allDeps.react || allDeps.vue || allDeps.vite) {
        result.hasWebUi = true;
      }
    } catch {}
  }

  let totalVisited = 0;
  const MAX_TOTAL_VISITED = 3000;
  const MAX_PER_TOP_DIR = 450;
  const PRIORITY_TOP_DIRS = [
    'tests',
    'test',
    '__tests__',
    'ui',
    'web',
    'frontend',
    'app',
    'shared',
    'src',
    'tools',
    'integrations',
    'packages',
    'apps',
    'scenes',
  ];
  const pyTestRoots = new Set();
  const jsTestRoots = new Set();
  const pyImplDirs = new Set();
  const jsImplDirs = new Set();

  const recordDetectedFile = (rel, fileName) => {
    const lower = fileName.toLowerCase();
    const topDir = rel.includes('/') ? rel.split('/')[0] : '';
    if (lower.endsWith('.java')) {
      result.hasJava = true;
    } else if (lower.endsWith('.py')) {
      result.hasPython = true;
      const isPyTestName = /^test_[^/]+\.py$/i.test(fileName) || /_test\.py$/i.test(fileName);
      if (isPyTestName && /(^|\/)(?:tests|test|__tests__)\//i.test(rel)) {
        result.pythonTestCount += 1;
        if (rel.startsWith('tests/')) pyTestRoots.add('tests');
        else if (rel.startsWith('test/')) pyTestRoots.add('test');
        else if (rel.startsWith('scenes/')) pyTestRoots.add('scenes');
        else if (rel.startsWith('packages/')) pyTestRoots.add('packages');
        else if (rel.startsWith('apps/')) pyTestRoots.add('apps');
      } else if (!/(^|\/)(?:tests|test|__tests__)\//i.test(rel) && topDir) {
        if (['app', 'shared', 'scenes', 'src', 'tools', 'integrations', 'packages', 'workflows'].includes(topDir)) {
          pyImplDirs.add(topDir);
        }
      }
    } else if (/\.(?:mjs|cjs|js|ts|tsx|jsx)$/i.test(lower)) {
      result.hasJsTs = true;
      if (/\.(?:test|spec)\.(?:mjs|cjs|js|ts)$/i.test(lower)) {
        if (topDir === 'test' || topDir === 'tests' || topDir === 'packages') jsTestRoots.add(topDir);
      } else if (topDir) {
        if (['src', 'ui', 'web', 'packages', 'app', 'shared', 'tools'].includes(topDir)) {
          jsImplDirs.add(topDir);
        }
      }
    } else if (lower.endsWith('.html')) {
      result.hasWebUi = true;
    }
  };

  async function scanTopDirBfs(absTopDir, topRelName) {
    let dirVisited = 0;
    const priorityQueue = [];
    const regularQueue = [{ absDir: absTopDir, relPrefix: topRelName, depth: 1 }];
    while ((priorityQueue.length > 0 || regularQueue.length > 0)
      && dirVisited < MAX_PER_TOP_DIR
      && totalVisited < MAX_TOTAL_VISITED) {
      const item = priorityQueue.length > 0 ? priorityQueue.shift() : regularQueue.shift();
      if (!item || item.depth > 3) continue;
      let ents = [];
      try {
        ents = await readdir(item.absDir, { withFileTypes: true });
      } catch {
        continue;
      }
      ents.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of ents) {
        if (dirVisited >= MAX_PER_TOP_DIR || totalVisited >= MAX_TOTAL_VISITED) break;
        if (ent.name.startsWith('.') || SKIP_TECH_SCAN_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
        dirVisited += 1;
        totalVisited += 1;
        const rel = `${item.relPrefix}/${ent.name}`;
        const full = join(item.absDir, ent.name);
        if (ent.isDirectory()) {
          if (item.depth < 3) {
            const nextNode = { absDir: full, relPrefix: rel, depth: item.depth + 1 };
            const lowDir = ent.name.toLowerCase();
            if (lowDir === 'tests' || lowDir === 'test' || lowDir === '__tests__') {
              priorityQueue.push(nextNode);
            } else {
              regularQueue.push(nextNode);
            }
          }
        } else if (ent.isFile()) {
          recordDetectedFile(rel, ent.name);
        }
      }
    }
  }

  let rootEntries = [];
  try {
    rootEntries = await readdir(repoReal, { withFileTypes: true });
  } catch {
    rootEntries = [];
  }
  const topDirs = [];
  for (const ent of rootEntries) {
    if (ent.name.startsWith('.') || SKIP_TECH_SCAN_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
    totalVisited += 1;
    if (ent.isDirectory()) {
      topDirs.push(ent.name);
    } else if (ent.isFile()) {
      recordDetectedFile(ent.name, ent.name);
    }
  }
  const priorityOrder = new Map(PRIORITY_TOP_DIRS.map((name, idx) => [name, idx]));
  topDirs.sort((a, b) => {
    const pa = priorityOrder.has(a) ? priorityOrder.get(a) : PRIORITY_TOP_DIRS.length;
    const pb = priorityOrder.has(b) ? priorityOrder.get(b) : PRIORITY_TOP_DIRS.length;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });
  for (const topDirName of topDirs) {
    if (totalVisited >= MAX_TOTAL_VISITED) break;
    await scanTopDirBfs(join(repoReal, topDirName), topDirName);
  }
  if (await safeIsDir(join(repoReal, 'ui'))) result.hasWebUi = true;

  result.hasJavaOrGlaf4 = Boolean(result.hasJava || result.hasGlaf4);
  if (result.hasPython) result.languages.push('python');
  if (result.hasJsTs) result.languages.push('javascript');
  if (result.hasJava) result.languages.push('java');

  if (pyTestRoots.has('tests')) {
    result.detectedPythonTestGlobs.push('tests/**/test_*.py', 'tests/**/*_test.py');
  }
  if (pyTestRoots.has('test')) {
    result.detectedPythonTestGlobs.push('test/**/test_*.py', 'test/**/*_test.py');
  }
  if (pyTestRoots.has('scenes')) {
    result.detectedPythonTestGlobs.push('scenes/**/tests/**/test_*.py', 'scenes/**/tests/**/*_test.py');
  }
  if (pyTestRoots.has('packages')) {
    result.detectedPythonTestGlobs.push('packages/**/tests/**/test_*.py', 'packages/**/tests/**/*_test.py');
  }
  if (pyTestRoots.has('apps')) {
    result.detectedPythonTestGlobs.push('apps/**/tests/**/test_*.py', 'apps/**/tests/**/*_test.py');
  }
  if (result.hasPython && result.detectedPythonTestGlobs.length === 0) {
    result.detectedPythonTestGlobs.push('tests/**/test_*.py', 'tests/**/*_test.py');
  }

  if (jsTestRoots.has('test')) result.detectedJsTestGlobs.push('test/**/*.test.mjs', 'test/**/*.test.js', 'test/**/*.test.ts');
  if (jsTestRoots.has('tests')) result.detectedJsTestGlobs.push('tests/**/*.test.mjs', 'tests/**/*.test.js', 'tests/**/*.test.ts');
  if (jsTestRoots.has('packages')) result.detectedJsTestGlobs.push('packages/**/test/**/*.test.mjs', 'packages/**/test/**/*.test.ts');

  for (const d of [...pyImplDirs].sort()) {
    result.detectedImplGlobs.push(`${d}/**/*.py`);
  }
  for (const d of [...jsImplDirs].sort()) {
    result.detectedImplGlobs.push(`${d}/**/*.js`, `${d}/**/*.mjs`, `${d}/**/*.ts`);
  }
  if (result.hasWebUi && (await safeIsDir(join(repoReal, 'ui')))) {
    if (!result.detectedImplGlobs.includes('ui/**/*.html')) result.detectedImplGlobs.push('ui/**/*.html');
  }

  return result;
}

/**
 * 纯派生技术栈适用性标注（P0-1 / P0-2）：
 * 绝不删除任何 skillBindings 或 exitGates 条目，只对不适用于当前技术栈的 Java/GLAF4 条目附加 stackApplicable: false 与说明。
 */
export function annotateProfileCompositionForStack(composed, signals = null) {
  if (!composed || typeof composed !== 'object') return composed;
  const hasSignals = Boolean(signals && typeof signals === 'object');
  const hasJavaOrGlaf4 = hasSignals ? Boolean(signals.hasJavaOrGlaf4) : true;
  const isGlaf4Item = item => {
    const fam = String(item?.skillFamily || '').trim().toLowerCase();
    const entry = String(item?.entry || '').trim().toLowerCase();
    const check = String(item?.check || '').trim().toLowerCase();
    return fam === 'glaf4-dev' || entry.startsWith('glaf4-dev') || check.startsWith('glaf4-dev');
  };

  const annotateBinding = item => {
    if (!item || typeof item !== 'object') return item;
    if (hasSignals && !hasJavaOrGlaf4 && isGlaf4Item(item)) {
      return {
        ...item,
        stackApplicable: false,
        applicableNote: '本仓未检测到 Java/Maven/GLAF4 证据，Java 专用技能绑定不作为本仓必填项（上游内置包条件待补齐）',
      };
    }
    return { ...item, stackApplicable: true };
  };

  const skillBindings = {};
  for (const [k, list] of Object.entries(composed.skillBindings || {})) {
    skillBindings[k] = Array.isArray(list) ? list.map(annotateBinding) : list;
  }

  const surfaceTestRouting = {};
  for (const [k, list] of Object.entries(composed.surfaceTestRouting || {})) {
    surfaceTestRouting[k] = Array.isArray(list) ? list.map(annotateBinding) : list;
  }

  const exitGates = Array.isArray(composed.exitGates)
    ? composed.exitGates.map(gate => {
        if (!gate || typeof gate !== 'object') return gate;
        if (hasSignals && !hasJavaOrGlaf4 && isGlaf4Item(gate)) {
          return {
            ...gate,
            stackApplicable: false,
            applicableNote: '测试门禁本身对本仓持续生效，但默认 Java 执行器 glaf4-dev 不适用（由本仓技术栈测试收据承接）',
          };
        }
        return { ...gate, stackApplicable: true };
      })
    : [];

  return {
    ...composed,
    skillBindings,
    surfaceTestRouting,
    exitGates,
    stackSignals: hasSignals
      ? {
          languages: [...(signals.languages || [])],
          hasJavaOrGlaf4: Boolean(signals.hasJavaOrGlaf4),
          hasPython: Boolean(signals.hasPython),
          hasJsTs: Boolean(signals.hasJsTs),
          hasWebUi: Boolean(signals.hasWebUi),
        }
      : null,
  };
}

/**
 * 推导向导展示的可勾选制品类型矩阵（供初始化与自定义裁剪使用）。
 */
export function buildToggleableTypeOptions({ specs = [], composed = null, signals = null } = {}) {
  const hasSe = specs.some(s => String(s).startsWith('software-engineering:'));
  const hasSkill = specs.some(s => String(s).startsWith('skill-family:'));
  const packNodeMap = new Map((composed?.artifactNodes || []).map(n => [n.type, n]));
  const baseOrder = [
    'requirement',
    'decision',
    'spec',
    'feature',
    'user_story',
    'domain_model',
    'design',
    'scenario',
    'api_contract',
    'ui_contract',
    'cli_contract',
    'data_contract',
    'e2e_test',
    'agent_skill',
    'skill_test_plan',
    'test',
    'implementation',
  ];
  const extras = [...packNodeMap.keys()].filter(k => !baseOrder.includes(k));
  const seen = new Set();
  const options = [];
  for (const typeKey of [...baseOrder, ...extras]) {
    if (seen.has(typeKey)) continue;
    seen.add(typeKey);
    const packNode = packNodeMap.get(typeKey) || null;
    const def = SUPPLEMENTAL_TYPE_DEFS[typeKey] || null;
    if (!packNode && !def) continue;
    // 只展示当前组合相关或软件工程生命周期核心类型（decision/spec/requirement）
    const isCoreLifecycle = typeKey === 'requirement' || typeKey === 'decision' || typeKey === 'spec';
    if (!packNode && !(hasSe && isCoreLifecycle)) continue;
    if (typeKey === 'agent_skill' && !hasSkill && !packNode) continue;
    const defaultEnabled = Boolean(packNode) || (hasSe && !hasSkill && (typeKey === 'decision' || typeKey === 'spec'));
    options.push({
      type: typeKey,
      displayName: packNode?.displayName || def?.displayName || typeKey,
      dimension: packNode?.dimension || def?.dimension || 'methodology',
      packRequired: Boolean(packNode?.required),
      defaultEnabled,
      defaultPaths: resolvePathsForType(typeKey, packNode, signals),
    });
  }
  return options;
}

export function resolvePathsForType(typeKey, packNode = null, signals = null) {
  if (typeKey === 'e2e_test') {
    return ['artifacts/e2e/**/*.md', 'artifacts/tests/e2e/**/*.md'];
  }
  if (typeKey === 'test' && signals) {
    const merged = [
      ...(signals.detectedPythonTestGlobs || []),
      ...(signals.detectedJsTestGlobs || []),
    ];
    if (merged.length > 0) return [...new Set(merged)];
  }
  if (typeKey === 'implementation' && signals && (signals.detectedImplGlobs || []).length > 0) {
    return [...new Set(signals.detectedImplGlobs)];
  }
  const def = SUPPLEMENTAL_TYPE_DEFS[typeKey];
  if (Array.isArray(packNode?.defaultPaths) && packNode.defaultPaths.length > 0) {
    return [...packNode.defaultPaths];
  }
  if (def?.paths) return [...def.paths];
  return [`artifacts/${typeKey}/**/*.md`];
}

export function mergeAllowedEdgesForTypes(composedEdges = [], enabledTypeSet = new Set()) {
  const dedup = new Map();
  const addEdge = e => {
    if (!e || typeof e.from !== 'string' || typeof e.to !== 'string' || typeof e.kind !== 'string') return;
    const key = `${e.from}|${e.kind}|${e.to}`;
    if (!dedup.has(key)) dedup.set(key, { from: e.from, to: e.to, kind: e.kind });
  };
  for (const e of composedEdges || []) addEdge(e);
  for (const e of EXTENDED_ALLOWED_EDGES) {
    if (enabledTypeSet.size === 0 || (enabledTypeSet.has(e.from) && enabledTypeSet.has(e.to))) {
      addEdge(e);
    }
  }
  return [...dedup.values()];
}

export function buildRelationFieldsForTypes(typeKeys = []) {
  const out = {};
  for (const tk of typeKeys) {
    if (DEFAULT_RELATION_FIELDS[tk]) {
      out[tk] = [...DEFAULT_RELATION_FIELDS[tk]];
    }
  }
  return out;
}
