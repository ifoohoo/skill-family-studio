// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 阶段②多制品草案原子落盘与单需求一键拆解装配

import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { cleanString } from '../review-state.mjs';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { existsNonSymlink, makeHttpError, readJsonSafeContained } from './shared.mjs';
import { refreshRepoVersionLockIfPresent } from './mutations.mjs';
import { buildMultiArtifactDraftPreview, inspectRepoArtifactMeta } from './downstream-preview.mjs';
import { allocateNextArtifactIdForType } from './downstream-render.mjs';

export { allocateNextArtifactIdForType, buildMultiArtifactDraftPreview, inspectRepoArtifactMeta };

/**
 * 将确认后的多制品草案（阶段①对话草案或阶段②下游拆解）原子写盘、同步配额清单并刷新版本锁。
 */
export async function applyMultiArtifactDraft({
  repoRecord,
  writable = true,
  draftFilesOverlayDir = null,
  draft = {},
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const preview = await buildMultiArtifactDraftPreview({
    repoRecord,
    draftFilesOverlayDir,
    draft,
    extraSecrets,
    homeDir,
    runtimeBaseDir,
  });

  if (!writable) {
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未写入任何文件；已生成多制品及双向关联变更预览供复制转交。',
      preview,
    };
  }

  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const writeTargetRoot = overlayReal || repoReal;

  for (const fileItem of preview.files) {
    await assertSafePathWithinBase(writeTargetRoot, join(writeTargetRoot, fileItem.path));
    await mkdir(dirname(join(writeTargetRoot, fileItem.path)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, fileItem.path, fileItem.markdown);
  }

  const portRel = 'artifacts/portfolio-allocations.json';
  const hasOverlayPort = overlayReal ? await existsNonSymlink(join(overlayReal, portRel)) : false;
  const hasRepoPort = await existsNonSymlink(join(repoReal, portRel));
  if (hasOverlayPort || hasRepoPort) {
    const portDoc = await readJsonSafeContained(hasOverlayPort ? overlayReal : repoReal, portRel);
    if (portDoc && Array.isArray(portDoc.items)) {
      let portChanged = false;
      const newCreated = preview.files.filter(f => f.action === 'create');
      for (const nf of newCreated) {
        if (nf.type === 'requirement') {
          if (!portDoc.items.some(it => it?.sourceUid === nf.uid)) {
            const sourceDigest = `sha256:${createHash('sha256').update(nf.markdown, 'utf8').digest('hex')}`;
            portDoc.items.push({
              sourceUid: nf.uid,
              sourcePath: nf.path,
              sourceDigest,
              title: nf.title,
              disposition: 'retained',
              dispositionNote: '通过工作台新建',
              mergedInto: null,
              remainingScope: [],
              allocations: [],
            });
            portChanged = true;
          }
          continue;
        }
        for (const patch of preview.files.filter(f => f.action === 'update_links' && f.type === 'requirement')) {
          const item = portDoc.items.find(it => it?.sourceUid === patch.uid);
          if (item) {
            if (!Array.isArray(item.allocations)) item.allocations = [];
            if (!item.allocations.some(a => a?.targetUid === nf.uid)) {
              item.allocations.push({
                targetRepo: repoRecord.id,
                targetRepoName: repoRecord.name,
                targetUid: nf.uid,
                targetCode: nf.id,
                targetPath: nf.path,
                targetTitle: nf.title,
                targetTypeLabel: nf.typeLabel,
              });
              item.disposition = 'allocated';
              portChanged = true;
            }
          }
        }
      }
      if (portChanged) {
        await mkdir(dirname(join(writeTargetRoot, portRel)), { recursive: true });
        await writeFileAtomic(writeTargetRoot, portRel, `${JSON.stringify(portDoc, null, 2)}\n`);
      }
    }
  }

  let versionLockRefreshed = false;
  if (!overlayReal) {
    const createdPaths = preview.files.filter(f => f.action === 'create').map(f => f.path).filter(Boolean);
    versionLockRefreshed = await refreshRepoVersionLockIfPresent(writeTargetRoot, { writtenRelPaths: createdPaths });
  }

  return {
    ok: true,
    writtenToDraftOverlay: Boolean(overlayReal),
    created: preview.files.filter(f => f.action === 'create').map(({ markdown: _m, ...rest }) => rest),
    updatedLinks: preview.files.filter(f => f.action === 'update_links').map(({ markdown: _m, ...rest }) => rest),
    versionLockRefreshed,
    validationIssues: preview.validationIssues,
    totalGraphIssues: preview.totalGraphIssues,
  };
}

/**
 * 为单条需求构建下游四联拆解草案（user_story -> feature -> scenario -> decision）。
 */
export async function buildRequirementDecomposeDraft({
  repoRecord,
  requirementItem,
  draftFilesOverlayDir = null,
  includeTypes = ['user_story', 'feature', 'scenario', 'decision'],
  linkDesignIds = [],
  initialStatus = null,
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  if (!requirementItem?.id) {
    throw makeHttpError(400, '缺少目标需求条目详情。', 'MISSING_REQUIREMENT');
  }
  const meta = await inspectRepoArtifactMeta({ repoRecord, draftFilesOverlayDir });
  if (!meta.configured) {
    throw makeHttpError(400, '当前目录未配置 artifact-graph.config.yaml，请先初始化制品图谱配置。', 'REPO_UNCONFIGURED');
  }

  const reqTitle = cleanString(requirementItem.title, 200) || requirementItem.id;
  const reqOutcome = cleanString(requirementItem.expectedOutcome || requirementItem.summary, 600);
  const reqContext = cleanString(requirementItem.problemContext, 600);
  const openQs = Array.isArray(requirementItem.openQuestions) ? requirementItem.openQuestions : [];

  const designCandidates = Array.isArray(linkDesignIds) && linkDesignIds.length > 0
    ? linkDesignIds
    : (meta.existingArtifactsByType?.design || []).slice(0, 1).map(d => d.id);

  const wanted = Array.isArray(includeTypes) && includeTypes.length > 0
    ? includeTypes
    : ['user_story', 'feature', 'scenario', 'decision'];
  const creatableSet = new Set((meta.creatableTypes || []).map(c => c.type));
  const artifacts = [];

  if (wanted.includes('user_story') && creatableSet.has('user_story')) {
    artifacts.push({
      alias: '$story',
      type: 'user_story',
      title: `围绕${reqTitle}执行端到端业务操作`,
      status: initialStatus || 'active',
      content: `作为业务使用者，我希望针对「${reqTitle}」（${reqContext || '现有痛点环节'}），通过规范流程完成处理，达成${reqOutcome || '预期可验证业务产出'}。`,
      acceptanceCriteria: [
        reqOutcome || `完成「${reqTitle}」主流程处理并得到可验证产出。`,
        ...(openQs.length > 0 ? [`明确并验证关键边界条件：${openQs[0]}`] : []),
      ],
      links: { requirements: [requirementItem.id], designDocs: designCandidates },
    });
  }

  if (wanted.includes('feature') && creatableSet.has('feature')) {
    artifacts.push({
      alias: '$feature',
      type: 'feature',
      title: `${reqTitle}核心能力与校验闭环`,
      status: initialStatus || 'active',
      summary: reqOutcome || reqTitle,
      content: [
        `1. **主流程实现**：承接「${reqTitle}」的业务输入与边界校验，保证产出稳定一致。`,
        reqOutcome ? `2. **可验收产出**：${reqOutcome}` : '2. **失败关闭保护**：遇到配置或状态缺失时立即阻断并给出明确错误提示。',
      ].join('\n'),
      links: { requirements: [requirementItem.id], designDocs: designCandidates },
    });
  }

  if (wanted.includes('scenario') && creatableSet.has('scenario')) {
    artifacts.push({
      alias: '$scenario',
      type: 'scenario',
      title: `${reqTitle}正常路径与异常阻断验收`,
      status: initialStatus || 'active',
      content: `触发并执行「${reqTitle}」对应操作流，核验正常产出与边界异常拦截图。`,
      acceptanceCriteria: [
        reqOutcome || '正常输入下产出完整有效结果，无漏项或伪造成功。',
        '遇到缺失前置条件或非法输入时失败关闭并返回清晰可操作原因。',
      ],
      links: { requirements: [requirementItem.id] },
    });
  }

  if (wanted.includes('decision') && creatableSet.has('decision')) {
    artifacts.push({
      alias: '$decision',
      type: 'decision',
      title: `${reqTitle}架构边界与单一事实源约定`,
      status: initialStatus || 'active',
      summary: reqContext || `明确「${reqTitle}」职责归属与单一权威数据源约束。`,
      content: `将「${reqTitle}」对应的校验逻辑收口在单一实现与权威配置源中，确保上游需求、功能特性与下游场景通过双向追溯边对齐，不另建平行规则副本。`,
      links: { requirements: [requirementItem.id] },
    });
  }

  if (artifacts.length === 0) {
    throw makeHttpError(400, '当前仓库未配置可拆解的下游 Markdown 制品类型。', 'NO_CREATABLE_TYPES');
  }

  const preview = await buildMultiArtifactDraftPreview({
    repoRecord,
    draftFilesOverlayDir,
    draft: { artifacts },
    extraSecrets,
    homeDir,
    runtimeBaseDir,
  });

  return {
    ...preview,
    sourceRequirementId: requirementItem.id,
    sourceRequirementTitle: reqTitle,
    draft: { artifacts },
  };
}
