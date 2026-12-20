// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-017
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// 形态与流水线 Schema 常量、字面保真锁定、切片 ID 归一化与首次运行导览真源。

export const ARTIFACT_KINDS = Object.freeze([
  'skill_assistant',
  'internal_webapp',
  'process_governance',
  'hybrid_skill_webapp',
]);

export const ARTIFACT_KIND_LABELS = Object.freeze({
  skill_assistant: '审单助手',
  internal_webapp: '内部小网页',
  process_governance: '部门流程',
  hybrid_skill_webapp: '网页 + 审单混合',
});

export const V1_WIZARD_STEPS = Object.freeze([
  { id: 'chat', key: 'chat', num: '①', label: '1. 试做与选表' },
  { id: 'steps', key: 'steps', num: '②', label: '2. 提炼与暂停' },
  { id: 'decision', key: 'decision', num: '③', label: '3. 人话拍板' },
  { id: 'verify', key: 'verify', num: '④', label: '4. 人工盲测' },
  { id: 'activate', key: 'activate', num: '⑤', label: '5. 启用与分享' },
]);

export const ALL_COMPLETENESS_DIMENSIONS = Object.freeze([
  'value',
  'ontology',
  'epistemology',
  'methodology',
]);

export const COMPLETENESS_DIMENSION_LABELS = Object.freeze({
  value: '业务价值把关',
  ontology: '边界与实体定义',
  epistemology: '真实验证依据',
  methodology: '安全操作流程',
});

export const NON_REMOVABLE_PIPELINE_NODES = Object.freeze([
  'sheet_privacy_guard',
  'human_decision_gate',
  'human_truth_blind_eval',
  'redaction_export_guard',
]);

export const DEFAULT_PIPELINE_NODES = Object.freeze([
  Object.freeze({
    id: 'sheet_privacy_guard',
    name: '先选表防泄密守卫',
    label: '先选表防泄密守卫',
    removable: false,
    enabled: true,
    dim: 'methodology',
    dimensions: Object.freeze(['methodology']),
  }),
  Object.freeze({
    id: 'human_decision_gate',
    name: '盲区人话拍板与红线锁定门禁',
    label: '盲区人话拍板与红线锁定门禁',
    removable: false,
    enabled: true,
    dim: 'value',
    dimensions: Object.freeze(['value']),
  }),
  Object.freeze({
    id: 'human_truth_blind_eval',
    name: '人工定标盲测与真实验真门禁',
    label: '人工定标盲测与真实验真门禁',
    removable: false,
    enabled: true,
    dim: 'epistemology',
    dimensions: Object.freeze(['epistemology']),
  }),
  Object.freeze({
    id: 'redaction_export_guard',
    name: '敏感脱敏与净室导出底线守卫',
    label: '敏感脱敏与净室导出底线守卫',
    removable: false,
    enabled: true,
    dim: 'ontology',
    dimensions: Object.freeze(['ontology']),
  }),
  Object.freeze({
    id: 'industry_glossary',
    name: '行业术语与口径词库复核',
    label: '行业术语与口径词库复核',
    removable: true,
    enabled: true,
    dim: 'ontology',
    dimensions: Object.freeze(['ontology']),
  }),
  Object.freeze({
    id: 'humanize_expression',
    name: '拍板后自然中文表达润色',
    label: '拍板后自然中文表达润色',
    removable: true,
    enabled: false,
    dim: 'methodology',
    dimensions: Object.freeze(['methodology']),
  }),
  Object.freeze({
    id: 'adversarial_recheck',
    name: '对抗样例加严复测',
    label: '对抗样例加严复测',
    removable: true,
    enabled: false,
    dim: 'epistemology',
    dimensions: Object.freeze(['epistemology']),
  }),
]);

export const LEGACY_OVERVIEW_TABS = new Set(['lifecycle', 'review', 'graph', 'runtime', 'guide', 'overview', 'monitor']);
export const LEGACY_WIZARD_TABS = new Set(['wizard', 'guided', 'workbench']);
const VALID_DEV_TABS = new Set(['workbench', 'lifecycle', 'review', 'graph', 'runtime', 'guide']);

export const TRANSIENT_OR_SECRET_SLICE_FIELDS = Object.freeze([
  'sampleText',
  'apiKey',
  'realApiKey',
  'ephemeralToken',
  'csrfToken',
  'submitterToken',
  'adminToken',
  'blindEvalItems',
  'evalPassed',
  'blindTested',
  'latestScore',
  'baselineScore',
  'humanOracleDigest',
  'evaluatedAt',
  'evaluatedCaseCount',
  'evalReceiptDigest',
  'everCompletedNodeIds',
  'verifiedReleaseId',
  'contractVersion',
  'iterationDraft',
]);

export const TRANSIENT_OR_SECRET_ROOT_FIELDS = Object.freeze([
  'apiKey',
  'realApiKey',
  'ephemeralToken',
  'csrfToken',
  'submitterToken',
  'adminToken',
  'batchTimer',
  'dailyRunCursor',
  'returnedSampleTodo',
  'everCompletedNodeIds',
  'verifiedReleaseId',
  'evalPassed',
  'blindTested',
  'latestScore',
  'humanOracleDigest',
  'contractVersion',
  'iterationDraft',
  'blindEvalItems',
]);

function stableHexHash(input) {
  const str = String(input ?? '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 将任意名称归一化为符合 ^[a-z0-9][a-z0-9-]{0,62}$ 的稳定纯 ASCII 切片标识。
 */
export function normalizeSliceId(rawName) {
  const raw = String(rawName ?? '').trim();
  if (!raw) return 'primary-slice';
  const lower = raw.toLowerCase();
  const hasNonAscii = /[^\x20-\x7e]/.test(raw);
  const asciiSlug = lower
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!hasNonAscii && /^[a-z0-9][a-z0-9-]{0,62}$/.test(asciiSlug)) {
    return asciiSlug;
  }

  const suffix = stableHexHash(raw).slice(0, 8);
  const prefix = asciiSlug ? asciiSlug.slice(0, 52).replace(/-+$/g, '') : 'slice';
  const combined = `${prefix || 'slice'}-${suffix}`;
  return combined.slice(0, 63).replace(/-+$/g, '') || `slice-${suffix}`;
}

export function normalizeLegacyDevTab(raw) {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (clean === 'overview') return 'guide';
  if (clean === 'monitor') return 'runtime';
  if (clean === 'wizard' || clean === 'guided') return 'workbench';
  return VALID_DEV_TABS.has(clean) ? clean : 'graph';
}

export function getArtifactKindLabel(kind) {
  return ARTIFACT_KIND_LABELS[kind] || ARTIFACT_KIND_LABELS.skill_assistant;
}

export function getModuleSwitcherLayout(sliceCount) {
  const count = Number(sliceCount) || 0;
  if (count <= 1) return 'single';
  if (count <= 4) return 'flat';
  return 'collapsed';
}

export function extractNumbersAndComparators(text) {
  const matches = String(text ?? '').match(/(?:>=|<=|!=|>|<|=|\d+(?:\.\d+)?%?)/g);
  return matches ? [...new Set(matches)] : [];
}

export function buildLockedEditEntry(fieldKey, text) {
  return {
    fieldKey: String(fieldKey || 'redlines[0]'),
    lockedText: String(text ?? ''),
    lockedNumbersAndComparators: extractNumbersAndComparators(text),
    lockedAt: new Date().toISOString(),
    source: 'user_inline_edit',
  };
}

const NEGATION_TOKENS = Object.freeze([
  '不得',
  '严禁',
  '禁止',
  '不可',
  '不能',
  '不含税',
  '含税',
  '不予',
  '必须',
]);

/**
 * 校验拍板后润色文本是否保持了全部数值、金额、比较符与关键否定词字面一致。
 */
export function checkLiteralFidelity(originalText, candidateText) {
  const orig = String(originalText ?? '');
  const cand = String(candidateText ?? '');
  const origTokens = extractNumbersAndComparators(orig);
  const candTokens = extractNumbersAndComparators(cand);

  const missingTokens = origTokens.filter(tok => !candTokens.includes(tok));
  const extraTokens = candTokens.filter(tok => !origTokens.includes(tok));

  const missingNegations = NEGATION_TOKENS.filter(tok => orig.includes(tok) && !cand.includes(tok));
  const ok = missingTokens.length === 0 && extraTokens.length === 0 && missingNegations.length === 0;
  return {
    ok,
    missingTokens,
    extraTokens,
    missingNegations,
  };
}

/**
 * 首次运行全主线 6 站区域与按钮导览（唯一源码真源，由 DOM 契约门禁做锚点双射校验）。
 */
export const FIRST_RUN_ONBOARDING_STEPS = Object.freeze([
  Object.freeze({
    id: 'step_env_and_skeleton',
    stepNum: 1,
    totalSteps: 6,
    targetTab: null,
    title: '先认清工作台四块区域，再确认环境就绪',
    layoutSummary: '工作台固定分四块：左栏管项目与执行引擎（可收成窄轨），顶栏按 ① 到 ⑤ 推进，中央是当前阶段工作区，阶段 ① 居中专注对话，进入阶段 ② 至 ⑤ 时右侧常驻协作对话栏（窄屏收成底部追问条）。流程健康灯在顶栏，点开可查看未完成项与返工提醒。',
    actionTip: '先确认左侧项目与左下角「执行引擎」已连上本机智能体，随时可点「新建项目」或「导入既有目录」切换工作区。',
    missingEnvActionTip: '当前尚未检测到可用本机智能体引擎，请点下方「一键安装缺失组件」预览官方白名单与目标目录，确认后自动安装；暂不安装也可先浏览本地文档。',
    optionalExtActionTip: '本机智能体已连通，可直接发起对话；已配置项目可点顶栏画像徽章切换项目类型，未配置目录可点下方快捷工具初始化配置或反推补全；推荐扩展可点「查看可选扩展」按需安装。',
    primarySelector: '[data-testid="env-pill-btn"]',
    highlightSelectors: Object.freeze([
      '[data-testid="env-pill-btn"]',
    ]),
    zoneSelectors: Object.freeze([
      '[data-testid="agent-sidebar"]',
      '[data-testid="studio-module-tabs"]',
      '[data-testid="clean-shell-host"]',
      '[data-testid="topbar-health-btn"]',
    ]),
  }),
  Object.freeze({
    id: 'step_dialogue',
    stepNum: 2,
    totalSteps: 6,
    targetTab: 'dialogue',
    title: '① 构想与对话：把想法或现有材料聊清楚',
    layoutSummary: '中央用于与智能体实时对话和从文档提取需求，点会话栏「项目文件」可随时展开或收起目录树。',
    actionTip: '在下方输入框直接说出目标，或使用「从文档提取需求」试跑只读预演；聊清方向后再决定是否写入草稿或进入方案设计。',
    configuredActionTip: '在下方输入框直接说出目标，或通过 @ 引用项目文件；已有方案文档时可点「开始逐篇审阅」进入方案设计。',
    primarySelector: '[data-testid="clean-acp-composer-input"]',
    highlightSelectors: Object.freeze([
      '[data-testid="clean-acp-composer-input"]',
      '[data-testid="page-primary-go-requirements-btn"]',
      '[data-testid="page-primary-focus-clarify-btn"]',
    ]),
  }),
  Object.freeze({
    id: 'step_design',
    stepNum: 3,
    totalSteps: 6,
    targetTab: 'requirements',
    title: '② 方案设计：管清需求条目、逐篇审阅与看懂关联',
    layoutSummary: '主画布顶区并列四张视图：「需求清单」「逐篇文档审阅」「拆分进度」「制品图谱」，可随时在清单、正文签收与关系图间切换。',
    actionTip: '点「＋ 新增需求」记下新想法，切到「逐篇文档审阅」逐篇批注与签收，或在「制品图谱」查看文档全局依赖。',
    emptyStateActionTip: '当前还没有需求条目，点下方高亮的「从已有文档提取需求」一键从现有制度文档整理需求，或点「＋ 新增需求」记下第一条想法。',
    primarySelector: '[data-testid="module-tab-graph"]',
    highlightSelectors: Object.freeze([
      '[data-testid="req-create-open-btn"]',
      '[data-testid="req-ledger-table"]',
      '[data-testid="module-tab-graph"]',
    ]),
  }),
  Object.freeze({
    id: 'step_orchestration',
    stepNum: 4,
    totalSteps: 6,
    targetTab: 'orchestration',
    title: '③ 开发与任务：追踪开发推进与多会话协作',
    layoutSummary: '顶部切换「任务与会话拓扑」和「运行日志与锁排障」；拓扑视图左侧列规格任务清单，右侧实时展示多宿主智能体会话进度。',
    actionTip: '方案拍板开工后，来这里核对规格任务与智能体会话的归属关系及独立复核进度；遇到卡住可直接切到「运行日志与锁排障」排障。',
    primarySelector: '[data-testid="orch-subview-topology"]',
    highlightSelectors: Object.freeze([
      '[data-testid="orch-subview-topology"]',
      '[data-testid="orch-subview-runtime"]',
    ]),
  }),
  Object.freeze({
    id: 'step_tests',
    stepNum: 5,
    totalSteps: 6,
    targetTab: 'tests',
    title: '④ 测试与验证：拿实测绿灯验收，不靠嘴说',
    layoutSummary: '右上方工具栏发起测试执行，中央查看端到端用例与盲测清单，底部折叠区收纳每次运行的实测记录与防篡改收据。',
    actionTip: '日常改动先点右上方「运行冒烟集」快速验证，发版前点「运行全量测试」，也可以点「最小样例试跑」在隔离沙箱里看真实产出。',
    primarySelector: '[data-testid="tests-run-smoke-btn"]',
    highlightSelectors: Object.freeze([
      '[data-testid="tests-run-smoke-btn"]',
      '[data-testid="tests-run-full-btn"]',
      '[data-testid="tests-run-sample-trial-btn"]',
      '[data-testid="real-repo-e2e-specs-card"]',
      '[data-testid="tests-diagnostics-fold"]',
    ]),
  }),
  Object.freeze({
    id: 'step_release_and_rail',
    stepNum: 6,
    totalSteps: 6,
    targetTab: 'release',
    title: '⑤ 试用与发布：收口交付，看顶栏流程健康灯',
    layoutSummary: '中央自上而下依次为发布状态（上线后开启双轨与反馈回收）、离线分发打包、底部正式发布门禁；流程健康与返工提醒改看顶栏流程健康灯，点开可展开未完成项，右侧是当前阶段协作对话。',
    actionTip: '实测全绿后即可在下方批准正式版或打包给同事试用。关掉引导后忘了下一步点哪，点顶栏流程健康灯展开未完成条目，可直达对应页面。',
    primarySelector: '[data-testid="clean-collab-rail"]',
    highlightSelectors: Object.freeze([
      '[data-testid="clean-dual-track-card"]',
      '[data-testid="clean-skillpack-card"]',
      '[data-testid="clean-collab-rail"]',
    ]),
  }),
]);

export function normalizeOnboardingState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { completed: false, dismissed: false, currentStepId: null };
  }
  const stepId = typeof raw.currentStepId === 'string' && FIRST_RUN_ONBOARDING_STEPS.some(s => s.id === raw.currentStepId)
    ? raw.currentStepId
    : null;
  return {
    completed: Boolean(raw.completed),
    dismissed: Boolean(raw.dismissed),
    currentStepId: stepId,
  };
}
