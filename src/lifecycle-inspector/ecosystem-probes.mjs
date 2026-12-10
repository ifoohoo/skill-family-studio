// @feature STU004
// @feature STU005
// @feature STU007
// 生态级跨仓探针：Hub 台账状态与 Audit 反向调用环探针

import {
  listSubpackageNames,
  readJsonContainedSafe,
  readTextContainedSafe,
} from './shared.mjs';

function parseJsObjectEntriesFromSource(rawSource) {
  const entries = [];
  if (!rawSource) return entries;
  const blockRe = /\{\s*capabilityId\s*:\s*['"]([^'"]+)['"][\s\S]*?\}/g;
  for (const m of rawSource.matchAll(blockRe)) {
    const block = m[0];
    const pick = key => {
      const hit = new RegExp(`\\b${key}\\s*:\\s*['"]([^'"]+)['"]`).exec(block);
      return hit ? hit[1].trim() : null;
    };
    entries.push({
      capabilityId: m[1].trim(),
      displayName: pick('displayName'),
      stage: pick('stage'),
      providerId: pick('providerId'),
      sourceProject: pick('sourceProject'),
      integrationStatus: pick('integrationStatus'),
      marketplaceStatus: pick('marketplaceStatus'),
      migrationStatus: pick('migrationStatus'),
      maturity: pick('maturity'),
      lifecycleState: pick('lifecycleState'),
    });
  }
  return entries;
}

export async function probeHubActual(hubRepoReal, registryRepos) {
  if (!hubRepoReal) {
    return {
      present: false,
      providers: [],
      drifts: [],
      byPublicName: {},
      probeSource: '未定位到 Hub 仓库目录',
    };
  }

  const providerRelCandidates = [
    'lifecycle-providers.mjs',
    'packages/skill-family-hub/src/lifecycle-providers.mjs',
    'src/lifecycle-providers.mjs',
  ];
  let providers = [];
  let providerSource = null;
  for (const rel of providerRelCandidates) {
    const raw = await readTextContainedSafe(hubRepoReal, rel);
    if (raw) {
      const parsed = parseJsObjectEntriesFromSource(raw);
      if (parsed.length > 0) {
        providers = parsed;
        providerSource = rel;
        break;
      }
    }
  }

  const marketRelCandidates = [
    'marketplace.json',
    'public-snapshot/marketplace.json',
    'public-snapshot/.agents/plugins/marketplace.json',
    'catalog.json',
  ];
  let marketSource = null;
  for (const rel of marketRelCandidates) {
    const mj = await readJsonContainedSafe(hubRepoReal, rel);
    if (mj) {
      marketSource = rel;
      if (providers.length === 0 && Array.isArray(mj.plugins || mj.capabilities)) {
        for (const p of (mj.plugins || mj.capabilities)) {
          if (!p || typeof p !== 'object') continue;
          providers.push({
            capabilityId: p.capabilityId || p.name || p.id || 'plugin',
            displayName: p.displayName || p.description || p.name || '',
            providerId: p.providerId || p.name || p.id || '',
            sourceProject: p.sourceProject || p.name || p.id || '',
            marketplaceStatus: p.marketplaceStatus || (p.status === 'retired' ? 'retired' : 'published'),
            lifecycleState: p.lifecycleState || p.status || 'active',
            maturity: p.maturity || 'released',
          });
        }
      }
      break;
    }
  }

  const byPublicName = {};
  for (const p of providers) {
    for (const key of [p.sourceProject, p.providerId]) {
      if (!key) continue;
      if (!byPublicName[key]) byPublicName[key] = [];
      byPublicName[key].push(p);
    }
  }

  const drifts = [];
  for (const repo of registryRepos || []) {
    const matches = [
      ...(byPublicName[repo.publicName] || []),
      ...(repo.name !== repo.publicName ? (byPublicName[repo.name] || []) : []),
    ];
    const uniqueMatches = [...new Map(matches.map(m => [m.capabilityId, m])).values()];
    if (repo.ring === 'retired' || repo.expectedHubPresence === 'retired_must_exit') {
      const stillActive = uniqueMatches.filter(m => m.lifecycleState === 'active' || m.marketplaceStatus === 'published');
      if (stillActive.length > 0) {
        drifts.push({
          repoId: repo.id,
          publicName: repo.publicName,
          kind: 'retired_still_active_in_hub',
          detail: `${repo.publicName} 在注册表已定性为「已退役归并」，但 Hub (${providerSource || marketSource}) 中 ${stillActive.map(x => x.providerId).join('/')} 仍标为 lifecycleState=${stillActive[0].lifecycleState}`,
        });
      }
    }
    if (repo.publicName === 'skill-eval' || repo.publicName === 'skill-family-eval') {
      const legacyHeimdall = uniqueMatches.find(m => m.providerId === 'heimdall' && m.lifecycleState === 'active');
      if (legacyHeimdall) {
        drifts.push({
          repoId: repo.id,
          publicName: repo.publicName,
          kind: 'legacy_heimdall_active_in_hub',
          detail: `${repo.publicName} 在 Hub (${providerSource || marketSource}) 中仍以旧壳名 providerId="heimdall" 处于 active 状态，待重塑切换`,
        });
      }
    }
  }

  const usedSources = [providerSource, marketSource].filter(Boolean);
  return {
    present: providers.length > 0 || Boolean(marketSource),
    providers,
    drifts,
    byPublicName,
    probeSource: usedSources.length > 0 ? `Hub 实测：${usedSources.join(' + ')}` : 'Hub 目录未检出 lifecycle-providers.mjs',
  };
}

export async function probeAuditReleaseCycle(auditRepoReal) {
  if (!auditRepoReal) {
    return {
      detected: true,
      pinnedCall: 'audit_repo_missing',
      detail: '未定位到 Audit 仓库目录，按 fail-closed 判定解耦状态未核实',
      probeSource: '未检出 Audit 仓库',
    };
  }
  const subDirs = await listSubpackageNames(auditRepoReal);
  const methodCandidates = [
    'spec/methods/release-audit.json',
    ...subDirs.map(s => `packages/${s}/spec/methods/release-audit.json`),
  ];
  let checkedMethodCount = 0;
  let verifiedMethodSource = null;
  for (const rel of methodCandidates) {
    const methodDoc = await readJsonContainedSafe(auditRepoReal, rel);
    if (!methodDoc) continue;
    checkedMethodCount += 1;
    verifiedMethodSource = rel;
    const raw = JSON.stringify(methodDoc);
    const procExec = methodDoc?.maximumSideEffects?.processExecution;
    if ((raw.includes('verify-records') && raw.includes('release-skill')) || (procExec && procExec !== 'none')) {
      const pinMatch = /release-skill@([0-9A-Za-z._-]+):verify-records/.exec(raw);
      return {
        detected: true,
        pinnedCall: pinMatch ? `release-skill@${pinMatch[1]}:verify-records` : `processExecution:${procExec || 'verify-records'}`,
        detail: `检出 Audit release-audit 方法仍声明反向进程执行或 verify-records 耦合（${procExec || 'verify-records'}），与发布门禁消费形成双向耦合环`,
        probeSource: rel,
      };
    }
  }
  if (checkedMethodCount === 0) {
    return {
      detected: true,
      pinnedCall: 'release_audit_contract_missing',
      detail: 'Audit 仓库未检出 spec/methods/release-audit.json 方法合同，按 fail-closed 判定未完成单向解耦核实',
      probeSource: 'spec/methods/release-audit.json（缺失）',
    };
  }

  const receiptHelperCandidates = [
    'plugin-src/skills/skill-family-audit-release/scripts/release_receipts.py',
    ...subDirs.map(s => `packages/${s}/plugin-src/skills/skill-family-audit-release/scripts/release_receipts.py`),
    'generated/platforms/claude-code/skills/skill-family-audit-release-audit/scripts/release_receipts.py',
    ...subDirs.map(s => `packages/${s}/generated/platforms/claude-code/skills/skill-family-audit-release-audit/scripts/release_receipts.py`),
  ];
  for (const rel of receiptHelperCandidates) {
    const raw = await readTextContainedSafe(auditRepoReal, rel);
    if (raw) {
      return {
        detected: true,
        pinnedCall: 'release_receipts_bridge_present',
        detail: `检出残留反向桥接脚本 ${rel}`,
        probeSource: rel,
      };
    }
  }

  return {
    detected: false,
    pinnedCall: null,
    detail: '未检出 Audit 对 release-skill verify-records 的反向调用，单向解耦已成立',
    probeSource: `${verifiedMethodSource}（processExecution=none 且零 verify-records 反向调用）`,
  };
}
