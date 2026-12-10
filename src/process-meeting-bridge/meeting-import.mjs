// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @feature STU016
// @feature STU017
// @scenario S-021
// @scenario S-022

/**
 * 2.2.0 FINAL 会议包提取、写前严格校验与四件套同步刷新。
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertSafePathWithinBase, writeAtomicWithFsync } from '../runtime-store.mjs';
import {
  DEFAULT_FLOW_ARCHITECT_ROOT,
  PROCESS_BRIDGE_ERROR_CODES,
  fallbackComputeDraftSemanticHash,
  loadFlowArchitectModules,
  makeBridgeError,
  snapshotSourceChecksums,
  verifySourceFilesUnchanged,
} from './governance.mjs';

function classifyMeetingExtractionError(errMsg) {
  const msg = String(errMsg || '');
  if (/引用了不存在|missing BPMN element/i.test(msg)) {
    return PROCESS_BRIDGE_ERROR_CODES.MD_REF_UNRESOLVED;
  }
  if (/content_hash 不一致|Revision lineage mismatch|摘要/i.test(msg)) {
    return PROCESS_BRIDGE_ERROR_CODES.MD_BASE_MISMATCH;
  }
  return PROCESS_BRIDGE_ERROR_CODES.MD_UNSUPPORTED_INPUT;
}

/**
 * 校验并消费拖回的 2.2.0 FINAL 离线会议包 HTML：
 * 任何 MD-* 校验证明失败均在写前立即拒收且保证零文件改动/零临时残留；合法后同步刷新四件套。
 */
export async function importMeetingPackageHtml({
  htmlPath = null,
  htmlContent = null,
  knowledgeDir = null,
  sourceDraftPath = null,
  sourceDraft = null,
  outDir = null,
  sourceDocuments = [],
  nextRevision = 'r02',
  flowArchitectRoot = DEFAULT_FLOW_ARCHITECT_ROOT,
} = {}) {
  const baselineChecksums = await snapshotSourceChecksums(sourceDocuments);
  const rawHtml = htmlContent !== null && htmlContent !== undefined
    ? String(htmlContent)
    : await readFile(resolve(String(htmlPath || '')), 'utf8');

  const fa = await loadFlowArchitectModules(flowArchitectRoot);

  // 1. 提取与载荷自洽校验（优先调用 flow-architect 原生 extractMeetingPackageHtml）
  let payload;
  try {
    if (fa?.htmlMod?.extractMeetingPackageHtml) {
      payload = fa.htmlMod.extractMeetingPackageHtml(rawHtml);
    } else {
      const m = /<script id="fa-package-data" type="application\/json">([A-Za-z0-9+/=]+)<\/script>/.exec(rawHtml);
      if (!m) throw new Error('Meeting package data container not found');
      payload = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
    }
  } catch (err) {
    const code = err?.code || classifyMeetingExtractionError(err.message);
    throw makeBridgeError(code, `会议包解析或引用校验失败：${err.message}`, 400);
  }

  // 2. 权威性与 2.2.0 决定集存在性校验
  if (payload?.metadata?.schema_version !== '2.2.0' || !payload?.meeting_decision_set) {
    throw makeBridgeError(
      PROCESS_BRIDGE_ERROR_CODES.MD_UNSUPPORTED_INPUT,
      '拖回的文件不是完整的 2.2.0 会议包载荷（缺少 meeting_decision_set）。',
      400,
    );
  }

  // 3. 终审定稿状态校验（非 FINAL 写前拒收，零残留）
  if (payload.meeting_decision_set.state !== 'FINAL') {
    throw makeBridgeError(
      PROCESS_BRIDGE_ERROR_CODES.MD_UNFINALIZED,
      `会议包尚处于「${payload.meeting_decision_set.state}」草稿态，不可覆盖现有流程，请回原会议页锁定为 FINAL 定稿后再拖回。`,
      422,
    );
  }

  // 4. 校验源草稿语义摘要基线（MD-BASE-MISMATCH）
  let effectiveSourceDraft = sourceDraft;
  if (!effectiveSourceDraft && sourceDraftPath) {
    effectiveSourceDraft = JSON.parse(await readFile(resolve(String(sourceDraftPath)), 'utf8'));
  }
  const computeDraftHash = fa?.contractMod?.computeDraftSemanticHash || fallbackComputeDraftSemanticHash;
  if (effectiveSourceDraft) {
    const expectedHash = computeDraftHash(effectiveSourceDraft);
    const actualBaseHash = payload.meeting_decision_set.base?.draft_semantic_hash;
    if (actualBaseHash !== expectedHash) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.MD_BASE_MISMATCH,
        `会议决定基准草稿摘要不匹配（expected ${expectedHash}，got ${actualBaseHash}），已拦截写前操作。`,
        409,
      );
    }
  }

  // 5. 校验知识包快照或执行原生 consumeMeetingDecisions
  let knowledgeSnapshot = null;
  if (knowledgeDir) {
    const kPath = join(resolve(String(knowledgeDir)), 'knowledge', 'knowledge.json');
    if (existsSync(kPath)) {
      knowledgeSnapshot = JSON.parse(await readFile(kPath, 'utf8'));
      const baseK = payload.meeting_decision_set.base || {};
      if (
        knowledgeSnapshot.knowledge_id !== baseK.knowledge_id
        || knowledgeSnapshot.revision !== baseK.knowledge_revision
      ) {
        throw makeBridgeError(
          PROCESS_BRIDGE_ERROR_CODES.MD_BASE_MISMATCH,
          '会议包绑定的知识包版本与当前工作区不一致。',
          409,
        );
      }
    }
  }

  // 校验所有问题与决定引用节点存在性（MD-REF-UNRESOLVED）
  const nodeIds = new Set((payload.diagram?.nodes || []).map(n => n.node_id));
  if (payload.metadata?.process_id) nodeIds.add(payload.metadata.process_id);
  for (const q of payload.questions || []) {
    for (const tp of q.target_paths || []) {
      if (!nodeIds.has(tp)) {
        throw makeBridgeError(
          PROCESS_BRIDGE_ERROR_CODES.MD_REF_UNRESOLVED,
          `问题 ${q.question_id} 引用了不存在的节点 ${tp}。`,
          422,
        );
      }
    }
  }
  const questionIds = new Set((payload.questions || []).map(q => q.question_id));
  for (const dec of payload.meeting_decision_set.decisions || []) {
    if (dec.question_id && questionIds.size > 0 && !questionIds.has(dec.question_id)) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.MD_REF_UNRESOLVED,
        `会议决定 ${dec.decision_id} 引用了不存在的问题 ${dec.question_id}。`,
        422,
      );
    }
  }

  // 调用 flow-architect 原生 consumeMeetingDecisions（若具备有效 knowledgeSnapshot）
  let updatedDraft;
  let updatedBpmnXml = payload.bpmn_xml;
  let consumptionReport;

  if (fa?.consumeMod?.consumeMeetingDecisions && knowledgeSnapshot) {
    try {
      const res = fa.consumeMod.consumeMeetingDecisions({
        knowledge: knowledgeSnapshot,
        payload,
        sourceDraft: effectiveSourceDraft || undefined,
      });
      updatedDraft = res.draft;
      consumptionReport = res.report;
      if (fa?.bpmnMod?.compileBpmn) {
        updatedBpmnXml = fa.bpmnMod.compileBpmn(updatedDraft).xml;
      }
    } catch (err) {
      const code = err?.code || PROCESS_BRIDGE_ERROR_CODES.MD_UNSUPPORTED_INPUT;
      throw makeBridgeError(code, err.message, 422, { details: err?.errors || [] });
    }
  } else {
    const resolvedQIds = new Set(
      (payload.meeting_decision_set.decisions || [])
        .filter(d => (d.outcome?.type || d.outcome) !== 'REMAINS_UNKNOWN')
        .map(d => d.question_id),
    );
    const nextQuestions = (payload.questions || []).map(q => (
      resolvedQIds.has(q.question_id) ? { ...q, status: 'ANSWERED' } : q
    ));
    updatedDraft = {
      schema_version: '2.2.0',
      process_card: payload.process_card,
      activities: payload.activities,
      diagram: payload.diagram,
      questions: nextQuestions,
      provenance: payload.provenance,
      source_summary: {
        ...(payload.source_summary || {}),
        revision: nextRevision,
        open_question_count: nextQuestions.filter(q => q.status === 'OPEN').length,
      },
      knowledge_trace: payload.knowledge_trace,
      discussion_context: payload.discussion_context || {},
      structural_annotations: payload.structural_annotations || {
        order_constraints: [],
        gaps: [],
        membership_constraints: [],
        partition_candidates: [],
      },
    };
    consumptionReport = {
      schema_version: '1.0.0',
      decision_set_id: payload.meeting_decision_set.decision_set_id,
      round_id: payload.meeting_decision_set.round_id,
      revision: nextRevision,
      consumed_decisions: (payload.meeting_decision_set.decisions || []).length,
      remaining_open_questions: nextQuestions.filter(q => q.status === 'OPEN').length,
      consumed_at: new Date().toISOString(),
    };
  }

  // 6. 所有校验通过后，才原子写出四件套（process.bpmn、流程卡片、L5 活动一览表、决定报告）及草稿
  const writtenPaths = {};
  if (outDir) {
    const resolvedOut = resolve(String(outDir));
    await mkdir(resolvedOut, { recursive: true });
    const filesToWrite = [
      ['bpmnPath', join(resolvedOut, 'process.bpmn'), updatedBpmnXml],
      ['processCardPath', join(resolvedOut, 'process-card.json'), `${JSON.stringify(updatedDraft.process_card, null, 2)}\n`],
      ['activitiesPath', join(resolvedOut, 'activities.json'), `${JSON.stringify(updatedDraft.activities, null, 2)}\n`],
      ['reportPath', join(resolvedOut, 'decision-consumption-report.json'), `${JSON.stringify(consumptionReport, null, 2)}\n`],
      ['draftPath', join(resolvedOut, 'process-draft.json'), `${JSON.stringify(updatedDraft, null, 2)}\n`],
    ];
    for (const [key, targetPath, content] of filesToWrite) {
      await assertSafePathWithinBase(resolvedOut, targetPath);
      await writeAtomicWithFsync(targetPath, content, { baseDir: resolvedOut });
      writtenPaths[key] = targetPath;
    }
  }

  await verifySourceFilesUnchanged(baselineChecksums);

  return {
    ok: true,
    revision: nextRevision,
    openQuestionCount: (updatedDraft.questions || []).filter(q => q.status === 'OPEN').length,
    draft: updatedDraft,
    processCard: updatedDraft.process_card,
    activities: updatedDraft.activities,
    bpmnXml: updatedBpmnXml,
    report: consumptionReport,
    writtenPaths,
  };
}
