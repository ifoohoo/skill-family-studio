// @feature STU008
// @scenario S-013
// 模板向导目录列举、零落盘预演与受控脚手架落盘执行模块。

import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { digestDocument } from 'skill-family-contracts';
import {
  KIT_VERSION,
  bundledProfilesRoot,
  describeSkeletonFiles,
  listLicensingProfiles,
  normalizeSkeletonInputs,
  runCoreCheck,
  runRelock,
  scaffoldTarget,
} from 'skill-family-engineering-kit';
import { digestBytes, writeFileAtomic } from 'skill-family-harness-node';
import { HUB_STARTER_BLUEPRINT_TEMPLATES } from './blueprints.mjs';
import { buildOverlayFiles } from './overlays.mjs';
import { computeSafeAllowedParentRoots, httpErr, normalizeSafeSingleLineName } from './shared.mjs';
import {
  executeSoftwareTemplateScaffold,
  isSoftwareStarterTemplateId,
  listSoftwareStarterTemplates,
  previewSoftwareTemplateScaffold,
} from './software-scaffolds.mjs';
import { resolveWizardTargetLocation } from './target-location.mjs';

export async function listStudioWizardCatalog({ root = '.', allowedRoots = [] } = {}) {
  const profilesRoot = bundledProfilesRoot();
  const rawProfiles = await listLicensingProfiles(profilesRoot);
  const { wsReal, allowedParentReals } = await computeSafeAllowedParentRoots(root, allowedRoots);
  const parentAllowed = allowedParentReals.includes(path.dirname(wsReal));

  return {
    ok: true,
    foundationVersion: KIT_VERSION,
    defaultParentDir: parentAllowed ? '..' : '.',
    templates: HUB_STARTER_BLUEPRINT_TEMPLATES.map(t => ({
      id: t.id,
      title: t.title,
      badge: t.badge,
      recommendedFor: t.recommendedFor,
      summary: t.summary,
      hasBlueprint: t.hasBlueprint,
    })),
    softwareTemplates: listSoftwareStarterTemplates(),
    licensingProfiles: rawProfiles.map(p => ({
      key: `${p.id}/${p.variant}`,
      id: p.id,
      variant: p.variant,
      spdx: p.spdx,
      authors: p.authors,
      label: `${p.id}${p.variant !== 'default' ? ` (${p.variant})` : ''} | ${p.spdx}`,
    })),
  };
}

export async function previewStudioTemplateScaffold({
  workspaceRoot = '.',
  parentDir = '..',
  projectId,
  projectName,
  templateKind = null,
  templateId = 'triage-validate-review-hitl',
  profileId = 'generic',
  licensingProfile = 'open-source',
  licensingVariant = 'default',
  seedArtifactGraph = true,
  initGitRepo = true,
  allowedRoots = [],
} = {}) {
  if (templateKind === 'software' || isSoftwareStarterTemplateId(templateId)) {
    const sw = await previewSoftwareTemplateScaffold({
      workspaceRoot,
      parentDir,
      projectId,
      projectName,
      templateId,
      seedArtifactGraph,
      initGitRepo,
      allowedRoots,
    });
    const { _sourceFiles: _omitSrc, _location: _omitLoc, ...publicPreview } = sw;
    return publicPreview;
  }
  const template = HUB_STARTER_BLUEPRINT_TEMPLATES.find(t => t.id === templateId);
  if (!template) {
    throw httpErr(400, 'UNKNOWN_WIZARD_TEMPLATE', `未知的起步模板标识：${String(templateId)}`);
  }

  const location = await resolveWizardTargetLocation({
    workspaceRoot,
    parentDir,
    projectId,
    allowedRoots,
  });

  const safeProjectName = normalizeSafeSingleLineName(projectName, String(projectId).trim());

  let normalized;
  let skeleton;
  try {
    normalized = normalizeSkeletonInputs({
      projectId: String(projectId).trim(),
      projectName: safeProjectName,
      profileId,
      licensingProfile,
      licensingVariant,
      rootBasename: location.workspaceDirName,
    });
    skeleton = await describeSkeletonFiles({
      ...normalized,
      profilesRoot: bundledProfilesRoot(),
    });
  } catch (err) {
    throw httpErr(400, err?.code || 'INVALID_SKELETON_INPUTS', err?.message || '脚手架参数校验未通过。');
  }

  const { overlays, blueprintDigestSha256 } = buildOverlayFiles({
    projectId: normalized.projectId,
    projectName: normalized.projectName,
    profileId: normalized.profileId,
    template,
    seedArtifactGraph: seedArtifactGraph !== false,
  });

  const overlayPathSet = new Set(overlays.map(o => o.path));
  const combinedFiles = [
    ...skeleton.files
      .filter(f => !overlayPathSet.has(f.path))
      .map(f => ({
        path: f.path,
        fileClass: f.fileClass,
        source: 'foundation-scaffold',
        sha256: digestBytes(Buffer.from(f.content, 'utf8')),
        bytes: Buffer.byteLength(f.content, 'utf8'),
      })),
    ...overlays.map(o => ({
      path: o.path,
      fileClass: o.fileClass,
      source: 'hub-template-overlay',
      sha256: digestBytes(Buffer.from(o.content, 'utf8')),
      bytes: Buffer.byteLength(o.content, 'utf8'),
    })),
  ];

  const planDigest = digestDocument({
    schemaVersion: 1,
    kind: 'skill-family-studio.wizard-scaffold-plan',
    foundationVersion: KIT_VERSION,
    project: normalized,
    templateId: template.id,
    seedArtifactGraph: seedArtifactGraph !== false,
    targetDisplayPath: location.portableDisplayPath,
    blueprintDigestSha256,
    files: combinedFiles.map(f => ({ path: f.path, fileClass: f.fileClass, sha256: f.sha256 })),
  });

  const repositoryConventions = {
    workspaceDirName: location.workspaceDirName,
    privateWorkspaceRepo: `<owner>/${location.workspaceDirName}`,
    publicMirrorRepo: `<owner>/${normalized.projectId}`,
  };

  return {
    ok: true,
    foundationVersion: KIT_VERSION,
    project: normalized,
    workspaceDirName: location.workspaceDirName,
    repositoryConventions,
    template: {
      id: template.id,
      title: template.title,
      hasBlueprint: template.hasBlueprint,
      blueprintDigestSha256,
    },
    seedArtifactGraph: seedArtifactGraph !== false,
    target: {
      displayPath: location.portableDisplayPath,
      workspaceDirName: location.workspaceDirName,
      state: location.targetState,
      existingEntryCount: location.existingEntryCount,
      ready: location.targetReady,
    },
    counts: {
      totalFiles: combinedFiles.length,
      foundationManaged: combinedFiles.filter(f => f.fileClass === 'managed').length,
      handwritten: combinedFiles.filter(f => f.fileClass === 'handwritten').length,
      overlayFiles: overlays.length,
    },
    planDigest,
    files: combinedFiles,
  };
}

export async function executeStudioTemplateScaffold({
  workspaceRoot = '.',
  parentDir = '..',
  projectId,
  projectName,
  templateKind = null,
  templateId = 'triage-validate-review-hitl',
  profileId = 'generic',
  licensingProfile = 'open-source',
  licensingVariant = 'default',
  seedArtifactGraph = true,
  initGitRepo = true,
  expectedPlanDigest,
  hitlConfirmed = false,
  allowedRoots = [],
} = {}) {
  if (templateKind === 'software' || isSoftwareStarterTemplateId(templateId)) {
    return executeSoftwareTemplateScaffold({
      workspaceRoot,
      parentDir,
      projectId,
      projectName,
      templateId,
      seedArtifactGraph,
      initGitRepo,
      expectedPlanDigest,
      hitlConfirmed,
      allowedRoots,
    });
  }
  if (hitlConfirmed !== true) {
    throw httpErr(400, 'HITL_CONFIRMATION_REQUIRED', '缺少人工显式确认（hitlConfirmed: true），已拒绝在磁盘创建项目。');
  }
  if (typeof expectedPlanDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectedPlanDigest.trim())) {
    throw httpErr(400, 'PLAN_DIGEST_REQUIRED', '缺少有效的 64 位十六进制 expectedPlanDigest 预演摘要。');
  }

  const preview = await previewStudioTemplateScaffold({
    workspaceRoot,
    parentDir,
    projectId,
    projectName,
    templateId,
    profileId,
    licensingProfile,
    licensingVariant,
    seedArtifactGraph,
    allowedRoots,
  });

  if (preview.planDigest !== expectedPlanDigest.trim()) {
    throw httpErr(
      409,
      'PLAN_DIGEST_MISMATCH',
      '当前提交参数对应的写集摘要与已确认的 expectedPlanDigest 不一致，请重新预演后再确认执行。',
    );
  }

  const location = await resolveWizardTargetLocation({
    workspaceRoot,
    parentDir,
    projectId: preview.project.projectId,
    allowedRoots,
  });
  if (!location.targetReady) {
    throw httpErr(
      409,
      'TARGET_NOT_EMPTY',
      `目标路径不可创建骨架（当前状态：${location.targetState}，已有条目 ${location.existingEntryCount} 个）；脚手架严格只写入空目录，未改动任何现有文件。`,
    );
  }

  const template = HUB_STARTER_BLUEPRINT_TEMPLATES.find(t => t.id === templateId);
  const scaffoldResult = await scaffoldTarget({
    root: location.targetAbs,
    projectId: preview.project.projectId,
    projectName: preview.project.projectName,
    profileId: preview.project.profileId,
    licensingProfile: preview.project.licensingProfile,
    licensingVariant: preview.project.licensingVariant,
    profilesRoot: bundledProfilesRoot(),
  });

  const targetReal = await realpath(location.targetAbs);
  const { overlays, blueprintDigestSha256 } = buildOverlayFiles({
    projectId: preview.project.projectId,
    projectName: preview.project.projectName,
    profileId: preview.project.profileId,
    template,
    seedArtifactGraph: seedArtifactGraph !== false,
  });

  for (const ov of overlays) {
    await writeFileAtomic(targetReal, ov.path, ov.content);
  }

  let relockReport = null;
  if (overlays.some(ov => ov.requiresRelock)) {
    relockReport = await runRelock({ root: targetReal });
  }

  const coreCheck = await runCoreCheck({ root: targetReal, allowGitSpawn: false });
  if (!coreCheck.ok) {
    throw httpErr(
      500,
      'SCAFFOLD_CORE_CHECK_FAILED',
      `新建项目未通过 Foundation 闭世界门禁核验：${coreCheck.findings.map(f => f.kind).join(', ')}`,
    );
  }

  return {
    ok: true,
    foundationVersion: KIT_VERSION,
    project: preview.project,
    workspaceDirName: location.workspaceDirName,
    repositoryConventions: preview.repositoryConventions,
    templateId: template.id,
    seedArtifactGraph: seedArtifactGraph !== false,
    blueprintDigestSha256,
    planDigest: preview.planDigest,
    targetReal,
    targetDisplayPath: location.portableDisplayPath,
    scaffoldClosureDigest: scaffoldResult.closure?.digest || null,
    relockVersion: relockReport?.lock?.lockVersion ?? 1,
    coreCheckOk: true,
    writtenFileCount: preview.counts.totalFiles,
  };
}
