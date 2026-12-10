// @feature STU004
// @feature STU005
// @feature STU007
// 单仓只读机器探针：源码版本、Git 状态与标签、Foundation 底座轨道、独立站点、追溯锁与测试收据

import { join } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { parse as parseYaml } from 'yaml';
import {
  compareSemverTuple,
  formatSemverTuple,
  inspectDownstreamExecutionReceipt,
  inspectDownstreamLockFreshness,
  parseSemverTuple,
} from '../alignment-inspector.mjs';
import {
  FOUNDATION_PKG_NAMES,
  existsContainedFile,
  existsDir,
  isPlaceholderVersion,
  listSubpackageNames,
  readJsonContainedSafe,
  readTextContainedSafe,
  runGitReadOnly,
} from './shared.mjs';

export async function probeSourceVersion(repoReal, publicName = '') {
  const subDirs = await listSubpackageNames(repoReal);
  const orderedSubs = publicName && subDirs.includes(publicName)
    ? [publicName, ...subDirs.filter(s => s !== publicName)]
    : subDirs;

  const subCandidates = [];
  for (const sub of orderedSubs) {
    const pkgRel = `packages/${sub}/package.json`;
    const pkg = await readJsonContainedSafe(repoReal, pkgRel);
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      subCandidates.push({
        version: pkg.version.trim(),
        source: `${pkgRel}#version`,
        exactPublicMatch: sub === publicName || pkg.name === publicName,
        isPrivate: Boolean(pkg.private),
      });
    }
    const manifestRel = `packages/${sub}/plugin-src/manifest.json`;
    const mf = await readJsonContainedSafe(repoReal, manifestRel);
    if (typeof mf?.version === 'string' && mf.version.trim()) {
      subCandidates.push({
        version: mf.version.trim(),
        source: `${manifestRel}#version`,
        exactPublicMatch: sub === publicName || mf.name === publicName,
        isPrivate: false,
      });
    }
  }

  const exactSub = subCandidates.find(c => c.exactPublicMatch && !isPlaceholderVersion(c.version));
  if (exactSub) return { version: exactSub.version, probeSource: exactSub.source };

  const nonPrivateSub = subCandidates.find(c => !c.isPrivate && !isPlaceholderVersion(c.version));
  if (nonPrivateSub) return { version: nonPrivateSub.version, probeSource: nonPrivateSub.source };

  const rootPkg = await readJsonContainedSafe(repoReal, 'package.json');
  if (typeof rootPkg?.version === 'string' && rootPkg.version.trim() && !isPlaceholderVersion(rootPkg.version)) {
    return { version: rootPkg.version.trim(), probeSource: 'package.json#version' };
  }

  if (subCandidates.length > 0) {
    return { version: subCandidates[0].version, probeSource: subCandidates[0].source };
  }

  for (const verRel of ['VERSION', 'public-source/.codex-plugin/plugin.json', '.codex-plugin/plugin.json', 'plugin.json']) {
    if (verRel === 'VERSION') {
      const txt = await readTextContainedSafe(repoReal, 'VERSION');
      if (txt && txt.trim()) return { version: txt.trim().split(/\s+/)[0], probeSource: 'VERSION' };
    } else {
      const pj = await readJsonContainedSafe(repoReal, verRel);
      if (typeof pj?.version === 'string' && pj.version.trim()) {
        return { version: pj.version.trim(), probeSource: `${verRel}#version` };
      }
    }
  }

  if (typeof rootPkg?.version === 'string' && rootPkg.version.trim()) {
    return { version: rootPkg.version.trim(), probeSource: 'package.json#version' };
  }

  return { version: null, probeSource: '未检出版本声明文件' };
}

export async function probeGitStatusAndTags(repoReal) {
  const hasGit = await existsDir(join(repoReal, '.git')) || await existsContainedFile(repoReal, '.git');
  if (!hasGit) {
    return {
      isGitRepo: false,
      latestGitTag: null,
      aheadCommits: null,
      worktreeClean: null,
      tagProbeSource: '非独立 Git 仓库',
      cleanProbeSource: '非独立 Git 仓库',
    };
  }

  const [tagRes, statusRes] = await Promise.all([
    runGitReadOnly(repoReal, ['describe', '--tags', '--abbrev=0']),
    runGitReadOnly(repoReal, ['status', '--porcelain', '--untracked-files=no']),
  ]);

  let latestGitTag = null;
  let aheadCommits = null;
  let tagProbeSource = 'git describe --tags --abbrev=0（当前仓库无本地 Tag）';

  if (tagRes.ok && tagRes.stdout) {
    latestGitTag = tagRes.stdout.split(/\r?\n/)[0].trim();
    const aheadRes = await runGitReadOnly(repoReal, ['rev-list', `${latestGitTag}..HEAD`, '--count']);
    if (aheadRes.ok && /^\d+$/.test(aheadRes.stdout)) {
      aheadCommits = Number.parseInt(aheadRes.stdout, 10);
    }
    tagProbeSource = `git describe --tags --abbrev=0 && git rev-list ${latestGitTag}..HEAD --count`;
  }

  const worktreeClean = statusRes.ok ? statusRes.stdout === '' : null;
  return {
    isGitRepo: true,
    latestGitTag,
    aheadCommits,
    worktreeClean,
    tagProbeSource,
    cleanProbeSource: 'git status --porcelain --untracked-files=no',
  };
}

export async function probeFoundationTrack(repoReal, repoEntry) {
  const subDirs = await listSubpackageNames(repoReal);
  const selfContractsPkg = await readJsonContainedSafe(repoReal, 'packages/skill-family-contracts/package.json');
  if (repoEntry?.expectedFoundationTrack === 'self-foundation' || selfContractsPkg?.name === 'skill-family-contracts') {
    const selfVer = selfContractsPkg?.version || (await readJsonContainedSafe(repoReal, 'package.json'))?.version || '0.39.x';
    return {
      foundationTrackActual: 'self-foundation',
      foundationPinDetail: `Foundation 自身权威源仓 (${selfVer})`,
      packages: {
        'skill-family-contracts': selfVer,
        'skill-family-harness-node': selfVer,
        'skill-family-engineering-kit': selfVer,
      },
      hasLegacy022: false,
      alignedWithExpected: true,
      probeSource: selfContractsPkg ? 'packages/skill-family-contracts/package.json#version' : 'package.json#version',
    };
  }

  const evidence = [];
  const collectDepsFromPkg = (pkgObj, relPath) => {
    if (!pkgObj) return;
    const deps = { ...(pkgObj.dependencies || {}), ...(pkgObj.devDependencies || {}) };
    for (const pkgName of FOUNDATION_PKG_NAMES) {
      const spec = typeof deps[pkgName] === 'string' ? deps[pkgName].trim() : '';
      const tuple = parseSemverTuple(spec);
      if (tuple) {
        evidence.push({ pkgName, version: formatSemverTuple(tuple), tuple, source: `${relPath}#${pkgName}` });
      }
    }
  };

  collectDepsFromPkg(await readJsonContainedSafe(repoReal, 'package.json'), 'package.json');
  for (const sub of subDirs) {
    collectDepsFromPkg(await readJsonContainedSafe(repoReal, `packages/${sub}/package.json`), `packages/${sub}/package.json`);
  }

  const profilePaths = ['profile.json', ...subDirs.map(s => `packages/${s}/profile.json`)];
  for (const rel of profilePaths) {
    const prof = await readJsonContainedSafe(repoReal, rel);
    if (!prof) continue;
    const pinMap = prof?.adoption?.foundation_pin?.packages || prof?.foundationPin?.packages || null;
    if (pinMap && typeof pinMap === 'object') {
      for (const pkgName of FOUNDATION_PKG_NAMES) {
        const pinEntry = pinMap[pkgName];
        if (
          pinEntry
          && typeof pinEntry === 'object'
          && pinEntry.path === null
          && pinEntry.sha256 === null
          && !prof?.adoption?.adopted_at
        ) {
          // 跳过 engineering-kit 初始化留下的未生效空模板占位（path/sha256/adopted_at 均为 null）
          continue;
        }
        const rawVer = typeof pinEntry === 'string' ? pinEntry : pinEntry?.version;
        const tuple = parseSemverTuple(rawVer);
        if (tuple) {
          evidence.push({
            pkgName,
            version: formatSemverTuple(tuple),
            tuple,
            profileId: prof?.adoption?.foundation_profile?.id || null,
            profileVer: prof?.adoption?.foundation_profile?.version || null,
            source: `${rel}#adoption.foundation_pin`,
          });
        }
      }
    }
  }

  const extraPinPaths = [
    'spec/foundation-integration/foundation-pin.json',
    'spec/policies/foundation-version-drift.json',
    ...subDirs.flatMap(s => [
      `packages/${s}/spec/foundation-integration/foundation-pin.json`,
      `packages/${s}/spec/policies/foundation-version-drift.json`,
    ]),
  ];
  for (const rel of extraPinPaths) {
    const doc = await readJsonContainedSafe(repoReal, rel);
    if (!doc) continue;
    if (Array.isArray(doc.packages) && doc.packages.length > 0) {
      for (const item of doc.packages) {
        const tuple = parseSemverTuple(item?.version);
        if (tuple) {
          evidence.push({
            pkgName: item?.name || 'foundation-pin',
            version: formatSemverTuple(tuple),
            tuple,
            source: `${rel}#packages`,
          });
        }
      }
      continue;
    }
    const structuralCandidates = [
      doc.pinnedVersion,
      doc.foundationVersion,
      doc.targetVersion,
      doc.minimumFoundationVersion,
    ].filter(v => typeof v === 'string');
    let matchedStructured = false;
    for (const candidate of structuralCandidates) {
      const tuple = parseSemverTuple(candidate);
      if (tuple) {
        evidence.push({ pkgName: 'foundation-pin', version: formatSemverTuple(tuple), tuple, source: rel });
        matchedStructured = true;
      }
    }
    if (!matchedStructured) {
      const sanitized = { ...doc };
      delete sanitized.note;
      if (sanitized.source && typeof sanitized.source === 'object') {
        sanitized.source = { ...sanitized.source, note: undefined };
      }
      const rawText = JSON.stringify(sanitized);
      const m022 = /\b0\.22\.\d+\b/.exec(rawText);
      const m039 = /\b0\.39\.\d+\b/.exec(rawText);
      const tuple = parseSemverTuple(m022?.[0] || m039?.[0] || null);
      if (tuple) {
        evidence.push({ pkgName: 'foundation-pin', version: formatSemverTuple(tuple), tuple, source: rel });
      }
    }
  }

  if (evidence.length === 0) {
    const expected = repoEntry?.expectedFoundationTrack || 'not-applicable';
    return {
      foundationTrackActual: 'not-applicable',
      foundationPinDetail: '未声明 Foundation 三包依赖或 profile 钉扎',
      packages: {},
      hasLegacy022: false,
      alignedWithExpected: expected === 'not-applicable',
      probeSource: 'package.json / profile.json（无 Foundation 依赖项）',
    };
  }

  let minItem = evidence[0];
  let maxItem = evidence[0];
  const packages = {};
  for (const item of evidence) {
    if (!packages[item.pkgName]) packages[item.pkgName] = item.version;
    if (compareSemverTuple(item.tuple, minItem.tuple) < 0) minItem = item;
    if (compareSemverTuple(item.tuple, maxItem.tuple) > 0) maxItem = item;
  }

  const hasLegacy022 = evidence.some(e => e.tuple[0] === 0 && e.tuple[1] === 22);
  const allAtLeast039 = evidence.every(e => compareSemverTuple(e.tuple, [0, 39, 0]) >= 0);
  const actualTrack = hasLegacy022
    ? '0.22.0'
    : (allAtLeast039 ? '0.39.x' : minItem.version);

  const uniqueSources = [...new Set(evidence.map(e => e.source))].slice(0, 3);
  const detail = hasLegacy022
    ? `旧版 ${minItem.version}${minItem.profileId ? ` (${minItem.profileId} v${minItem.profileVer || 2})` : ''} 钉扎漂移`
    : `已锁定 Foundation ${maxItem.version}`;

  const expected = repoEntry?.expectedFoundationTrack || '0.39.x';
  const alignedWithExpected = expected === '0.39.x'
    ? (!hasLegacy022 && allAtLeast039)
    : (expected === actualTrack);

  return {
    foundationTrackActual: actualTrack,
    foundationPinDetail: detail,
    packages,
    hasLegacy022,
    alignedWithExpected,
    probeSource: uniqueSources.join(' | '),
  };
}

export async function probeDocSite(repoReal, expectedDocSiteMode = 'not_applicable') {
  const candidates = [
    'public-release.json',
    'docs/public/public-release.json',
    'docs/workspace-site/public-release.json',
  ];
  for (const rel of candidates) {
    const doc = await readJsonContainedSafe(repoReal, rel);
    if (!doc) continue;
    const repoSites = Array.isArray(doc.repos)
      ? doc.repos.map(r => r?.site).filter(Boolean)
      : (doc.site && typeof doc.site === 'object' ? [doc.site] : []);
    const independentHit = repoSites.find(s => typeof s.publicSiteRepo === 'string' && s.publicSiteRepo.endsWith('-site'));
    const anyPublicSite = independentHit || repoSites.find(s => typeof s.publicSiteRepo === 'string' && s.publicSiteRepo.trim());
    if (anyPublicSite) {
      const siteRepo = String(anyPublicSite.publicSiteRepo).trim();
      const isIndependent = siteRepo.endsWith('-site');
      const pagesUrl = typeof anyPublicSite.pagesUrl === 'string' && anyPublicSite.pagesUrl.trim()
        ? anyPublicSite.pagesUrl.trim()
        : null;
      const format = typeof anyPublicSite.format === 'string' ? anyPublicSite.format : null;
      return {
        mode: isIndependent ? 'independent_site_070' : 'legacy_docs_site',
        isIndependentSite: isIndependent,
        publicSiteRepo: siteRepo,
        pagesUrl,
        format,
        label: isIndependent ? `独立 -site 站 (${siteRepo.split('/').pop()})` : `历史站点 (${siteRepo})`,
        alignedWithExpected: expectedDocSiteMode === 'independent_site_070' ? isIndependent : true,
        probeSource: `${rel}#repos[].site.publicSiteRepo`,
      };
    }
  }

  const relYamlRaw = await readTextContainedSafe(repoReal, '.release-skill/project.yaml');
  if (relYamlRaw) {
    try {
      const parsed = parseYaml(relYamlRaw);
      const units = Array.isArray(parsed?.releaseUnits) ? parsed.releaseUnits : [];
      const siteUnit = units.find(u => typeof u?.publicRepo === 'string' && u.publicRepo.endsWith('-site'));
      if (siteUnit) {
        return {
          mode: 'independent_site_070',
          isIndependentSite: true,
          publicSiteRepo: siteUnit.publicRepo,
          pagesUrl: typeof siteUnit.pagesUrl === 'string' ? siteUnit.pagesUrl : null,
          format: 'markdown-v2',
          label: `独立 -site 站 (${siteUnit.publicRepo.split('/').pop()})`,
          alignedWithExpected: true,
          probeSource: '.release-skill/project.yaml#releaseUnits[].publicRepo',
        };
      }
    } catch {}
  }

  const hasInternalDocs = await existsContainedFile(repoReal, 'mkdocs.yml')
    || await existsContainedFile(repoReal, 'docs/USER-GUIDE.md')
    || await existsContainedFile(repoReal, 'docs/README.md');

  if (hasInternalDocs) {
    return {
      mode: 'workspace_internal',
      isIndependentSite: false,
      publicSiteRepo: null,
      pagesUrl: null,
      format: null,
      label: expectedDocSiteMode === 'independent_site_070' ? '仓内文档（待迁移独立 -site）' : '工作区内部文档',
      alignedWithExpected: expectedDocSiteMode !== 'independent_site_070',
      probeSource: 'mkdocs.yml / docs/（未检出 *-site publicSiteRepo）',
    };
  }

  return {
    mode: 'not_applicable',
    isIndependentSite: false,
    publicSiteRepo: null,
    pagesUrl: null,
    format: null,
    label: expectedDocSiteMode === 'independent_site_070' ? '待建独立 -site 站' : '不适用',
    alignedWithExpected: expectedDocSiteMode === 'not_applicable',
    probeSource: '未检出 public-release.json#site',
  };
}

export async function probeLocksAndReceipt(repoReal) {
  const subDirs = await listSubpackageNames(repoReal);
  let lockRel = null;
  if (await existsContainedFile(repoReal, VERSION_LOCK_PATH)) {
    lockRel = VERSION_LOCK_PATH;
  } else {
    for (const sub of subDirs) {
      const candidate = `packages/${sub}/${VERSION_LOCK_PATH}`;
      if (await existsContainedFile(repoReal, candidate)) {
        lockRel = candidate;
        break;
      }
    }
  }

  const [execReceipt, lockFreshness] = await Promise.all([
    inspectDownstreamExecutionReceipt(repoReal),
    lockRel === VERSION_LOCK_PATH
      ? inspectDownstreamLockFreshness(repoReal)
      : Promise.resolve({ fresh: Boolean(lockRel), hasCodeLocks: false, executionVerified: false, mode: lockRel ? 'subpackage_lock' : 'missing_lock_file' }),
  ]);

  const sources = [];
  if (lockRel) sources.push(lockRel);
  if (execReceipt.receiptPath) sources.push(`${execReceipt.receiptPath} (SHA-256)`);
  if (sources.length === 0) sources.push('未检出 traceability-version-lock.json 与 sft 收据');

  return {
    lockPresent: Boolean(lockRel),
    lockPath: lockRel,
    codeLocksFresh: Boolean(lockFreshness.fresh && lockFreshness.hasCodeLocks),
    receiptPassed: Boolean(execReceipt.passed),
    receiptPath: execReceipt.receiptPath || null,
    receiptReason: execReceipt.reason || null,
    badgeLabel: execReceipt.passed && lockRel
      ? '✅ SHA-256 实测收据+版本锁'
      : (execReceipt.passed
        ? '✅ SHA-256 实测收据通过'
        : (lockRel ? '🔗 已建追溯锁 — 缺实测收据' : '⚪ 未建锁与收据')),
    badgeTone: execReceipt.passed ? 'emerald' : (lockRel ? 'indigo' : 'zinc'),
    probeSource: sources.join(' + '),
  };
}
