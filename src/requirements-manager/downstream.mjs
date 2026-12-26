// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 阶段②多制品草案原子落盘与单需求一键拆解装配

import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { cleanString } from '../review-state.mjs';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { executeWriteTransaction } from '../execution-txn-manager.mjs';
import { existsNonSymlink, makeHttpError, readJsonSafeContained } from './shared.mjs';
import { refreshRepoVersionLockIfPresent } from './mutations.mjs';
import {
  claimPreviewToken,
  finalizePreviewToken,
  scanDanglingDownstream,
} from './draft-patch-engine.mjs';
import {
  buildMultiArtifactDraftPreview,
  inspectRepoArtifactMeta,
  loadSchemaSafe,
  scanRepoGraphSafe,
} from './downstream-preview.mjs';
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
  previewToken = null,
  serverProvenance = null,
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  if (!writable) {
    const preview = await buildMultiArtifactDraftPreview({
      repoRecord,
      draftFilesOverlayDir,
      draft,
      extraSecrets,
      homeDir,
      runtimeBaseDir,
      serverProvenanceBinding: serverProvenance,
    });
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未写入任何文件；已生成多制品及双向关联变更预览供复制转交。',
      preview,
    };
  }

  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const writeTargetRoot = overlayReal || repoReal;

  let resolvedProv = serverProvenance || null;
  let capturedTxnId = null;
  let appliedFiles = [];
  let validationIssues = [];
  let totalGraphIssues = 0;
  let versionLockRefreshed = false;

  const txnResult = await executeWriteTransaction({
    rootReal: repoReal,
    worktreeRoot: overlayReal || null,
    repoId: repoRecord.id || null,
    runtimeBaseDir,
    homeDir,
    sessionId: resolvedProv?.sessionId || null,
    turnId: resolvedProv?.turnId || null,
    owner: 'studio_draft_apply',
    kind: 'artifact_draft_apply',
    authorHostId: resolvedProv?.authorHostId || null,
    authorModelId: resolvedProv?.authorModelId || null,
    authorModelFamily: resolvedProv?.authorModelFamily || null,
    rejectIfBusy: false,
  }, async ({ txnId, markTouched }) => {
    capturedTxnId = txnId || null;
    const tokenStr = cleanString(previewToken, 200);
    let claimedToken = null;
    try {
      let planFiles = [];
      if (tokenStr) {
        const claimed = claimPreviewToken(tokenStr, repoRecord.id);
        claimedToken = claimed.token || tokenStr;
        const plan = claimed.plan || {};
        planFiles = Array.isArray(plan.files) ? plan.files : [];
        if (!resolvedProv && plan.provenanceBinding) {
          resolvedProv = plan.provenanceBinding;
        }
        validationIssues = Array.isArray(plan.validationIssues) ? plan.validationIssues : [];
        totalGraphIssues = Number.isFinite(plan.totalGraphIssues) ? plan.totalGraphIssues : 0;
      } else {
        const preview = await buildMultiArtifactDraftPreview({
          repoRecord,
          draftFilesOverlayDir,
          draft,
          extraSecrets,
          homeDir,
          runtimeBaseDir,
          serverProvenanceBinding: resolvedProv,
        });
        planFiles = Array.isArray(preview.files) ? preview.files : [];
        validationIssues = Array.isArray(preview.validationIssues) ? preview.validationIssues : [];
        totalGraphIssues = Number.isFinite(preview.totalGraphIssues) ? preview.totalGraphIssues : 0;
      }

      const needsDeprecateGraphCheck = planFiles.some(
        f => f.action === 'deprecate' && Boolean(f.downstreamDigest),
      );
      let currentGraph = null;
      let currentContents = null;
      if (needsDeprecateGraphCheck) {
        const schema = await loadSchemaSafe(repoReal);
        if (schema) {
          const scanned = await scanRepoGraphSafe(repoReal, schema, overlayReal);
          currentGraph = scanned.graph;
          currentContents = scanned.contents;
        }
      }

      for (const fileItem of planFiles) {
        const targetAbs = join(writeTargetRoot, fileItem.path);
        await assertSafePathWithinBase(writeTargetRoot, targetAbs);

        if (fileItem.action === 'create' && fileItem.mustNotExist) {
          if (await existsNonSymlink(targetAbs)) {
            throw makeHttpError(409, '目标新建文件已存在，已拒绝覆盖。', 'ARTIFACT_DRIFTED');
          }
        } else if (
          fileItem.action === 'update'
          || fileItem.action === 'deprecate'
          || fileItem.action === 'update_links'
        ) {
          let readAbs = targetAbs;
          if (overlayReal && !(await existsNonSymlink(readAbs))) {
            const repoFallback = join(repoReal, fileItem.path);
            if (await existsNonSymlink(repoFallback)) {
              readAbs = repoFallback;
            }
          }
          let currentText;
          try {
            currentText = await readFile(readAbs, 'utf8');
          } catch {
            throw makeHttpError(409, '目标文件自预览后已发生漂移，请重新生成预览。', 'ARTIFACT_DRIFTED');
          }
          const currentSha = createHash('sha256').update(currentText, 'utf8').digest('hex');
          const expectedSha = fileItem.preSha256 || fileItem.expectedTargetSha256 || null;
          if (!expectedSha || currentSha !== expectedSha) {
            throw makeHttpError(409, '目标文件自预览后已发生漂移，请重新生成预览。', 'ARTIFACT_DRIFTED');
          }
          if (fileItem.action === 'deprecate' && fileItem.downstreamDigest) {
            const targetNode = (currentGraph?.nodes || []).find(
              n => n.uid === fileItem.uid
                || n.path === fileItem.path
                || (n.type === fileItem.type && n.code === fileItem.id),
            );
            if (!currentGraph || !targetNode) {
              throw makeHttpError(409, '受影响下游图谱已变化，请重新生成废止预览。', 'ARTIFACT_DRIFTED');
            }
            const { downstreamDigest: latestDigest } = scanDanglingDownstream(currentGraph, targetNode, currentContents);
            if (latestDigest !== fileItem.downstreamDigest) {
              throw makeHttpError(409, '受影响下游图谱已变化，请重新生成废止预览。', 'ARTIFACT_DRIFTED');
            }
          }
        }
      }

      for (const fileItem of planFiles) {
        const targetAbs = join(writeTargetRoot, fileItem.path);
        await assertSafePathWithinBase(writeTargetRoot, targetAbs);
        await mkdir(dirname(targetAbs), { recursive: true });
        await writeFileAtomic(writeTargetRoot, fileItem.path, fileItem.markdown);
        markTouched(fileItem.path);
      }

      const portRel = 'artifacts/portfolio-allocations.json';
      const hasOverlayPort = overlayReal ? await existsNonSymlink(join(overlayReal, portRel)) : false;
      const hasRepoPort = await existsNonSymlink(join(repoReal, portRel));
      if (hasOverlayPort || hasRepoPort) {
        const portDoc = await readJsonSafeContained(hasOverlayPort ? overlayReal : repoReal, portRel);
        if (portDoc && Array.isArray(portDoc.items)) {
          let portChanged = false;
          const newCreated = planFiles.filter(f => f.action === 'create');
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
            for (const patch of planFiles.filter(f => f.action === 'update_links' && f.type === 'requirement')) {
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
            markTouched(portRel);
          }
        }
      }

      if (!overlayReal) {
        const allWrittenPaths = [...new Set(
          planFiles
            .filter(f => f.action === 'create' || f.action === 'update' || f.action === 'deprecate' || f.action === 'update_links')
            .map(f => f.path)
            .filter(Boolean),
        )];
        versionLockRefreshed = await refreshRepoVersionLockIfPresent(writeTargetRoot, {
          writtenRelPaths: allWrittenPaths,
          skipCausalBookkeeping: true,
        });
      }

      appliedFiles = planFiles;
      if (claimedToken) {
        finalizePreviewToken(claimedToken, 'committed');
      }
    } catch (err) {
      if (claimedToken) {
        finalizePreviewToken(claimedToken, 'failed');
      }
      throw err;
    }
  });

  const stripMd = ({ markdown: _m, ...rest }) => rest;
  return {
    ok: true,
    txnId: capturedTxnId || txnResult?.txnId || null,
    writtenToDraftOverlay: Boolean(overlayReal),
    created: appliedFiles.filter(f => f.action === 'create').map(stripMd),
    updated: appliedFiles.filter(f => f.action === 'update').map(stripMd),
    deprecated: appliedFiles.filter(f => f.action === 'deprecate').map(stripMd),
    updatedLinks: appliedFiles.filter(f => f.action === 'update_links').map(stripMd),
    provenanceSource: resolvedProv ? 'session_turn' : 'manual_ui',
    versionLockRefreshed,
    validationIssues,
    totalGraphIssues,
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
