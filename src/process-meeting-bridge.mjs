// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @feature STU016
// @feature STU017
// @scenario S-021
// @scenario S-022

import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  ALL_COMPLETENESS_DIMENSIONS,
  composeProfilePacks,
  getDefaultProfilePackRegistry,
} from 'artifact-graph';
import { assertSafePathWithinBase, writeAtomicWithFsync } from './runtime-store.mjs';

const execFileAsync = promisify(execFile);

export const PROCESS_BRIDGE_ERROR_CODES = Object.freeze({
  SOURCE_MUTATION_FORBIDDEN: 'SOURCE_MUTATION_FORBIDDEN',
  MD_UNFINALIZED: 'MD-UNFINALIZED',
  MD_BASE_MISMATCH: 'MD-BASE-MISMATCH',
  MD_REF_UNRESOLVED: 'MD-REF-UNRESOLVED',
  MD_CONFLICT: 'MD-CONFLICT',
  MD_UNSUPPORTED_INPUT: 'MD-UNSUPPORTED-INPUT',
  E2E_DEGRADED_MANUAL_REQUIRED: 'E2E_DEGRADED_MANUAL_REQUIRED',
  E2E_SESSION_FAILED: 'E2E_SESSION_FAILED',
  RELEASE_SETUP_DIGEST_REQUIRED: 'RELEASE_SETUP_DIGEST_REQUIRED',
  RELEASE_PREFLIGHT_FAILED: 'RELEASE_PREFLIGHT_FAILED',
});

const DEFAULT_FLOW_ARCHITECT_ROOT = join(homedir(), '.gemini', 'config', 'plugins', 'flow-architect');
const DEFAULT_E2E_RUNNER_PATH = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'e2e-test',
  'scripts',
  'browser-extension-runner.mjs',
);
const DEFAULT_RELEASE_SKILL_BIN = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'release-skill',
  'bin',
  'release-skill.mjs',
);

function makeBridgeError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function normalizeKeysDeep(obj) {
  if (Array.isArray(obj)) return obj.map(normalizeKeysDeep);
  if (obj !== null && typeof obj === 'object') {
    const out = {};
    for (const k of Object.keys(obj).sort()) {
      out[k] = normalizeKeysDeep(obj[k]);
    }
    return out;
  }
  return obj;
}

function canonicalQuestions(questions = []) {
  return (questions || []).map(q => ({
    question_id: q.question_id,
    text: q.text,
    target_paths: [...(q.target_paths || [])],
    status: q.status,
    answer: q.answer ?? '',
  }));
}

function fallbackComputeDraftSemanticHash(draft) {
  const fields = [
    'process_card',
    'activities',
    'diagram',
    'questions',
    'knowledge_trace',
    'discussion_context',
    'structural_annotations',
  ];
  const normalized = {};
  for (const f of fields) {
    const val = draft?.[f];
    if (val === undefined) continue;
    normalized[f] = f === 'questions' ? normalizeKeysDeep(canonicalQuestions(val)) : normalizeKeysDeep(val);
  }
  return `sha256:${createHash('sha256').update(JSON.stringify(normalized)).digest('hex')}`;
}

async function loadFlowArchitectModules(flowArchitectRoot = DEFAULT_FLOW_ARCHITECT_ROOT) {
  const root = resolve(String(flowArchitectRoot || DEFAULT_FLOW_ARCHITECT_ROOT));
  const htmlModPath = join(root, 'scripts', 'lib', 'meeting-package-html.mjs');
  const contractModPath = join(root, 'scripts', 'lib', 'meeting-package-contract.mjs');
  const consumeModPath = join(root, 'scripts', 'lib', 'meeting-decision-consumption.mjs');
  const bpmnModPath = join(root, 'scripts', 'lib', 'bpmn-compiler.mjs');

  if (!existsSync(htmlModPath) || !existsSync(contractModPath) || !existsSync(consumeModPath)) {
    return null;
  }
  try {
    const [htmlMod, contractMod, consumeMod, bpmnMod] = await Promise.all([
      import(pathToFileURL(htmlModPath).href),
      import(pathToFileURL(contractModPath).href),
      import(pathToFileURL(consumeModPath).href),
      existsSync(bpmnModPath) ? import(pathToFileURL(bpmnModPath).href) : Promise.resolve(null),
    ]);
    return { htmlMod, contractMod, consumeMod, bpmnMod, root };
  } catch {
    return null;
  }
}

// ─── 类型 C：process-governance 画像装配与原制度文件零写入守卫 ───

/**
 * 为类型 C（部门流程治理）挂载 artifact-graph 画像包（优先原生 process-governance，缺省适配 software-engineering + flow-architect 扩展芯）。
 */
export function mountProcessGovernanceProfile({ customRegistry = null } = {}) {
  const reg = customRegistry || getDefaultProfilePackRegistry();
  const hasNative = Boolean(reg?.get?.('process-governance'));
  if (hasNative) {
    const composed = composeProfilePacks(['process-governance'], reg);
    return {
      ok: true,
      profilePackId: 'process-governance',
      nativePackFound: true,
      skillBinding: 'flow-architect',
      fourDimensions: [...ALL_COMPLETENESS_DIMENSIONS],
      sourceReadOnlyPolicy: true,
      composed,
    };
  }

  const composed = composeProfilePacks(['software-engineering:cli'], reg);
  return {
    ok: true,
    profilePackId: 'process-governance',
    basePackId: 'software-engineering',
    nativePackFound: false,
    skillBinding: 'flow-architect',
    optionalAddonMatched: composed?.skillBindings?.optionalAddons?.find(a => a.skillFamily === 'flow-architect') || {
      skillFamily: 'flow-architect',
      entry: 'flow-architect',
      purpose: '业务流程架构梳理与流程图评审',
    },
    fourDimensions: [...ALL_COMPLETENESS_DIMENSIONS],
    sourceReadOnlyPolicy: true,
    composed,
  };
}

/**
 * 采集原始制度文件的 SHA-256 摘要基线，用于全程只读守护。
 */
export async function snapshotSourceChecksums(sourceFiles = []) {
  const checksums = {};
  for (const filePath of sourceFiles || []) {
    const abs = await realpath(resolve(String(filePath)));
    const st = await lstat(abs);
    if (!st.isFile()) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.MD_UNSUPPORTED_INPUT,
        `原始制度输入非普通文件：${filePath}`,
        400,
      );
    }
    const bytes = await readFile(abs);
    checksums[abs] = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  }
  return checksums;
}

/**
 * 校验原始制度文件自梳理前起字节零改动。
 */
export async function verifySourceFilesUnchanged(baselineChecksums = {}) {
  const mismatches = [];
  for (const [absPath, expectedHash] of Object.entries(baselineChecksums || {})) {
    const actualBytes = await readFile(absPath);
    const actualHash = `sha256:${createHash('sha256').update(actualBytes).digest('hex')}`;
    if (actualHash !== expectedHash) {
      mismatches.push({ filePath: absPath, expectedHash, actualHash });
    }
  }
  if (mismatches.length > 0) {
    throw makeBridgeError(
      PROCESS_BRIDGE_ERROR_CODES.SOURCE_MUTATION_FORBIDDEN,
      `检测到原始制度文件被意外篡改（共 ${mismatches.length} 份），已中止流程输出。`,
      500,
      { mismatches },
    );
  }
  return { ok: true, verifiedCount: Object.keys(baselineChecksums || {}).length };
}

function normalizeKnowledgeId(raw) {
  const cleaned = String(raw || 'KG-STUDIO-01').replace(/[^A-Za-z0-9_-]/g, '-');
  return cleaned.startsWith('KG-') ? cleaned : `KG-${cleaned}`;
}

function sanitizeBpmnId(raw, fallback) {
  const s = String(raw ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!s) return fallback;
  return /^[A-Za-z]/.test(s) ? s : `N_${s}`;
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

// ─── 2.2.0 FINAL 会议包提取、写前严格校验与四件套刷新 ───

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

// ─── 单驻留 e2e-test --session 串行适配器与无浏览器降级 ───

/**
 * 以单一常驻子进程串联 e2e-test --session 四步 NDJSON 协议；无浏览器/ExtensionBinding 时诚实降级。
 */
export async function runResidentE2eSession({
  projectRoot,
  baseURL,
  implementBinding = null,
  executeBinding = null,
  implementInputs = {},
  executeInputs = {},
  browserAvailable = true,
  runnerScriptPath = DEFAULT_E2E_RUNNER_PATH,
  onAwaitUserApproval = null,
  timeoutMs = 20000,
} = {}) {
  const resolvedRunner = resolve(String(runnerScriptPath || DEFAULT_E2E_RUNNER_PATH));
  if (!browserAvailable || !implementBinding || !executeBinding || !existsSync(resolvedRunner)) {
    return {
      ok: false,
      degraded: true,
      status: 'degraded_manual_required',
      code: PROCESS_BRIDGE_ERROR_CODES.E2E_DEGRADED_MANUAL_REQUIRED,
      message: '当前无可用浏览器扩展绑定，已诚实降级为预览窗手工点按验收清单（绝不伪造截图或通过结果）。',
      manualChecklist: [
        '1. 在小网页预览框内填写一条完整登记表单并点击提交',
        '2. 验证本人记录查询仅展示自己刚提交的数据',
        '3. 确认页面显示无白屏或控制台错误后点击确认验收',
      ],
    };
  }

  const resolvedProject = resolve(String(projectRoot || '.'));
  const child = spawn(process.execPath, [resolvedRunner, '--session', '--json'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuffer = '';
  const pendingLineResolvers = [];
  let stderrText = '';

  child.stderr.on('data', chunk => {
    stderrText += chunk.toString('utf8');
  });

  child.stdout.on('data', chunk => {
    stdoutBuffer += chunk.toString('utf8');
    // browser-extension-runner --session --json 可能输出美化缩进 JSON 或单行 JSON，按可解析完整 JSON 对象切分
    while (stdoutBuffer.trim().length > 0) {
      const trimmedStart = stdoutBuffer.trimStart();
      if (!trimmedStart.startsWith('{')) break;
      let parsed = null;
      let endIdx = -1;
      for (let i = 0; i < trimmedStart.length; i += 1) {
        if (trimmedStart[i] === '}') {
          try {
            parsed = JSON.parse(trimmedStart.slice(0, i + 1));
            endIdx = i + 1;
            break;
          } catch {
            // 继续读取更多字符直到构成合法 JSON
          }
        }
      }
      if (!parsed || endIdx < 0) break;
      stdoutBuffer = trimmedStart.slice(endIdx);
      const resolver = pendingLineResolvers.shift();
      if (resolver) resolver(parsed);
    }
  });

  const sendAction = async payload => {
    const responsePromise = new Promise((resolveResp, rejectResp) => {
      const timer = setTimeout(() => {
        rejectResp(makeBridgeError(
          PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
          `e2e-test --session 响应超时 (${payload.action})`,
          504,
        ));
      }, timeoutMs);
      pendingLineResolvers.push(msg => {
        clearTimeout(timer);
        resolveResp(msg);
      });
    });

    child.stdin.write(`${JSON.stringify(payload)}\n`);
    return responsePromise;
  };

  try {
    const step1 = await sendAction({
      action: 'implement.preview',
      projectRoot: resolvedProject,
      binding: implementBinding,
      inputs: implementInputs,
    });
    if (step1?.status !== 'IMPLEMENT_PREVIEW_READY' || !step1?.previewDigest) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
        `implement.preview 未就绪：${step1?.code || step1?.status}`,
        400,
        { stepResponse: step1 },
      );
    }

    const step2 = await sendAction({
      action: 'implement.commit',
      projectRoot: resolvedProject,
      binding: implementBinding,
      inputs: { previewDigest: step1.previewDigest },
    });
    if (step2?.status !== 'IMPLEMENT_COMMIT_READY_TO_RUN') {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
        `implement.commit 失败：${step2?.code || step2?.status}`,
        400,
        { stepResponse: step2 },
      );
    }

    const step3 = await sendAction({
      action: 'execute.preview',
      projectRoot: resolvedProject,
      binding: executeBinding,
      inputs: { baseURL, ...executeInputs },
    });
    if (step3?.status !== 'EXECUTION_PLAN_READY' || !step3?.plan?.planDigest) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
        `execute.preview 未就绪：${step3?.code || step3?.status}`,
        400,
        { stepResponse: step3 },
      );
    }

    const approved = typeof onAwaitUserApproval === 'function'
      ? Boolean(await onAwaitUserApproval({ plan: step3.plan, planDigest: step3.plan.planDigest }))
      : false;
    if (!approved) {
      return {
        ok: false,
        aborted: true,
        status: 'USER_APPROVAL_REQUIRED',
        previewDigest: step1.previewDigest,
        planDigest: step3.plan.planDigest,
        plan: step3.plan,
        message: '已生成执行预览计划，等待用户点击授权后方可执行浏览器点击。',
      };
    }

    const step4 = await sendAction({
      action: 'execute.run',
      projectRoot: resolvedProject,
      binding: executeBinding,
      inputs: { planDigest: step3.plan.planDigest },
    });

    const succeeded = step4?.status === 'EXECUTION_SUCCEEDED' || step4?.code === 'EXECUTION_SUCCEEDED';
    return {
      ok: succeeded,
      status: step4?.status || 'UNKNOWN',
      code: step4?.code || null,
      previewDigest: step1.previewDigest,
      planDigest: step3.plan.planDigest,
      steps: {
        implementPreview: step1,
        implementCommit: step2,
        executePreview: step3,
        executeRun: step4,
      },
    };
  } finally {
    try { child.stdin.end(); } catch {}
    await new Promise(resolveExit => {
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolveExit();
      }, 400);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolveExit();
      });
      try { child.kill('SIGTERM'); } catch {}
    });
    void stderrText;
  }
}

// ─── L3 受控发布预检桥接（L1/L2 100% 豁免，L3 仅离线演练绝不远端推送） ───

/**
 * L3 公开/企业发布前离线预检演练：L1/L2 自动豁免，L3 前置强制 setupDigest 核验与 assess 离线检查。
 */
export async function runL3ReleasePreflight({
  tier = 'L1',
  repoRoot,
  confirmedSetupDigest = null,
  writeSetup = false,
  answers = null,
  releaseSkillBin = DEFAULT_RELEASE_SKILL_BIN,
  runNpmPackDryRun = false,
  execRunner = null,
} = {}) {
  if (String(tier).toUpperCase() !== 'L3') {
    return {
      ok: true,
      exempt: true,
      tier,
      reason: 'L1_L2_EXEMPT',
      message: '个人与部门内部分享（L1/L2）豁免重发布门禁。',
    };
  }

  const resolvedRepo = resolve(String(repoRoot || '.'));
  const runCmd = execRunner || (async (cmd, args) => {
    try {
      const res = await execFileAsync(cmd, args, { cwd: resolvedRepo, encoding: 'utf8', timeout: 20000 });
      return { exitCode: 0, stdout: res.stdout, stderr: res.stderr };
    } catch (err) {
      if (typeof err?.code === 'number' && typeof err?.stdout === 'string' && err.stdout.trim()) {
        return { exitCode: err.code, stdout: err.stdout, stderr: err.stderr || '' };
      }
      throw err;
    }
  });

  const hasReleaseConfig = existsSync(join(resolvedRepo, '.release-skill'))
    || existsSync(join(resolvedRepo, 'release.config.json'));

  const binPath = resolve(String(releaseSkillBin || DEFAULT_RELEASE_SKILL_BIN));
  if (!execRunner && !existsSync(binPath)) {
    throw makeBridgeError(
      PROCESS_BRIDGE_ERROR_CODES.RELEASE_PREFLIGHT_FAILED,
      `未找到 release-skill 执行入口：${binPath}`,
      500,
    );
  }

  let setupResult = null;
  let assessResult = null;

  if (!hasReleaseConfig) {
    const setupArgs = [binPath, 'setup', '--root', resolvedRepo, '--json'];
    if (answers) {
      setupArgs.push('--answers', typeof answers === 'string' ? answers : JSON.stringify(answers));
    }
    const rawSetup = await runCmd(process.execPath, setupArgs);
    try {
      setupResult = JSON.parse(rawSetup.stdout || '{}');
    } catch {
      setupResult = { raw: rawSetup.stdout };
    }
    const setupDigest = setupResult?.setupDigest || setupResult?.digest || null;
    if (!setupDigest || confirmedSetupDigest !== setupDigest) {
      return {
        ok: false,
        blocked: true,
        statusCode: 409,
        code: PROCESS_BRIDGE_ERROR_CODES.RELEASE_SETUP_DIGEST_REQUIRED,
        setupDigest,
        publicFiles: setupResult?.publicFiles || [],
        setupResult,
        message: '首次正式发布前必须人工确认精确的 setupDigest 后方可生成发布配置，已阻断继续创建。',
      };
    }

    if (writeSetup) {
      const writeArgs = [
        binPath,
        'setup',
        '--root',
        resolvedRepo,
        '--write',
        '--confirm-setup',
        confirmedSetupDigest,
        '--json',
      ];
      if (answers) {
        writeArgs.push('--answers', typeof answers === 'string' ? answers : JSON.stringify(answers));
      }
      const rawWrite = await runCmd(process.execPath, writeArgs);
      setupResult = JSON.parse(rawWrite.stdout || '{}');
    }
  } else {
    const rawAssess = await runCmd(process.execPath, [binPath, 'assess', '--root', resolvedRepo, '--offline', '--json']);
    try {
      assessResult = JSON.parse(rawAssess.stdout || '{}');
    } catch {
      assessResult = { raw: rawAssess.stdout };
    }
  }

  let npmPackDryRun = null;
  if (runNpmPackDryRun) {
    const packRes = await runCmd('npm', ['pack', '--dry-run', '--json']).catch(err => ({
      exitCode: 1,
      stdout: '',
      stderr: err.message,
    }));
    npmPackDryRun = {
      exitCode: packRes.exitCode ?? 0,
      output: packRes.stdout,
    };
  }

  return {
    ok: true,
    exempt: false,
    tier: 'L3',
    offlineDryRunOnly: true,
    remoteSideEffects: false,
    setupResult,
    assessResult,
    npmPackDryRun,
  };
}
