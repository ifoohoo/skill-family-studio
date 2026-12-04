// @feature STU005

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { globToRegExp, inspectDownstreamExecutionReceipt } from './alignment-inspector.mjs';
import { sanitizePublicText, stripYamlFrontmatter } from './markdown-render.mjs';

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

const SKIP_DIRS = new Set([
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

const PASSING_REVIEW_TOKENS = new Set([
  'PASS',
  'PASS_WITH_RESIDUAL_MINOR',
  'APPROVE',
  'APPROVED',
  'PASSED',
  'SUCCEEDED',
]);

async function isContainedFile(repoReal, relPath) {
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

async function isContainedDir(repoReal, relPath) {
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

async function readContainedText(repoReal, relPath) {
  if (!(await isContainedFile(repoReal, relPath))) return null;
  try {
    return await readFileContained(repoReal, relPath, { encoding: 'utf8' });
  } catch {
    return null;
  }
}

async function readContainedJson(repoReal, relPath) {
  const raw = await readContainedText(repoReal, relPath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function sha256ContainedFile(repoReal, relPath) {
  if (!(await isContainedFile(repoReal, relPath))) return null;
  try {
    const abs = await resolveContained(repoReal, relPath);
    const buf = await readFile(abs);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

async function statFileFollowSymlink(absPath) {
  try {
    const st = await stat(absPath);
    return st.isFile();
  } catch {
    return false;
  }
}

async function statDirFollowSymlink(absPath) {
  try {
    const st = await stat(absPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function listChildDirsContained(repoReal, relDir) {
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

function parseFrontmatterSafe(rawText) {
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

function pathHasSkippedSegment(relPath) {
  return relPath.split('/').some(seg => SKIP_DIRS.has(seg));
}

function isSafeSingleSegment(raw) {
  const s = String(raw ?? '').trim();
  return Boolean(s && s !== '.' && s !== '..' && /^[A-Za-z0-9._-]+$/.test(s));
}

async function collectSkillsFromSkillsDir(repoReal, skillsDirRel, out, seenNames) {
  if (pathHasSkippedSegment(skillsDirRel)) return;
  if (!(await isContainedDir(repoReal, skillsDirRel))) return;
  const abs = await resolveContained(repoReal, skillsDirRel);
  const entries = await readdir(abs, { withFileTypes: true }).catch(() => []);
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isDirectory() || ent.isSymbolicLink() || SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
    if (!isSafeSingleSegment(ent.name)) continue;
    const skillRel = `${skillsDirRel}/${ent.name}/SKILL.md`;
    const raw = await readContainedText(repoReal, skillRel);
    if (!raw) continue;
    const { frontmatter, body } = parseFrontmatterSafe(raw);
    const fmName = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
    const skillName = isSafeSingleSegment(fmName) ? fmName : ent.name;
    if (seenNames.has(skillName)) continue;
    seenNames.add(skillName);
    out.push({ skillName, relPath: skillRel, raw, frontmatter, body });
  }
}

async function discoverRepoSkillsAndPlugins(repoReal, publicName) {
  const safePublicName = isSafeSingleSegment(publicName) ? publicName.trim() : '';
  if (!repoReal) {
    return {
      skills: [],
      sourceNativeReady: false,
      candidatePluginNames: safePublicName ? [safePublicName] : [],
      nativePluginDirs: [],
      evidencePaths: [],
    };
  }

  const pkgSubdirs = await listChildDirsContained(repoReal, 'packages');
  const pluginSubdirs = await listChildDirsContained(repoReal, 'plugins');

  const pluginRoots = ['.'];
  if (await isContainedDir(repoReal, 'public-source')) pluginRoots.push('public-source');
  if (await isContainedDir(repoReal, 'generated/platforms/antigravity')) {
    pluginRoots.push('generated/platforms/antigravity');
  }
  for (const sub of pkgSubdirs) {
    pluginRoots.push(`packages/${sub}`);
    if (await isContainedDir(repoReal, `packages/${sub}/generated/platforms/antigravity`)) {
      pluginRoots.push(`packages/${sub}/generated/platforms/antigravity`);
    }
  }
  for (const sub of pluginSubdirs) pluginRoots.push(`plugins/${sub}`);

  const nativePluginDirs = [];
  const candidateSet = new Set(safePublicName ? [safePublicName] : []);

  for (const rootRel of pluginRoots) {
    const pjRel = rootRel === '.' ? 'plugin.json' : `${rootRel}/plugin.json`;
    const skillsRel = rootRel === '.' ? 'skills' : `${rootRel}/skills`;
    const singleSkillRel = rootRel === '.' ? 'skill/SKILL.md' : `${rootRel}/skill/SKILL.md`;
    const pj = await readContainedJson(repoReal, pjRel);
    if (pj) {
      if (typeof pj.name === 'string' && isSafeSingleSegment(pj.name)) candidateSet.add(pj.name.trim());
      if (rootRel !== '.' && !rootRel.includes('/generated/platforms/') && !rootRel.startsWith('generated/platforms/') && isSafeSingleSegment(basename(rootRel))) {
        candidateSet.add(basename(rootRel));
      }
      const subNames = await listChildDirsContained(repoReal, skillsRel);
      let hasSkillMd = await isContainedFile(repoReal, `${skillsRel}/SKILL.md`)
        || await isContainedFile(repoReal, singleSkillRel);
      if (!hasSkillMd) {
        for (const sName of subNames) {
          if (await isContainedFile(repoReal, `${skillsRel}/${sName}/SKILL.md`)) {
            hasSkillMd = true;
            break;
          }
        }
      }
      if (!hasSkillMd && rootRel.endsWith('/generated/platforms/antigravity')) {
        const pkgBase = rootRel.slice(0, -'/generated/platforms/antigravity'.length);
        const fallbackSkillsRel = `${pkgBase}/skills`;
        for (const sName of await listChildDirsContained(repoReal, fallbackSkillsRel)) {
          if (await isContainedFile(repoReal, `${fallbackSkillsRel}/${sName}/SKILL.md`)) {
            hasSkillMd = true;
            break;
          }
        }
      } else if (!hasSkillMd && rootRel === 'generated/platforms/antigravity') {
        for (const sName of await listChildDirsContained(repoReal, 'skills')) {
          if (await isContainedFile(repoReal, `skills/${sName}/SKILL.md`)) {
            hasSkillMd = true;
            break;
          }
        }
      }
      if (hasSkillMd) {
        nativePluginDirs.push(rootRel === '.' ? '.' : rootRel);
      }
    }
  }

  const skills = [];
  const seenNames = new Set();

  for (const sub of pkgSubdirs) {
    await collectSkillsFromSkillsDir(repoReal, `packages/${sub}/skills`, skills, seenNames);
  }
  for (const sub of pluginSubdirs) {
    await collectSkillsFromSkillsDir(repoReal, `plugins/${sub}/skills`, skills, seenNames);
  }
  await collectSkillsFromSkillsDir(repoReal, 'skills', skills, seenNames);
  await collectSkillsFromSkillsDir(repoReal, 'public-source/.agents/skills', skills, seenNames);
  await collectSkillsFromSkillsDir(repoReal, 'generated/platforms/antigravity/skills', skills, seenNames);
  await collectSkillsFromSkillsDir(repoReal, 'generated/platforms/codex/skills', skills, seenNames);

  const singleSkillCandidates = ['generated/platforms/antigravity/skill/SKILL.md', 'generated/platforms/codex/skill/SKILL.md'];
  for (const sub of pkgSubdirs) {
    await collectSkillsFromSkillsDir(repoReal, `packages/${sub}/generated/platforms/antigravity/skills`, skills, seenNames);
    await collectSkillsFromSkillsDir(repoReal, `packages/${sub}/generated/platforms/codex/skills`, skills, seenNames);
    singleSkillCandidates.push(
      `packages/${sub}/generated/platforms/antigravity/skill/SKILL.md`,
      `packages/${sub}/generated/platforms/codex/skill/SKILL.md`,
    );
  }
  for (const singleRel of singleSkillCandidates) {
    if (pathHasSkippedSegment(singleRel)) continue;
    const raw = await readContainedText(repoReal, singleRel);
    if (!raw) continue;
    const { frontmatter, body } = parseFrontmatterSafe(raw);
    const fmName = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
    const pkgSubMatch = /^packages\/([^/]+)\//.exec(singleRel);
    const fallbackName = safePublicName || (pkgSubMatch && isSafeSingleSegment(pkgSubMatch[1]) ? pkgSubMatch[1] : '');
    const skillName = isSafeSingleSegment(fmName) ? fmName : fallbackName;
    if (skillName && !seenNames.has(skillName)) {
      seenNames.add(skillName);
      skills.push({ skillName, relPath: singleRel, raw, frontmatter, body });
    }
  }

  return {
    skills,
    sourceNativeReady: nativePluginDirs.length > 0,
    candidatePluginNames: [...candidateSet].filter(isSafeSingleSegment),
    nativePluginDirs,
    evidencePaths: skills.map(s => s.relPath),
  };
}

async function detectArchetype(repoReal, publicName, hasSkills) {
  if (!repoReal) {
    return { archetype: 'cli-library', archetypeLabel: '基础库 / CLI 引擎' };
  }
  const hasHybridWeb = (
    (publicName && await isContainedFile(repoReal, `packages/${publicName}/src/ui/index.html`))
    || await isContainedFile(repoReal, 'src/ui/index.html')
  );
  if (hasHybridWeb) {
    return { archetype: 'hybrid-skill-web', archetypeLabel: '混合工程（技能族 + Web）' };
  }
  const hasPortfolioGov = (
    await isContainedFile(repoReal, 'artifacts/portfolio-allocations.json')
    || await isContainedFile(repoReal, 'lifecycle-providers.mjs')
    || await isContainedDir(repoReal, 'public-snapshot')
  );
  if (hasPortfolioGov) {
    return { archetype: 'portfolio-governance', archetypeLabel: '统筹与市场治理' };
  }
  if (hasSkills) {
    return { archetype: 'skill-family', archetypeLabel: '技能族工程' };
  }
  return { archetype: 'cli-library', archetypeLabel: '基础库 / CLI 引擎' };
}

async function walkRepoRelFiles(repoReal, relDir = '', depth = 0, out = []) {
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

function extractStaticPrefix(globPattern) {
  const clean = String(globPattern ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean) return '';
  const globIdx = clean.search(/[*?{]/);
  if (globIdx === -1) return clean;
  const head = clean.slice(0, globIdx);
  const slashIdx = head.lastIndexOf('/');
  return slashIdx >= 0 ? head.slice(0, slashIdx) : '';
}

export async function collectGraphTrackedMarkdown(repoReal) {
  if (!repoReal) {
    return { configValid: false, files: [], jsonFiles: [], hasProjectProfile: false, hasVersionLock: false };
  }
  const [agRaw, hasProjectProfile, rootLock] = await Promise.all([
    readContainedText(repoReal, 'artifact-graph.config.yaml'),
    isContainedFile(repoReal, 'artifact-profiles/project.yaml'),
    isContainedFile(repoReal, VERSION_LOCK_PATH),
  ]);

  let hasVersionLock = rootLock;
  if (!hasVersionLock) {
    const subs = await listChildDirsContained(repoReal, 'packages');
    for (const sub of subs) {
      if (await isContainedFile(repoReal, `packages/${sub}/${VERSION_LOCK_PATH}`)) {
        hasVersionLock = true;
        break;
      }
    }
  }

  if (!agRaw) {
    return { configValid: false, files: [], jsonFiles: [], hasProjectProfile, hasVersionLock };
  }

  let parsed = null;
  try {
    parsed = parseYaml(agRaw);
  } catch {
    return { configValid: false, files: [], jsonFiles: [], hasProjectProfile, hasVersionLock };
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.types || typeof parsed.types !== 'object') {
    return { configValid: false, files: [], jsonFiles: [], hasProjectProfile, hasVersionLock };
  }

  const typeMatchers = [];
  const jsonTypeMatchers = [];
  const exactCandidates = new Set();
  const exactJsonCandidates = new Set();
  const dirPrefixes = new Set();

  for (const [typeKey, typeDef] of Object.entries(parsed.types)) {
    const paths = Array.isArray(typeDef?.paths) ? typeDef.paths : [];
    const mdPaths = paths.filter(p => typeof p === 'string' && p.trim() && (p.trim().endsWith('.md') || (p.includes('*') && !p.trim().endsWith('.json'))));
    const jsonPaths = paths.filter(p => typeof p === 'string' && p.trim() && p.trim().endsWith('.json'));
    const regexes = mdPaths.map(p => globToRegExp(p));
    if (regexes.length > 0) {
      typeMatchers.push({ typeKey, regexes });
      for (const pat of mdPaths) {
        const clean = pat.trim().replace(/\\/g, '/').replace(/^\.\//, '');
        if (!/[*?{]/.test(clean)) {
          if (clean.endsWith('.md')) exactCandidates.add(clean);
        } else {
          dirPrefixes.add(extractStaticPrefix(clean));
        }
      }
    }
    const jsonRegexes = jsonPaths.map(p => globToRegExp(p));
    if (jsonRegexes.length > 0) {
      jsonTypeMatchers.push({ typeKey, regexes: jsonRegexes });
      for (const pat of jsonPaths) {
        const clean = pat.trim().replace(/\\/g, '/').replace(/^\.\//, '');
        if (!/[*?{]/.test(clean)) {
          exactJsonCandidates.add(clean);
        } else {
          dirPrefixes.add(extractStaticPrefix(clean));
        }
      }
    }
  }

  const candidateFiles = new Set(exactCandidates);
  const candidateJsonFiles = new Set(exactJsonCandidates);
  const sortedPrefixes = [...dirPrefixes].sort((a, b) => a.length - b.length);
  const minimalPrefixes = [];
  for (const p of sortedPrefixes) {
    if (p === '') {
      minimalPrefixes.length = 0;
      minimalPrefixes.push('');
      break;
    }
    if (!minimalPrefixes.some(existing => p === existing || p.startsWith(`${existing}/`))) {
      minimalPrefixes.push(p);
    }
  }

  for (const prefix of minimalPrefixes) {
    if (prefix && !(await isContainedDir(repoReal, prefix))) continue;
    const walked = await walkRepoRelFiles(repoReal, prefix);
    for (const f of walked) {
      if (f.endsWith('.md')) candidateFiles.add(f);
      else if (f.endsWith('.json')) candidateJsonFiles.add(f);
    }
  }

  const files = [];
  const seenPaths = new Set();

  for (const relPath of [...candidateFiles].sort()) {
    if (!relPath.endsWith('.md')) continue;
    let matchedType = null;
    for (const tm of typeMatchers) {
      if (tm.regexes.some(re => re.test(relPath))) {
        matchedType = tm.typeKey;
        break;
      }
    }
    if (!matchedType || seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);
    const content = await readContainedText(repoReal, relPath);
    if (content === null) continue;
    const { frontmatter, body } = parseFrontmatterSafe(content);
    files.push({ relPath, typeKey: matchedType, content, frontmatter, body });
  }

  const jsonFiles = [];
  const seenJsonPaths = new Set();
  for (const relPath of [...candidateJsonFiles].sort()) {
    if (!relPath.endsWith('.json')) continue;
    let matchedType = null;
    for (const tm of jsonTypeMatchers) {
      if (tm.regexes.some(re => re.test(relPath))) {
        matchedType = tm.typeKey;
        break;
      }
    }
    if (!matchedType || seenJsonPaths.has(relPath)) continue;
    seenJsonPaths.add(relPath);
    if (await isContainedFile(repoReal, relPath)) {
      jsonFiles.push({ relPath, typeKey: matchedType });
    }
  }

  return { configValid: true, files, jsonFiles, hasProjectProfile, hasVersionLock };
}

function makeCell({ columnId, status, dot, badgeTone, shortLabel, detail, metrics = {}, evidencePaths = [] }) {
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

async function evaluateDualHostMount(repoReal, publicName, skillDiscovery, homeDir, archetype) {
  const { skills, sourceNativeReady, candidatePluginNames, nativePluginDirs } = skillDiscovery;
  if (skills.length === 0) {
    return makeCell({
      columnId: 'dual_host_mount',
      status: 'not_applicable',
      dot: '⚪',
      badgeTone: 'zinc',
      shortLabel: '⚪ 非插件仓免装',
      detail: '未检测到源技能目录（SKILL.md），该仓库属于纯工具库或治理统筹仓，免除双宿主插件安装。',
      metrics: { totalSkills: 0, sourceNativeReady: false, agyMounted: false, dshMounted: false },
      evidencePaths: [],
    });
  }
  if (archetype === 'portfolio-governance' && !sourceNativeReady) {
    return makeCell({
      columnId: 'dual_host_mount',
      status: 'not_applicable',
      dot: '⚪',
      badgeTone: 'zinc',
      shortLabel: '⚪ 市场治理仓免装',
      detail: '该仓库为市场聚合治理仓（仅含仓内维护技能，无对外分发 plugin.json），免除全局双宿主插件安装。',
      metrics: { totalSkills: skills.length, sourceNativeReady: false, agyMounted: false, dshMounted: false },
      evidencePaths: skills.slice(0, 4).map(s => s.relPath),
    });
  }

  let agyMounted = false;
  let agyMatchedPlugin = null;
  for (const pName of candidatePluginNames) {
    if (!isSafeSingleSegment(pName)) continue;
    const pluginRoot = join(homeDir, '.gemini/config/plugins', pName);
    const hasPj = await statFileFollowSymlink(join(pluginRoot, 'plugin.json'));
    if (!hasPj) continue;
    const skillsDir = join(pluginRoot, 'skills');
    if (await statDirFollowSymlink(skillsDir)) {
      const subEntries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
      let hasSkillMd = await statFileFollowSymlink(join(skillsDir, 'SKILL.md'));
      if (!hasSkillMd) {
        for (const ent of subEntries) {
          if (!isSafeSingleSegment(ent.name)) continue;
          if (await statFileFollowSymlink(join(skillsDir, ent.name, 'SKILL.md'))) {
            hasSkillMd = true;
            break;
          }
        }
      }
      if (hasSkillMd) {
        agyMounted = true;
        agyMatchedPlugin = pName;
        break;
      }
    }
  }

  const safePubPrefix = isSafeSingleSegment(publicName) ? publicName.trim() : '';
  let dshMountedCount = 0;
  let firstMatchedDshName = null;
  for (const s of skills) {
    if (!isSafeSingleSegment(s.skillName)) continue;
    const dshCandidates = [s.skillName];
    if (safePubPrefix && !s.skillName.startsWith(`${safePubPrefix}-`)) {
      const namespaced = `${safePubPrefix}-${s.skillName}`;
      if (isSafeSingleSegment(namespaced)) dshCandidates.push(namespaced);
    }
    let matchedName = null;
    for (const dshName of dshCandidates) {
      if (await statFileFollowSymlink(join(homeDir, '.dsh/skills', dshName, 'SKILL.md'))) {
        matchedName = dshName;
        break;
      }
    }
    if (matchedName) {
      dshMountedCount += 1;
      if (!firstMatchedDshName) firstMatchedDshName = matchedName;
    }
  }
  const dshMounted = dshMountedCount === skills.length;

  let status = 'pending';
  let dot = '🔴';
  let badgeTone = 'rose';
  let shortLabel = '🔴 双端挂载缺口';
  if (sourceNativeReady && agyMounted && dshMounted) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = '🟢 源包与双端就绪';
  } else if (!sourceNativeReady && agyMounted && dshMounted) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = '🟡 本机已桥接 — 待补源投影';
  }

  const evidencePaths = [
    ...nativePluginDirs.map(d => (d === '.' ? 'plugin.json' : `${d}/plugin.json`)),
    ...skills.slice(0, 6).map(s => s.relPath),
  ];
  if (agyMatchedPlugin) evidencePaths.push(`~/.gemini/config/plugins/${agyMatchedPlugin}/plugin.json`);
  if (firstMatchedDshName) evidencePaths.push(`~/.dsh/skills/${firstMatchedDshName}/SKILL.md`);

  return makeCell({
    columnId: 'dual_host_mount',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `源技能 ${skills.length} 项 | 源包原生双齐=${sourceNativeReady ? '是' : '否'} | AGY插件挂载=${agyMounted ? `是(${agyMatchedPlugin})` : '否'} | DSH技能挂载=${dshMountedCount}/${skills.length}。`,
    metrics: {
      totalSkills: skills.length,
      sourceNativeReady,
      agyMounted,
      agyMatchedPlugin,
      dshMounted,
      dshMountedCount,
    },
    evidencePaths,
  });
}

function evaluateActiveProfileClean(repoReal, graphInfo, lockPresentFromLive) {
  if (!repoReal) {
    return makeCell({
      columnId: 'active_profile_clean',
      status: 'pending',
      dot: '🔵',
      badgeTone: 'indigo',
      shortLabel: '🔵 待清淤或建锁',
      detail: '仓库未在本地检出，无法读取 artifact-graph.config.yaml 与版本锁。',
      metrics: { configValid: false, graphMdCount: 0, legacyShellCount: 0, lockPresent: false, hasProjectProfile: false },
    });
  }

  const lockPresent = Boolean(lockPresentFromLive || graphInfo.hasVersionLock);
  const legacyShellHits = graphInfo.files
    .filter(f => f.content.includes('desktop-app-DS'))
    .map(f => f.relPath);
  const n = graphInfo.files.length;
  const jsonCount = Array.isArray(graphInfo.jsonFiles) ? graphInfo.jsonFiles.length : 0;

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = '🔵 待清淤或建锁';
  if (graphInfo.configValid && n === 0 && jsonCount === 0) {
    status = 'pending';
    dot = '⚪';
    badgeTone = 'zinc';
    shortLabel = '⚪ 0 篇待纳管制品';
  } else if (graphInfo.configValid && legacyShellHits.length === 0 && lockPresent && graphInfo.hasProjectProfile) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 图谱净 — 已接画像（${n} 篇）`;
  } else if (graphInfo.configValid && legacyShellHits.length === 0 && lockPresent) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 图谱净 — 待配画像（${n} 篇）`;
  }

  const evidencePaths = ['artifact-graph.config.yaml'];
  if (graphInfo.hasProjectProfile) evidencePaths.push('artifact-profiles/project.yaml');
  if (lockPresent) evidencePaths.push(VERSION_LOCK_PATH);
  for (const hit of legacyShellHits.slice(0, 4)) evidencePaths.push(hit);

  return makeCell({
    columnId: 'active_profile_clean',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `图谱配置=${graphInfo.configValid ? '有效' : '缺失'} | 入图制品=${n} 篇 | 旧壳残留=${legacyShellHits.length} 篇 | 版本锁=${lockPresent ? '已建' : '缺失'} | 项目画像=${graphInfo.hasProjectProfile ? '已配置' : '待补充'}。`,
    metrics: {
      configValid: graphInfo.configValid,
      graphMdCount: n,
      legacyShellCount: legacyShellHits.length,
      lockPresent,
      hasProjectProfile: graphInfo.hasProjectProfile,
    },
    evidencePaths,
  });
}

function evaluateSkillFourQuestions(skillDiscovery) {
  const { skills } = skillDiscovery;
  const total = skills.length;
  if (total === 0) {
    return makeCell({
      columnId: 'skill_four_questions',
      status: 'not_applicable',
      dot: '⚪',
      badgeTone: 'zinc',
      shortLabel: '⚪ 非插件仓免检',
      detail: '当前仓库无活跃源技能 SKILL.md，不涉及技能四问与宿主中立审查。',
      metrics: { total: 0, passed: 0, failedSkills: [] },
    });
  }

  let passed = 0;
  const failedDetails = [];
  for (const s of skills) {
    const desc = String(s.frontmatter?.description || '');
    const hasChineseDesc = /[\u4e00-\u9fff]/.test(desc);
    const hostRestricted = /(?:codex\s*[\/、和与&]\s*claude-code|claude-code\s*[\/、和与&]\s*codex)\s*的\s*P1/i.test(s.body);
    const q1 = /(?:适用|边界|何时|什么时候用|触发|不适用)/.test(s.body);
    const q2 = /(?:输入|输出|对象|产物|参数)/.test(s.body);
    const q3 = /(?:步骤|流程|工序|执行顺序|操作步骤|阶段)/.test(s.body);
    const q4 = /(?:校验|判据|检查|失败|核验|门禁|验收)/.test(s.body);
    if (hasChineseDesc && !hostRestricted && q1 && q2 && q3 && q4) {
      passed += 1;
    } else {
      const reasons = [];
      if (!hasChineseDesc) reasons.push('缺少中文description');
      if (hostRestricted) reasons.push('含单宿主限制语');
      if (!(q1 && q2 && q3 && q4)) reasons.push('四问信号不全');
      failedDetails.push(`${s.skillName}(${reasons.join('/')})`);
    }
  }

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = `🔵 0/${total} 待重构`;
  if (passed === total) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 ${passed}/${total} 达标`;
  } else if (passed > 0) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 ${passed}/${total} 达标`;
  }

  return makeCell({
    columnId: 'skill_four_questions',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `共检测 ${total} 份源技能，${passed} 份同时满足中文 description、宿主中立与四问结构。${failedDetails.length > 0 ? `未达标：${failedDetails.slice(0, 4).join('；')}` : '全量达标。'}`,
    metrics: { total, passed, failedCount: total - passed },
    evidencePaths: skills.map(s => s.relPath),
  });
}

async function evaluateStoryScenarioChain(repoReal, graphInfo) {
  let req = 0;
  let st = 0;
  let gwt = 0;
  const evidencePaths = [];

  for (const f of graphInfo.files) {
    const base = basename(f.relPath);
    const isReq = f.typeKey === 'requirement' || /(?:^|\/)requirements\//.test(f.relPath) || /^REQ-/i.test(base);
    const isStory = f.typeKey === 'user_story' || f.typeKey === 'story_source' || f.typeKey === 'story' || /(?:^|\/)(?:stories|user-stories)\//.test(f.relPath) || /^US-/i.test(base);
    const isScenario = f.typeKey === 'scenario' || /(?:^|\/)scenarios\//.test(f.relPath) || /^S-/i.test(base);

    if (isReq) {
      req += 1;
      evidencePaths.push(f.relPath);
    } else if (isStory) {
      st += 1;
      evidencePaths.push(f.relPath);
    } else if (isScenario) {
      const hasCnGwt = f.body.includes('前提条件') && f.body.includes('触发动作') && f.body.includes('预期结果');
      const hasEnGwt = /\bgiven\b/i.test(f.body) && /\bwhen\b/i.test(f.body) && /\bthen\b/i.test(f.body);
      if (hasCnGwt || hasEnGwt) {
        gwt += 1;
        evidencePaths.push(f.relPath);
      }
    }
  }

  const NON_STORY_AUX_JSON = new Set(['collection-config.json', 'coverage.json', 'reading.json', 'index.json']);
  for (const jf of graphInfo.jsonFiles || []) {
    const base = basename(jf.relPath);
    const isStoryJson = (
      jf.typeKey === 'user_story'
      || jf.typeKey === 'story_source'
      || jf.typeKey === 'story'
      || /(?:^|\/)user-stories\/[^/]+\/source\.json$/.test(jf.relPath)
    ) && !NON_STORY_AUX_JSON.has(base);
    if (isStoryJson) {
      const parsed = repoReal ? await readContainedJson(repoReal, jf.relPath) : null;
      if (parsed && Object.keys(parsed).length > 0) {
        st += 1;
        evidencePaths.push(jf.relPath);
      }
    } else if (jf.typeKey === 'requirement') {
      const parsed = repoReal ? await readContainedJson(repoReal, jf.relPath) : null;
      if (parsed && Object.keys(parsed).length > 0) {
        req += 1;
        evidencePaths.push(jf.relPath);
      }
    }
  }

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = '🔵 待补齐';
  if (req >= 1 && st >= 1 && gwt >= 1) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 诉求${req} | 故事${st} | 场景${gwt}`;
  } else if (req >= 1 || st >= 1 || gwt >= 1) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 故事${st} | GWT${gwt}`;
  }

  return makeCell({
    columnId: 'story_scenario_chain',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `入图需求 ${req} 篇 | 用户故事 ${st} 篇 | 具备完整 GWT（前提条件/触发动作/预期结果）场景 ${gwt} 篇。`,
    metrics: { requirements: req, stories: st, gwtScenarios: gwt },
    evidencePaths,
  });
}

export async function scanReviewReceipts(repoReal, graphInfo) {
  if (!repoReal) {
    return {
      reviewFiles: [],
      passingReviewCount: 0,
      failedReviewFileCount: 0,
      matchedDesignCount: 0,
      matchedTrackedMdCount: 0,
      matchedAllCount: 0,
      driftCount: 0,
      failedTargetCount: 0,
      designTotal: 0,
      trackedMdTotal: 0,
      driftedPaths: [],
      failedPaths: [],
      matchedPaths: [],
    };
  }

  const trackedMdSet = new Set();
  const designSet = new Set();
  for (const f of graphInfo.files) {
    trackedMdSet.add(f.relPath);
    if (f.typeKey === 'design' || f.typeKey === 'spec' || /(?:^|\/)(?:design|specs)\//.test(f.relPath)) {
      designSet.add(f.relPath);
    }
  }
  const designTotal = designSet.size;
  const trackedMdTotal = trackedMdSet.size;

  const revAbs = await resolveContained(repoReal, 'artifacts/reviews').catch(() => null);
  const revEntries = revAbs ? await readdir(revAbs, { withFileTypes: true }).catch(() => []) : [];
  const reviewFileNames = revEntries
    .filter(e => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.review.json'))
    .map(e => e.name)
    .sort((a, b) => {
      const va = /(?:^|[-_])v(\d+)(?:[-_.]|$)/i.exec(a)?.[1];
      const vb = /(?:^|[-_])v(\d+)(?:[-_.]|$)/i.exec(b)?.[1];
      if (va && vb && va !== vb) return Number(va) - Number(vb);
      return a.localeCompare(b);
    });

  let passingReviewCount = 0;
  let failedReviewFileCount = 0;
  const targetLatestExpectation = new Map();

  const recordTarget = (rawPath, rawDigest, revRel, isPassing) => {
    const cleanP = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanP || cleanP.startsWith('/') || cleanP.split('/').includes('..')) return;
    const m = /(?:sha256:)?([0-9a-f]{64})/i.exec(String(rawDigest ?? ''));
    if (isPassing) {
      if (!m) return;
      targetLatestExpectation.set(cleanP, { sha256: m[1].toLowerCase(), reviewFile: revRel, isPassing: true });
    } else {
      targetLatestExpectation.set(cleanP, { sha256: m ? m[1].toLowerCase() : null, reviewFile: revRel, isPassing: false });
    }
  };

  for (const fileName of reviewFileNames) {
    const revRel = `artifacts/reviews/${fileName}`;
    const doc = await readContainedJson(repoReal, revRel);
    if (!doc) continue;

    const decisionOrVerdict = doc.decision ?? doc.verdict;
    const isPassing = decisionOrVerdict !== undefined && decisionOrVerdict !== null
      ? PASSING_REVIEW_TOKENS.has(String(decisionOrVerdict).trim().toUpperCase())
      : PASSING_REVIEW_TOKENS.has(String(doc.status ?? '').trim().toUpperCase());

    if (isPassing) passingReviewCount += 1;
    else failedReviewFileCount += 1;

    if (Array.isArray(doc.evidence)) {
      for (const ev of doc.evidence) {
        if (ev && typeof ev === 'object') {
          recordTarget(ev.path || ev.target || ev.file, ev.result || ev.sha256 || ev.digest, revRel, isPassing);
        }
      }
    }

    const topHash = doc.sha256 || doc.digest || doc.targetSha256 || doc.result;
    if (typeof doc.target === 'string') {
      recordTarget(doc.target, topHash, revRel, isPassing);
    } else if (doc.target && typeof doc.target === 'object') {
      recordTarget(doc.target.path || doc.target.file, doc.target.sha256 || doc.target.digest || doc.target.result || topHash, revRel, isPassing);
    }

    if (Array.isArray(doc.targets)) {
      for (const t of doc.targets) {
        if (typeof t === 'string') {
          recordTarget(t, topHash, revRel, isPassing);
        } else if (t && typeof t === 'object') {
          recordTarget(t.path || t.target || t.file, t.sha256 || t.digest || t.result || topHash, revRel, isPassing);
        }
      }
    }
  }

  let matchedDesignCount = 0;
  let matchedTrackedMdCount = 0;
  let matchedAllCount = 0;
  let driftCount = 0;
  let failedTargetCount = 0;
  const driftedPaths = [];
  const failedPaths = [];
  const matchedPaths = [];

  for (const [targetPath, exp] of targetLatestExpectation.entries()) {
    if (!exp.isPassing) {
      failedTargetCount += 1;
      failedPaths.push(targetPath);
      continue;
    }
    const actualSha = await sha256ContainedFile(repoReal, targetPath);
    if (actualSha && actualSha === exp.sha256) {
      matchedAllCount += 1;
      matchedPaths.push(targetPath);
      if (designSet.has(targetPath)) matchedDesignCount += 1;
      if (trackedMdSet.has(targetPath)) matchedTrackedMdCount += 1;
    } else {
      driftCount += 1;
      driftedPaths.push(targetPath);
    }
  }

  return {
    reviewFiles: reviewFileNames.map(f => `artifacts/reviews/${f}`),
    passingReviewCount,
    failedReviewFileCount,
    matchedDesignCount,
    matchedTrackedMdCount,
    matchedAllCount,
    driftCount,
    failedTargetCount,
    designTotal,
    trackedMdTotal,
    driftedPaths,
    failedPaths,
    matchedPaths,
  };
}

async function evaluateChineseExpression(repoReal, graphInfo, reviewSummary) {
  const total = graphInfo.files.length;
  let clean = 0;
  const issuePaths = [];

  for (const f of graphInfo.files) {
    const st = String(f.frontmatter?.status ?? '').trim().toLowerCase();
    const isRetainedRequirement = st === 'captured' && f.typeKey === 'requirement' && /(?:^|\n)\s*-\s*disposition:\s*retained\b/i.test(f.body);
    const isDraftStatus = st === 'proposed' || (st === 'captured' && !isRetainedRequirement);
    const hasChinese = /[\u4e00-\u9fff]/.test(f.content);
    const desc = String(f.frontmatter?.description ?? '').trim();
    const hasUntranslatedUseWhen = /^Use when\b/i.test(desc) && !/[\u4e00-\u9fff]/.test(desc);
    if (!isDraftStatus && hasChinese && !hasUntranslatedUseWhen) {
      clean += 1;
    } else {
      issuePaths.push(f.relPath);
    }
  }

  const hasAgentMethods = repoReal
    ? (
      await isContainedFile(repoReal, 'agent-methods.yaml')
      || await isContainedFile(repoReal, '.agents/agent-methods.yaml')
    )
    : false;

  const hasReviewCoverage = (
    total > 0
    && reviewSummary.driftCount === 0
    && reviewSummary.failedTargetCount === 0
    && reviewSummary.failedReviewFileCount === 0
    && reviewSummary.matchedTrackedMdCount === total
  );

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = `🔵 ${clean}/${total} 就绪`;

  if (total === 0) {
    status = 'pending';
    dot = '⚪';
    badgeTone = 'zinc';
    shortLabel = '⚪ 0 篇待建文档';
  } else if (clean === total && hasReviewCoverage) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 ${clean}/${total} 定稿已核销`;
  } else if (clean === total) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 ${clean}/${total} 定稿待核销`;
  }

  const evidencePaths = [...issuePaths.slice(0, 6)];
  if (hasAgentMethods) evidencePaths.push('agent-methods.yaml');
  for (const rf of reviewSummary.reviewFiles.slice(0, 3)) evidencePaths.push(rf);

  return makeCell({
    columnId: 'chinese_expression',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `入图制品共 ${total} 篇，定稿且含洁净中文 ${clean} 篇；agent-methods.yaml=${hasAgentMethods ? '已绑定' : '未配置'}；全量入图审阅核销=${hasReviewCoverage ? '已覆盖' : `已覆盖 ${reviewSummary.matchedTrackedMdCount}/${total}（漂移 ${reviewSummary.driftCount}）`}。`,
    metrics: { total, clean, draftOrUntranslated: total - clean, hasAgentMethods, hasReviewCoverage },
    evidencePaths,
  });
}

async function evaluateTestDesignReceipt(repoReal, archetype, liveLocksAndReceipt) {
  if (!repoReal) {
    return makeCell({
      columnId: 'test_design_receipt',
      status: 'pending',
      dot: '🔵',
      badgeTone: 'indigo',
      shortLabel: '🔵 待补测试闭环',
      detail: '仓库未在本地检出，无法核验测试方案与运行收据。',
      metrics: { hasTestDesign: false, hasPassedReceipt: false, requiresWebE2e: false, hasWebE2e: false },
    });
  }

  const designCandidates = [
    'test-plan.json',
    'artifacts/tests/test-plan.json',
    'artifacts/tests/sft-test-plan.json',
    '.release-skill/testing/requirements.json',
  ];
  const designEvidence = [];
  for (const rel of designCandidates) {
    if (await isContainedFile(repoReal, rel)) designEvidence.push(rel);
  }

  if (await isContainedDir(repoReal, 'artifacts/tests')) {
    const testFiles = await walkRepoRelFiles(repoReal, 'artifacts/tests');
    for (const tf of testFiles) {
      if (tf.endsWith('.md') && !tf.includes('/templates/')) {
        designEvidence.push(tf);
      }
    }
  }
  const hasTestDesign = designEvidence.length > 0;

  let hasPassedReceipt = liveLocksAndReceipt?.receiptPassed === true;
  const receiptEvidence = [];
  if (hasPassedReceipt && liveLocksAndReceipt?.receiptPath) {
    receiptEvidence.push(liveLocksAndReceipt.receiptPath);
  }

  const receiptProbeSkipped = liveLocksAndReceipt == null
    || liveLocksAndReceipt.probeSource === '不纳入元平台核心门禁'
    || liveLocksAndReceipt.receiptPassed !== false;
  if (!hasPassedReceipt && receiptProbeSkipped) {
    const probedReceipt = await inspectDownstreamExecutionReceipt(repoReal).catch(() => ({ passed: false }));
    if (probedReceipt?.passed) {
      hasPassedReceipt = true;
      if (probedReceipt.receiptPath) receiptEvidence.push(probedReceipt.receiptPath);
    }
  }

  const requiresWebE2e = archetype === 'hybrid-skill-web';
  let hasWebE2e = !requiresWebE2e;
  const e2eEvidence = [];
  if (requiresWebE2e) {
    for (const e2eDir of ['artifacts/e2e', 'artifacts/tests/e2e']) {
      if (await isContainedDir(repoReal, e2eDir)) {
        const e2eFiles = (await walkRepoRelFiles(repoReal, e2eDir)).filter(f => f.endsWith('.md'));
        if (e2eFiles.length > 0) {
          hasWebE2e = true;
          e2eEvidence.push(...e2eFiles.slice(0, 4));
        }
      }
    }
  }

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = '🔵 待补测试闭环';
  if (hasTestDesign && hasPassedReceipt && hasWebE2e) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = '🟢 方案与收据闭环';
  } else if (hasPassedReceipt) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    if (requiresWebE2e && !hasWebE2e && !hasTestDesign) {
      shortLabel = '🟡 有收据 — 缺方案与Web端E2E';
    } else if (requiresWebE2e && !hasWebE2e) {
      shortLabel = '🟡 有收据 — 缺Web端E2E';
    } else {
      shortLabel = '🟡 有收据 — 缺测试设计制品';
    }
  }

  return makeCell({
    columnId: 'test_design_receipt',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `测试设计制品=${hasTestDesign ? '已就绪' : '缺失'} | 确定性执行收据=${hasPassedReceipt ? '通过' : '缺失'}${requiresWebE2e ? ` | 混合Web端E2E=${hasWebE2e ? '就绪' : '待补 artifacts/e2e/'}` : ''}。`,
    metrics: { hasTestDesign, hasPassedReceipt, requiresWebE2e, hasWebE2e },
    evidencePaths: [...designEvidence.slice(0, 4), ...receiptEvidence.slice(0, 3), ...e2eEvidence.slice(0, 3)],
  });
}

function evaluateIndependentReview(reviewSummary) {
  const {
    reviewFiles,
    failedReviewFileCount,
    matchedDesignCount,
    matchedTrackedMdCount,
    matchedAllCount,
    driftCount,
    failedTargetCount,
    designTotal,
    trackedMdTotal,
    driftedPaths,
    failedPaths,
    matchedPaths,
  } = reviewSummary;

  const denom = designTotal > 0 ? designTotal : trackedMdTotal;
  const matchedCount = designTotal > 0 ? matchedDesignCount : matchedTrackedMdCount;

  let status = 'pending';
  let dot = '⚪';
  let badgeTone = 'zinc';
  let shortLabel = `⚪ 0/${denom} 未建审阅收据`;

  if (denom === 0 && reviewFiles.length === 0) {
    status = 'not_applicable';
    dot = '⚪';
    badgeTone = 'zinc';
    shortLabel = '⚪ 0 篇待审目标';
  } else if (driftCount > 0) {
    status = 'pending';
    dot = '🔴';
    badgeTone = 'rose';
    shortLabel = `🔴 ${driftCount} 篇摘要漂移`;
  } else if (failedTargetCount > 0 || (failedReviewFileCount > 0 && matchedAllCount === 0)) {
    const failNum = Math.max(failedTargetCount, failedReviewFileCount);
    status = 'pending';
    dot = '🔴';
    badgeTone = 'rose';
    shortLabel = `🔴 ${failNum} 项审阅未过`;
  } else if (denom > 0 && matchedCount === denom) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 ${matchedCount}/${denom} 哈希全对齐`;
  } else if (matchedCount > 0 || matchedAllCount > 0) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = denom > 0 ? `🟡 ${matchedCount}/${denom} 已审签` : `🟡 审签 ${matchedAllCount} 项`;
  }

  return makeCell({
    columnId: 'independent_review',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `审阅收据 ${reviewFiles.length} 份 | 目标基数 ${denom} 篇（设计/规格 ${designTotal} 篇）| 哈希对齐 ${matchedCount}/${denom} 篇（全部对齐目标 ${matchedAllCount} 项）| 摘要漂移 ${driftCount} 项 | 未通过 ${failedTargetCount} 项。`,
    metrics: {
      reviewFilesCount: reviewFiles.length,
      designTotal: denom,
      matchedCount,
      matchedAllCount,
      driftCount,
      failedTargetCount,
    },
    evidencePaths: [...driftedPaths.slice(0, 4), ...failedPaths.slice(0, 3), ...reviewFiles.slice(0, 3), ...matchedPaths.slice(0, 3)],
  });
}

export async function probeBootstrapRolloutMatrix(probedRepos, { homeDir = homedir() } = {}) {
  const activeRepos = (Array.isArray(probedRepos) ? probedRepos : [])
    .filter(r => r && (r.ring === 'core' || r.ring === 'method' || r.ring === 'consumer'));

  const rows = await Promise.all(activeRepos.map(async r => {
    const repoReal = r.live?.existsOnDisk && r.live?.realPath ? r.live.realPath : null;
    const skillDiscovery = await discoverRepoSkillsAndPlugins(repoReal, r.publicName);
    const { archetype, archetypeLabel } = await detectArchetype(repoReal, r.publicName, skillDiscovery.skills.length > 0);
    const graphInfo = await collectGraphTrackedMarkdown(repoReal);
    const reviewSummary = await scanReviewReceipts(repoReal, graphInfo);

    const [dualHostMount, testDesignReceipt, chineseExpression, storyScenarioChain] = await Promise.all([
      evaluateDualHostMount(repoReal, r.publicName, skillDiscovery, homeDir, archetype),
      evaluateTestDesignReceipt(repoReal, archetype, r.live?.locksAndReceipt),
      evaluateChineseExpression(repoReal, graphInfo, reviewSummary),
      evaluateStoryScenarioChain(repoReal, graphInfo),
    ]);

    const activeProfileClean = evaluateActiveProfileClean(repoReal, graphInfo, r.live?.locksAndReceipt?.lockPresent);
    const skillFourQuestions = evaluateSkillFourQuestions(skillDiscovery);
    const independentReview = evaluateIndependentReview(reviewSummary);

    const cells = {
      dual_host_mount: dualHostMount,
      active_profile_clean: activeProfileClean,
      skill_four_questions: skillFourQuestions,
      story_scenario_chain: storyScenarioChain,
      chinese_expression: chineseExpression,
      test_design_receipt: testDesignReceipt,
      independent_review: independentReview,
    };

    let verifiedCount = 0;
    let partialCount = 0;
    let pendingCount = 0;
    let applicableCount = 0;
    for (const col of ROLLOUT_MATRIX_COLUMNS) {
      const c = cells[col.id];
      if (!c || c.status === 'not_applicable') continue;
      applicableCount += 1;
      if (c.status === 'verified') verifiedCount += 1;
      else if (c.status === 'partial') partialCount += 1;
      else pendingCount += 1;
    }

    return {
      id: r.id,
      publicName: sanitizePublicText(r.publicName || r.name || r.id),
      ring: r.ring,
      ringBadge: r.ringBadge,
      studioRepoId: r.studioRepoId || null,
      existsOnDisk: Boolean(repoReal),
      version: r.live?.sourceVersion?.version || null,
      archetype,
      archetypeLabel,
      cells,
      verifiedCount,
      partialCount,
      pendingCount,
      applicableCount,
      allVerified: applicableCount > 0 && verifiedCount === applicableCount,
    };
  }));

  let dualHostReadyCount = 0;
  let dualHostBridgedCount = 0;
  let dualHostApplicableCount = 0;
  let verifiedCells = 0;
  let partialCells = 0;
  let pendingCells = 0;
  let applicableCells = 0;

  for (const row of rows) {
    const dm = row.cells.dual_host_mount;
    if (dm && dm.status !== 'not_applicable') {
      dualHostApplicableCount += 1;
      if (dm.status === 'verified') dualHostReadyCount += 1;
      else if (dm.status === 'partial') dualHostBridgedCount += 1;
    }
    verifiedCells += row.verifiedCount;
    partialCells += row.partialCount;
    pendingCells += row.pendingCount;
    applicableCells += row.applicableCount;
  }

  return {
    probedAt: new Date().toISOString(),
    columns: ROLLOUT_MATRIX_COLUMNS,
    rows,
    summary: {
      totalRepos: rows.length,
      dualHostReadyCount,
      dualHostBridgedCount,
      dualHostApplicableCount,
      verifiedCells,
      partialCells,
      pendingCells,
      applicableCells,
      completionPercent: applicableCells > 0 ? Math.round((verifiedCells / applicableCells) * 100) : 0,
    },
  };
}
