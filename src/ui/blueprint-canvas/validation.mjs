// @feature STU004
// @feature STU005

import { t } from '../../i18n.mjs';
/**
 * 编排蓝图规范化 SHA-256 摘要与拓扑/防自审/HITL 门禁实时校验。
 */

import { BLUEPRINT_ENUMS } from './presets.mjs';

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

export function computeSha256HexSync(text) {
  const bytes = new TextEncoder().encode(String(text));
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  const padLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, bitLenHi, false);
  dv.setUint32(padLen - 4, bitLenLo, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      W[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K256[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

function canonicalJson(val) {
  if (val === undefined) {
    throw new TypeError('OrchestrationBlueprint cannot serialize undefined values');
  }
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

export function computeBlueprintDigestSync(blueprint) {
  return computeSha256HexSync(canonicalJson(blueprint));
}

const SIDE_EFFECT_RANK = Object.freeze({
  read_only: 0,
  workspace_write: 1,
  external_side_effect: 2,
});

export function validateBlueprintCanvasDraft(bp) {
  const issues = [];
  if (!bp || typeof bp !== 'object') {
    return { valid: false, issues: [t('orchestration.blueprint')] };
  }
  const nodeMap = new Map((bp.nodes || []).map((n) => [n.nodeId, n]));
  const toolMap = new Map((bp.toolContracts || []).map((toolItem) => [toolItem.toolId, toolItem]));

  if (!nodeMap.has(bp.entryNodeId)) {
    issues.push(t('orchestration.entry_node_bp_entrynodeid_nodes_column', { entry_node_id: bp.entryNodeId }));
  }
  for (const termId of bp.terminalNodeIds || []) {
    if (!nodeMap.has(termId)) {
      issues.push(t('orchestration.node_termid_nodes_column', { term_id: termId }));
    }
  }

  const incomingEdgesByNode = new Map((bp.nodes || []).map((n) => [n.nodeId, []]));
  const forwardAdj = new Map((bp.nodes || []).map((n) => [n.nodeId, []]));
  for (const edge of bp.edges || []) {
    if (!nodeMap.has(edge.fromNodeId) || !nodeMap.has(edge.toNodeId)) {
      issues.push(t('orchestration.edge_edgeid_node', { edge_id: edge.edgeId }));
      continue;
    }
    if (edge.fromNodeId === edge.toNodeId) {
      issues.push(t('orchestration.edge_edgeid_node_ui_1586', { edge_id: edge.edgeId }));
    }
    incomingEdgesByNode.get(edge.toNodeId)?.push(edge);
    if (edge.edgeKind !== 'rework_feedback') {
      forwardAdj.get(edge.fromNodeId)?.push(edge.toNodeId);
    }
  }

  // 主干有向无环（DAG）与入口可达性核验
  if (nodeMap.has(bp.entryNodeId)) {
    const reachable = new Set();
    const queue = [bp.entryNodeId];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (reachable.has(cur)) continue;
      reachable.add(cur);
      for (const nxt of forwardAdj.get(cur) || []) {
        if (!reachable.has(nxt)) queue.push(nxt);
      }
    }
    for (const n of bp.nodes || []) {
      if (!reachable.has(n.nodeId)) {
        issues.push(t('orchestration.node_n_nodeid_none_entry_node_bp_entrynodeid', { node_id: n.nodeId, entry_node_id: bp.entryNodeId }));
      }
    }
  }
  const visitState = new Map();
  const hasForwardCycle = (u) => {
    visitState.set(u, 1);
    for (const v of forwardAdj.get(u) || []) {
      const st = visitState.get(v) || 0;
      if (st === 1) return true;
      if (st === 0 && hasForwardCycle(v)) return true;
    }
    visitState.set(u, 2);
    return false;
  };
  for (const n of bp.nodes || []) {
    if (!visitState.has(n.nodeId) && hasForwardCycle(n.nodeId)) {
      issues.push(t('orchestration.rework_dag_constraint'));
      break;
    }
  }

  for (const node of bp.nodes || []) {
    if (!BLUEPRINT_ENUMS.executor.includes(node.executor)) {
      issues.push(t('orchestration.node_nodeid_executor_string_node_executor_controlled', { node_id: node.nodeId, node: String(node.executor) }));
    }
    if (!BLUEPRINT_ENUMS.role.includes(node.role)) {
      issues.push(t('orchestration.node_nodeid_role_string_node_role_controlled', { node_id: node.nodeId, node: String(node.role) }));
    }
    if (!BLUEPRINT_ENUMS.decisionAuthority.includes(node.decisionAuthority)) {
      issues.push(t('orchestration.node_nodeid_decisionauthority_string_node_decisionauthority_controlled', { node_id: node.nodeId, node: String(node.decisionAuthority) }));
    }
    if (!BLUEPRINT_ENUMS.modelTier.includes(node.modelTier)) {
      issues.push(t('orchestration.node_nodeid_modeltier_string_node_modeltier_controlled', { node_id: node.nodeId, node: String(node.modelTier) }));
    }
    if (!BLUEPRINT_ENUMS.sideEffectCeiling.includes(node.sideEffectCeiling)) {
      issues.push(t('orchestration.node_nodeid_sideeffectceiling_string_node_sideeffectceiling_controlled', { node_id: node.nodeId, node: String(node.sideEffectCeiling) }));
    }
    if (node.executor === 'deterministic_script' && node.modelTier !== 'deterministic_no_llm') {
      issues.push(t('orchestration.node_nodeid_deterministic_script_modeltier_deterministic_no_llm', { node_id: node.nodeId }));
    }
    if (node.executor !== 'deterministic_script' && node.modelTier === 'deterministic_no_llm') {
      issues.push(t('orchestration.node_nodeid_node_executor_modeltier_cannot_deterministic_no_llm_deterministic_script', { node_id: node.nodeId, executor: node.executor }));
    }
    if (node.sideEffectCeiling === 'read_only' && (node.allowedWriteSet || []).length > 0) {
      issues.push(t('orchestration.node_nodeid_read_only_allowedwriteset', { node_id: node.nodeId }));
    }
    const nodeRank = SIDE_EFFECT_RANK[node.sideEffectCeiling] ?? -1;
    for (const tid of node.allowedTools || []) {
      const tc = toolMap.get(tid);
      if (!tc) {
        issues.push(t('orchestration.node_nodeid_claim_tool_tid', { node_id: node.nodeId, tid: tid }));
      } else {
        const toolRank = SIDE_EFFECT_RANK[tc.sideEffectClass] ?? 99;
        if (toolRank > nodeRank) {
          issues.push(
            t('orchestration.node_nodeid_node_sideeffectceiling_cannot_tool_tid_tc_sideeffectclass', { node_id: node.nodeId, side_effect_ceiling: node.sideEffectCeiling, tid: tid, side_effect_class: tc.sideEffectClass }),
          );
        }
      }
    }
    if (node.role === 'reviewer') {
      if (node.sideEffectCeiling !== 'read_only') {
        issues.push(t('orchestration.review_node_nodeid_keep_read_only', { node_id: node.nodeId }));
      }
      const ind = node.independence;
      const revTargets = Array.isArray(ind?.reviewsNodes) ? ind.reviewsNodes : [];
      if (revTargets.length === 0) {
        issues.push(t('orchestration.review_node_nodeid_claim_independence_reviewsnodes', { node_id: node.nodeId }));
      }
      for (const targetId of revTargets) {
        const targetNode = nodeMap.get(targetId);
        if (!targetNode) {
          issues.push(t('orchestration.review_node_nodeid_reviewsnodes_node_targetid', { node_id: node.nodeId, target_id: targetId }));
        } else if (targetId === node.nodeId || targetNode.role === 'reviewer') {
          issues.push(t('orchestration.review_node_nodeid_review_node_targetid', { node_id: node.nodeId, target_id: targetId }));
        }
      }
      if (
        ind?.requireFreshContext !== true ||
        ind?.requireDistinctModelFamily !== true ||
        ind?.forbidWriteTools !== true
      ) {
        issues.push(
          t('orchestration.review_node_nodeid_requirefreshcontext_requiredistinctmodelfamily_forbidwritetools_protect', { node_id: node.nodeId }),
        );
      }
      if (
        node.isolation?.contextMode !== 'fresh' ||
        node.isolation?.workspaceMode !== 'fresh_readonly'
      ) {
        issues.push(
          t('orchestration.review_node_nodeid_isolation_contextmode_fresh_workspacemode_fresh_readonly', { node_id: node.nodeId }),
        );
      }
    }
    if (node.sideEffectCeiling === 'external_side_effect') {
      const gates = (bp.hitlGates || []).filter(
        (g) =>
          g.protocol === 'plan_approve_digest' &&
          Array.isArray(g.coversSideEffects) &&
          g.coversSideEffects.includes('external_side_effect'),
      );
      const beforeNodeCovered = gates.some(
        (g) => g.placement === 'before_node' && g.attachToNodeId === node.nodeId,
      );
      const inEdges = incomingEdgesByNode.get(node.nodeId) || [];
      const allInEdgesCovered =
        node.nodeId !== bp.entryNodeId &&
        inEdges.length > 0 &&
        inEdges.every((e) => gates.some((g) => g.placement === 'on_edge' && g.edgeId === e.edgeId));
      if (!beforeNodeCovered && !allInEdgesCovered) {
        issues.push(
          t('orchestration.node_nodeid_pre_before_node_coverage_all_plan_approve_digest_human_confirm_gate_bp', { node_id: node.nodeId }),
        );
      }
    }
  }

  return { valid: issues.length === 0, issues };
}
