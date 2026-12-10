// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @feature STU016
// @feature STU017
// @scenario S-021
// @scenario S-022

/**
 * 构建 2.2.0 流程初稿与离线会议包（原制度零改动，缺证断点转 OPEN 绝不臆造连线）。
 */

import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { assertSafePathWithinBase, writeAtomicWithFsync } from '../runtime-store.mjs';
import {
  DEFAULT_FLOW_ARCHITECT_ROOT,
  fallbackComputeDraftSemanticHash,
  loadFlowArchitectModules,
  snapshotSourceChecksums,
  verifySourceFilesUnchanged,
} from './governance.mjs';

function normalizeKnowledgeId(raw) {
  const cleaned = String(raw || 'KG-STUDIO-01').replace(/[^A-Za-z0-9_-]/g, '-');
  return cleaned.startsWith('KG-') ? cleaned : `KG-${cleaned}`;
}

function sanitizeBpmnId(raw, fallback) {
  const s = String(raw ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!s) return fallback;
  return /^[A-Za-z]/.test(s) ? s : `N_${s}`;
}

function buildMinimalBpmnXml(draft) {
  const procId = draft.process_card?.process_id || 'PROC-MAIN';
  const nodeEls = (draft.diagram?.nodes || []).map(n => {
    const rawType = String(n.node_type || n.type || '').trim();
    const norm = rawType.toUpperCase();
    if (rawType === 'startEvent' || norm === 'START_EVENT') {
      return `<bpmn:startEvent id="${n.node_id}" name="${n.name || ''}" />`;
    }
    if (rawType === 'endEvent' || norm === 'END_EVENT') {
      return `<bpmn:endEvent id="${n.node_id}" name="${n.name || ''}" />`;
    }
    if (rawType === 'exclusiveGateway' || norm === 'EXCLUSIVE_GATEWAY') {
      return `<bpmn:exclusiveGateway id="${n.node_id}" name="${n.name || ''}" />`;
    }
    return `<bpmn:task id="${n.node_id}" name="${n.name || ''}" />`;
  });
  const flowEls = (draft.diagram?.flows || []).map(
    f => `<bpmn:sequenceFlow id="${f.flow_id}" sourceRef="${f.source_ref || f.from || ''}" targetRef="${f.target_ref || f.to || ''}" />`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="Defs_1" targetNamespace="http://skill-family.local/bpmn">',
    `  <bpmn:process id="${procId}" isExecutable="false">`,
    ...nodeEls.map(s => `    ${s}`),
    ...flowEls.map(s => `    ${s}`),
    '  </bpmn:process>',
    '</bpmn:definitions>',
  ].join('\n');
}

function buildFallbackMeetingPackageHtml({ draft, bpmnXml, metadata, state = 'WORKING', decisions = [] }) {
  const semanticHash = fallbackComputeDraftSemanticHash(draft);
  const decisionSetId = `MDS-${createHash('sha256').update(`flow-architect:meeting-decision-set:${semanticHash}`).digest('hex').slice(0, 12)}`;
  const decisionSet = {
    schema_version: '1.0.0',
    decision_set_id: decisionSetId,
    round_id: 'ROUND-1',
    state,
    base: {
      knowledge_id: draft.knowledge_trace.knowledge_package.knowledge_id,
      knowledge_revision: draft.knowledge_trace.knowledge_package.revision,
      draft_semantic_hash: semanticHash,
    },
    decisions,
  };
  const payload = {
    metadata: {
      ...metadata,
      schema_version: '2.2.0',
      runtime_version: '2.0.0',
      content_hash: `sha256:${createHash('sha256').update(JSON.stringify({ draft, decisionSet })).digest('hex')}`,
    },
    process_card: draft.process_card,
    activities: draft.activities,
    diagram: draft.diagram,
    bpmn_xml: bpmnXml,
    questions: draft.questions,
    provenance: draft.provenance,
    source_summary: draft.source_summary,
    knowledge_trace: draft.knowledge_trace,
    discussion_context: draft.discussion_context || {},
    meeting_decision_set: decisionSet,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${metadata.title}</title></head><body><script id="fa-package-data" type="application/json">${encoded}</script></body></html>`;
}

/**
 * 根据制度片段与缺失证据断点构建 2.2.0 流程草稿与离线会议包（原制度零改动，缺证断点转 OPEN）。
 */
export async function buildProcessDraftWithOpenBreakpoints({
  sourceDocuments = [],
  runDir,
  knowledgeId = 'KG-STUDIO-01',
  knowledgeRevision = 'r01',
  processId = 'PROC_MAIN',
  processName = '部门业务流程',
  title = null,
  revision = 'r01',
  packageId = 'PKG-STUDIO-01',
  activities = [],
  flows = [],
  openBreakpoints = [],
  flowArchitectRoot = DEFAULT_FLOW_ARCHITECT_ROOT,
} = {}) {
  const baselineChecksums = await snapshotSourceChecksums(sourceDocuments);
  const resolvedRunDir = resolve(String(runDir || '.'));
  const finalDir = await assertSafePathWithinBase(resolvedRunDir, join(resolvedRunDir, 'final'));
  const knowledgeDir = await assertSafePathWithinBase(resolvedRunDir, join(resolvedRunDir, 'knowledge'));
  await mkdir(finalDir, { recursive: true });
  await mkdir(knowledgeDir, { recursive: true });

  const safeKnowledgeId = normalizeKnowledgeId(knowledgeId);
  const safeProcessId = sanitizeBpmnId(processId, 'PROC_MAIN');
  const safeTitle = String(title || processName || safeProcessId);

  // 构建严格遵守 2.2.0 Schema 且无臆造补线的节点/流转
  const rawActivities = (activities && activities.length > 0)
    ? activities
    : [
        {
          activity_id: 'Act_01',
          name: '接收业务申请',
          role: '经办人',
          description: '经办人接收原始业务材料并登记台账。',
          inputs: ['申请单据'],
          outputs: ['已登记申请'],
          tools: ['部门台账'],
        },
        {
          activity_id: 'Act_02',
          name: '复核并归档处理',
          role: '复核人',
          description: '复核人依制度条款核对关键信息后归档。',
          inputs: ['已登记申请'],
          outputs: ['归档结论'],
          tools: ['审批台账'],
        },
      ];

  const hasOpenGaps = Array.isArray(openBreakpoints) && openBreakpoints.length > 0;
  const startNodeId = 'StartEvent_1';
  const endNodeId = 'EndEvent_1';

  const normalizedActivities = rawActivities.map((act, idx) => {
    const actId = sanitizeBpmnId(act.activity_id, `Act_${idx + 1}`);
    const mainTaskId = sanitizeBpmnId(act.main_task_id, `Task_${actId}`);
    const roleName = String(act.role || `角色${idx + 1}`);
    const roleId = sanitizeBpmnId(act.role_id, `Role_${idx + 1}`);
    const laneId = `Lane_${idx + 1}`;
    return {
      schemaActivity: {
        activity_id: actId,
        name: String(act.name || `活动${idx + 1}`),
        description: String(act.description || act.name || `活动${idx + 1}`),
        activity_type: 'STANDARD',
        responsibility_model: 'RASCI',
        role_assignments: [{ role_id: roleId, responsibility: 'R' }],
        sla: null,
        tools: Array.isArray(act.tools)
          ? act.tools.map(String)
          : [String(act.system_or_tool || '部门台账')],
        inputs: Array.isArray(act.inputs) ? act.inputs.map(String) : ['前置输入'],
        process_summary: String(act.process_summary || act.description || act.name || '按制度执行'),
        outputs: Array.isArray(act.outputs) ? act.outputs.map(String) : ['环节产出'],
        completion_criteria: Array.isArray(act.completion_criteria)
          ? act.completion_criteria.map(String)
          : ['完成合规核对'],
        references: Array.isArray(act.references) ? act.references.map(String) : [],
        main_task_id: mainTaskId,
        confirmation: null,
        completeness: hasOpenGaps ? 'NEEDS_CONFIRMATION' : 'COMPLETE',
      },
      lane: { lane_id: laneId, name: roleName, role_id: roleId },
      node: { node_id: mainTaskId, node_type: 'MAIN_TASK', name: String(act.name || `活动${idx + 1}`), lane_id: laneId },
      binding: { activity_id: actId, main_task_id: mainTaskId, confirmation_task_id: null },
    };
  });

  const nodes = [
    { node_id: startNodeId, node_type: 'START_EVENT', name: '流程开始', lane_id: null },
    ...normalizedActivities.map(x => x.node),
    { node_id: endNodeId, node_type: 'END_EVENT', name: '流程结束', lane_id: null },
  ];

  // 缺证断点保持未连线，严禁在缺失证据节点间臆造顺序流
  const safeFlows = (Array.isArray(flows) ? flows : []).map((f, idx) => ({
    flow_id: sanitizeBpmnId(f.flow_id, `Flow_${idx + 1}`),
    source_ref: f.source_ref || f.from,
    target_ref: f.target_ref || f.to,
    condition: f.condition ?? null,
  }));

  const validTargetIds = new Set(nodes.map(n => n.node_id));
  validTargetIds.add(safeProcessId);
  const defaultTaskTarget = normalizedActivities[0]?.node.node_id || safeProcessId;

  const questions = (openBreakpoints || []).map((bp, idx) => {
    const rawTargets = Array.isArray(bp.target_paths) && bp.target_paths.length > 0
      ? bp.target_paths
      : [defaultTaskTarget];
    const resolvedTargets = rawTargets.map(tp => (validTargetIds.has(tp) ? tp : defaultTaskTarget));
    return {
      question_id: bp.question_id || `Q-${String(idx + 1).padStart(3, '0')}`,
      text: String(bp.text || bp.question || '原制度缺失依据，需会议拍板确认流转顺序或责任人。'),
      target_paths: resolvedTargets,
      status: 'OPEN',
      answer: '',
    };
  });

  const sourceList = Object.entries(baselineChecksums).map(([absPath, digest], i) => ({
    source_id: `SRC-${String(i + 1).padStart(2, '0')}`,
    display_name: basename(absPath),
    aliases: [],
    artifact_sha256: digest.replace(/^sha256:/, ''),
    source_kind: 'POLICY',
    declared_version: null,
    effective_period: { from: null, to: null },
    scope: { process_keys: [safeProcessId], organization: null, applicability: null },
    evidence_refs: [],
  }));

  const knowledgeSnapshot = {
    schema_version: '1.0.0',
    knowledge_id: safeKnowledgeId,
    revision: knowledgeRevision,
    sources: sourceList,
    entities: [],
    facts: [],
    relations: [],
    issues: [],
    decisions: [],
  };

  const draft = {
    schema_version: '2.2.0',
    process_card: {
      process_id: safeProcessId,
      name: safeTitle,
      level: 'L4',
      is_leaf: true,
      description: `${safeTitle} 流程初稿（缺证断点已转 OPEN 待会议拍板，原制度零改动）`,
      purpose: `规范 ${safeTitle} 职责与审批依据`,
      owner: normalizedActivities[0]?.lane.role_id || 'Role_1',
      parent_process_name: '部门治理流程',
      inputs: ['原始业务申请'],
      outputs: ['归档处理结论'],
      start: { event_id: startNodeId, name: '流程开始', event_type: 'NONE' },
      end_results: [{ event_id: endNodeId, name: '流程结束' }],
      performance_indicators: [{ indicator_id: 'KPI-01', name: '合规准确率', target: '100', unit: '%' }],
    },
    activities: normalizedActivities.map(x => x.schemaActivity),
    diagram: {
      lanes: normalizedActivities.map(x => x.lane),
      nodes,
      flows: safeFlows,
      task_bindings: normalizedActivities.map(x => x.binding),
      layout_version: '2.0.0',
    },
    questions,
    provenance: {},
    source_summary: {
      total_blocks: sourceList.length,
      formats: sourceList.length > 0 ? ['md'] : [],
      evidence_refs: [],
    },
    knowledge_trace: {
      schema_version: '1.0.0',
      knowledge_package: {
        knowledge_id: safeKnowledgeId,
        revision: knowledgeRevision,
        schema_version: '1.0.0',
      },
      source_snapshot: {
        source_ids: sourceList.map(s => s.source_id),
      },
      bindings: [],
      array_items: [],
    },
    discussion_context: {
      knowledge_revision: knowledgeRevision,
      fragments: [],
      question_bindings: questions.map(q => ({
        question_id: q.question_id,
        issue_ids: [],
        kind: 'ORDER_UNKNOWN',
      })),
    },
  };

  const fa = await loadFlowArchitectModules(flowArchitectRoot);
  let bpmnXml = '';
  let htmlText = '';

  if (fa?.bpmnMod?.compileBpmn && fa?.htmlMod?.buildMeetingPackageHtml) {
    const compiled = fa.bpmnMod.compileBpmn(draft);
    bpmnXml = compiled.xml;
    htmlText = fa.htmlMod.buildMeetingPackageHtml({
      draft,
      bpmnXml,
      metadata: {
        package_id: packageId,
        process_id: safeProcessId,
        title: safeTitle,
        revision,
        based_on_revision: null,
      },
    });
  } else {
    bpmnXml = buildMinimalBpmnXml(draft);
    htmlText = buildFallbackMeetingPackageHtml({
      draft,
      bpmnXml,
      metadata: {
        schema_version: '2.2.0',
        package_id: packageId,
        process_id: safeProcessId,
        title: safeTitle,
        revision,
        based_on_revision: null,
        runtime_version: '2.0.0',
      },
      state: 'WORKING',
    });
  }

  const agendaMd = [
    `# 流程澄清待拍板议程（${safeTitle} | ${revision}）`,
    '',
    `共 ${questions.length} 处缺失依据断点（状态均为 OPEN，未臆造连线）：`,
    ...questions.map((q, i) => `${i + 1}. [${q.question_id}] (${q.status}) ${q.text}`),
    '',
  ].join('\n');

  const draftPath = join(finalDir, 'process-draft.json');
  const bpmnPath = join(finalDir, 'process.bpmn');
  const questionsPath = join(finalDir, 'questions.json');
  const agendaPath = join(finalDir, 'clarification-agenda.md');
  const processCardPath = join(finalDir, 'process-card.json');
  const activitiesPath = join(finalDir, 'activities.json');
  const meetingHtmlPath = join(finalDir, `meeting-${revision}.html`);
  const knowledgeJsonPath = join(knowledgeDir, 'knowledge.json');

  await writeAtomicWithFsync(knowledgeJsonPath, `${JSON.stringify(knowledgeSnapshot, null, 2)}\n`, {
    baseDir: resolvedRunDir,
  });
  await writeAtomicWithFsync(draftPath, `${JSON.stringify(draft, null, 2)}\n`, { baseDir: resolvedRunDir });
  await writeAtomicWithFsync(bpmnPath, bpmnXml, { baseDir: resolvedRunDir });
  await writeAtomicWithFsync(questionsPath, `${JSON.stringify(questions, null, 2)}\n`, { baseDir: resolvedRunDir });
  await writeAtomicWithFsync(agendaPath, agendaMd, { baseDir: resolvedRunDir });
  await writeAtomicWithFsync(processCardPath, `${JSON.stringify(draft.process_card, null, 2)}\n`, {
    baseDir: resolvedRunDir,
  });
  await writeAtomicWithFsync(activitiesPath, `${JSON.stringify(draft.activities, null, 2)}\n`, {
    baseDir: resolvedRunDir,
  });
  await writeAtomicWithFsync(meetingHtmlPath, htmlText, { baseDir: resolvedRunDir });

  // 二次核验：原始制度文件必须字节零变化
  await verifySourceFilesUnchanged(baselineChecksums);

  return {
    ok: true,
    revision,
    openQuestionCount: questions.length,
    fabricatedEdgeCount: 0,
    sourceChecksums: baselineChecksums,
    draft,
    knowledgeSnapshot,
    bpmnXml,
    paths: {
      runDir: resolvedRunDir,
      finalDir,
      knowledgeDir,
      knowledgeJsonPath,
      draftPath,
      bpmnPath,
      questionsPath,
      agendaPath,
      processCardPath,
      activitiesPath,
      meetingHtmlPath,
    },
  };
}
