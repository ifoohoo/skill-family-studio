// @feature STU004
// @feature STU005

import { t } from '../../i18n.mjs';
/**
 * Studio 多会话编排蓝图画布与契约受限编辑器 DOM 视图渲染（零 innerHTML）。
 */

import { BLUEPRINT_ENUMS, CANVAS_STARTER_PRESETS } from './presets.mjs';
import { computeBlueprintDigestSync, validateBlueprintCanvasDraft } from './validation.mjs';

export function renderBlueprintCanvasSubView(doc, state, { onStateChange = () => {} } = {}) {
  const mk = (tag, text, cls) => {
    const el = doc.createElement(tag);
    if (text !== undefined && text !== null) el.textContent = String(text);
    if (cls) el.className = cls;
    return el;
  };
  const badge = (text, tone = 'zinc') => mk('span', text, `st-badge st-badge-${tone}`);

  if (!state.bpCanvasDraft) {
    state.bpCanvasPreset = 'triage-validate-review-hitl';
    state.bpCanvasDraft = CANVAS_STARTER_PRESETS['triage-validate-review-hitl']();
    state.bpSelectedNodeId = state.bpCanvasDraft.nodes[0]?.nodeId || null;
  }

  const draft = state.bpCanvasDraft;
  const check = validateBlueprintCanvasDraft(draft);
  const digest = computeBlueprintDigestSync(draft);
  const selectedNode =
    draft.nodes.find((n) => n.nodeId === state.bpSelectedNodeId) || draft.nodes[0] || null;

  const root = mk('div', null, 'st-lc-section-stack');
  root.dataset.role = 'blueprint-canvas-view';

  // 1. 顶部工具栏：预设模板加载 + 校验状态 + blueprintRef 摘要 + 一键导出 JSON
  const toolbar = mk('div', null, 'st-card st-lc-matrix-toolbar');
  const leftControls = mk('div', null, 'st-graph-controls');
  leftControls.append(mk('strong', t('orchestration.steps_blueprint_preset')));

  const presetSelect = mk('select', null, 'st-input');
  presetSelect.dataset.role = 'bp-preset-select';
  for (const [presetId, presetLabel] of [
    ['triage-validate-review-hitl', t('orchestration.node_validate_heterogeneous_independent_review_hitl_persist')],
    ['deterministic-audit-gate', t('orchestration.node_readonly_audit_scan_conclusion_review')],
  ]) {
    const opt = mk('option', presetLabel);
    opt.value = presetId;
    opt.selected = state.bpCanvasPreset === presetId;
    presetSelect.append(opt);
  }
  presetSelect.addEventListener('change', () => {
    const nextPreset = presetSelect.value;
    const factory = CANVAS_STARTER_PRESETS[nextPreset];
    if (factory) {
      state.bpCanvasPreset = nextPreset;
      state.bpCanvasDraft = factory();
      state.bpSelectedNodeId = state.bpCanvasDraft.nodes[0]?.nodeId || null;
      onStateChange();
    }
  });
  leftControls.append(presetSelect);

  leftControls.append(
    badge(
      check.valid ? t('orchestration.topology_gate_passed') : t('orchestration.check_issues_length_items_topology_contract', { length: check.issues.length }),
      check.valid ? 'emerald' : 'rose',
    ),
    badge(`blueprintRef: sha256:${digest.slice(0, 12)}…`, 'indigo'),
  );

  const rightControls = mk('div', null, 'st-graph-controls');
  const toggleExportBtn = mk(
    'button',
    state.bpShowExportJson ? t('orchestration.collapse_export_json') : t('orchestration.preview_export_standard_blueprint_json'),
    'st-btn st-btn-primary',
  );
  toggleExportBtn.type = 'button';
  toggleExportBtn.dataset.action = 'toggle-bp-json';
  toggleExportBtn.addEventListener('click', () => {
    state.bpShowExportJson = !state.bpShowExportJson;
    onStateChange();
  });
  rightControls.append(toggleExportBtn);
  toolbar.append(leftControls, rightControls);
  root.append(toolbar);

  // 2. 违规告警条（如有）
  if (!check.valid) {
    const alertCard = mk('div', null, 'st-card st-guide-section');
    alertCard.dataset.role = 'bp-validation-issues';
    alertCard.append(mk('strong', t('orchestration.topology_security_gate_intercept_items')));
    const ul = mk('ul', null, 'st-lc-cap-list');
    for (const iss of check.issues) {
      ul.append(mk('li', iss));
    }
    alertCard.append(ul);
    root.append(alertCard);
  }

  // 3. 可视化有向拓扑流画布（节点卡片 + 交接边 + HITL 门禁徽章）
  const canvasCard = mk('div', null, 'st-card st-guide-section');
  const cHead = mk('div', null, 'st-repo-opt-head');
  cHead.append(
    mk('h3', t('orchestration.topology_canvas_draft_title', { title: draft.title }), 'st-lc-sec-title'),
    badge(t('orchestration.draft_nodes_length_node_draft_edges_length_handoff_draft_hitlgates_length_human_gate', { length: draft.nodes.length, length_2: draft.edges.length, length_3: draft.hitlGates.length }), 'purple'),
  );
  canvasCard.append(cHead, mk('p', draft.summary, 'st-muted-xs'));

  const nodeFlowGrid = mk('div', null, 'st-lc-feedback-grid');
  nodeFlowGrid.dataset.role = 'bp-node-grid';
  for (const node of draft.nodes) {
    const isSel = selectedNode && selectedNode.nodeId === node.nodeId;
    const isEntry = draft.entryNodeId === node.nodeId;
    const isTerm = (draft.terminalNodeIds || []).includes(node.nodeId);
    const attachedGate = (draft.hitlGates || []).find((g) => g.attachToNodeId === node.nodeId);

    const card = mk('div', null, `st-lc-feedback-card${isSel ? ' is-selected' : ''}`);
    card.dataset.nodeId = node.nodeId;

    const top = mk('div', null, 'st-lc-pill-row');
    top.append(
      mk('code', node.nodeId, 'st-inline-code'),
      badge(node.role, node.role === 'reviewer' ? 'purple' : 'indigo'),
      badge(node.sideEffectCeiling, node.sideEffectCeiling === 'external_side_effect' ? 'amber' : 'emerald'),
    );
    if (isEntry) top.append(badge(t('orchestration.entry'), 'indigo'));
    if (isTerm) top.append(badge(t('orchestration.text_ui_1567'), 'zinc'));
    if (attachedGate) top.append(badge(t('orchestration.human_confirm_gate_attachedgate_gateid', { gate_id: attachedGate.gateId }), 'amber'));

    const selectBtn = mk('button', isSel ? t('orchestration.current_edit') : t('orchestration.edit_node_contract'), 'st-btn st-btn-xs');
    selectBtn.type = 'button';
    selectBtn.dataset.selectNode = node.nodeId;
    selectBtn.addEventListener('click', () => {
      state.bpSelectedNodeId = node.nodeId;
      onStateChange();
    });

    card.append(
      top,
      mk('strong', node.title),
      mk('div', t('orchestration.execute_node_executor_model_tier_node_modeltier', { executor: node.executor, model_tier: node.modelTier }), 'st-muted-xs'),
      mk('div', node.responsibility, 'st-muted-xs'),
      selectBtn,
    );
    nodeFlowGrid.append(card);
  }
  canvasCard.append(nodeFlowGrid);

  // 交接边摘要列表
  const edgeStrip = mk('div', null, 'st-lc-planes-section');
  edgeStrip.append(mk('div', t('orchestration.structured_handoff_forbid_handoff'), 'st-lc-subhead'));
  const edgeStack = mk('div', null, 'st-lc-flow-stack');
  for (const edge of draft.edges) {
    const row = mk('div', null, 'st-lc-pill-row');
    row.append(
      badge(edge.fromNodeId, 'indigo'),
      mk('span', ` ──[${edge.edgeKind}]──▶ `, 'st-lc-flow-arrow'),
      badge(edge.toNodeId, 'emerald'),
      mk('code', edge.handoff.contract, 'st-inline-code'),
    );
    if ((edge.handoff.requiredUpstreamEvidence || []).length > 0) {
      row.append(badge(t('orchestration.pre_evidence_edge_handoff_requiredupstreamevidence_join', { join: edge.handoff.requiredUpstreamEvidence.join(', ') }), 'amber'));
    }
    edgeStack.append(row);
  }
  edgeStrip.append(edgeStack);
  canvasCard.append(edgeStrip);
  root.append(canvasCard);

  // 4. 受限枚举检查器（消除手工编写 JSON 枚举拼写错误）
  if (selectedNode) {
    const inspector = mk('div', null, 'st-card st-guide-section');
    inspector.dataset.role = 'bp-node-inspector';
    inspector.append(
      mk('h3', t('orchestration.node_restricted_contract_edit_selectednode_nodeid', { node_id: selectedNode.nodeId }), 'st-lc-sec-title'),
      mk('p', t('orchestration.all_contract_field_contracts_1_23_0_restricted_change_topology_sha_256_summary'), 'st-muted-xs'),
    );

    const formRow = mk('div', null, 'st-lc-cap-filters');
    const makeEnumField = (labelTxt, fieldKey, allowedValues, onUpdate) => {
      const wrap = mk('label', null, 'st-graph-controls');
      wrap.append(mk('span', `${labelTxt}：`, 'st-muted-xs'));
      const sel = mk('select', null, 'st-input');
      sel.dataset.field = fieldKey;
      for (const v of allowedValues) {
        const opt = mk('option', v);
        opt.value = v;
        opt.selected = selectedNode[fieldKey] === v;
        sel.append(opt);
      }
      sel.addEventListener('change', () => {
        onUpdate(sel.value);
        onStateChange();
      });
      wrap.append(sel);
      return wrap;
    };

    formRow.append(
      makeEnumField(t('orchestration.execute_executor'), 'executor', BLUEPRINT_ENUMS.executor, (val) => {
        selectedNode.executor = val;
        if (val === 'deterministic_script') {
          selectedNode.modelTier = 'deterministic_no_llm';
        } else if (selectedNode.modelTier === 'deterministic_no_llm') {
          selectedNode.modelTier = 'balanced_coding';
        }
      }),
      makeEnumField(t('orchestration.role'), 'role', BLUEPRINT_ENUMS.role, (val) => {
        selectedNode.role = val;
      }),
      makeEnumField(t('orchestration.decisionauthority'), 'decisionAuthority', BLUEPRINT_ENUMS.decisionAuthority, (val) => {
        selectedNode.decisionAuthority = val;
      }),
      makeEnumField(t('orchestration.model_tier_modeltier'), 'modelTier', BLUEPRINT_ENUMS.modelTier, (val) => {
        selectedNode.modelTier = val;
        if (val === 'deterministic_no_llm') {
          selectedNode.executor = 'deterministic_script';
        } else if (selectedNode.executor === 'deterministic_script') {
          selectedNode.executor = 'llm_session';
        }
      }),
      makeEnumField(t('orchestration.sideeffectceiling'), 'sideEffectCeiling', BLUEPRINT_ENUMS.sideEffectCeiling, (val) => {
        selectedNode.sideEffectCeiling = val;
      }),
    );
    inspector.append(formRow);
    root.append(inspector);
  }

  // 5. 标准 OrchestrationBlueprint JSON 预览与复制区
  if (state.bpShowExportJson) {
    const exportCard = mk('div', null, 'st-card st-guide-section');
    exportCard.dataset.role = 'bp-export-panel';
    const expHead = mk('div', null, 'st-repo-opt-head');
    expHead.append(
      mk('strong', t('orchestration.save_artifacts_design_family_orchestration_blueprint_json_standard_doc')),
      mk('code', `blueprintRef.sha256 = ${digest}`, 'st-inline-code'),
    );
    const pre = mk('pre', `${JSON.stringify(draft, null, 2)}\n`, 'st-code-block');
    pre.dataset.role = 'bp-export-json';
    exportCard.append(expHead, pre);
    root.append(exportCard);
  }

  return root;
}
