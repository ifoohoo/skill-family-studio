// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 文档三层标识、文件类别推断与基础状态文案纯函数（前后端同构，零 Node 内置依赖）。
 */

import { createTranslator, getLocale } from '../i18n.mjs';

function translatorFor(locale) {
  return createTranslator(locale && typeof locale === 'object' ? locale.locale : (locale ?? getLocale()));
}

const STATUS_LABELS_I18N = Object.freeze({
  active: 'semantics.enabled',
  approved: 'semantics.approved',
  verified: 'semantics.verified',
  verified_satisfied: 'semantics.verified_satisfied',
  traceability_locked: 'semantics.trace_lock',
  accepted: 'semantics.accepted',
  proposed: 'semantics.proposed',
  captured: 'semantics.captured',
  draft: 'semantics.draft',
  open: 'semantics.in_progress',
  in_progress: 'semantics.in_progress_sem_identity',
  running: 'semantics.running',
  reviewing: 'semantics.reviewing',
  todo: 'semantics.pending',
  planned: 'semantics.pending',
  pending: 'semantics.pending',
  pending_review: 'semantics.pending_review',
  needs_sync: 'semantics.pending_sync_update',
  changes_requested: 'semantics.changes_requested',
  done: 'semantics.completed',
  completed: 'semantics.completed',
  passed: 'semantics.completed',
  built: 'semantics.built',
  failed: 'semantics.failed',
  error: 'semantics.exec_error',
  blocked: 'semantics.blocked',
  skipped: 'semantics.skipped',
  explicitly_skipped: 'semantics.skipped',
  not_evaluated: 'semantics.not_evaluated',
  deprecated: 'semantics.deprecated',
  retired: 'semantics.deprecated',
  abandoned: 'semantics.deprecated',
  deferred: 'semantics.deferred',
  merged: 'semantics.merged',
  retained: 'semantics.retained',
  allocated: 'semantics.allocated',
  valid: 'semantics.record_complete',
  fresh: 'semantics.record_complete',
  none: 'semantics.no_record',
  empty: 'semantics.no_record',
  chain_broken: 'semantics.chain_broken',
  broken: 'semantics.chain_broken',
  stale_head: 'semantics.stale',
  stale: 'semantics.stale',
  drifted: 'semantics.stale',
  exited: 'semantics.exited',
  timed_out: 'semantics.timed_out',
  paused: 'semantics.paused',
  artifact_changed: 'semantics.artifact_changed',
  source_changed: 'semantics.source_changed',
});

const WELL_KNOWN_FILE_TITLE_I18N = Object.freeze({
  'file:agents.md': 'semantics.agent_collaboration_spec',
  'file:claude.md': 'semantics.collaboration',
  'file:readme.md': 'semantics.project_description_doc',
  'file:user-guide.md': 'semantics.user_user_manual',
  'file:changelog.md': 'semantics.version_record',
  'file:source-of-truth.md': 'semantics.description',
  'file:license': 'semantics.text_sem_identity',
  'file:notice': 'semantics.text_sem_identity_2',
  'file:package.json': 'semantics.project_config',
  'file:artifact-graph.config.yaml': 'semantics.artifact_trace_graph_config',
  'file:artifact-graph.config.yml': 'semantics.artifact_trace_graph_config',
  'file:plugin.json': 'semantics.list_config',
  'file:agent-methods.yaml': 'semantics.config_sem_identity',
  'file:agent-methods.yml': 'semantics.config_sem_identity',
  'file:public-release.json': 'semantics.develop_config',
  'file:profile.json': 'semantics.project_profile_config',
  'file:project.yaml': 'semantics.project_profile_config',
  'file:mkdocs.yml': 'semantics.doc_nav_config',
  'file:site-coverage-lock.json': 'semantics.doc_coverage_lock',
  'file:traceability-version-lock.json': 'semantics.artifact_code_version_lock',
  'file:portfolio-allocations.json': 'semantics.project_requirement_allocation_list',
  'file:upstream-bindings.json': 'semantics.upstream_binding_list',
  'file:sft-test-plan.json': 'semantics.test_acceptance_design',
  'file:sft-runs.json': 'semantics.automated_measured_receipt',
  'file:latest-test-evidence.json': 'semantics.test_row',
  'file:lifecycle-ecosystem.registry.json': 'semantics.ecosystem_expansion',
  'file:pnpm-lock.yaml': 'semantics.version_lock_file',
  'file:pnpm-workspace.yaml': 'semantics.config_sem_identity_2',
  'file:skill-family.identity-record.json': 'semantics.project',
  'file:skill-family.managed-file-lock.json': 'semantics.managed_file_lock_config',
  'file:skill-family.migration.json': 'semantics.project_record',
  'file:skill-family.project-manifest.json': 'semantics.project_list_config',
  'file:skill-family.release-integration.json': 'semantics.release_config',
});

const WELL_KNOWN_FILE_KIND_I18N = Object.freeze({
  'file:agents.md': 'semantics.spec_doc',
  'file:claude.md': 'semantics.spec_doc',
  'file:readme.md': 'semantics.description_doc',
  'file:user-guide.md': 'semantics.description_doc',
  'file:changelog.md': 'semantics.description_doc',
  'file:source-of-truth.md': 'semantics.spec_doc',
  'file:license': 'semantics.spec_doc',
  'file:notice': 'semantics.spec_doc',
  'file:package.json': 'semantics.config',
  'file:artifact-graph.config.yaml': 'semantics.config',
  'file:artifact-graph.config.yml': 'semantics.config',
  'file:plugin.json': 'semantics.config',
  'file:agent-methods.yaml': 'semantics.config',
  'file:agent-methods.yml': 'semantics.config',
  'file:public-release.json': 'semantics.config',
  'file:profile.json': 'semantics.config',
  'file:project.yaml': 'semantics.config',
  'file:mkdocs.yml': 'semantics.config',
  'file:site-coverage-lock.json': 'semantics.config',
  'file:traceability-version-lock.json': 'semantics.config',
  'file:portfolio-allocations.json': 'semantics.ledger',
  'file:upstream-bindings.json': 'semantics.ledger',
  'file:sft-test-plan.json': 'semantics.verify_design',
  'file:sft-runs.json': 'semantics.measured_receipt',
  'file:latest-test-evidence.json': 'semantics.measured_receipt',
  'file:lifecycle-ecosystem.registry.json': 'semantics.config',
  'file:pnpm-lock.yaml': 'semantics.config',
  'file:pnpm-workspace.yaml': 'semantics.config',
  'file:skill-family.identity-record.json': 'semantics.config',
  'file:skill-family.managed-file-lock.json': 'semantics.config',
  'file:skill-family.migration.json': 'semantics.config',
  'file:skill-family.project-manifest.json': 'semantics.config',
  'file:skill-family.release-integration.json': 'semantics.config',
});

const LEADING_MACHINE_ID_RE = /^(?:REQ-[A-Za-z0-9_-]+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_.-]+|CHG-[A-Za-z0-9_-]+|STU\d+|FEAT-?\d+|S-\d+|LC-\d+|PLAN-[A-Za-z0-9_.-]+|TC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|ADR-[A-Za-z0-9_-]+|CRIT-?\d+|RUN-?\d+)\s*(?:[:：\-—|]\s*|\s+(?=[\u4e00-\u9fff]))/i;

const LEADING_MACHINE_ID_RANGE_RE = /^(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN|STU|FEAT|S|LC|CRIT|RUN)[-A-Za-z0-9_.]*\s*(?:\u81f3|\u5230|~|～|-|—)\s*(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN|STU|FEAT|S|LC|CRIT|RUN)[-A-Za-z0-9_.]*(?:\s*[:：\-—|]\s*|\s*(?=[\u4e00-\u9fff]))/i;

const LEADING_ORPHAN_MACHINE_RANGE_RE = /^(?:\u81f3|\u5230|~|～|—|-)\s*(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN|STU|FEAT|S|LC|CRIT|RUN)[-A-Za-z0-9_.]*(?:\s*[:：\-—|]\s*|\s*(?=[\u4e00-\u9fff])|$)/i;

const BARE_MACHINE_ID_RE = /^(?:(?:REQ-[A-Za-z0-9_-]+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_.-]+|CHG-[A-Za-z0-9_-]+|STU\d+|FEAT-?\d+|S-\d+|LC-\d+|PLAN-[A-Za-z0-9_.-]+|TC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|ADR-[A-Za-z0-9_-]+|CRIT-?\d+|RUN-?\d+|case-[a-z0-9_-]+|rel-[a-z0-9_-]+)|(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN|STU|FEAT|S|LC|CRIT|RUN)[-A-Za-z0-9_.]*\s*(?:\u81f3|\u5230|~|～|-|—)\s*(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN|STU|FEAT|S|LC|CRIT|RUN)[-A-Za-z0-9_.]*)$/i;

const TRAILING_PAREN_MACHINE_ID_RE = /\s*[（(]\s*(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN)-[A-Za-z0-9_.-]+[^）)]*[）)]\s*$/i;

export function formatHumanStatus(rawStatus, locale = null) {
  const raw = String(rawStatus ?? '').trim();
  if (!raw) return '';
  const exactKey = STATUS_LABELS_I18N[raw] || STATUS_LABELS_I18N[raw.toLowerCase()];
  if (exactKey) return translatorFor(locale).t(exactKey);
  return raw.replace(/\u00b7/g, ' | ');
}

export function stripLeadingMachineIdPrefix(rawTitle = '') {
  let text = String(rawTitle ?? '').replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (BARE_MACHINE_ID_RE.test(text)) return '';
  for (let i = 0; i < 2; i++) {
    const next = text
      .replace(LEADING_MACHINE_ID_RANGE_RE, '')
      .replace(LEADING_ORPHAN_MACHINE_RANGE_RE, '')
      .replace(LEADING_MACHINE_ID_RE, '')
      .trim();
    if (!next) return '';
    if (next === text) break;
    if (BARE_MACHINE_ID_RE.test(next)) return '';
    text = next;
  }
  for (let i = 0; i < 2; i++) {
    const strippedTail = text.replace(TRAILING_PAREN_MACHINE_ID_RE, '').trim();
    if (!strippedTail || strippedTail === text) break;
    text = strippedTail;
  }
  return BARE_MACHINE_ID_RE.test(text) ? '' : text;
}

export function splitPathParts(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const segs = norm.split('/').filter(Boolean);
  const baseName = segs[segs.length - 1] || '';
  const dirPath = segs.length > 1 ? segs.slice(0, -1).join('/') : '';
  const dotIdx = baseName.lastIndexOf('.');
  const ext = dotIdx > 0 ? baseName.slice(dotIdx).toLowerCase() : '';
  const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  return { norm, segs, baseName, dirPath, ext, stem };
}

export function inferFileKindAndModuleArea(relPath = '', locale = null) {
  const { norm, baseName, ext } = splitPathParts(relPath);
  const lower = norm.toLowerCase();
  const lowerBase = baseName.toLowerCase();
  const t = translatorFor(locale).t;

  if (lowerBase.startsWith('pnpm-') && (lowerBase.endsWith('.yaml') || lowerBase.endsWith('.yml'))) {
    return {
      kindLabel: t('semantics.config'),
      moduleArea: t('semantics.release_config_sem_identity'),
      isCodeFile: false,
    };
  }

  if (WELL_KNOWN_FILE_KIND_I18N['file:' + lowerBase]) {
    const kindKey = WELL_KNOWN_FILE_KIND_I18N['file:' + lowerBase];
    return {
      kindLabel: t(kindKey),
      moduleArea: kindKey === 'semantics.config' ? t('semantics.release_config_sem_identity') : t('semantics.description_spec_doc'),
      isCodeFile: false,
    };
  }
  if (lowerBase === 'skill.md' || lower.includes('/skills/') || lower.startsWith('skills/')) {
    return { kindLabel: t('semantics.skill'), moduleArea: t('semantics.skill_sem_identity'), isCodeFile: false };
  }
  if (lower.includes('artifacts/requirements/') || /^req-/i.test(baseName)) {
    return { kindLabel: t('semantics.requirement_item'), moduleArea: t('semantics.requirement_ledger'), isCodeFile: false };
  }
  if (lower.includes('artifacts/stories/') || lower.includes('artifacts/user-stories/') || /^us-/i.test(baseName)) {
    return { kindLabel: t('semantics.user_story'), moduleArea: t('semantics.user_story'), isCodeFile: false };
  }
  if (lower.includes('artifacts/features/') || /^stu\d+/i.test(baseName) || /^feat-/i.test(baseName)) {
    return { kindLabel: t('semantics.feature'), moduleArea: t('semantics.feature_define'), isCodeFile: false };
  }
  if (lower.includes('artifacts/scenarios/') || lower.includes('artifacts/e2e/') || /^(?:s-\d+|e2e-)/i.test(baseName)) {
    return { kindLabel: t('semantics.scenario'), moduleArea: t('semantics.scenario_sem_identity'), isCodeFile: false };
  }
  if (lower.includes('artifacts/specs/') || lower.includes('artifacts/plans/') || lower.startsWith('plans/') || /^(?:spec-|plan-)/i.test(baseName)) {
    return { kindLabel: t('semantics.spec'), moduleArea: t('semantics.spec_sem_identity'), isCodeFile: false };
  }
  if (lower.includes('artifacts/design/') || lower.includes('artifacts/architecture/') || lower.includes('artifacts/domain/') || /^adr-/i.test(baseName)) {
    return { kindLabel: t('semantics.design'), moduleArea: t('semantics.design_sem_identity'), isCodeFile: false };
  }
  if (['.xlsx', '.xls', '.csv', '.tsv'].includes(ext)) {
    return { kindLabel: t('semantics.data_table'), moduleArea: t('semantics.business_data_table'), isCodeFile: false };
  }
  if (['.html', '.htm'].includes(ext)) {
    return {
      kindLabel: lower.includes('prototype') || lower.includes('/ui/') ? t('semantics.ui_view') : t('semantics.report'),
      moduleArea: t('semantics.workbench_ui_component'),
      isCodeFile: lower.includes('/ui/'),
    };
  }
  if (/(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$/i.test(norm)) {
    return { kindLabel: t('semantics.verify'), moduleArea: t('semantics.automated_verify'), isCodeFile: true };
  }
  if (lower.includes('/ui/') || ext === '.css') {
    return { kindLabel: t('semantics.ui_component'), moduleArea: t('semantics.workbench_ui_component'), isCodeFile: true };
  }
  if (['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.go', '.rs', '.java'].includes(ext)) {
    return { kindLabel: t('semantics.implements'), moduleArea: t('semantics.implementation'), isCodeFile: true };
  }
  if (['.json', '.yaml', '.yml', '.toml'].includes(ext)) {
    return { kindLabel: t('semantics.config'), moduleArea: t('semantics.release_config_sem_identity'), isCodeFile: false };
  }
  if (['.md', '.mdx', '.txt'].includes(ext)) {
    return { kindLabel: t('semantics.spec_doc'), moduleArea: t('semantics.description_spec_doc'), isCodeFile: false };
  }
  return { kindLabel: t('semantics.project_file'), moduleArea: t('semantics.implementation'), isCodeFile: Boolean(ext) };
}

const ARTIFACT_SUB_GROUP_I18N = Object.freeze({
  requirements: 'semantics.artifact_requirement',
  requirement: 'semantics.artifact_requirement',
  stories: 'semantics.artifact_user_story',
  story: 'semantics.artifact_user_story',
  'user-stories': 'semantics.artifact_user_story',
  prd: 'semantics.artifact_feature',
  features: 'semantics.artifact_feature_sem_identity',
  feature: 'semantics.artifact_feature_sem_identity',
  scenarios: 'semantics.artifact_scenario_acceptance',
  scenario: 'semantics.artifact_scenario_acceptance',
  design: 'semantics.artifact_design',
  designs: 'semantics.artifact_design',
  architecture: 'semantics.artifact_design',
  specs: 'semantics.artifact_row_spec',
  spec: 'semantics.artifact_row_spec',
  plans: 'semantics.artifact_row_spec',
  contracts: 'semantics.artifact_api_contract',
  contract: 'semantics.artifact_api_contract',
  tests: 'semantics.artifact_verifies',
  test: 'semantics.artifact_verifies',
  e2e: 'semantics.artifact_verifies',
  reviews: 'semantics.artifact_review_record',
  decisions: 'semantics.artifact',
  domain: 'semantics.artifact_model',
  'domain-models': 'semantics.artifact_model',
  skills: 'semantics.artifact_skill_define',
  'test-plans': 'semantics.artifact_test_design',
  traces: 'semantics.artifact_trace_baseline',
});

const WORKSPACE_SOURCE_DIRS = new Set([
  'src', 'bin', 'lib', 'packages', 'skills', 'scripts', 'apps', 'scenes',
  'test', 'tests', '__tests__',
]);

const WORKSPACE_CODE_EXTS = new Set([
  '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.bash', '.zsh',
  '.ps1', '.bat', '.cmd', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.cc',
  '.cpp', '.h', '.hpp', '.cs', '.php', '.rb', '.swift', '.scala', '.css',
  '.scss', '.less', '.vue', '.svelte', '.sql',
]);

const WORKSPACE_CONFIG_EXTS = new Set([
  '.json', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg', '.xml',
  '.properties', '.lock',
]);

const WORKSPACE_CONFIG_NAMES = new Set([
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'artifact-graph.config.yaml', 'artifact-graph.config.yml', 'tsconfig.json',
  'jsconfig.json', 'dockerfile', 'makefile', '.gitignore', '.npmrc',
  '.editorconfig', 'plugin.json', 'public-release.json', 'profile.json',
  'project.yaml', 'mkdocs.yml', 'agent-methods.yaml', 'agent-methods.yml',
  'skill-family.project-manifest.json', 'skill-family.identity-record.json',
]);

const WORKSPACE_TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__)\//i;
const WORKSPACE_TEST_FILE_RE = /\.(?:test|spec)\.[a-z0-9]+$/i;

export function classifyWorkspaceFileGroup(relPath = '', { separateTestAndConfig = false, locale = null } = {}) {
  const { norm, segs, baseName, ext } = splitPathParts(relPath);
  const lowerBase = baseName.toLowerCase();
  const topDir = String(segs[0] || '').toLowerCase();
  const t = translatorFor(locale).t;
  if (topDir === 'artifacts') {
    const sub = String(segs[1] || '').toLowerCase();
    if (ARTIFACT_SUB_GROUP_I18N[sub]) return t(ARTIFACT_SUB_GROUP_I18N[sub]);
    return t('semantics.artifact_graph_baseline');
  }
  const isTest = WORKSPACE_TEST_PATH_RE.test(norm) || WORKSPACE_TEST_FILE_RE.test(baseName);
  if (separateTestAndConfig) {
    if (isTest) return t('semantics.test_verify');
    if (WORKSPACE_CONFIG_EXTS.has(ext) || WORKSPACE_CONFIG_NAMES.has(lowerBase)) return t('semantics.graph_config');
    if (WORKSPACE_SOURCE_DIRS.has(topDir) || WORKSPACE_CODE_EXTS.has(ext)) return t('semantics.source_skill_implementation');
    return t('semantics.description_file');
  }
  if (isTest || WORKSPACE_SOURCE_DIRS.has(topDir) || WORKSPACE_CODE_EXTS.has(ext)) {
    return t('semantics.source_skill_implementation');
  }
  return t('semantics.description_file');
}

export function describeDocumentIdentity(relPath = '', rawTitle = '', locale = null) {
  const { norm, segs, baseName, ext, stem } = splitPathParts(relPath);
  const lowerBase = baseName.toLowerCase();
  const meta = inferFileKindAndModuleArea(norm, locale);
  const cleanedRaw = stripLeadingMachineIdPrefix(rawTitle);
  const t = translatorFor(locale).t;

  const isMeaningfulProseTitle = Boolean(
    cleanedRaw
    && cleanedRaw.toLowerCase() !== lowerBase
    && cleanedRaw.toLowerCase() !== stem.toLowerCase()
    && cleanedRaw.toLowerCase() !== norm.toLowerCase()
    && !BARE_MACHINE_ID_RE.test(cleanedRaw),
  );

  if (isMeaningfulProseTitle) {
    return {
      title: cleanedRaw,
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: meta.kindLabel,
      baseName,
    };
  }

  if (lowerBase === 'skill.md') {
    const parentSkill = segs.length >= 2 ? segs[segs.length - 2] : '';
    return {
      title: parentSkill && !/^skills?$/i.test(parentSkill) ? t('semantics.parentskill_skill', { parent_skill: parentSkill }) : t('semantics.skill_description'),
      isCodeFileName: false,
      moduleArea: t('semantics.skill_sem_identity'),
      kindLabel: t('semantics.skill'),
      baseName,
    };
  }

  if (WELL_KNOWN_FILE_KIND_I18N['file:' + lowerBase]) {
    return {
      title: t(WELL_KNOWN_FILE_TITLE_I18N['file:' + lowerBase]),
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: t(WELL_KNOWN_FILE_KIND_I18N['file:' + lowerBase]),
      baseName,
    };
  }

  if (lowerBase.startsWith('pnpm-') && (lowerBase.endsWith('.yaml') || lowerBase.endsWith('.yml'))) {
    return {
      title: lowerBase.includes('lock') ? t('semantics.version_lock_file') : t('semantics.config_sem_identity_2'),
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: t('semantics.config'),
      baseName,
    };
  }

  if (meta.isCodeFile) {
    return {
      title: baseName || cleanedRaw || norm || t('semantics.unnamed'),
      isCodeFileName: true,
      moduleArea: meta.moduleArea,
      kindLabel: meta.kindLabel,
      baseName,
    };
  }

  if (cleanedRaw && !BARE_MACHINE_ID_RE.test(cleanedRaw)) {
    return {
      title: cleanedRaw,
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: meta.kindLabel,
      baseName,
    };
  }

  const fallbackName = (ext === '.md' || ext === '.mdx') && stem ? stem : (baseName || cleanedRaw || norm || t('semantics.unnamed_doc'));
  return {
    title: stripLeadingMachineIdPrefix(fallbackName) || fallbackName,
    isCodeFileName: meta.isCodeFile,
    moduleArea: meta.moduleArea,
    kindLabel: meta.kindLabel,
    baseName,
  };
}

export function humanizeDocumentBaseTitle(relPath = '', rawTitle = '', locale = null) {
  return describeDocumentIdentity(relPath, rawTitle, locale).title;
}
