// @feature STU005
// 仓内技能与插件发现、工程原型判定与 artifact-graph 入图制品扫描。

import { readdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { globToRegExp } from '../alignment-inspector.mjs';
import {
  isContainedDir,
  isContainedFile,
  isSafeSingleSegment,
  listChildDirsContained,
  parseFrontmatterSafe,
  pathHasSkippedSegment,
  readContainedJson,
  readContainedText,
  SKIP_DIRS,
  walkRepoRelFiles,
} from './shared.mjs';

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

export async function discoverRepoSkillsAndPlugins(repoReal, publicName) {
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

export async function detectArchetype(repoReal, publicName, hasSkills) {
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
