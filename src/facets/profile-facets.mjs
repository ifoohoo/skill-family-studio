// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-027
// 方案 D 唯一事实源切面解析器：直接由 artifact-graph.config.yaml 的 profilePacks 纯函数派生 ProfileContext（零新增配置文件，零绝对路径）

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkProjectProfilePacks } from 'artifact-graph';
import {
  annotateProfileCompositionForStack,
  detectRepoTechSignals,
} from '../guided-workbench/profiles-stack.mjs';
import { sanitizeProfileCheckReport } from '../guided-workbench/shared.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';

export const STAGE_LABELS_SKILL_FAMILY = Object.freeze({
  verify: '测试与盲测',
  verifyExempt: '测试与验证',
  release: '试用与发布',
});

export const STAGE_LABELS_PROFILE = Object.freeze({
  verify: '测试与验证',
  release: '交付就绪',
});

function sanitizeGate(gate) {
  if (!gate || typeof gate !== 'object') return null;
  return {
    id: String(gate.id || '').trim(),
    title: String(gate.title || gate.id || '门禁核验').trim(),
    check: String(gate.check || '').trim(),
    blocking: gate.blocking !== false,
    ...(gate.stackApplicable === false ? { stackApplicable: false } : { stackApplicable: true }),
    ...(typeof gate.applicableNote === 'string' && gate.applicableNote.trim()
      ? { applicableNote: gate.applicableNote.trim() }
      : {}),
  };
}

function sanitizeConfigError(err) {
  if (!err || typeof err !== 'object') return null;
  return {
    code: String(err.code || 'PROFILE_CONFIG_ERROR').trim(),
    path: String(err.path || 'artifact-graph.config.yaml').trim(),
    message: String(err.message || '项目画像配置无效').trim().slice(0, 300),
  };
}

function extractEnabledConfigTypes(schema) {
  if (!schema || typeof schema !== 'object' || !schema.types || typeof schema.types !== 'object') {
    return [];
  }
  const out = [];
  for (const [k, def] of Object.entries(schema.types)) {
    if (Array.isArray(def?.paths) && def.paths.length > 0) {
      out.push(k);
    }
  }
  return out;
}

/**
 * 纯函数派生当前仓库的 ProfileContext（3 策略 + 1 配置异常态，2 套阶段标题）。
 * 严禁返回绝对路径或不存在的 Schema 字段。
 */
function resolveWorkspaceProfileContextCore({
  configStatus = 'ok',
  profileCheck = null,
  schema = null,
  repoSignals = null,
  hasWebUsabilityConfig = false,
} = {}) {
  const safeSignals = repoSignals && typeof repoSignals === 'object'
    ? {
        languages: Array.isArray(repoSignals.languages) ? [...repoSignals.languages] : [],
        hasJavaOrGlaf4: Boolean(repoSignals.hasJavaOrGlaf4),
        hasPython: Boolean(repoSignals.hasPython),
        pythonTestCount: Number(repoSignals.pythonTestCount || 0),
        hasJsTs: Boolean(repoSignals.hasJsTs),
        hasWebUi: Boolean(repoSignals.hasWebUi),
      }
    : null;

  if (configStatus === 'unconfigured') {
    return {
      exitGatePolicy: 'unconfigured',
      declaredSpecs: [],
      hasSkillFamilyPack: false,
      stageLabels: { verify: STAGE_LABELS_PROFILE.verify, release: STAGE_LABELS_PROFILE.release },
      verifyFacets: ['test-suite'],
      deliverFacets: ['unconfigured-subtitle'],
      exitGates: [],
      configErrors: [],
      enabledTypes: [],
      stackSignals: safeSignals,
    };
  }

  if (profileCheck && profileCheck.configExists === true && profileCheck.valid === false) {
    return {
      exitGatePolicy: 'profile-config-invalid',
      declaredSpecs: Array.isArray(profileCheck.declaredSpecs) ? [...profileCheck.declaredSpecs] : [],
      hasSkillFamilyPack: false,
      stageLabels: { verify: STAGE_LABELS_PROFILE.verify, release: STAGE_LABELS_PROFILE.release },
      verifyFacets: ['config-invalid-notice'],
      deliverFacets: ['config-invalid-notice'],
      exitGates: [],
      configErrors: (Array.isArray(profileCheck.errors) ? profileCheck.errors : [])
        .map(sanitizeConfigError)
        .filter(Boolean),
      enabledTypes: extractEnabledConfigTypes(schema),
      stackSignals: safeSignals,
    };
  }

  const declaredSpecs = Array.isArray(profileCheck?.declaredSpecs)
    ? profileCheck.declaredSpecs.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  const composedPackIds = Array.isArray(profileCheck?.composed?.packs)
    ? profileCheck.composed.packs.map(p => String(p?.id || p || '').trim()).filter(Boolean)
    : [];
  const isExplicitlyConfigured = Boolean(profileCheck?.configured);
  const hasSkillFamilyPack = (!isExplicitlyConfigured && declaredSpecs.length === 0)
    || declaredSpecs.some(s => s.startsWith('skill-family:'))
    || composedPackIds.some(id => id === 'skill-family' || id.startsWith('skill-family:'));

  const annotatedComposed = profileCheck?.composed
    ? annotateProfileCompositionForStack(profileCheck.composed, repoSignals)
    : null;
  const enabledTypes = extractEnabledConfigTypes(schema);
  const enabledSet = new Set(enabledTypes);
  const packNodeSet = new Set((annotatedComposed?.artifactNodes || []).map(n => n?.type).filter(Boolean));
  const hasEffectiveType = t => (enabledSet.size > 0 ? enabledSet.has(t) : packNodeSet.has(t));

  if (hasSkillFamilyPack) {
    return {
      exitGatePolicy: 'skill-family-three-truth',
      declaredSpecs,
      hasSkillFamilyPack: true,
      stageLabels: { verify: STAGE_LABELS_SKILL_FAMILY.verify, release: STAGE_LABELS_SKILL_FAMILY.release },
      verifyFacets: ['test-suite', 'e2e-specs', 'blind-eval', 'sample-trial', 'web-usability'],
      deliverFacets: ['daily-run', 'dual-track', 'release-gate', 'skillpack'],
      exitGates: (annotatedComposed?.exitGates || []).map(sanitizeGate).filter(Boolean),
      configErrors: [],
      enabledTypes,
      stackSignals: safeSignals,
    };
  }

  // 非技能族 Profile Pack（software-engineering / portfolio-governance / 官方自定义包如 course-development）
  const verifyFacets = ['profile-exit-gates'];
  if (hasEffectiveType('test') && (packNodeSet.size === 0 || packNodeSet.has('test'))) {
    verifyFacets.push('test-suite');
  }
  if (hasEffectiveType('e2e_test') && (packNodeSet.size === 0 || packNodeSet.has('e2e_test'))) {
    verifyFacets.push('e2e-specs');
  }
  if (hasWebUsabilityConfig) {
    verifyFacets.push('web-usability');
  }

  return {
    exitGatePolicy: 'profile-exit-gates',
    declaredSpecs,
    hasSkillFamilyPack: false,
    stageLabels: { verify: STAGE_LABELS_PROFILE.verify, release: STAGE_LABELS_PROFILE.release },
    verifyFacets,
    deliverFacets: ['profile-delivery-checklist'],
    exitGates: (annotatedComposed?.exitGates || []).map(sanitizeGate).filter(Boolean),
    configErrors: [],
    enabledTypes,
    stackSignals: safeSignals,
  };
}

export function resolveWorkspaceProfileContext(options = {}) {
  const locale = options?.locale ?? null;
  return projectA2Value(resolveWorkspaceProfileContextCore(options), locale);
}

/**
 * 服务端读取指定仓库的 profilePacks、技术栈信号并输出脱敏后的 ProfileContext。
 */
export async function inspectRepoProfileContext({
  repoReal,
  configStatus = 'ok',
  schema = null,
  locale = null,
} = {}) {
  if (!repoReal) {
    return resolveWorkspaceProfileContext({ configStatus, profileCheck: null, schema, repoSignals: null, locale });
  }
  const hasWebUsabilityConfig = existsSync(join(repoReal, 'web-usability.json'));
  const repoSignals = await detectRepoTechSignals(repoReal).catch(() => null);
  if (configStatus === 'unconfigured') {
    return resolveWorkspaceProfileContext({
      configStatus: 'unconfigured',
      profileCheck: null,
      schema: null,
      repoSignals,
      hasWebUsabilityConfig,
      locale,
    });
  }
  let profileCheck = null;
  try {
    const raw = await checkProjectProfilePacks(repoReal);
    profileCheck = sanitizeProfileCheckReport(raw, repoReal);
  } catch (err) {
    profileCheck = {
      configExists: existsSync(join(repoReal, 'artifact-graph.config.yaml')),
      configured: false,
      valid: false,
      declaredSpecs: [],
      errors: [{ code: 'PROFILE_CHECK_ERROR', path: 'artifact-graph.config.yaml', message: err?.message || '画像检查异常' }],
      warnings: [],
    };
  }
  return resolveWorkspaceProfileContext({
    configStatus,
    profileCheck,
    schema,
    repoSignals,
    hasWebUsabilityConfig,
    locale,
  });
}
