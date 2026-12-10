// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @feature STU016
// @feature STU017
// @scenario S-021
// @scenario S-022

/**
 * 流程治理画像装配、原始制度文件零写入守护与 flow-architect 桥接基础工具。
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ALL_COMPLETENESS_DIMENSIONS,
  composeProfilePacks,
  getDefaultProfilePackRegistry,
} from 'artifact-graph';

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

export const DEFAULT_FLOW_ARCHITECT_ROOT = join(homedir(), '.gemini', 'config', 'plugins', 'flow-architect');

export function makeBridgeError(code, message, statusCode = 400, extra = {}) {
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

export function fallbackComputeDraftSemanticHash(draft) {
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

export async function loadFlowArchitectModules(flowArchitectRoot = DEFAULT_FLOW_ARCHITECT_ROOT) {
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
