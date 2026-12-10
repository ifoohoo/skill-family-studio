// @feature STU004
// @feature STU005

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
  leftControls.append(mk('strong', '起步蓝图预设：'));

  const presetSelect = mk('select', null, 'st-input');
  presetSelect.dataset.role = 'bp-preset-select';
  for (const [presetId, presetLabel] of [
    ['triage-validate-review-hitl', '四节点业务闭环（分诊 → 校验 → 异构独立复核 → HITL 落盘）'],
    ['deterministic-audit-gate', '双节点只读合规审计（静态扫描 → 单向专业结论复核）'],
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
      check.valid ? '编排拓扑与反自审门禁通过' : `检出 ${check.issues.length} 项拓扑契约违规`,
      check.valid ? 'emerald' : 'rose',
    ),
    badge(`blueprintRef: sha256:${digest.slice(0, 12)}…`, 'indigo'),
  );

  const rightControls = mk('div', null, 'st-graph-controls');
  const toggleExportBtn = mk(
    'button',
    state.bpShowExportJson ? '收起导出 JSON' : '预览 / 导出标准蓝图 JSON',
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
    alertCard.append(mk('strong', '编排拓扑与安全门禁实时拦截项：'));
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
    mk('h3', `编排拓扑画布：${draft.title}`, 'st-lc-sec-title'),
    badge(`${draft.nodes.length} 节点 | ${draft.edges.length} 交接边 | ${draft.hitlGates.length} 人工门禁`, 'purple'),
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
    if (isEntry) top.append(badge('入口', 'indigo'));
    if (isTerm) top.append(badge('终点', 'zinc'));
    if (attachedGate) top.append(badge(`人工确认门禁: ${attachedGate.gateId}`, 'amber'));

    const selectBtn = mk('button', isSel ? '✓ 当前编辑中' : '编辑节点契约', 'st-btn st-btn-xs');
    selectBtn.type = 'button';
    selectBtn.dataset.selectNode = node.nodeId;
    selectBtn.addEventListener('click', () => {
      state.bpSelectedNodeId = node.nodeId;
      onStateChange();
    });

    card.append(
      top,
      mk('strong', node.title),
      mk('div', `执行器：${node.executor} | 模型档位：${node.modelTier}`, 'st-muted-xs'),
      mk('div', node.responsibility, 'st-muted-xs'),
      selectBtn,
    );
    nodeFlowGrid.append(card);
  }
  canvasCard.append(nodeFlowGrid);

  // 交接边摘要列表
  const edgeStrip = mk('div', null, 'st-lc-planes-section');
  edgeStrip.append(mk('div', '结构化交接边（禁止纯自由文本口头交接）', 'st-lc-subhead'));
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
      row.append(badge(`前置证据: ${edge.handoff.requiredUpstreamEvidence.join(', ')}`, 'amber'));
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
      mk('h3', `节点受限契约编辑器：${selectedNode.nodeId}`, 'st-lc-sec-title'),
      mk('p', '所有关键契约字段均由 Contracts 1.23.0 权威枚举受限驱动，修改后实时重算拓扑合法性与 SHA-256 摘要：', 'st-muted-xs'),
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
      makeEnumField('执行器 (executor)', 'executor', BLUEPRINT_ENUMS.executor, (val) => {
        selectedNode.executor = val;
        if (val === 'deterministic_script') {
          selectedNode.modelTier = 'deterministic_no_llm';
        } else if (selectedNode.modelTier === 'deterministic_no_llm') {
          selectedNode.modelTier = 'balanced_coding';
        }
      }),
      makeEnumField('角色 (role)', 'role', BLUEPRINT_ENUMS.role, (val) => {
        selectedNode.role = val;
      }),
      makeEnumField('裁决权 (decisionAuthority)', 'decisionAuthority', BLUEPRINT_ENUMS.decisionAuthority, (val) => {
        selectedNode.decisionAuthority = val;
      }),
      makeEnumField('模型档位 (modelTier)', 'modelTier', BLUEPRINT_ENUMS.modelTier, (val) => {
        selectedNode.modelTier = val;
        if (val === 'deterministic_no_llm') {
          selectedNode.executor = 'deterministic_script';
        } else if (selectedNode.executor === 'deterministic_script') {
          selectedNode.executor = 'llm_session';
        }
      }),
      makeEnumField('副作用上限 (sideEffectCeiling)', 'sideEffectCeiling', BLUEPRINT_ENUMS.sideEffectCeiling, (val) => {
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
      mk('strong', '可直接保存至 artifacts/design/<family>-orchestration-blueprint.json 的标准文档'),
      mk('code', `blueprintRef.sha256 = ${digest}`, 'st-inline-code'),
    );
    const pre = mk('pre', `${JSON.stringify(draft, null, 2)}\n`, 'st-code-block');
    pre.dataset.role = 'bp-export-json';
    exportCard.append(expHead, pre);
    root.append(exportCard);
  }

  return root;
}
